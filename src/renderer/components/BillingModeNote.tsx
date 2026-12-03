import { Box, Typography } from '@mui/material';
import type { BillingMode } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';

/** 单个口径的说明行：mode 用于和当前口径比对以决定高亮。 */
interface BillingModeLine {
  mode: BillingMode;
  text: string;
}

/**
 * 两套计费口径的固定文案。顺序即展示顺序：
 * prompts（V2 按次）在上，points（V3 积分）在下。
 */
const MODE_LINES: readonly BillingModeLine[] = [
  {
    mode: 'prompts',
    text: 'V2 套餐：额度 = 请求次数 × 模型系数（非高峰 1×、高峰 3×）。',
  },
  {
    mode: 'points',
    text: 'V3 套餐：额度 = (输入×Ci + 缓存×Cc + 输出×Co) / 10000，非高峰按 50% 抵扣。',
  },
];

/** 第三行：提醒第三方价格站的口径与我们不同，不能直接比数。 */
const COMPARISON_NOTE =
  '第三方价格站多按 V3 积分口径展示，和 V2 按次口径不能直接比大小；要核对请以软件顶部的官方额度接口数据为准。';

export interface BillingModeNoteProps {
  /** 当前选中的口径；仅用于高亮，不触发任何计算。 */
  mode: BillingMode;
}

/**
 * 计费口径对照提示：把 V2 按次口径与 V3 积分口径并列写清楚，
 * 并明确「第三方价格站数字不能直接比」。纯展示组件，不读写 store。
 */
export function BillingModeNote({ mode }: BillingModeNoteProps): JSX.Element {
  return (
    <Box
      role="note"
      aria-label="计费口径对照"
      sx={{
        borderRadius: '12px',
        border: `1px solid ${VI.paper3}`,
        backgroundColor: VI.paper2,
        px: 1.5,
        py: 1.25,
        display: 'flex',
        flexDirection: 'column',
        gap: 0.5,
      }}
    >
      {MODE_LINES.map((line: BillingModeLine) => {
        const active = line.mode === mode;
        return (
          <Box key={line.mode} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
            <Box
              aria-hidden
              sx={{
                flex: '0 0 auto',
                width: 3,
                height: 15,
                mt: '4px',
                borderRadius: 2,
                backgroundColor: active ? VI.flare : 'transparent',
              }}
            />
            <Typography
              component="p"
              sx={{
                m: 0,
                fontSize: 12,
                lineHeight: 1.75,
                fontWeight: active ? 700 : 400,
                color: active ? VI.ink : VI.ink3,
              }}
            >
              {line.text}
            </Typography>
          </Box>
        );
      })}
      <Typography
        component="p"
        sx={{
          m: 0,
          mt: 0.25,
          fontSize: 11.5,
          lineHeight: 1.75,
          color: VI.ink2,
        }}
      >
        {COMPARISON_NOTE}
      </Typography>
    </Box>
  );
}

export default BillingModeNote;
