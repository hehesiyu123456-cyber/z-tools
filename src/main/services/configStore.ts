import { app } from 'electron';
import * as fs from 'node:fs';
import { createDefaultBillingConfig } from '../../shared/billing';
import {
  DEFAULT_GITHUB_BASE,
  DEFAULT_SELF_HOSTED_BASE,
} from '../../shared/updateDefaults';
import type {
  AppSettings,
  BillingConfig,
  ModelRateOverride,
  TierName,
  UpdateConfig,
  UpdateSourceId,
} from '../../shared/ipcTypes';
import { paths } from '../utils/paths';
import { atomicWriteJson } from '../utils/atomicWrite';
import type { SafeLogger } from './logger';

export { atomicWriteJson };

export function createDefaultSettings(): AppSettings {
  return {
    tier: 'Max',
    carpoolSize: 2,
    refreshIntervalMs: 300_000,
    defaultCapPct: 1,
    autoLaunch: false,
    authScheme: 'raw',
    proxyEnabled: true,
    proxyPort: 45217,
    proxyUpstream: 'auto',
    proxyUpstreamCustom: '',
    billing: createDefaultBillingConfig(),
    update: {
      githubBase: DEFAULT_GITHUB_BASE,
      selfHostedBase: DEFAULT_SELF_HOSTED_BASE,
      order: ['github', 'selfhosted'],
    },
    autoRewritePortOnAdopt: true,
  };
}

const TIERS: readonly TierName[] = ['Lite', 'Pro', 'Max'];
const ALLOWED_UPDATE_HOSTS: readonly string[] = ['flamehalberd.top'];
const UPDATE_SOURCES: readonly UpdateSourceId[] = ['github', 'selfhosted'];
/** auto 排第一（推荐）：按请求路径的协议族自动选端点，Claude Code 与 OpenAI 客户端可同时接入。 */
const UPSTREAMS: readonly AppSettings['proxyUpstream'][] = ['auto', 'anthropic', 'coding', 'custom'];
const MIN_PORT = 1024;
const MAX_PORT = 65_535;
const MAX_COEFFICIENT = 10_000;
/** GitHub 静态直取：只允许 releases/latest/download/ 形态，杜绝任意 URL 注入。 */
const GITHUB_BASE_PATTERN = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/latest\/download\/?$/;

/** 深拷贝：billing.overrides / planTotalsOverride / update.order 都不能与内部状态共享引用。 */
function cloneSettings(settings: AppSettings): AppSettings {
  const overrides: Record<string, ModelRateOverride> = {};
  for (const [model, override] of Object.entries(settings.billing.overrides ?? {})) {
    overrides[model] = {
      prompts: override.prompts ? { ...override.prompts } : undefined,
      points: override.points ? { ...override.points } : undefined,
    };
  }
  return {
    ...settings,
    billing: {
      ...settings.billing,
      overrides,
      planTotalsOverride: settings.billing.planTotalsOverride
        ? { ...settings.billing.planTotalsOverride }
        : null,
    },
    update: { ...settings.update, order: [...settings.update.order] },
  };
}

/** 上游路由迁移：老配置里的 'anthropic' 与非法值一律落成 'auto'。 */
function normalizeUpstreamValue(value: unknown): AppSettings['proxyUpstream'] {
  if (value === 'coding' || value === 'custom' || value === 'auto') return value;
  // 'anthropic'（旧默认值）→ 'auto'：Claude Code 走 /v1/messages 行为不变，
  // 但不迁移的话 Codex/WorkBuddy 这类 OpenAI 客户端会被硬钉在 Anthropic 端点上。
  return 'auto';
}

/** 全局配置仓储：默认值 + 迁移 + 严格校验 + 原子写。 */
export class ConfigStore {
  private readonly filePath: string;
  private readonly logger?: SafeLogger;
  private settings: AppSettings;

  constructor(filePath: string = paths.configPath, logger?: SafeLogger) {
    this.filePath = filePath;
    this.logger = logger;
    this.settings = this.load();
  }

  get(): AppSettings {
    return cloneSettings(this.settings);
  }

  patch(partial: Partial<AppSettings>): AppSettings {
    const candidate: AppSettings = {
      ...this.settings,
      ...partial,
      billing: partial.billing ? partial.billing : this.settings.billing,
      update: partial.update ? { ...this.settings.update, ...partial.update } : this.settings.update,
    };
    this.validate(candidate);
    this.settings = candidate;
    atomicWriteJson(this.filePath, candidate);
    this.applyAutoLaunch();
    return this.get();
  }

