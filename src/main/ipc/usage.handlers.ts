import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { UsageRange } from '../../shared/ipcTypes';
import { USAGE_RANGES, type ModelUsageService } from '../services/modelUsageService';

export interface UsageHandlerDeps {
  modelUsage: ModelUsageService;
}

/** usage:models —— 只读本地账本；range 白名单校验，providerId 可缺省（缺省=全部）。 */
export function registerUsageHandlers(deps: UsageHandlerDeps): void {
  ipcMain.handle(IPC.usageModels, async (_event, payload?: unknown) => {
    try {
      const input = (payload ?? {}) as { range?: unknown; providerId?: unknown };
      const range: UsageRange = USAGE_RANGES.includes(input.range as UsageRange)
        ? (input.range as UsageRange)
        : '7d';
      const providerId: string | undefined =
        typeof input.providerId === 'string' && input.providerId.length > 0
          ? input.providerId
          : undefined;
      return okResult(deps.modelUsage.aggregate({ range, providerId }));
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });
}
