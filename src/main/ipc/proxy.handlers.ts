import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { ProxyStatusDTO } from '../../shared/ipcTypes';
import type { SafeLogger } from '../services/logger';
import type { ProxyServer } from '../services/proxyServer';

export interface ProxyHandlerDeps {
  proxy: ProxyServer;
  logger: SafeLogger;
}

/**
 * 代理控制 IPC：一律返回 okResult(ProxyStatusDTO)。
 * 绑定失败不是异常而是可展示状态（state='error' + errorCode），
 * 这样 UI 能同时拿到端口占用原因与「改端口/重试绑定」所需的完整上下文。
 */
export function registerProxyHandlers(deps: ProxyHandlerDeps): void {
  ipcMain.handle(IPC.proxyGetStatus, async () => {
    try {
      return okResult(deps.proxy.getStatus());
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.proxyStart, async () => {
    try {
      const status: ProxyStatusDTO = await deps.proxy.start();
      if (status.state === 'error') {
        deps.logger.warn('代理启动未成功', { errorCode: status.errorCode });
      }
      return okResult(status);
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.proxyStop, async () => {
    try {
      await deps.proxy.stop();
      return okResult(deps.proxy.getStatus());
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.proxyRestart, async () => {
    try {
      const status: ProxyStatusDTO = await deps.proxy.restart();
      if (status.state === 'error') {
        deps.logger.warn('代理重启用失败', { errorCode: status.errorCode });
      }
      return okResult(status);
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });
}