  /** 启动时把已保存的开机自启设置同步给系统。 */
  applyAutoLaunch(): void {
    try {
      app.setLoginItemSettings({ openAtLogin: this.settings.autoLaunch });
    } catch (error: unknown) {
      this.logger?.error('设置开机自启失败', error);
    }
  }

  private load(): AppSettings {
    const defaults: AppSettings = createDefaultSettings();
    if (!fs.existsSync(this.filePath)) {
      atomicWriteJson(this.filePath, defaults);
      return defaults;
    }
    try {
      const raw: string = fs.readFileSync(this.filePath, 'utf8');
      const parsed: Record<string, unknown> = JSON.parse(raw) as Record<string, unknown>;
      const merged: AppSettings = this.migrate(parsed, defaults);
      this.validate(merged);
      return merged;
    } catch (error: unknown) {
      this.logger?.error('配置读取失败，已恢复默认值', error);
      atomicWriteJson(this.filePath, defaults);
      return defaults;
    }
  }

  /**
   * 迁移：老配置里的 `updateUrl` 映射为 `update.selfHostedBase`，随后不再写回；
   * `updateSourceOrder` / `githubRepo` 同样只读一次（旧版字段），不保留。
   */
  private migrate(parsed: Record<string, unknown>, defaults: AppSettings): AppSettings {
    const legacyUpdateUrl: string =
      typeof parsed.updateUrl === 'string' ? String(parsed.updateUrl).trim() : '';
    const rawUpdate: unknown = parsed.update;
    const updateCandidate: Partial<UpdateConfig> =
      typeof rawUpdate === 'object' && rawUpdate !== null
        ? (rawUpdate as Partial<UpdateConfig>)
        : {};

    const selfHostedBase: string =
      String(updateCandidate.selfHostedBase ?? '').trim() ||
      legacyUpdateUrl ||
      defaults.update.selfHostedBase;

    const order: UpdateSourceId[] = Array.isArray(updateCandidate.order)
      ? (updateCandidate.order as UpdateSourceId[])
      : defaults.update.order;

    const billingRaw: unknown = parsed.billing;
    const billingCandidate =
      typeof billingRaw === 'object' && billingRaw !== null
        ? (billingRaw as Partial<BillingConfig>)
        : {};

    const merged: AppSettings = {
      ...defaults,
      ...(parsed as Partial<AppSettings>),
      billing: {
        ...createDefaultBillingConfig(),
        ...billingCandidate,
        overrides:
          billingCandidate.overrides && typeof billingCandidate.overrides === 'object'
            ? billingCandidate.overrides
            : {},
      },
      update: {
        // 空值一律回落到内置默认：老配置里 githubBase 存的是空串，
        // 若不回落，升级后仍只剩自建源，客户还得手动填一次。
        githubBase: String(updateCandidate.githubBase ?? '').trim() || defaults.update.githubBase,
        selfHostedBase,
        order,
      },
      autoRewritePortOnAdopt:
        typeof parsed.autoRewritePortOnAdopt === 'boolean'
          ? parsed.autoRewritePortOnAdopt
          : defaults.autoRewritePortOnAdopt,
      proxyUpstream: normalizeUpstreamValue(parsed.proxyUpstream),
    };
    // 旧字段只读一次，不再写回：updateUrl → update.selfHostedBase；updateSourceOrder/githubRepo 丢弃。
    const legacyBag = merged as unknown as Record<string, unknown>;
    delete legacyBag.updateUrl;
    delete legacyBag.updateSourceOrder;
    delete legacyBag.githubRepo;
    return merged;
  }

  private validate(settings: AppSettings): void {
    if (!TIERS.includes(settings.tier)) throw new Error('套餐档位无效');
    if (!Number.isInteger(settings.carpoolSize) || settings.carpoolSize < 1 || settings.carpoolSize > 10) {
      throw new Error('套餐人数需在 1 到 10 之间');
    }
    if (
      !Number.isInteger(settings.refreshIntervalMs) ||
      settings.refreshIntervalMs < 60_000 ||
      settings.refreshIntervalMs > 86_400_000
    ) {
      throw new Error('刷新间隔需在 1 分钟到 24 小时之间');
    }
    if (
      typeof settings.defaultCapPct !== 'number' ||
      !Number.isFinite(settings.defaultCapPct) ||
      settings.defaultCapPct <= 0 ||
      settings.defaultCapPct > 1
    ) {
      throw new Error('默认上限比例需在 0 到 1 之间');
    }
    if (typeof settings.autoLaunch !== 'boolean') throw new Error('开机自启参数无效');
    if (typeof settings.autoRewritePortOnAdopt !== 'boolean') {
      throw new Error('端口联动改写开关参数无效');
    }
    if (settings.authScheme !== 'raw' && settings.authScheme !== 'bearer') {
      throw new Error('认证方式无效');
    }
    this.validateProxy(settings);
    this.validateBilling(settings.billing);
    this.validateUpdateConfig(settings.update);
  }

