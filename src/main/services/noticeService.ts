import type { NoticeDTO, NoticeLevel, NoticeListResultDTO } from '../../shared/ipcTypes';
import type { SafeLogger } from './logger';

/**
 * 号主通知（只读公告）：两个公开源并发取、按 id 去重、取最新发布者。
 * 安全边界：只做 HTTPS GET + JSON 解析，绝不读设置/K/本地文件，也绝不把内容写盘。
 */
export const NOTICE_SOURCES: readonly string[] = [
  'https://flamehalberd.top/notices.json',
  // 用 HEAD 而不是 main：HEAD 恒等于默认分支，且实测 raw 的边缘节点对显式分支名
  // 可能残留旧 404（提交已存在、main 仍 404、HEAD 却 200），HEAD 可绕开该缓存。
  'https://raw.githubusercontent.com/hehesiyu123456-cyber/z-tools/HEAD/notices.json',
];

/** 单源 5s 超时：慢源不能拖住另一源，也不能拖住 UI。 */
export const NOTICE_FETCH_TIMEOUT_MS = 5_000;
/** 进程内缓存 10 分钟，避免频繁拉取。 */
export const NOTICE_CACHE_MS = 10 * 60 * 1000;
/** 最多展示 5 条，防止通知栏被历史公告淹没。 */
export const NOTICE_MAX_ITEMS = 5;
/** 首屏延后 8s 拉取：不抢启动关键路径。 */
export const NOTICE_FIRST_DELAY_MS = 8_000;
/** 之后每 60 分钟刷新一次。 */
export const NOTICE_REFRESH_MS = 60 * 60 * 1000;
/** 单源响应体上限：防止被塞一个几百 MB 的 JSON。 */
const MAX_RESPONSE_CHARS = 200_000;

const LEVELS: readonly NoticeLevel[] = ['info', 'warning', 'critical'];

function toText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

/** 时间字符串 → 毫秒；非法返回 null（由调用方决定丢弃还是忽略）。 */
function toTimeMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms: number = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * 单源解析：{schemaVersion, notices:[...]}。
 * 任一字段不合格就把该条丢掉（不整份拒绝），也绝不抛错。
 */
export function parseNoticeFile(raw: unknown): NoticeDTO[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const entries: unknown = (raw as { notices?: unknown }).notices;
  if (!Array.isArray(entries)) return [];

  const parsed: NoticeDTO[] = [];
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const id: string = toText(record.id, 64);
    const title: string = toText(record.title, 120);
    const body: string = toText(record.body, 1_000);
    const publishedMs: number | null = toTimeMs(record.publishedAt);
    if (!id || !title || !body || publishedMs === null) continue;

    const level: NoticeLevel = LEVELS.includes(record.level as NoticeLevel)
      ? (record.level as NoticeLevel)
      : 'info';
    const expiresMs: number | null = toTimeMs(record.expiresAt);
    parsed.push({
      id,
      level,
      title,
      body,
      publishedAt: toIso(publishedMs),
      expiresAt: expiresMs === null ? undefined : toIso(expiresMs),
      enabled: record.enabled !== false,
      dismissible: record.dismissible !== false,
    });
  }
  return parsed;
}

/**
 * 多源合并：
 * 1) 同 id 只留一条，publishedAt 更晚者胜（后改的公告覆盖前一次）；
 * 2) 过滤 enabled===false；
 * 3) 过滤已过期（expiresAt <= now）；
 * 4) publishedAt 倒序；
 * 5) 截断到 cap 条。
 */
export function mergeNotices(
  groups: readonly NoticeDTO[][],
  nowMs: number,
  cap: number = NOTICE_MAX_ITEMS,
): NoticeDTO[] {
  const limit: number = Math.max(0, Math.floor(cap));
  if (limit === 0) return [];

  const byId = new Map<string, NoticeDTO>();
  for (const group of groups) {
    for (const notice of group) {
      const existing: NoticeDTO | undefined = byId.get(notice.id);
      const currentMs: number = toTimeMs(notice.publishedAt) ?? 0;
      const existingMs: number = existing ? toTimeMs(existing.publishedAt) ?? 0 : -1;
      if (!existing || currentMs >= existingMs) byId.set(notice.id, notice);
    }
  }

  return [...byId.values()]
    .filter((notice: NoticeDTO) => notice.enabled !== false)
    .filter((notice: NoticeDTO) => {
      if (!notice.expiresAt) return true;
      const expiresMs: number | null = toTimeMs(notice.expiresAt);
      return expiresMs === null ? true : expiresMs > nowMs;
    })
    .sort((left: NoticeDTO, right: NoticeDTO) => {
      const delta: number = (toTimeMs(right.publishedAt) ?? 0) - (toTimeMs(left.publishedAt) ?? 0);
      if (delta !== 0) return delta;
      return left.id.localeCompare(right.id);
    })
    .slice(0, limit);
}

