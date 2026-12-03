import * as http from 'node:http';
import * as https from 'node:https';
import type {
  CalibrationResult,
  ClientTargetStatus,
  DiagItem,
  DiagReport,
  DiagStatus,
  LedgerRowDTO,
  ProviderSummary,
} from '../../shared/ipcTypes';
import { errorMessageOf } from '../../shared/ipcTypes';
import { promptsCoefficient } from '../../shared/billing';
import type { BillingEngine } from './billingEngine';
import type { ClientConfigService } from './clientConfigService';
import type { ConfigStore } from './configStore';
import type { KeyVault } from './keyVault';
import type { LedgerStore } from './ledgerStore';
import type { SafeLogger } from './logger';
import type { ProxyServer } from './proxyServer';
import type { QuotaScheduler } from './quotaScheduler';
import { SseUsageExtractor } from './sseUsageExtractor';

interface DiagnosticsDeps {
  configStore: ConfigStore;
  keyVault: KeyVault;
  ledgerStore: LedgerStore;
  proxy: ProxyServer;
  billing: BillingEngine;
  scheduler: QuotaScheduler;
  clientConfig: ClientConfigService;
  logger: SafeLogger;
}

interface ProbeResult {
  ok: boolean;
  status: number;
  detail: string;
}

/** 内置真实 SSE 样本（message_start 全 0，真实值在 message_delta）。 */
const SAMPLE_SSE = [
  'event: message_start',
  'data: {"type":"message_start","message":{"id":"self-check","model":"glm-4.5-air","usage":{"input_tokens":0,"output_tokens":0}}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":16,"output_tokens":11,"cache_read_input_tokens":0}}',
  '',
  '',
].join('\n');

const HOUR_MS = 3_600_000;

