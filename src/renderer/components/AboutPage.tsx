import { Box, Button, Chip, Divider, Typography } from '@mui/material';
import type { BillingMode } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

/** 默认套餐人数：设置未加载（首帧）时的兜底，与主进程默认值保持一致。 */
const DEFAULT_CARPOOL_SIZE = 2;

/** 默认计费口径：V2 按次（prompts）。用户可在设置页切到 V3 积分（points）。 */
const DEFAULT_BILLING_MODE: BillingMode = 'prompts';

/**
 * 按当前计费口径生成「额度点如何计算」的说明文案。
 *
 * V2 与 V3 的数量级不可直接比较，因此这里必须跟着 settings.billing.mode 走，
 * 不能硬编码单一口径，否则用户切换口径后会看到自相矛盾的说明。
 *
 * @param mode 计费口径：'prompts' 按次（V2） / 'points' 按 token 加权（V3）
 * @returns 一句话的计量口径说明
 */
export function billingFormulaText(mode: BillingMode): string {
  if (mode === 'points') {
    return (
      '额度点按「token 加权」计算（V3 积分口径）：' +
      '(输入×Ci + 缓存×Cc + 输出×Co) / 10000，非高峰按 50% 抵扣；' +
      '各模型系数见设置页「模型倍率」。'
    );
  }
  return (
    '额度点按「请求次数 × 系数」计算（V2 口径）：' +
    'GLM-5.3 非高峰 1×/高峰 3×，Flash 0.4×/1.2×，' +
    'FlashX 与 GLM-5.4 可在设置页的「模型倍率」里自行调整；' +
    '高峰为北京时间工作日 14:00–18:00，周末全天非高峰。'
  );
}

/** 固定提示：解释第三方价格站数量级差异的来源，避免用户误判软件算错。 */
const THIRD_PARTY_NOTICE =
  '第三方价格站（如 codingplan-price）默认按 V3 积分口径展示，与 V2 按次口径的数量级不可直接对比。';

/** 关于页：版本、官方 logo、英文品牌名、数据来源说明；不上价格。 */
export function AboutPage(): JSX.Element {
  const appInfo = useDesktopStore((state) => state.appInfo);
  const settings = useDesktopStore((state) => state.settings);
  const setPage = useDesktopStore((state) => state.setPage);

  const carpoolSize: number = settings?.carpoolSize ?? DEFAULT_CARPOOL_SIZE;
  const billingMode: BillingMode = settings?.billing?.mode ?? DEFAULT_BILLING_MODE;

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
          alt="Flame Halberd logo"
          sx={{ width: 96, height: 96, objectFit: 'contain' }}
        />
        <Box>
          <Typography sx={{ fontWeight: 800, fontSize: 26 }}>Z-tools</Typography>
          <Typography sx={{ color: VI.ink2, mt: 0.5 }}>Flame Halberd</Typography>
          <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
            <Chip size="small" label={`版本 ${appInfo?.version ?? '1.0.0'}`} sx={{ fontSize: 11 }} />
            <Chip size="small" label="Windows 桌面客户端" sx={{ fontSize: 11 }} />
          </Box>
        </Box>
      </Box>

      <Divider sx={{ my: 3, borderColor: VI.paper3 }} />

      <Typography sx={{ fontWeight: 700, mb: 1 }}>数据来源与计量说明</Typography>
      <Typography variant="body2" sx={{ color: VI.ink2, lineHeight: 1.9 }}>
        套餐级余量来自 open.bigmodel.cn 官方额度接口，为 {carpoolSize} 人共享数据，界面标注“套餐级 ·{' '}
        {carpoolSize} 人共享 · API 直返”。
        官方没有精确的个人计量接口，本软件的“我的使用记录”由本地定时快照差值归因估算，标注“个人级 · 账本归集 · 估算”。
        {billingFormulaText(billingMode)}
        {THIRD_PARTY_NOTICE}
      </Typography>

      <Typography variant="body2" sx={{ color: VI.ink2, lineHeight: 1.9, mt: 2 }}>
        API Key 使用 Windows DPAPI 在本机加密保存，不上传服务器、不写入日志；软件不抓包、不拦截任何进程。
        更新仅从官方 HTTPS 更新源获取，升级不改动本机密钥与用量账本。
      </Typography>

      <Typography variant="caption" sx={{ display: 'block', mt: 3, color: VI.ink3 }}>
        Flame Halberd · 套餐余量 {carpoolSize} 人共享 · 估算数据仅供参考，请以官方额度接口为准。
      </Typography>
    </Box>
  );
}

export default AboutPage;
