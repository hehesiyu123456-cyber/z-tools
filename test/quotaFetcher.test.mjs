import assert from 'node:assert/strict';
import test from 'node:test';
import Module from 'node:module';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return {
      net: {
        fetch: async () => {
          throw new Error('network disabled in unit test');
        },
      },
    };
  }
  return originalLoad.apply(this, arguments);
};

const { QuotaFetcher } = require('../dist-main/main/services/quotaFetcher.js');
const fetcher = new QuotaFetcher();

/** 2026-12-03 线上实测真实响应，一字未改。 */
const REAL_RESPONSE = `{"code":200,"msg":"操作成功","data":{"limits":[
{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":1,"nextResetTime":1796274525322},
{"type":"TOKENS_LIMIT","unit":6,"number":1,"percentage":1,"nextResetTime":1796829520984},
{"type":"TIME_LIMIT","unit":5,"number":1,"usage":4000,"currentValue":32,"remaining":3968,"percentage":1,"nextResetTime":1797588234983,
 "usageDetails":[{"modelCode":"search-prime","usage":26},{"modelCode":"web-reader","usage":6},{"modelCode":"zread","usage":0}]}
],"level":"max"},"success":true}`;

function exactBody(percentage5h, percentageWeek) {
  return {
    code: 200,
    data: {
      limits: [
        { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: percentage5h, nextResetTime: 1796274525322 },
        { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: percentageWeek, nextResetTime: 1796829520984 },
        { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 99, nextResetTime: 1797588234983 },
      ],
      level: 'max',
    },
    success: true,
  };
}

test('真实响应：精确解析 5h/周余量、level、source 与双重置时间', (t) => {
  // 冻结时间，确保 nextResetTime 相对秒数为正且测试可重复。
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 3, 0, 0, 0) });
  const quota = fetcher.parseRemainRatio(JSON.parse(REAL_RESPONSE));

  assert.equal(quota.fiveHourRemainRatio, 0.99);
  assert.equal(quota.weeklyRemainRatio, 0.99);
  assert.equal(quota.level, 'max');
  assert.equal(quota.source, 'exact');
  assert.ok(quota.fiveHourResetSeconds > 0, '5h 重置秒数为正');
  assert.ok(quota.weeklyResetSeconds > 0, '周重置秒数为正');
  assert.notEqual(quota.fiveHourResetSeconds, quota.weeklyResetSeconds);
});

test('边界：percentage=0 → 余量 1；percentage=100 → 余量 0', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 3, 0, 0, 0) });

  const full = fetcher.parseRemainRatio(exactBody(0, 0));
  assert.equal(full.fiveHourRemainRatio, 1);
  assert.equal(full.weeklyRemainRatio, 1);

  const empty = fetcher.parseRemainRatio(exactBody(100, 100));
  assert.equal(empty.fiveHourRemainRatio, 0);
  assert.equal(empty.weeklyRemainRatio, 0);
});

test('边界：limits 缺失时回退且不抛异常', () => {
  const quota = fetcher.parseRemainRatio({ data: { level: 'max' } });
  assert.equal(quota.source, 'fallback');
  assert.equal(quota.level, 'max');
  assert.equal(Number.isFinite(quota.fiveHourRemainRatio), true);
  assert.equal(Number.isFinite(quota.weeklyRemainRatio), true);
});

test('回退路径：percentage=1 必须按 1% 处理，不得当成满额', () => {
  const quota = fetcher.parseRemainRatio({
    data: {
      fiveHour: { percentage: 1 },
      weekly: { percentage: 1 },
      level: 'max',
    },
  });
  assert.equal(quota.source, 'fallback');
  assert.equal(quota.fiveHourRemainRatio, 0.99);
  assert.equal(quota.weeklyRemainRatio, 0.99);
});

test('TIME_LIMIT（MCP 月度池）不参与 5h/周解析', () => {
  const quota = fetcher.parseRemainRatio({
    data: {
      limits: [
        { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 100, nextResetTime: 1797588234983 },
      ],
      level: 'max',
    },
  });
  assert.equal(quota.source, 'fallback');
  assert.equal(quota.fiveHourRemainRatio, 0);
  assert.equal(quota.weeklyRemainRatio, 0);
});
