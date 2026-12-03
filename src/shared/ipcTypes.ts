/** 全链路统一响应包：与现有 API {code,data,message} 同形，code=0 成功。 */
export interface IpcResult<T> {
  code: number;
  data: T | null;
  message: string;
}

export type TierName = 'Lite' | 'Pro' | 'Max';
export type Attribution = 'estimated' | 'pending' | 'unknown';
export type ProviderStatus = 'active' | 'offline' | 'error';
export type WarnLevel = 'normal' | 'warning' | 'danger';
export type BillingMode = 'prompts' | 'points';
export type LedgerKind = 'snapshot' | 'request';
export type UpdateSourceId = 'github' | 'selfhosted';

export interface PointsCoefficient {
  input: number;
  cachedInput: number;
  output: number;
}

/** 用户覆盖：任一字段缺省即回落内置。 */
export interface ModelRateOverride {
  prompts?: { normal: number; peak: number };
  points?: Partial<PointsCoefficient>;
}

export interface BillingConfig {
  mode: BillingMode;
  overrides: Record<string, ModelRateOverride>;
  planTotalsOverride: { weekly: number; fiveHour: number } | null;
}

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
}

export interface RequestCost {
  model: string;
  isPeak: boolean;
  mode: BillingMode;
  points: number;
  usage: TokenUsage;
  breakdown: { inputPoints: number; cachedPoints: number; outputPoints: number };
  coefficientSource: 'default' | 'override' | 'fallback';
}

export interface UpdateSource {
  id: UpdateSourceId;
  enabled: boolean;
  url: string;
}

/** 更新源配置：两源均走 generic provider，order 仅用于「同版本优先」。 */
export interface UpdateConfig {
  /** GitHub 静态直取基址：https://github.com/<owner>/<repo>/releases/latest/download/ ；留空跳过 */
  githubBase: string;
  /** 自建更新基址：https://flamehalberd.top/updates/ */
  selfHostedBase: string;
  /** 默认 ['github','selfhosted'] */
  order: UpdateSourceId[];
}

/** 单源检查结果：失败也必须逐条回传原因，绝不静默。 */
export interface UpdateSourceAttempt {
  source: UpdateSourceId;
  url: string;
  ok: boolean;
  version: string | null;
  reason: string;
}

export interface AppInfo {
  version: string;
  productName: string;
  platform: 'win32';
  userDataPath: string;
}

export interface AppSettings {
  tier: TierName;
  /** 套餐人数（内部字段名沿用 carpoolSize，勿改以免触发配置迁移） */
  carpoolSize: number;
  refreshIntervalMs: number;
  defaultCapPct: number;
  autoLaunch: boolean;
  authScheme: 'raw' | 'bearer';
  // 代理
  proxyEnabled: boolean;
  proxyPort: number;
  /**
   * 上游路由策略。auto＝按请求路径的协议族自动选：/v1/messages* 走 Anthropic 端点，
   * /chat/completions、/responses、/embeddings 等 OpenAI 协议路径走 coding 端点。
   */
  proxyUpstream: 'auto' | 'anthropic' | 'coding' | 'custom';
  proxyUpstreamCustom: string;
  // 计费
  billing: BillingConfig;
  // 更新（双源）
  update: UpdateConfig;
  // 客户端接入：改端口时联动改写已接入的 base url
  autoRewritePortOnAdopt: boolean;
  /** 旧字段，仅用于迁移：load() 时若 update 缺失则映射为 update.selfHostedBase，之后不再写入。 */
  updateUrl?: string;
}

export interface ProviderSummary {
  id: string;
  mask: string;
  label: string;
  tier: TierName;
  p: number;
  status: ProviderStatus;
  lastFetchedAt: string | null;
}

/** 套餐级权威数据（API 直返 + U_plan 反推），与个人级数据物理分栏。 */
export interface QuotaWindowDTO {
  usedPoints: number;
  totalPoints: number;
  remainRatio: number;
  resetSeconds: number | null;
}

