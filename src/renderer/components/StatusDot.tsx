import { Tooltip } from '@mui/material';
import type { ProviderStatus } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';

interface StatusDotProps {
  status: ProviderStatus;
}

const LABELS: Record<ProviderStatus, string> = {
  active: '正常',
  offline: '离线',
  error: '拉取异常',
};

/** 状态灯：正常绿 / 预警橙 / 离线灰。 */
export function StatusDot({ status }: StatusDotProps): JSX.Element {
  const color: string = status === 'active' ? VI.ok : status === 'error' ? VI.flare : VI.ink3;
  return (
    <Tooltip title={LABELS[status] ?? '未知'}>
      <span
        aria-label={LABELS[status] ?? '未知'}
        style={{
          display: 'inline-block',
          width: 8,
          height: 8,
          borderRadius: '50%',
          backgroundColor: color,
          boxShadow: `0 0 0 3px ${status === 'error' ? VI.flareWash : 'transparent'}`,
        }}
      />
    </Tooltip>
  );
}

export default StatusDot;
