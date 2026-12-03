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
import { atomicWriteJson } from '../utils/atomicWrite';
import type { SafeLogger } from './logger';

const SETTINGS_KEY = 'ANTHROPIC_BASE_URL';
const BACKUP_KEEP = 5;

type TargetKind = 'json' | 'env' | 'gui';

interface TargetSpec {
  id: ClientTargetId;
  label: string;
  kind: TargetKind;
  /** 只由 os.homedir() 派生；绝不接受外部传入路径 */
  file: string | null;
  note: string;
}

interface ClientConfigDeps {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  logger?: SafeLogger;
}

type JsonRead =
  | { state: 'ok'; data: Record<string, unknown> }
  | { state: 'missing' }
  | { state: 'unreadable'; reason: string };

function normalizeBase(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\/+$/, '');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 客户端接入引导（§2.8）。
 * 安全边界：只改 env.ANTHROPIC_BASE_URL 一个键；先备份 → 原子写 → 回读断言 → 失败回滚；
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
        kind: 'env',
        file: null,
        note: '只读检测；写入需改系统环境变量，请按下方片段自行设置后重启终端',
      },
      {
        id: 'claude-settings',
        label: 'Claude Code · settings.json',
        kind: 'json',
        file: path.join(claudeDir, 'settings.json'),
        note: '可一键接入（仅改 env.ANTHROPIC_BASE_URL，其余键不动）',
      },
      {
        id: 'claude-settings-local',
        label: 'Claude Code · settings.local.json',
        kind: 'json',
        file: path.join(claudeDir, 'settings.local.json'),
        note: '存在才改写；文件不存在时跳过',
      },
      {
        id: 'cursor',
        label: 'Cursor（GUI）',
        kind: 'gui',
        file: null,
        note: '不自动修改，请按下方片段在设置里手动填写',
      },
      {
        id: 'cline',
        label: 'Cline（VS Code 扩展）',
        kind: 'gui',
        file: null,
        note: '配置在扩展内部存储，不自动修改，请按片段手动填写',
      },
    ];
  }

  /** 只读检测：不改任何文件。 */
  detect(proxyBase: string): ClientTargetStatus[] {
    const expected: string = normalizeBase(proxyBase);
    return this.specs.map((spec: TargetSpec) => this.detectOne(spec, expected));
  }

  /** 一键接入：只写 env.ANTHROPIC_BASE_URL。 */
  adopt(targetId: ClientTargetId, proxyBase: string, allowCreate: boolean = false): AdoptResult {
    const spec: TargetSpec | undefined = this.specs.find((item: TargetSpec) => item.id === targetId);
    if (!spec) return { targetId, action: 'error', backupPath: null, message: '未知的客户端目标' };
    if (spec.kind !== 'json' || !spec.file) {
      return {
        targetId,
        action: 'skip',
        backupPath: null,
        message: '该客户端不支持自动写入，请复制接入片段手动设置',
      };
    }
    const file: string = spec.file;
    this.assertInsideHome(file);

    const current: JsonRead = this.readJson(file);
    if (current.state === 'unreadable') {
      return {
        targetId,
        action: 'error',
        backupPath: null,
        message: `${path.basename(file)} 无法解析或无读取权限（${current.reason}），为避免覆盖已中止，请手动处理`,
      };
    }

    let baseData: Record<string, unknown> = {};
    if (current.state === 'missing') {
      if (!allowCreate) {
        return {
          targetId,
          action: 'skip',
          backupPath: null,
          message: `${path.basename(file)} 不存在；勾选「创建并接入」后再试`,
        };
      }
      baseData = {};
    } else {
      baseData = current.data;
    }

    const envRaw: unknown = baseData.env;
    if (envRaw !== undefined && !isPlainObject(envRaw)) {
      return {
        targetId,
        action: 'error',
        backupPath: null,
        message: `「env」字段不是对象（当前为 ${Array.isArray(envRaw) ? 'array' : typeof envRaw}），为避免破坏配置已中止`,
      };
    }
    const envObject: Record<string, unknown> = isPlainObject(envRaw) ? { ...envRaw } : {};
    envObject[SETTINGS_KEY] = normalizeBase(proxyBase);
    // 展开原对象：除 env 外所有键（含 token 等）一字不动
    const next: Record<string, unknown> = { ...baseData, env: envObject };

    let backupPath: string | null = null;
    if (current.state === 'ok') {
      try {
        backupPath = this.backup(file);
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
      atomicWriteJson(file, next);
      const verify: JsonRead = this.readJson(file);
      const written: unknown =
        verify.state === 'ok' && isPlainObject(verify.data.env)
          ? verify.data.env[SETTINGS_KEY]
          : undefined;
      if (normalizeBase(written) !== normalizeBase(proxyBase)) {
        throw new Error('回读校验失败：写入值不一致');
      }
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
      message: `已指向本机代理：${normalizeBase(proxyBase)}（备份：${
        backupPath ? path.basename(backupPath) : '新建文件，无需备份'
      }）`,
    };
  }

  /** 还原：取该目标最新 .bak-*，校验后原子写回，并把备份改名 .restored-<ts>。 */
  restore(targetId: ClientTargetId): RestoreResult {
    const spec: TargetSpec | undefined = this.specs.find((item: TargetSpec) => item.id === targetId);
    if (!spec || spec.kind !== 'json' || !spec.file) {
      return { targetId, action: 'skip', fromBackup: null, message: '该客户端没有可还原的配置文件' };
    }
    const file: string = spec.file;
    this.assertInsideHome(file);
    const backup: string | null = this.latestBackup(file);
    if (!backup) {
      return { targetId, action: 'skip', fromBackup: null, message: '没有找到备份文件' };
    }
    const read: JsonRead = this.readJson(backup);
    if (read.state !== 'ok') {
      return {
        targetId,
        action: 'error',
        fromBackup: backup,
        message: `备份文件不可用（${read.state === 'unreadable' ? read.reason : '不存在'}），未做任何修改`,
      };
    }
    try {
      atomicWriteJson(file, read.data);
      const verify: JsonRead = this.readJson(file);
      if (verify.state !== 'ok') throw new Error('回读校验失败');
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
      results.push(this.adopt(status.id, to, false));
    }
    return results;
  }

  guide(proxyBase: string): ClientGuide {
    const base: string = normalizeBase(proxyBase) || 'http://127.0.0.1:45217';
    const snippet: string = [
      '# Anthropic 协议客户端（Claude Code / 兼容 Anthropic 的工具）',
      `ANTHROPIC_BASE_URL=${base}`,
      '# 若客户端还要填 token：仍填你自己的 K；代理会原样透传，不改写',
      '',
      '# OpenAI 协议客户端（走 coding 端点时）',
      `Base URL: ${base}`,
      '# 请求路径原样透传（如 /chat/completions）；上游由设置页的「上游地址」决定',
      '',
      '# 改完重启客户端即可生效；本软件重启后端口不变（已持久化到 config.json）',
    ].join('\n');
    return { anthropicBase: base, openaiBase: base, snippet };
  }

  /** 端口变更前的旧地址（用于联动改写提示）。 */
  proxyBase(port: number): string {
    return `http://127.0.0.1:${port}`;
  }

  private detectOne(spec: TargetSpec, expectedBase: string): ClientTargetStatus {
    if (spec.kind === 'env') {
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
    if (spec.kind === 'gui' || !spec.file) {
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
    const read: JsonRead = this.readJson(spec.file);
    const backupPath: string | null = this.latestBackup(spec.file);
    if (read.state === 'missing') {
      return {
        id: spec.id,
        label: spec.label,
        path: spec.file,
        state: 'missing',
        currentValue: null,
        adoptable: true,
        backupPath,
        note: spec.note,
      };
    }
    if (read.state === 'unreadable') {
      return {
        id: spec.id,
        label: spec.label,
        path: spec.file,
        state: 'unreadable',
        currentValue: null,
        adoptable: false,
        backupPath,
        note: `无法解析或无权限：${read.reason}（绝不自动覆盖）`,
      };
    }
    const envObject: unknown = read.data.env;
    const raw: string = isPlainObject(envObject) ? normalizeBase(envObject[SETTINGS_KEY]) : '';
    return {
      id: spec.id,
      label: spec.label,
      path: spec.file,
      state: raw ? (raw === expectedBase ? 'matched' : 'mismatched') : 'unset',
      currentValue: raw || null,
      adoptable: true,
      backupPath,
      note: spec.note,
    };
  }

  private readJson(file: string): JsonRead {
    if (!fs.existsSync(file)) return { state: 'missing' };
    try {
      const raw: string = fs.readFileSync(file, 'utf8');
      if (!raw.trim()) return { state: 'ok', data: {} };
      const parsed: unknown = JSON.parse(raw);
      if (!isPlainObject(parsed)) return { state: 'unreadable', reason: '顶层不是 JSON 对象' };
      return { state: 'ok', data: parsed };
    } catch (error: unknown) {
      return { state: 'unreadable', reason: this.messageOf(error) };
    }
  }

  private backup(file: string): string {
    const backupPath: string = `${file}.bak-${this.timestamp()}`;
    fs.copyFileSync(file, backupPath);
    // 立即校验备份可用，否则中止（宁可不动，也不能没有退路）
    const check: JsonRead = this.readJson(backupPath);
    if (check.state !== 'ok') throw new Error('备份文件校验失败');
    return backupPath;
  }

  private rollback(file: string, backupPath: string): string {
    try {
      fs.copyFileSync(backupPath, file);
      return `已从 ${path.basename(backupPath)} 回滚`;
    } catch (error: unknown) {
      return `回滚失败（备份在 ${backupPath}）：${this.messageOf(error)}`;
    }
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
