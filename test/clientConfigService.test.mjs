import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { ClientConfigService } = require('../dist-main/main/services/clientConfigService.js');

const BASE = 'http://127.0.0.1:45217';
const NEW_BASE = 'http://127.0.0.1:45218';

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-client-'));
  const claudeDir = path.join(home, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  return { home, claudeDir, settingsPath: path.join(claudeDir, 'settings.json') };
}

function makeService(home, env = {}) {
  return new ClientConfigService({ homeDir: home, env, now: () => new Date('2026-12-03T01:59:00Z') });
}

const ORIGINAL_SETTINGS = {
  env: {
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
    ANTHROPIC_AUTH_TOKEN: 'sk-keep-me-secret',
    ANTHROPIC_API_KEY: 'sk-also-keep',
    OTHER_FLAG: '1',
  },
  permissions: { allow: ['Bash'] },
  model: 'glm-4.5-air',
};

function writeSettings(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

test('detect：matched / mismatched / unset / missing / unsupported', () => {
  const { home, settingsPath } = makeHome();
  const service = makeService(home);

  const before = service.detect(BASE);
  const settings = before.find((item) => item.id === 'claude-settings');
  assert.equal(settings.state, 'missing', '文件不存在 → missing');
  assert.equal(settings.adoptable, true);
  assert.equal(before.find((item) => item.id === 'cursor').state, 'unsupported');
  assert.equal(before.find((item) => item.id === 'env').state, 'unset');

  writeSettings(settingsPath, { env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } });
  assert.equal(
    service.detect(BASE).find((item) => item.id === 'claude-settings').state,
    'mismatched',
  );

  writeSettings(settingsPath, { env: { ANTHROPIC_BASE_URL: BASE } });
  assert.equal(service.detect(BASE).find((item) => item.id === 'claude-settings').state, 'matched');

  writeSettings(settingsPath, { env: {} });
  assert.equal(service.detect(BASE).find((item) => item.id === 'claude-settings').state, 'unset');
});

test('adopt：先备份、只改 env.ANTHROPIC_BASE_URL，其余键（含 token）一字不动', () => {
  const { home, settingsPath } = makeHome();
  writeSettings(settingsPath, ORIGINAL_SETTINGS);
  const service = makeService(home);

  const result = service.adopt('claude-settings', BASE);
  assert.equal(result.action, 'write');
  assert.ok(result.backupPath && fs.existsSync(result.backupPath), '必须生成备份文件');
  assert.match(path.basename(result.backupPath), /^settings\.json\.bak-\d{8}T\d{6}Z$/);

  // 备份内容 = 原始内容
  assert.deepEqual(JSON.parse(fs.readFileSync(result.backupPath, 'utf8')), ORIGINAL_SETTINGS);

  const after = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(after.env.ANTHROPIC_BASE_URL, BASE, '只改 base url');
  // 其余键全部原样
  assert.equal(after.env.ANTHROPIC_AUTH_TOKEN, 'sk-keep-me-secret');
  assert.equal(after.env.ANTHROPIC_API_KEY, 'sk-also-keep');
  assert.equal(after.env.OTHER_FLAG, '1');
  assert.deepEqual(after.permissions, ORIGINAL_SETTINGS.permissions);
  assert.equal(after.model, 'glm-4.5-air');
  assert.deepEqual(
    Object.keys(after.env).sort(),
    Object.keys(ORIGINAL_SETTINGS.env).sort(),
    '不得新增/删除 env 里的任何键',
  );

  // 写入后立即 matched
  assert.equal(service.detect(BASE).find((item) => item.id === 'claude-settings').state, 'matched');
});

test('restore：从最新备份还原并把备份改名 .restored-*，可重复调用不重复还原', () => {
  const { home, settingsPath } = makeHome();
  writeSettings(settingsPath, ORIGINAL_SETTINGS);
  const service = makeService(home);

  const adopted = service.adopt('claude-settings', BASE);
  assert.equal(adopted.action, 'write');

  const restored = service.restore('claude-settings');
  assert.equal(restored.action, 'restore');
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), ORIGINAL_SETTINGS);
  assert.ok(fs.existsSync(`${restored.fromBackup}.restored-20261203T015900Z`));

  const again = service.restore('claude-settings');
  assert.equal(again.action, 'skip');
  assert.match(again.message, /没有找到备份/);
});

