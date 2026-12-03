import type {
  LedgerRowDTO,
  ModelUsageBucketDTO,
  ModelUsageDTO,
  ModelUsageSeriesDTO,
  ModelUsageSummaryDTO,
  UsageRange,
} from '../../shared/ipcTypes';
import { emptyUsage } from '../../shared/billing';
import type { LedgerStore } from './ledgerStore';

/** 面板三个口径；未知值一律回落 7d。 */
export const USAGE_RANGES: readonly UsageRange[] = ['today', '7d', '30d'];

const RANGE_DAYS: Record<UsageRange, number> = { today: 1, '7d': 7, '30d': 30 };

/**
 * 本地日期键 YYYY-MM-DD。
 * 必须按本机时区分桶：用 UTC 的话，晚上 8 点后的请求会被算到「明天/昨天」，跨零点尤其明显。
 */
export function localDateKey(date: Date): string {
  if (Number.isNaN(date.getTime())) return '';
  const year: number = date.getFullYear();
  const month: string = String(date.getMonth() + 1).padStart(2, '0');
  const day: string = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 最近 count 天的本地日期键，末位为 today；跨月/跨年由 Date 构造器自动进位。 */
export function localDayKeys(today: Date, count: number): string[] {
  const total: number = Math.max(1, Math.floor(Number.isFinite(count) ? count : 1));
  const keys: string[] = [];
  for (let offset: number = total - 1; offset >= 0; offset -= 1) {
    const cursor: Date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
    keys.push(localDateKey(cursor));
  }
  return keys;
}

function round4(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10_000) / 10_000;
}

function safeCount(value: unknown): number {
  const numeric: number = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.floor(numeric);
}

export interface ModelUsageQuery {
  range?: unknown;
  providerId?: string;
}

export interface ModelUsageServiceDeps {
  ledgerStore: LedgerStore;
  /** 测试注入固定「今天」，保证分桶可断言。 */
  now?: () => Date;
}

/**
 * 按模型用量聚合：只读本地账本 kind='request' 行，不联网、不读 K、不做任何写操作。
 * 金额口径无关（只统计 token 数），因此 prompts / points 两种计费模式结果一致。
 */
export class ModelUsageService {
  private readonly ledgerStore: LedgerStore;
  private readonly now: () => Date;

  constructor(deps: ModelUsageServiceDeps) {
    this.ledgerStore = deps.ledgerStore;
    this.now = deps.now ?? (() => new Date());
  }

  aggregate(query: ModelUsageQuery = {}): ModelUsageDTO {
    const range: UsageRange = USAGE_RANGES.includes(query.range as UsageRange)
      ? (query.range as UsageRange)
      : '7d';
    const today: Date = this.now();
    const days: string[] = localDayKeys(today, RANGE_DAYS[range]);

    const dayIndex = new Map<string, number>();
    days.forEach((key: string, index: number) => dayIndex.set(key, index));

    const rows: LedgerRowDTO[] = this.ledgerStore
      .query({ kind: 'request', providerId: query.providerId || undefined })
      .filter((row: LedgerRowDTO) => dayIndex.has(localDateKey(new Date(row.ts))));

    const buckets = new Map<string, ModelUsageBucketDTO>();
    const perModelDays = new Map<string, number[]>();
    let totalTokens: number = 0;
    let inputSum: number = 0;
    let cacheReadSum: number = 0;
    let offPeakCount: number = 0;

    for (const row of rows) {
      const usage = row.usage ?? emptyUsage();
      const model: string = (row.model ?? '').trim() || 'unknown';
      const input: number = safeCount(usage.inputTokens);
      const cacheRead: number = safeCount(usage.cachedInputTokens);
      const cacheCreation: number = safeCount(usage.cacheCreationTokens);
      const output: number = safeCount(usage.outputTokens);
      const total: number = input + cacheRead + cacheCreation + output;

      const bucket: ModelUsageBucketDTO = buckets.get(model) ?? {
        model,
        input: 0,
        output: 0,
        cacheRead: 0,
        total: 0,
      };
      bucket.input += input;
      bucket.output += output;
      bucket.cacheRead += cacheRead;
      bucket.total += total;
      buckets.set(model, bucket);

      const index: number | undefined = dayIndex.get(localDateKey(new Date(row.ts)));
      if (index !== undefined) {
        const data: number[] = perModelDays.get(model) ?? days.map(() => 0);
        data[index] += total;
        perModelDays.set(model, data);
      }

      totalTokens += total;
      inputSum += input;
      cacheReadSum += cacheRead;
      if (row.isPeak === false) offPeakCount += 1;
    }

    const models: ModelUsageBucketDTO[] = [...buckets.values()].sort(
      (left: ModelUsageBucketDTO, right: ModelUsageBucketDTO) =>
        right.total - left.total || left.model.localeCompare(right.model),
    );

    const series: ModelUsageSeriesDTO[] = models.map((bucket: ModelUsageBucketDTO) => ({
      model: bucket.model,
      data: perModelDays.get(bucket.model) ?? days.map(() => 0),
    }));

    const requestCount: number = rows.length;
    const summary: ModelUsageSummaryDTO = {
      totalTokens,
      avgPerDay: days.length > 0 ? Math.round(totalTokens / days.length) : 0,
      cacheHitRate: inputSum + cacheReadSum > 0 ? round4(cacheReadSum / (inputSum + cacheReadSum)) : 0,
      offPeakRatio: requestCount > 0 ? round4(offPeakCount / requestCount) : 0,
    };

    return { range, days, models, series, summary, requestCount };
  }
}