function round2(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

function joinLatestYml(base: string): string {
  const normalized: string = String(base ?? '').trim().replace(/\/+$/, '');
  return `${normalized}/latest.yml`;
}

/**
 * 一键自检 8 项（§2.6）。firstTraffic 为 0 时是 WARN 不是 FAIL；
 * 无 K 时 proxyReach / quotaApi 判 SKIP，不误报失败。
 */
export class DiagnosticsService {
  private readonly deps: DiagnosticsDeps;
  private lastReport: DiagReport | null = null;

  constructor(deps: DiagnosticsDeps) {
    this.deps = deps;
  }

  async run(): Promise<DiagReport> {
    const settings = this.deps.configStore.get();
    const status = this.deps.proxy.getStatus();
    const proxyBase: string = status.baseUrl;
    const items: DiagItem[] = [];

    // 1) 端口监听
    items.push(
      status.state === 'listening'
        ? {
            id: 'proxyPort',
            label: '代理端口监听',
            status: 'PASS',
            detail: `已在 ${proxyBase} 监听`,
          }
        : {
            id: 'proxyPort',
            label: '代理端口监听',
            status: 'FAIL',
            detail:
              status.state === 'error'
                ? `状态 error：${status.errorMessage || '绑定失败'}`
                : `当前状态 ${status.state}`,
            fix: '到设置页改端口（或释放占用）后点「重试绑定」',
          },
    );

    // 2) 经代理连通上游（count_tokens 免计量）
    items.push(await this.checkProxyReach(proxyBase, settings.authScheme));

    // 3) usage 解析链路（纯本地）
    items.push(this.checkUsageParse());

    // 4) 额度接口
    items.push(await this.checkQuotaApi());

    // 5) GitHub 更新源
    items.push(await this.checkUpdateSource('github', settings.update.githubBase));

    // 6) 自建更新源
    items.push(await this.checkUpdateSource('selfhosted', settings.update.selfHostedBase));

    // 7) 客户端接入
    items.push(this.checkClientAdoption(proxyBase));

    // 8) 首次流量
    items.push(
      status.requestCount >= 1
        ? {
            id: 'firstTraffic',
            label: '首次请求到达确认',
            status: 'PASS',
            detail: `本次运行已记录 ${status.requestCount} 个代理请求`,
          }
        : {
            id: 'firstTraffic',
            label: '首次请求到达确认',
            status: 'WARN',
            detail: '端口在监听但尚无客户端流量：把客户端 base url 指向代理后再来检查',
            fix: '在上方「客户端接入」一键接入，然后重启客户端发一次请求',
          },
    );

    const report: DiagReport = {
      ranAt: new Date().toISOString(),
      items,
      summary: this.summarize(items),
    };
    this.lastReport = report;
    return report;
  }

  getLastReport(): DiagReport | null {
    return this.lastReport;
  }

  /** 复制用纯文本报告。 */
  toText(report: DiagReport | null = this.lastReport): string {
    if (!report) return '尚未运行自检';
    const lines: string[] = [`Z-tools 自检 ${report.ranAt}`, report.summary, ''];
    for (const item of report.items) {
      lines.push(`[${item.status}] ${item.label}：${item.detail}`);
      if (item.fix) lines.push(`        修复：${item.fix}`);
    }
    return lines.join('\n');
  }

  /** 口径校准：跑过一段时间后，用 ΔU_plan 对比两口径预测值。 */
  calibrate(providerId?: string): CalibrationResult {
    const settings = this.deps.configStore.get();
    const provider: ProviderSummary | undefined = providerId
      ? this.deps.keyVault.list().find((item: ProviderSummary) => item.id === providerId)
      : this.deps.keyVault.list()[0];

    const to: string = new Date().toISOString();
    const from: string = new Date(Date.now() - 5 * HOUR_MS).toISOString();
    const empty: CalibrationResult = {
      window: { from, to },
      requestCount: 0,
      observedPlanDelta: 0,
      promptsPredicted: 0,
      pointsPredicted: 0,
      betterFit: 'tie',
      note: '窗口内没有代理实测请求，无法校准；先用客户端发几次请求再来',
    };
    if (!provider) return empty;

    const rows: LedgerRowDTO[] = this.deps.ledgerStore.query({ providerId: provider.id, from });
    const requests: LedgerRowDTO[] = rows.filter((row: LedgerRowDTO) => row.kind === 'request');
    if (requests.length === 0) return empty;

    const snapshots: LedgerRowDTO[] = rows
      .filter((row: LedgerRowDTO) => row.kind === 'snapshot')
      .sort((a: LedgerRowDTO, b: LedgerRowDTO) => a.ts.localeCompare(b.ts));
    const observedPlanDelta: number =
      snapshots.length >= 2
        ? round2(snapshots[snapshots.length - 1].fiveHourUsedPoints - snapshots[0].fiveHourUsedPoints)
        : 0;

    let promptsPredicted: number = 0;
    let pointsPredicted: number = 0;
    const pointsConfig = { ...settings.billing, mode: 'points' as const };
    for (const row of requests) {
      const model: string = row.model ?? 'GLM-5.3';
      const isPeak: boolean = Boolean(row.isPeak);
      promptsPredicted += promptsCoefficient(model, isPeak, settings.billing.overrides).value;
      pointsPredicted += this.deps.billing.compute(
        row.usage ?? { inputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0 },
        model,
        new Date(row.ts),
        pointsConfig,
      ).points;
    }
    promptsPredicted = round2(promptsPredicted);
    pointsPredicted = round2(pointsPredicted);

    const promptsGap: number = Math.abs(observedPlanDelta - promptsPredicted);
    const pointsGap: number = Math.abs(observedPlanDelta - pointsPredicted);
    const betterFit: CalibrationResult['betterFit'] =
      Math.abs(promptsGap - pointsGap) < 0.5 ? 'tie' : promptsGap < pointsGap ? 'prompts' : 'points';

    const notes: string[] = [
      `窗口内 ${requests.length} 次代理请求`,
      snapshots.length >= 2
        ? 'ΔU_plan 取窗口内首末快照 5h 已用差值（权威）'
        : '窗口内快照不足 2 条，ΔU_plan 记为 0，结论仅供参考',
      `prompts 预测 ${promptsPredicted} / points 预测 ${pointsPredicted} / 实测 ${observedPlanDelta}`,
    ];
    if (betterFit !== 'tie') {
      notes.push(`更贴合：${betterFit === 'prompts' ? 'prompts（次数×系数）' : 'points（token 加权）'}`);
    }

    return {
      window: { from, to },
      requestCount: requests.length,
      observedPlanDelta,
      promptsPredicted,
      pointsPredicted,
      betterFit,
      note: notes.join('；'),
    };
  }

  private async checkProxyReach(
    proxyBase: string,
    authScheme: 'raw' | 'bearer',
  ): Promise<DiagItem> {
    const provider: ProviderSummary | undefined = this.deps.keyVault.list()[0];
    if (!provider) {
      return {
        id: 'proxyReach',
        label: '经代理连通上游',
        status: 'SKIP',
        detail: '尚未添加 API Key，无法测试上游连通性',
        fix: '先在主界面添加一个 K',
      };
    }
    let secret: string;
    try {
      secret = this.deps.keyVault.decrypt(provider.id);
    } catch (error: unknown) {
      return {
        id: 'proxyReach',
        label: '经代理连通上游',
        status: 'FAIL',
        detail: `无法解密本地 Key：${errorMessageOf(error)}`,
        fix: '删除该 K 后重新添加',
      };
    }

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (authScheme === 'bearer') headers.authorization = `Bearer ${secret}`;
    else headers['x-api-key'] = secret;

    const body: string = JSON.stringify({
      model: 'GLM-5.3',
      messages: [{ role: 'user', content: 'ping' }],
    });

    const result: ProbeResult = await this.postJson(
      `${proxyBase}/v1/messages/count_tokens`,
      headers,
      body,
      12_000,
    );
    if (result.ok) {
      return {
        id: 'proxyReach',
        label: '经代理连通上游',
        status: 'PASS',
        detail: `count_tokens 返回 HTTP ${result.status}`,
      };
    }
    return {
      id: 'proxyReach',
      label: '经代理连通上游',
      status: 'FAIL',
      detail: result.detail,
      fix:
        result.status === 401 || result.status === 403
          ? 'K 无效或无权限，请更换 K'
          : '检查设置里的上游地址与网络；端口占用时先修端口',
    };
  }

  private checkUsageParse(): DiagItem {
    const extractor: SseUsageExtractor = new SseUsageExtractor();
    extractor.feed(SAMPLE_SSE);
    const usage = extractor.end();
    const settings = this.deps.configStore.get();
    const cost = this.deps.billing.compute(usage, 'glm-4.5-air', new Date(), settings.billing);
    const pass: boolean = usage.inputTokens === 16 && usage.outputTokens === 11 && cost.points > 0;
    return {
      id: 'usageParse',
      label: 'usage 解析链路',
      status: pass ? 'PASS' : 'FAIL',
      detail: pass
        ? `内置样本解析为 input 16 / output 11，计费 ${cost.points} 点（${cost.mode}）`
        : `内置样本解析异常：${JSON.stringify(usage)}，points=${cost.points}`,
      fix: pass ? undefined : '这是纯本地逻辑错误，请更新到最新版本或反馈日志',
    };
  }

  private async checkQuotaApi(): Promise<DiagItem> {
    const provider: ProviderSummary | undefined = this.deps.keyVault.list()[0];
    if (!provider) {
      return {
        id: 'quotaApi',
        label: '额度接口可达',
        status: 'SKIP',
        detail: '尚未添加 API Key',
        fix: '先在主界面添加一个 K',
      };
    }
    try {
      const snapshots = await this.deps.scheduler.pollNow(provider.id);
      if (snapshots.length === 0) {
        return {
          id: 'quotaApi',
          label: '额度接口可达',
          status: 'FAIL',
          detail: '额度接口未返回数据（可能是离线或 K 失效）',
          fix: '检查网络与 K 状态后重试',
        };
      }
      const snapshot = snapshots[0];
      return {
        id: 'quotaApi',
        label: '额度接口可达',
        status: 'PASS',
        detail: `5h 余量 ${(snapshot.fiveHour.remainRatio * 100).toFixed(1)}% / 周余量 ${(
          snapshot.weekly.remainRatio * 100
        ).toFixed(1)}%`,
      };
    } catch (error: unknown) {
      return {
        id: 'quotaApi',
        label: '额度接口可达',
        status: 'FAIL',
        detail: errorMessageOf(error),
        fix: '检查网络；若 K 已更换请重新添加',
      };
    }
  }

  private async checkUpdateSource(
    source: 'github' | 'selfhosted',
    base: string,
  ): Promise<DiagItem> {
    const id: string = source === 'github' ? 'updateGithub' : 'updateSelfhosted';
    const label: string = source === 'github' ? '更新源·GitHub' : '更新源·自建';
    const trimmed: string = String(base ?? '').trim();
    if (!trimmed) {
      return {
        id,
        label,
        status: 'SKIP',
        detail: source === 'github' ? 'GitHub 更新地址留空（未启用该源）' : '未配置自建更新源',
        fix: source === 'github' ? '如需参与双源检查，填 https://github.com/<owner>/<repo>/releases/latest/download/' : undefined,
      };
    }
    const url: string = joinLatestYml(trimmed);
    const result: ProbeResult = await this.getText(url, 8_000);
    return {
      id,
      label,
      status: result.ok ? 'PASS' : 'FAIL',
      detail: result.ok ? `latest.yml 可达（HTTP ${result.status}）` : `${url} → ${result.detail}`,
      fix: result.ok ? undefined : '检查更新地址与网络；自建源需放在 /updates/ 下',
    };
  }

  private checkClientAdoption(proxyBase: string): DiagItem {
    const statuses: ClientTargetStatus[] = this.deps.clientConfig.detect(proxyBase);
    const matched: ClientTargetStatus[] = statuses.filter(
      (item: ClientTargetStatus) => item.state === 'matched',
    );
    if (matched.length > 0) {
      return {
        id: 'clientAdoption',
        label: '客户端接入检测',
        status: 'PASS',
        detail: `已接入：${matched.map((item) => item.label).join('、')}`,
      };
    }
    const fixable: ClientTargetStatus[] = statuses.filter(
      (item: ClientTargetStatus) =>
        item.state === 'mismatched' || item.state === 'unset' || item.state === 'missing',
    );
    if (fixable.length > 0) {
      const detail: string = statuses
        .filter((item: ClientTargetStatus) => item.state !== 'unsupported')
        .map((item: ClientTargetStatus) => `${item.label}=${item.state}`)
        .join('；');
      return {
        id: 'clientAdoption',
        label: '客户端接入检测',
        status: 'FAIL',
        detail: `没有客户端指向 ${proxyBase}（${detail}）`,
        fix: '在上方「客户端接入」点一键接入，或按片段手动设置后重启客户端',
      };
    }
    const unreadable: ClientTargetStatus[] = statuses.filter(
      (item: ClientTargetStatus) => item.state === 'unreadable',
    );
    if (unreadable.length > 0) {
      return {
        id: 'clientAdoption',
        label: '客户端接入检测',
        status: 'WARN',
        detail: `配置文件无法解析，已跳过：${unreadable.map((item) => item.label).join('、')}`,
        fix: '手动检查该 JSON 文件（软件不会自动覆盖）',
      };
    }
    return {
      id: 'clientAdoption',
      label: '客户端接入检测',
      status: 'SKIP',
      detail: '未检测到可自动接入的客户端（GUI 客户端需手动填写 base url）',
      fix: '按接入片段在 Cursor / Cline 里手动设置',
    };
  }

  private summarize(items: DiagItem[]): string {
    const count = (status: DiagStatus): number =>
      items.filter((item: DiagItem) => item.status === status).length;
    const parts: string[] = [`${count('PASS')} 项通过`];
    if (count('FAIL') > 0) parts.push(`${count('FAIL')} 项失败`);
    if (count('WARN') > 0) parts.push(`${count('WARN')} 项提醒`);
    if (count('SKIP') > 0) parts.push(`${count('SKIP')} 项跳过`);
    return parts.join(' / ');
  }

  private postJson(
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number,
  ): Promise<ProbeResult> {
    return new Promise<ProbeResult>((resolve) => {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        resolve({ ok: false, status: 0, detail: '代理地址无效' });
        return;
      }
      const transport = parsed.protocol === 'https:' ? https : http;
      const request = transport.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method: 'POST',
          headers: { ...headers, 'content-length': Buffer.byteLength(body) },
          timeout: timeoutMs,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            const status: number = response.statusCode ?? 0;
            const text: string = Buffer.concat(chunks).toString('utf8').slice(0, 240);
            resolve({
              ok: status >= 200 && status < 300,
              status,
              detail: `HTTP ${status}${text ? `：${text}` : ''}`,
            });
          });
        },
      );
      request.on('timeout', () => request.destroy(new Error('请求超时')));
      request.on('error', (error: Error) => {
        resolve({ ok: false, status: 0, detail: errorMessageOf(error) });
      });
      request.end(body);
    });
  }

  private getText(url: string, timeoutMs: number): Promise<ProbeResult> {
    return new Promise<ProbeResult>((resolve) => {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        resolve({ ok: false, status: 0, detail: '地址格式不正确' });
        return;
      }
      const transport = parsed.protocol === 'https:' ? https : http;
      const request = transport.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method: 'GET',
          headers: { 'accept-encoding': 'identity' },
          timeout: timeoutMs,
        },
        (response) => {
          response.resume();
          const status: number = response.statusCode ?? 0;
          resolve({ ok: status >= 200 && status < 300, status, detail: `HTTP ${status}` });
        },
      );
      request.on('timeout', () => request.destroy(new Error('请求超时')));
      request.on('error', (error: Error) => {
        resolve({ ok: false, status: 0, detail: errorMessageOf(error) });
      });
      request.end();
    });
  }
}
