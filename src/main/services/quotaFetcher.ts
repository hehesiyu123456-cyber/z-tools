import { net } from 'electron';
import { clamp01 } from '../../shared/quotaRules';

export const QUOTA_ENDPOINT = 'https://open.bigmodel.cn/api/monitor/usage/quota/limit';

export interface RawQuota {
  fiveHourRemainRatio: number;
  weeklyRemainRatio: number;
  fiveHourResetSeconds: number | null;
  weeklyResetSeconds: number | null;
  level: 'lite' | 'pro' | 'max' | null;
  source: 'exact' | 'fallback';
}

export interface QuotaFieldMap {
  fiveHour?: string;
  weekly?: string;
  resetSeconds?: string;
}

interface FetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

interface NumericCandidate {
  path: string;
  value: number;
}

interface LimitItem {
  type?: unknown;
  unit?: unknown;
  number?: unknown;
  percentage?: unknown;
  nextResetTime?: unknown;
}

const FIVE_HOUR_UNIT = 3;
const FIVE_HOUR_NUMBER = 5;
const WEEKLY_UNIT = 6;
const WEEKLY_NUMBER = 1;

const STRONG_RATIO_PATTERN = /(remain|remaining|left|available|unused|surplus|余数|剩余)/i;
const GENERIC_RATIO_PATTERN = /(ratio|percent|percentage|proportion|比例|余量)/i;
const FIVE_HOUR_PATTERN = /(fivehour|five_hour|five-hour|5h|hourwindow|shortwindow)/i;
const WEEKLY_PATTERN = /(week|weekly|7d|seven|weekwindow)/i;
const TIME_PATTERN = /(reset|expire|countdown|ttl|timestamp|time)/i;
const TIME_LIMIT_PATTERN = /(timelimit|time_limit|mcp)/i;
const RESET_PATH_PATTERN = /(nextresettime|next_reset_time|reset_?time|resettime)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeLevel(value: unknown): 'lite' | 'pro' | 'max' | null {
  if (typeof value !== 'string') return null;
  const lower: string = value.toLowerCase();
  if (lower === 'lite' || lower === 'pro' || lower === 'max') return lower;
  return null;
}

