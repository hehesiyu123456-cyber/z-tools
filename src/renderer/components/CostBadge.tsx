import { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Chip, MenuItem, TextField, Typography } from '@mui/material';
import { computeRequestCost } from '../../shared/billing';
import {
  coefficientOf,
  formatPoints,
  isPeakAt,
  MODEL_COEFFICIENTS,
  peakBadge,
  PEAK_END_HOUR,
  PEAK_START_HOUR,
} from '../../shared/quotaRules';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

const FALLBACK_MODEL = 'glm-4.5-air';

/** 系数换算器：按当前计费口径展示；未收录模型必须明确标注「按默认估算」。 */
export function CostBadge(): JSX.Element {
  const settings = useDesktopStore((state) => state.settings);
  const [model, setModel] = useState<string>('GLM-5.3');
  const [requests, setRequests] = useState<number>(10);
  const [inputTokens, setInputTokens] = useState<number>(8000);
  const [outputTokens, setOutputTokens] = useState<number>(2000);
  const [now, setNow] = useState<Date>(new Date());

  useEffect(() => {
    const timer: ReturnType<typeof setInterval> = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const mode = settings?.billing.mode ?? 'prompts';
  const isPeak: boolean = isPeakAt(now.getDay(), now.getHours());
  const known: boolean = Object.prototype.hasOwnProperty.call(MODEL_COEFFICIENTS, model);

  const cost = useMemo(() => {
    const usage = {
      inputTokens: mode === 'points' ? inputTokens : 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: mode === 'points' ? outputTokens : 0,
    };
    return computeRequestCost(
      usage,
      model,
      now,
      settings?.billing ?? { mode: 'prompts', overrides: {}, planTotalsOverride: null },
    );
  }, [model, mode, inputTokens, outputTokens, now, settings]);

  const promptsPoints: number = coefficientOf(known ? model : 'GLM-5.3', isPeak) * Math.max(0, requests);
  const shownPoints: number = mode === 'points' ? cost.points : promptsPoints;
  const fallback: boolean = cost.coefficientSource === 'fallback';

  return (
    <Box sx={{ p: 2.25, borderRadius: '14px', border: `1px solid ${VI.paper3}`, backgroundColor: VI.paper2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
        <Typography sx={{ fontWeight: 800, fontSize: 15 }}>额度点换算</Typography>
        <Box sx={{ display: 'flex', gap: 0.5 }}>
          <Chip
            size="small"
            label={mode === 'prompts' ? '口径：prompts' : '口径：points'}
            sx={{ fontSize: 11, backgroundColor: VI.paper, color: VI.ink2 }}
          />
          <Chip
            size="small"
            label={`当前时段：${peakBadge(isPeak)}`}
            sx={{ fontSize: 11, backgroundColor: isPeak ? VI.flareWash : VI.paper, color: VI.ink2 }}
          />
        </Box>
      </Box>

      <Box sx={{ display: 'flex', gap: 1.5, mt: 1.5, flexWrap: 'wrap', alignItems: 'center' }}>
        <TextField
          select
          size="small"
          label="模型"
          value={model}
          onChange={(event) => setModel(event.target.value)}
          sx={{ minWidth: 190 }}
        >
          {Object.keys(MODEL_COEFFICIENTS).map((name: string) => (
            <MenuItem key={name} value={name}>
              {name}
            </MenuItem>
          ))}
          <MenuItem value={FALLBACK_MODEL}>{FALLBACK_MODEL}（未收录）</MenuItem>
        </TextField>

        {mode === 'prompts' ? (
          <TextField
            size="small"
            label="请求次数"
            type="number"
            value={requests}
            onChange={(event) => setRequests(Math.max(0, Number(event.target.value) || 0))}
            inputProps={{ min: 0 }}
            sx={{ width: 120 }}
          />
        ) : (
          <>
            <TextField
              size="small"
              label="输入 token"
              type="number"
              value={inputTokens}
              onChange={(event) => setInputTokens(Math.max(0, Number(event.target.value) || 0))}
              sx={{ width: 130 }}
            />
            <TextField
              size="small"
              label="输出 token"
              type="number"
              value={outputTokens}
              onChange={(event) => setOutputTokens(Math.max(0, Number(event.target.value) || 0))}
              sx={{ width: 130 }}
            />
          </>
        )}

        <Typography variant="body2" sx={{ color: VI.ink2 }}>
          约{' '}
          <Box component="span" className="mono" sx={{ fontWeight: 800, color: VI.flare }}>
            {formatPoints(shownPoints)}
          </Box>{' '}
          额度点
        </Typography>
      </Box>

      {fallback && (
        <Alert severity="warning" sx={{ mt: 1.25, fontSize: 11.5, py: 0.5 }}>
          该模型未收录系数，按 GLM-5.3 默认估算，可在设置里自定义倍率。
        </Alert>
      )}

      <Box sx={{ display: 'flex', gap: 2.5, mt: 1.25, flexWrap: 'wrap' }}>
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          GLM-5.3：非高峰 1× / 高峰 3×
        </Typography>
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          GLM-5.3-Flash：非高峰 0.4× / 高峰 1.2×
        </Typography>
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          高峰：工作日 {PEAK_START_HOUR}:00–{PEAK_END_HOUR}:00（UTC+8），周末非高峰
        </Typography>
      </Box>
      {mode === 'points' && (
        <Typography variant="caption" sx={{ display: 'block', mt: 0.75, color: VI.ink3, lineHeight: 1.6 }}>
          points：(input×Ci + cached×Cc + cacheCreation×Ci + output×Co) / 10000 × ({isPeak ? '1 高峰' : '0.5 非高峰'})
        </Typography>
      )}
    </Box>
  );
}

export default CostBadge;
