import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { UpdaterService } from '../services/updaterService';

export interface UpdateHandlerDeps {
  updater: UpdaterService;
}

export function registerUpdateHandlers(deps: UpdateHandlerDeps): void {
  // 双源：两源都查 → 取最高版本 → 同版本优先 GitHub；download 严格复用命中源。
  ipcMain.handle(IPC.updateCheck, async () => {
    try {
      return okResult(await deps.updater.checkWithFallback());
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.updateDownload, async () => {
    try {
      await deps.updater.download();
      return okResult(null);
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.updateInstall, async () => {
    try {
      deps.updater.install();
      return okResult(null);
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });
}
