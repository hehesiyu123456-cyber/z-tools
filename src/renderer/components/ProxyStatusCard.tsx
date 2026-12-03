import { useEffect } from 'react';
import { Alert, Box, Button, Chip, Divider, Typography } from '@mui/material';
import ContentCopyRounded from '@mui/icons-material/ContentCopyRounded';
import PlayArrowRounded from '@mui/icons-material/PlayArrowRounded';
import RefreshRounded from '@mui/icons-material/RefreshRounded';
import StopRounded from '@mui/icons-material/StopRounded';
import type { ProxyStatusDTO } from '../../shared/ipcTypes';
import { formatPoints } from '../../shared/quotaRules';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

const STATE_TEXT: Record<ProxyStatusDTO['state'], string> = {
  listening: '监听中',
  starting: '启动中',
  stopped: '已停止',
  error: '绑定失败',
};

function stateColor(state: ProxyStatusDTO['state']): string {
  if (state === 'listening') return VI.ok;
  if (state === 'error') return VI.flare;
  return VI.ink3;
}

/** 代理运行态：端口、base url、复制、今日请求数与额度点、启停。 */
export function ProxyStatusCard(): JSX.Element {
  const status = useDesktopStore((state) => state.proxyStatus);
  const refreshProxyStatus = useDesktopStore((state) => state.refreshProxyStatus);
  const startProxy = useDesktopStore((state) => state.startProxy);
  const stopProxy = useDesktopStore((state) => state.stopProxy);
  const restartProxy = useDesktopStore((state) => state.restartProxy);
  const detectClients = useDesktopStore((state) => state.detectClients);
  const copyText = useDesktopStore((state) => state.copyText);
  const setPage = useDesktopStore((state) => state.setPage);

  useEffect(() => {
    void refreshProxyStatus();
    void detectClients();
  }, [refreshProxyStatus, detectClients]);

  const state: ProxyStatusDTO['state'] = status?.state ?? 'stopped';
  const baseUrl: string = status?.baseUrl ?? 'http://127.0.0.1:45217';
  const listening: boolean = state === 'listening';

  return (
    <Box sx={{ p: 2.25, borderRadius: '14px', border: `1px solid ${VI.paper3}`, backgroundColor: VI.paper2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography sx={{ fontWeight: 800, fontSize: 15 }}>本机代理</Typography>
          <Chip
            size="small"
            label={STATE_TEXT[state]}
            sx={{
              fontSize: 11,
              height: 20,
              color: '#fff',
              backgroundColor: stateColor(state),
            }}
          />
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          {listening ? (
            <Button size="small" startIcon={<StopRounded sx={{ fontSize: 15 }} />} onClick={() => void stopProxy()} sx={{ color: VI.ink2, fontSize: 12 }}>
              停止
            </Button>
          ) : (
            <Button size="small" startIcon={<PlayArrowRounded sx={{ fontSize: 16 }} />} onClick={() => void startProxy()} sx={{ color: VI.ink2, fontSize: 12 }}>
              启动
            </Button>
          )}
          <Button
            size="small"
            startIcon={<RefreshRounded sx={{ fontSize: 15 }} />}
            onClick={() => void restartProxy()}
            sx={{ color: VI.ink2, fontSize: 12 }}
          >
            {state === 'error' ? '重试绑定' : '重启'}
          </Button>
        </Box>
      </Box>

      <Box sx={{ mt: 1.25, display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography className="mono" sx={{ fontSize: 13, fontWeight: 700, color: VI.ink }}>
          {baseUrl}
        </Typography>
        <Button
          size="small"
          startIcon={<ContentCopyRounded sx={{ fontSize: 14 }} />}
          onClick={() => void copyText(baseUrl)}
          sx={{ color: VI.ink3, fontSize: 11, minWidth: 0 }}
        >
          复制
        </Button>
      </Box>

      <Box sx={{ mt: 1, display: 'flex', gap: 2.5, flexWrap: 'wrap' }}>
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          本次请求 <Box component="span" className="mono" sx={{ color: VI.ink, fontWeight: 700 }}>{status?.requestCount ?? 0}</Box> 次
        </Typography>
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          本次额度点 <Box component="span" className="mono" sx={{ color: VI.ink, fontWeight: 700 }}>{formatPoints(status?.pointsSinceStart ?? 0)}</Box>
        </Typography>
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          进行中 {status?.pendingRequests ?? 0}
        </Typography>
      </Box>

      {state === 'error' && (
        <Alert severity="error" sx={{ mt: 1.25, fontSize: 12 }}>
          {status?.errorMessage || '代理绑定失败'}
          <Box sx={{ mt: 0.75 }}>
            <Button size="small" variant="outlined" onClick={() => setPage('settings')} sx={{ fontSize: 11 }}>
              改端口
            </Button>
          </Box>
        </Alert>
      )}

      <Divider sx={{ my: 1.25, borderColor: VI.paper3 }} />
      <Typography variant="caption" sx={{ color: VI.ink3, lineHeight: 1.7 }}>
        上游 {status?.upstreamBase ?? 'https://open.bigmodel.cn/api/anthropic'}；把客户端的
        <Box component="span" className="mono" sx={{ mx: 0.5 }}>ANTHROPIC_BASE_URL</Box>
        指向上面这个地址即可开始计量。端口固定不漂移，被占用时只会报错，不会偷偷换端口。
      </Typography>
    </Box>
  );
}

export default ProxyStatusCard;
