#!/usr/bin/env node
/**
 * 号主通知写入脚本：往仓库根 notices.json 里追加一条公告。
 *
 * 用法：
 *   node scripts/publish-notice.mjs --title "今晚 23:00 维护" --body "预计 30 分钟，期间额度查询可能失败。" --level warning --days 3
 *
 * 参数：
 *   --title  <string>  必填，≤60 字
 *   --body   <string>  必填，≤500 字
 *   --level  <string>  info | warning | critical，默认 info
 *   --days   <number>  有效天数，默认 14；0 表示永不过期
 *   --file   <path>    目标文件，默认 <仓库根>/notices.json
 *
 * 约束：只改 notices.json，不碰 dist/ 与 release/，不调用任何网络 API。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_TITLE = 60;
const MAX_BODY = 500;
const LEVELS = ['info', 'warning', 'critical'];

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
/** 默认写入仓库根 notices.json（与 GitHub raw / 自建站同一份文件）。 */
const defaultFile = path.resolve(scriptDir, '..', 'notices.json');

function die(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    const equalAt = token.indexOf('=');
    if (equalAt > -1) {
      args[token.slice(2, equalAt)] = token.slice(equalAt + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = '';
    } else {
      args[key] = next;
      index += 1;
    }
  }
  return args;
}

function pad(value) {
  return String(value).padStart(2, '0');
}

/** notice-<yyyymmddHHMMSS>（本地时间，便于号主肉眼核对）。 */
function makeId(date) {
  return (
    'notice-' +
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function uniqueId(baseId, notices) {
  const used = new Set(notices.map((item) => item && item.id));
  if (!used.has(baseId)) return baseId;
  let suffix = 2;
  while (used.has(`${baseId}-${suffix}`)) suffix += 1;
  return `${baseId}-${suffix}`;
}

function loadFile(filePath) {
  if (!existsSync(filePath)) return { schemaVersion: 1, notices: [] };
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    die(`读取失败：${filePath}（${String(error && error.message ? error.message : error)}）`);
  }
  if (!raw.trim()) return { schemaVersion: 1, notices: [] };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    die(`notices.json 不是合法 JSON，先修好再写入：${String(error && error.message ? error.message : error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    die('notices.json 顶层必须是对象：{"schemaVersion":1,"notices":[]}');
  }
  const notices = Array.isArray(parsed.notices) ? parsed.notices : [];
  return { schemaVersion: Number(parsed.schemaVersion) || 1, notices };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help !== undefined) {
    console.log('用法：node scripts/publish-notice.mjs --title "标题" --body "正文" [--level info|warning|critical] [--days 14]');
    return;
  }

  const title = String(args.title || '').trim();
  const body = String(args.body || '').trim();
  const level = String(args.level || 'info').trim() || 'info';

  if (!title) die('缺少 --title');
  if (title.length > MAX_TITLE) die(`--title 超过 ${MAX_TITLE} 字（当前 ${title.length} 字）`);
  if (!body) die('缺少 --body');
  if (body.length > MAX_BODY) die(`--body 超过 ${MAX_BODY} 字（当前 ${body.length} 字）`);
  if (!LEVELS.includes(level)) die(`--level 只能是 ${LEVELS.join(' / ')}`);

  const daysRaw = args.days === undefined ? '14' : String(args.days).trim();
  const days = Number(daysRaw);
  if (!Number.isFinite(days) || days < 0 || days > 3650) die('--days 需为 0（永不过期）到 3650 之间的数字');

  const filePath = args.file ? path.resolve(process.cwd(), args.file) : defaultFile;
  const store = loadFile(filePath);

  const now = new Date();
  const notice = {
    id: uniqueId(makeId(now), store.notices),
    level,
    title,
    body,
    publishedAt: now.toISOString(),
    enabled: true,
    dismissible: true,
  };
  if (days > 0) {
    notice.expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
  }

  const next = { schemaVersion: store.schemaVersion || 1, notices: [notice, ...store.notices] };
  writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');

  const relative = path.relative(process.cwd(), filePath).replace(/\\/g, '/');
  console.log(`✓ 已写入 ${relative}`);
  console.log(`  id       ${notice.id}`);
  console.log(`  level    ${notice.level}`);
  console.log(`  title    ${notice.title}`);
  console.log(`  expires  ${notice.expiresAt ?? '永不过期'}`);
  console.log(`  共 ${next.notices.length} 条（客户端按 publishedAt 倒序展示，最多 5 条）`);
  console.log('');
  console.log('提交并生效（客户端 60 分钟内自动拉到）：');
  console.log(`  git add ${relative}`);
  console.log(`  git commit -m "notice: ${title.replace(/"/g, "'")}"`);
  console.log('  git push');
}

main();
