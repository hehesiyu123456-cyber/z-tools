import { net } from 'electron';
import * as fs from 'node:fs';
import { EVENT } from '../../shared/ipcChannels';
import {
  DEFAULT_EPSILON,
  planUsedPoints,
  quotasForTier,
} from '../../shared/quotaRules';
import {
  errorMessageOf,
  type Attribution,
  type LedgerRowDTO,
  type ProviderSummary,
  type QuotaSnapshotDTO,
  type QuotaWindowDTO,
} from '../../shared/ipcTypes';
import { paths } from '../utils/paths';
import { atomicWriteJson, type ConfigStore } from './configStore';
import type { KeyVault } from './keyVault';
import type { LedgerStore } from './ledgerStore';
import type { SafeLogger } from './logger';
import type { QuotaFetcher, RawQuota } from './quotaFetcher';
import type { WindowManager } from '../window';

interface SchedulerDeps {
  configStore: ConfigStore;
  keyVault: KeyVault;
  ledgerStore: LedgerStore;
  fetcher: QuotaFetcher;
  windowManager: WindowManager;
  logger: SafeLogger;
  cachePath?: string;
}

interface WorkItem {
  snapshot: QuotaSnapshotDTO;
  row: LedgerRowDTO;
  signature: string;
  deltaFiveHour: number;
  deltaWeekly: number;
}

/**
 * 定时拉取套餐余量 → U_plan = T×(1-R) → 与上次快照求差 → 写 NDJSON 账本。
 * 回补/重置负差记 0；本机多 K 同窗口正差标 pending。
 */
