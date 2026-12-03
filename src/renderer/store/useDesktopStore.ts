import { create } from 'zustand';
import { EVENT, IPC } from '../../shared/ipcChannels';
import type {
  AdoptResult,
  AppInfo,
  AppSettings,
  CalibrationResult,
  ClientGuide,
  ClientTargetId,
  ClientTargetStatus,
  DiagReport,
  LedgerRowDTO,
  ModelUsageDTO,
  NoticeDTO,
  NoticeListResultDTO,
  OwnershipDTO,
  ProviderSummary,
  ProxyStatusDTO,
  QuotaSnapshotDTO,
  RestoreResult,
  SettingsPatchResult,
  TierName,
  UpdateCheckResult,
  UpdateProgress,
  UpdateSourceId,
  UsagePeriod,
  UsageRange,
} from '../../shared/ipcTypes';
import { errorMessageOf } from '../../shared/ipcTypes';
import { ipcCall } from '../hooks/useIpc';

export type DesktopPage = 'main' | 'settings' | 'about' | 'selfcheck';

interface AddKeyInput {
  key: string;
  tier: TierName;
  label: string;
}

interface DesktopState {
  appInfo: AppInfo | null;
  settings: AppSettings | null;
  providers: ProviderSummary[];
  selectedId: string;
  quotaByProvider: Record<string, QuotaSnapshotDTO>;
  rows: LedgerRowDTO[];
  offline: boolean;
  update: UpdateProgress;
  updateResult: UpdateCheckResult | null;
  updateInfo: { version: string; releaseNotes: string; source?: string } | null;
  page: DesktopPage;
  addDialogOpen: boolean;
  updateDialogOpen: boolean;
  error: string;
  notice: string;
  loading: boolean;
  // 代理 / 归属 / 自检 / 客户端接入
  proxyStatus: ProxyStatusDTO | null;
  ownership: OwnershipDTO | null;
  ownershipPeriod: UsagePeriod;
  diag: DiagReport | null;
  diagRunning: boolean;
  calibration: CalibrationResult | null;
  clients: ClientTargetStatus[];
  guide: ClientGuide | null;
  // 号主通知栏 / 按模型用量
  notices: NoticeDTO[];
  noticesFailed: boolean;
  modelUsage: ModelUsageDTO | null;
  modelUsageRange: UsageRange;
  usageLoading: boolean;

  hydrate: () => Promise<void>;
  bindEvents: () => () => void;
  loadRows: (providerId: string) => Promise<void>;
  selectProvider: (providerId: string) => Promise<void>;
  refreshQuota: (providerId?: string) => Promise<void>;
  addKey: (input: AddKeyInput) => Promise<void>;
  removeKey: (providerId: string) => Promise<void>;
  setCapPct: (providerId: string, p: number) => Promise<void>;
  setSettings: (partial: Partial<AppSettings>) => Promise<void>;
  exportCsv: (providerId: string) => Promise<void>;
  checkUpdate: () => Promise<UpdateCheckResult | null>;
  downloadUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;
  // 代理
  refreshProxyStatus: () => Promise<void>;
  startProxy: () => Promise<void>;
  stopProxy: () => Promise<void>;
  restartProxy: () => Promise<void>;
  // 归属
  refreshOwnership: () => Promise<void>;
  setOwnershipPeriod: (period: UsagePeriod) => Promise<void>;
  // 自检
  runDiagnostics: () => Promise<void>;
  copyDiagnostics: () => Promise<void>;
  calibrate: () => Promise<void>;
  // 客户端接入
  detectClients: () => Promise<void>;
  loadGuide: () => Promise<void>;
  adoptClient: (targetId: ClientTargetId, allowCreate?: boolean) => Promise<void>;
  restoreClient: (targetId: ClientTargetId) => Promise<void>;
  copyText: (text: string) => Promise<void>;
  // 通知栏
  loadNotices: (force?: boolean) => Promise<void>;
  // 模型用量
  loadModelUsage: (range?: UsageRange) => Promise<void>;
  setUsageRange: (range: UsageRange) => Promise<void>;

  setPage: (page: DesktopPage) => void;
  setAddDialogOpen: (open: boolean) => void;
  setUpdateDialogOpen: (open: boolean) => void;
  clearError: () => void;
  clearNotice: () => void;
}

const initialUpdate: UpdateProgress = { status: 'idle', percent: 0 };

