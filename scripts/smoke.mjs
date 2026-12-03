import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { statSync } from 'node:fs';

const require = createRequire(import.meta.url);
const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const version = packageJson.version;
const distDir = path.join(desktopDir, 'dist');
const exePath = path.join(distDir, `Z-tools-Setup-${version}.exe`);
const ymlPath = path.join(distDir, 'latest.yml');
const blockmapPath = `${exePath}.blockmap`;

const failures = [];
const notes = [];

function check(condition, message) {
  if (condition) {
    notes.push(`PASS ${message}`);
  } else {
    failures.push(`FAIL ${message}`);
  }
}

/* ---------------- 包体与更新产物 ---------------- */

check(existsSync(exePath), `安装包存在：${path.basename(exePath)}`);
if (existsSync(exePath)) {
  const size = statSync(exePath).size;
  check(size > 50 * 1024 * 1024, `安装包体积 ${(size / 1024 / 1024).toFixed(1)} MB > 50 MB`);
  check(size <= 150 * 1024 * 1024, `安装包体积 ${(size / 1024 / 1024).toFixed(1)} MB ≤ 150 MB`);
}

check(existsSync(ymlPath), 'latest.yml 已生成');
check(existsSync(blockmapPath), 'blockmap 已生成（增量更新可用）');

if (existsSync(ymlPath) && existsSync(exePath)) {
  const yml = readFileSync(ymlPath, 'utf8');
  const ymlVersion = yml.match(/^version:\s*["']?([^\s"']+)/m)?.[1] ?? '';
  const ymlSize = Number(yml.match(/^\s*size:\s*(\d+)/m)?.[1] ?? 0);
  const ymlSha = yml.match(/^sha512:\s*["']?([A-Za-z0-9+/=]+)/m)?.[1] ?? '';
  const actualSize = statSync(exePath).size;
  const actualSha = createHash('sha512').update(readFileSync(exePath)).digest('base64');

  check(ymlVersion === version, `latest.yml 版本 ${ymlVersion} 与 package.json ${version} 一致`);
  check(ymlSize === actualSize, `latest.yml size ${ymlSize} 与实际文件 ${actualSize} 一致`);
  check(ymlSha === actualSha, 'latest.yml sha512 与实际文件哈希一致');
}

const builderConfig = readFileSync(path.join(desktopDir, 'electron-builder.yml'), 'utf8');
check(builderConfig.includes('https://flamehalberd.top/updates/'), '构建配置为 443 /updates/ 更新源');

/* ---------------- 零新增依赖 ---------------- */

const EXPECTED_DEPS = [
  '@emotion/react',
  '@emotion/styled',
  '@mui/icons-material',
  '@mui/material',
  'dayjs',
  'echarts',
  'echarts-for-react',
  'electron-updater',
  'react',
  'react-dom',
  'zustand',
];
const actualDeps = Object.keys(packageJson.dependencies ?? {}).sort();
check(
  JSON.stringify(actualDeps) === JSON.stringify([...EXPECTED_DEPS].sort()),
  `运行时依赖未新增（当前 ${actualDeps.length} 个）`,
);

/* ---------------- 代理 + 账本冒烟（真 loopback） ---------------- */

const SSE_BODY = [
  'event: message_start',
  'data: {"type":"message_start","message":{"model":"glm-4.5-air","usage":{"input_tokens":0,"output_tokens":0}}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":16,"output_tokens":11,"cache_read_input_tokens":0}}',
  '',
  '',
].join('\n');

function listenAny(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(() => resolve());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

function postThroughProxy(port, body) {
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
          'x-api-key': 'sk-smoke-123456',
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolve({ statusCode: response.statusCode, body: Buffer.concat(chunks) }),
        );
      },
    );
    request.setTimeout(5000, () => request.destroy(new Error('冒烟请求超时')));
    request.on('error', reject);
    request.end(body);
  });
}

