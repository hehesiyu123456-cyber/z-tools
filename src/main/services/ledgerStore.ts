import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LedgerKind, LedgerRowDTO } from '../../shared/ipcTypes';
import { emptyUsage } from '../../shared/billing';
import { paths } from '../utils/paths';
import type { SafeLogger } from './logger';

export interface LedgerQuery {
  /**
   * 留空表示不按 provider 过滤。
   * 「我的用量」统计的是本机代理实测的全部请求（含尚未绑定到具体 K 的 unbound 行），
   * 因此这里必须允许不传，否则客户未添加 K 时界面会恒为 0。
   */
  providerId?: string;
  from?: string;
  to?: string;
  kind?: LedgerKind;
}

export interface PointsFilter {
  providerId?: string;
  from?: string;
  to?: string;
  kind?: LedgerKind;
}

const DEFAULT_SCHEMA_VERSION = 2;

function normalizeKind(value: unknown): LedgerKind {
  return value === 'request' ? 'request' : 'snapshot';
}

/** NDJSON 追加日志：单行写完即 fsync；启动时只丢末尾不完整行，保留全部完整行。 */
export class LedgerStore {
  private readonly filePath: string;
  private readonly logger?: SafeLogger;
  private rows: LedgerRowDTO[];

  constructor(filePath: string = paths.ledgerPath, logger?: SafeLogger) {
    this.filePath = filePath;
    this.logger = logger;
    this.rows = this.loadRows();
    this.migrateIfNeeded();
  }

  append(row: LedgerRowDTO): void {
    this.appendNormalized(row);
  }

  /** 代理实测请求专用；kind 强制 request，schemaVersion=2。 */
  appendRequest(row: LedgerRowDTO): void {
    this.appendNormalized({ ...row, kind: 'request' });
  }

  query(filter: LedgerQuery): LedgerRowDTO[] {
    return this.rows
      .filter((row: LedgerRowDTO) => (filter.providerId ? row.providerId === filter.providerId : true))
      .filter((row: LedgerRowDTO) => (filter.kind ? row.kind === filter.kind : true))
      .filter((row: LedgerRowDTO) => (filter.from ? row.ts >= filter.from : true))
      .filter((row: LedgerRowDTO) => (filter.to ? row.ts <= filter.to : true))
      .map((row: LedgerRowDTO) => ({ ...row }));
  }

  /** 按 planSignature 取套餐级上一条快照；只认 snapshot，绝不拿 request 行当基线。 */
  lastOf(planSignature: string): LedgerRowDTO | null {
    for (let index: number = this.rows.length - 1; index >= 0; index -= 1) {
      const row: LedgerRowDTO = this.rows[index];
      if (row.kind === 'snapshot' && row.planSignature === planSignature) return { ...row };
    }
    return null;
  }

  /** 代理实测额度点聚合；默认只统计 request 行。 */
  aggregatePoints(filter: PointsFilter = {}): number {
    const kind: LedgerKind = filter.kind ?? 'request';
    const total: number = this.rows
      .filter((row: LedgerRowDTO) => row.kind === kind)
      .filter((row: LedgerRowDTO) => (filter.providerId ? row.providerId === filter.providerId : true))
      .filter((row: LedgerRowDTO) => (filter.from ? row.ts >= filter.from : true))
      .filter((row: LedgerRowDTO) => (filter.to ? row.ts <= filter.to : true))
      .reduce((sum: number, row: LedgerRowDTO) => sum + (Number(row.points) || 0), 0);
    return Math.round(total * 100) / 100;
  }

  toCsv(providerId: string): string {
    const rows: LedgerRowDTO[] = this.query({ providerId });
    const header: string = [
      '时间',
      'Provider',
      '类型',
      '套餐签名',
      '模型',
      '5h已用额度点',
      '周已用额度点',
      '5h差值',
      '周差值',
      '本次额度点',
      '输入token',
      '缓存token',
      '缓存写入token',
      '输出token',
      '事件',
      '归因',
      '说明',
      '账本版本',
    ].join(',');
    const body: string = rows
      .map((row: LedgerRowDTO) => {
        const usage = row.usage ?? emptyUsage();
        return [
          row.ts,
          row.providerId,
          row.kind,
          row.planSignature,
          row.model ?? '',
          row.fiveHourUsedPoints,
          row.weeklyUsedPoints,
          row.deltaFiveHour,
          row.deltaWeekly,
          row.points ?? '',
          usage.inputTokens,
          usage.cachedInputTokens,
          usage.cacheCreationTokens,
          usage.outputTokens,
          row.event,
          row.attribution,
          row.note,
          row.schemaVersion,
        ]
          .map((value: string | number) => this.csvCell(value))
          .join(',');
      })
      .join('\n');
    return `${header}\n${body}\n`;
  }

  exportCsv(providerId: string): string {
    const fileName: string = `ledger-${providerId}-${Date.now()}.csv`;
    const filePath: string = path.join(paths.exportsDir, fileName);
    if (!fs.existsSync(paths.exportsDir)) fs.mkdirSync(paths.exportsDir, { recursive: true });
    fs.writeFileSync(filePath, `\uFEFF${this.toCsv(providerId)}`, 'utf8');
    return filePath;
  }

