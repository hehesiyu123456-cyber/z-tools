import { Box, Typography } from '@mui/material';
import type { QuotaWindowDTO } from '../../shared/ipcTypes';
import { formatPoints } from '../../shared/quotaRules';
import { VI } from '../../shared/viTokens';

interface QuotaRingProps {
  label: string;
  hint: string;
  window: QuotaWindowDTO;
}

const RADIUS = 42;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** 单层额度环：橙色只画已用弧，面积占比远低于 8%。 */
export function QuotaRing({ label, hint, window }: QuotaRingProps): JSX.Element {
  const usedRatio: number = Math.min(1, Math.max(0, 1 - window.remainRatio));
  const offset: number = CIRCUMFERENCE * (1 - usedRatio);

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
      <Box sx={{ position: 'relative', width: 104, height: 104, flexShrink: 0 }}>
        <svg width="104" height="104" viewBox="0 0 104 104" aria-label={`${label} 余量环`}>
          <circle cx="52" cy="52" r={RADIUS} fill="none" stroke={VI.paper3} strokeWidth="8" />
          <circle
            cx="52"
            cy="52"
            r={RADIUS}
            fill="none"
            stroke={VI.flare}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={offset}
            transform="rotate(-90 52 52)"
          />
        </svg>
        <Box
          sx={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Typography className="mono" sx={{ fontSize: 18, fontWeight: 800, color: VI.ink }}>
            {Math.round(window.remainRatio * 100)}%
          </Typography>
          <Typography variant="caption" sx={{ color: VI.ink3, fontSize: 10 }}>
            余量
          </Typography>
        </Box>
      </Box>

      <Box sx={{ minWidth: 0 }}>
        <Typography sx={{ fontWeight: 700, color: VI.ink }}>{label}</Typography>
        <Typography className="mono" sx={{ fontSize: 15, color: VI.ink2, mt: 0.5 }}>
          {formatPoints(window.usedPoints)} / {formatPoints(window.totalPoints)} 点
        </Typography>
        <Typography variant="caption" sx={{ display: 'block', color: VI.ink3, mt: 0.5 }}>
          {hint}
        </Typography>
      </Box>
    </Box>
  );
}

export default QuotaRing;