/** 额度接口只由主进程访问，渲染进程零网络。 */
export class QuotaFetcher {
  async fetch(apiKey: string, scheme: 'raw' | 'bearer', fieldMap?: QuotaFieldMap): Promise<RawQuota> {
    const authorization: string = scheme === 'bearer' ? `Bearer ${apiKey}` : apiKey;
    let response: FetchResponse;
    try {
      response = await net.fetch(QUOTA_ENDPOINT, {
        method: 'GET',
        headers: {
          Authorization: authorization,
          Accept: 'application/json',
          'User-Agent': 'Z-tools-Desktop/1.0',
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error: unknown) {
      const detail: string = error instanceof Error ? error.message : '未知网络错误';
      throw new Error(`额度接口请求失败：${detail.slice(0, 120)}`);
    }

    if (!response.ok) throw new Error(`额度接口返回 HTTP ${response.status}`);

    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new Error('额度接口响应读取失败');
    }
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      throw new Error('额度接口返回格式异常');
    }
    return this.parseRemainRatio(body, fieldMap);
  }

  /**
   * 主路径：按 data.limits[] 的 type/unit/number 精确定位。
   * 5h = TOKENS_LIMIT/unit=3/number=5；周 = TOKENS_LIMIT/unit=6/number=1；
   * TIME_LIMIT 为 MCP 工具月度池，与 coding 额度无关，忽略。
   */
  parseRemainRatio(body: unknown, fieldMap?: QuotaFieldMap): RawQuota {
    const exact: RawQuota | null = this.parseExact(body);
    if (exact) return exact;
    return this.parseFallback(body, fieldMap);
  }

  private parseExact(body: unknown): RawQuota | null {
    if (!isRecord(body) || !isRecord(body.data)) return null;
    const data = body.data as Record<string, unknown>;
    if (!Array.isArray(data.limits) || data.limits.length === 0) return null;

    const items: LimitItem[] = data.limits.filter(isRecord) as LimitItem[];
    const fiveHour: LimitItem | undefined = items.find(
      (item: LimitItem) =>
        item.type === 'TOKENS_LIMIT' && item.unit === FIVE_HOUR_UNIT && item.number === FIVE_HOUR_NUMBER,
    );
    const weekly: LimitItem | undefined = items.find(
      (item: LimitItem) =>
        item.type === 'TOKENS_LIMIT' && item.unit === WEEKLY_UNIT && item.number === WEEKLY_NUMBER,
    );
    if (!fiveHour || !weekly) return null;

    return {
      fiveHourRemainRatio: this.ratioFromPercentage(fiveHour.percentage),
      weeklyRemainRatio: this.ratioFromPercentage(weekly.percentage),
      fiveHourResetSeconds: this.resetSecondsOf(fiveHour.nextResetTime),
      weeklyResetSeconds: this.resetSecondsOf(weekly.nextResetTime),
      level: normalizeLevel(data.level),
      source: 'exact',
    };
  }

  /** 回退路径：接口改版时按字段名/窗口关键词兜底，不使用 TIME_LIMIT。 */
  private parseFallback(body: unknown, fieldMap?: QuotaFieldMap): RawQuota {
    const candidates: NumericCandidate[] = [];
    this.collectCandidates(body, '', candidates, 0);

    const ignoredPrefixes: string[] = this.timeLimitPrefixes(body);
    const usable: NumericCandidate[] = candidates.filter(
      (candidate: NumericCandidate) =>
        !ignoredPrefixes.some((prefix: string) => candidate.path.startsWith(prefix)),
    );

    const fiveHour: number = this.pickRatio(usable, FIVE_HOUR_PATTERN, fieldMap?.fiveHour);
    const weekly: number = this.pickRatio(usable, WEEKLY_PATTERN, fieldMap?.weekly);
    const resets: Array<number | null> = this.pickResetSeconds(usable, fieldMap?.resetSeconds);
    const data: Record<string, unknown> | null = isRecord(body) && isRecord(body.data) ? body.data : null;

    return {
      fiveHourRemainRatio: fiveHour,
      weeklyRemainRatio: weekly,
      fiveHourResetSeconds: resets[0] ?? null,
      weeklyResetSeconds: resets[1] ?? null,
      level: normalizeLevel(data?.level),
      source: 'fallback',
    };
  }

  private ratioFromPercentage(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
    const percentage: number = Math.min(100, Math.max(0, value));
    return clamp01(1 - percentage / 100);
  }

  private resetSecondsOf(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
    const milliseconds: number = value > 1e12 ? value : value > 1e9 ? value * 1000 : 0;
    if (!milliseconds) return null;
    return Math.max(0, Math.round((milliseconds - Date.now()) / 1000));
  }

  private timeLimitPrefixes(body: unknown): string[] {
    if (!isRecord(body) || !isRecord(body.data) || !Array.isArray(body.data.limits)) return [];
    const prefixes: string[] = [];
    body.data.limits.forEach((item: unknown, index: number) => {
      if (isRecord(item) && item.type === 'TIME_LIMIT') prefixes.push(`data.limits[${index}]`);
    });
    return prefixes;
  }

  private collectCandidates(
    node: unknown,
    path: string,
    output: NumericCandidate[],
    depth: number,
  ): void {
    if (depth > 8 || output.length >= 400) return;
    if (typeof node === 'number' && Number.isFinite(node)) {
      output.push({ path, value: node });
      return;
    }
    if (Array.isArray(node)) {
      node.slice(0, 12).forEach((item: unknown, index: number) => {
        this.collectCandidates(item, `${path}[${index}]`, output, depth + 1);
      });
      return;
    }
    if (isRecord(node)) {
      for (const [key, value] of Object.entries(node)) {
        const nextPath: string = path ? `${path}.${key}` : key;
        this.collectCandidates(value, nextPath, output, depth + 1);
      }
    }
  }

  private pickRatio(
    candidates: NumericCandidate[],
    windowPattern: RegExp,
    explicitPath?: string,
  ): number {
    if (explicitPath) {
      const explicit: NumericCandidate | undefined = candidates.find(
        (candidate: NumericCandidate) =>
          candidate.path === explicitPath || candidate.path.endsWith(`.${explicitPath}`),
      );
      if (explicit) return this.normalizeFallbackRatio(explicit.path, explicit.value);
    }

    const ratios: NumericCandidate[] = candidates.filter(
      (candidate: NumericCandidate) =>
        (GENERIC_RATIO_PATTERN.test(candidate.path) || STRONG_RATIO_PATTERN.test(candidate.path)) &&
        !TIME_PATTERN.test(candidate.path) &&
        !TIME_LIMIT_PATTERN.test(candidate.path),
    );
    const inWindow: NumericCandidate[] = ratios.filter((candidate: NumericCandidate) =>
      windowPattern.test(candidate.path),
    );
    const strong: NumericCandidate[] = inWindow.filter((candidate: NumericCandidate) =>
      STRONG_RATIO_PATTERN.test(candidate.path),
    );
    const pool: NumericCandidate[] = strong.length > 0 ? strong : inWindow;

    if (pool.length > 0) {
      const sorted: NumericCandidate[] = [...pool].sort(
        (left: NumericCandidate, right: NumericCandidate) =>
          Number(TIME_PATTERN.test(left.path)) - Number(TIME_PATTERN.test(right.path)) ||
          left.path.length - right.path.length,
      );
      return this.normalizeFallbackRatio(sorted[0].path, sorted[0].value);
    }

    const fallback: NumericCandidate[] = ratios.slice(0, 2);
    const index: number = windowPattern === WEEKLY_PATTERN ? Math.min(1, fallback.length - 1) : 0;
    if (fallback.length === 0) return 0;
    return this.normalizeFallbackRatio(fallback[Math.max(0, index)].path, fallback[Math.max(0, index)].value);
  }

  private pickResetSeconds(
    candidates: NumericCandidate[],
    explicitPath?: string,
  ): Array<number | null> {
    if (explicitPath) {
      const explicit: NumericCandidate | undefined = candidates.find(
        (candidate: NumericCandidate) =>
          candidate.path === explicitPath || candidate.path.endsWith(`.${explicitPath}`),
      );
      if (explicit) return [this.resetSecondsOf(explicit.value), null];
    }
    const resets: Array<number | null> = candidates
      .filter((candidate: NumericCandidate) => RESET_PATH_PATTERN.test(candidate.path))
      .map((candidate: NumericCandidate) => this.resetSecondsOf(candidate.value))
      .filter((value: number | null): value is number => value !== null);
    return [resets[0] ?? null, resets[1] ?? null];
  }

  /**
   * 回退路径的百分比语义：字段名恰为 percentage/percent/ratio 时，0–100 一律除以 100；
   * 仅 >100 视为异常归一到 1。绝不再出现 1% 被当成 100% 的分支。
   */
  private normalizeFallbackRatio(path: string, value: number): number {
    if (!Number.isFinite(value)) return 0;
    const fieldName: string = path
      .split('.')
      .pop()
      ?.replace(/\[\d+\]$/, '')
      .toLowerCase() ?? '';
    if (fieldName === 'percentage' || fieldName === 'percent') {
      if (value >= 100) return 0;
      if (value <= 0) return 1;
      return clamp01(1 - value / 100);
    }
    if (fieldName === 'ratio') {
      if (value >= 100) return 0;
      if (value <= 0) return 1;
      return clamp01(value / 100);
    }
    if (value > 100) return 1;
    return clamp01(value);
  }
}
