import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const version = packageJson.version;
const distDir = path.join(desktopDir, 'dist');
const releaseDir = path.join(desktopDir, 'release');
const selfHostedDir = path.join(releaseDir, 'selfhosted');
const githubDir = path.join(releaseDir, 'github');
const exeName = `Z-tools-Setup-${version}.exe`;
const exePath = path.join(distDir, exeName);
const ymlPath = path.join(distDir, 'latest.yml');
const blockmapPath = `${exePath}.blockmap`;

function die(message) {
  console.error(message);
  process.exit(1);
}

for (const file of [exePath, ymlPath, blockmapPath]) {
  if (!existsSync(file)) die(`缺少发布文件：${file}`);
}

const yml = readFileSync(ymlPath, 'utf8');
const ymlSha = yml.match(/^sha512:\s*["']?([A-Za-z0-9+/=]+)/m)?.[1] ?? '';
const ymlSize = Number(yml.match(/^\s*size:\s*(\d+)/m)?.[1] ?? 0);
const actualSize = statSync(exePath).size;
const actualSha = createHash('sha512').update(readFileSync(exePath)).digest('base64');

if (ymlSha !== actualSha) die('latest.yml 的 sha512 与实际安装包不一致，禁止发布');
if (ymlSize !== actualSize) die('latest.yml 的 size 与实际安装包不一致，禁止发布');
const builderConfig = readFileSync(path.join(desktopDir, 'electron-builder.yml'), 'utf8');
if (!builderConfig.includes('https://flamehalberd.top/updates/')) die('更新源地址不是 443 /updates/，禁止发布');

/**
 * 双发布物：两个源的 latest.yml 结构完全同构（都是 generic provider），
 * 因此同一组文件分别暂存到 selfhosted/ 与 github/，互不干扰。
 */
const artifacts = [
  { file: exePath, name: exeName },
  { file: ymlPath, name: 'latest.yml' },
  { file: blockmapPath, name: `${exeName}.blockmap` },
];

for (const dir of [releaseDir, selfHostedDir, githubDir]) {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

for (const artifact of artifacts) {
  copyFileSync(artifact.file, path.join(selfHostedDir, artifact.name));
  copyFileSync(artifact.file, path.join(githubDir, artifact.name));
}

const githubBase = process.env.UPDATES_GITHUB_BASE ?? '';
const tag = `v${version}`;

console.log(`版本 ${version} 发布物已就绪：`);
console.log(`  - ${path.join('release', 'selfhosted')}（自建源）：`);
console.log(`      ${exeName} / latest.yml / ${exeName}.blockmap`);
console.log(`  - ${path.join('release', 'github')}（GitHub Releases）：`);
console.log(`      ${exeName} / latest.yml / ${exeName}.blockmap`);
if (githubBase) console.log(`  对应 client 设置：update.githubBase = ${githubBase}`);
console.log('  两个源的 latest.yml 同构，客户端会两源都查、取版本最高者（同版本优先 GitHub）。');

// 自建源上传（可选，沿用原 scp 方式）
const target = process.env.UPDATES_SSH_TARGET;
if (target) {
  const files = artifacts.map((artifact) => path.join(selfHostedDir, artifact.name).replace(/\\/g, '/'));
  const destination = `${target}:/var/www/ztools-updates/`;
  const result = spawnSync('scp', [...files, destination], { stdio: 'inherit' });
  if (result.status !== 0) die('scp 上传失败，请手动上传 release/selfhosted/ 内容');
  console.log('已通过 scp 上传自建源发布物到服务器 /updates/。');
} else {
  console.log('未设置 UPDATES_SSH_TARGET：请把 release/selfhosted/ 三个文件上传到服务器 /updates/。');
}

// GitHub Release（可选，有 gh 就给出可直接执行的命令）
const repo = process.env.UPDATES_GH_REPO;
const githubFiles = artifacts.map((artifact) => path.join(githubDir, artifact.name).replace(/\\/g, '/'));
if (repo) {
  console.log(`GitHub Release 上传命令（gh 已登录时可直接执行）：`);
  console.log(
    `  gh release create ${tag} ${githubFiles.map((file) => `"${file}"`).join(' ')} -R ${repo} -t "Z-tools ${tag}" --notes "Z-tools ${version}"`,
  );
  console.log(`  若该 tag 已存在：gh release upload ${tag} ${githubFiles.map((file) => `"${file}"`).join(' ')} -R ${repo} --clobber`);
  if (process.env.UPDATES_GH_UPLOAD === '1') {
    const created = spawnSync(
      'gh',
      [
        'release',
        'create',
        tag,
        ...githubFiles,
        '-R',
        repo,
        '-t',
        `Z-tools ${tag}`,
        '--notes',
        `Z-tools ${version}`,
      ],
      { stdio: 'inherit' },
    );
    if (created.status === 0) {
      console.log('已创建 GitHub Release 并上传发布物。');
    } else {
      const uploaded = spawnSync(
        'gh',
        ['release', 'upload', tag, ...githubFiles, '-R', repo, '--clobber'],
        { stdio: 'inherit' },
      );
      if (uploaded.status !== 0) die('GitHub Release 上传失败，请按上面的命令手动执行');
      console.log('已把发布物补传到已有 GitHub Release。');
    }
  }
} else {
  console.log(
    `未设置 UPDATES_GH_REPO：请把 release/github/ 三个文件上传到 GitHub Release（tag ${tag}），` +
      '并确认 update.githubBase 指向 .../releases/latest/download/。',
  );
}
