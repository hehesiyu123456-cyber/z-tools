import { StringDecoder } from 'node:string_decoder';
import { emptyUsage } from '../../shared/billing';
import type { TokenUsage } from '../../shared/ipcTypes';

type SseSchema = 'anthropic' | 'openai' | 'unknown';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickNumber(source: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value: unknown = source[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Math.max(0, Number(value));
    }
  }
  return undefined;
}

/**
 * 流式 usage 提取器：内部维护行缓冲，只解析以 \n\n 结尾的完整 data 块。
 * 同字段取 max（并集，不求和）避免 message_start/message_delta 双计；
 * cache_creation_input_tokens 单独累积。兼容 Anthropic 与 OpenAI 两套 schema。
 */
export class SseUsageExtractor {
  private readonly decoder: StringDecoder = new StringDecoder('utf8');
  private buffer: string = '';
  private usage: TokenUsage = emptyUsage();
  private schema: SseSchema = 'unknown';

  feed(chunk: Buffer | string): void {
    // 有状态解码：chunk 切在 UTF-8 多字节字符中间也不会产生乱码。
    const text: string = typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    if (!text) return;
    // 整段归一化：即使 \r 与 \n 被切到两个 chunk，也能还原成 \n。
    this.buffer = `${this.buffer}${text}`.replace(/\r\n/g, '\n');

    let separator: number = this.buffer.indexOf('\n\n');
    while (separator >= 0) {
      const block: string = this.buffer.slice(0, separator);
      this.buffer = this.buffer.slice(separator + 2);
      this.parseBlock(block);
      separator = this.buffer.indexOf('\n\n');
    }
  }

  /** 结束时结算残留分片（客户端 abort 也必须调用，避免漏计）。 */
  end(): TokenUsage {
    const tail: string = this.decoder.end();
    if (tail) this.buffer = `${this.buffer}${tail}`.replace(/\r\n/g, '\n');
    const residual: string = this.buffer.trim();
    this.buffer = '';
    if (residual) {
      if (residual.startsWith('{')) {
        try {
          this.parseObject(JSON.parse(residual) as unknown);
        } catch {
          this.parseBlock(residual);
        }
      } else {
        this.parseBlock(residual);
      }
    }
    return { ...this.usage };
  }

  getUsage(): TokenUsage {
    return { ...this.usage };
  }

  getSchema(): SseSchema {
    return this.schema;
  }

  private parseBlock(block: string): void {
    if (!block.trim()) return;
    const lines: string[] = block.split('\n');
    let parsedAny: boolean = false;

    for (const line of lines) {
      const trimmed: string = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data: string = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        this.parseObject(JSON.parse(data) as unknown);
        parsedAny = true;
      } catch {
        // 半行/非 JSON data 忽略；残片会在下一次 feed 或 end 时处理。
      }
    }

    if (parsedAny) return;
    // 少数服务端不发 data: 前缀，直接给 JSON 块。
    try {
      this.parseObject(JSON.parse(block.trim()) as unknown);
    } catch {
      // 非 JSON 事件块（如 event: ping）直接忽略。
    }
  }

  private parseObject(value: unknown): void {
    if (!isRecord(value)) return;
    const record = value as Record<string, unknown>;

    if (record.type === 'message_start' || record.type === 'message_delta') {
      this.schema = 'anthropic';
    } else if (record.object === 'chat.completion.chunk' || Array.isArray(record.choices)) {
      this.schema = 'openai';
    }

    const usages: Record<string, unknown>[] = [];
    if (isRecord(record.usage)) usages.push(record.usage);
    if (isRecord(record.message) && isRecord(record.message.usage)) usages.push(record.message.usage);

    for (const usage of usages) this.mergeUsage(usage);
  }

  private mergeUsage(raw: Record<string, unknown>): void {
    const input: number | undefined = pickNumber(raw, [
      'input_tokens',
      'prompt_tokens',
      'inputTokens',
    ]);
    let cached: number | undefined = pickNumber(raw, [
      'cache_read_input_tokens',
      'cached_tokens',
      'cache_read_tokens',
      'cachedInputTokens',
    ]);
    if (cached === undefined && isRecord(raw.prompt_tokens_details)) {
      cached = pickNumber(raw.prompt_tokens_details, ['cached_tokens']);
    }
    const cacheCreation: number | undefined = pickNumber(raw, [
      'cache_creation_input_tokens',
      'cacheCreationTokens',
    ]);
    const output: number | undefined = pickNumber(raw, [
      'output_tokens',
      'completion_tokens',
      'outputTokens',
    ]);

    if (input !== undefined) this.usage.inputTokens = Math.max(this.usage.inputTokens, input);
    if (cached !== undefined) this.usage.cachedInputTokens = Math.max(this.usage.cachedInputTokens, cached);
    if (output !== undefined) this.usage.outputTokens = Math.max(this.usage.outputTokens, output);
    if (cacheCreation !== undefined) this.usage.cacheCreationTokens += cacheCreation;
  }
}
