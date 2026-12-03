import { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  Typography,
} from '@mui/material';
import ContentCopyRounded from '@mui/icons-material/ContentCopyRounded';
import PlayArrowRounded from '@mui/icons-material/PlayArrowRounded';
import type { CalibrationResult, DiagItem, DiagStatus } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

const STATUS_META: Record<DiagStatus, { label: string; color: string; bg: string }> = {
  PASS: { label: 'PASS', color: '#fff', bg: VI.ok },
  FAIL: { label: 'FAIL', color: '#fff', bg: VI.flare },
  WARN: { label: 'WARN', color: '#fff', bg: VI.warn },
  SKIP: { label: 'SKIP', color: VI.ink2, bg: VI.paper3 },
};

/** 一键自检（8 项）+ 复制结果 + 口径校准。 */
export function SelfCheckPage(): JSX.Element {
  const diag = useDesktopStore((state) => state.diag);
  const running = useDesktopStore((state) => state.diagRunning);
  const calibration = useDesktopStore((state) => state.calibration);
  const runDiagnostics = useDesktopStore((state) => state.runDiagnostics);
  const copyDiagnostics = useDesktopStore((state) => state.copyDiagnostics);
  const calibrate = useDesktopStore((state) => state.calibrate);
  const setSettings = useDesktopStore((state) => state.setSettings);
  const settings = useDesktopStore((state) => state.settings);
  const setPage = useDesktopStore((state) => state.setPage);
  const [calibrating, setCalibrating] = useState<boolean>(false);

  useEffect(() => {
    if (!diag) void runDiagnostics();
  }, [diag, runDiagnostics]);

  const items: DiagItem[] = diag?.items ?? [];
  /** 只有明确结论才允许一键切换口径（tie 不猜）。 */
  const fit: 'prompts' | 'points' | null =
    calibration && calibration.betterFit !== 'tie' ? calibration.betterFit : null;

  const onCalibrate = async (): Promise<void> => {
    setCalibrating(true);
    try {
      await calibrate();
    } finally {
      setCalibrating(false);
    }
  };

  return (
    <Box sx={{ p: 3, maxWidth: 760, width: '100%' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box>
          <Typography sx={{ fontWeight: 800, fontSize: 20 }}>一键自检</Typography>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            {diag ? `${diag.summary} · ${new Date(diag.ranAt).toLocaleString('zh-CN', { hour12: false })}` : '共 8 项：端口、上游连通、usage 解析、额度接口、两个更新源、客户端接入、首次流量'}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 0.5 }}>
          <Button onClick={() => setPage('main')} sx={{ color: VI.ink2 }}>
            返回
          </Button>
        </Box>
      </Box>

      <Box sx={{ mt: 1.5, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        <Button
          variant="contained"
          startIcon={<PlayArrowRounded />}
          disabled={running}
          onClick={() => void runDiagnostics()}
        >
          {running ? '正在自检…' : '开始自检'}
        </Button>
        <Button
          startIcon={<ContentCopyRounded />}
          disabled={!diag}
          onClick={() => void copyDiagnostics()}
          sx={{ color: VI.ink2 }}
        >
          复制结果
        </Button>
        {running && <CircularProgress size={20} sx={{ color: VI.flare, alignSelf: 'center' }} />}
      </Box>

      <Box sx={{ mt: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
        {items.map((item: DiagItem) => {
          const meta = STATUS_META[item.status];
          return (
            <Box
              key={item.id}
              sx={{
                p: 1.5,
                borderRadius: '12px',
                border: `1px solid ${VI.paper3}`,
                backgroundColor: VI.paper2,
              }}
            >
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Chip size="small" label={meta.label} sx={{ fontSize: 10.5, height: 20, color: meta.color, backgroundColor: meta.bg }} />
                <Typography sx={{ fontSize: 13, fontWeight: 700, color: VI.ink }}>{item.label}</Typography>
              </Box>
              <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: VI.ink2, lineHeight: 1.6 }}>
                {item.detail}
              </Typography>
              {item.fix && (
                <Typography variant="caption" sx={{ display: 'block', mt: 0.25, color: VI.ink3 }}>
                  修复建议：{item.fix}
                </Typography>
              )}
            </Box>
          );
        })}
      </Box>

      <Divider sx={{ my: 2.5, borderColor: VI.paper3 }} />

      <Box>
        <Typography sx={{ fontWeight: 800, fontSize: 15 }}>口径校准</Typography>
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          用最近 5 小时的 ΔU_plan（API 权威）对比两种口径的预测值，给出更贴合你当前套餐的那个。
        </Typography>
        <Box sx={{ mt: 1, display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
          <Button variant="outlined" disabled={calibrating} onClick={() => void onCalibrate()}>
            {calibrating ? '校准中…' : '跑一次校准'}
          </Button>
          {calibration && (
            <>
              <Chip
                size="small"
                label={
                  calibration.betterFit === 'tie'
                    ? '两口径接近'
                    : `更贴合：${calibration.betterFit === 'prompts' ? 'prompts' : 'points'}`
                }
                sx={{ fontSize: 11, backgroundColor: VI.flareWash, color: VI.ink2 }}
              />
              {fit && settings && settings.billing.mode !== fit && (
                <Button
                  size="small"
                  onClick={() => void setSettings({ billing: { ...settings.billing, mode: fit } })}
                  sx={{ color: VI.flare, fontSize: 12 }}
                >
                  切换到 {fit}
                </Button>
              )}
            </>
          )}
        </Box>
        {calibration && (
          <Box sx={{ mt: 1 }}>
            <Typography variant="caption" sx={{ color: VI.ink2, lineHeight: 1.7 }}>
              {calibration.requestCount} 次请求 · 实测 ΔU_plan {calibration.observedPlanDelta} · prompts
              预测 {calibration.promptsPredicted} · points 预测 {calibration.pointsPredicted}
            </Typography>
            <Typography variant="caption" sx={{ display: 'block', color: VI.ink3, lineHeight: 1.7 }}>
              {calibration.note}
            </Typography>
          </Box>
        )}
      </Box>

      <Alert severity="info" sx={{ mt: 2, fontSize: 11.5 }}>
        自检只读本地配置与公开更新源，不会上传任何 Key 或用量数据。
      </Alert>
    </Box>
  );
}

export default SelfCheckPage;
