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
  // 四段片段：Anthropic / OpenAI / Codex / Trae
  assert.match(guide.snippet, /model_providers\.ztools/);
  assert.match(guide.snippet, /wire_api = "chat"/);
  assert.match(guide.snippet, /Trae/);
  assert.match(guide.snippet, /添加自定义模型/);
});

/* ---------------- Codex CLI：config.toml 行级手术 ---------------- */

test('codex：只改 model_providers.* 的 base_url 与 wire_api，段外一字不动；可字节还原', () => {
  const { home } = makeHome();
  const codexDir = path.join(home, '.codex');
  fs.mkdirSync(codexDir, { recursive: true });
  const configPath = path.join(codexDir, 'config.toml');
  const original = [
    'model_provider = "OpenAI"',
    'model = "gpt-5.5"',
    '',
    '[model_providers.OpenAI]',
    'name = "OpenAI"',
    'base_url = "https://ai.gs88.shop"',
    'wire_api = "responses"',
    'requires_openai_auth = true',
    '',
    '[plugins.example]',
    'base_url = "https://keep.example.com"',
    'wire_api = "responses"',
    '',
  ].join('\n');
  fs.writeFileSync(configPath, original, 'utf8');
  const service = makeService(home);

  const status = service.detect(BASE).find((item) => item.id === 'codex');
  assert.equal(status.state, 'mismatched');
  assert.equal(status.currentValue, 'https://ai.gs88.shop');
  assert.equal(status.adoptable, true);

  const result = service.adopt('codex', BASE);
  assert.equal(result.action, 'write');
  assert.ok(result.backupPath && fs.existsSync(result.backupPath));

  const after = fs.readFileSync(configPath, 'utf8');
  const expected = original
    .replace('base_url = "https://ai.gs88.shop"', `base_url = "${BASE}"`)
    .replace(
      'wire_api = "responses"\nrequires_openai_auth = true',
      'wire_api = "chat"\nrequires_openai_auth = true',
    );
  assert.equal(after, expected, '段内 base_url/wire_api 改掉，其余行必须字节不变');
  assert.ok(after.includes('model_provider = "OpenAI"'), '顶层 model_provider 指向别处时不改');
  assert.ok(after.includes('model = "gpt-5.5"'), 'model 名不替用户改');
  assert.ok(after.includes('[plugins.example]'));
  assert.ok(after.includes('base_url = "https://keep.example.com"'), '非 provider 段的 base_url 绝不碰');
  assert.ok(
    after.includes('[plugins.example]\nbase_url = "https://keep.example.com"\nwire_api = "responses"'),
    '非 provider 段的 wire_api 也绝不碰',
  );
  assert.equal(service.detect(BASE).find((item) => item.id === 'codex').state, 'matched');

  const restored = service.restore('codex');
  assert.equal(restored.action, 'restore');
  assert.equal(fs.readFileSync(configPath, 'utf8'), original, 'TOML 还原必须字节一致');
});

test('codex：文件不存在时默认不建；allowCreate 才新建最小 provider 段', () => {
  const { home } = makeHome();
  const configPath = path.join(home, '.codex', 'config.toml');
  const service = makeService(home);

  const skipped = service.adopt('codex', BASE);
  assert.equal(skipped.action, 'skip');
  assert.equal(fs.existsSync(configPath), false);

  const created = service.adopt('codex', BASE, true);
  assert.equal(created.action, 'write');
  const text = fs.readFileSync(configPath, 'utf8');
  assert.match(text, /^model_provider = "ztools"/);
  assert.match(text, /\[model_providers\.ztools\]/);
  assert.ok(text.includes(`base_url = "${BASE}"`));
  assert.match(text, /wire_api = "chat"/);
});

/* ---------------- ZCode：providerRules[].config.api.baseUrl ---------------- */

test('zcode：只改 api.baseUrl，协议类型/模型名/apiKey 全部不动', () => {
  const { home } = makeHome();
  const zcodeDir = path.join(home, '.zcode', 'v2');
  fs.mkdirSync(zcodeDir, { recursive: true });
  const file = path.join(zcodeDir, 'provider_config.json');
  const original = {
    schemaVersion: 1,
    config: {
      providerConfigRules: {
        providerRules: [
          {
            providerId: '9bed5ae7-0000-0000-0000-000000000001',
            providerName: '火山',
            config: {
              access: { type: 'api-key', apiKey: 'sk-volc-keep' },
              api: {
                type: 'anthropic-messages',
                baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
              },
              personalModelIds: ['glm-5.2 (glm-latest)'],
              modelOrder: ['glm-5.2 (glm-latest)'],
            },
          },
          {
            providerId: '9bed5ae7-0000-0000-0000-000000000002',
            providerName: '还没有地址的提供方',
            config: {
              access: { type: 'api-key', apiKey: 'sk-other-keep' },
              api: { type: 'openai-chat-completions' },
            },
          },
        ],
      },
    },
  };
  writeSettings(file, original);
  const service = makeService(home);

  const result = service.adopt('zcode', BASE);
  assert.equal(result.action, 'write');

  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rules = after.config.providerConfigRules.providerRules;
  assert.equal(rules[0].config.api.baseUrl, BASE, '有 baseUrl 的规则被改写');
  assert.equal(rules[0].config.api.type, 'anthropic-messages', 'api.type 不能改');
  assert.equal(rules[0].config.access.apiKey, 'sk-volc-keep', 'apiKey 一字不动');
  assert.deepEqual(rules[0].config.personalModelIds, ['glm-5.2 (glm-latest)']);
  assert.deepEqual(rules[0].config.modelOrder, ['glm-5.2 (glm-latest)']);
  assert.equal(rules[1].config.api.baseUrl, undefined, '没有 baseUrl 的规则不新增字段');
  assert.equal(rules[1].config.api.type, 'openai-chat-completions');
  assert.equal(rules[1].config.access.apiKey, 'sk-other-keep');
  assert.equal(service.detect(BASE).find((item) => item.id === 'zcode').state, 'matched');

  const restored = service.restore('zcode');
  assert.equal(restored.action, 'restore');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), original);
});

