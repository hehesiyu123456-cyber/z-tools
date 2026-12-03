import { useCallback } from 'react';
import { errorMessageOf, type IpcResult } from '../../shared/ipcTypes';

/** 统一 invoke：code!==0 直接抛中文错误，由调用方交给 store 展示。 */
export async function ipcCall<T>(channel: string, payload?: unknown): Promise<T> {
  const result: IpcResult<T> = await window.ztools.invoke<T>(channel, payload);
  if (!result || result.code !== 0) {
    throw new Error(result?.message || '操作失败');
  }
  return result.data as T;
}

/** 组件侧 IPC 封装；on 返回的退订函数在 useEffect 清理时调用。 */
export function useIpc(): {
  invoke: <T>(channel: string, payload?: unknown) => Promise<T>;
  subscribe: (channel: string, handler: (payload: unknown) => void) => () => void;
} {
  const invoke = useCallback(<T,>(channel: string, payload?: unknown): Promise<T> => {
    return ipcCall<T>(channel, payload);
  }, []);

  const subscribe = useCallback(
    (channel: string, handler: (payload: unknown) => void): (() => void) =>
      window.ztools.on(channel, handler),
    [],
  );

  return { invoke, subscribe };
}

export { errorMessageOf };
