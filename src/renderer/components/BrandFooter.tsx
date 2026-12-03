import { Box, Typography } from '@mui/material';
import { VI } from '../../shared/viTokens';

/** 品牌页脚：官方 logo 原素材 + 公司全称；无价格、无虚假宣传。 */
export function BrandFooter(): JSX.Element {
  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        px: 2,
        py: 0.75,
        borderTop: `1px solid ${VI.paper3}`,
        backgroundColor: VI.paper,
        flexShrink: 0,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Box
          component="img"
          src="./logo-lockup-h.png"
          alt="焰光戟工业设计工作室"
          sx={{ height: 22, width: 'auto', maxWidth: 130, objectFit: 'contain' }}
        />
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          焰光戟工业设计工作室
        </Typography>
      </Box>
      <Typography variant="caption" sx={{ color: VI.ink3 }}>
        套餐级数据来自官方额度接口 · 个人用量为本地估算
      </Typography>
    </Box>
  );
}

export default BrandFooter;
