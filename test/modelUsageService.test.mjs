import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { ModelUsageService, localDateKey, localDayKeys } = require(
  '../dist-main/main/services/modelUsageService.js',
);
const { LedgerStore } = require('../dist-main/main/services/ledgerStore.js');

/** 固定「今天」= 2026-12-10 12:00（本地时区），保证分桶可断言。 */
const NOW = new Date(2026, 11, 10, 12, 0, 0);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-usage-'));
const ledgerPath = path.join(dir, 'ledger.ndjson');
const ledger = new LedgerStore(ledgerPath);

let seq = 0;
function requestRow({ ts, providerId = 'prov-a', model, usage, isPeak = false }) {
  seq += 1;
  return {
    id: `row-${seq}`,
    ts,
    providerId,
    planSignature: 'sig',
    fiveHourUsedPoints: 0,
    weeklyUsedPoints: 0,
    deltaFiveHour: 0,
    deltaWeekly: 0,
    event: 'snapshot',
    attribution: 'estimated',
    note: '',
    schemaVersion: 2,
    kind: 'request',
    model,
    usage,
    points: 1,
    billingMode: 'prompts',
    isPeak,
  };
}

// 今天：GLM-5.4 200 tokens（非高峰）/ GLM-5.3-Flash 15 tokens（高峰）
ledger.appendRequest(
  requestRow({
    ts: new Date(2026, 11, 10, 9, 0, 0).toISOString(),
    model: 'GLM-5.4',
    usage: { inputTokens: 100, cachedInputTokens: 50, cacheCreationTokens: 10, outputTokens: 40 },
    isPeak: false,
  }),
);
ledger.appendRequest(
  requestRow({
    ts: new Date(2026, 11, 10, 10, 30, 0).toISOString(),
    model: 'GLM-5.3-Flash',
    usage: { inputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 5 },
    isPeak: true,
  }),
);
// 3 天前（本地 23:30，用来证明按本地日期而非 UTC 分桶）：GLM-5.4 30 tokens
ledger.appendRequest(
  requestRow({
    ts: new Date(2026, 11, 7, 23, 30, 0).toISOString(),
    model: 'GLM-5.4',
    usage: { inputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 10 },
    isPeak: false,
  }),
);
// 9 天前（7d 之外、30d 之内）：GLM-5.3 100 tokens，另一个 provider
ledger.appendRequest(
  requestRow({
    ts: new Date(2026, 11, 1, 15, 0, 0).toISOString(),
    providerId: 'prov-b',
    model: 'GLM-5.3',
    usage: { inputTokens: 60, cachedInputTokens: 20, cacheCreationTokens: 0, outputTokens: 20 },
    isPeak: true,
  }),
);
// 快照行必须被完全忽略（否则模型用量会被快照差值污染）
ledger.append({
  id: 'snap-1',
  ts: new Date(2026, 11, 10, 9, 30, 0).toISOString(),
  providerId: 'prov-a',
  planSignature: 'sig',
  fiveHourUsedPoints: 100,
  weeklyUsedPoints: 500,
  deltaFiveHour: 10,
  deltaWeekly: 50,
  event: 'snapshot',
  attribution: 'estimated',
  note: '',
  schemaVersion: 2,
  kind: 'snapshot',
});

const service = new ModelUsageService({ ledgerStore: ledger, now: () => NOW });

test('本地日期键：按本机时区分桶，非法时间返回空串', () => {
  assert.equal(localDateKey(new Date(2026, 11, 10, 23, 30, 0)), '2026-12-10');
  assert.equal(localDateKey(new Date(2026, 0, 1, 0, 0, 0)), '2026-01-01');
  assert.equal(localDateKey(new Date(Number.NaN)), '');
});

