import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import { Box, Chip, IconButton, LinearProgress, Tooltip, Typography } from '@mui/material';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import type { ProviderSummary, QuotaSnapshotDTO } from '../../shared/ipcTypes';
import { formatPoints } from '../../shared/quotaRules';
import { VI } from '../../shared/viTokens';
import { StatusDot } from './StatusDot';

interface ProviderCardProps {
  provider: ProviderSummary;
  selected: boolean;
  quota?: QuotaSnapshotDTO;
  onSelect: () => void;
  onRemove: () => void;
}

/** CC Switch 风格 Provider 卡片：mask + 档位 + 双余量条 + 状态灯 + 选中细边。 */
export function ProviderCard({
  provider,
  selected,
  quota,
  onSelect,
  onRemove,
}: ProviderCardProps): JSX.Element {
  const fiveRemain: number = quota?.fiveHour.remainRatio ?? 0;
  const weekRemain: number = quota?.weekly.remainRatio ?? 0;

  return (
    <Box
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect();
        }
      }}
      sx={{
        position: 'relative',
        p: 1.5,
        borderRadius: '14px',
        border: `1px solid ${selected ? VI.flare : VI.paper3}`,
        backgroundColor: selected ? VI.flareWash : VI.paper2,
        cursor: 'pointer',
        transition: 'background-color .15s, border-color .15s',
        '&:hover': { backgroundColor: selected ? VI.flareWash : VI.paper },
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
          <StatusDot status={provider.status} />
          <Typography className="mono" sx={{ fontSize: 13, fontWeight: 700, color: VI.ink }}>
            {provider.mask}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Chip
            size="small"
            label={provider.tier}
            sx={{ height: 22, fontSize: 11, backgroundColor: VI.paper, color: VI.ink2 }}
          />
          <Tooltip title="删除此 Key（不删除历史账本）">
            <IconButton
              size="small"
              onClick={(event: ReactMouseEvent<HTMLButtonElement>) => {
                event.stopPropagation();
                onRemove();
              }}
              sx={{ color: VI.ink3, p: 0.3 }}
            >
              <DeleteOutlineRounded sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>

      <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: VI.ink3 }}>
        {provider.label || '未命名 Provider'}
      </Typography>

      <Box sx={{ mt: 1.25 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.3 }}>
          <Typography variant="caption" sx={{ color: VI.ink2 }}>
            5h 余量
          </Typography>
          <Typography variant="caption" className="mono" sx={{ color: VI.ink2 }}>
            {quota ? `${formatPoints(quota.fiveHour.usedPoints)}/${formatPoints(quota.fiveHour.totalPoints)}` : '—'}
          </Typography>
        </Box>
        <LinearProgress
          variant="determinate"
          value={Math.round(fiveRemain * 100)}
          sx={{ height: 4, backgroundColor: VI.paper3, '& .MuiLinearProgress-bar': { backgroundColor: VI.flare } }}
        />
        <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 0.8, mb: 0.3 }}>
          <Typography variant="caption" sx={{ color: VI.ink2 }}>
            周余量
          </Typography>
          <Typography variant="caption" className="mono" sx={{ color: VI.ink2 }}>
            {quota ? `${formatPoints(quota.weekly.usedPoints)}/${formatPoints(quota.weekly.totalPoints)}` : '—'}
          </Typography>
        </Box>
        <LinearProgress
          variant="determinate"
          value={Math.round(weekRemain * 100)}
          sx={{ height: 4, backgroundColor: VI.paper3, '& .MuiLinearProgress-bar': { backgroundColor: VI.flare } }}
        />
      </Box>
    </Box>
  );
}

export default ProviderCard;
