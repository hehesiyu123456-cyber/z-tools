#!/usr/bin/env node
/**
 * Z-tools 一键发版编排器
 *
 *   打新版本 → 构建 → 校验产物 → 本地打标签 → GitHub Release → 自建源上传 → 打印摘要
 *
 * 用法：
 *   node scripts/release.mjs --bump patch|minor|major
 *   node scripts/release.mjs --version 1.2.3
 *   node scripts/release.mjs --bump patch --dry-run
 *
 * 设计要点：
 * - `package.json` 的 version 是唯一版本源（脚本会把 electron-builder.yml 里残留的
 *   同名 `version:` 行删掉，避免两处版本号打架）
 * - 产物校验完全复用 `scripts/publish-update.mjs`（sha512/size 比对），本脚本不再重算
 * - GitHub 侧复用 `scripts/publish_github.py --json`，只看它 stdout 的 JSON 摘要
 * - 自建源上传走 `scripts/sftp_upload.py`（缺 UPDATES_SSH_PASSWORD 时只警告不中断）
 * - 服务器目录属主不是发版账号，落地文件后仍需人工执行 deploy-all.sh 拷到 web 目录
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import { compareVersion, nextVersion, parseSemver } from './lib/version.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_JSON = path.join(REPO_ROOT, 'package.json');
const BUILDER_YML = path.join(REPO_ROOT, 'electron-builder.yml');
const DIST_DIR = path.join(REPO_ROOT, 'dist');
const GITHUB_ASSETS_DIR = path.join(REPO_ROOT, 'release', 'github');
const SELFHOSTED_DIR = path.join(REPO_ROOT, 'release', 'selfhosted');
const ELECTRON_EXE = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const SELFHOSTED_URL = 'https://flamehalberd.top/updates/';
/** 服务器中转目录：全部来自环境变量，公开源码里不留任何内网路径与账号 */
const SERVER_STAGING_DIR = (process.env.UPDATES_SSH_DEST ?? '').trim();
const STAGING_LABEL = SERVER_STAGING_DIR || '<服务器中转目录>';
const TOTAL_STEPS = 9;

const IS_WINDOWS = process.platform === 'win32';
/** Windows 上 npm 是 npm.cmd，Node 18+ 不允许无 shell 直接 spawn，故统一带 shell */
const NPM_BIN = IS_WINDOWS ? 'npm.cmd' : 'npm';

const USAGE = `
Z-tools 一键发版

用法：
  node scripts/release.mjs --bump patch|minor|major [选项]
  node scripts/release.mjs --version 1.2.3          [选项]

必选（二选一，互斥）：
  --bump <patch|minor|major>   按升位类型从当前版本推新版本
  --version <X.Y.Z>            直接指定新版本（必须大于当前版本）

选项：
  --notes <file>      Release 正文文件（缺省用 publish_github.py 内置模板）
  --dry-run           只打印计划：不写文件、不构建、不改 git、不联网
  --skip-build        跳过 npm run build:win（假定 dist/ 里已有本次产物）
  --skip-github       跳过 GitHub Release 一步（只做本地打包 + 自建源）
  --skip-upload       跳过自建源 SFTP 上传
  --no-git-push       只做本地 commit + tag，不 git push（发布仓由人工推）
  --yes               跳过交互确认（非 TTY 环境自动视为 yes）
  -h, --help          显示本帮助

环境变量：
  GITHUB_TOKEN            GitHub 发布所需（--skip-github 时可不设）
  UPDATES_SSH_PASSWORD    自建源 SFTP 密码（不设则跳过上传并提示）
  ZT_PYTHON               指定 python 解释器（默认自动探测 python/python3）
`.trim();

const args = process.argv.slice(2);

class UsageError extends Error {}

