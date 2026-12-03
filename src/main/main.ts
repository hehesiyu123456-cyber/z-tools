import { app } from 'electron';
import { registerAllIpc } from './ipc';
import { BillingEngine } from './services/billingEngine';
import { ClientConfigService } from './services/clientConfigService';
import { ConfigStore } from './services/configStore';
import { DiagnosticsService } from './services/diagnosticsService';
import { KeyVault } from './services/keyVault';
import { LedgerStore } from './services/ledgerStore';
import { SafeLogger } from './services/logger';
import { ModelUsageService } from './services/modelUsageService';
import { NoticeService } from './services/noticeService';
import { OwnershipService } from './services/ownershipService';
import { ProxyServer } from './services/proxyServer';
import { QuotaFetcher } from './services/quotaFetcher';
import { QuotaScheduler } from './services/quotaScheduler';
import { UpdaterService } from './services/updaterService';
import { UpstreamClient } from './services/upstreamClient';
import { TrayManager } from './tray';
import { ensureDataDirs, paths } from './utils/paths';
import { WindowManager } from './window';

app.setName('Z-tools');
app.setAppUserModelId('com.flamehalberd.ztools');

let windowManagerRef: WindowManager | null = null;
let schedulerRef: QuotaScheduler | null = null;
let proxyRef: ProxyServer | null = null;
let trayRef: TrayManager | null = null;
let noticeRef: NoticeService | null = null;

function bootstrap(): void {
  ensureDataDirs();
  const logger: SafeLogger = new SafeLogger();
  logger.info('Z-tools 启动', { version: app.getVersion(), userData: paths.root });

  const configStore: ConfigStore = new ConfigStore(paths.configPath, logger);
  configStore.applyAutoLaunch();
  const keyVault: KeyVault = new KeyVault(paths.keysIndexPath, logger);
  const ledgerStore: LedgerStore = new LedgerStore(paths.ledgerPath, logger);
  const windowManager: WindowManager = new WindowManager();
  const billing: BillingEngine = new BillingEngine();
  const fetcher: QuotaFetcher = new QuotaFetcher();
  const scheduler: QuotaScheduler = new QuotaScheduler({
    configStore,
    keyVault,
    ledgerStore,
    fetcher,
    windowManager,
    logger,
    cachePath: paths.cachePath,
  });
  const updater: UpdaterService = new UpdaterService({
    getUpdateConfig: () => configStore.get().update,
    logger,
    onEvent: (channel, payload) => windowManager.send(channel, payload),
  });
  // 关键顺序：必须在首次 check 之前覆盖打包时写入的 resources/app-update.yml 默认值。
  try {
    updater.configureSources();
  } catch (error: unknown) {
    logger.warn('更新源尚未配置，更新检查将不可用', { detail: String(error) });
  }

  const proxy: ProxyServer = new ProxyServer({
    configStore,
    keyVault,
    ledgerStore,
    billing,
    upstreamClient: new UpstreamClient(),
    windowManager,
    logger,
  });
  const ownership: OwnershipService = new OwnershipService({ keyVault, ledgerStore, scheduler });
  const modelUsage: ModelUsageService = new ModelUsageService({ ledgerStore });
  const notice: NoticeService = new NoticeService({ logger });
  const clientConfig: ClientConfigService = new ClientConfigService({ logger });
  const diagnostics: DiagnosticsService = new DiagnosticsService({
    configStore,
    keyVault,
    ledgerStore,
    proxy,
    billing,
    scheduler,
    clientConfig,
    logger,
  });

  registerAllIpc({
    configStore,
    keyVault,
    ledgerStore,
    scheduler,
    updater,
    proxy,
    ownership,
    diagnostics,
    clientConfig,
    modelUsage,
    notice,
    windowManager,
    logger,
  });

  const mainWindow = windowManager.create();
  const tray: TrayManager = new TrayManager();
  tray.create(
    mainWindow,
    () => {
      windowManager.show();
      void updater
        .checkWithFallback()
        .catch((error: unknown) => logger.error('托盘检查更新失败', error));
    },
    () => {
      app.quit();
    },
  );

  windowManagerRef = windowManager;
  schedulerRef = scheduler;
  proxyRef = proxy;
  trayRef = tray;
  noticeRef = notice;

  scheduler.start();
  // 通知延时首拉 + 60 分钟轮询；定时器已 unref，不会拖慢退出。
  notice.start();

  // 代理开关默认开启：绑定失败只进 error 态，绝不随机漂移端口、更不影响主窗口启动。
  if (configStore.get().proxyEnabled) {
    void proxy
      .start()
      .then((status) => {
        if (status.state === 'error') {
          logger.warn('代理未能监听，等待用户在设置页改端口后重试', {
            errorCode: status.errorCode,
            port: status.port,
          });
        }
      })
      .catch((error: unknown) => logger.error('代理启动异常', error));
  }

  logger.info('启动完成，托盘与主窗口已就绪');
}

const gotSingleInstanceLock: boolean = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    windowManagerRef?.show();
  });
  app.whenReady().then(bootstrap).catch((error: unknown) => {
    process.stderr.write(`Z-tools 启动失败：${String(error)}\n`);
    app.quit();
  });
}

// 订阅后即接管默认退出行为；托盘常驻，关闭窗口不退出进程。
app.on('window-all-closed', () => {
  // intentionally empty
});

app.on('activate', () => {
  windowManagerRef?.show();
});

app.on('before-quit', () => {
  schedulerRef?.stop();
  noticeRef?.stop();
  // 代理必须干净关闭：server.close() 并销毁 keep-alive socket，否则端口残留到下次启动。
  void proxyRef?.stop().catch((error: unknown) => {
    process.stderr.write(`Z-tools 关闭代理失败：${String(error)}\n`);
  });
  trayRef?.destroy();
});

process.on('uncaughtException', (error: Error) => {
  process.stderr.write(`Z-tools 未捕获异常：${error.message}\n`);
});
