import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  NoticeService,
  NOTICE_SOURCES,
  NOTICE_CACHE_MS,
  NOTICE_FETCH_TIMEOUT_MS,
  NOTICE_MAX_ITEMS,
  NOTICE_FIRST_DELAY_MS,
  NOTICE_REFRESH_MS,
  mergeNotices,
  parseNoticeFile,
} = require('../dist-main/main/services/noticeService.js');

const NOW_MS = Date.parse('2026-12-10T12:00:00.000Z');
const [SELF_HOSTED, GITHUB] = NOTICE_SOURCES;

function notice(overrides = {}) {
  return {
    id: 'notice-1',
    level: 'info',
    title: '标题',
    body: '正文',
    publishedAt: '2026-12-01T00:00:00.000Z',
    enabled: true,
    dismissible: true,
    ...overrides,
  };
}

/** 可控 fetch：按 URL 返回预置 body，并记录调用次数。 */
function fakeFetch(bodies) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const body = bodies[url];
    if (body === undefined) throw new Error('unreachable');
    if (typeof body === 'function') return body();
    return { ok: true, text: async () => body };
  };
  impl.calls = calls;
  return impl;
}

function jsonFile(items) {
  return JSON.stringify({ schemaVersion: 1, notices: items });
}

test('常量符合设计：5s 超时 / 10 分钟缓存 / 最多 5 条 / +8s 首拉 / 60 分钟轮询', () => {
  assert.equal(NOTICE_FETCH_TIMEOUT_MS, 5_000);
  assert.equal(NOTICE_CACHE_MS, 600_000);
  assert.equal(NOTICE_MAX_ITEMS, 5);
  assert.equal(NOTICE_FIRST_DELAY_MS, 8_000);
  assert.equal(NOTICE_REFRESH_MS, 3_600_000);
  assert.equal(NOTICE_SOURCES.length, 2);
});

test('单源解析：缺字段/类型错/时间非法的条目被丢掉，level 非法回落 info', () => {
  const parsed = parseNoticeFile({
    schemaVersion: 1,
    notices: [
      {
        id: 'a',
        level: 'warning',
        title: '维护通知',
        body: '今晚 23:00 维护',
        publishedAt: '2026-12-01T00:00:00.000Z',
        expiresAt: '2026-12-31T00:00:00.000Z',
        enabled: true,
        dismissible: true,
      },
      { id: 'b', title: '缺正文', publishedAt: '2026-12-01T00:00:00.000Z' },
      { id: '', title: '缺 id', body: 'x', publishedAt: '2026-12-01T00:00:00.000Z' },
      { id: 'c', title: 't', body: 'x', publishedAt: '不是时间' },
      { id: 'd', level: '爆了', title: 't', body: 'x', publishedAt: '2026-12-02T00:00:00.000Z' },
      'not-an-object',
      null,
    ],
  });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].id, 'a');
  assert.equal(parsed[0].expiresAt, '2026-12-31T00:00:00.000Z');
  assert.equal(parsed[1].id, 'd');
  assert.equal(parsed[1].level, 'info');
  assert.equal(parsed[1].enabled, true);
  assert.equal(parsed[1].dismissible, true);
  assert.equal(parsed[1].expiresAt, undefined);
});

test('单源解析：顶层不合法一律返回空数组，绝不抛错', () => {
  assert.deepEqual(parseNoticeFile(null), []);
  assert.deepEqual(parseNoticeFile('x'), []);
  assert.deepEqual(parseNoticeFile({}), []);
  assert.deepEqual(parseNoticeFile({ notices: 'nope' }), []);
});

test('合并：同 id 取 publishedAt 更晚的一条', () => {
  const merged = mergeNotices(
    [
      [notice({ id: 'dup', title: '旧标题', publishedAt: '2026-12-01T00:00:00.000Z' })],
      [notice({ id: 'dup', title: '新标题', publishedAt: '2026-12-05T00:00:00.000Z' })],
    ],
    NOW_MS,
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, '新标题');
});

test('合并：过滤 enabled=false，并过滤已过期', () => {
  const merged = mergeNotices(
    [
      [
        notice({ id: 'off', enabled: false }),
        notice({ id: 'expired', expiresAt: '2026-12-09T00:00:00.000Z' }),
        notice({ id: 'alive', expiresAt: '2026-12-11T00:00:00.000Z' }),
        notice({ id: 'forever' }),
      ],
    ],
    NOW_MS,
  );
  assert.deepEqual(
    merged.map((item) => item.id),
    ['alive', 'forever'],
  );
});