export interface NoticeServiceDeps {
  logger?: SafeLogger;
  /** 测试注入：默认用全局 fetch，绝不引入第三方 HTTP 库。 */
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface SourceResult {
  ok: boolean;
  items: NoticeDTO[];
}

/** 通知服务：启动后 +8s 首拉、之后 60 分钟一次；list() 带 10 分钟缓存且永不抛错。 */
export class NoticeService {
  private readonly logger?: SafeLogger;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private cache: { at: number; result: NoticeListResultDTO } | null = null;
  private inFlight: Promise<NoticeListResultDTO> | null = null;
  private timers: Array<ReturnType<typeof setTimeout>> = [];
  private intervals: Array<ReturnType<typeof setInterval>> = [];

  constructor(deps: NoticeServiceDeps = {}) {
    this.logger = deps.logger;
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
  }

  /** 定时器全部 unref：绝不阻止进程/测试退出。 */
  start(): void {
    if (this.timers.length > 0) return;
    const first: ReturnType<typeof setTimeout> = setTimeout(() => {
      void this.list(true);
    }, NOTICE_FIRST_DELAY_MS);
    const interval: ReturnType<typeof setInterval> = setInterval(() => {
      void this.list(true);
    }, NOTICE_REFRESH_MS);
    for (const handle of [first, interval]) {
      const candidate = handle as unknown as { unref?: () => void };
      if (typeof candidate.unref === 'function') candidate.unref();
    }
    this.timers = [first];
    this.intervals = [interval];
    this.logger?.info('通知服务已排程', { firstDelayMs: NOTICE_FIRST_DELAY_MS, intervalMs: NOTICE_REFRESH_MS });
  }

  stop(): void {
    for (const handle of this.timers) {
      clearTimeout(handle);
    }
    for (const handle of this.intervals) {
      clearInterval(handle);
    }
    this.timers = [];
    this.intervals = [];
  }

  /** 取通知：10 分钟内走缓存；force=true 强制重拉。任何异常都归一为 failed=true。 */
  async list(force: boolean = false): Promise<NoticeListResultDTO> {
    const nowMs: number = this.now();
    if (!force && this.cache && nowMs - this.cache.at < NOTICE_CACHE_MS) return this.cache.result;
    if (this.inFlight) return this.inFlight;

    const run: Promise<NoticeListResultDTO> = this.fetchAll()
      .then((result: NoticeListResultDTO) => {
        this.cache = { at: this.now(), result };
        if (result.failed) {
          this.logger?.warn('通知拉取失败：两源均不可用，界面降级为端点提示');
        } else {
          this.logger?.info('通知拉取完成', { count: result.items.length });
        }
        return result;
      })
      .catch((error: unknown) => {
        this.logger?.warn('通知拉取异常已兜底', { detail: String(error) });
        return this.failure();
      })
      .finally(() => {
        this.inFlight = null;
      });
    this.inFlight = run;
    return run;
  }

  private failure(): NoticeListResultDTO {
    return { items: [], fetchedAt: toIso(this.now()), failed: true };
  }

  private async fetchAll(): Promise<NoticeListResultDTO> {
    const nowMs: number = this.now();
    const results: SourceResult[] = await Promise.all(
      NOTICE_SOURCES.map((url: string) => this.fetchOne(url)),
    );
    const succeeded: SourceResult[] = results.filter((item: SourceResult) => item.ok);
    if (succeeded.length === 0) return { ...this.failure(), fetchedAt: toIso(nowMs) };
    return {
      items: mergeNotices(
        succeeded.map((item: SourceResult) => item.items),
        nowMs,
      ),
      fetchedAt: toIso(nowMs),
      failed: false,
    };
  }

  /** 单源：5s 超时 + 体积上限 + JSON 解析全兜住；失败只回 ok=false，不抛错。 */
  private async fetchOne(url: string): Promise<SourceResult> {
    if (typeof this.fetchImpl !== 'function') return { ok: false, items: [] };
    const controller = new AbortController();
    const timer: ReturnType<typeof setTimeout> = setTimeout(() => controller.abort(), NOTICE_FETCH_TIMEOUT_MS);
    try {
      const response: Response = await this.fetchImpl(url, {
        method: 'GET',
        signal: controller.signal,
        headers: { accept: 'application/json', 'cache-control': 'no-cache' },
      });
      if (!response.ok) return { ok: false, items: [] };
      const text: string = (await response.text()).replace(/^\uFEFF/, '');
      if (!text || text.length > MAX_RESPONSE_CHARS) return { ok: false, items: [] };
      return { ok: true, items: parseNoticeFile(JSON.parse(text) as unknown) };
    } catch {
      return { ok: false, items: [] };
    } finally {
      clearTimeout(timer);
    }
  }
}
