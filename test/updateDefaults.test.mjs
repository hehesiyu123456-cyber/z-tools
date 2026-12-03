/**
 * 内置更新源默认值：客户装完即用，不需要在设置里填任何地址。
 * 这里锁死两件事：① 地址形态必须被 configStore 的校验正则接受；② 两个源都要能进有效源列表。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  DEFAULT_GITHUB_BASE,
  DEFAULT_SELF_HOSTED_BASE,
  DEFAULT_SOURCE_ORDER,
} = require('../dist-main/shared/updateDefaults.js');
const { buildEffectiveSources } = require('../dist-main/shared/updateSources.js');

/** 与 configStore.ts 里的 GITHUB_BASE_PATTERN 保持一致 */
const GITHUB_BASE_PATTERN = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/latest\/download\/?$/;

test('内置的两个更新源都非空', () => {
  assert.ok(DEFAULT_GITHUB_BASE.length > 0);
  assert.ok(DEFAULT_SELF_HOSTED_BASE.length > 0);
});

test('内置 GitHub 源形态能通过设置校验', () => {
  assert.match(DEFAULT_GITHUB_BASE, GITHUB_BASE_PATTERN);
  assert.ok(DEFAULT_GITHUB_BASE.startsWith('https://'));
});

test('内置自建源是 HTTPS 且落在允许的域内', () => {
  assert.ok(DEFAULT_SELF_HOSTED_BASE.startsWith('https://'));
  assert.equal(new URL(DEFAULT_SELF_HOSTED_BASE).hostname, 'flamehalberd.top');
  assert.ok(DEFAULT_SELF_HOSTED_BASE.endsWith('/updates/'));
});

test('默认配置下两个源都参与检查，GitHub 排在前', () => {
  const sources = buildEffectiveSources({
    githubBase: DEFAULT_GITHUB_BASE,
    selfHostedBase: DEFAULT_SELF_HOSTED_BASE,
    order: [...DEFAULT_SOURCE_ORDER],
  });
  assert.equal(sources.length, 2);
  assert.deepEqual(
    sources.map((item) => item.id),
    ['github', 'selfhosted'],
  );
  assert.equal(sources[0].url, DEFAULT_GITHUB_BASE);
  assert.equal(sources[1].url, DEFAULT_SELF_HOSTED_BASE);
});