export interface QuotaSnapshotDTO {
  providerId: string;
  mask: string;
  tier: TierName;
  fiveHour: QuotaWindowDTO;
  weekly: QuotaWindowDTO;
  attribution: Attribution;
  offline: boolean;
  fetchedAt: string;
  scope: 'plan';
  source: 'api' | 'cache';
}

/** 本地账本行：快照差（kind=snapshot）或代理实测请求（kind=request）。 */
export interface LedgerRowDTO {
  id: string;
  ts: string;
  providerId: string;
  planSignature: string;
  fiveHourUsedPoints: number;
  weeklyUsedPoints: number;
  deltaFiveHour: number;
  deltaWeekly: number;
  event: 'snapshot' | 'replenish' | 'reset';
  attribution: Attribution;
  note: string;
  schemaVersion: number; // 默认 2；格式升级/迁移用
  kind: LedgerKind; // 旧行迁移补 'snapshot'
  // 仅 kind==='request' 使用：
  model?: string;
  usage?: TokenUsage;
  points?: number;
  billingMode?: BillingMode;
  isPeak?: boolean;
  endpoint?: string;
  upstream?: 'anthropic' | 'coding' | 'custom';
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseNotes: string;
  /** 命中的源（download 必须复用它）；无命中为 null */
  source: UpdateSourceId | null;
  feedUrl: string | null;
  sourcesTried: UpdateSourceId[];
  /** 逐源结果（成功/失败原因），全部失败时用于明确报错 */
  attempts: UpdateSourceAttempt[];
}

export interface UpdateProgress {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error';
  percent: number;
  version?: string;
  message?: string;
  source?: UpdateSourceId | null;
}

export type ProxyState = 'stopped' | 'starting' | 'listening' | 'error';

export interface ProxyStatusDTO {
  state: ProxyState;
  host: '127.0.0.1';
  port: number;
  baseUrl: string;
  upstreamBase: string;
  errorCode: 'EADDRINUSE' | 'EACCES' | 'OTHER' | null;
  errorMessage: string;
  startedAt: string | null;
  requestCount: number;
  pointsSinceStart: number;
  pendingRequests: number;
  lastErrorAt: string | null;
}

export type UsagePeriod = 'session' | '5h' | 'week';

export interface OwnershipDTO {
  providerId: string;
  period: UsagePeriod;
  myPoints: number;
  planUsedPoints: number;
  peerPoints: number;
  myPct: number;
  peerPct: number;
  myRequestCount: number;
  planSource: 'api' | 'cache' | 'none';
  asOf: string;
  note: string;
}

export type DiagStatus = 'PASS' | 'FAIL' | 'WARN' | 'SKIP';

export interface DiagItem {
  id: string;
  label: string;
  status: DiagStatus;
  detail: string;
  fix?: string;
}

export interface DiagReport {
  ranAt: string;
  items: DiagItem[];
  summary: string;
}

export interface CalibrationResult {
  window: { from: string; to: string };
  requestCount: number;
  observedPlanDelta: number;
  promptsPredicted: number;
  pointsPredicted: number;
  betterFit: 'prompts' | 'points' | 'tie';
  note: string;
}

/* ---------- 客户端接入引导（§2.8） ---------- */

export type ClientTargetId =
  | 'env'
  | 'claude-settings'
  | 'claude-settings-local'
  | 'codex'
  | 'zcode'
  | 'workbuddy'
  | 'cursor'
  | 'cline'
  | 'trae';

export type ClientTargetState =
  | 'matched'
  | 'mismatched'
  | 'unset'
  | 'missing'
  | 'unsupported'
  | 'unreadable';

export interface ClientTargetStatus {
  id: ClientTargetId;
  label: string;
  path: string | null;
  state: ClientTargetState;
  currentValue: string | null;
  adoptable: boolean;
  backupPath: string | null;
  note: string;
}