  private validateProxy(settings: AppSettings): void {
    if (typeof settings.proxyEnabled !== 'boolean') throw new Error('代理开关参数无效');
    if (
      !Number.isInteger(settings.proxyPort) ||
      settings.proxyPort < MIN_PORT ||
      settings.proxyPort > MAX_PORT
    ) {
      throw new Error(`代理端口需在 ${MIN_PORT} 到 ${MAX_PORT} 之间`);
    }
    if (!UPSTREAMS.includes(settings.proxyUpstream)) throw new Error('上游类型无效');
    if (typeof settings.proxyUpstreamCustom !== 'string' || settings.proxyUpstreamCustom.length > 500) {
      throw new Error('自定义上游地址无效');
    }
    if (settings.proxyUpstreamCustom.trim()) {
      this.assertHttps(settings.proxyUpstreamCustom, '自定义上游');
    }
  }

  private validateBilling(billing: BillingConfig): void {
    if (!billing || (billing.mode !== 'prompts' && billing.mode !== 'points')) {
      throw new Error('计费口径无效');
    }
    if (!billing.overrides || typeof billing.overrides !== 'object' || Array.isArray(billing.overrides)) {
      throw new Error('模型倍率覆盖格式无效');
    }
    for (const [model, override] of Object.entries(billing.overrides)) {
      if (!/^[\w.:\-/]{1,80}$/.test(model)) throw new Error('模型名称无效');
      if (!override || typeof override !== 'object') throw new Error('模型倍率覆盖格式无效');
      if (override.prompts) {
        this.assertCoefficient(override.prompts.normal, 'prompts 非高峰倍率');
        this.assertCoefficient(override.prompts.peak, 'prompts 高峰倍率');
      }
      if (override.points) {
        this.assertCoefficient(override.points.input, 'points input 系数');
        this.assertCoefficient(override.points.cachedInput, 'points cachedInput 系数');
        this.assertCoefficient(override.points.output, 'points output 系数');
      }
    }
    if (billing.planTotalsOverride !== null) {
      const totals = billing.planTotalsOverride;
      if (
        !totals ||
        !Number.isFinite(totals.weekly) ||
        totals.weekly <= 0 ||
        !Number.isFinite(totals.fiveHour) ||
        totals.fiveHour <= 0
      ) {
        throw new Error('自定义套餐总量无效');
      }
    }
  }

  private validateUpdateConfig(update: UpdateConfig): void {
    if (!update || typeof update !== 'object') throw new Error('更新源配置无效');
    if (!Array.isArray(update.order)) throw new Error('更新源顺序无效');
    const seen: Set<string> = new Set();
    for (const source of update.order) {
      if (!UPDATE_SOURCES.includes(source)) throw new Error('更新源类型无效');
      if (seen.has(source)) throw new Error('更新源顺序不能重复');
      seen.add(source);
    }
    if (typeof update.githubBase !== 'string' || update.githubBase.length > 300) {
      throw new Error('GitHub 更新地址格式无效');
    }
    const githubBase: string = update.githubBase.trim();
    if (githubBase && !GITHUB_BASE_PATTERN.test(githubBase)) {
      throw new Error('GitHub 更新地址需形如 https://github.com/<owner>/<repo>/releases/latest/download/');
    }
    this.validateUpdateUrl(update.selfHostedBase);
  }

  private assertCoefficient(value: number | undefined, label: string): void {
    if (value === undefined) return;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_COEFFICIENT) {
      throw new Error(`${label}需为 0 到 ${MAX_COEFFICIENT} 之间的数字`);
    }
  }

  private assertHttps(value: string, label: string): void {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error(`${label}地址格式不正确`);
    }
    if (parsed.protocol !== 'https:') throw new Error(`${label}必须使用 HTTPS`);
  }

  private validateUpdateUrl(value: string): void {
    if (typeof value !== 'string' || value.length === 0 || value.length > 500) {
      throw new Error('自建更新源地址无效');
    }
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error('自建更新源地址格式不正确');
    }
    if (parsed.protocol !== 'https:') throw new Error('自建更新源必须使用 HTTPS');
    const hostname: string = parsed.hostname.toLowerCase();
    const allowed: boolean = ALLOWED_UPDATE_HOSTS.some(
      (host: string) => hostname === host || hostname.endsWith(`.${host}`),
    );
    if (!allowed) throw new Error('自建更新源主机不在白名单内');
  }
}
