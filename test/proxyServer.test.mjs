import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, test } from 'node:test';

const require = createRequire(import.meta.url);
const { ProxyServer } = require('../dist-main/main/services/proxyServer.js');
const { UpstreamClient } = require('../dist-main/main/services/upstreamClient.js');
const { BillingEngine } = require('../dist-main/main/services/billingEngine.js');
const { LedgerStore } = require('../dist-main/main/services/ledgerStore.js');
const { createDefaultBillingConfig, promptsCoefficient } = require('../dist-main/shared/billing.js');

/** 线上实测抓包，一字不改（message_start 全 0，真实值在 message_delta）。 */
const SSE_BODY = [
  'event: message_start',
  'data: {"type":"message_start","message":{"id":"msg_20261203094431770db58f8c214266","model":"glm-4.5-air","usage":{"input_tokens":0,"output_tokens":0}}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":16,"output_tokens":11,"cache_read_input_tokens":0,"server_tool_use":{"web_search_requests":0},"service_tier":"standard"}}',
  '',
  '',
].join('\n');

/** 中断场景：第一块带真实 input，用来证明「断开后已收分片仍结算」。 */
const ABORT_BODY = [
  'event: message_start',
  'data: {"type":"message_start","message":{"id":"msg_abort","model":"glm-4.5-air","usage":{"input_tokens":7,"output_tokens":0}}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","usage":{"input_tokens":7,"output_tokens":99}}',
  '',
  '',
].join('\n');

const REQUEST_BODY = JSON.stringify({
  model: 'glm-4.5-air',
  stream: true,
  max_tokens: 64,
  messages: [{ role: 'user', content: 'ping' }],
});

const state = {
  proxy: null,
  proxyPort: 0,
  upstream: null,
  upstreamBase: '',
  ledger: null,
  ledgerPath: '',
  dataDir: '',
  events: [],
  providerId: 'prov-primary',
};

function makeSettings(port, upstreamBase) {
  return {
    tier: 'Max',
    carpoolSize: 2,
    refreshIntervalMs: 300_000,
    defaultCapPct: 1,
    updateUrl: 'https://flamehalberd.top/updates/',
    autoLaunch: false,
    authScheme: 'raw',
    proxyEnabled: true,
    proxyPort: port,
    proxyUpstream: 'custom',
    proxyUpstreamCustom: upstreamBase,
    billing: createDefaultBillingConfig(),
    updateSourceOrder: ['github', 'selfhosted'],
    githubRepo: '',
  };
}

/** 鸭子类型的最小依赖：只固定配置与事件出口，网络层全部走真实 socket。 */
function makeDeps(port, upstreamBase) {
  const settings = makeSettings(port, upstreamBase);
  return {
    configStore: {
      get: () => ({ ...settings, billing: { ...settings.billing, overrides: {} } }),
      patch: (partial) => Object.assign(settings, partial),
    },
    keyVault: {
      fingerprintOf: () => 'fp-known',
      findByFingerprint: (fingerprint) =>
        fingerprint === 'fp-known' ? { id: state.providerId, mask: 'sk-***' } : null,
    },
    ledgerStore: state.ledger,
    billing: new BillingEngine(),
    upstreamClient: new UpstreamClient(),
    windowManager: {
      send: (channel, payload) => {
        state.events.push({ channel, payload });
      },
    },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  };
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(() => resolve());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = http.createServer(() => {});
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

function splitInThree(text) {
  const size = Math.ceil(text.length / 3);
  return [text.slice(0, size), text.slice(size, size * 2), text.slice(size * 2)];
}

/** 中断场景：第一片必须是完整 SSE 块，否则「已收分片」本身就不含 usage。 */
function splitAtFirstBlock(text) {
  const boundary = text.indexOf('\n\n');
  if (boundary < 0) return [text, ''];
  return [text.slice(0, boundary + 2), text.slice(boundary + 2)];
}

/** 本地假上游：真实 HTTP 服务，分片下发 SSE，绝不 mock 网络层。 */
function startFakeUpstream() {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const isAbortCase = req.headers['x-test-case'] === 'abort';
      const payload = isAbortCase ? ABORT_BODY : SSE_BODY;
      const parts = isAbortCase ? splitAtFirstBlock(payload) : splitInThree(payload);
      res.on('error', () => {});
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'x-upstream-mode': isAbortCase ? 'abort' : 'normal',
      });
      const writeSafely = (text) => {
        if (!text || res.destroyed || res.writableEnded) return;
        try {
          res.write(text);
        } catch {
          // 客户端中断后上游写入失败属预期。
        }
      };
      writeSafely(parts[0]);
      setTimeout(() => {
        writeSafely(parts[1]);
        setTimeout(() => {
          writeSafely(parts[2] ?? '');
          if (!res.destroyed && !res.writableEnded) res.end();
        }, 15);
      }, 15);
    });
  });
  return server;
}

function sendThroughProxy(port, { headers = {}, body = REQUEST_BODY, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/v1/messages',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'x-api-key': 'sk-test-123456',
          ...headers,
        },
      },
      (response) => {
        const received = [];
        response.on('data', (chunk) => received.push(chunk));
        response.on('end', () => {
          resolve({
            statusCode: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(received),
          });
        });
        response.on('error', reject);
      },
    );
    request.setTimeout(timeoutMs, () => request.destroy(new Error('代理请求超时')));
    request.on('error', reject);
    request.end(body);
  });
}

