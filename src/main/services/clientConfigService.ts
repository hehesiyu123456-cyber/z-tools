import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  AdoptResult,
  ClientGuide,
  ClientTargetId,
  ClientTargetStatus,
  RestoreResult,
} from '../../shared/ipcTypes';
import { atomicWriteText } from '../utils/atomicWrite';
import type { SafeLogger } from './logger';

const SETTINGS_KEY = 'ANTHROPIC_BASE_URL';
const BACKUP_KEEP = 5;
/** Codex 的 provider 段前缀：只在这个段内动手，段外一字不动。 */
const CODEX_PROVIDER_PREFIX = 'model_providers.';
const CODEX_SECTION_NAME = 'ztools';

/**
 * 配置文件形态：
 * - claude-env：Claude Code 的 settings.json，改 env.ANTHROPIC_BASE_URL
 * - codex-toml：Codex CLI 的 config.toml，行级改 model_providers.*.base_url / wire_api
 * - zcode-json：ZCode 的 provider_config.json，改 providerRules[].config.api.baseUrl
 * - workbuddy-models：WorkBuddy 的 models.json（顶层数组），改每个元素的 url
 * - env / gui：只读检测，不给自动写
 */
type TargetFormat =
  | 'claude-env'
  | 'codex-toml'
  | 'zcode-json'
  | 'workbuddy-models'
  | 'env'
  | 'gui';

interface TargetSpec {
  id: ClientTargetId;
  label: string;
  format: TargetFormat;
  /** 只由 os.homedir() 派生；绝不接受外部传入路径 */
  file: string | null;
  note: string;
  /** 文件缺失时是否允许「创建并接入」（仅 claude-* 与 codex） */
  creatable: boolean;
  /** 形态存在但一个可改条目都没有时的补充说明 */
  emptyNote?: string;
}

interface ClientConfigDeps {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  logger?: SafeLogger;
}

/** 一次改写动作的入参：matchFrom 非空时只改「精确等于该地址」的条目（端口联动用）。 */
interface TransformOptions {
  proxyBase: string;
  matchFrom: string | null;
}

type ReadState<T> =
  | { state: 'ok'; value: T }
  | { state: 'missing' }
  | { state: 'unreadable'; reason: string };

interface JsonRead {
  state: 'ok' | 'missing' | 'unreadable';
  value?: unknown;
  reason?: string;
}

function normalizeBase(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\/+$/, '');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* ---------------- Codex config.toml：文本行级手术（不引入 TOML 依赖） ---------------- */

interface CodexTransformOptions extends TransformOptions {
  /** 是否允许「追加 provider 段」（文件已存在或用户点了创建并接入） */
  canAppend: boolean;
}

interface CodexTransform {
  text: string;
  changes: number;
  sawProviderSection: boolean;
}

