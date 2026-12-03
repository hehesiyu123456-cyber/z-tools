import { Alert, Box, Button, Chip, Typography } from '@mui/material';
import RefreshRounded from '@mui/icons-material/RefreshRounded';
import { sourceLabel, countdownText } from '../../shared/quotaRules';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';
import { QuotaRing } from './QuotaRing';

/** 右栏·上：套餐级双层额度；与个人级估算数据物理分栏。 */
export function QuotaPanel(): JSX.Element {
  const selectedId = useDesktopStore((state) => state.selectedId);
  const quota = useDesktopStore((state) => state.quotaByProvider[state.selectedId]);
  const refreshQuota = useDesktopStore((state) => state.refreshQuota);
  const loading = useDesktopStore((state) => state.loading);
  const providers = useDesktopStore((state) => state.providers);
  const provider = providers.find((item) => item.id === selectedId);

  return (
    <Box sx={{ p: 2.25, borderRadius: '14px', border: `1px solid ${VI.paper3}`, backgroundColor: VI.paper2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box>
          <Typography sx={{ fontWeight: 800, fontSize: 16 }}>套餐额度</Typography>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            {provider ? `${provider.label || provider.mask} · ${provider.tier}` : '请先添加 K'}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Chip
            size="small"
            label={sourceLabel(quota?.scope ?? 'plan', quota?.source ?? 'api')}
            sx={{ backgroundColor: VI.paper, color: VI.ink2, fontSize: 11 }}
          />
          <Button
            size="small"
            disabled={!selectedId || loading}
            startIcon={<RefreshRounded sx={{ fontSize: 16 }} />}
            onClick={() => void refreshQuota(selectedId)}
            sx={{ color: VI.ink2, fontSize: 12, minWidth: 0 }}
          >
            刷新
          </Button>
        </Box>
      </Box>

      {quota ? (
        <Box sx={{ display: 'flex', gap: 4, mt: 2, flexWrap: 'wrap' }}>
          <QuotaRing
            label="5h 滚动窗口"
            hint={
              quota.fiveHour.resetSeconds !== null
                ? countdownText(quota.fiveHour.resetSeconds)
                : '滚动回补 · 任一窗口耗尽都会限流'
            }
            window={quota.fiveHour}
          />
          <QuotaRing
            label="7 天周额度"
            hint={
              quota.weekly.resetSeconds !== null
                ? `${countdownText(quota.weekly.resetSeconds)} · 每 7 天硬回满`
                : '每 7 天硬回满'
            }
            window={quota.weekly}
          />
        </Box>
      ) : (
        <Alert severity="info" sx={{ mt: 2, fontSize: 13 }}>
          添加 K 后每 5 分钟自动拉取套餐余量；当前数据来自 API 直返，非个人计量。
        </Alert>
      )}
    </Box>
  );
}

export default QuotaPanel;
