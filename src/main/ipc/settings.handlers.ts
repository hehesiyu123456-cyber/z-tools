import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { assertIpc, errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type {
  AdoptResult,
  AppSettings,
  ProxyStatusDTO,
  SettingsPatchResult,
} from '../../shared/ipcTypes';
import type { ClientConfigService } from '../services/clientConfigService';
import type { ConfigStore } from '../services/configStore';
import type { SafeLogger } from '../services/logger';
import type { ProxyServer } from '../services/proxyServer';
import type { QuotaScheduler } from '../services/quotaScheduler';
import type { UpdaterService } from '../services/updaterService';

export interface SettingsHandlerDeps {
  configStore: ConfigStore;
  scheduler: QuotaScheduler;
  updater: UpdaterService;
  proxy: ProxyServer;
  clientConfig: ClientConfigService;
  logger: SafeLogger;
}

function portBase(port: number): string {
  return `http://127.0.0.1:${port}`;
}

export function registerSettingsHandlers(deps: SettingsHandlerDeps): void {
  ipcMain.handle(IPC.settingsGet, async () => {
    try {
      return okResult(deps.configStore.get());
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });

  ipcMain.handle(IPC.settingsSet, async (_event, payload: unknown) => {
    try {
      assertIpc(typeof payload === 'object' && payload !== null, '参数无效');
      const partial = payload as Partial<AppSettings>;
      const before: AppSettings = deps.configStore.get();
      let settings: AppSettings = deps.configStore.patch(partial);

      const portChanged: boolean =
        partial.proxyPort !== undefined && partial.proxyPort !== before.proxyPort;
      const upstreamChanged: boolean =
        (partial.proxyUpstream !== undefined && partial.proxyUpstream !== before.proxyUpstream) ||
        (partial.proxyUpstreamCustom !== undefined &&
          partial.proxyUpstreamCustom !== before.proxyUpstreamCustom);
      const enabledChanged: boolean =
        partial.proxyEnabled !== undefined && partial.proxyEnabled !== before.proxyEnabled;

      let proxyStatus: ProxyStatusDTO | null = null;
      let rewrite: AdoptResult[] = [];
      let notice: string = '';

      if (!settings.proxyEnabled) {
        if (enabledChanged) {
          await deps.proxy.stop();
          proxyStatus = deps.proxy.getStatus();
          notice = '代理已停止，客户端请求将不再经本机代理计量';
        }
      } else if (portChanged || upstreamChanged || enabledChanged) {
        proxyStatus = await deps.proxy.restart();
        if (proxyStatus.state === 'error') {
          // 绑定失败绝不留一个指向死端口的配置：端口回滚到旧值，且不改写客户端。
          if (portChanged) {
            settings = deps.configStore.patch({ proxyPort: before.proxyPort });
          }
          notice = `代理未能监听：${proxyStatus.errorMessage}（端口已回滚到 ${settings.proxyPort}，未改写客户端配置）`;
        } else if (portChanged) {
          if (settings.autoRewritePortOnAdopt) {
            rewrite = deps.clientConfig.rewritePort(
              portBase(before.proxyPort),
              proxyStatus.baseUrl,
            );
            const written: number = rewrite.filter((item: AdoptResult) => item.action === 'write').length;
            const skipped: number = rewrite.filter((item: AdoptResult) => item.action !== 'write').length;
            notice =
              written > 0
                ? `端口已改为 ${settings.proxyPort}，已联动改写 ${written} 个客户端配置${
                    skipped > 0 ? `，${skipped} 项需手动处理` : ''
                  }`
                : `端口已改为 ${settings.proxyPort}，未发现指向旧端口的客户端配置`;
          } else {
            notice = `端口已改为 ${settings.proxyPort}，已关闭联动改写：请手动更新客户端 base url 为 ${proxyStatus.baseUrl}`;
          }
        } else {
          notice = '代理已按新配置重启';
        }
      }

      if (partial.update !== undefined) {
        deps.updater.configureSources();
      }
      if (partial.refreshIntervalMs !== undefined) {
        deps.scheduler.restart();
      }

      const result: SettingsPatchResult = { settings, proxy: proxyStatus, rewrite, notice };
      return okResult(result);
    } catch (error: unknown) {
      deps.logger.error('保存设置失败', error);
      return failResult(errorMessageOf(error));
    }
  });
}
