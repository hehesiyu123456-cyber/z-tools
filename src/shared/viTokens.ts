/** 焰光戟 VI C 版暖纸体系：与 tailwind.config.ts / 网页版 theme.ts 同源。 */
export const VI = {
  paper: '#FAF8F4',
  paper2: '#F2EEE7',
  paper3: '#E4DED3',
  ink: '#14110F',
  ink2: '#4A423C',
  ink3: '#8B8178',
  flare: '#D63B1E',
  flareDeep: '#A82A13',
  flareWash: '#FBEDE8',
  ok: '#1F6B4A',
  warn: '#B57A12',
  /** 号主通知「警告」级强调色：暖琥珀，比 warn 亮一档，不引入冷色。 */
  spark: '#BF7A12',
  /** 通知浅底色：仅用于 < 8% 面积的点缀，正文仍走 ink2 保证可读性。 */
  sparkWash: '#FBF1DF',
} as const;

export const SANS_FONT =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif';

export const MONO_FONT =
  'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
