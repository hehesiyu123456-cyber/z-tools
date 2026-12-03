import { useEffect, useState } from 'react';
import { Box, Button, Chip, LinearProgress, TextField, Typography } from '@mui/material';
import {
  fairShare,
  formatPoints,
  occupancyPct,
  quotasForTier,
  redlineText,
  softCap,
  warnLevelOf,
} from '../../shared/quotaRules';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** 右栏·下：C = T×p（以套餐总量为基准）；S=T/N 仅作参考线。 */
export function CapSetting(): JSX.Element {
  const providers = useDesktopStore((state) => state.providers);
  const selectedId = useDesktopStore((state) => state.selectedId);
  const rows = useDesktopStore((state) => state.rows);
  const settings = useDesktopStore((state) => state.settings);
  const setCapPct = useDesktopStore((state) => state.setCapPct);

  const provider = providers.find((item) => item.id === selectedId);
  const [pct, setPct] = useState<number>(100);

  useEffect(() => {
    setPct(provider ? Math.round(provider.p * 100) : 100);
  }, [provider?.id, provider?.p]);

  const total: number = provider ? quotasForTier(provider.tier).weekly : 8000;
  const cap: number = softCap(total, pct / 100);
  const share: number = fairShare(total, settings?.carpoolSize ?? 2);
  const used: number = rows
    .filter((row) => Date.now() - new Date(row.ts).getTime() <= WEEK_MS)
    .reduce((sum: number, row) => sum + Math.max(0, row.deltaWeekly), 0);
  const occupancy: number = occupancyPct(used, cap);
  const level = warnLevelOf(occupancy);
  const barColor: string = level === 'danger' ? VI.flareDeep : level === 'warning' ? VI.flare : VI.ok;
  const remains: number = Math.max(0, cap - used);

  return (
    <Box sx={{ p: 2.25, borderRadius: '14px', border: `1px solid ${VI.paper3}`, backgroundColor: VI.paper2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography sx={{ fontWeight: 800, fontSize: 15 }}>我的软上限</Typography>
        <Chip
          size="small"
          label={level === 'danger' ? '已碰红线' : level === 'warning' ? '临近红线' : '正常'}
          sx={{
            fontSize: 11,
            color: level === 'normal' ? VI.ok : VI.flareDeep,
            backgroundColor: level === 'normal' ? VI.paper : VI.flareWash,
          }}
        />
      </Box>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mt: 1.5, flexWrap: 'wrap' }}>
        <TextField
          size="small"
          label="上限 p (%)"
          type="number"
          value={pct}
          onChange={(event) => setPct(Math.min(100, Math.max(1, Number(event.target.value) || 1)))}
          inputProps={{ min: 1, max: 100 }}
          sx={{ width: 130 }}
        />
        <Button
          size="small"
          variant="outlined"
          disabled={!provider || Math.round(provider.p * 100) === pct}
          onClick={() => void setCapPct(selectedId, pct / 100)}
          sx={{ borderColor: VI.paper3, color: VI.ink2, fontSize: 12 }}
        >
          保存
        </Button>
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          按 K 单独保存
        </Typography>
      </Box>

      <Box sx={{ mt: 1.5, display: 'flex', justifyContent: 'space-between' }}>
        <Typography variant="body2" sx={{ color: VI.ink2 }}>
          C = T × p = {formatPoints(total)} × {pct}% ={' '}
          <Box component="span" className="mono" sx={{ fontWeight: 800, color: VI.ink }}>
            {formatPoints(cap)} 点
          </Box>
        </Typography>
        <Typography variant="body2" className="mono" sx={{ fontWeight: 700, color: barColor }}>
          {formatPoints(occupancy)}%
        </Typography>
      </Box>
      <LinearProgress
        variant="determinate"
        value={Math.min(100, occupancy)}
        sx={{
          mt: 0.75,
          height: 8,
          backgroundColor: VI.paper3,
          '& .MuiLinearProgress-bar': { backgroundColor: barColor },
        }}
      />

      <Typography variant="caption" sx={{ display: 'block', mt: 1, color: VI.ink2 }}>
        {redlineText(remains, level)} 我的估算周用量 {formatPoints(used)} 点。
      </Typography>
      <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: VI.ink3 }}>
        公平份额参考线 S = T/N = {formatPoints(share)} 点（仅展示，不作红线基准）。
      </Typography>
    </Box>
  );
}

export default CapSetting;
