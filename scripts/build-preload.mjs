/**
 * 把 preload 及其依赖打成单文件 CJS bundle。
 *
 * 背景：Electron 在 `sandbox: true` 下，preload 只能 require electron 与少数内置模块，
 * 无法 require 本地相对路径模块（如 ../shared/ipcChannels）。若不打包，运行时会报
 * "Unable to load preload script: module not found"，导致 window.api 为 undefined、
 * 渲染进程崩溃白屏。此处用 esbuild 内联所有本地依赖，输出 dist-main/preload/preload.js。
 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

await build({
  entryPoints: [path.join(root, 'src/preload/preload.ts')],
  outfile: path.join(root, 'dist-main/preload/preload.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
});
console.log('[build-preload] dist-main/preload/preload.js bundled');
