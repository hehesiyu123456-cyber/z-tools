/**
 * IPC channel 唯一真源。主进程、预加载进程共用；渲染进程只通过 preload 白名单触达。
 * 命名规则：域:动作；所有 invoke 返回 IpcResult<T>。
 */
export const IPC = {
  appGetInfo: 'app:getInfo',
  keyAdd: 'key:add',
  keyList: 'key:list',
  keyRemove: 'key:remove',
  keySetCapPct: 'key:setCapPct',
  quotaGet: 'quota:get',
  quotaRefresh: 'quota:refresh',
  ledgerList: 'ledger:list',
  ledgerExportCsv: 'ledger:exportCsv',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install',
  windowMinimize: 'window:minimize',
  windowHideToTray: 'window:hideToTray',
  proxyGetStatus: 'proxy:getStatus',
  proxyStart: 'proxy:start',
  proxyStop: 'proxy:stop',
  proxyRestart: 'proxy:restart',
  diagRun: 'diag:run',
  diagCopy: 'diag:copy',
  diagCalibrate: 'diag:calibrate',
  ownershipGet: 'ownership:get',
  usageModels: 'usage:models',
  noticeList: 'notice:list',
  clientDetect: 'client:detect',
  clientAdopt: 'client:adopt',
  clientRestore: 'client:restore',
  clientGuide: 'client:guide',
  appCopyText: 'app:copyText',
} as const;

/** 主进程 → 渲染进程的事件 channel。 */
export const EVENT = {
  quotaUpdated: 'quota:updated',
  quotaError: 'quota:error',
  ledgerUpdated: 'ledger:updated',
  appOffline: 'app:offline',
  updateProgress: 'update:progress',
  updateAvailable: 'update:available',
  updateDownloaded: 'update:downloaded',
  proxyStatus: 'proxy:status',
  ledgerRequestRecorded: 'ledger:requestRecorded',
} as const;

export type InvokeChannel = (typeof IPC)[keyof typeof IPC];
export type EventChannel = (typeof EVENT)[keyof typeof EVENT];

/** 预加载白名单：只允许下列 channel 跨边界。 */
export const INVOKE_CHANNELS: readonly string[] = Object.values(IPC);
export const EVENT_CHANNELS: readonly string[] = Object.values(EVENT);