test('unreadable：JSON 坏掉时绝不覆盖，只报错', () => {
  const { home, settingsPath } = makeHome();
  const broken = '{ "env": { "ANTHROPIC_BASE_URL": ';
  fs.writeFileSync(settingsPath, broken, 'utf8');
  const service = makeService(home);

  const status = service.detect(BASE).find((item) => item.id === 'claude-settings');
  assert.equal(status.state, 'unreadable');
  assert.equal(status.adoptable, false);

  const result = service.adopt('claude-settings', BASE);
  assert.equal(result.action, 'error');
  assert.match(result.message, /无法解析|中止/);
  assert.equal(fs.readFileSync(settingsPath, 'utf8'), broken, '原文件必须一字不动');
});

test('missing 文件默认不创建；显式 allowCreate 才建最小 {env:{ANTHROPIC_BASE_URL}}', () => {
  const { home, settingsPath } = makeHome();
  const service = makeService(home);

  const skipped = service.adopt('claude-settings', BASE);
  assert.equal(skipped.action, 'skip');
  assert.equal(fs.existsSync(settingsPath), false);

  const created = service.adopt('claude-settings', BASE, true);
  assert.equal(created.action, 'write');
  const data = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.deepEqual(data, { env: { ANTHROPIC_BASE_URL: BASE } });
});

test('env 不是对象时中止，不破坏配置', () => {
  const { home, settingsPath } = makeHome();
  const original = { env: ['ANTHROPIC_BASE_URL'], model: 'x' };
  writeSettings(settingsPath, original);
  const service = makeService(home);
  const result = service.adopt('claude-settings', BASE);
  assert.equal(result.action, 'error');
  assert.match(result.message, /不是对象/);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), original);
});

test('只接受 targetId 枚举：任意路径/未知目标一律拒绝', () => {
  const { home } = makeHome();
  const service = makeService(home);
  for (const bogus of ['../../etc/passwd', 'C:\\Windows\\win.ini', 'settings.json']) {
    const result = service.adopt(bogus, BASE);
    assert.equal(result.action, 'error');
    assert.match(result.message, /未知的客户端目标/);
  }
  assert.equal(service.restore('nope').action, 'skip');
});

test('端口联动改写：只改精确等于旧代理地址的条目，域外值不碰', () => {
  const { home, claudeDir, settingsPath } = makeHome();
  const localPath = path.join(claudeDir, 'settings.local.json');
  writeSettings(settingsPath, { env: { ANTHROPIC_BASE_URL: BASE }, model: 'a' });
  writeSettings(localPath, { env: { ANTHROPIC_BASE_URL: 'https://proxy.example.com' }, model: 'b' });
  const service = makeService(home);

  const results = service.rewritePort(BASE, NEW_BASE);
  const written = results.filter((item) => item.action === 'write');
  assert.equal(written.length, 1);
  assert.equal(written[0].targetId, 'claude-settings');
  assert.equal(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).env.ANTHROPIC_BASE_URL, NEW_BASE);
  assert.equal(
    JSON.parse(fs.readFileSync(localPath, 'utf8')).env.ANTHROPIC_BASE_URL,
    'https://proxy.example.com',
    '指向别处的值绝不触碰',
  );
});

test('备份最多保留 5 份', () => {
  const { home, settingsPath } = makeHome();
  writeSettings(settingsPath, ORIGINAL_SETTINGS);
  // 造 6 个历史备份
  for (let index = 1; index <= 6; index += 1) {
    fs.copyFileSync(settingsPath, `${settingsPath}.bak-2026120${index}T000000Z`);
  }
  const service = makeService(home);
  assert.equal(service.adopt('claude-settings', BASE).action, 'write');

  const backups = fs
    .readdirSync(path.dirname(settingsPath))
    .filter((name) => name.startsWith('settings.json.bak-'));
  assert.ok(backups.length <= 5, `备份数量应 ≤5，实际 ${backups.length}`);
});

test('guide：给出 Anthropic/OpenAI 两段可复制片段与重启提示', () => {
  const { home } = makeHome();
  const service = makeService(home);
  const guide = service.guide(BASE);
  assert.equal(guide.anthropicBase, BASE);
  assert.match(guide.snippet, /ANTHROPIC_BASE_URL=http:\/\/127\.0\.0\.1:45217/);
  assert.match(guide.snippet, /Base URL: http:\/\/127\.0\.0\.1:45217/);
  assert.match(guide.snippet, /重启客户端/);
  assert.match(guide.snippet, /原样透传/);
});
