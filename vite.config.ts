import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const rootDir: string = fileURLToPath(new URL('.', import.meta.url));
const assetsDir: string = fileURLToPath(new URL('./assets', import.meta.url));

/** 生产环境严格 CSP；style-src 的 unsafe-inline 仅供 Emotion 注入样式。 */
const PRODUCTION_CSP: string =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self' data:; connect-src 'self'; " +
  "object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

/** 开发期仅为 Vite HMR 放宽 connect-src / script-src，打包产物不会使用。 */
const DEVELOPMENT_CSP: string =
  "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self' data:; " +
  "connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:*; " +
  "object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

const CSP_META_PATTERN = /<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*"\s*\/?>/;

export default defineConfig({
  root: rootDir,
  base: './',
  publicDir: assetsDir,
  plugins: [
    react(),
    {
      name: 'ztools-desktop-csp',
      apply: 'serve',
      transformIndexHtml(html: string): string {
        const devMeta: string = `<meta http-equiv="Content-Security-Policy" content="${DEVELOPMENT_CSP}" />`;
        if (!CSP_META_PATTERN.test(html)) return html.replace('<head>', `<head>\n    ${devMeta}`);
        return html.replace(CSP_META_PATTERN, devMeta);
      },
    },
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist-renderer',
    emptyOutDir: true,
    sourcemap: false,
  },
});