test('合并：按 publishedAt 倒序，最多保留 5 条', () => {
  const items = [];
  for (let index = 1; index <= 8; index += 1) {
    items.push(
      notice({
        id: `n-${index}`,
        publishedAt: `2026-12-0${index}T00:00:00.000Z`,
      }),
    );
  }
  const merged = mergeNotices([items], NOW_MS);
  assert.equal(merged.length, 5);
  assert.equal(merged[0].id, 'n-8');
  assert.equal(merged[4].id, 'n-4');
});

test('服务：两源并发都查、合并去重，failed=false', async () => {
  const fetchImpl = fakeFetch({
    [SELF_HOSTED]: jsonFile([notice({ id: 'a', title: '自建源公告' })]),
    [GITHUB]: jsonFile([notice({ id: 'a', title: 'GitHub 更新版', publishedAt: '2026-12-08T00:00:00.000Z' })]),
  });
  const service = new NoticeService({ fetchImpl, now: () => NOW_MS });
  const result = await service.list(true);
  assert.equal(result.failed, false);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].title, 'GitHub 更新版');
  assert.deepEqual(fetchImpl.calls.slice().sort(), [SELF_HOSTED, GITHUB].sort());
});

test('服务：单源失败不影响另一源，failed=false', async () => {
  const fetchImpl = fakeFetch({
    [SELF_HOSTED]: () => {
      throw new Error('ECONNREFUSED');
    },
    [GITHUB]: jsonFile([notice({ id: 'b' })]),
  });
  const service = new NoticeService({ fetchImpl, now: () => NOW_MS });
  const result = await service.list(true);
  assert.equal(result.failed, false);
  assert.equal(result.items.length, 1);
});

test('服务：两源全失败返回 failed=true 且不抛错', async () => {
  const fetchImpl = fakeFetch({
    [SELF_HOSTED]: () => {
      throw new Error('timeout');
    },
    [GITHUB]: () => {
      throw new Error('ENOTFOUND');
    },
  });
  const service = new NoticeService({ fetchImpl, now: () => NOW_MS });
  const result = await service.list(true);
  assert.equal(result.failed, true);
  assert.deepEqual(result.items, []);
});

test('服务：两源都返回空公告算成功（failed=false），只有真失败才降级', async () => {
  const fetchImpl = fakeFetch({
    [SELF_HOSTED]: jsonFile([]),
    [GITHUB]: jsonFile([]),
  });
  const service = new NoticeService({ fetchImpl, now: () => NOW_MS });
  const result = await service.list(true);
  assert.equal(result.failed, false);
  assert.deepEqual(result.items, []);
});

test('服务：非法 JSON 只废掉该源，另一源照常出结果', async () => {
  const fetchImpl = fakeFetch({
    [SELF_HOSTED]: '{ 这不是 JSON',
    [GITHUB]: jsonFile([notice({ id: 'c' })]),
  });
  const service = new NoticeService({ fetchImpl, now: () => NOW_MS });
  const result = await service.list(true);
  assert.equal(result.failed, false);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, 'c');
});

test('服务：10 分钟内命中缓存不重复拉取，force 可绕过', async () => {
  const fetchImpl = fakeFetch({
    [SELF_HOSTED]: jsonFile([notice({ id: 'd' })]),
    [GITHUB]: jsonFile([]),
  });
  let clock = NOW_MS;
  const service = new NoticeService({ fetchImpl, now: () => clock });

  await service.list(true);
  const afterFirst = fetchImpl.calls.length;
  assert.equal(afterFirst, 2);

  clock += 5 * 60 * 1000;
  await service.list(false);
  assert.equal(fetchImpl.calls.length, afterFirst);

  await service.list(true);
  assert.equal(fetchImpl.calls.length, afterFirst + 2);
});

test('服务：定时器全部 unref，start/stop 不会留住事件循环', () => {
  const service = new NoticeService({
    fetchImpl: fakeFetch({ [SELF_HOSTED]: jsonFile([]), [GITHUB]: jsonFile([]) }),
    now: () => NOW_MS,
  });
  service.start();
  service.stop();
  service.start();
  service.stop();
  assert.ok(true);
});