const SECTION_HEADER = /^\s*\[\[?\s*([^\]]+)\]\]?\s*(?:#.*)?$/;
const BASE_URL_LINE = /^(\s*base_url\s*=\s*)(["'])([^"']*)(\2)(.*)$/;
const WIRE_API_LINE = /^(\s*wire_api\s*=\s*)(["'])([^"']*)(\2)(.*)$/;
const TOP_LEVEL_PROVIDER_KEY = /^\s*model_provider\s*=/;

/**
 * 逐行扫描 config.toml：维护「当前 section」，只在 model_providers.* 段内替换
 * base_url 与 wire_api = "responses"；段外所有行、段内其他行原样保留。
 */
function transformCodexToml(text: string, options: CodexTransformOptions): CodexTransform {
  const lines: string[] = text.split('\n');
  const out: string[] = [];
  let inProviderSection = false;
  let sawProviderSection = false;
  let seenAnySection = false;
  let hasTopLevelProviderKey = false;
  let changes = 0;

  for (const line of lines) {
    const header: RegExpMatchArray | null = line.match(SECTION_HEADER);
    if (header) {
      seenAnySection = true;
      const sectionName: string = header[1].trim();
      inProviderSection = sectionName.startsWith(CODEX_PROVIDER_PREFIX);
      if (inProviderSection) sawProviderSection = true;
      out.push(line);
      continue;
    }

    if (!seenAnySection && TOP_LEVEL_PROVIDER_KEY.test(line)) {
      hasTopLevelProviderKey = true;
      out.push(line);
      continue;
    }

    if (!inProviderSection) {
      out.push(line);
      continue;
    }

    const baseMatch: RegExpMatchArray | null = line.match(BASE_URL_LINE);
    if (baseMatch) {
      const current: string = normalizeBase(baseMatch[3]);
      const shouldReplace: boolean =
        options.matchFrom === null ? current !== options.proxyBase : current === options.matchFrom;
      if (shouldReplace) {
        out.push(`${baseMatch[1]}${baseMatch[2]}${options.proxyBase}${baseMatch[4]}${baseMatch[5]}`);
        changes += 1;
      } else {
        out.push(line);
      }
      continue;
    }

    const wireMatch: RegExpMatchArray | null = line.match(WIRE_API_LINE);
    if (wireMatch) {
      // GLM coding 端点只支持 chat-completions：responses 必须降级成 chat，否则接上也跑不通。
      if (wireMatch[3].trim() === 'responses') {
        out.push(`${wireMatch[1]}${wireMatch[2]}chat${wireMatch[4]}${wireMatch[5]}`);
        changes += 1;
      } else {
        out.push(line);
      }
      continue;
    }

    out.push(line);
  }

  let result: string = out.join('\n');

  if (!sawProviderSection && options.canAppend) {
    const body: string = result.replace(/\s+$/, '');
    const block: string = [
      `[${CODEX_PROVIDER_PREFIX}${CODEX_SECTION_NAME}]`,
      'name = "Z-tools"',
      `base_url = "${options.proxyBase}"`,
      'wire_api = "chat"',
      '',
    ].join('\n');
    result = body ? `${body}\n\n${block}` : block;
    changes += 1;
    sawProviderSection = true;
  }

  if (options.canAppend && sawProviderSection && !hasTopLevelProviderKey) {
    result = `model_provider = "${CODEX_SECTION_NAME}"\n\n${result}`;
    changes += 1;
  }

  return { text: result, changes, sawProviderSection };
}

/** 只读取 model_providers.* 段里的 base_url 值（检测用，不做任何改写）。 */
function collectCodexProviderBaseUrls(text: string): string[] {
  const lines: string[] = text.split('\n');
  const values: string[] = [];
  let inProviderSection = false;
  for (const line of lines) {
    const header: RegExpMatchArray | null = line.match(SECTION_HEADER);
    if (header) {
      inProviderSection = header[1].trim().startsWith(CODEX_PROVIDER_PREFIX);
      continue;
    }
    if (!inProviderSection) continue;
    const baseMatch: RegExpMatchArray | null = line.match(BASE_URL_LINE);
    if (baseMatch) values.push(normalizeBase(baseMatch[3]));
  }
  return values;
}

/* ---------------- ZCode provider_config.json ---------------- */

/** 取出所有带字符串 baseUrl 的 api 对象；结构不符时返回空数组（绝不改动）。 */
function zcodeApis(root: unknown): Record<string, unknown>[] {
  if (!isPlainObject(root)) return [];
  const config: unknown = root.config;
  if (!isPlainObject(config)) return [];
  const rules: unknown = config.providerConfigRules;
  if (!isPlainObject(rules)) return [];
  const list: unknown = rules.providerRules;
  if (!Array.isArray(list)) return [];
  const apis: Record<string, unknown>[] = [];
  for (const rule of list) {
    if (!isPlainObject(rule)) continue;
    const ruleConfig: unknown = rule.config;
    if (!isPlainObject(ruleConfig)) continue;
    const api: unknown = ruleConfig.api;
    if (!isPlainObject(api)) continue;
    if (typeof api.baseUrl !== 'string') continue;
    apis.push(api);
  }
  return apis;
}

function collectZcodeBaseUrls(root: unknown): string[] {
  return zcodeApis(root).map((api: Record<string, unknown>) => normalizeBase(api.baseUrl));
}

/**
 * 只改 api.baseUrl；api.type（anthropic-messages / openai-*）、apiKey、personalModelIds、
 * modelOrder 一律不动 —— 那是用户自己选的协议与模型。
 */
function applyZcodeBaseUrls(root: unknown, options: TransformOptions): number {
  let changes = 0;
  for (const api of zcodeApis(root)) {
    const current: string = normalizeBase(api.baseUrl);
    const shouldReplace: boolean =
      options.matchFrom === null ? current !== options.proxyBase : current === options.matchFrom;
    if (!shouldReplace) continue;
    api.baseUrl = options.proxyBase;
    changes += 1;
  }
  return changes;
}

/* ---------------- WorkBuddy models.json（顶层数组） ---------------- */

function workbuddyEntries(root: unknown): Record<string, unknown>[] {
  if (!Array.isArray(root)) return [];
  return root.filter(
    (item: unknown): item is Record<string, unknown> =>
      isPlainObject(item) && typeof item.url === 'string',
  );
}

function collectWorkbuddyUrls(root: unknown): string[] {
  return workbuddyEntries(root).map((entry: Record<string, unknown>) => normalizeBase(entry.url));
}

/** 只改每个模型的 url（base url）；apiKey 等其余字段一字不动。 */
function applyWorkbuddyUrls(root: unknown, options: TransformOptions): number {
  let changes = 0;
  for (const entry of workbuddyEntries(root)) {
    const current: string = normalizeBase(entry.url);
    const shouldReplace: boolean =
      options.matchFrom === null ? current !== options.proxyBase : current === options.matchFrom;
    if (!shouldReplace) continue;
    entry.url = options.proxyBase;
    changes += 1;
  }
  return changes;
}

/**
 * 客户端接入引导（§2.8）。
 * 安全边界：只改各客户端里的 base url 一项；先备份 → 原子写 → 回读断言 → 失败回滚；
 * unreadable 绝不覆盖；IPC 只收 targetId 枚举；GUI 客户端只给片段不自动改。
 */
export class ClientConfigService {
  private readonly homeDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly logger?: SafeLogger;
  private readonly specs: TargetSpec[];

  constructor(deps: ClientConfigDeps = {}) {
    this.homeDir = deps.homeDir ?? os.homedir();
    this.env = deps.env ?? process.env;
    this.now = deps.now ?? (() => new Date());
    this.logger = deps.logger;
    const claudeDir: string = path.join(this.homeDir, '.claude');
    this.specs = [
      {
        id: 'env',
        label: '环境变量 ANTHROPIC_BASE_URL',
        format: 'env',
        file: null,
        note: '只读检测；写入需改系统环境变量，请按下方片段自行设置后重启终端',
        creatable: false,
      },
      {
        id: 'claude-settings',
        label: 'Claude Code · settings.json',
        format: 'claude-env',
        file: path.join(claudeDir, 'settings.json'),
        note: '可一键接入（仅改 env.ANTHROPIC_BASE_URL，其余键不动）',
        creatable: true,
      },
      {
        id: 'claude-settings-local',
        label: 'Claude Code · settings.local.json',
        format: 'claude-env',
        file: path.join(claudeDir, 'settings.local.json'),
        note: '存在才改写；文件不存在时跳过',
        creatable: true,
      },
      {
        id: 'codex',
        label: 'Codex CLI · config.toml',
        format: 'codex-toml',
        file: path.join(this.homeDir, '.codex', 'config.toml'),
        note:
          '可一键接入（只改 model_providers.* 的 base_url，并把 wire_api 改为 chat）；' +
          'model 名需自行改成 GLM 系列（如 glm-5.2）',
        creatable: true,
        emptyNote: '没有 model_providers.* 段，点「创建并接入」可追加最小 provider 段',
      },
      {
        id: 'zcode',
        label: 'ZCode · provider_config.json',
        format: 'zcode-json',
        file: path.join(this.homeDir, '.zcode', 'v2', 'provider_config.json'),
        note: '可一键接入（只改 providerRules[].config.api.baseUrl，协议与模型名不动）',
        creatable: false,
        emptyNote: '需先在 ZCode 里添加一个提供方后再接入',
      },
      {
        id: 'workbuddy',
        label: 'WorkBuddy · models.json',
        format: 'workbuddy-models',
        file: path.join(this.homeDir, '.workbuddy', 'models.json'),
        note: '可一键接入（只改每个模型的 url，apiKey 一字不动）',
        creatable: false,
        emptyNote: '需先在 WorkBuddy 里添加一个模型后再接入',
      },
      {
        id: 'cursor',
        label: 'Cursor（GUI）',
        format: 'gui',
        file: null,
        note: '不自动修改，请按下方片段在设置里手动填写',
        creatable: false,
      },
      {
        id: 'cline',
        label: 'Cline（VS Code 扩展）',
        format: 'gui',
        file: null,
        note: '配置在扩展内部存储，不自动修改，请按片段手动填写',
        creatable: false,
      },
      {
        id: 'trae',
        label: 'Trae（GUI）',
        format: 'gui',
        file: null,
        note:
          '不自动修改：设置 → 模型 → 添加自定义模型；API 格式选 Anthropic Messages；' +
          '请求地址填下方片段里的 base url，模型 ID 填 glm-5.2',
        creatable: false,
      },
    ];
  }

  /** 只读检测：不改任何文件。 */
  detect(proxyBase: string): ClientTargetStatus[] {
    const expected: string = normalizeBase(proxyBase);
    return this.specs.map((spec: TargetSpec) => this.detectOne(spec, expected));
  }

  /** 一键接入：按格式分派，只改 base url 一项。 */
  adopt(
    targetId: ClientTargetId,
    proxyBase: string,
    allowCreate: boolean = false,
    matchFrom: string | null = null,
  ): AdoptResult {
    const spec: TargetSpec | undefined = this.specs.find((item: TargetSpec) => item.id === targetId);
    if (!spec) return { targetId, action: 'error', backupPath: null, message: '未知的客户端目标' };
    if (spec.format === 'env' || spec.format === 'gui' || !spec.file) {
      return {
        targetId,
        action: 'skip',
        backupPath: null,
        message: '该客户端不支持自动写入，请复制接入片段手动设置',
      };
    }
    const file: string = spec.file;
    this.assertInsideHome(file);
    const options: TransformOptions = {
      proxyBase: normalizeBase(proxyBase),
      matchFrom: matchFrom === null ? null : normalizeBase(matchFrom),
    };
    switch (spec.format) {
      case 'claude-env':
        return this.adoptClaudeEnv(spec, file, options, allowCreate);
      case 'codex-toml':
        return this.adoptCodex(spec, file, options, allowCreate);
      case 'zcode-json':
        return this.adoptZcode(spec, file, options);
      case 'workbuddy-models':
        return this.adoptWorkbuddy(spec, file, options);
      default:
        return { targetId, action: 'skip', backupPath: null, message: '该格式暂不支持自动写入' };
    }
  }

  /** 还原：取该目标最新 .bak-*，校验后原子写回，并把备份改名 .restored-<ts>。 */
  restore(targetId: ClientTargetId): RestoreResult {
    const spec: TargetSpec | undefined = this.specs.find((item: TargetSpec) => item.id === targetId);
    if (!spec || spec.format === 'env' || spec.format === 'gui' || !spec.file) {
      return { targetId, action: 'skip', fromBackup: null, message: '该客户端没有可还原的配置文件' };
    }
    const file: string = spec.file;
    this.assertInsideHome(file);
    const backup: string | null = this.latestBackup(file);
    if (!backup) {
      return { targetId, action: 'skip', fromBackup: null, message: '没有找到备份文件' };
    }
    const read: ReadState<string> = this.readText(backup);
    if (read.state !== 'ok' || !this.isUsableBackup(spec.format, read.value)) {
      const reason: string = read.state === 'unreadable' ? read.reason : read.state === 'missing' ? '不存在' : '内容不可用';
      return {
        targetId,
        action: 'error',
        fromBackup: backup,
        message: `备份文件不可用（${reason}），未做任何修改`,
      };
    }
    try {
      atomicWriteText(file, read.value);
      const verify: ReadState<string> = this.readText(file);
      if (verify.state !== 'ok' || !this.matchesBackup(spec.format, verify.value, read.value)) {
        throw new Error('回读校验失败');
      }
    } catch (error: unknown) {
      return {
        targetId,
        action: 'error',
        fromBackup: backup,
        message: `还原失败：${this.messageOf(error)}`,
      };
    }
    const restoredPath: string = `${backup}.restored-${this.timestamp()}`;
    try {
      fs.renameSync(backup, restoredPath);
    } catch {
      // 改名失败不影响已还原的内容
    }
    this.logger?.info('客户端配置已还原', { targetId, file, fromBackup: backup });
    return {
      targetId,
      action: 'restore',
      fromBackup: backup,
      message: `已从 ${path.basename(backup)} 还原`,
    };
  }

  /**
   * 端口联动：只改写「精确等于旧代理地址」的条目，别处指向绝不触碰。
   * 调用方必须先确认新端口已 listening，否则会把客户端指向死端口。
   */
  rewritePort(oldBase: string, newBase: string): AdoptResult[] {
    const from: string = normalizeBase(oldBase);
    const to: string = normalizeBase(newBase);
    if (!from || from === to) return [];
    const results: AdoptResult[] = [];
    for (const status of this.detect(from)) {
      if (status.state !== 'matched') continue;
      if (status.id === 'env') {
        results.push({
          targetId: 'env',
          action: 'skip',
          backupPath: null,
          message: `环境变量仍指向 ${from}，请手动改为 ${to}`,
        });
        continue;
      }
      // matchFrom 保证只改精确等于旧地址的条目
      results.push(this.adopt(status.id, to, false, from));
    }
    return results;
  }

  guide(proxyBase: string): ClientGuide {
    const base: string = normalizeBase(proxyBase) || 'http://127.0.0.1:45217';
    const snippet: string = [
      '# 一、Anthropic 协议客户端（Claude Code / 兼容 Anthropic 的工具）',
      `ANTHROPIC_BASE_URL=${base}`,
      '# 若客户端还要填 token：仍填你自己的 K；代理会原样透传，不改写',
      '',
      '# 二、OpenAI 协议客户端（Trae / WorkBuddy / ZCode 的 chat 模式）',
      `Base URL: ${base}`,
      '# 请求路径会原样透传；/v1 前缀会自动去掉（/v1/chat/completions → /chat/completions）',
      '',
      '# 三、Codex CLI（写进 ~/.codex/config.toml）',
      '# [model_providers.ztools]',
      '# name = "Z-tools"',
      `# base_url = "${base}"`,
      '# wire_api = "chat"',
      '# GLM coding 端点不支持 Responses，wire_api 必须是 chat；model 名请自行改成 GLM 系列（如 glm-5.2）',
      '',
      '# 四、Trae（GUI，无法自动写入）',
      '# 1) 设置 → 模型 → 添加自定义模型',
      '# 2) API 格式选 Anthropic Messages（或 OpenAI Chat Completions）',
      `# 3) 请求地址填 ${base}，模型 ID 填 glm-5.2`,
      '',
      '# 改完重启客户端即可生效；本软件重启后端口不变（已持久化到 config.json）',
    ].join('\n');
    return { anthropicBase: base, openaiBase: base, snippet };
  }

  /** 端口变更前的旧地址（用于联动改写提示）。 */
  proxyBase(port: number): string {
    return `http://127.0.0.1:${port}`;
  }

  /* ---------------- 各格式的 adopt ---------------- */

  private adoptClaudeEnv(
    spec: TargetSpec,
    file: string,
    options: TransformOptions,
    allowCreate: boolean,
  ): AdoptResult {
    const current: JsonRead = this.readJson(file);
    if (current.state === 'unreadable') {
      return {
        targetId: spec.id,
        action: 'error',
        backupPath: null,
        message: `${path.basename(file)} 无法解析或无读取权限（${String(current.reason)}），为避免覆盖已中止，请手动处理`,
      };
    }

    let baseData: Record<string, unknown> = {};
    if (current.state === 'missing') {
      if (!allowCreate) {
        return {
          targetId: spec.id,
          action: 'skip',
          backupPath: null,
          message: `${path.basename(file)} 不存在；勾选「创建并接入」后再试`,
        };
      }
    } else if (!isPlainObject(current.value)) {
      return {
        targetId: spec.id,
        action: 'error',
        backupPath: null,
        message: '顶层不是 JSON 对象，为避免破坏配置已中止',
      };
    } else {
      baseData = current.value;
    }

    const envRaw: unknown = baseData.env;
    if (envRaw !== undefined && !isPlainObject(envRaw)) {
      return {
        targetId: spec.id,
        action: 'error',
        backupPath: null,
        message: `「env」字段不是对象（当前为 ${Array.isArray(envRaw) ? 'array' : typeof envRaw}），为避免破坏配置已中止`,
      };
    }
    const envObject: Record<string, unknown> = isPlainObject(envRaw) ? { ...envRaw } : {};
    const existedValue: string = normalizeBase(envObject[SETTINGS_KEY]);
    const shouldReplace: boolean =
      options.matchFrom === null
        ? existedValue !== options.proxyBase
        : existedValue === options.matchFrom;
    if (!shouldReplace) {
      return {
        targetId: spec.id,
        action: 'skip',
        backupPath: null,
        message: `已指向本机代理（${options.proxyBase}），无需改动`,
      };
    }
    envObject[SETTINGS_KEY] = options.proxyBase;
    // 展开原对象：除 env 外所有键（含 token 等）一字不动
    const next: Record<string, unknown> = { ...baseData, env: envObject };

    return this.commit(spec.id, file, {
      nextText: `${JSON.stringify(next, null, 2)}\n`,
      existed: current.state === 'ok',
      proxyBase: options.proxyBase,
      jsonLike: true,
      verify: (written: string): boolean => {
        try {
          const parsed: unknown = JSON.parse(written);
          if (!isPlainObject(parsed) || !isPlainObject(parsed.env)) return false;
          return normalizeBase(parsed.env[SETTINGS_KEY]) === options.proxyBase;
        } catch {
          return false;
        }
      },
    });
  }

  private adoptCodex(
    spec: TargetSpec,
    file: string,
    options: TransformOptions,
    allowCreate: boolean,
  ): AdoptResult {
    const read: ReadState<string> = this.readText(file);
    if (read.state === 'unreadable') {
      return {
        targetId: spec.id,
        action: 'error',
        backupPath: null,
        message: `${path.basename(file)} 无法读取（${read.reason}），为避免覆盖已中止，请手动处理`,
      };
    }
    const existed: boolean = read.state === 'ok';
    if (read.state === 'missing' && !allowCreate) {
      return {
        targetId: spec.id,
        action: 'skip',
        backupPath: null,
        message: `${path.basename(file)} 不存在；勾选「创建并接入」后可新建最小 provider 段`,
      };
    }
    const original: string = read.state === 'ok' ? read.value : '';
    // 文件已存在时允许追加缺失的 provider 段：这不是「新建文件」，且在备份保护下可一键还原。
    const canAppend: boolean = allowCreate || existed;
    const transformOptions: CodexTransformOptions = { ...options, canAppend };
    const result: CodexTransform = transformCodexToml(original, transformOptions);
    if (result.changes === 0) {
      const values: string[] = collectCodexProviderBaseUrls(result.text);
      const alreadyPointed: boolean = values.includes(options.proxyBase);
      return {
        targetId: spec.id,
        action: 'skip',
        backupPath: null,
        message: alreadyPointed
          ? `已指向本机代理（${options.proxyBase}），无需改动`
          : '未能定位 model_providers.* 段里的 base_url，请按下方片段手动填写',
      };
    }
    return this.commit(spec.id, file, {
      nextText: result.text,
      existed,
      proxyBase: options.proxyBase,
      jsonLike: false,
      verify: (written: string): boolean => transformCodexToml(written, transformOptions).changes === 0,
    });
  }

  private adoptZcode(spec: TargetSpec, file: string, options: TransformOptions): AdoptResult {
    const current: JsonRead = this.readJson(file);
    if (current.state === 'missing') {
      return {
        targetId: spec.id,
        action: 'skip',
        backupPath: null,
        message: '需先在 ZCode 里添加一个提供方后再接入（缺少 apiKey 的空骨架会让 ZCode 报错）',
      };
    }
    if (current.state === 'unreadable' || !isPlainObject(current.value)) {
      return {
        targetId: spec.id,
        action: 'error',
        backupPath: null,
        message: `${path.basename(file)} 无法解析或无读取权限（${String(
          current.reason ?? '顶层不是 JSON 对象',
        )}），为避免覆盖已中止，请手动处理`,
      };
    }
    const targets: string[] = collectZcodeBaseUrls(current.value);
    if (targets.length === 0) {
      return {
        targetId: spec.id,
        action: 'skip',
        backupPath: null,
        message: 'ZCode 配置里没有带 baseUrl 的提供方，请先在 ZCode 内添加一个模型提供方后再接入',
      };
    }
    const changes: number = applyZcodeBaseUrls(current.value, options);
    if (changes === 0) {
      return {
        targetId: spec.id,
        action: 'skip',
        backupPath: null,
        message: `已指向本机代理（${options.proxyBase}），无需改动`,
      };
    }
    return this.commit(spec.id, file, {
      nextText: `${JSON.stringify(current.value, null, 2)}\n`,
      existed: true,
      proxyBase: options.proxyBase,
      jsonLike: true,
      verify: (written: string): boolean => {
        try {
          return applyZcodeBaseUrls(JSON.parse(written), options) === 0;
        } catch {
          return false;
        }
      },
    });
  }

  private adoptWorkbuddy(spec: TargetSpec, file: string, options: TransformOptions): AdoptResult {
    const current: JsonRead = this.readJson(file);
    if (current.state === 'missing') {
      return {
        targetId: spec.id,
        action: 'skip',
        backupPath: null,
        message: '需先在 WorkBuddy 里添加一个模型后再接入（不新建文件，避免 apiKey 骨架不完整）',
      };
    }
    if (current.state === 'unreadable') {
      return {
        targetId: spec.id,
        action: 'error',
        backupPath: null,
        message: `${path.basename(file)} 无法解析或无读取权限（${String(current.reason)}），为避免覆盖已中止，请手动处理`,
      };
    }
    if (!Array.isArray(current.value)) {
      return {
        targetId: spec.id,
        action: 'error',
        backupPath: null,
        message: `${path.basename(file)} 顶层不是数组（应是模型列表），为避免覆盖已中止`,
      };
    }
    const targets: string[] = collectWorkbuddyUrls(current.value);
    if (targets.length === 0) {
      return {
        targetId: spec.id,
        action: 'skip',
        backupPath: null,
        message: 'WorkBuddy 的 models.json 里没有带 url 的模型，请先在 WorkBuddy 里添加一个模型',
      };
    }
    const changes: number = applyWorkbuddyUrls(current.value, options);
    if (changes === 0) {
      return {
        targetId: spec.id,
        action: 'skip',
        backupPath: null,
        message: `已指向本机代理（${options.proxyBase}），无需改动`,
      };
    }
    return this.commit(spec.id, file, {
      nextText: `${JSON.stringify(current.value, null, 2)}\n`,
      existed: true,
      proxyBase: options.proxyBase,
      jsonLike: true,
      verify: (written: string): boolean => {
        try {
          return applyWorkbuddyUrls(JSON.parse(written), options) === 0;
        } catch {
          return false;
        }
      },
    });
  }

  /* ---------------- 共用写盘流程 ---------------- */

  private commit(
    targetId: ClientTargetId,
    file: string,
    options: {
      nextText: string;
      existed: boolean;
      proxyBase: string;
      jsonLike: boolean;
      verify: (written: string) => boolean;
    },
  ): AdoptResult {
    let backupPath: string | null = null;
    if (options.existed) {
      try {
        backupPath = this.backup(file, options.jsonLike);
      } catch (error: unknown) {
        return {
          targetId,
          action: 'error',
          backupPath: null,
          message: `备份失败，已中止写入：${this.messageOf(error)}`,
        };
      }
    }
    try {
      if (!options.existed) this.ensureParent(file);
      atomicWriteText(file, options.nextText);
      const written: string = fs.readFileSync(file, 'utf8');
      if (!options.verify(written)) throw new Error('回读校验失败：写入值不一致');
    } catch (error: unknown) {
      const rollback: string = backupPath ? this.rollback(file, backupPath) : '无备份可回滚';
      return {
        targetId,
        action: 'error',
        backupPath,
        message: `写入失败：${this.messageOf(error)}；${rollback}`,
      };
    }

    this.pruneBackups(file);
    this.logger?.info('客户端接入已写入 base url', { targetId, file, backupPath });
    return {
      targetId,
      action: 'write',
      backupPath,
      message: `已指向本机代理：${options.proxyBase}（备份：${
        backupPath ? path.basename(backupPath) : '新建文件，无需备份'
      }）`,
    };
  }

  /* ---------------- 检测 ---------------- */

  private detectOne(spec: TargetSpec, expectedBase: string): ClientTargetStatus {
    if (spec.format === 'env') {
      const raw: string = normalizeBase(this.env.ANTHROPIC_BASE_URL);
      return {
        id: spec.id,
        label: spec.label,
        path: null,
        state: raw ? (raw === expectedBase ? 'matched' : 'mismatched') : 'unset',
        currentValue: raw || null,
        adoptable: false,
        backupPath: null,
        note: spec.note,
      };
    }
    if (spec.format === 'gui' || !spec.file) {
      return {
        id: spec.id,
        label: spec.label,
        path: null,
        state: 'unsupported',
        currentValue: null,
        adoptable: false,
        backupPath: null,
        note: spec.note,
      };
    }

    const file: string = spec.file;
    const backupPath: string | null = this.latestBackup(file);
    const snapshot: ReadState<string[]> = this.snapshot(spec.format, file);

    if (snapshot.state === 'missing') {
      return {
        id: spec.id,
        label: spec.label,
        path: file,
        state: 'missing',
        currentValue: null,
        adoptable: spec.creatable,
        backupPath,
        note: spec.creatable ? spec.note : `${spec.note}；${spec.emptyNote ?? '文件不存在，请先在客户端里配置一次'}`,
      };
    }
    if (snapshot.state === 'unreadable') {
      return {
        id: spec.id,
        label: spec.label,
        path: file,
        state: 'unreadable',
        currentValue: null,
        adoptable: false,
        backupPath,
        note: `无法解析或无权限：${snapshot.reason}（绝不自动覆盖）`,
      };
    }

    const values: string[] = snapshot.value;
    const matched: string | undefined = values.find((value: string) => value === expectedBase);
    if (matched !== undefined) {
      return {
        id: spec.id,
        label: spec.label,
        path: file,
        state: 'matched',
        currentValue: matched,
        adoptable: true,
        backupPath,
        note: spec.note,
      };
    }
    if (values.length > 0) {
      return {
        id: spec.id,
        label: spec.label,
        path: file,
        state: 'mismatched',
        currentValue: values[0],
        adoptable: true,
        backupPath,
        note: spec.note,
      };
    }
    return {
      id: spec.id,
      label: spec.label,
      path: file,
      state: 'unset',
      currentValue: null,
      adoptable: spec.format === 'claude-env' || spec.format === 'codex-toml',
      backupPath,
      note: spec.emptyNote ? `${spec.note}；${spec.emptyNote}` : spec.note,
    };
  }

  /** 只读收集该格式下所有的 base url（检测与端口联动的判据）。 */
  private snapshot(format: TargetFormat, file: string): ReadState<string[]> {
    if (format === 'codex-toml') {
      const read: ReadState<string> = this.readText(file);
      if (read.state !== 'ok') return read;
      return { state: 'ok', value: collectCodexProviderBaseUrls(read.value) };
    }
    const read: JsonRead = this.readJson(file);
    if (read.state !== 'ok') {
      return read.state === 'missing'
        ? { state: 'missing' }
        : { state: 'unreadable', reason: String(read.reason ?? '无法解析') };
    }
    switch (format) {
      case 'claude-env': {
        if (!isPlainObject(read.value)) {
          return { state: 'unreadable', reason: '顶层不是 JSON 对象' };
        }
        const envObject: unknown = read.value.env;
        const raw: string = isPlainObject(envObject) ? normalizeBase(envObject[SETTINGS_KEY]) : '';
        return { state: 'ok', value: raw ? [raw] : [] };
      }
      case 'zcode-json': {
        if (!isPlainObject(read.value)) {
          return { state: 'unreadable', reason: '顶层不是 JSON 对象' };
        }
        return { state: 'ok', value: collectZcodeBaseUrls(read.value) };
      }
      case 'workbuddy-models': {
        if (!Array.isArray(read.value)) {
          return { state: 'unreadable', reason: '顶层不是数组（应为模型列表）' };
        }
        return { state: 'ok', value: collectWorkbuddyUrls(read.value) };
      }
      default:
        return { state: 'ok', value: [] };
    }
  }

  /* ---------------- 文件读写 / 备份 ---------------- */

  private readText(file: string): ReadState<string> {
    if (!fs.existsSync(file)) return { state: 'missing' };
    try {
      return { state: 'ok', value: fs.readFileSync(file, 'utf8') };
    } catch (error: unknown) {
      return { state: 'unreadable', reason: this.messageOf(error) };
    }
  }

  private readJson(file: string): JsonRead {
    const raw: ReadState<string> = this.readText(file);
    if (raw.state === 'missing') return { state: 'missing' };
    if (raw.state === 'unreadable') return { state: 'unreadable', reason: raw.reason };
    if (!raw.value.trim()) return { state: 'ok', value: {} };
    try {
      return { state: 'ok', value: JSON.parse(raw.value) };
    } catch (error: unknown) {
      return { state: 'unreadable', reason: this.messageOf(error) };
    }
  }

  /** 备份校验按格式来：JSON 类必须 parse 通过；TOML 类只要可读非空。 */
  private isUsableBackup(format: TargetFormat, text: string): boolean {
    if (format === 'codex-toml') return text.trim().length > 0;
    try {
      const parsed: unknown = JSON.parse(text);
      if (format === 'workbuddy-models') return Array.isArray(parsed);
      return isPlainObject(parsed);
    } catch {
      return false;
    }
  }

  private matchesBackup(format: TargetFormat, written: string, backupText: string): boolean {
    if (format === 'codex-toml') {
      return Buffer.from(written, 'utf8').equals(Buffer.from(backupText, 'utf8'));
    }
    try {
      return JSON.stringify(JSON.parse(written)) === JSON.stringify(JSON.parse(backupText));
    } catch {
      return false;
    }
  }

  private backup(file: string, jsonLike: boolean): string {
    const backupPath: string = `${file}.bak-${this.timestamp()}`;
    fs.copyFileSync(file, backupPath);
    // 立即校验备份可用，否则中止（宁可不动，也不能没有退路）
    const check: ReadState<string> = this.readText(backupPath);
    const usable: boolean =
      check.state === 'ok' &&
      (jsonLike ? this.isJsonParsable(check.value) : check.value.trim().length > 0);
    if (!usable) {
      try {
        fs.unlinkSync(backupPath);
      } catch {
        // 清理失败不影响「已中止」这个结论
      }
      throw new Error('备份文件校验失败');
    }
    return backupPath;
  }

  private isJsonParsable(text: string): boolean {
    try {
      JSON.parse(text);
      return true;
    } catch {
      return false;
    }
  }

  private rollback(file: string, backupPath: string): string {
    try {
      fs.copyFileSync(backupPath, file);
      return `已从 ${path.basename(backupPath)} 回滚`;
    } catch (error: unknown) {
      return `回滚失败（备份在 ${backupPath}）：${this.messageOf(error)}`;
    }
  }

  private ensureParent(file: string): void {
    const dir: string = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  private latestBackup(file: string): string | null {
    try {
      const dir: string = path.dirname(file);
      if (!fs.existsSync(dir)) return null;
      const prefix: string = `${path.basename(file)}.bak-`;
      const candidates: string[] = fs
        .readdirSync(dir)
        // 已还原的备份被改名成 .restored-*，不能再参与「最新备份」判定，否则会重复还原
        .filter((name: string) => name.startsWith(prefix) && !name.includes('.restored-'))
        .sort()
        .reverse();
      return candidates.length > 0 ? path.join(dir, candidates[0]) : null;
    } catch {
      return null;
    }
  }

  private pruneBackups(file: string): void {
    try {
      const dir: string = path.dirname(file);
      const prefix: string = `${path.basename(file)}.bak-`;
      const backups: string[] = fs
        .readdirSync(dir)
        .filter((name: string) => name.startsWith(prefix) && !name.includes('.restored-'))
        .sort()
        .reverse();
      for (const name of backups.slice(BACKUP_KEEP)) {
        try {
          fs.unlinkSync(path.join(dir, name));
        } catch {
          // 清理失败不影响主流程
        }
      }
    } catch {
      // ignore
    }
  }

  private assertInsideHome(file: string): void {
    const resolved: string = path.resolve(file);
    const home: string = path.resolve(this.homeDir);
    if (resolved !== home && !resolved.startsWith(`${home}${path.sep}`)) {
      throw new Error('拒绝写入用户目录之外的路径');
    }
  }

  private timestamp(): string {
    return this.now().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  private messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error ?? '未知错误');
  }
}
