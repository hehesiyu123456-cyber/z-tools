import type { Config } from 'tailwindcss';

/** Tailwind 只负责布局与微调；preflight:false 避免覆盖 MUI 基础样式。 */
const config: Config = {
  content: ['./index.html', './src/renderer/**/*.{js,ts,jsx,tsx}'],
  corePlugins: { preflight: false },
  theme: {
    extend: {
      colors: {
        vi: {
          ink: '#14110F',
          'ink-2': '#4A423C',
          'ink-3': '#8B8178',
          paper: '#FAF8F4',
          'paper-2': '#F2EEE7',
          'paper-3': '#E4DED3',
          flare: '#D63B1E',
          'flare-deep': '#A82A13',
          'flare-wash': '#FBEDE8',
          ok: '#1F6B4A',
        },
      },
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          'PingFang SC',
          'Microsoft YaHei',
          'Noto Sans SC',
          'sans-serif',
        ],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'Liberation Mono', 'monospace'],
      },
      borderRadius: {
        card: '14px',
      },
    },
  },
  plugins: [],
};

export default config;