/** 打印失败原因并以非 0 退出 */
function die(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

function step(index, title) {
  console.log(`\n==> ${index}/${TOTAL_STEPS} ${title}`);
}

function info(message) {
  console.log(`    ${message}`);
}

/**
 * 解析 CLI 参数。
 *
 * @param {string[]} argv 进程参数（不含 node 与脚本名）
 * @returns {{bump: string, version: string, notes: string, dryRun: boolean, skipBuild: boolean,
 *   skipGithub: boolean, skipUpload: boolean, gitPush: boolean, yes: boolean, help: boolean}}
 * @throws {UsageError} 参数非法时抛出
 */
function parseArgs(argv) {
  const options = {
    bump: '',
    version: '',
    notes: '',
    dryRun: false,
    skipBuild: false,
    skipGithub: false,
    skipUpload: false,
    gitPush: true,
    yes: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const takeValue = (flag) => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new UsageError(`${flag} 需要一个参数值`);
      }
      i += 1;
      return value;
    };

    switch (token) {
      case '--bump':
        options.bump = takeValue('--bump');
        break;
      case '--version':
        options.version = takeValue('--version');
        break;
      case '--notes':
        options.notes = takeValue('--notes');
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--skip-build':
        options.skipBuild = true;
        break;
      case '--skip-github':
        options.skipGithub = true;
        break;
      case '--skip-upload':
        options.skipUpload = true;
        break;
      case '--no-git-push':
        options.gitPush = false;
        break;
      case '--yes':
      case '-y':
        options.yes = true;
        break;
      case '-h':
      case '--help':
        options.help = true;
        break;
      default:
        throw new UsageError(`未知参数：${token}`);
    }
  }

  if (options.help) return options;
  if (options.bump && options.version) {
    throw new UsageError('--bump 与 --version 只能二选一');
  }
  if (!options.bump && !options.version) {
    throw new UsageError('必须给出 --bump 或 --version（用 --help 查看用法）');
  }
  if (options.bump && !['patch', 'minor', 'major'].includes(options.bump)) {
    throw new UsageError(`--bump 只支持 patch / minor / major，收到：${options.bump}`);
  }
  return options;
}

/**
 * 同步执行子进程并捕获输出。
 *
 * @param {string} command 可执行文件
 * @param {string[]} commandArgs 参数列表
 * @param {{stdio?: import('node:child_process').StdioOptions, allowFail?: boolean, shell?: boolean}} [options]
 * @returns {import('node:child_process').SpawnSyncReturns<string>}
 */
function runCommand(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: options.stdio ?? ['ignore', 'pipe', 'pipe'],
    // 默认不走 shell：shell 会重新拆参数，git commit -m "chore(release): v1.0.1"
    // 这类带括号/冒号的参数会被 cmd.exe 二次解释。只有 npm.cmd 需要 shell（Windows 限制）。
    shell: options.shell ?? false,
  });
  if (result.error) {
    die(`无法执行 ${command}：${result.error.message}`);
  }
  if (!options.allowFail && result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
    die(`${command} ${commandArgs.join(' ')} 失败（退出码 ${result.status}）${detail ? `\n${detail}` : ''}`);
  }
  return result;
}

/** 读一条只读 git 命令的 stdout（失败即退出） */
function gitOutput(gitArgs) {
  return runCommand('git', gitArgs).stdout.trim();
}

/** 探测可用的 python 解释器，找不到返回空串 */
function resolvePython() {
  const candidates = [process.env.ZT_PYTHON, IS_WINDOWS ? 'python' : 'python3', 'python', 'python3'];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const probe = spawnSync(candidate, ['--version'], { cwd: REPO_ROOT, encoding: 'utf8' });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return '';
}

/** 读取当前 package.json 里的版本号 */
function readCurrentVersion() {
  const raw = readFileSync(PACKAGE_JSON, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    die(`package.json 不是合法 JSON：${error.message}`);
  }
  if (typeof parsed.version !== 'string') die('package.json 缺少 version 字段');
  parseSemver(parsed.version);
  return parsed.version;
}

/**
 * 按 CLI 选项算出目标版本号。
 *
 * @param {{bump: string, version: string}} options
 * @param {string} currentVersion
 * @returns {string}
 */
function resolveTargetVersion(options, currentVersion) {
  if (options.version) {
    try {
      parseSemver(options.version);
    } catch (error) {
      die(`--version 非法：${error.message}`);
    }
    const normalized = options.version.trim().replace(/^[vV]/, '');
    if (compareVersion(normalized, currentVersion) <= 0) {
      die(`--version ${normalized} 必须大于当前版本 ${currentVersion}（降级发版请手工处理）`);
    }
    return normalized;
  }
  return nextVersion(currentVersion, options.bump);
}

