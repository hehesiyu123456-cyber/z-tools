import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { assertIpc, errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { ConfigStore } from '../services/configStore';
import type { KeyVault } from '../services/keyVault';
import type { SafeLogger } from '../services/logger';
import type { QuotaScheduler } from '../services/quotaScheduler';

export interface KeyHandlerDeps {
  keyVault: KeyVault;
  configStore: ConfigStore;
  scheduler: QuotaScheduler;
  logger: SafeLogger;
}

/** K 明文只经 key:add 进入主进程，返回值永远只有 mask。 */
export function registerKeyHandlers(deps: KeyHandlerDeps): void {
  ipcMain.handle(IPC.keyAdd, async (_event, payload: unknown) => {
    try {
      assertIpc(typeof payload === 'object' && payload !== null, '参数无效');
      const input = payload as { key?: unknown; tier?: unknown; label?: unknown };
      assertIpc(typeof input.key === 'string' && input.key.trim().length > 0, '请输入 API Key');
      const settings = deps.configStore.get();
      const tier: string =
        typeof input.tier === 'string' && ['Lite', 'Pro', 'Max'].includes(input.tier)
          ? input.tier
          : settings.tier;
      const label: string = typeof input.label === 'string' ? input.label.trim().slice(0, 60) : '';
      const summary = deps.keyVault.add(input.key, {
        tier: tier as 'Lite' | 'Pro' | 'Max',
        label,
        p: settings.defaultCapPct,
      });
      void deps.scheduler.pollNow(summary.id).catch((error: unknown) => {
        deps.logger.error('新增 Key 后首次拉取失败', error);
      });
      return okResult(summary);
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.keyList, async () => {
    try {
      return okResult(deps.keyVault.list());
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.keyRemove, async (_event, payload: unknown) => {
    try {
      assertIpc(typeof payload === 'object' && payload !== null, '参数无效');
      const id: unknown = (payload as { id?: unknown }).id;
      assertIpc(typeof id === 'string' && id.length > 0, 'Provider ID 无效');
      deps.keyVault.remove(id);
      return okResult(null);
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.keySetCapPct, async (_event, payload: unknown) => {
    try {
      assertIpc(typeof payload === 'object' && payload !== null, '参数无效');
      const input = payload as { id?: unknown; p?: unknown };
      assertIpc(typeof input.id === 'string' && input.id.length > 0, 'Provider ID 无效');
      assertIpc(typeof input.p === 'number' && Number.isFinite(input.p), '上限比例无效');
      return okResult(deps.keyVault.setCapPct(input.id, input.p));
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });
}