test('日期序列：末位是今天、长度正确、可跨月', () => {
  const keys = localDayKeys(new Date(2026, 11, 10, 12, 0, 0), 7);
  assert.equal(keys.length, 7);
  assert.equal(keys[keys.length - 1], '2026-12-10');
  assert.equal(keys[0], '2026-12-04');

  const crossing = localDayKeys(new Date(2026, 0, 2, 8, 0, 0), 5);
  assert.deepEqual(crossing, ['2025-12-29', '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02']);
});

test('7d：只算区间内 request 行，按模型倒序，总/日均/命中率/非高峰占比正确', () => {
  const usage = service.aggregate({ range: '7d' });
  assert.equal(usage.range, '7d');
  assert.equal(usage.days.length, 7);
  assert.equal(usage.days[6], '2026-12-10');

  // 200 + 15 + 30 = 245
  assert.equal(usage.summary.totalTokens, 245);
  assert.equal(usage.summary.avgPerDay, 35);
  // 缓存读 50 /（输入 130 + 缓存读 50）= 0.2778
  assert.equal(usage.summary.cacheHitRate, 0.2778);
  // 3 条里 2 条非高峰
  assert.equal(usage.summary.offPeakRatio, 0.6667);
  assert.equal(usage.requestCount, 3);

  assert.equal(usage.models.length, 2);
  assert.equal(usage.models[0].model, 'GLM-5.4');
  assert.equal(usage.models[0].total, 230);
  assert.equal(usage.models[0].input, 120);
  assert.equal(usage.models[0].cacheRead, 50);
  assert.equal(usage.models[0].output, 50);
  assert.equal(usage.models[1].model, 'GLM-5.3-Flash');
  assert.equal(usage.models[1].total, 15);
});

test('7d 系列：data 与 days 等长，按本地日期落到正确桶', () => {
  const usage = service.aggregate({ range: '7d' });
  const series = usage.series.find((item) => item.model === 'GLM-5.4');
  assert.ok(series);
  assert.equal(series.data.length, usage.days.length);
  assert.equal(series.data.reduce((sum, value) => sum + value, 0), 230);
  // 今天（最后一桶）200；3 天前那一桶 30
  assert.equal(series.data[usage.days.length - 1], 200);
  assert.equal(series.data[usage.days.length - 4], 30);
});

test('today：只算今天的桶', () => {
  const usage = service.aggregate({ range: 'today' });
  assert.equal(usage.days.length, 1);
  assert.equal(usage.requestCount, 2);
  assert.equal(usage.summary.totalTokens, 215);
  assert.equal(usage.summary.avgPerDay, 215);
});

test('30d：把 9 天前的请求一并算进来', () => {
  const usage = service.aggregate({ range: '30d' });
  assert.equal(usage.days.length, 30);
  assert.equal(usage.requestCount, 4);
  assert.equal(usage.summary.totalTokens, 345);
  const models = usage.models.map((item) => item.model);
  assert.deepEqual(models, ['GLM-5.4', 'GLM-5.3', 'GLM-5.3-Flash']);
});

test('providerId 过滤：只统计指定 provider', () => {
  const usage = service.aggregate({ range: '30d', providerId: 'prov-b' });
  assert.equal(usage.requestCount, 1);
  assert.equal(usage.models.length, 1);
  assert.equal(usage.models[0].model, 'GLM-5.3');
  assert.equal(usage.summary.cacheHitRate, 0.25);
});

test('空数据与非法 range：不抛错，命中率为 0，range 回落 7d', () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-usage-empty-'));
  const emptyLedger = new LedgerStore(path.join(emptyDir, 'ledger.ndjson'));
  const emptyService = new ModelUsageService({ ledgerStore: emptyLedger, now: () => NOW });
  const usage = emptyService.aggregate({ range: 'whatever' });
  assert.equal(usage.range, '7d');
  assert.equal(usage.requestCount, 0);
  assert.equal(usage.summary.totalTokens, 0);
  assert.equal(usage.summary.cacheHitRate, 0);
  assert.equal(usage.summary.offPeakRatio, 0);
  assert.deepEqual(usage.models, []);
  assert.deepEqual(usage.series, []);
});