/**
 * 第 1 步：前置检查。全部是只读操作（git rev-parse / status / tag -l），dry-run 也安全。
 *
 * @param {string} tag 目标 tag（如 v1.0.1）
 */
function preflight(tag) {
  step(1, '前置检查');
  const branch = gitOutput(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== 'main') {
    die(`当前分支是 ${branch}，必须在 main 上发版`);
  }
  info(`当前分支：${branch}`);

  const dirty = gitOutput(['status', '--porcelain']);
  if (dirty) {
    const files = dirty.split('\n').filter(Boolean);
    console.error('✗ 工作区不干净，请先提交或还原以下文件：');
    for (const file of files) console.error(`    ${file}`);
    process.exit(1);
  }
  info('工作区干净');

  if (!existsSync(ELECTRON_EXE)) {
    die(`缺少 ${path.relative(REPO_ROOT, ELECTRON_EXE)}，请先执行 npm install`);
  }
  info('electron 运行时已就绪');

  const existingTag = gitOutput(['tag', '-l', tag]);
  if (existingTag) {
    die(`tag ${tag} 已存在，请换版本号或先删除该 tag`);
  }
  info(`tag ${tag} 未被占用`);
}

/**
 * 第 3 步之一：把 package.json 的 version 改掉，保持 2 空格缩进与原文件风格。
 *
 * @param {string} oldVersion 期望的旧版本（不一致说明文件被改过，拒绝继续）
 * @param {string} newVersion 新版本
 * @returns {string} 改写后的 JSON 文本
 */
