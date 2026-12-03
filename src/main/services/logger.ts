import * as fs from 'node:fs';
import { redactSecrets } from '../../shared/ipcTypes';
import { paths } from '../utils/paths';

/** 本地脱敏日志：任何 K / Bearer token 都只以 mask 形式落盘。 */
export class SafeLogger {
  private readonly logPath: string;

  constructor(logPath: string = paths.logPath) {
    this.logPath = logPath;
  }

  info(message: string, context?: Record<string, unknown>): void {
    this.write('INFO', message, context);
  }

  warn(message: string, context?: Record<string, unknown>): void {
    this.write('WARN', message, context);
  }

  error(message: string, error?: unknown): void {
    const detail: string = error instanceof Error ? error.message : String(error ?? '');
    this.write('ERROR', message, detail ? { error: detail } : undefined);
  }

  private write(level: string, message: string, context?: Record<string, unknown>): void {
    const safeContext: string = context ? ` ${this.redactContext(context)}` : '';
    const line: string = `${new Date().toISOString()} [${level}] ${this.redact(message)}${safeContext}\n`;
    try {
      fs.appendFileSync(this.logPath, line, 'utf8');
    } catch {
      // 日志失败不能影响主流程；不向渲染进程抛错。
    }
  }

  private redactContext(context: Record<string, unknown>): string {
    const safe: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(context)) {
      if (/key|token|secret|authorization/i.test(key)) {
        safe[key] = '******';
      } else if (typeof value === 'string') {
        safe[key] = this.redact(value).slice(0, 500);
      } else {
        safe[key] = value;
      }
    }
    try {
      return JSON.stringify(safe);
    } catch {
      return '{}';
    }
  }

  private redact(text: string): string {
    return redactSecrets(String(text ?? '')).slice(0, 1000);
  }
}