async function proxySmoke() {
  let ProxyServer;
  let UpstreamClient;
  let BillingEngine;
  let LedgerStore;
  let createDefaultBillingConfig;
  try {
    ({ ProxyServer } = require('../dist-main/main/services/proxyServer.js'));
    ({ UpstreamClient } = require('../dist-main/main/services/upstreamClient.js'));
    ({ BillingEngine } = require('../dist-main/main/services/billingEngine.js'));
    ({ LedgerStore } = require('../dist-main/main/services/ledgerStore.js'));
    ({ createDefaultBillingConfig } = require('../dist-main/shared/billing.js'));
  } catch (error) {
    check(false, `dist-main 未编译，无法冒烟代理（先 npm run compile）：${error.message}`);
    return;
  }

  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'ztools-smoke-'));
  const ledgerPath = path.join(tempDir, 'ledger.ndjson');
  const ledger = new LedgerStore(ledgerPath);
  const upstream = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const middle = Math.ceil(SSE_BODY.length / 2);
      response.write(SSE_BODY.slice(0, middle));
      setTimeout(() => {
        if (response.destroyed) return;
        response.write(SSE_BODY.slice(middle));
        response.end();
      }, 10);
    });
  });
  let proxy = null;
  let conflict = null;
  try {
    const upstreamPort = await listenAny(upstream);
    const upstreamBase = `http://127.0.0.1:${upstreamPort}`;
    const settings = {
      proxyPort: 0,
      proxyUpstream: 'custom',
      proxyUpstreamCustom: upstreamBase,
      billing: createDefaultBillingConfig(),
    };
    const deps = (port) => {
      const local = { ...settings, proxyPort: port };
      return {
        configStore: {
          get: () => ({ ...local, billing: { ...local.billing, overrides: {} } }),
          patch: () => undefined,
        },
        keyVault: { fingerprintOf: () => 'fp', findByFingerprint: () => ({ id: 'smoke-provider' }) },
        ledgerStore: ledger,
        billing: new BillingEngine(),
        upstreamClient: new UpstreamClient(),
        windowManager: { send: () => undefined },
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      };
    };

    const probe = http.createServer(() => undefined);
    const proxyPort = await listenAny(probe);
    await closeServer(probe);

    proxy = new ProxyServer(deps(proxyPort));
    const status = await proxy.start();
    check(status.state === 'listening', `代理冒烟：127.0.0.1:${proxyPort} 已监听`);

    if (status.state === 'listening') {
      const response = await postThroughProxy(proxyPort, JSON.stringify({ model: 'glm-4.5-air', stream: true }));
      check(response.statusCode === 200, `代理冒烟：上游 200 原样透传（实际 ${response.statusCode}）`);
      check(
        response.body.equals(Buffer.from(SSE_BODY, 'utf8')),
        '代理冒烟：SSE 字节流与上游完全一致（tee 未破坏流）',
      );

      const deadline = Date.now() + 3000;
      let rows = [];
      while (Date.now() < deadline && rows.length === 0) {
        rows = ledger.query({ providerId: 'smoke-provider' });
        if (rows.length === 0) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      check(rows.length === 1, `代理冒烟：账本新增 1 条 kind=request 行（实际 ${rows.length}）`);
      if (rows.length === 1) {
        const row = rows[0];
        check(row.kind === 'request', '代理冒烟：账本行 kind=request');
        check(row.usage?.inputTokens === 16 && row.usage?.outputTokens === 11, '代理冒烟：usage 解析 16/11');
        check(typeof row.points === 'number' && row.points > 0, `代理冒烟：points=${row.points} > 0`);
      }

      conflict = new ProxyServer(deps(proxyPort));
      const conflictStatus = await conflict.start();
      check(
        conflictStatus.state === 'error' && conflictStatus.errorCode === 'EADDRINUSE',
        '代理冒烟：端口占用 → state=error / EADDRINUSE（不随机换端口）',
      );
      check(conflictStatus.port === proxyPort, '代理冒烟：端口保持用户设定值，未漂移');
    }

    if (existsSync(ledgerPath)) {
      const lines = readFileSync(ledgerPath, 'utf8').split('\n').filter((line) => line.trim());
      const allV2 = lines.every((line) => {
        try {
          const parsed = JSON.parse(line);
          return parsed.schemaVersion === 2 && typeof parsed.kind === 'string';
        } catch {
          return false;
        }
      });
      check(lines.length > 0 && allV2, `账本冒烟：${lines.length} 行全部 schemaVersion=2 且带 kind`);
    }
  } catch (error) {
    check(false, `代理冒烟异常：${error.message}`);
  } finally {
    if (conflict) await conflict.stop();
    if (proxy) await proxy.stop();
    await closeServer(upstream);
    rmSync(tempDir, { recursive: true, force: true });
  }
}

await proxySmoke();

for (const note of notes) console.log(note);
for (const failure of failures) console.error(failure);
if (failures.length > 0) {
  console.error(`\n冒烟检查未通过：${failures.length} 项失败`);
  process.exit(1);
}
console.log('\n冒烟检查通过：安装包/更新产物一致，依赖未新增，代理与账本端到端可用。');
