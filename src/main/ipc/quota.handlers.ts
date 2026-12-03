import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { assertIpc, errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { SafeLogger } from '../services/logger';
import type { QuotaScheduler } from '../services/quotaScheduler';

export interface QuotaHandlerDeps {
  scheduler: QuotaScheduler;
  logger: SafeLogger;
}

export function registerQuotaHandlers(deps: QuotaHandlerDeps): void {
  ipcMain.handle(IPC.quotaGet, async (_event, payload: unknown) => {
    try {
      assertIpc(typeof payload === 'object' && payload !== null, '参数无效');
      const providerId: unknown = (payload as { providerId?: unknown }).providerId;
      assertIpc(typeof providerId === 'string' && providerId.length > 0, 'Provider ID 无效');
      return okResult(deps.scheduler.getCached(providerId));
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.quotaRefresh, async (_event, payload?: unknown) => {
    try {
      let providerId: string | undefined;
      if (payload !== undefined && payload !== null) {
        assertIpc(typeof payload === 'object', '参数无效');
        const candidate: unknown = (payload as { providerId?: unknown }).providerId;
        if (candidate !== undefined) {
          assertIpc(typeof candidate === 'string' && candidate.length > 0, 'Provider ID 无效');
          providerId = candidate;
        }
      }
      const snapshots = await deps.scheduler.pollNow(providerId);
      return okResult(snapshots);
    } catch (error: unknown) {
      deps.logger.error('手动刷新额度失败', error);
      return failResult(errorMessageOf(error));
    }
  });
}