test('zcode：文件不存在时不创建，返回 skip 且提示先添加提供方', () => {
  const { home } = makeHome();
  const file = path.join(home, '.zcode', 'v2', 'provider_config.json');
  const service = makeService(home);

  const status = service.detect(BASE).find((item) => item.id === 'zcode');
  assert.equal(status.state, 'missing');
  assert.equal(status.adoptable, false);

  const result = service.adopt('zcode', BASE, true);
  assert.equal(result.action, 'skip');
  assert.match(result.message, /先在 ZCode/);
  assert.equal(fs.existsSync(file), false, '绝不能凭空造出没有 apiKey 的骨架');
});

/* ---------------- WorkBuddy：models.json（顶层数组） ---------------- */

test('workbuddy：数组里每个 url 都指向代理，apiKey 不动', () => {
  const { home } = makeHome();
  const wbDir = path.join(home, '.workbuddy');
  fs.mkdirSync(wbDir, { recursive: true });
  const file = path.join(wbDir, 'models.json');
  const original = [
    {
      id: 'glm-5.2',
      name: 'GLM-5.2',
      vendor: 'GLM Coding Plan',
      url: 'https://open.bigmodel.cn/api/coding/paas/v4',
      apiKey: 'sk-wb-keep-1',
      supportsToolCall: true,
      maxInputTokens: 1000000,
      maxOutputTokens: 131072,
    },
    {
      id: 'glm-air',
      name: 'GLM Air',
      url: 'https://api.example.com/v1',
      apiKey: 'sk-wb-keep-2',
    },
  ];
  writeSettings(file, original);
  const service = makeService(home);

  const result = service.adopt('workbuddy', BASE);
  assert.equal(result.action, 'write');

  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(after.length, 2);
  assert.equal(after[0].url, BASE);
  assert.equal(after[1].url, BASE);
  assert.equal(after[0].apiKey, 'sk-wb-keep-1');
  assert.equal(after[1].apiKey, 'sk-wb-keep-2');
  assert.equal(after[0].maxOutputTokens, 131072);
  assert.equal(service.detect(BASE).find((item) => item.id === 'workbuddy').state, 'matched');

  const restored = service.restore('workbuddy');
  assert.equal(restored.action, 'restore');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), original);
});

test('workbuddy：文件不存在或不是数组时绝不动手', () => {
  const { home } = makeHome();
  const wbDir = path.join(home, '.workbuddy');
  fs.mkdirSync(wbDir, { recursive: true });
  const file = path.join(wbDir, 'models.json');
  const service = makeService(home);

  const missing = service.adopt('workbuddy', BASE, true);
  assert.equal(missing.action, 'skip');
  assert.equal(fs.existsSync(file), false);

  const notArray = '{ "models": [] }\n';
  fs.writeFileSync(file, notArray, 'utf8');
  const broken = service.adopt('workbuddy', BASE);
  assert.equal(broken.action, 'error');
  assert.match(broken.message, /不是数组|中止/);
  assert.equal(fs.readFileSync(file, 'utf8'), notArray, '原文件必须一字不动');
  assert.equal(service.detect(BASE).find((item) => item.id === 'workbuddy').state, 'unreadable');
});

test('端口联动：TOML / 数组两种格式也只改精确等于旧地址的条目', () => {
  const { home } = makeHome();
  const codexDir = path.join(home, '.codex');
  const wbDir = path.join(home, '.workbuddy');
  fs.mkdirSync(codexDir, { recursive: true });
  fs.mkdirSync(wbDir, { recursive: true });
  const codexPath = path.join(codexDir, 'config.toml');
  const wbPath = path.join(wbDir, 'models.json');
  fs.writeFileSync(
    codexPath,
    ['[model_providers.ztools]', 'name = "Z-tools"', `base_url = "${BASE}"`, 'wire_api = "chat"', ''].join('\n'),
    'utf8',
  );
  writeSettings(wbPath, [
    { id: 'a', url: BASE, apiKey: 'sk-a' },
    { id: 'b', url: 'https://other.example.com', apiKey: 'sk-b' },
  ]);
  const service = makeService(home);

  const results = service.rewritePort(BASE, NEW_BASE);
  const written = results.filter((item) => item.action === 'write').map((item) => item.targetId);
  assert.deepEqual(written.sort(), ['codex', 'workbuddy']);

  assert.ok(fs.readFileSync(codexPath, 'utf8').includes(`base_url = "${NEW_BASE}"`));
  const wb = JSON.parse(fs.readFileSync(wbPath, 'utf8'));
  assert.equal(wb[0].url, NEW_BASE);
  assert.equal(wb[1].url, 'https://other.example.com', '指向别处的模型绝不触碰');
  assert.equal(service.detect(NEW_BASE).find((item) => item.id === 'codex').state, 'matched');
});
