import { app, clipboard, ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { ClientConfigService } from '../services/clientConfigService';
import type { ConfigStore } from '../services/configStore';
import type { DiagnosticsService } from '../services/diagnosticsService';
import type { KeyVault } from '../services/keyVault';
import type { LedgerStore } from '../services/ledgerStore';
import type { SafeLogger } from '../services/logger';
import type { ModelUsageService } from '../services/modelUsageService';
import type { NoticeService } from '../services/noticeService';
import type { OwnershipService } from '../services/ownershipService';
import type { ProxyServer } from '../services/proxyServer';
import type { QuotaScheduler } from '../services/quotaScheduler';
import type { UpdaterService } from '../services/updaterService';
import type { WindowManager } from '../window';
import { registerClientHandlers } from './client.handlers';
import { registerDiagHandlers } from './diag.handlers';
import { registerKeyHandlers } from './key.handlers';
import { registerLedgerHandlers } from './ledger.handlers';
import { registerNoticeHandlers } from './notice.handlers';
import { registerOwnershipHandlers } from './ownership.handlers';
import { registerProxyHandlers } from './proxy.handlers';
import { registerQuotaHandlers } from './quota.handlers';
import { registerSettingsHandlers } from './settings.handlers';
import { registerUpdateHandlers } from './update.handlers';
import { registerUsageHandlers } from './usage.handlers';
import { registerWindowHandlers } from './window.handlers';

export interface IpcContext {
  configStore: ConfigStore;
  keyVault: KeyVault;
  ledgerStore: LedgerStore;
  scheduler: QuotaScheduler;
  updater: UpdaterService;
  proxy: ProxyServer;
  ownership: OwnershipService;
  diagnostics: DiagnosticsService;
  clientConfig: ClientConfigService;
  modelUsage: ModelUsageService;
  notice: NoticeService;
  windowManager: WindowManager;
  logger: SafeLogger;
}

/** 统一注册：每个 handler 自行做参数校验，失败一律返回可展示的中文 IpcResult。 */
export function registerAllIpc(ctx: IpcContext): void {
  ipcMain.handle(IPC.appGetInfo, async () => {
    try {
      return okResult({
        version: app.getVersion(),
        productName: 'Z-tools',
        platform: 'win32',
        userDataPath: app.getPath('userData'),
      });
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  // 通用复制：renderer 零 Node，剪贴板由主进程代劳（仅纯文本，长度有上限）。
  ipcMain.handle(IPC.appCopyText, async (_event, payload?: unknown) => {
    try {
      const text: unknown = (payload as { text?: unknown } | undefined)?.text;
      const content: string = typeof text === 'string' ? text.slice(0, 20_000) : '';
      if (!content) return failResult('没有可复制的内容');
      clipboard.writeText(content);
      return okResult({ copied: true, length: content.length });
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  registerKeyHandlers(ctx);
  registerQuotaHandlers(ctx);
  registerProxyHandlers({ proxy: ctx.proxy, logger: ctx.logger });
  registerLedgerHandlers(ctx);
  registerDiagHandlers({
    diagnostics: ctx.diagnostics,
    logger: ctx.logger,
    writeClipboard: (text: string) => clipboard.writeText(text),
  });
  registerOwnershipHandlers({ ownership: ctx.ownership });
  registerUsageHandlers({ modelUsage: ctx.modelUsage });
  registerNoticeHandlers({ notice: ctx.notice });
  registerClientHandlers({ clientConfig: ctx.clientConfig, proxy: ctx.proxy });
  registerSettingsHandlers({
    configStore: ctx.configStore,
    scheduler: ctx.scheduler,
    updater: ctx.updater,
    proxy: ctx.proxy,
    clientConfig: ctx.clientConfig,
    logger: ctx.logger,
  });
  registerUpdateHandlers(ctx);
  registerWindowHandlers(ctx);
  ctx.logger.info('IPC 注册完成');
}
