import { MODEL_COEFFICIENTS } from './quotaRules';
import type {
  BillingConfig,
  BillingMode,
  ModelRateOverride,
  PointsCoefficient,
  RequestCost,
  TokenUsage,
} from './ipcTypes';

/**
 * 官方 token 积分加权系数（docs.bigmodel.cn《套餐概览》）。
 * 换算基准：额度点系数由官方「元/百万 token」单价按统一折算率线性换算而来，
 * 因此同表的 output/input 恒为 ≈3.47（3.46–3.48）、cachedInput ≈ input/4；
 * 新增模型必须保持该比例，否则说明单价抄错了（billingEngine 测试会断言该不变式）。
 */
export const POINTS_COEFFICIENTS: Record<string, PointsCoefficient> = {
  'GLM-5.3': { input: 6.9, cachedInput: 1.7, output: 24 },
  'GLM-5.3-Flash': { input: 2.3, cachedInput: 0.56, output: 8 },
  // GLM-5.4：4.6 / 1.1 / 16.0，output/input = 16 ÷ 4.6 = 3.478
  'GLM-5.4': { input: 4.6, cachedInput: 1.1, output: 16.0 },
  // GLM-5.3-FlashX（轻量加速档）：5.77 / 1.4 / 20.0，output/input = 20 ÷ 5.77 = 3.466
  'GLM-5.3-FlashX': { input: 5.77, cachedInput: 1.4, output: 20.0 },
};

/** MCP：调用次数 × Output 系数；代理路径暂不产生，仅保留公式。 */
export const MCP_OUTPUT_COEFFICIENT = 1.2;

const FALLBACK_MODEL = 'GLM-5.3';

/** 默认 prompts 口径：贴合 V2 Max 实际扣减。 */
export function createDefaultBillingConfig(): BillingConfig {
  return { mode: 'prompts', overrides: {}, planTotalsOverride: null };
}

export function emptyUsage(): TokenUsage {
  return { inputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0 };
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * 模型名归一化：FlashX / Flash / 5.4 / 5.x 家族统一到内置系数键。
 * 判定顺序敏感：flashx 必须先于 flash（否则 'glm-5.3-flashx' 会被当成 Flash），
 * 5.4 必须先于家族通配（否则 'glm-5.4' 会落到 GLM-5.3 行）。
 * `glm4.5` 这类缺横线的旧写法仍按 GLM-5.x 家族行处理：宁可沿用中等系数，
 * 也不把旧模型套到 5.4 的高价行上多扣。
 */
export function normalizeModel(model: string): string {
  const text: string = String(model ?? '').trim();
  const lower: string = text.toLowerCase();
  if (lower.includes('flashx') || lower.includes('flash-x')) return 'GLM-5.3-FlashX';
  if (lower.includes('flash')) return 'GLM-5.3-Flash';
  if (lower.includes('glm-5.4') || lower.includes('glm5.4')) return 'GLM-5.4';
  if (
    lower.includes('glm-5.3') ||
    lower.includes('glm-5') ||
    lower.includes('glm5') ||
    lower.includes('glm4.5')
  ) {
    return 'GLM-5.3';
  }
  return text || 'unknown';
}

/** 高峰判定固定 UTC+8，不受本机时区影响：周一~周五 14:00 ≤ h < 18:00。 */
export function isPeakAtUtc8(date: Date = new Date()): boolean {
  const utc8: Date = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const day: number = utc8.getUTCDay();
  const hour: number = utc8.getUTCHours();
  return day >= 1 && day <= 5 && hour >= 14 && hour < 18;
}

export function promptsCoefficient(
  model: string,
  isPeak: boolean,
  overrides: Record<string, ModelRateOverride> = {},
): { value: number; source: 'default' | 'override' | 'fallback' } {
  const normalized: string = normalizeModel(model);
  const override: ModelRateOverride | undefined = overrides[normalized];
  if (override?.prompts) {
    const candidate: number = isPeak ? override.prompts.peak : override.prompts.normal;
    if (finiteNonNegative(candidate)) return { value: candidate, source: 'override' };
  }
  const builtin = MODEL_COEFFICIENTS[normalized];
  if (builtin) return { value: isPeak ? builtin.peak : builtin.normal, source: 'default' };
  const fallback = MODEL_COEFFICIENTS[FALLBACK_MODEL];
  return { value: isPeak ? fallback.peak : fallback.normal, source: 'fallback' };
}

export function pointsCoefficient(
  model: string,
  overrides: Record<string, ModelRateOverride> = {},
): { value: PointsCoefficient; source: 'default' | 'override' | 'fallback' } {
  const normalized: string = normalizeModel(model);
  const override: ModelRateOverride | undefined = overrides[normalized];
  const builtin: PointsCoefficient | undefined = POINTS_COEFFICIENTS[normalized];
  const base: PointsCoefficient = builtin ?? POINTS_COEFFICIENTS[FALLBACK_MODEL];
  let source: 'default' | 'override' | 'fallback' = builtin ? 'default' : 'fallback';

  const result: PointsCoefficient = { ...base };
  if (override?.points) {
    let overridden: boolean = false;
    if (finiteNonNegative(override.points.input)) {
      result.input = override.points.input;
      overridden = true;
    }
    if (finiteNonNegative(override.points.cachedInput)) {
      result.cachedInput = override.points.cachedInput;
      overridden = true;
    }
    if (finiteNonNegative(override.points.output)) {
      result.output = override.points.output;
      overridden = true;
    }
    if (overridden) source = 'override';
  }
  return { value: result, source };
}

/**
 * 两口径统一计算入口。
 * prompts: points = 1 × coefficient(model, isPeak)
 * points : base = (input×Ci + cached×Cc + cacheCreation×Ci + output×Co) / 10000
 *          points = base × (isPeak ? 1 : 0.5)
 */
export function computeRequestCost(
  usage: TokenUsage,
  model: string,
  date: Date,
  config: BillingConfig,
): RequestCost {
  const normalized: string = normalizeModel(model);
  const isPeak: boolean = isPeakAtUtc8(date);
  const mode: BillingMode = config.mode === 'points' ? 'points' : 'prompts';

  if (mode === 'prompts') {
    const { value: coefficient, source } = promptsCoefficient(normalized, isPeak, config.overrides);
    const points: number = round2(coefficient);
    return {
      model: normalized,
      isPeak,
      mode,
      points,
      usage: { ...usage },
      breakdown: { inputPoints: points, cachedPoints: 0, outputPoints: 0 },
      coefficientSource: source,
    };
  }

  const { value: coefficients, source } = pointsCoefficient(normalized, config.overrides);
  const factor: number = isPeak ? 1 : 0.5;
  const inputBase: number = ((usage.inputTokens + usage.cacheCreationTokens) * coefficients.input) / 10_000;
  const cachedBase: number = (usage.cachedInputTokens * coefficients.cachedInput) / 10_000;
  const outputBase: number = (usage.outputTokens * coefficients.output) / 10_000;

  return {
    model: normalized,
    isPeak,
    mode,
    points: round2((inputBase + cachedBase + outputBase) * factor),
    usage: { ...usage },
    breakdown: {
      inputPoints: round2(inputBase * factor),
      cachedPoints: round2(cachedBase * factor),
      outputPoints: round2(outputBase * factor),
    },
    coefficientSource: source,
  };
}
