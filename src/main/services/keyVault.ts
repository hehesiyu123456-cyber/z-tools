import { safeStorage } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ProviderStatus, ProviderSummary, TierName } from '../../shared/ipcTypes';
import { paths } from '../utils/paths';
import { atomicWriteJson } from './configStore';
import type { SafeLogger } from './logger';

/** 索引里的元数据；密文只存在于 keys/<id>.enc，二者物理分离。 */
interface ProviderRecord {
  id: string;
  mask: string;
  label: string;
  tier: TierName;
  p: number;
  status: ProviderStatus;
  lastFetchedAt: string | null;
  createdAt: string;
  /** sha256(secret) 前 16 hex，单向不可逆；代理按指纹匹配 providerId。 */
  fingerprint?: string;
}

export interface AddKeyMeta {
  tier: TierName;
  label: string;
  p: number;
}

/** Windows DPAPI（Electron safeStorage）保护的本地密钥库。 */
export class KeyVault {
  private readonly indexPath: string;
  private readonly keysDir: string;
  private readonly logger?: SafeLogger;
  private records: ProviderRecord[];

  constructor(indexPath: string = paths.keysIndexPath, logger?: SafeLogger) {
    this.indexPath = indexPath;
    this.keysDir = path.dirname(indexPath);
    this.logger = logger;
    this.records = this.load();
    this.backfillFingerprints();
  }

  /** 唯一接收 K 明文的入口：立即加密落盘，只回 mask。 */
  add(plaintext: string, meta: AddKeyMeta): ProviderSummary {
    const key: string = this.validatePlaintext(plaintext);
    this.validateMeta(meta);
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('当前系统不支持本地加密，无法安全保存 API Key');
    }

    const id: string = randomUUID();
    const ciphertext: Buffer = safeStorage.encryptString(key);
    const encryptedPath: string = this.cipherPath(id);
    fs.writeFileSync(encryptedPath, ciphertext, { mode: 0o600 });

