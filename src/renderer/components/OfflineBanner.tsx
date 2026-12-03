import { Alert } from '@mui/material';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

/** 离线横幅：明确告知展示的是本地缓存。 */
export function OfflineBanner(): JSX.Element | null {
  const offline = useDesktopStore((state) => state.offline);
  if (!offline) return null;
  return (
    <Alert
      severity="warning"
      sx={{
        borderRadius: 0,
        py: 0.25,
        fontSize: 12,
        backgroundColor: VI.flareWash,
        color: VI.ink2,
        borderBottom: `1px solid ${VI.paper3}`,
      }}
    >
      离线 · 显示缓存数据；历史记录仍可查看，联网后自动恢复拉取。
    </Alert>
  );
}

export default OfflineBanner;
