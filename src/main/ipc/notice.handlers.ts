import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { NoticeListResultDTO } from '../../shared/ipcTypes';
import type { NoticeService } from '../services/noticeService';

export interface NoticeHandlerDeps {
  notice: NoticeService;
}

/** notice:list —— 只读公告；payload.force=true 时绕过 10 分钟缓存。 */
export function registerNoticeHandlers(deps: NoticeHandlerDeps): void {
  ipcMain.handle(IPC.noticeList, async (_event, payload?: unknown) => {
    try {
      const force: boolean = (payload as { force?: unknown } | undefined)?.force === true;
      const result: NoticeListResultDTO = await deps.notice.list(force);
      return okResult(result);
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });
}