  /**
   * schemaVersion 1→2 一次性迁移：只补字段，不改行数/时间戳。
   * 旧行补 kind='snapshot'；request 行保持 request。无法解析的完整行原样保留。
   */
  migrateIfNeeded(): void {
    if (!fs.existsSync(this.filePath)) return;
    const raw: string = fs.readFileSync(this.filePath, 'utf8');
    const lines: string[] = raw.split('\n');
    const completeLines: string[] = lines.slice(0, -1);
    if (!raw.endsWith('\n') && lines.length > 0) {
      const trailing: string = lines[lines.length - 1];
      if (trailing.trim()) {
        try {
          const last: unknown = JSON.parse(trailing);
          if (typeof last === 'object' && last !== null && typeof (last as LedgerRowDTO).id === 'string') {
            completeLines.push(trailing);
          }
        } catch {
          // 断行已在 loadRows 阶段修复。
        }
      }
    }

    let changed: boolean = false;
    const migrated: string[] = completeLines.map((line: string) => {
      if (!line.trim()) return line;
      try {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === 'object' && parsed !== null) {
          const record = parsed as Record<string, unknown>;
          if (typeof record.id === 'string') {
            const kind: LedgerKind = normalizeKind(record.kind);
            if (record.schemaVersion !== DEFAULT_SCHEMA_VERSION || record.kind !== kind) {
              record.schemaVersion = DEFAULT_SCHEMA_VERSION;
              record.kind = kind;
              changed = true;
              return JSON.stringify(record);
            }
          }
        }
      } catch {
        // 完整但无法解析的行原样保留。
      }
      return line;
    });

    if (changed) {
      this.writeLinesSync(migrated);
      this.rows = this.rows.map((row: LedgerRowDTO) => this.normalizeRow(row));
      this.logger?.info('账本 schemaVersion 迁移至 2 完成', { rows: this.rows.length });
    }
  }

  private appendNormalized(row: LedgerRowDTO): void {
    const normalized: LedgerRowDTO = this.normalizeRow(row);
    let descriptor: number | null = null;
    try {
      descriptor = fs.openSync(this.filePath, 'a');
      fs.writeSync(descriptor, Buffer.from(`${JSON.stringify(normalized)}\n`, 'utf8'));
      fs.fsyncSync(descriptor);
      this.rows.push(normalized);
    } finally {
      if (descriptor !== null) fs.closeSync(descriptor);
    }
  }

  private normalizeRow(row: LedgerRowDTO): LedgerRowDTO {
    const kind: LedgerKind = normalizeKind(row.kind);
    const normalized: LedgerRowDTO = {
      ...row,
      kind,
      schemaVersion: DEFAULT_SCHEMA_VERSION,
    };
    if (kind === 'request') {
      normalized.usage = row.usage ?? emptyUsage();
      normalized.points = Number.isFinite(Number(row.points)) ? Number(row.points) : 0;
    }
    return normalized;
  }

  private csvCell(value: string | number): string {
    const text: string = String(value ?? '');
    if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
  }

  private loadRows(): LedgerRowDTO[] {
    if (!fs.existsSync(this.filePath)) return [];
    const raw: string = fs.readFileSync(this.filePath, 'utf8');
    const lines: string[] = raw.split('\n');
    const hasTrailingNewline: boolean = raw.endsWith('\n');
    const completeLines: string[] = lines.slice(0, -1);
    const parsedRows: LedgerRowDTO[] = [];

    const pushLine = (line: string): void => {
      try {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === 'object' && parsed !== null && typeof (parsed as LedgerRowDTO).id === 'string') {
          parsedRows.push(this.normalizeRow(parsed as LedgerRowDTO));
        }
      } catch {
        // 完整行解析失败时保留文件原文，只在内存中跳过。
      }
    };

    for (const line of completeLines) {
      if (line.trim()) pushLine(line);
    }

    if (!hasTrailingNewline && lines.length > 0) {
      const trailing: string = lines[lines.length - 1];
      if (trailing.trim()) {
        let valid: boolean = false;
        try {
          const parsed: unknown = JSON.parse(trailing);
          valid =
            typeof parsed === 'object' &&
            parsed !== null &&
            typeof (parsed as LedgerRowDTO).id === 'string';
        } catch {
          valid = false;
        }
        if (valid) pushLine(trailing);
        else this.repairTruncatedLine(completeLines);
      }
    }

    return parsedRows;
  }

  /** 崩溃留下的半截行直接丢弃并 fsync 回写，其余完整行一字不改。 */
  private repairTruncatedLine(completeLines: string[]): void {
    this.writeLinesSync(completeLines);
    this.logger?.warn('已修复账本末尾不完整行，完整历史全部保留');
  }

  private writeLinesSync(lines: string[]): void {
    const content: string = lines
      .filter((line: string) => line.trim().length > 0)
      .map((line: string) => line.trimEnd())
      .join('\n');
    const payload: string = content ? `${content}\n` : '';
    let descriptor: number | null = null;
    try {
      descriptor = fs.openSync(this.filePath, 'w');
      fs.writeSync(descriptor, Buffer.from(payload, 'utf8'));
      fs.fsyncSync(descriptor);
    } finally {
      if (descriptor !== null) fs.closeSync(descriptor);
    }
  }
}
