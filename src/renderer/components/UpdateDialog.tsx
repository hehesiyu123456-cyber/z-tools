import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Typography,
} from '@mui/material';
import type { UpdateSourceAttempt } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

const SOURCE_LABEL: Record<string, string> = { github: 'GitHub', selfhosted: '自建' };

/** 检查更新 → 双源逐条结果 → 版本说明 → 下载进度 → 安装重启；失败可重试。 */
export function UpdateDialog(): JSX.Element {
  const open = useDesktopStore((state) => state.updateDialogOpen);
  const setOpen = useDesktopStore((state) => state.setUpdateDialogOpen);
  const appInfo = useDesktopStore((state) => state.appInfo);
  const update = useDesktopStore((state) => state.update);
  const updateResult = useDesktopStore((state) => state.updateResult);
  const updateInfo = useDesktopStore((state) => state.updateInfo);
  const error = useDesktopStore((state) => state.error);
  const clearError = useDesktopStore((state) => state.clearError);
  const checkUpdate = useDesktopStore((state) => state.checkUpdate);
  const downloadUpdate = useDesktopStore((state) => state.downloadUpdate);
  const installUpdate = useDesktopStore((state) => state.installUpdate);

  const latestVersion: string = updateResult?.latestVersion ?? updateInfo?.version ?? '';
  const releaseNotes: string = updateResult?.releaseNotes ?? updateInfo?.releaseNotes ?? '';
  const available: boolean = Boolean(updateResult?.updateAvailable) || update.status === 'available';
  const downloaded: boolean = update.status === 'downloaded';
  const checking: boolean = update.status === 'checking';
  const downloading: boolean = update.status === 'downloading';
  const attempts: UpdateSourceAttempt[] = updateResult?.attempts ?? [];
  const hitSource: string | null = updateResult?.source ?? updateInfo?.source ?? null;

  const onCheck = (): void => {
    clearError();
    void checkUpdate();
  };

  return (
    <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm">
      <DialogTitle sx={{ fontWeight: 800 }}>检查更新</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
          <Typography variant="body2" sx={{ color: VI.ink2 }}>
            当前版本
          </Typography>
          <Typography className="mono" sx={{ fontWeight: 700 }}>
            {appInfo?.version ?? '1.0.0'}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Typography variant="body2" sx={{ color: VI.ink2 }}>
            最新版本
          </Typography>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
            <Typography className="mono" sx={{ fontWeight: 700 }}>
              {latestVersion || '尚未检查'}
            </Typography>
            {hitSource && (
              <Chip
                size="small"
                label={`命中：${SOURCE_LABEL[hitSource] ?? hitSource}`}
                sx={{ fontSize: 10.5, height: 20, backgroundColor: VI.flareWash, color: VI.ink2 }}
              />
            )}
          </Box>
        </Box>

        {attempts.length > 0 && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
            {attempts.map((attempt: UpdateSourceAttempt) => (
              <Box key={attempt.source} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Chip
                  size="small"
                  label={attempt.ok ? 'OK' : 'FAIL'}
                  sx={{
                    fontSize: 10,
                    height: 18,
                    color: '#fff',
                    backgroundColor: attempt.ok ? VI.ok : VI.flare,
                  }}
                />
                <Typography variant="caption" sx={{ color: VI.ink2 }}>
                  {SOURCE_LABEL[attempt.source] ?? attempt.source}
                  {attempt.ok ? `：${attempt.version}` : `：${attempt.reason}`}
                </Typography>
              </Box>
            ))}
          </Box>
        )}

        {releaseNotes && (
          <Alert severity="info" sx={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>
            {releaseNotes}
          </Alert>
        )}

        {updateResult && !available && attempts.some((item) => item.ok) && (
          <Alert severity="success" sx={{ fontSize: 12 }}>
            已是最新版本（双源都已检查，取最高版本比对）。
          </Alert>
        )}

        {updateResult && attempts.length > 0 && attempts.every((item) => !item.ok) && (
          <Alert severity="error" sx={{ fontSize: 12 }}>
            两个更新源均不可达，请检查网络或更新地址配置。
          </Alert>
        )}

        {downloading && (
          <Box>
            <LinearProgress
              variant="determinate"
              value={Math.min(100, Math.max(0, update.percent))}
              sx={{ '& .MuiLinearProgress-bar': { backgroundColor: VI.flare } }}
            />
            <Typography variant="caption" sx={{ color: VI.ink3 }}>
              下载进度 {Math.round(update.percent)}%
              {update.source ? `（来自 ${SOURCE_LABEL[update.source] ?? update.source}）` : ''}
            </Typography>
          </Box>
        )}

        {error && (
          <Alert severity="error" sx={{ fontSize: 12 }}>
            {error}
          </Alert>
        )}

        <Typography variant="caption" sx={{ color: VI.ink3, lineHeight: 1.7 }}>
          两个更新源都会查一次，取版本最高者（同版本优先 GitHub）；下载严格复用命中源，避免签名与文件名对不上。
          升级只替换程序目录，本机 API Key 与用量账本完整保留。
        </Typography>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={() => setOpen(false)} sx={{ color: VI.ink2 }}>
          关闭
        </Button>
        <Button onClick={onCheck} disabled={checking || downloading} sx={{ color: VI.ink2 }}>
          {checking ? '正在检查…' : '重新检查'}
        </Button>
        {available && !downloaded && (
          <Button variant="contained" onClick={() => void downloadUpdate()} disabled={downloading}>
            下载更新
          </Button>
        )}
        {downloaded && (
          <Button variant="contained" onClick={() => void installUpdate()}>
            安装并重启
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

export default UpdateDialog;