export class QuotaScheduler {
  private readonly deps: SchedulerDeps;
  private readonly cachePath: string;
  private timer: NodeJS.Timeout | null = null;
  private online: boolean = true;

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
    this.cachePath = deps.cachePath ?? paths.cachePath;
  }

  start(): void {
    this.stop();
    const interval: number = this.deps.configStore.get().refreshIntervalMs;
    this.timer = setInterval(() => {
      void this.pollAll();
    }, interval);
    void this.pollAll();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  restart(): void {
    this.start();
  }

  async pollNow(providerId?: string): Promise<QuotaSnapshotDTO[]> {
    const providers: ProviderSummary[] = this.deps.keyVault.list();
    const targets: ProviderSummary[] = providerId
      ? providers.filter((provider: ProviderSummary) => provider.id === providerId)
      : providers;
    if (targets.length === 0) return [];

    this.syncOnlineState();
    if (!this.online) {
      this.deps.logger.warn('离线状态，返回本地缓存额度');
      return targets
        .map((provider: ProviderSummary) => this.getCached(provider.id))
        .filter((snapshot: QuotaSnapshotDTO | null): snapshot is QuotaSnapshotDTO => snapshot !== null);
    }

    const settings = this.deps.configStore.get();
    const works: WorkItem[] = [];

    for (const provider of targets) {
      try {
        const apiKey: string = this.deps.keyVault.decrypt(provider.id);
        const raw: RawQuota = await this.deps.fetcher.fetch(apiKey, settings.authScheme);
        const baseTotals = quotasForTier(provider.tier);
        const override = settings.billing.planTotalsOverride;
        const totals =
          override && override.weekly > 0 && override.fiveHour > 0 ? override : baseTotals;
        const fetchedAt: string = new Date().toISOString();
        const fiveHour: QuotaWindowDTO = this.windowOf(
          totals.fiveHour,
          raw.fiveHourRemainRatio,
          raw.fiveHourResetSeconds,
        );
        const weekly: QuotaWindowDTO = this.windowOf(
          totals.weekly,
          raw.weeklyRemainRatio,
          raw.weeklyResetSeconds,
        );
        const signature: string = `${provider.tier}|${totals.weekly}|${totals.fiveHour}`;
        const previous: LedgerRowDTO | null = this.deps.ledgerStore.lastOf(signature);
        const deltaFiveHour: number = previous ? fiveHour.usedPoints - previous.fiveHourUsedPoints : 0;
        const deltaWeekly: number = previous ? weekly.usedPoints - previous.weeklyUsedPoints : 0;
        const row: LedgerRowDTO = this.buildRow(
          provider,
          fetchedAt,
          signature,
          fiveHour,
          weekly,
          deltaFiveHour,
          deltaWeekly,
          previous,
        );
        const snapshot: QuotaSnapshotDTO = {
          providerId: provider.id,
          mask: provider.mask,
          tier: provider.tier,
          fiveHour,
          weekly,
          attribution: row.attribution,
          offline: false,
          fetchedAt,
          scope: 'plan',
          source: 'api',
        };
        works.push({ snapshot, row, signature, deltaFiveHour, deltaWeekly });
        this.deps.keyVault.touch(provider.id, 'active', fetchedAt);
      } catch (error: unknown) {
        const message: string = errorMessageOf(error);
        this.deps.logger.error('额度拉取失败', { providerId: provider.id, message });
        this.deps.keyVault.touch(provider.id, 'error', null);
        this.deps.windowManager.send(EVENT.quotaError, { providerId: provider.id, message });
        this.syncOnlineState();
      }
    }

    if (works.length > 0) {
      const activeBySignature: Record<string, number> = {};
      for (const item of works) {
        if (item.deltaFiveHour > 0 || item.deltaWeekly > 0) {
          activeBySignature[item.signature] = (activeBySignature[item.signature] ?? 0) + 1;
        }
      }
      for (const item of works) {
        const hasDelta: boolean = item.deltaFiveHour > 0 || item.deltaWeekly > 0;
        const attribution: Attribution = !hasDelta
          ? 'unknown'
          : activeBySignature[item.signature] >= 2
            ? 'pending'
            : 'estimated';
        item.row.attribution = attribution;
        item.snapshot.attribution = attribution;
        this.deps.ledgerStore.append(item.row);
        this.deps.windowManager.send(EVENT.ledgerUpdated, {
          providerId: item.row.providerId,
          row: item.row,
        });
        this.deps.windowManager.send(EVENT.quotaUpdated, item.snapshot);
      }
      this.writeCache(works.map((item: WorkItem) => item.snapshot));
    }

    return works.map((item: WorkItem) => item.snapshot);
  }

  /** 离线时读缓存；返回 DTO 明确标记 source=cache、offline=true。 */
  getCached(providerId: string): QuotaSnapshotDTO | null {
    const cached: QuotaSnapshotDTO | undefined = this.readCache()[providerId];
    if (!cached) return null;
    return { ...cached, source: 'cache', offline: !net.isOnline(), attribution: cached.attribution };
  }

  private async pollAll(): Promise<void> {
    try {
      await this.pollNow();
    } catch (error: unknown) {
      this.deps.logger.error('定时轮询异常', error);
    }
  }

  private windowOf(total: number, ratio: number, resetSeconds: number | null): QuotaWindowDTO {
    return {
      usedPoints: planUsedPoints(total, ratio),
      totalPoints: total,
      remainRatio: Math.round(Math.min(1, Math.max(0, ratio)) * 10_000) / 10_000,
      resetSeconds,
    };
  }

  private buildRow(
    provider: ProviderSummary,
    fetchedAt: string,
    signature: string,
    fiveHour: QuotaWindowDTO,
    weekly: QuotaWindowDTO,
    rawDeltaFiveHour: number,
    rawDeltaWeekly: number,
    previous: LedgerRowDTO | null,
  ): LedgerRowDTO {
    const notes: string[] = [];
    let event: LedgerRowDTO['event'] = 'snapshot';
    let deltaFiveHour: number = Math.max(0, rawDeltaFiveHour);
    let deltaWeekly: number = Math.max(0, rawDeltaWeekly);

    if (!previous) {
      notes.push('首次快照，仅建立基线');
    } else {
      if (rawDeltaFiveHour < -DEFAULT_EPSILON) {
        event = 'replenish';
        deltaFiveHour = 0;
        notes.push('5h 滚动回补，本轮不记消耗');
      }
      if (rawDeltaWeekly < -DEFAULT_EPSILON) {
        event = 'reset';
        deltaWeekly = 0;
        notes.push('周额度硬重置，本轮不记消耗');
      }
    }

    return {
      id: `${fetchedAt}-${provider.id}`,
      ts: fetchedAt,
      providerId: provider.id,
      planSignature: signature,
      fiveHourUsedPoints: fiveHour.usedPoints,
      weeklyUsedPoints: weekly.usedPoints,
      deltaFiveHour: Math.round(deltaFiveHour * 100) / 100,
      deltaWeekly: Math.round(deltaWeekly * 100) / 100,
      event,
      attribution: 'unknown',
      note: notes.join('；') || '本地快照差归因估算',
      schemaVersion: 2,
      kind: 'snapshot',
    };
  }

  private syncOnlineState(): void {
    const current: boolean = net.isOnline();
    if (current !== this.online) {
      this.online = current;
      this.deps.windowManager.send(EVENT.appOffline, { offline: !current });
    }
  }

  private readCache(): Record<string, QuotaSnapshotDTO> {
    try {
      if (!fs.existsSync(this.cachePath)) return {};
      const parsed: unknown = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
      if (typeof parsed !== 'object' || parsed === null) return {};
      return parsed as Record<string, QuotaSnapshotDTO>;
    } catch {
      return {};
    }
  }

  private writeCache(snapshots: QuotaSnapshotDTO[]): void {
    try {
      const merged: Record<string, QuotaSnapshotDTO> = this.readCache();
      for (const snapshot of snapshots) merged[snapshot.providerId] = snapshot;
      atomicWriteJson(this.cachePath, merged);
    } catch (error: unknown) {
      this.deps.logger.error('缓存写入失败', error);
    }
  }
}
