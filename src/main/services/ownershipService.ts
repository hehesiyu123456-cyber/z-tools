import type { LedgerRowDTO, OwnershipDTO, QuotaSnapshotDTO, UsagePeriod } from '../../shared/ipcTypes';
import { quotasForTier } from '../../shared/quotaRules';
import type { KeyVault } from './keyVault';
import type { LedgerStore } from './ledgerStore';
import type { QuotaScheduler } from './quotaScheduler';

interface OwnershipDeps {
  keyVault: KeyVault;
  ledgerStore: LedgerStore;
  scheduler: QuotaScheduler;
}

const HOUR_MS = 3_600_000;

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

/**
 * 归属：我的 = 本机代理实测（账本 request 行）；
 * 套餐已用 = API 权威（两人共享）；对方 = max(0, 套餐已用 − 我的)（估算）。
 * 永远同时给额度点与百分比，并标来源与时序差。
 */
export class OwnershipService {
  private readonly deps: OwnershipDeps;

  constructor(deps: OwnershipDeps) {
    this.deps = deps;
  }

  get(providerId: string, period: UsagePeriod = 'week'): OwnershipDTO {
    // 'all' / 空 → 统计本机全部 request 行（含 unbound，即尚未绑定到具体 K 的请求）。
    // 语义对齐用户要求：「本机跑的都算我的」，未命中 K 指纹的也不能丢。
    const scopeAll: boolean = !providerId || providerId === 'all';
    const firstId: string = this.deps.keyVault.list()[0]?.id ?? '';
    const id: string = scopeAll ? firstId : providerId;
    const now: number = Date.now();
    const windowMs: number = period === '5h' ? 5 * HOUR_MS : period === 'session' ? 0 : 7 * 24 * HOUR_MS;
    const from: string | undefined = windowMs > 0 ? new Date(now - windowMs).toISOString() : undefined;

    const requestRows: LedgerRowDTO[] = (
      scopeAll
        ? this.deps.ledgerStore.query({ providerId: undefined, from, kind: 'request' })
        : [
            // 指定了 K 时，除了该 K 的请求，还要计入 unbound：
            // 客户端里用的 K 与软件里登记的 K 不一致时指纹匹配不上，
            // 但这些请求同样是本机发出的，不能算成「对方」的。
            ...this.deps.ledgerStore.query({ providerId, from, kind: 'request' }),
            ...this.deps.ledgerStore.query({ providerId: 'unbound', from, kind: 'request' }),
          ]
    ).sort((a: LedgerRowDTO, b: LedgerRowDTO) => a.ts.localeCompare(b.ts));

    const myPoints: number = round2(
      requestRows.reduce((sum: number, row: LedgerRowDTO) => sum + (Number(row.points) || 0), 0),
    );

    const snapshot: QuotaSnapshotDTO | null = id ? this.deps.scheduler.getCached(id) : null;
    const planUsedPoints: number = snapshot
      ? round2(period === '5h' ? snapshot.fiveHour.usedPoints : snapshot.weekly.usedPoints)
      : 0;
    const planSource: OwnershipDTO['planSource'] = snapshot ? 'cache' : 'none';

    const peerPoints: number = round2(Math.max(0, planUsedPoints - myPoints));
    // 百分比基准 = 套餐额度总量（不是套餐已用量）。
    // 用户口径是「我用了套餐的百分之几」，与官方接口返回的 percentage 同基准，才可直接对比。
    const providers = this.deps.keyVault.list();
    const owner = scopeAll ? providers[0] : providers.find((item) => item.id === providerId);
    const totals = quotasForTier(owner?.tier ?? 'Max');
    const totalPoints: number = period === '5h' ? totals.fiveHour : totals.weekly;
    const myPct: number = totalPoints > 0 ? round2((myPoints / totalPoints) * 100) : 0;
    const peerPct: number = totalPoints > 0 ? round2((peerPoints / totalPoints) * 100) : 0;

    const overPlan: boolean = planUsedPoints > 0 && myPoints > planUsedPoints;
    const notes: string[] = [
      '我的 = 本机代理实测（账本 request 行，含未匹配到 K 的请求）',
      snapshot
        ? '套餐已用 = API 权威值（两人共享，本地缓存）'
        : '套餐已用暂不可用（无快照），请先刷新额度',
      '对方 = 套餐已用 − 我的（估算）',
      `百分比基准 = 套餐${period === '5h' ? '5 小时' : '周'}额度 ${totalPoints} 点`,
    ];
    if (overPlan) {
      notes.push('我的已达/超过套餐已用（快照与请求存在时序差），对方按 0 计，请刷新套餐数据');
    }

    return {
      providerId: id,
      period,
      myPoints,
      planUsedPoints,
      peerPoints,
      myPct,
      peerPct,
      myRequestCount: requestRows.length,
      planSource,
      asOf: snapshot?.fetchedAt ?? new Date(now).toISOString(),
      note: notes.join('；'),
    };
  }
}
