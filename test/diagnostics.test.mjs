import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { DiagnosticsService } = require('../dist-main/main/services/diagnosticsService.js');
const { BillingEngine } = require('../dist-main/main/services/billingEngine.js');
const { createDefaultBillingConfig } = require('../dist-main/shared/billing.js');

function makeService(overrides = {}) {
  const settings = {
    tier: 'Max',
    carpoolSize: 2,
    refreshIntervalMs: 300_000,
    defaultCapPct: 1,
    autoLaunch: false,
    authScheme: 'raw',
    proxyEnabled: true,
    proxyPort: 45217,
    proxyUpstream: 'anthropic',
    proxyUpstreamCustom: '',
    billing: createDefaultBillingConfig(),
    update: { githubBase: '', selfHostedBase: '', order: ['github', 'selfhosted'] },
    autoRewritePortOnAdopt: true,
    ...(overrides.settings ?? {}),
  };
  return new DiagnosticsService({
    configStore: { get: () => settings, patch: () => settings },
    keyVault: {
      list: () => overrides.providers ?? [],
      decrypt: () => 'sk-test',
      ...(overrides.keyVault ?? {}),
    },
    ledgerStore: {
      query: () => overrides.rows ?? [],
      ...(overrides.ledgerStore ?? {}),
    },
    proxy: { getStatus: () => overrides.status ?? baseStatus },
    billing: new BillingEngine(),
    scheduler: { pollNow: overrides.pollNow ?? (async () => []) },
    clientConfig: { detect: overrides.detect ?? (() => []) },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
}

const baseStatus = {
  state: 'listening',
  host: '127.0.0.1',
  port: 45217,
  baseUrl: 'http://127.0.0.1:45217',
  upstreamBase: 'https://open.bigmodel.cn/api/anthropic',
  errorCode: null,
  errorMessage: '',
  startedAt: new Date().toISOString(),
  requestCount: 0,
  pointsSinceStart: 0,
  pendingRequests: 0,
  lastErrorAt: null,
};

function item(report, id) {
  return report.items.find((entry) => entry.id === id);
}

test('自检 8 项齐全且顺序稳定', async () => {
  const report = await makeService().run();
  assert.deepEqual(
    report.items.map((entry) => entry.id),
    [
      'proxyPort',
      'proxyReach',
      'usageParse',
      'quotaApi',
      'updateGithub',
      'updateSelfhosted',
      'clientAdoption',
      'firstTraffic',
    ],
  );
  assert.equal(report.items.length, 8);
  assert.match(report.summary, /项/);
});

test('listening + 无 K + 无接入 + 无流量：端口 PASS、上游/额度 SKIP、接入 SKIP、流量 WARN', async () => {
  const report = await makeService({
    detect: () => [
      {
        id: 'cursor',
        label: 'Cursor（GUI）',
        path: null,
        state: 'unsupported',
        currentValue: null,
        adoptable: false,
        backupPath: null,
        note: '',
      },
    ],
  }).run();
  assert.equal(item(report, 'proxyPort').status, 'PASS');
  assert.equal(item(report, 'usageParse').status, 'PASS', '内置 SSE 样本应解析成功且 points>0');
  assert.equal(item(report, 'proxyReach').status, 'SKIP');
  assert.equal(item(report, 'quotaApi').status, 'SKIP');
  assert.equal(item(report, 'updateGithub').status, 'SKIP');
  assert.equal(item(report, 'updateSelfhosted').status, 'SKIP');
  assert.equal(item(report, 'clientAdoption').status, 'SKIP');
  const traffic = item(report, 'firstTraffic');
  assert.equal(traffic.status, 'WARN', '0 请求只能是 WARN，不能判 FAIL');
  assert.match(traffic.detail, /尚无客户端流量/);
});

test('端口 error → proxyPort FAIL 且带修复建议；有流量 → firstTraffic PASS', async () => {
  const report = await makeService({
    status: { ...baseStatus, state: 'error', errorCode: 'EADDRINUSE', errorMessage: '端口 45217 被占用', requestCount: 3 },
  }).run();
  const port = item(report, 'proxyPort');
  assert.equal(port.status, 'FAIL');
  assert.match(port.detail, /被占用/);
  assert.match(port.fix, /改端口/);
  assert.equal(item(report, 'firstTraffic').status, 'PASS');
});

test('客户端全部 unset/mismatched → clientAdoption FAIL；有 matched → PASS', async () => {
  const mismatched = [
    {
      id: 'claude-settings',
      label: 'Claude Code · settings.json',
      path: 'C:/Users/x/.claude/settings.json',
      state: 'mismatched',
      currentValue: 'https://api.anthropic.com',
      adoptable: true,
      backupPath: null,
      note: '',
    },
  ];
  const failing = await makeService({ detect: () => mismatched }).run();
  assert.equal(item(failing, 'clientAdoption').status, 'FAIL');
  assert.match(item(failing, 'clientAdoption').fix, /一键接入/);

  const ok = await makeService({ detect: () => [{ ...mismatched[0], state: 'matched' }] }).run();
  assert.equal(item(ok, 'clientAdoption').status, 'PASS');
});

test('额度接口有 K 且返回快照 → quotaApi PASS', async () => {
  const report = await makeService({
    providers: [{ id: 'p1', mask: 'sk-***', label: 'a', tier: 'Max', p: 1, status: 'active', lastFetchedAt: null }],
    pollNow: async () => [
      {
        providerId: 'p1',
        mask: 'sk-***',
        tier: 'Max',
        fiveHour: { usedPoints: 10, totalPoints: 1600, remainRatio: 0.99, resetSeconds: 100 },
        weekly: { usedPoints: 10, totalPoints: 8000, remainRatio: 0.99, resetSeconds: 100 },
        attribution: 'estimated',
        offline: false,
        fetchedAt: new Date().toISOString(),
        scope: 'plan',
        source: 'api',
      },
    ],
  }).run();
  assert.equal(item(report, 'quotaApi').status, 'PASS');
});

test('口径校准：窗口内无请求时给出可读说明而不是乱算', async () => {
  const result = makeService({
    providers: [{ id: 'p1', mask: 'sk-***', label: 'a', tier: 'Max', p: 1, status: 'active', lastFetchedAt: null }],
    rows: [],
  }).calibrate('p1');
  assert.equal(result.requestCount, 0);
  assert.equal(result.betterFit, 'tie');
  assert.match(result.note, /无法校准/);
});

test('复制用纯文本报告包含每一项与修复建议', async () => {
  const service = makeService();
  const report = await service.run();
  const text = service.toText(report);
  assert.match(text, /Z-tools 自检/);
  assert.match(text, /\[PASS\]/);
  assert.match(text, /修复：/);
  assert.equal(service.toText(null), '尚未运行自检');
});
