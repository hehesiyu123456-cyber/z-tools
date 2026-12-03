import { useEffect } from 'react';
import { Box, Chip, LinearProgress, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import type { OwnershipDTO, UsagePeriod } from '../../shared/ipcTypes';
import { formatPoints } from '../../shared/quotaRules';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

const PERIOD_LABEL: Record<UsagePeriod, string> = {
  session: '本次运行',
  '5h': '5 小时窗口',
  week: '本周',
};

/**
 * 「套餐级」角标只说数据来源，不出现任何「几人」「共享」措辞。
 */
function sourceLabel(source: OwnershipDTO['planSource']): string {
  if (source === 'api') return '套餐级 · API 直返';
  if (source === 'cache') return '套餐级 · 本地缓存';
  return '套餐级 · 暂无数据';
}

/**
 * 我的 / 对方：我的 = 本机代理实测；套餐已用 = API 权威；
 * 对方 = max(0, 套餐已用 − 我的)（估算）。永远同时给额度点与百分比。
 */
export function OwnershipCard(): JSX.Element {
  const ownership = useDesktopStore((state) => state.ownership);
  const period = useDesktopStore((state) => state.ownershipPeriod);
  const setPeriod = useDesktopStore((state) => state.setOwnershipPeriod);
  const selectedId = useDesktopStore((state) => state.selectedId);
  const refresh = useDesktopStore((state) => state.refreshOwnership);

  useEffect(() => {
    void refresh();
  }, [refresh, selectedId, period]);

  const data: OwnershipDTO | null = ownership;
  const myPoints: number = data?.myPoints ?? 0;
  const peerPoints: number = data?.peerPoints ?? 0;
  const myPct: number = data?.myPct ?? 0;
  const peerPct: number = data?.peerPct ?? 0;

  return (
    <Box sx={{ p: 2.25, borderRadius: '14px', border: `1px solid ${VI.paper3}`, backgroundColor: VI.paper2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
        <Typography sx={{ fontWeight: 800, fontSize: 15 }}>我的 / 对方</Typography>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={period}
          onChange={(_event, value: UsagePeriod | null) => {
            if (value) void setPeriod(value);
          }}
          sx={{ '& .MuiToggleButton-root': { py: 0.25, px: 1, fontSize: 11, textTransform: 'none' } }}
        >
          {(['session', '5h', 'week'] as UsagePeriod[]).map((item: UsagePeriod) => (
            <ToggleButton key={item} value={item}>
              {PERIOD_LABEL[item]}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Box>

      <Box sx={{ mt: 1.5, display: 'flex', gap: 2, flexWrap: 'wrap' }}>
        <Box sx={{ flex: '1 1 130px' }}>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            我的（代理实测）
          </Typography>
          <Typography className="mono" sx={{ fontSize: 22, fontWeight: 800, color: VI.ink, lineHeight: 1.2 }}>
            {formatPoints(myPoints)}
          </Typography>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            {myPct}% · {data?.myRequestCount ?? 0} 次请求
          </Typography>
          <LinearProgress
            variant="determinate"
            value={Math.min(100, Math.max(0, myPct))}
            sx={{ mt: 0.5, height: 5, borderRadius: 3, '& .MuiLinearProgress-bar': { backgroundColor: VI.flare } }}
          />
        </Box>
        <Box sx={{ flex: '1 1 130px' }}>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            对方（估算 = 套餐已用 − 我的）
          </Typography>
          <Typography className="mono" sx={{ fontSize: 22, fontWeight: 800, color: VI.ink2, lineHeight: 1.2 }}>
            {formatPoints(peerPoints)}
          </Typography>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            {peerPct}% · 套餐已用 {formatPoints(data?.planUsedPoints ?? 0)}
          </Typography>
          <LinearProgress
            variant="determinate"
            value={Math.min(100, Math.max(0, peerPct))}
            sx={{ mt: 0.5, height: 5, borderRadius: 3, '& .MuiLinearProgress-bar': { backgroundColor: VI.ink3 } }}
          />
        </Box>
      </Box>

      <Box sx={{ mt: 1.5, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        <Chip
          size="small"
          label={sourceLabel(data?.planSource ?? 'none')}
          sx={{ fontSize: 10.5, backgroundColor: VI.paper, color: VI.ink2 }}
        />
        <Chip
          size="small"
          label="个人级 · 代理实测 · 估算"
          sx={{ fontSize: 10.5, backgroundColor: VI.flareWash, color: VI.ink2 }}
        />
      </Box>

      <Typography variant="caption" sx={{ display: 'block', mt: 1.25, color: VI.ink3, lineHeight: 1.7 }}>
        {data?.note ?? '我的 = 本机代理实测；对方 = 套餐已用 − 我的（估算）。快照与请求存在时序差，仅供参考。'}
        {data?.asOf ? `（数据时间 ${new Date(data.asOf).toLocaleString('zh-CN', { hour12: false })}）` : ''}
      </Typography>
    </Box>
  );
}

export default OwnershipCard;
