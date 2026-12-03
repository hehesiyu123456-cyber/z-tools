import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { SseUsageExtractor } = require('../dist-main/main/services/sseUsageExtractor.js');

/** Anthropic 真实样本：message_start usage=0，真实值在 message_delta。 */
const ANTHROPIC_SAMPLE = [
  'event: message_start',
  'data: {"type":"message_start","message":{"model":"GLM-5.3","usage":{"input_tokens":120,"cache_creation_input_tokens":20,"cache_read_input_tokens":30,"output_tokens":0}}}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hello"}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":50}}',
  '',
  '',
].join('\n');

test('Anthropic SSE：字段取 max，不因 message_start=0 丢数，cache_creation 单独累积', () => {
  const extractor = new SseUsageExtractor();
  // 故意在 JSON 中间切断，验证行缓冲。
  for (let index = 0; index < ANTHROPIC_SAMPLE.length; index += 17) {
    extractor.feed(ANTHROPIC_SAMPLE.slice(index, index + 17));
  }
  const usage = extractor.end();
  assert.equal(usage.inputTokens, 120);
  assert.equal(usage.cachedInputTokens, 30);
  assert.equal(usage.cacheCreationTokens, 20);
  assert.equal(usage.outputTokens, 50);
  assert.equal(extractor.getSchema(), 'anthropic');
});

test('Anthropic SSE：重复 message_delta 的 output 取 max，不求和', () => {
  const extractor = new SseUsageExtractor();
  extractor.feed(
    [
      'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}',
      '',
      'data: {"type":"message_delta","usage":{"output_tokens":50}}',
      '',
      'data: {"type":"message_delta","usage":{"output_tokens":40}}',
      '',
      '',
    ].join('\n'),
  );
  const usage = extractor.end();
  assert.equal(usage.inputTokens, 10);
  assert.equal(usage.outputTokens, 50);
});

test('OpenAI SSE：prompt/completion 与嵌套 cached_tokens', () => {
  const extractor = new SseUsageExtractor();
  extractor.feed(
    [
      'data: {"id":"x","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":12,"completion_tokens":34,"prompt_tokens_details":{"cached_tokens":5}}}',
      '',
      'data: [DONE]',
      '',
      '',
    ].join('\n'),
  );
  const usage = extractor.end();
  assert.equal(usage.inputTokens, 12);
  assert.equal(usage.outputTokens, 34);
  assert.equal(usage.cachedInputTokens, 5);
  assert.equal(extractor.getSchema(), 'openai');
});

test('非流式 JSON 响应：end() 兜底解析', () => {
  const extractor = new SseUsageExtractor();
  extractor.feed(
    JSON.stringify({
      id: 'x',
      usage: { prompt_tokens: 7, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 2 } },
    }),
  );
  const usage = extractor.end();
  assert.equal(usage.inputTokens, 7);
  assert.equal(usage.outputTokens, 9);
  assert.equal(usage.cachedInputTokens, 2);
});

test('客户端中断：end() 结算已收完整块，不丢已解析用量', () => {
  const extractor = new SseUsageExtractor();
  extractor.feed(
    'data: {"type":"message_start","message":{"usage":{"input_tokens":88,"output_tokens":0}}}\n\n',
  );
  // 模拟中断：最后一块半截，end() 不应抛异常。
  extractor.feed('data: {"type":"message_delta","usage":{"output_tokens":');
  const usage = extractor.end();
  assert.equal(usage.inputTokens, 88);
  assert.equal(usage.outputTokens, 0);
});

/** 线上实测抓包（2026-12-03），一字不改：message_start 全 0，真实值只在 message_delta。 */
const REAL_ANTHROPIC_STREAM = [
  'event: message_start',
  'data: {"type":"message_start","message":{"id":"msg_20261203094431770db58f8c214266","model":"glm-4.5-air","usage":{"input_tokens":0,"output_tokens":0}}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":16,"output_tokens":11,"cache_read_input_tokens":0,"server_tool_use":{"web_search_requests":0},"service_tier":"standard"}}',
  '',
  '',
].join('\n');

test('真实抓包：message_start=0 不吞数，最终 {16,0,0,11}', () => {
  const extractor = new SseUsageExtractor();
  extractor.feed(REAL_ANTHROPIC_STREAM);
  assert.deepEqual(extractor.end(), {
    inputTokens: 16,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 11,
  });
});

test('逐字节喂入（含切在 \\n、{ 与 UTF-8 汉字中间）仍解析正确', () => {
  const stream = REAL_ANTHROPIC_STREAM.replace(
    '"delta":{"stop_reason":"end_turn"}',
    '"delta":{"stop_reason":"end_turn","text":"焰光戟汉字测试"}',
  );
  const bytes = Buffer.from(stream, 'utf8');
  const extractor = new SseUsageExtractor();
  for (let index = 0; index < bytes.length; index += 1) {
    extractor.feed(bytes.subarray(index, index + 1));
  }
  const usage = extractor.end();
  assert.equal(usage.inputTokens, 16);
  assert.equal(usage.outputTokens, 11);
  assert.equal(usage.cacheCreationTokens, 0);
});

test('空流：返回全 0 且不抛异常', () => {
  const extractor = new SseUsageExtractor();
  extractor.feed('');
  extractor.feed(Buffer.alloc(0));
  assert.deepEqual(extractor.end(), {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
  });
  assert.equal(extractor.getSchema(), 'unknown');
});