    const record: ProviderRecord = {
      id,
      mask: this.maskOf(key),
      label: meta.label.trim() || `Provider ${this.records.length + 1}`,
      tier: meta.tier,
      p: meta.p,
      status: 'offline',
      lastFetchedAt: null,
      createdAt: new Date().toISOString(),
      fingerprint: this.fingerprintOf(key),
    };
    this.records.push(record);
    this.persist();
    this.logger?.info('已添加 API Key', { id, mask: record.mask, tier: record.tier });
    return this.toSummary(record);
  }

  list(): ProviderSummary[] {
    return this.records.map((record: ProviderRecord) => this.toSummary(record));
  }

  /** 仅存 sha256 前 16 hex，单向不可逆；用于代理请求头匹配，不落明文。 */
  fingerprintOf(secret: string): string {
    return createHash('sha256').update(String(secret ?? ''), 'utf8').digest('hex').slice(0, 16);
  }

  findByFingerprint(fingerprint: string): ProviderSummary | null {
    if (!fingerprint) return null;
    const record: ProviderRecord | undefined = this.records.find(
      (item: ProviderRecord) => item.fingerprint === fingerprint,
    );
    return record ? this.toSummary(record) : null;
  }

  /** 仅主进程内存可用；返回结果绝不进入 IPC 或日志。 */
  decrypt(id: string): string {
    const record: ProviderRecord | undefined = this.records.find((item: ProviderRecord) => item.id === id);
    if (!record) throw new Error('未找到该 Provider');
    const encryptedPath: string = this.cipherPath(id);
    if (!fs.existsSync(encryptedPath)) throw new Error('密钥文件缺失，请重新添加该 Key');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统不支持本地解密');
    return safeStorage.decryptString(fs.readFileSync(encryptedPath));
  }

  remove(id: string): void {
    const index: number = this.records.findIndex((item: ProviderRecord) => item.id === id);
    if (index < 0) throw new Error('未找到该 Provider');
    const encryptedPath: string = this.cipherPath(id);
    if (fs.existsSync(encryptedPath)) fs.unlinkSync(encryptedPath);
    this.records.splice(index, 1);
    this.persist();
    this.logger?.info('已删除 API Key', { id, mask: '******' });
  }

  setCapPct(id: string, p: number): ProviderSummary {
    if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0 || p > 1) {
      throw new Error('上限比例需在 0 到 1 之间');
    }
    const record: ProviderRecord | undefined = this.records.find((item: ProviderRecord) => item.id === id);
    if (!record) throw new Error('未找到该 Provider');
    record.p = Math.round(p * 10_000) / 10_000;
    this.persist();
    return this.toSummary(record);
  }

  /** 轮询后更新卡片状态灯与最近拉取时间。 */
  touch(id: string, status: ProviderStatus, fetchedAt: string | null): ProviderSummary {
    const record: ProviderRecord | undefined = this.records.find((item: ProviderRecord) => item.id === id);
    if (!record) throw new Error('未找到该 Provider');
    record.status = status;
    record.lastFetchedAt = fetchedAt;
    this.persist();
    return this.toSummary(record);
  }

  maskOf(plaintext: string): string {
    const key: string = String(plaintext ?? '').trim();
    if (key.length <= 8) return 'sk-************';
    const prefix: string = key.startsWith('sk-') ? 'sk-' : `${key.slice(0, 2)}-`;
    return `${prefix}************${key.slice(-4)}`;
  }

  private cipherPath(id: string): string {
    return path.join(this.keysDir, `${id}.enc`);
  }

  private validatePlaintext(plaintext: unknown): string {
    if (typeof plaintext !== 'string') throw new Error('API Key 必须为文本');
    const key: string = plaintext.trim();
    if (key.length < 8 || key.length > 512) throw new Error('API Key 长度无效');
    if (/\s/.test(key)) throw new Error('API Key 不能包含空白字符');
    return key;
  }

  private validateMeta(meta: AddKeyMeta): void {
    if (!meta || !['Lite', 'Pro', 'Max'].includes(meta.tier)) throw new Error('套餐档位无效');
    if (typeof meta.label !== 'string' || meta.label.length > 60) throw new Error('备注长度无效');
    if (typeof meta.p !== 'number' || !Number.isFinite(meta.p) || meta.p <= 0 || meta.p > 1) {
      throw new Error('上限比例无效');
    }
  }

  /** 旧索引无 fingerprint 时一次性补算；失败不影响启动。 */
  private backfillFingerprints(): void {
    let changed: boolean = false;
    for (const record of this.records) {
      if (record.fingerprint) continue;
      try {
        record.fingerprint = this.fingerprintOf(this.decrypt(record.id));
        changed = true;
      } catch (error: unknown) {
        this.logger?.warn('旧密钥指纹补算失败，代理将无法匹配该 Key', { id: record.id });
      }
    }
    if (changed) this.persist();
  }

  private load(): ProviderRecord[] {
    if (!fs.existsSync(this.indexPath)) {
      atomicWriteJson(this.indexPath, []);
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
      if (!Array.isArray(parsed)) throw new Error('索引格式错误');
      return parsed.filter((item: unknown): item is ProviderRecord => {
        if (typeof item !== 'object' || item === null) return false;
        const candidate = item as Partial<ProviderRecord>;
        return typeof candidate.id === 'string' && typeof candidate.mask === 'string';
      });
    } catch (error: unknown) {
      this.logger?.error('密钥索引读取失败，已使用空索引', error);
      atomicWriteJson(this.indexPath, []);
      return [];
    }
  }

  private persist(): void {
    atomicWriteJson(this.indexPath, this.records);
  }

  private toSummary(record: ProviderRecord): ProviderSummary {
    return {
      id: record.id,
      mask: record.mask,
      label: record.label,
      tier: record.tier,
      p: record.p,
      status: record.status,
      lastFetchedAt: record.lastFetchedAt,
    };
  }
}