function buildPackageJsonText(oldVersion, newVersion) {
  const raw = readFileSync(PACKAGE_JSON, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    die(`package.json 不是合法 JSON：${error.message}`);
  }
  if (parsed.version !== oldVersion) {
    die(`package.json 版本已漂移：期望 ${oldVersion}，实际 ${parsed.version}`);
  }
  parsed.version = newVersion;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/**
 * 第 3 步之二：删除 electron-builder.yml 里的 `version:` 行，让 package.json 成为唯一版本源。
 *
 * - 没有这一行：什么都不做（当前仓库就是这种状态）
 * - 有这一行且值等于旧版本：删掉
 * - 有这一行但值不等于旧版本：报错，避免误删别人的手工版本号
 *
 * @param {string} ymlText 原文件内容
 * @param {string} oldVersion 旧版本
 * @returns {{text: string, removed: boolean}}
 */
function stripBuilderVersionLine(ymlText, oldVersion) {
  const lines = ymlText.split(/\r?\n/);
  const index = lines.findIndex((line) => /^version\s*:/.test(line));
  if (index === -1) {
    return { text: ymlText, removed: false };
  }
  const rawValue = (lines[index].split(':')[1] ?? '').trim().replace(/^["']|["']$/g, '');
  if (rawValue !== oldVersion) {
    die(
      `electron-builder.yml 的 version: ${rawValue} 与 package.json 的 ${oldVersion} 不一致，` +
        '请人工确认后再发版（脚本不会替你猜）',
    );
  }
  lines.splice(index, 1);
  return { text: lines.join('\n'), removed: true };
}

/**
 * 列出目录内文件的大小与 sha256，给 dry-run 打印「将会上传什么」。
 *
 * @param {string} dir 目录
 * @returns {Array<{name: string, size: number, sha256: string}>}
 */
function describeArtifacts(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => path.join(dir, name))
    .filter((file) => statSync(file).isFile())
    .sort()
    .map((file) => ({
      name: path.basename(file),
      size: statSync(file).size,
      sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
    }));
}

function formatSize(bytes) {
  return `${bytes} B（${(bytes / 1048576).toFixed(1)} MB）`;
}

/**
 * 交互确认；非 TTY 或已给 --yes 时直接通过。
 *
 * @param {string} question 提示语
 * @param {boolean} assumeYes 是否自动 yes
 * @returns {Promise<boolean>}
 */
async function confirm(question, assumeYes) {
  if (assumeYes || !process.stdin.isTTY) {
    info('非交互环境，视为确认');
    return true;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise((resolve) => rl.question(question, resolve));
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/** 第 5 步：复用 publish-update.mjs 做 sha512/size 校验并暂存到 release/{github,selfhosted} */
function verifyAndStage() {
  step(5, '校验产物并暂存（npm run publish）');
  runCommand(NPM_BIN, ['run', 'publish'], { stdio: 'inherit', shell: IS_WINDOWS });
}

/** 第 7 步：调 publish_github.py --json，解析它 stdout 的一行 JSON */
function publishGithub(tag, notesFile) {
  step(7, '创建 GitHub Release 并上传资产');
  const python = resolvePython();
  if (!python) die('找不到 python 解释器，请安装 Python 3 或设置 ZT_PYTHON');

  const scriptArgs = ['scripts/publish_github.py', '--tag', tag, '--no-push', '--json'];
  if (notesFile) scriptArgs.push('--notes-file', notesFile);

  const result = runCommand(python, scriptArgs, { allowFail: true });
  if (result.stdout) process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
  if (result.stderr) process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
  if (result.status !== 0) {
    die(`GitHub 发布失败（退出码 ${result.status}），可修好后单独重跑：${python} ${scriptArgs.join(' ')}`);
  }

  const jsonLine = (result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{'))
    .pop();
  if (!jsonLine) die('未从 publish_github.py 拿到 JSON 摘要（是否忘了 --json？）');
  try {
    return JSON.parse(jsonLine);
  } catch (error) {
    die(`解析 publish_github.py 的 JSON 摘要失败：${error.message}`);
  }
  return {};
}

/** 第 8 步：自建源 SFTP 上传；缺密码或 --skip-upload 时只提示不中断 */
function uploadSelfHosted(files) {
  step(8, '上传自建源产物');
  const password = (process.env.UPDATES_SSH_PASSWORD ?? '').trim();
  if (!password || !SERVER_STAGING_DIR) {
    info('未设置 UPDATES_SSH_PASSWORD / UPDATES_SSH_DEST，跳过自建源上传（GitHub 源已可用）');
    return false;
  }
  const python = resolvePython();
  if (!python) {
    info('找不到 python 解释器，跳过自建源上传');
    return false;
  }
  if (files.length === 0) {
    info(`release${path.sep}selfhosted 下没有文件（第 5 步是否被跳过？），跳过自建源上传`);
    return false;
  }
  const result = runCommand(
    python,
    ['scripts/sftp_upload.py', '--files', ...files, '--dest', SERVER_STAGING_DIR],
    { allowFail: true },
  );
  if (result.stdout) process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
  if (result.stderr) process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
  if (result.status !== 0) {
    console.error(`!! 自建源上传失败（退出码 ${result.status}），请手工上传 release/selfhosted/ 下三个文件`);
    return false;
  }
  return true;
}

/** 取 release/selfhosted 下的实际文件列表（绝对路径，按名字排序，latest.yml 不在最前也无关） */
function listSelfHostedFiles() {
  if (!existsSync(SELFHOSTED_DIR)) return [];
  return readdirSync(SELFHOSTED_DIR)
    .map((name) => path.join(SELFHOSTED_DIR, name))
    .filter((file) => statSync(file).isFile())
    .sort();
}

/** dry-run：只打印计划，不产生任何副作用 */
function printDryRunPlan(options, currentVersion, newVersion, tag) {
  console.log('\n[dry-run] 以下为将要执行的动作，本模式不写文件、不构建、不改 git、不联网');

  step(2, '计算新版本');
  info(`当前版本 ${currentVersion} → 新版本 ${newVersion}${options.bump ? `（--bump ${options.bump}）` : '（--version）'}`);
  info(`目标 tag：${tag}`);

  step(3, '改写版本号文件');
  info(`package.json  version: ${currentVersion} → ${newVersion}`);
  const ymlText = readFileSync(BUILDER_YML, 'utf8');
  const stripped = /^version\s*:/m.test(ymlText)
    ? 'electron-builder.yml 存在的 version: 行将被删除'
    : 'electron-builder.yml 没有 version: 行，无需删除（已是唯一版本源）';
  info(stripped);

  step(4, '构建');
  info(options.skipBuild ? '--skip-build：跳过 npm run build:win' : 'npm run build:win（tsc + preload + vite + electron-builder --win --x64）');

  step(5, '校验产物并暂存');
  info(options.skipBuild ? 'npm run publish（校验已存在的 dist 产物：sha512/size 比对）' : 'npm run publish（sha512/size 校验后暂存到 release/github 与 release/selfhosted）');
  const distExe = path.join(DIST_DIR, `Z-tools-Setup-${newVersion}.exe`);
  info(`期望产物：${path.relative(REPO_ROOT, distExe).split(path.sep).join('/')}（当前${existsSync(distExe) ? '已存在' : '不存在，需构建'}）`);

  step(6, '本地提交打标签');
  info(`git add package.json electron-builder.yml`);
  info(`git commit -m "chore(release): ${tag}"`);
  info(`git tag -a ${tag} -m "Z-tools ${tag}"`);
  info(options.gitPush ? 'git push origin main --follow-tags' : '--no-git-push：跳过 git push（人工推送）');

  step(7, 'GitHub Release');
  if (options.skipGithub) {
    info('--skip-github：跳过');
  } else {
    const notesPart = options.notes ? ['--notes-file', options.notes] : [];
    info(`${resolvePython() || 'python'} scripts/publish_github.py --tag ${tag} --no-push --json ${notesPart.join(' ')}`.trim());
    info(`GITHUB_TOKEN ${process.env.GITHUB_TOKEN || process.env.GH_TOKEN ? '已设置' : '未设置（该步会失败，可用 --skip-github 绕过）'}`);
  }

  step(8, '自建源上传');
  if (options.skipUpload) {
    info('--skip-upload：跳过');
  } else if (!(process.env.UPDATES_SSH_PASSWORD ?? '').trim()) {
    info('未设置 UPDATES_SSH_PASSWORD：将跳过上传');
  } else {
    info('python scripts/sftp_upload.py --files <release/selfhosted/*> --dest ' + SERVER_STAGING_DIR);
  }
  const pending = describeArtifacts(GITHUB_ASSETS_DIR);
  if (pending.length === 0) {
    info(`release/github 目录${existsSync(GITHUB_ASSETS_DIR) ? '为空' : '不存在'}：构建前无产物可列`);
  } else {
    info(`当前 release/github 内容（构建后会被新产物替换）：`);
    for (const item of pending) {
      console.log(`      ${item.name}  ${formatSize(item.size)}`);
      console.log(`        sha256 ${item.sha256}`);
    }
  }

  step(9, '摘要');
  info(`新版本 ${newVersion} / tag ${tag} / commit（构建后生成）`);
  console.log('\n[dry-run] 未做任何改动，退出码 0。');
}

async function main() {
  let options;
  try {
    options = parseArgs(args);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`✗ ${error.message}\n`);
      console.error(USAGE);
      process.exit(1);
    }
    throw error;
  }

  if (options.help) {
    console.log(USAGE);
    return;
  }

  const currentVersion = readCurrentVersion();
  const newVersion = resolveTargetVersion(options, currentVersion);
  const tag = `v${newVersion}`;

  if (options.dryRun) {
    console.log('[dry-run] 只做只读检查（git rev-parse/status/tag -l），不写文件、不构建、不改 git、不联网');
  }

  // 第 1 步：前置检查（只读）
  preflight(tag);

  // dry-run 在只读检查之后直接打印计划退出，绝不落盘
  if (options.dryRun) {
    printDryRunPlan(options, currentVersion, newVersion, tag);
    return;
  }

  step(2, '计算新版本');
  info(`当前版本 ${currentVersion} → 新版本 ${newVersion}`);
  info(`目标 tag：${tag}`);

  const proceed = await confirm(`\n将发布 Z-tools ${newVersion}（tag ${tag}），继续？[y/N] `, options.yes);
  if (!proceed) {
    console.log('已取消，未做任何改动。');
    return;
  }

  // 第 3 步：改版本号
  step(3, '改写版本号文件');
  const packageText = buildPackageJsonText(currentVersion, newVersion);
  writeFileSync(PACKAGE_JSON, packageText, 'utf8');
  info(`package.json version → ${newVersion}`);

  const ymlSource = readFileSync(BUILDER_YML, 'utf8');
  const stripped = stripBuilderVersionLine(ymlSource, currentVersion);
  if (stripped.removed) {
    writeFileSync(BUILDER_YML, stripped.text, 'utf8');
    info('已删除 electron-builder.yml 的 version 行（package.json 成为唯一版本源）');
  } else {
    info('electron-builder.yml 无 version 行，无需改动');
  }

  // 第 4 步：构建
  step(4, '构建 Windows 安装包（npm run build:win）');
  if (options.skipBuild) {
    info('--skip-build：跳过构建，直接使用 dist/ 现有产物');
  } else {
    runCommand(NPM_BIN, ['run', 'build:win'], { stdio: 'inherit', shell: IS_WINDOWS });
    info('构建完成');
  }

  // 第 5 步：校验 + 暂存
  verifyAndStage();

  // 第 6 步：git 提交打标签
  step(6, '本地提交并打标签');
  runCommand('git', ['add', 'package.json', 'electron-builder.yml'], { stdio: 'inherit' });
  runCommand('git', ['commit', '-m', `chore(release): ${tag}`], { stdio: 'inherit' });
  runCommand('git', ['tag', '-a', tag, '-m', `Z-tools ${tag}`], { stdio: 'inherit' });
  info(`已提交并打标签 ${tag}`);
  if (options.gitPush) {
    runCommand('git', ['push', 'origin', 'main', '--follow-tags'], { stdio: 'inherit' });
    info('已推送到 origin');
  } else {
    info('--no-git-push：跳过 git push，请人工执行 git push origin main --follow-tags');
  }
  const commitHash = gitOutput(['rev-parse', '--short', 'HEAD']);

  // 第 7 步：GitHub Release
  let githubSummary = null;
  if (options.skipGithub) {
    step(7, '创建 GitHub Release 并上传资产');
    info('--skip-github：跳过');
  } else {
    const notesFile = options.notes ? path.resolve(REPO_ROOT, options.notes) : '';
    if (notesFile && !existsSync(notesFile)) die(`--notes 指定的文件不存在：${notesFile}`);
    githubSummary = publishGithub(tag, notesFile);
  }

  // 第 8 步：自建源上传
  let uploaded = false;
  if (options.skipUpload) {
    step(8, '上传自建源产物');
    info('--skip-upload：跳过');
  } else {
    uploaded = uploadSelfHosted(listSelfHostedFiles());
  }
  console.log(`\n!! 还需在服务器用有 sudo 的账号执行：bash ${STAGING_LABEL}deploy-all.sh`);
  if (!uploaded) {
    console.log(`   （本次未自动上传，请先把 ${path.relative(REPO_ROOT, SELFHOSTED_DIR)}/ 下三个文件放到 ${STAGING_LABEL}）`);
  }

  // 第 9 步：摘要
  step(9, '发布摘要');
  const repoUrl = githubSummary?.repo_url ?? '';
  const releaseUrl = githubSummary?.release_url ?? '';
  const githubSource = githubSummary?.update_source ?? '';
  console.log(`
  新版本      : ${newVersion}
  commit      : ${commitHash}
  tag         : ${tag}${options.gitPush ? '（已推送）' : '（仅本地）'}
  仓库        : ${repoUrl || '（未执行 GitHub 步骤）'}
  Release     : ${releaseUrl || '（未执行 GitHub 步骤）'}
  GitHub 源   : ${githubSource || '（未执行 GitHub 步骤）'}
  自建源      : ${SELFHOSTED_URL}
  剩余人工步骤:
    1) 服务器执行：bash ${STAGING_LABEL}deploy-all.sh
    2) 客户端设置 → 更新源填 GitHub 源或 ${SELFHOSTED_URL}
`);
}

main().catch((error) => {
  die(error instanceof Error ? error.stack ?? error.message : String(error));
});
