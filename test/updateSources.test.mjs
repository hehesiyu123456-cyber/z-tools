import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  buildEffectiveSources,
  compareVersions,
  evaluateSources,
} = require('../dist-main/shared/updateSources.js');

const config = (githubBase, selfHostedBase, order = ['github', 'selfhosted']) => ({
  githubBase,
  selfHostedBase,
  order,
});

const GH = 'https://github.com/flamehalberd/z-tools/releases/latest/download/';
const SH = 'https://flamehalberd.top/updates/';

function checker(map) {
  const calls = [];
  const fn = async (source) => {
    calls.push(source.id);
    const value = map[source.id];
    if (value instanceof Error) throw value;
    if (value === undefined) throw new Error('HTTP 404');
    return value;
  };
  fn.calls = calls;
  return fn;
}

test('语义化版本比较', () => {
  assert.equal(compareVersions('1.2.0', '1.1.9'), 1);
  assert.equal(compareVersions('1.1.0', '1.1.0'), 0);
  assert.equal(compareVersions('v1.0.1', '1.0.1'), 0);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  // 预发布版低于同号正式版（allowDowngrade=false 场景不能把 beta 当新版）
  assert.equal(compareVersions('2.0.0-beta.1', '2.0.0'), -1);
  assert.equal(compareVersions('2.0.0', '2.0.0-beta.1'), 1);
});

test('【验收1】GitHub=1.1.0、自建=1.2.0 → 必须选中 1.2.0（自建），不能停在 1.1.0', async () => {
  const sources = buildEffectiveSources(config(GH, SH));
  const check = checker({ github: '1.1.0', selfhosted: '1.2.0' });
  const evaluation = await evaluateSources(sources, '1.0.0', check);

  assert.equal(evaluation.best.source, 'selfhosted');
  assert.equal(evaluation.best.version, '1.2.0');
  assert.equal(evaluation.best.url, SH, 'download 必须复用自建源的 feedURL');
  assert.equal(evaluation.updateAvailable, true);
  assert.deepEqual(check.calls, ['github', 'selfhosted'], '两个源都要查，不能命中即停');
  assert.deepEqual(
    evaluation.attempts.map((item) => [item.source, item.ok, item.version]),
    [
      ['github', true, '1.1.0'],
      ['selfhosted', true, '1.2.0'],
    ],
  );
});

test('【验收2】两源同版本 → 选 order 靠前的 GitHub', async () => {
  const sources = buildEffectiveSources(config(GH, SH));
  const evaluation = await evaluateSources(sources, '1.0.0', checker({ github: '1.3.0', selfhosted: '1.3.0' }));
  assert.equal(evaluation.best.source, 'github');
  assert.equal(evaluation.best.url, GH);
});

test('【验收3】一个源 404 不影响另一个源', async () => {
  const sources = buildEffectiveSources(config(GH, SH));
  const evaluation = await evaluateSources(sources, '1.0.0', async (source) => {
    if (source.id === 'github') throw new Error('HttpError: 404 Not Found');
    return '1.4.0';
  });
  assert.equal(evaluation.best.source, 'selfhosted');
  assert.equal(evaluation.updateAvailable, true);
  const github = evaluation.attempts.find((item) => item.source === 'github');
  assert.equal(github.ok, false);
  assert.match(github.reason, /404/);
});

test('【验收4】两源都断 → 逐源列出原因，不静默', async () => {
  const sources = buildEffectiveSources(config(GH, SH));
  const evaluation = await evaluateSources(sources, '1.0.0', async (source) => {
    throw new Error(source.id === 'github' ? 'HttpError: 502 Bad Gateway' : 'getaddrinfo ENOTFOUND');
  });
  assert.equal(evaluation.best, null);
  assert.equal(evaluation.updateAvailable, false);
  assert.match(evaluation.failureSummary, /GitHub 源/);
  assert.match(evaluation.failureSummary, /自建源/);
  assert.match(evaluation.failureSummary, /502/);
  assert.match(evaluation.failureSummary, /ENOTFOUND/);
});

test('只配一个源 → 只查一个，不算降级失败', async () => {
  const sources = buildEffectiveSources(config('', SH));
  const check = checker({ selfhosted: '1.5.0' });
  const evaluation = await evaluateSources(sources, '1.0.0', check);
  assert.deepEqual(check.calls, ['selfhosted']);
  assert.equal(evaluation.attempts.length, 1);
  assert.equal(evaluation.best.source, 'selfhosted');
  assert.equal(evaluation.failureSummary, '');
});

test('版本不高于当前 → updateAvailable=false（即使有候选）', async () => {
  const sources = buildEffectiveSources(config(GH, SH));
  const evaluation = await evaluateSources(sources, '1.2.0', checker({ github: '1.1.0', selfhosted: '1.2.0' }));
  assert.equal(evaluation.best.version, '1.2.0');
  assert.equal(evaluation.updateAvailable, false);
});

test('两源都为空的配置直接报「未配置更新源」，绝不用打包默认值静默兜底', () => {
  assert.throws(() => buildEffectiveSources(config('', '')), /未配置更新源/);
});

test('order 去重且可自定义：只保留配置里出现的源', async () => {
  const sources = buildEffectiveSources(config(GH, SH, ['selfhosted', 'selfhosted']));
  assert.deepEqual(sources.map((item) => item.id), ['selfhosted']);
});
