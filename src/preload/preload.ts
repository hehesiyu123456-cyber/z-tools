import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { EVENT_CHANNELS, INVOKE_CHANNELS } from '../shared/ipcChannels';
import { errorMessageOf, failResult, type IpcResult, type ZToolsApi } from '../shared/ipcTypes';

/** 唯一跨进程 API：只暴露白名单 channel，绝不外泄 ipcRenderer 本体。 */
const api: ZToolsApi = {
  async invoke<T>(channel: string, payload?: unknown): Promise<IpcResult<T>> {
    if (!INVOKE_CHANNELS.includes(channel)) return failResult<T>('非法 IPC 通道');
    try {
      const result = (await ipcRenderer.invoke(channel, payload)) as IpcResult<T>;
      if (!result || typeof result.code !== 'number') return failResult<T>('IPC 响应格式异常');
      return result;
    } catch (error: unknown) {
      return failResult<T>(errorMessageOf(error));
    }
  },

  on(channel: string, handler: (payload: unknown) => void): () => void {
    if (!EVENT_CHANNELS.includes(channel)) return () => undefined;
    const wrapped = (_event: IpcRendererEvent, payload: unknown): void => handler(payload);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('ztools', api);
