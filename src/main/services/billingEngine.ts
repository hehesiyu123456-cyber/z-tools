import {
  computeRequestCost,
  isPeakAtUtc8,
  normalizeModel,
  pointsCoefficient,
  promptsCoefficient,
} from '../../shared/billing';
import type {
  BillingConfig,
  ModelRateOverride,
  PointsCoefficient,
  RequestCost,
  TokenUsage,
} from '../../shared/ipcTypes';

/** 计费纯函数门面：主进程调用方只依赖本类，替换口径时不影响代理与 UI。 */
export class BillingEngine {
  normalizeModel(model: string): string {
    return normalizeModel(model);
  }

  pointsCoefficient(
    model: string,
    overrides: Record<string, ModelRateOverride> = {},
  ): { value: PointsCoefficient; source: 'default' | 'override' | 'fallback' } {
    return pointsCoefficient(model, overrides);
  }

  promptsCoefficient(
    model: string,
    isPeak: boolean,
    overrides: Record<string, ModelRateOverride> = {},
  ): { value: number; source: 'default' | 'override' | 'fallback' } {
    return promptsCoefficient(model, isPeak, overrides);
  }

  isPeakAtUtc8(date: Date = new Date()): boolean {
    return isPeakAtUtc8(date);
  }

  compute(usage: TokenUsage, model: string, date: Date, config: BillingConfig): RequestCost {
    return computeRequestCost(usage, model, date, config);
  }
}
