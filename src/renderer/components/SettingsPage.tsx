import { useEffect, useState } from 'react';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Divider,
  FormControlLabel,
  MenuItem,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { AppSettings, BillingMode, TierName, UpdateConfig } from '../../shared/ipcTypes';
import { fairShare, formatPoints, quotasForTier } from '../../shared/quotaRules';
import { DEFAULT_GITHUB_BASE, DEFAULT_SELF_HOSTED_BASE } from '../../shared/updateDefaults';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';
import { BillingModeNote } from './BillingModeNote';
import { ModelRateEditor } from './ModelRateEditor';

const TIERS: readonly TierName[] = ['Lite', 'Pro', 'Max'];
/** 上游路由选项：auto 排第一（推荐），按请求路径的协议族自动选端点。 */
const UPSTREAMS: Array<{ value: AppSettings['proxyUpstream']; label: string }> = [
  { value: 'auto', label: '自动（按协议路径判断）' },
  { value: 'anthropic', label: 'Anthropic 端点（/api/anthropic）' },
  { value: 'coding', label: 'Coding 端点（/api/coding/paas/v4）' },
  { value: 'custom', label: '自定义' },
];

function SectionTitle({ title, hint }: { title: string; hint?: string }): JSX.Element {
  return (
    <Box>
      <Typography sx={{ fontWeight: 800, fontSize: 14, color: VI.ink }}>{title}</Typography>
      {hint && (
        <Typography variant="caption" sx={{ color: VI.ink3, lineHeight: 1.7 }}>
          {hint}
        </Typography>
      )}
    </Box>
  );
}

