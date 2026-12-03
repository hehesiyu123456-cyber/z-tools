import { Box, Button, Chip, Divider, Typography } from '@mui/material';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

/** 关于页：版本、官方 logo、公司全称、数据来源说明；不上价格。 */
export function AboutPage(): JSX.Element {
  const appInfo = useDesktopStore((state) => state.appInfo);
  const setPage = useDesktopStore((state) => state.setPage);

  return (
    <Box sx={{ p: 3, maxWidth: 720, width: '100%', overflowY: 'auto' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography sx={{ fontWeight: 800, fontSize: 20 }}>关于</Typography>
        <Button onClick={() => setPage('main')} sx={{ color: VI.ink2 }}>
          返回
        </Button>
      </Box>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 3, mt: 3 }}>
        <Box
          component="img"
          src="./logo_256.png"
          alt="焰光戟官方 logo"
          sx={{ width: 96, height: 96, objectFit: 'contain' }}
        />
        <Box>
          <Typography sx={{ fontWeight: 800, fontSize: 26 }}>Z-tools</Typography>
          <Typography sx={{ color: VI.ink2, mt: 0.5 }}>焰光戟工业设计工作室</Typography>
          <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
            <Chip size="small" label={`版本 ${appInfo?.version ?? '1.0.0'}`} sx={{ fontSize: 11 }} />
            <Chip size="small" label="Windows 桌面客户端" sx={{ fontSize: 11 }} />
          </Box>
        </Box>
      </Box>

      <Divider sx={{ my: 3, borderColor: VI.paper3 }} />

      <Typography sx={{ fontWeight: 700, mb: 1 }}>数据来源与计量说明</Typography>
      <Typography variant="body2" sx={{ color: VI.ink2, lineHeight: 1.9 }}>
        套餐级余量来自 open.bigmodel.cn 官方额度接口，为两人共享数据，界面标注“套餐级 · 两人共享 · API 直返”。
        官方没有精确的个人计量接口，本软件的“我的使用记录”由本地定时快照差值归因估算，标注“个人级 · 账本归集 · 估算”。
        额度点按“请求次数 × 系数”计算：GLM-5.3 非高峰 1×/高峰 3×，Flash 0.4×/1.2×；高峰为工作日 14:00–18:00，周末全天非高峰。
      </Typography>

      <Typography variant="body2" sx={{ color: VI.ink2, lineHeight: 1.9, mt: 2 }}>
        API Key 使用 Windows DPAPI 在本机加密保存，不上传服务器、不写入日志；软件不抓包、不拦截任何进程。
        更新仅从官方 HTTPS 更新源获取，升级不改动本机密钥与用量账本。
      </Typography>

      <Typography variant="caption" sx={{ display: 'block', mt: 3, color: VI.ink3 }}>
        焰光戟工业设计工作室 · 套餐余量两人共享 · 估算数据仅供参考，请以官方额度接口为准。
      </Typography>
    </Box>
  );
}

export default AboutPage;
