import { useEffect } from 'react';
import { Alert, Box, Button, Chip, Divider, Switch, FormControlLabel, Typography } from '@mui/material';
import ContentCopyRounded from '@mui/icons-material/ContentCopyRounded';
import type { ClientTargetState, ClientTargetStatus } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

const STATE_META: Record<ClientTargetState, { label: string; color: string; bg: string }> = {
  matched: { label: '已接入', color: '#fff', bg: VI.ok },
  mismatched: { label: '指向别处', color: '#fff', bg: VI.warn },
  unset: { label: '未设置', color: '#fff', bg: VI.warn },
  missing: { label: '文件不存在', color: VI.ink2, bg: VI.paper3 },
  unsupported: { label: '需手动', color: VI.ink2, bg: VI.paper3 },
  unreadable: { label: '无法解析', color: '#fff', bg: VI.flare },
};

/** 客户端接入引导：检测列表 + 一键接入/还原 + 可复制片段（每种客户端只改 base url 一项）。 */
export function ClientOnboardingCard(): JSX.Element {
  const clients = useDesktopStore((state) => state.clients);
  const guide = useDesktopStore((state) => state.guide);
  const detectClients = useDesktopStore((state) => state.detectClients);
  const adoptClient = useDesktopStore((state) => state.adoptClient);
  const restoreClient = useDesktopStore((state) => state.restoreClient);
  const copyText = useDesktopStore((state) => state.copyText);
  const settings = useDesktopStore((state) => state.settings);
  const setSettings = useDesktopStore((state) => state.setSettings);

  useEffect(() => {
    void detectClients();
  }, [detectClients]);

  return (
    <Box sx={{ p: 2.25, borderRadius: '14px', border: `1px solid ${VI.paper3}`, backgroundColor: VI.paper2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box>
          <Typography sx={{ fontWeight: 800, fontSize: 15 }}>客户端接入</Typography>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            只改写各客户端里的 base url 一项（Claude Code / Codex / ZCode / WorkBuddy），其余键一字不动；写入前自动备份
          </Typography>
        </Box>
        <Button size="small" onClick={() => void detectClients()} sx={{ color: VI.ink2, fontSize: 12 }}>
          重新检测
        </Button>
      </Box>

      <Box sx={{ mt: 1.5, display: 'flex', flexDirection: 'column', gap: 1 }}>
        {clients.map((item: ClientTargetStatus) => {
          const meta = STATE_META[item.state];
          return (
            <Box key={item.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
              <Chip size="small" label={meta.label} sx={{ fontSize: 10.5, height: 20, color: meta.color, backgroundColor: meta.bg }} />
              <Typography sx={{ fontSize: 12.5, fontWeight: 700, color: VI.ink, minWidth: 150 }}>
                {item.label}
              </Typography>
              <Typography className="mono" sx={{ fontSize: 11, color: VI.ink3, flex: 1, minWidth: 140 }}>
                {item.currentValue ?? item.path ?? '—'}
              </Typography>
              {item.adoptable && item.state !== 'matched' && (
                <Button
                  size="small"
                  variant="outlined"
                  // 「创建并接入」本身即是用户的显式授权，才允许新建缺失的 settings.json
                  onClick={() => void adoptClient(item.id, item.state === 'missing')}
                  sx={{ fontSize: 11, minWidth: 0 }}
                >
                  {item.state === 'missing' ? '创建并接入' : '一键接入'}
                </Button>
              )}
              {item.backupPath && (
                <Button
                  size="small"
                  onClick={() => void restoreClient(item.id)}
                  sx={{ fontSize: 11, minWidth: 0, color: VI.ink3 }}
                >
                  还原
                </Button>
              )}
            </Box>
          );
        })}
      </Box>

      <Typography variant="caption" sx={{ display: 'block', mt: 1, color: VI.ink3, lineHeight: 1.7 }}>
        默认不会创建不存在的 settings.json；只有点「创建并接入」才会新建最小 {'{ "env": { "ANTHROPIC_BASE_URL": "…" } }'}。
        Codex 会在缺失时新建最小 provider 段；ZCode 需先在应用内添加提供方。
      </Typography>

      <Divider sx={{ my: 1.25, borderColor: VI.paper3 }} />

      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          接入片段（Cursor / Cline / Trae 等 GUI 客户端请手动填写）
        </Typography>
        <Button
          size="small"
          startIcon={<ContentCopyRounded sx={{ fontSize: 14 }} />}
          onClick={() => void copyText(guide?.snippet ?? '')}
          sx={{ color: VI.ink3, fontSize: 11 }}
        >
          复制片段
        </Button>
      </Box>
      <Box
        component="pre"
        sx={{
          mt: 0.75,
          p: 1.25,
          m: 0,
          borderRadius: '10px',
          backgroundColor: VI.paper,
          border: `1px solid ${VI.paper3}`,
          fontSize: 11,
          lineHeight: 1.65,
          color: VI.ink2,
          overflowX: 'auto',
          whiteSpace: 'pre-wrap',
        }}
      >
        {guide?.snippet ?? 'ANTHROPIC_BASE_URL=http://127.0.0.1:45217'}
      </Box>

      <FormControlLabel
        sx={{ mt: 1 }}
        control={
          <Switch
            size="small"
            checked={settings?.autoRewritePortOnAdopt ?? true}
            onChange={(event) => void setSettings({ autoRewritePortOnAdopt: event.target.checked })}
          />
        }
        label={<Typography variant="caption">改端口时联动改写已接入的客户端地址（只改精确匹配旧地址的条目）</Typography>}
      />

      <Alert severity="info" sx={{ mt: 1.25, fontSize: 11.5, py: 0.25 }}>
        改完请重启客户端生效。K 仍填你自己的，代理原样透传，不读取也不记录。
      </Alert>
    </Box>
  );
}

export default ClientOnboardingCard;
