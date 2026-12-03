import { ipcMain, shell } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { assertIpc, errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { LedgerStore } from '../services/ledgerStore';

export interface LedgerHandlerDeps {
  ledgerStore: LedgerStore;
}

function assertIsoBound(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  assertIpc(typeof value === 'string', `${field} 时间格式无效`);
  const parsed: Date = new Date(value);
  assertIpc(!Number.isNaN(parsed.getTime()), `${field} 时间格式无效`);
  return parsed.toISOString();
}

export function registerLedgerHandlers(deps: LedgerHandlerDeps): void {
  ipcMain.handle(IPC.ledgerList, async (_event, payload: unknown) => {
    try {
      assertIpc(typeof payload === 'object' && payload !== null, '参数无效');
      const input = payload as { providerId?: unknown; from?: unknown; to?: unknown };
      assertIpc(typeof input.providerId === 'string' && input.providerId.length > 0, 'Provider ID 无效');
      const rows = deps.ledgerStore.query({
        providerId: input.providerId,
        from: assertIsoBound(input.from, '起始'),
        to: assertIsoBound(input.to, '结束'),
      });
      return okResult(rows);
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.ledgerExportCsv, async (_event, payload: unknown) => {
    try {
      assertIpc(typeof payload === 'object' && payload !== null, '参数无效');
      const providerId: unknown = (payload as { providerId?: unknown }).providerId;
      assertIpc(typeof providerId === 'string' && providerId.length > 0, 'Provider ID 无效');
      const filePath: string = deps.ledgerStore.exportCsv(providerId);
      void shell.showItemInFolder(filePath);
      return okResult({ filePath });
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });
}
