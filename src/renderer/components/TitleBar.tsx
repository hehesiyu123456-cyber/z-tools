import { Box, Button, Divider, IconButton, Tooltip, Typography } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import RemoveRounded from '@mui/icons-material/RemoveRounded';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import SystemUpdateAltRounded from '@mui/icons-material/SystemUpdateAltRounded';
import { IPC } from '../../shared/ipcChannels';
import { errorMessageOf, type UpdateProgress } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';
import { ipcCall } from '../hooks/useIpc';
import { useDesktopStore } from '../store/useDesktopStore';

const SOURCE_LABEL: Record<string, string> = { github: 'GitHub', selfhosted: '自建' };

function callWindowAction(channel: string): void {
  void ipcCall<void>(channel).catch((error: unknown) => {
    useDesktopStore.setState({ error: errorMessageOf(error) });
  });
}

interface PillState {
  label: string;
  emphasize: boolean;
  disabled: boolean;
}

/** 显眼的更新胶囊：常态描边；有新版本才用熔焰橙实底（全界面唯一强调）。 */
function pillState(
  update: UpdateProgress,
  available: boolean,
  version: string,
  hasChecked: boolean,
): PillState {
  if (update.status === 'checking') return { label: '检查更新…', emphasize: false, disabled: true };
  if (update.status === 'downloading') {
    return { label: `下载中 ${Math.round(update.percent)}%`, emphasize: true, disabled: true };
  }
  if (update.status === 'downloaded') {
    return { label: `重启安装 v${update.version ?? version}`, emphasize: true, disabled: false };
  }
  if (update.status === 'error') return { label: '更新失败·重试', emphasize: false, disabled: false };
  if (available) {
    const source: string = update.source ? ` · ${SOURCE_LABEL[update.source] ?? update.source}` : '';
    return { label: `发现 v${version}，去更新${source}`, emphasize: true, disabled: false };
  }
  if (hasChecked) return { label: '已是最新版本', emphasize: false, disabled: false };
  return { label: '检查更新', emphasize: false, disabled: false };
}

/** 无边框窗口自绘标题栏：可拖拽，按钮区域单独禁止拖拽。 */
export function TitleBar(): JSX.Element {
  const setPage = useDesktopStore((state) => state.setPage);
  const setUpdateDialogOpen = useDesktopStore((state) => state.setUpdateDialogOpen);
  const update = useDesktopStore((state) => state.update);
  const updateResult = useDesktopStore((state) => state.updateResult);
  const updateInfo = useDesktopStore((state) => state.updateInfo);
  const checkUpdate = useDesktopStore((state) => state.checkUpdate);
  const downloadUpdate = useDesktopStore((state) => state.downloadUpdate);
  const installUpdate = useDesktopStore((state) => state.installUpdate);

  const version: string = updateResult?.latestVersion ?? updateInfo?.version ?? '';
  const available: boolean =
    Boolean(updateResult?.updateAvailable) ||
    update.status === 'available' ||
    update.status === 'downloaded';
  const pill = pillState(update, available, version, Boolean(updateResult));

  const onPillClick = (): void => {
    if (update.status === 'downloaded') {
      void installUpdate();
      return;
    }
    if (update.status === 'available') {
      void downloadUpdate();
      return;
    }
    setUpdateDialogOpen(true);
    if (!available || update.status === 'error') void checkUpdate();
  };

  return (
    <Box
      className="drag-region"
      sx={{
        height: 54,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        px: 2,
        borderBottom: `1px solid ${VI.paper3}`,
        backgroundColor: VI.paper,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
        <Box component="img" src="./logo-mark.svg" alt="logo" sx={{ width: 24, height: 24 }} />
        <Typography sx={{ fontWeight: 800, fontSize: 18, letterSpacing: 0, color: VI.ink }}>
          Z-tools
        </Typography>
        <Typography variant="caption" sx={{ color: VI.ink3, ml: 0.5 }}>
          额度与用量
        </Typography>
      </Box>

      <Box className="no-drag" sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
        <Button
          size="small"
          onClick={onPillClick}
          disabled={pill.disabled}
          startIcon={<SystemUpdateAltRounded sx={{ fontSize: 16 }} />}
          variant={pill.emphasize ? 'contained' : 'outlined'}
          sx={{
            borderRadius: 999,
            px: 1.5,
            py: 0.25,
            fontSize: 12.5,
            textTransform: 'none',
            whiteSpace: 'nowrap',
            ...(pill.emphasize
              ? {
                  backgroundColor: VI.flare,
                  color: '#fff',
                  '&:hover': { backgroundColor: VI.flareDeep },
                }
              : {
                  borderColor: VI.paper3,
                  color: VI.ink2,
                  '&:hover': { borderColor: VI.ink3, backgroundColor: VI.paper2 },
                }),
          }}
        >
          {pill.label}
        </Button>
        <Button
          size="small"
          startIcon={<SettingsOutlined sx={{ fontSize: 17 }} />}
          onClick={() => setPage('settings')}
          sx={{ color: VI.ink2, fontSize: 13 }}
        >
          设置
        </Button>
        <Button
          size="small"
          onClick={() => setPage('about')}
          sx={{ color: VI.ink3, fontSize: 13, minWidth: 0 }}
        >
          关于
        </Button>
        <Tooltip title="一键自检">
          <IconButton size="small" onClick={() => setPage('selfcheck')} sx={{ color: VI.ink2 }}>
            <InfoOutlined sx={{ fontSize: 19 }} />
          </IconButton>
        </Tooltip>
        <Divider orientation="vertical" flexItem sx={{ mx: 1, borderColor: VI.paper3 }} />
        <Tooltip title="最小化到托盘">
          <IconButton
            size="small"
            onClick={() => callWindowAction(IPC.windowMinimize)}
            sx={{ color: VI.ink2 }}
          >
            <RemoveRounded sx={{ fontSize: 19 }} />
          </IconButton>
        </Tooltip>
        <Tooltip title="关闭（隐藏到托盘）">
          <IconButton
            size="small"
            onClick={() => callWindowAction(IPC.windowHideToTray)}
            sx={{ color: VI.ink2, '&:hover': { color: VI.flare } }}
          >
            <CloseRounded sx={{ fontSize: 19 }} />
          </IconButton>
        </Tooltip>
      </Box>
    </Box>
  );
}

export default TitleBar;
