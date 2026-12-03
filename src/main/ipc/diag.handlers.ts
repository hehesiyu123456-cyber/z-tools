import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { DiagReport } from '../../shared/ipcTypes';
import type { DiagnosticsService } from '../services/diagnosticsService';
import type { SafeLogger } from '../services/logger';

export interface DiagHandlerDeps {
  diagnostics: DiagnosticsService;
  logger: SafeLogger;
  /** 把文本写入系统剪贴板（主进程持有 clipboard 能力，renderer 不碰 Node） */
  writeClipboard: (text: string) => void;
}

export function registerDiagHandlers(deps: DiagHandlerDeps): void {
  ipcMain.handle(IPC.diagRun, async () => {
    try {
      return okResult(await deps.diagnostics.run());
    } catch (error: unknown) {
      deps.logger.error('自检执行失败', error);
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.diagCopy, async (_event, payload?: unknown) => {
    try {
      const text: unknown = (payload as { text?: unknown } | undefined)?.text;
      const report: DiagReport | null = deps.diagnostics.getLastReport();
      const content: string =
        typeof text === 'string' && text.trim() ? text : deps.diagnostics.toText(report);
      deps.writeClipboard(content);
      return okResult({ copied: true, length: content.length });
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.diagCalibrate, async (_event, payload?: unknown) => {
    try {
      const providerId: string = String(
        (payload as { providerId?: unknown } | undefined)?.providerId ?? '',
      );
      return okResult(deps.diagnostics.calibrate(providerId || undefined));
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });
}