/** 设置页：套餐 / 代理 / 计费口径与倍率 / 双更新源 / 客户端接入开关 / 自检入口。 */
export function SettingsPage(): JSX.Element {
  const settings = useDesktopStore((state) => state.settings);
  const setSettings = useDesktopStore((state) => state.setSettings);
  const error = useDesktopStore((state) => state.error);
  const clearError = useDesktopStore((state) => state.clearError);
  const setPage = useDesktopStore((state) => state.setPage);

  const [tier, setTier] = useState<TierName>('Max');
  const [carpoolSize, setCarpoolSize] = useState<number>(2);
  const [minutes, setMinutes] = useState<number>(5);
  const [defaultCapPct, setDefaultCapPct] = useState<number>(100);
  const [autoLaunch, setAutoLaunch] = useState<boolean>(false);

  const [proxyEnabled, setProxyEnabled] = useState<boolean>(true);
  const [proxyPort, setProxyPort] = useState<number>(45217);
  const [proxyUpstream, setProxyUpstream] = useState<AppSettings['proxyUpstream']>('anthropic');
  const [proxyUpstreamCustom, setProxyUpstreamCustom] = useState<string>('');

  const [mode, setMode] = useState<BillingMode>('prompts');
  const [githubBase, setGithubBase] = useState<string>(DEFAULT_GITHUB_BASE);
  const [selfHostedBase, setSelfHostedBase] = useState<string>(DEFAULT_SELF_HOSTED_BASE);

  useEffect(() => {
    if (!settings) return;
    setTier(settings.tier);
    setCarpoolSize(settings.carpoolSize);
    setMinutes(Math.round(settings.refreshIntervalMs / 60_000));
    setDefaultCapPct(Math.round(settings.defaultCapPct * 100));
    setAutoLaunch(settings.autoLaunch);
    setProxyEnabled(settings.proxyEnabled);
    setProxyPort(settings.proxyPort);
    setProxyUpstream(settings.proxyUpstream);
    setProxyUpstreamCustom(settings.proxyUpstreamCustom);
    setMode(settings.billing.mode);
    setGithubBase(settings.update.githubBase);
    setSelfHostedBase(settings.update.selfHostedBase);
  }, [settings]);

  const save = (): void => {
    clearError();
    const update: UpdateConfig = {
      githubBase: githubBase.trim(),
      selfHostedBase: selfHostedBase.trim(),
      order: settings?.update.order ?? ['github', 'selfhosted'],
    };
    const partial: Partial<AppSettings> = {
      tier,
      carpoolSize: Math.min(10, Math.max(1, Math.round(carpoolSize))),
      refreshIntervalMs: Math.min(1_440, Math.max(1, Math.round(minutes))) * 60_000,
      defaultCapPct: Math.min(1, Math.max(0.01, defaultCapPct / 100)),
      autoLaunch,
      proxyEnabled,
      proxyPort: Math.round(proxyPort),
      proxyUpstream,
      proxyUpstreamCustom: proxyUpstreamCustom.trim(),
      billing: { ...(settings?.billing ?? { overrides: {}, planTotalsOverride: null, mode }), mode },
      update,
    };
    void setSettings(partial);
  };

  const totals = quotasForTier(tier);

  return (
    <Box sx={{ p: 3, maxWidth: 780, width: '100%', overflowY: 'auto' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Box>
          <Typography sx={{ fontWeight: 800, fontSize: 20 }}>设置</Typography>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            所有配置保存在本机，不上传服务器
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 0.5 }}>
          <Button onClick={() => setPage('selfcheck')} sx={{ color: VI.ink2 }}>
            一键自检
          </Button>
          <Button onClick={() => setPage('main')} sx={{ color: VI.ink2 }}>
            返回
          </Button>
        </Box>
      </Box>

      <Box sx={{ mt: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <SectionTitle
          title="套餐与刷新"
          hint={`当前档位总量：周 ${formatPoints(totals.weekly)} / 5h ${formatPoints(
            totals.fiveHour,
          )} 额度点 · 公平份额参考线 S = T/N = ${formatPoints(fairShare(totals.weekly, carpoolSize))} 点`}
        />
        <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
          <TextField
            select
            label="默认套餐档位"
            value={tier}
            onChange={(event) => setTier(event.target.value as TierName)}
            sx={{ minWidth: 180 }}
          >
            {TIERS.map((item: TierName) => (
              <MenuItem key={item} value={item}>
                {item}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            label="套餐人数 N"
            type="number"
            value={carpoolSize}
            onChange={(event) => setCarpoolSize(Number(event.target.value) || 1)}
            inputProps={{ min: 1, max: 10 }}
            sx={{ width: 150 }}
          />
          <TextField
            label="刷新间隔（分钟）"
            type="number"
            value={minutes}
            onChange={(event) => setMinutes(Number(event.target.value) || 1)}
            inputProps={{ min: 1, max: 1440 }}
            sx={{ width: 170 }}
          />
          <TextField
            label="新 K 默认上限 p (%)"
            type="number"
            value={defaultCapPct}
            onChange={(event) => setDefaultCapPct(Number(event.target.value) || 1)}
            inputProps={{ min: 1, max: 100 }}
            sx={{ width: 180 }}
          />
        </Box>
        <FormControlLabel
          control={<Switch checked={autoLaunch} onChange={(event) => setAutoLaunch(event.target.checked)} />}
          label="开机自动启动"
        />

        <Divider sx={{ borderColor: VI.paper3 }} />

        <SectionTitle
          title="本机代理"
          hint="固定端口 127.0.0.1:port，被占用只会报错不会换端口；改端口后先绑定成功，再联动改写已接入的客户端地址。"
        />
        <FormControlLabel
          control={
            <Switch checked={proxyEnabled} onChange={(event) => setProxyEnabled(event.target.checked)} />
          }
          label="启动本机代理（默认开启）"
        />
        <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
          <TextField
            label="代理端口"
            type="number"
            value={proxyPort}
            onChange={(event) => setProxyPort(Number(event.target.value) || 45217)}
            inputProps={{ min: 1024, max: 65535 }}
            sx={{ width: 160 }}
            helperText="1024–65535"
          />
          <TextField
            select
            label="上游地址"
            value={proxyUpstream}
            onChange={(event) => setProxyUpstream(event.target.value as AppSettings['proxyUpstream'])}
            sx={{ minWidth: 220, maxWidth: 380 }}
            helperText="自动模式：Claude Code 这类走 /v1/messages 的客户端打到 Anthropic 端点，Codex / Trae / WorkBuddy / ZCode(Chat 协议) 这类走 /chat/completions 的客户端打到 Coding 端点。"
          >
            {UPSTREAMS.map((item) => (
              <MenuItem key={item.value} value={item.value}>
                {item.label}
              </MenuItem>
            ))}
          </TextField>
          {proxyUpstream === 'custom' && (
            <TextField
              label="自定义上游（HTTPS）"
              value={proxyUpstreamCustom}
              onChange={(event) => setProxyUpstreamCustom(event.target.value)}
              sx={{ minWidth: 300 }}
              placeholder="https://example.com/api"
            />
          )}
        </Box>

        <Divider sx={{ borderColor: VI.paper3 }} />

        <SectionTitle
          title="计费口径"
          hint="默认 prompts（V2 按次口径，贴合 V2 Max 实际扣减）；points 为 V3 的 token 加权口径。口径切换立即生效，只影响本机估算，不改官方额度。"
        />
        <TextField
          select
          label="口径"
          value={mode}
          onChange={(event) => setMode(event.target.value as BillingMode)}
          sx={{ minWidth: 260 }}
          helperText="prompts：额度点 = 请求次数 × 系数；points：(input×Ci + cached×Cc + cacheCreation×Ci + output×Co)/10000 × (高峰1/非高峰0.5)"
        >
          <MenuItem value="prompts">prompts（次数 × 系数）</MenuItem>
          <MenuItem value="points">points（token 加权）</MenuItem>
        </TextField>
        <BillingModeNote mode={mode} />
        <ModelRateEditor />

        <Divider sx={{ borderColor: VI.paper3 }} />

        <Accordion
          disableGutters
          elevation={0}
          sx={{
            background: 'transparent',
            border: `1px solid ${VI.paper3}`,
            borderRadius: 2,
            '&:before': { display: 'none' },
          }}
        >
          <AccordionSummary expandIcon={<ExpandMoreIcon sx={{ color: VI.ink3 }} />}>
            <Box>
              <Typography sx={{ fontWeight: 800, fontSize: 14, color: VI.ink }}>
                高级：更新源（一般不用改）
              </Typography>
              <Typography variant="caption" sx={{ color: VI.ink3, lineHeight: 1.7 }}>
                已内置两个官方地址。检查更新时会两个都查一次，自动取版本更高者下载，无需手动选择。
              </Typography>
            </Box>
          </AccordionSummary>
          <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <TextField
              label="GitHub 更新地址"
              fullWidth
              value={githubBase}
              onChange={(event) => setGithubBase(event.target.value)}
              placeholder="https://github.com/<owner>/<repo>/releases/latest/download/"
              helperText="内置默认已填好；非空必须形如 .../releases/latest/download/"
            />
            <TextField
              label="自建更新地址（仅 HTTPS）"
              fullWidth
              value={selfHostedBase}
              onChange={(event) => setSelfHostedBase(event.target.value)}
              helperText="内置默认 https://flamehalberd.top/updates/ ；仅允许 flamehalberd.top 及其子域"
            />
          </AccordionDetails>
        </Accordion>

        {error && (
          <Alert severity="error" sx={{ fontSize: 12 }}>
            {error}
          </Alert>
        )}

        <Box>
          <Button variant="contained" onClick={save}>
            保存设置
          </Button>
        </Box>
      </Box>
    </Box>
  );
}

export default SettingsPage;
