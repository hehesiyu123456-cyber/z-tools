import type { TierName, WarnLevel } from './ipcTypes';

/** 公式唯一真源：额度点 = 请求次数 × 系数；U_plan = T×(1-R)；C = T×p。 */
export const WARN_WARNING_PCT = 80;
export const WARN_DANGER_PCT = 100;
export const PEAK_START_HOUR = 14;
export const PEAK_END_HOUR = 18;
export const DEFAULT_EPSILON = 1;

/** 档位总量：周 / 5h。 */
export const TIER_TOTALS: Record<TierName, { weekly: number; fiveHour: number }> = {
  Lite: { weekly: 400, fiveHour: 80 },
  Pro: { weekly: 2000, fiveHour: 400 },
  Max: { weekly: 8000, fiveHour: 1600 },
};

/** 模型系数表：非高峰 / 高峰。 */
export const MODEL_COEFFICIENTS: Record<string, { normal: number; peak: number }> = {
  'GLM-5.3': { normal: 1, peak: 3 },
  'GLM-5.3-Flash': { normal: 0.4, peak: 1.2 },
};

export function quotasForTier(tier: TierName): { weekly: number; fiveHour: number } {
  return TIER_TOTALS[tier] ?? TIER_TOTALS.Max;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function round(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor: number = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 套餐已用额度点：U_plan = T × (1 - R)。 */
export function planUsedPoints(totalPoints: number, remainRatio: number): number {
  return round(totalPoints * (1 - clamp01(remainRatio)), 2);
}

/** 个人软上限：C = T × p，p 以套餐总量为基准。 */
export function softCap(totalPoints: number, p: number): number {
  const ratio: number = clamp01(p);
  return round(totalPoints * ratio, 2);
}

/** 公平份额参考线：S = T / N，只展示不作红线。 */
export function fairShare(totalPoints: number, carpoolSize: number): number {
  const size: number = Number.isFinite(carpoolSize) && carpoolSize > 0 ? carpoolSize : 2;
  return round(totalPoints / size, 2);
}

/** 占用比百分数。 */
export function occupancyPct(usedPoints: number, capPoints: number): number {
  if (!Number.isFinite(capPoints) || capPoints <= 0) return 0;
  return round((usedPoints / capPoints) * 100, 2);
}

export function warnLevelOf(occupancyPercent: number): WarnLevel {
  if (!Number.isFinite(occupancyPercent)) return 'normal';
  if (occupancyPercent >= WARN_DANGER_PCT) return 'danger';
  if (occupancyPercent >= WARN_WARNING_PCT) return 'warning';
  return 'normal';
}

export function occupancyColor(level: WarnLevel): string {
  if (level === 'danger') return 'error.main';
  if (level === 'warning') return 'warning.main';
  return 'primary.main';
}

export function occupancyColorByPct(occupancyPercent: number, dangerAt = WARN_DANGER_PCT): string {
  if (!Number.isFinite(occupancyPercent)) return 'primary.main';
  if (occupancyPercent >= dangerAt) return 'error.main';
  if (occupancyPercent >= WARN_WARNING_PCT) return 'warning.main';
  return 'primary.main';
}

/** 额度点格式化：整数不带小数，零点几保留一位。 */
export function formatPoints(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const absolute: number = Math.abs(value);
  if (absolute > 0 && absolute < 1) return value.toFixed(1);
  if (absolute >= 1e4) return `${(value / 1e4).toFixed(2)} 万`;
  return Math.round(value).toLocaleString('zh-CN');
}

/** 距红线文案：中性描述，不下归属结论。 */
export function redlineText(remaining: number, level: WarnLevel): string {
  if (level === 'danger') return '已碰我的软上限（红线），建议停止调用或联系号主。';
  if (level === 'warning') return `距红线还剩 ${formatPoints(remaining)} 额度点，请留意后续调用。`;
  return `距红线还剩 ${formatPoints(remaining)} 额度点。`;
}

/** 高峰：周一~周五 14:00 ≤ hour < 18:00；周末全天非高峰。weekday 与 Date.getDay() 对齐：0=周日。 */
export function isPeakAt(weekday: number, hour: number): boolean {
  return weekday >= 1 && weekday <= 5 && hour >= PEAK_START_HOUR && hour < PEAK_END_HOUR;
}

export function peakBadge(isPeak: boolean): string {
  return isPeak ? '高峰时段' : '非高峰时段';
}

export function countdownText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '已回满 / 即将重置';
  const hours: number = Math.floor(seconds / 3600);
  const minutes: number = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours} 小时 ${minutes} 分后回补`;
  return `${minutes} 分钟后回补`;
}

/**
 * 数据来源角标：套餐级与个人级永远分开。
 * 只描述「数据从哪来」，不描述账号怎么分——套餐怎么分配不是软件该对外解释的事。
 */
export function sourceLabel(scope: string, source: string): string {
  if (scope === 'plan' && source === 'api') return '套餐级 · API 直返';
  if (scope === 'plan' && source === 'cache') return '套餐级 · 本地缓存';
  if (scope === 'plan' && source === 'estimated') return '套餐级 · 无服务端额度数据';
  return '个人级 · 账本归集 · 估算';
}

/** 单次请求消耗系数。 */
export function coefficientOf(model: string, isPeak: boolean): number {
  const entry = MODEL_COEFFICIENTS[model] ?? MODEL_COEFFICIENTS['GLM-5.3'];
  return isPeak ? entry.peak : entry.normal;
}

/** 估算额度点 = 请求次数 × 系数。 */
export function estimatePoints(model: string, requests: number, isPeak: boolean): number {
  if (!Number.isFinite(requests) || requests < 0) return 0;
  return round(requests * coefficientOf(model, isPeak), 2);
}