export interface AdoptResult {
  targetId: ClientTargetId;
  action: 'write' | 'skip' | 'error';
  backupPath: string | null;
  message: string;
}

export interface RestoreResult {
  targetId: ClientTargetId;
  action: 'restore' | 'skip' | 'error';
  fromBackup: string | null;
  message: string;
}

export interface ClientGuide {
  anthropicBase: string;
  openaiBase: string;
  snippet: string;
}

/** settings:set 的返回：设置本身 + 端口重启后的代理状态 + 联动改写结果。 */
export interface SettingsPatchResult {
  settings: AppSettings;
  proxy: ProxyStatusDTO | null;
  rewrite: AdoptResult[];
  notice: string;
}

/* ---------- 号主通知栏（F2） ---------- */

export type NoticeLevel = 'info' | 'warning' | 'critical';

/** 单条公告：由号主通过 scripts/publish-notice.mjs 写入仓库根 notices.json。 */
export interface NoticeDTO {
  id: string;
  level: NoticeLevel;
  title: string;
  body: string;
  publishedAt: string;
  expiresAt?: string;
  /** false 表示号主临时下线该条（读时过滤） */
  enabled: boolean;
  dismissible: boolean;
}

/** 通知列表：两源全部失败时 failed=true，界面降级为常驻端点提示，绝不弹错。 */
export interface NoticeListResultDTO {
  items: NoticeDTO[];
  fetchedAt: string;
  failed: boolean;
}

/* ---------- 按模型用量统计（F3） ---------- */

export type UsageRange = 'today' | '7d' | '30d';

/** 单模型的区间汇总；total 含 cacheCreation（缓存写入也算消耗的 token）。 */
export interface ModelUsageBucketDTO {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  total: number;
}

/** 图表序列：data 与 days 一一对应。 */
export interface ModelUsageSeriesDTO {
  model: string;
  data: number[];
}

export interface ModelUsageSummaryDTO {
  totalTokens: number;
  avgPerDay: number;
  /** cacheRead / (input + cacheRead)，分母为 0 时取 0 */
  cacheHitRate: number;
  /** 非高峰请求占比（按请求条数，不按 token） */
  offPeakRatio: number;
}

export interface ModelUsageDTO {
  range: UsageRange;
  /** 本地日期桶（YYYY-MM-DD），末位为今天 */
  days: string[];
  /** 按 total 倒序 */
  models: ModelUsageBucketDTO[];
  series: ModelUsageSeriesDTO[];
  summary: ModelUsageSummaryDTO;
  /** 区间内请求条数，用于空状态判断 */
  requestCount: number;
}

/** 渲染进程可见的完整 API。 */
export interface ZToolsApi {
  invoke<T>(channel: string, payload?: unknown): Promise<IpcResult<T>>;
  on(channel: string, handler: (payload: unknown) => void): () => void;
}

declare global {
  interface Window {
    ztools: ZToolsApi;
  }
}

/** 任何字符串进入日志或展示前都必须过一遍脱敏。 */
export function redactSecrets(text: string): string {
  if (typeof text !== 'string') return '';
  return text
    .replace(/sk-[A-Za-z0-9_\-.]{6,}/g, 'sk-************')
    .replace(/Bearer\s+[A-Za-z0-9_\-.]{6,}/gi, 'Bearer ************');
}

/** IPC 成功包。 */
export function okResult<T>(data: T): IpcResult<T> {
  return { code: 0, data, message: '' };
}

/** IPC 失败包；message 已脱敏，可直接展示。 */
export function failResult<T>(message: string, code = 1): IpcResult<T> {
  return { code, data: null, message: redactSecrets(message) || '操作失败' };
}

/** 统一错误转中文展示文案。 */
export function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return redactSecrets(error.message || error.name);
  return redactSecrets(String(error ?? '')) || '操作失败';
}

/** IPC 参数断言：失败时抛出，由 handler 的 try/catch 转成 failResult。 */
export function assertIpc(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
