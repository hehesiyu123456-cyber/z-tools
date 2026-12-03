import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as http from 'node:http';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';

const require = createRequire(import.meta.url);
const { ProxyServer, routeRequest } = require('../dist-main/main/services/proxyServer.js');
const { createDefaultBillingConfig } = require('../dist-main/shared/billing.js');

const ANTHROPIC_BASE = 'https://open.bigmodel.cn/api/anthropic';
const CODING_BASE = 'https://open.bigmodel.cn/api/coding/paas/v4';

function makeSettings(overrides = {}) {
  return {
    tier: 'Max',
    carpoolSize: 2,
    refreshIntervalMs: 300_000,
    defaultCapPct: 1,
    autoLaunch: false,
    authScheme: 'raw',
    proxyEnabled: true,
    proxyPort: 45217,
    proxyUpstream: 'auto',
    proxyUpstreamCustom: '',
    billing: createDefaultBillingConfig(),
    update: { githubBase: '', selfHostedBase: 'https://flamehalberd.top/updates/', order: ['github', 'selfhosted'] },
    autoRewritePortOnAdopt: true,
    ...overrides,
  };
}

/* ---------------- 纯函数：路由表 ---------------- */

test('routeRequest：auto 按协议族选端点，coding 剥掉开头的 /v1', () => {
  const auto = makeSettings();

  assert.deepEqual(routeRequest(auto, '/v1/messages'), {
    baseUrl: ANTHROPIC_BASE,
    kind: 'anthropic',
    forwardPath: '/v1/messages',
  });
  assert.deepEqual(routeRequest(auto, '/v1/chat/completions'), {
    baseUrl: CODING_BASE,
    kind: 'coding',
    forwardPath: '/chat/completions',
  });
  assert.deepEqual(routeRequest(auto, '/chat/completions'), {
    baseUrl: CODING_BASE,
    kind: 'coding',
    forwardPath: '/chat/completions',
  });
  assert.deepEqual(routeRequest(auto, '/responses'), {
    baseUrl: CODING_BASE,
    kind: 'coding',
    forwardPath: '/responses',
  });
  assert.deepEqual(routeRequest(auto, '/v1/embeddings'), {
    baseUrl: CODING_BASE,
    kind: 'coding',
    forwardPath: '/embeddings',
  });
  // 连续 /v1 也只会被剥干净
  assert.equal(routeRequest(auto, '/v1/v1/models').forwardPath, '/models');
  assert.equal(routeRequest(auto, '/v1').forwardPath, '/');

  // 显式 anthropic / coding / custom 保持各自语义
  assert.equal(routeRequest(makeSettings({ proxyUpstream: 'anthropic' }), '/chat/completions').kind, 'anthropic');
  assert.equal(routeRequest(makeSettings({ proxyUpstream: 'coding' }), '/v1/messages').forwardPath, '/messages');
  const custom = routeRequest(
    makeSettings({ proxyUpstream: 'custom', proxyUpstreamCustom: 'https://custom.example.com/base/' }),
    '/v1/chat/completions',
  );
  assert.equal(custom.kind, 'custom');
  assert.equal(custom.baseUrl, 'https://custom.example.com/base/');
  assert.equal(custom.forwardPath, '/v1/chat/completions', 'custom 路径原样透传');
});

/* ---------------- 集成：注入假上游客户端，记录真实转发参数 ---------------- */

function okSse(payload) {
  return {
    statusCode: 200,
    headers: { 'content-type': 'text/event-stream' },
    stream: Readable.from([Buffer.from(payload, 'utf8')]),
  };
}

function errorJson(status, message) {
  return {
    statusCode: status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    stream: Readable.from([Buffer.from(JSON.stringify({ error: { message } }), 'utf8')]),
  };
}

function makeStubClient() {
  return {
    calls: [],
    handler: null,
    request(options) {
      this.calls.push({
        baseUrl: options.baseUrl,
        path: options.path,
        method: options.method,
        headers: options.headers,
        body: options.body.toString('utf8'),
      });
      const callIndex = this.calls.length;
      return Promise.resolve(this.handler(options, callIndex));
    },
  };
}

const state = {
  proxy: null,
  port: 0,
  settings: null,
  client: null,
};

function makeDeps(settings, upstreamClient) {
  return {
    configStore: { get: () => ({ ...settings }), patch: () => {} },
    keyVault: { fingerprintOf: () => 'fp', findByFingerprint: () => null },
    ledgerStore: { appendRequest: () => {} },
    billing: {
      compute: (usage, model) => ({
        model: model ?? 'unknown',
        isPeak: false,
        mode: 'points',
        points: 0,
        usage,
        breakdown: { inputPoints: 0, cachedPoints: 0, outputPoints: 0 },
        coefficientSource: 'default',
      }),
    },
    upstreamClient,
    windowManager: { send: () => {} },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  };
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

function send(path, body) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port: state.port,
        method: 'POST',
        path,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          'x-api-key': 'sk-test-123456',
        },
      },
      (response) => {
        const received = [];
        response.on('data', (chunk) => received.push(chunk));
        response.on('end', () => {
          resolve({ statusCode: response.statusCode, body: Buffer.concat(received).toString('utf8') });
        });
        response.on('error', reject);
      },
    );
    request.setTimeout(5000, () => request.destroy(new Error('代理请求超时')));
    request.on('error', reject);
    request.end(payload);
  });
}

const CHAT_BODY = {
  model: 'glm-5.2',
  stream: true,
  messages: [{ role: 'user', content: 'ping' }],
};

