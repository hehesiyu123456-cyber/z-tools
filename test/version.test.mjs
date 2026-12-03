import assert from 'node:assert/strict';
import test from 'node:test';

import { compareVersion, nextVersion, parseSemver } from '../scripts/lib/version.mjs';

test('parseSemver 解析三段版本号', () => {
  assert.deepEqual(parseSemver('1.0.0'), { major: 1, minor: 0, patch: 0 });
  assert.deepEqual(parseSemver('2.13.7'), { major: 2, minor: 13, patch: 7 });
  // git tag 习惯的 v 前缀与首尾空白都容忍
  assert.deepEqual(parseSemver('  v10.20.30 '), { major: 10, minor: 20, patch: 30 });
});

test('parseSemver 非法输入一律抛错', () => {
  for (const bad of ['', '1', '1.0', '1.0.0.0', 'a.b.c', '1.0.0-beta.1', '1.0.-1', '1.0.0+build']) {
    assert.throws(() => parseSemver(bad), /版本号/, `应拒绝 ${JSON.stringify(bad)}`);
  }
  assert.throws(() => parseSemver(undefined), /版本号/);
  assert.throws(() => parseSemver(100), /版本号/);
  assert.throws(() => parseSemver(null), /版本号/);
});

test('nextVersion patch 只加末位', () => {
  assert.equal(nextVersion('1.0.0', 'patch'), '1.0.1');
  assert.equal(nextVersion('1.0.9', 'patch'), '1.0.10');
});

test('nextVersion minor 进位并把 patch 归零', () => {
  assert.equal(nextVersion('1.0.9', 'minor'), '1.1.0');
  assert.equal(nextVersion('1.0.0', 'minor'), '1.1.0');
});

test('nextVersion major 进位并把 minor/patch 归零', () => {
  assert.equal(nextVersion('1.9.9', 'major'), '2.0.0');
  assert.equal(nextVersion('1.0.0', 'major'), '2.0.0');
});

test('nextVersion 拒绝非法升位类型与非法当前版本', () => {
  assert.throws(() => nextVersion('1.0.0', 'huge'), /升位类型/);
  assert.throws(() => nextVersion('1.0.0', ''), /升位类型/);
  assert.throws(() => nextVersion('1.0.0', undefined), /升位类型/);
  assert.throws(() => nextVersion('1.0', 'patch'), /版本号/);
});

test('compareVersion 不会被字符串比较坑（2.0.0 < 10.0.0）', () => {
  assert.ok(compareVersion('2.0.0', '10.0.0') < 0, '2.0.0 必须小于 10.0.0');
  assert.ok(compareVersion('10.0.0', '2.0.0') > 0, '10.0.0 必须大于 2.0.0');
  // 字符串比较会认为 '1.10.0' < '1.9.0'，数值比较必须反过来
  assert.ok(compareVersion('1.10.0', '1.9.0') > 0);
  assert.ok(compareVersion('1.9.0', '1.10.0') < 0);
  // 逐段比较：major 相同才比 minor，minor 相同才比 patch
  assert.ok(compareVersion('1.2.0', '1.1.9') > 0);
  assert.ok(compareVersion('1.1.10', '1.1.9') > 0);
});

test('compareVersion 三态与 v 前缀等价', () => {
  assert.equal(compareVersion('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersion('v1.0.0', '1.0.0'), 0);
  assert.ok(compareVersion('1.0.0', '1.0.1') < 0);
  assert.ok(compareVersion('2.0.0', '1.99.99') > 0);
});

test('compareVersion 非法入参抛错', () => {
  assert.throws(() => compareVersion('1.0.0', 'oops'), /版本号/);
  assert.throws(() => compareVersion('1.0', '1.0.0'), /版本号/);
});
