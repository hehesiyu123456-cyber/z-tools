import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { WindowManager } from '../window';

export interface WindowHandlerDeps {
  windowManager: WindowManager;
}

export function registerWindowHandlers(deps: WindowHandlerDeps): void {
  ipcMain.handle(IPC.windowMinimize, async () => {
    try {
      deps.windowManager.minimize();
      return okResult(null);
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.windowHideToTray, async () => {
    try {
      deps.windowManager.hideToTray();
      return okResult(null);
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });
}
