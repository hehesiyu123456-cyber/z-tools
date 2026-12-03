import { Box, Typography } from '@mui/material';
import { VI } from '../../shared/viTokens';

/**
 * 品牌页脚：纯点阵标志（无文字）+ 英文品牌名；无价格、无虚假宣传。
 *
 * 注意：只用无文字的点阵标志 logo-mark.svg。已弃用的 logo-lockup-h.png 曾把中文公司名
 * 烤进像素（改代码无效），故从仓库移除，避免被打进安装包。
 */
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
          src="./logo-mark.svg"
          alt="Flame Halberd logo"
          sx={{ height: 22, width: 22, objectFit: 'contain' }}
        />
        <Typography
          variant="caption"
          sx={{
            color: VI.ink3,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            fontSize: 10.5,
            fontWeight: 700,
          }}
        >
          Flame Halberd
        </Typography>
      </Box>
      <Typography variant="caption" sx={{ color: VI.ink3 }}>
        套餐级数据来自官方额度接口 · 个人用量为本地估算
      </Typography>
    </Box>
  );
}

export default BrandFooter;
