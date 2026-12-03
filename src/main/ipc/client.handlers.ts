import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { assertIpc, errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { ClientTargetId } from '../../shared/ipcTypes';
import type { ClientConfigService } from '../services/clientConfigService';
import type { ProxyServer } from '../services/proxyServer';

export interface ClientHandlerDeps {
  clientConfig: ClientConfigService;
  proxy: ProxyServer;
}

/** IPC 只接受 targetId 枚举；路径全部由 os.homedir() 派生，杜绝路径穿越。 */
const TARGET_IDS: readonly ClientTargetId[] = [
  'env',
  'claude-settings',
  'claude-settings-local',
  'codex',
  'zcode',
  'workbuddy',
  'cursor',
  'cline',
  'trae',
];

function assertTargetId(value: unknown): ClientTargetId {
  assertIpc(typeof value === 'string' && TARGET_IDS.includes(value as ClientTargetId), '客户端目标无效');
  return value as ClientTargetId;
}

export function registerClientHandlers(deps: ClientHandlerDeps): void {
  ipcMain.handle(IPC.clientDetect, async () => {
    try {
      const baseUrl: string = deps.proxy.getStatus().baseUrl;
      return okResult(deps.clientConfig.detect(baseUrl));
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.clientAdopt, async (_event, payload: unknown) => {
    try {
      assertIpc(typeof payload === 'object' && payload !== null, '参数无效');
      const input = payload as { targetId?: unknown; allowCreate?: unknown };
      const targetId: ClientTargetId = assertTargetId(input.targetId);
      const allowCreate: boolean = input.allowCreate === true;
      const baseUrl: string = deps.proxy.getStatus().baseUrl;
      return okResult(deps.clientConfig.adopt(targetId, baseUrl, allowCreate));
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.clientRestore, async (_event, payload: unknown) => {
    try {
      assertIpc(typeof payload === 'object' && payload !== null, '参数无效');
      const targetId: ClientTargetId = assertTargetId((payload as { targetId?: unknown }).targetId);
      return okResult(deps.clientConfig.restore(targetId));
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.clientGuide, async () => {
    try {
      const baseUrl: string = deps.proxy.getStatus().baseUrl;
      return okResult(deps.clientConfig.guide(baseUrl));
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });
}
