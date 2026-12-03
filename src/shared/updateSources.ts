import type {
  UpdateConfig,
  UpdateSourceAttempt,
  UpdateSourceId,
} from './ipcTypes';

/** 有效更新源：order 里 base 非空的项；只剩一个就只查一个，不算降级。 */
export interface EffectiveSource {
  id: UpdateSourceId;
  url: string;
}

export interface Candidate {
  source: UpdateSourceId;
  url: string;
  version: string;
}

export interface SourceEvaluation {
  /** 版本最大者；同版本按 order 靠前；无成功源时为 null */
  best: Candidate | null;
  attempts: UpdateSourceAttempt[];
  /** 版本可比较，且 best 高于当前版本 */
  updateAvailable: boolean;
  /** 全部失败时的人类可读摘要；有候选时为空串 */
  failureSummary: string;
}

/** 语义化版本比较：主体按数字段逐位比较；主体相同则正式版 > 预发布版。 */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string): { core: number[]; pre: string } => {
    const text: string = String(value ?? '')
      .trim()
      .replace(/^v/i, '')
      .split('+')[0];
    const dash: number = text.indexOf('-');
    const coreText: string = dash >= 0 ? text.slice(0, dash) : text;
    const pre: string = dash >= 0 ? text.slice(dash + 1) : '';
    const core: number[] = coreText.split('.').map((part: string) => {
      const match: RegExpMatchArray | null = part.match(/^\d+/);
      return match ? Number(match[0]) : 0;
    });
    return { core, pre };
  };

  const left = parse(a);
  const right = parse(b);
  const length: number = Math.max(left.core.length, right.core.length);
  for (let index = 0; index < length; index += 1) {
    const l: number = left.core[index] ?? 0;
    const r: number = right.core[index] ?? 0;
    if (l > r) return 1;
    if (l < r) return -1;
  }
  // 主体相同：正式版（无预发布后缀）更高
  if (!left.pre && !right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  if (left.pre === right.pre) return 0;
  return left.pre > right.pre ? 1 : -1;
}

/** order 过滤空 base → 有效源；两源都空则抛错（绝不静默用打包默认值）。 */
export function buildEffectiveSources(config: UpdateConfig): EffectiveSource[] {
  const order: UpdateSourceId[] =
    Array.isArray(config?.order) && config.order.length > 0
      ? config.order
      : ['github', 'selfhosted'];
  const seen: Set<UpdateSourceId> = new Set();
  const sources: EffectiveSource[] = [];
  for (const id of order) {
    if (seen.has(id)) continue;
    seen.add(id);
    const raw: string = id === 'github' ? config.githubBase : config.selfHostedBase;
    const url: string = String(raw ?? '').trim();
    if (!url) continue;
    sources.push({ id, url });
  }
  if (sources.length === 0) throw new Error('未配置更新源：请在设置里填写 GitHub 或自建更新地址');
  return sources;
}

/**
 * 纯编排：两源都查（各自独立 try/catch 互不中断）→ 取版本最大 → 同版本按 order 靠前。
 * 只用注入的 checkOne，便于单测覆盖「GitHub 1.1.0 vs 自建 1.2.0 必须选 1.2.0」。
 */
export async function evaluateSources(
  sources: EffectiveSource[],
  currentVersion: string,
  checkOne: (source: EffectiveSource) => Promise<string>,
): Promise<SourceEvaluation> {
  const attempts: UpdateSourceAttempt[] = [];
  const candidates: Candidate[] = [];

  for (const source of sources) {
    try {
      const version: string = await checkOne(source);
      if (!version) {
        attempts.push({
          source: source.id,
          url: source.url,
          ok: false,
          version: null,
          reason: '响应缺少版本号',
        });
        continue;
      }
      attempts.push({ source: source.id, url: source.url, ok: true, version, reason: '' });
      candidates.push({ source: source.id, url: source.url, version });
    } catch (error: unknown) {
      attempts.push({
        source: source.id,
        url: source.url,
        ok: false,
        version: null,
        reason: describeError(error),
      });
    }
  }

  if (candidates.length === 0) {
    return {
      best: null,
      attempts,
      updateAvailable: false,
      failureSummary: `更新源均不可达：${attempts
        .map((item: UpdateSourceAttempt) => `${labelOf(item.source)}（${item.reason}）`)
        .join('；')}`,
    };
  }

  let best: Candidate = candidates[0];
  for (const candidate of candidates.slice(1)) {
    const order: number = compareVersions(candidate.version, best.version);
    if (order > 0) {
      best = candidate;
      continue;
    }
    // 版本相同 → 保留 order 靠前的那个（sources 已按 order 排列，先到先得）
    if (order === 0) continue;
  }

  return {
    best,
    attempts,
    updateAvailable: compareVersions(best.version, currentVersion) > 0,
    failureSummary: '',
  };
}

export function labelOf(source: UpdateSourceId): string {
  return source === 'github' ? 'GitHub 源' : '自建源';
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const message: string = error.message || error.name;
    const httpMatch: RegExpMatchArray | null = message.match(/\b(4\d{2}|5\d{2})\b/);
    if (httpMatch) return `HTTP ${httpMatch[1]}`;
    return message.slice(0, 120);
  }
  return String(error ?? '未知错误').slice(0, 120);
}