function requestRows() {
  return state.ledger.query({ providerId: state.providerId });
}

async function waitForRows(expected, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = requestRows();
    if (rows.length >= expected) return rows;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`账本等待超时：期望 ${expected} 行，实际 ${requestRows().length} 行`);
}

before(async () => {
  state.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-proxy-'));
  state.ledgerPath = path.join(state.dataDir, 'ledger.ndjson');
  state.ledger = new LedgerStore(state.ledgerPath);

  state.upstream = startFakeUpstream();
  const upstreamPort = await listen(state.upstream);
  state.upstreamBase = `http://127.0.0.1:${upstreamPort}`;

  state.proxyPort = await freePort();
  state.proxy = new ProxyServer(makeDeps(state.proxyPort, state.upstreamBase));
  const status = await state.proxy.start();
  assert.equal(status.state, 'listening', `代理应在 ${state.proxyPort} 监听，实际 ${status.state}`);
});

after(async () => {
  if (state.proxy) await state.proxy.stop();
  await close(state.upstream);
  if (state.dataDir) fs.rmSync(state.dataDir, { recursive: true, force: true });
});

test('集成1-3：SSE 原样透传，账本新增一条 kind=request 且 points 按公式计算', async () => {
  const response = await sendThroughProxy(state.proxyPort);

  // 1) 上游状态码与响应头透传
  assert.equal(response.statusCode, 200);
  assert.equal(String(response.headers['content-type']), 'text/event-stream');
  // 2) 客户端收到的字节与上游发出的完全一致（证明 PassThrough tee 没破坏流）
  assert.ok(
    response.body.equals(Buffer.from(SSE_BODY, 'utf8')),
    `字节流被改动：收到 ${response.body.length} 字节，期望 ${Buffer.byteLength(SSE_BODY)} 字节`,
  );

  // 3) 账本落库：只看 request 行，绝不写进 snapshot 基线
  const rows = await waitForRows(1);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.kind, 'request');
  assert.equal(row.schemaVersion, 2);
  assert.equal(row.providerId, state.providerId);
  assert.equal(row.endpoint, '/v1/messages');
  assert.equal(row.upstream, 'custom');
  assert.equal(row.billingMode, 'prompts');
  assert.deepEqual(row.usage, {
    inputTokens: 16,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 11,
  });
  const expectedPoints = promptsCoefficient(row.model, row.isPeak).value;
  assert.equal(row.points, expectedPoints, `points 应为 ${expectedPoints}（isPeak=${row.isPeak}）`);
  assert.ok(row.points === (row.isPeak ? 3 : 1), 'glm-4.5-air 回落 GLM-5.3 系数：高峰 3 / 非高峰 1');

  // 事件已推给渲染进程，且代理统计同步更新
  assert.ok(
    state.events.some((item) => item.channel === 'ledger:requestRecorded'),
    '应广播 ledger:requestRecorded',
  );
  const status = state.proxy.getStatus();
  assert.equal(status.state, 'listening');
  assert.equal(status.requestCount, 1);
  assert.equal(status.pendingRequests, 0);
  assert.equal(status.pointsSinceStart, expectedPoints);
});

test('集成4：客户端中途断开，已收分片仍结算一条 request 行', async () => {
  const before = requestRows().length;

  await new Promise((resolve) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port: state.proxyPort,
        method: 'POST',
        path: '/v1/messages',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(REQUEST_BODY),
          'x-api-key': 'sk-test-123456',
          'x-test-case': 'abort',
        },
      },
      (response) => {
        response.once('data', () => {
          // 收到第一片就掐断，模拟客户端 abort。
          request.destroy();
          resolve();
        });
      },
    );
    request.on('error', () => resolve());
    request.end(REQUEST_BODY);
  });

  const rows = await waitForRows(before + 1);
  const row = rows[rows.length - 1];
  assert.equal(row.kind, 'request');
  assert.equal(row.usage.inputTokens, 7, '中断前已解析的 input 必须入账');
  assert.equal(row.points, promptsCoefficient(row.model, row.isPeak).value);
  // 中断后 pending 必须归零，不能卡在「进行中」
  assert.equal(state.proxy.getStatus().pendingRequests, 0);
});

test('集成5：端口被占用时 state=error + EADDRINUSE，端口不漂移、进程不崩', async () => {
  const squatter = http.createServer((_req, res) => res.end('occupied'));
  const port = await freePort();
  await new Promise((resolve) => squatter.listen(port, '127.0.0.1', resolve));

  const conflictProxy = new ProxyServer(makeDeps(port, state.upstreamBase));
  const status = await conflictProxy.start();
  assert.equal(status.state, 'error');
  assert.equal(status.errorCode, 'EADDRINUSE');
  assert.equal(status.port, port, '端口必须保持用户设定值，绝不随机换端口');
  assert.match(status.errorMessage, /占用/);
  assert.match(status.errorMessage, /改端口|释放/);

  // 失败后仍是可重试对象：停掉占用者再 start 即可恢复监听
  await new Promise((resolve) => squatter.close(resolve));
  const recovered = await conflictProxy.start();
  assert.equal(recovered.state, 'listening');
  await conflictProxy.stop();
});
