import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { BillingEngine } = require('../dist-main/main/services/billingEngine.js');
const { createDefaultBillingConfig, isPeakAtUtc8 } = require('../dist-main/shared/billing.js');

const engine = new BillingEngine();
const usage = { inputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0 };
const mondayPeak = new Date(Date.UTC(2026, 11, 7, 6, 0, 0)); // UTC+8 周一 14:00
const mondayOffPeak = new Date(Date.UTC(2026, 11, 7, 10, 0, 0)); // UTC+8 周一 18:00
const sunday = new Date(Date.UTC(2026, 11, 6, 6, 0, 0)); // UTC+8 周日 14:00

test('高峰判定固定 UTC+8：工作日 14-18，周末非高峰', () => {
  assert.equal(isPeakAtUtc8(mondayPeak), true);
  assert.equal(isPeakAtUtc8(mondayOffPeak), false);
  assert.equal(isPeakAtUtc8(sunday), false);
});

test('prompts 口径：GLM-5.3 1×/3×，Flash 0.4×/1.2×', () => {
  const config = createDefaultBillingConfig();
  assert.equal(engine.compute(usage, 'GLM-5.3', mondayPeak, config).points, 3);
  assert.equal(engine.compute(usage, 'GLM-5.3', mondayOffPeak, config).points, 1);
  assert.equal(engine.compute(usage, 'GLM-5.3-Flash', mondayPeak, config).points, 1.2);
  assert.equal(engine.compute(usage, 'GLM-5.3-Flash', mondayOffPeak, config).points, 0.4);
});

test('prompts 覆盖生效，未知模型回退到 GLM-5.3', () => {
  const config = createDefaultBillingConfig();
  config.overrides['GLM-5.3'] = { prompts: { normal: 7, peak: 9 } };
  assert.equal(engine.compute(usage, 'GLM-5.3', mondayPeak, config).points, 9);
  assert.equal(engine.compute(usage, 'GLM-5.3', mondayPeak, config).coefficientSource, 'override');

  const fallback = engine.compute(usage, 'some-unlisted-model', mondayPeak, config);
  assert.equal(fallback.points, 3);
  assert.equal(fallback.coefficientSource, 'fallback');
});

test('points 口径：token 加权 /10000，非高峰 ×0.5，cacheCreation 按 Input 系数', () => {
  const config = createDefaultBillingConfig();
  config.mode = 'points';
  const weighted = {
    inputTokens: 10_000,
    cachedInputTokens: 0,
    cacheCreationTokens: 1_000,
    outputTokens: 0,
  };
  // (10000 + 1000) × 6.9 / 10000 = 7.59（高峰）
  assert.equal(engine.compute(weighted, 'GLM-5.3', mondayPeak, config).points, 7.59);
  // 非高峰 ×0.5 = 3.795 → 3.8
  assert.equal(engine.compute(weighted, 'GLM-5.3', mondayOffPeak, config).points, 3.8);
  assert.equal(engine.compute(weighted, 'GLM-5.3', mondayPeak, config).mode, 'points');
});

test('points 覆盖部分字段，未覆盖字段回落内置', () => {
  const config = createDefaultBillingConfig();
  config.mode = 'points';
  config.overrides['GLM-5.3'] = { points: { input: 100 } };
  const result = engine.compute(
    { inputTokens: 10_000, cachedInputTokens: 10_000, cacheCreationTokens: 0, outputTokens: 10_000 },
    'GLM-5.3',
    mondayPeak,
    config,
  );
  // input 100 + cached 1.7 + output 24 = 125.7
  assert.equal(result.points, 125.7);
  assert.equal(result.coefficientSource, 'override');
});

test('模型名归一化：大小写 / 家族写法都能对上系数表，未收录模型标 fallback', () => {
  const config = createDefaultBillingConfig();
  // GLM 家族统一到 GLM-5.3 行
  assert.equal(engine.normalizeModel('glm-5.1'), 'GLM-5.3');
  assert.equal(engine.normalizeModel('GLM-5.1'), 'GLM-5.3');
  assert.equal(engine.compute(usage, 'glm-5.1', mondayPeak, config).points, 3);
  // Flash 家族单独一行
  assert.equal(engine.normalizeModel('glm-4.5-flash'), 'GLM-5.3-Flash');
  assert.equal(engine.compute(usage, 'glm-4.5-flash', mondayPeak, config).points, 1.2);
  // 未收录模型：回落 GLM-5.3 系数并显式标 fallback，便于 UI 提示「估算」
  const air = engine.compute(usage, 'glm-4.5-air', mondayPeak, config);
  assert.equal(air.points, 3);
  assert.equal(air.coefficientSource, 'fallback');
  assert.equal(air.model, 'glm-4.5-air');
});

test('amount 极值与缓存命中：points 口径不出现 NaN / 负数', () => {
  const config = createDefaultBillingConfig();
  config.mode = 'points';
  const result = engine.compute(
    { inputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0 },
    'GLM-5.3',
    mondayPeak,
    config,
  );
  assert.equal(result.points, 0);
  assert.ok(Number.isFinite(result.breakdown.inputPoints));
});