export const useDesktopStore = create<DesktopState>((set, get) => ({
  appInfo: null,
  settings: null,
  providers: [],
  selectedId: '',
  quotaByProvider: {},
  rows: [],
  offline: false,
  update: initialUpdate,
  updateResult: null,
  updateInfo: null,
  page: 'main',
  addDialogOpen: false,
  updateDialogOpen: false,
  error: '',
  notice: '',
  loading: false,
  proxyStatus: null,
  ownership: null,
  ownershipPeriod: 'week',
  diag: null,
  diagRunning: false,
  calibration: null,
  clients: [],
  guide: null,
  notices: [],
  noticesFailed: false,
  modelUsage: null,
  modelUsageRange: '7d',
  usageLoading: false,

  hydrate: async () => {
    set({ loading: true });
    try {
      const [appInfo, settings, providers, proxyStatus] = await Promise.all([
        ipcCall<AppInfo>(IPC.appGetInfo),
        ipcCall<AppSettings>(IPC.settingsGet),
        ipcCall<ProviderSummary[]>(IPC.keyList),
        ipcCall<ProxyStatusDTO>(IPC.proxyGetStatus),
      ]);
      const selectedId: string = providers[0]?.id ?? '';
      set({ appInfo, settings, providers, selectedId, proxyStatus });

      const entries = await Promise.all(
        providers.map(async (provider: ProviderSummary) => {
          const snapshot: QuotaSnapshotDTO | null = await ipcCall<QuotaSnapshotDTO | null>(IPC.quotaGet, {
            providerId: provider.id,
          });
          return [provider.id, snapshot] as const;
        }),
      );
      const quotaByProvider: Record<string, QuotaSnapshotDTO> = {};
      for (const [providerId, snapshot] of entries) {
        if (snapshot) quotaByProvider[providerId] = snapshot;
      }
      set({ quotaByProvider });
      if (selectedId) {
        await get().loadRows(selectedId);
        await get().refreshOwnership();
      }
      await get().detectClients();
      await get().loadGuide();
      void get().loadNotices();
      await get().loadModelUsage();
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    } finally {
      set({ loading: false });
    }
  },

  bindEvents: () => {
    const unsubscribers: Array<() => void> = [];

    unsubscribers.push(
      window.ztools.on(EVENT.quotaUpdated, (payload: unknown) => {
        const snapshot = payload as QuotaSnapshotDTO;
        set((state: DesktopState) => ({
          quotaByProvider: { ...state.quotaByProvider, [snapshot.providerId]: snapshot },
          providers: state.providers.map((provider: ProviderSummary) =>
            provider.id === snapshot.providerId
              ? { ...provider, status: 'active', lastFetchedAt: snapshot.fetchedAt }
              : provider,
          ),
          offline: snapshot.offline,
        }));
        void get().refreshOwnership();
      }),
    );

    unsubscribers.push(
      window.ztools.on(EVENT.quotaError, (payload: unknown) => {
        const event = payload as { providerId?: string; message?: string };
        set((state: DesktopState) => ({
          providers: state.providers.map((provider: ProviderSummary) =>
            provider.id === event.providerId ? { ...provider, status: 'error' } : provider,
          ),
          error: event.message || state.error,
        }));
      }),
    );

    unsubscribers.push(
      window.ztools.on(EVENT.ledgerUpdated, (payload: unknown) => {
        const event = payload as { providerId?: string; row?: LedgerRowDTO };
        if (!event.row || event.providerId !== get().selectedId) return;
        set((state: DesktopState) => ({ rows: [...state.rows, event.row as LedgerRowDTO].slice(-400) }));
        void get().refreshOwnership();
      }),
    );

    // 代理实测请求：刷新账本 + 代理统计 + 归属（「我的」必须立刻变化）
    unsubscribers.push(
      window.ztools.on(EVENT.ledgerRequestRecorded, (payload: unknown) => {
        const event = payload as { providerId?: string; row?: LedgerRowDTO };
        set((state: DesktopState) => ({
          rows:
            event.row && event.providerId === state.selectedId
              ? [...state.rows, event.row].slice(-400)
              : state.rows,
        }));
        void get().refreshProxyStatus();
        void get().refreshOwnership();
        void get().loadModelUsage();
      }),
    );

    unsubscribers.push(
      window.ztools.on(EVENT.proxyStatus, (payload: unknown) => {
        set({ proxyStatus: payload as ProxyStatusDTO });
      }),
    );

    unsubscribers.push(
      window.ztools.on(EVENT.appOffline, (payload: unknown) => {
        set({ offline: Boolean((payload as { offline?: boolean })?.offline) });
      }),
    );

    unsubscribers.push(
      window.ztools.on(EVENT.updateProgress, (payload: unknown) => {
        const progress = payload as UpdateProgress;
        set({
          update: progress,
          updateDialogOpen: progress.status === 'idle' ? get().updateDialogOpen : true,
        });
      }),
    );

    unsubscribers.push(
      window.ztools.on(EVENT.updateAvailable, (payload: unknown) => {
        const info = payload as { version?: string; releaseNotes?: string; source?: string };
        set({
          updateInfo: {
            version: info.version ?? '',
            releaseNotes: info.releaseNotes ?? '',
            source: info.source,
          },
        });
      }),
    );

    unsubscribers.push(
      window.ztools.on(EVENT.updateDownloaded, (payload: unknown) => {
        const info = payload as { version?: string; source?: UpdateSourceId | null };
        set({
          update: {
            status: 'downloaded',
            percent: 100,
            version: info.version,
            source: info.source ?? null,
          },
        });
      }),
    );

    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  },

  loadRows: async (providerId: string) => {
    if (!providerId) {
      set({ rows: [] });
      return;
    }
    try {
      const rows: LedgerRowDTO[] = await ipcCall<LedgerRowDTO[]>(IPC.ledgerList, { providerId });
      set({ rows });
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  selectProvider: async (providerId: string) => {
    set({ selectedId: providerId, page: 'main' });
    await get().loadRows(providerId);
    await get().refreshOwnership();
    await get().loadModelUsage();
  },

  refreshQuota: async (providerId?: string) => {
    try {
      set({ loading: true });
      const snapshots: QuotaSnapshotDTO[] = await ipcCall<QuotaSnapshotDTO[]>(IPC.quotaRefresh,
        providerId ? { providerId } : undefined,
      );
      set((state: DesktopState) => {
        const quotaByProvider: Record<string, QuotaSnapshotDTO> = { ...state.quotaByProvider };
        for (const snapshot of snapshots) quotaByProvider[snapshot.providerId] = snapshot;
        return { quotaByProvider };
      });
      await get().refreshOwnership();
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    } finally {
      set({ loading: false });
    }
  },

  addKey: async (input: AddKeyInput) => {
    try {
      const summary: ProviderSummary = await ipcCall<ProviderSummary>(IPC.keyAdd, input);
      set((state: DesktopState) => ({
        providers: [...state.providers, summary],
        selectedId: summary.id,
        addDialogOpen: false,
        page: 'main',
      }));
      await get().loadRows(summary.id);
      await get().refreshQuota(summary.id);
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  removeKey: async (providerId: string) => {
    try {
      await ipcCall<void>(IPC.keyRemove, { id: providerId });
      const remaining: ProviderSummary[] = get().providers.filter(
        (provider: ProviderSummary) => provider.id !== providerId,
      );
      const quotaByProvider: Record<string, QuotaSnapshotDTO> = { ...get().quotaByProvider };
      delete quotaByProvider[providerId];
      const nextId: string = remaining[0]?.id ?? '';
      set({ providers: remaining, quotaByProvider, selectedId: nextId, rows: [] });
      if (nextId) await get().loadRows(nextId);
      await get().refreshOwnership();
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  setCapPct: async (providerId: string, p: number) => {
    try {
      const summary: ProviderSummary = await ipcCall<ProviderSummary>(IPC.keySetCapPct, { id: providerId, p });
      set((state: DesktopState) => ({
        providers: state.providers.map((provider: ProviderSummary) =>
          provider.id === providerId ? summary : provider,
        ),
      }));
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  setSettings: async (partial: Partial<AppSettings>) => {
    try {
      const result: SettingsPatchResult = await ipcCall<SettingsPatchResult>(IPC.settingsSet, partial);
      set({ settings: result.settings });
      if (result.proxy) set({ proxyStatus: result.proxy });
      if (result.rewrite.length > 0) {
        await get().detectClients();
      }
      if (result.notice) set({ notice: result.notice });
      await get().refreshOwnership();
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  exportCsv: async (providerId: string) => {
    try {
      await ipcCall<{ filePath: string }>(IPC.ledgerExportCsv, { providerId });
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  checkUpdate: async () => {
    try {
      const result: UpdateCheckResult = await ipcCall<UpdateCheckResult>(IPC.updateCheck);
      set({ updateResult: result });
      return result;
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
      return null;
    }
  },

  downloadUpdate: async () => {
    try {
      await ipcCall<void>(IPC.updateDownload);
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  installUpdate: async () => {
    try {
      await ipcCall<void>(IPC.updateInstall);
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  refreshProxyStatus: async () => {
    try {
      set({ proxyStatus: await ipcCall<ProxyStatusDTO>(IPC.proxyGetStatus) });
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  startProxy: async () => {
    try {
      const status: ProxyStatusDTO = await ipcCall<ProxyStatusDTO>(IPC.proxyStart);
      set({ proxyStatus: status });
      if (status.state === 'error') {
        set({ error: status.errorMessage || '代理启动失败' });
      } else {
        set({ notice: `代理已在 ${status.baseUrl} 监听` });
        await get().detectClients();
      }
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  stopProxy: async () => {
    try {
      set({ proxyStatus: await ipcCall<ProxyStatusDTO>(IPC.proxyStop) });
      set({ notice: '代理已停止' });
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  restartProxy: async () => {
    try {
      const status: ProxyStatusDTO = await ipcCall<ProxyStatusDTO>(IPC.proxyRestart);
      set({ proxyStatus: status });
      if (status.state === 'error') {
        set({ error: status.errorMessage || '代理重试绑定失败' });
      } else {
        set({ notice: `代理已在 ${status.baseUrl} 重新监听` });
        await get().detectClients();
      }
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  refreshOwnership: async () => {
    try {
      const ownership: OwnershipDTO = await ipcCall<OwnershipDTO>(IPC.ownershipGet, {
        providerId: get().selectedId,
        period: get().ownershipPeriod,
      });
      set({ ownership });
    } catch {
      // 归属是辅助信息，失败不弹错
    }
  },

  setOwnershipPeriod: async (period: UsagePeriod) => {
    set({ ownershipPeriod: period });
    await get().refreshOwnership();
  },

  runDiagnostics: async () => {
    set({ diagRunning: true });
    try {
      const diag: DiagReport = await ipcCall<DiagReport>(IPC.diagRun);
      set({ diag });
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    } finally {
      set({ diagRunning: false });
    }
  },

  copyDiagnostics: async () => {
    try {
      await ipcCall<{ copied: boolean }>(IPC.diagCopy);
      set({ notice: '自检结果已复制到剪贴板' });
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  calibrate: async () => {
    try {
      const calibration: CalibrationResult = await ipcCall<CalibrationResult>(IPC.diagCalibrate, {
        providerId: get().selectedId,
      });
      set({ calibration });
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  detectClients: async () => {
    try {
      set({ clients: await ipcCall<ClientTargetStatus[]>(IPC.clientDetect) });
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  loadGuide: async () => {
    try {
      set({ guide: await ipcCall<ClientGuide>(IPC.clientGuide) });
    } catch {
      // 片段是辅助信息，失败不打断
    }
  },

  adoptClient: async (targetId: ClientTargetId, allowCreate: boolean = false) => {
    try {
      const result: AdoptResult = await ipcCall<AdoptResult>(IPC.clientAdopt, { targetId, allowCreate });
      set({ notice: result.message });
      if (result.action === 'error') set({ error: result.message });
      await get().detectClients();
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  restoreClient: async (targetId: ClientTargetId) => {
    try {
      const result: RestoreResult = await ipcCall<RestoreResult>(IPC.clientRestore, { targetId });
      set({ notice: result.message });
      if (result.action === 'error') set({ error: result.message });
      await get().detectClients();
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  copyText: async (text: string) => {
    try {
      await ipcCall<{ copied: boolean }>(IPC.appCopyText, { text });
      set({ notice: '已复制到剪贴板' });
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    }
  },

  // 通知栏：失败静默降级，绝不弹错（号主公告属于辅助信息）
  loadNotices: async (force: boolean = false) => {
    try {
      const result: NoticeListResultDTO = await ipcCall<NoticeListResultDTO>(IPC.noticeList, { force });
      set({ notices: result.items, noticesFailed: result.failed });
    } catch {
      set({ notices: [], noticesFailed: true });
    }
  },

  // 模型用量：只读本地账本，按当前选中的 provider 过滤
  loadModelUsage: async (range?: UsageRange) => {
    const nextRange: UsageRange = range ?? get().modelUsageRange;
    set({ usageLoading: true });
    try {
      const usage: ModelUsageDTO = await ipcCall<ModelUsageDTO>(IPC.usageModels, {
        range: nextRange,
        providerId: get().selectedId || undefined,
      });
      set({ modelUsage: usage, modelUsageRange: nextRange });
    } catch (error: unknown) {
      set({ error: errorMessageOf(error) });
    } finally {
      set({ usageLoading: false });
    }
  },

  setUsageRange: async (range: UsageRange) => {
    set({ modelUsageRange: range });
    await get().loadModelUsage(range);
  },

  setPage: (page: DesktopPage) => set({ page }),
  setAddDialogOpen: (open: boolean) => set({ addDialogOpen: open }),
  setUpdateDialogOpen: (open: boolean) => set({ updateDialogOpen: open }),
  clearError: () => set({ error: '' }),
  clearNotice: () => set({ notice: '' }),
}));