before(async () => {
  state.port = await freePort();
  state.settings = makeSettings({ proxyPort: state.port });
  state.client = makeStubClient();
  state.proxy = new ProxyServer(makeDeps(state.settings, state.client));
  const status = await state.proxy.start();
  assert.equal(status.state, 'listening');
});

after(async () => {
  if (state.proxy) await state.proxy.stop();
});

test('auto：POST /v1/messages 打到 Anthropic 端点且路径不变', async () => {
  state.client.calls.length = 0;
  state.client.handler = () =>
    okSse('event: message_delta\ndata: {"type":"message_delta","usage":{"input_tokens":3,"output_tokens":4}}\n\n');

  const response = await send('/v1/messages', { model: 'glm-5.2', stream: true, messages: [] });
  assert.equal(response.statusCode, 200);
  assert.equal(state.client.calls.length, 1);
  assert.equal(state.client.calls[0].baseUrl, ANTHROPIC_BASE);
  assert.equal(state.client.calls[0].path, '/v1/messages');
});

test('auto：POST /v1/chat/completions 打到 coding 端点且路径剥成 /chat/completions', async () => {
  state.client.calls.length = 0;
  state.client.handler = () => okSse('data: {"usage":{"prompt_tokens":5,"completion_tokens":6}}\n\n');

  const response = await send('/v1/chat/completions', CHAT_BODY);
  assert.equal(response.statusCode, 200);
  assert.equal(state.client.calls[0].baseUrl, CODING_BASE);
  assert.equal(state.client.calls[0].path, '/chat/completions');
});

test('auto：POST /chat/completions 同样命中 coding，且不会重复剥前缀', async () => {
  state.client.calls.length = 0;
  state.client.handler = () => okSse('data: {"usage":{"prompt_tokens":1,"completion_tokens":2}}\n\n');

  const response = await send('/chat/completions', {
    model: 'glm-5.2',
    messages: [{ role: 'user', content: 'ping' }],
  });
  assert.equal(response.statusCode, 200);
  assert.equal(state.client.calls[0].baseUrl, CODING_BASE);
  assert.equal(state.client.calls[0].path, '/chat/completions');
});

test('POST /responses 在 auto 下不被白名单拦下', async () => {
  state.client.calls.length = 0;
  state.client.handler = () => okSse('data: {"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n');

  const response = await send('/responses', { model: 'glm-5.2', input: 'ping' });
  assert.notEqual(response.statusCode, 404, `不应是 404：${response.body}`);
  assert.ok(!response.body.includes('路径不在代理白名单内'));
  assert.equal(state.client.calls[0].baseUrl, CODING_BASE);
  assert.equal(state.client.calls[0].path, '/responses');
});

test('流式 coding 请求被注入 stream_options.include_usage，并同步修正 content-length', async () => {
  state.client.calls.length = 0;
  state.client.handler = () => okSse('data: {"usage":{"prompt_tokens":8,"completion_tokens":9}}\n\n');

  const response = await send('/v1/chat/completions', { ...CHAT_BODY, stream_options: undefined });
  assert.equal(response.statusCode, 200);
  assert.equal(state.client.calls.length, 1);

  const call = state.client.calls[0];
  const forwarded = JSON.parse(call.body);
  assert.deepEqual(forwarded.stream_options, { include_usage: true });
  assert.equal(forwarded.stream, true);
  assert.equal(forwarded.model, 'glm-5.2', '其余字段必须原样保留');
  assert.equal(
    String(call.headers['content-length']),
    String(Buffer.byteLength(call.body, 'utf8')),
    'content-length 必须等于实际转发的 body 长度',
  );
});

test('客户端自带 stream_options 时不注入也不改长度', async () => {
  state.client.calls.length = 0;
  state.client.handler = () => okSse('data: {"usage":{"prompt_tokens":2,"completion_tokens":3}}\n\n');

  const body = { ...CHAT_BODY, stream_options: { include_usage: false } };
  const response = await send('/v1/chat/completions', body);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(state.client.calls[0].body).stream_options, { include_usage: false });
  assert.equal(
    String(state.client.calls[0].headers['content-length']),
    String(Buffer.byteLength(state.client.calls[0].body, 'utf8')),
  );
});

test('上游 400 提到 stream_options 时用原始 body 重发一次并成功', async () => {
  state.client.calls.length = 0;
  state.client.handler = (_options, index) =>
    index === 1
      ? errorJson(400, 'unknown field: stream_options is not supported')
      : okSse('data: {"usage":{"prompt_tokens":4,"completion_tokens":5}}\n\n');

  const response = await send('/v1/chat/completions', CHAT_BODY);
  assert.equal(response.statusCode, 200, `重发后应成功，实际 ${response.statusCode}`);
  assert.equal(state.client.calls.length, 2, '应重发一次');

  const retried = JSON.parse(state.client.calls[1].body);
  assert.equal(retried.stream_options, undefined, '重发必须用未注入的原始 body');
  assert.equal(
    String(state.client.calls[1].headers['content-length']),
    String(Buffer.byteLength(state.client.calls[1].body, 'utf8')),
  );
});

test('上游 400 与 stream_options 无关时原样回传错误体，不重发', async () => {
  state.client.calls.length = 0;
  state.client.handler = () => errorJson(400, 'invalid api key');

  const response = await send('/v1/chat/completions', CHAT_BODY);
  assert.equal(response.statusCode, 400);
  assert.equal(state.client.calls.length, 1, '不该重发');
  assert.match(response.body, /invalid api key/);
});
