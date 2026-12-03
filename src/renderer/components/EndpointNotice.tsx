import { Box, Typography } from '@mui/material';
import { VI } from '../../shared/viTokens';

/** 常驻端点提示：仅文案，不做拦截。 */
export function EndpointNotice(): JSX.Element {
  return (
    <Box
      sx={{
        px: 2,
        py: 1,
        borderTop: `1px solid ${VI.paper3}`,
        backgroundColor: VI.paper2,
        flexShrink: 0,
      }}
    >
      <Typography variant="caption" sx={{ color: VI.ink2, lineHeight: 1.6 }}>
        端点提示：Coding <span className="mono">/api/coding/paas/v4</span> 与 Anthropic{' '}
        <span className="mono">/api/anthropic</span> 占套餐额度；通用{' '}
        <span className="mono">/api/paas/v4</span> 为通用计费，不占套餐额度。本软件仅提示，不拦截调用。
      </Typography>
    </Box>
  );
}

export default EndpointNotice;
