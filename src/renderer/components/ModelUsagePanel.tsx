import { Box, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import ReactECharts from 'echarts-for-react';
import type { EChartsOption } from 'echarts';
import { useMemo } from 'react';
import type { ModelUsageDTO, UsageRange } from '../../shared/ipcTypes';
import { MONO_FONT, VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

const RANGE_OPTIONS: Array<{ value: UsageRange; label: string }> = [
  { value: 'today', label: '今日' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
];

/** 四个主模型的固定色（暖纸/墨色体系）；新模型走哈希兜底，保证同一模型颜色永不漂移。 */
const MODEL_COLORS: Record<string, string> = {
  'GLM-5.4': VI.flare,
  'GLM-5.3': VI.ink,
  'GLM-5.3-Flash': VI.ok,
  'GLM-5.3-FlashX': VI.warn,
};

const FALLBACK_COLORS: readonly string[] = [VI.ink2, VI.ink3, VI.flareDeep, VI.warn, VI.ok, VI.paper3];

function colorOf(model: string): string {
  const fixed: string | undefined = MODEL_COLORS[model];
  if (fixed) return fixed;
  let hash: number = 0;
  for (let index: number = 0; index < model.length; index += 1) {
    hash = (hash * 31 + model.charCodeAt(index)) >>> 0;
  }
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length];
}

/** 轴/指标统一用 K/M/B，避免 1,234,567 这种长串挤压布局。 */
function formatTokens(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const absolute: number = Math.abs(value);
  if (absolute >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (absolute >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (absolute >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return String(Math.round(value));
}

function formatPct(ratio: number): string {
  if (!Number.isFinite(ratio)) return '0%';
  return `${(ratio * 100).toFixed(1)}%`;
}

function buildOption(usage: ModelUsageDTO | null): EChartsOption {
  const days: string[] = usage?.days ?? [];
  const labels: string[] = days.map((day: string) => (days.length === 1 ? '今天' : day.slice(5)));
  return {
    grid: { left: 4, right: 10, top: 32, bottom: 0, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: VI.paper,
      borderColor: VI.paper3,
      borderWidth: 1,
      textStyle: { color: VI.ink2, fontSize: 11 },
      valueFormatter: (value: unknown) => `${formatTokens(Number(value))} tokens`,
    },
    legend: {
      type: 'scroll',
      top: 0,
      itemWidth: 9,
      itemHeight: 9,
      itemGap: 10,
      textStyle: { color: VI.ink2, fontSize: 11 },
    },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: VI.paper3 } },
      axisTick: { show: false },
      axisLabel: { color: VI.ink3, fontSize: 10, interval: days.length > 15 ? 4 : 0 },
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: VI.paper3, type: 'dashed' } },
      axisLabel: {
        color: VI.ink3,
        fontSize: 10,
        formatter: (value: number) => formatTokens(value),
      },
    },
    series: (usage?.series ?? []).map((item) => ({
      name: item.model,
      type: 'bar' as const,
      stack: 'tokens',
      barMaxWidth: 26,
      itemStyle: { color: colorOf(item.model) },
      emphasis: { focus: 'series' as const },
      data: item.data,
    })),
  };
}

/** 单个指标卡：label / 主数值 / 一句口径说明。 */
function Metric(props: { label: string; value: string; hint: string }): JSX.Element {
  return (
    <Box
      sx={{
        flex: '1 1 140px',
        minWidth: 132,
        p: 1.25,
        borderRadius: '10px',
        border: `1px solid ${VI.paper3}`,
        backgroundColor: VI.paper,
      }}
    >
      <Typography variant="caption" sx={{ display: 'block', color: VI.ink3, fontSize: 11 }}>
        {props.label}
      </Typography>
      <Typography
        sx={{ fontFamily: MONO_FONT, fontWeight: 800, fontSize: 18, color: VI.ink, lineHeight: 1.35 }}
      >
        {props.value}
      </Typography>
      <Typography variant="caption" sx={{ display: 'block', color: VI.ink3, fontSize: 10 }}>
        {props.hint}
      </Typography>
    </Box>
  );
}

/** 右栏·按模型用量：今日 / 近 7 天 / 近 30 天，堆叠柱按模型拆分。 */
export function ModelUsagePanel(): JSX.Element {
  const usage = useDesktopStore((state) => state.modelUsage);
  const range = useDesktopStore((state) => state.modelUsageRange);
  const loading = useDesktopStore((state) => state.usageLoading);
  const setUsageRange = useDesktopStore((state) => state.setUsageRange);

  const option: EChartsOption = useMemo(() => buildOption(usage), [usage]);
  const dayCount: number = usage?.days.length ?? 0;

  return (
    <Box
      sx={{ p: 2.25, borderRadius: '14px', border: `1px solid ${VI.paper3}`, backgroundColor: VI.paper2 }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 1,
          flexWrap: 'wrap',
        }}
      >
        <Box>
          <Typography sx={{ fontWeight: 800, fontSize: 16 }}>按模型用量</Typography>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            只统计本机代理实测的 token 数，按本机日期分桶，不保存请求体
          </Typography>
        </Box>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={range}
          onChange={(_event, value: UsageRange | null) => {
            if (value) void setUsageRange(value);
          }}
          sx={{ '& .MuiToggleButton-root': { py: 0.2, px: 1, fontSize: 11, textTransform: 'none' } }}
        >
          {RANGE_OPTIONS.map((item) => (
            <ToggleButton key={item.value} value={item.value}>
              {item.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Box>

      {usage && usage.requestCount > 0 ? (
        <>
          <Box sx={{ mt: 1.75, display: 'flex', gap: 1.25, flexWrap: 'wrap' }}>
            <Metric
              label="总 Token"
              value={formatTokens(usage.summary.totalTokens)}
              hint={dayCount === 1 ? '今日累计' : `近 ${dayCount} 天累计`}
            />
            <Metric
              label="日均 Token"
              value={formatTokens(usage.summary.avgPerDay)}
              hint={dayCount === 1 ? '今日' : `按 ${dayCount} 天平均`}
            />
            <Metric
              label="缓存命中率"
              value={formatPct(usage.summary.cacheHitRate)}
              hint="缓存读 /（输入 + 缓存读）"
            />
            <Metric
              label="非高峰占比"
              value={formatPct(usage.summary.offPeakRatio)}
              hint="按请求条数统计"
            />
          </Box>

          <Box sx={{ mt: 1.5, height: 240, opacity: loading ? 0.55 : 1, transition: 'opacity .2s' }}>
            <ReactECharts
              option={option}
              notMerge
              lazyUpdate
              style={{ height: '100%', width: '100%' }}
              opts={{ renderer: 'canvas' }}
            />
          </Box>

          <Typography
            variant="caption"
            sx={{ display: 'block', mt: 1, color: VI.ink3, lineHeight: 1.6 }}
          >
            模型排行：
            {usage.models
              .map(
                (item, index: number) =>
                  `${index + 1}. ${item.model} ${formatTokens(item.total)}（输入 ${formatTokens(
                    item.input,
                  )} / 缓存 ${formatTokens(item.cacheRead)} / 输出 ${formatTokens(item.output)}）`,
              )
              .join(' · ')}
          </Typography>
          <Typography
            variant="caption"
            sx={{ display: 'block', mt: 0.5, color: VI.ink3, fontSize: 10 }}
          >
            共 {usage.requestCount} 次请求；缓存写入 token 计入总量但不算命中。
          </Typography>
        </>
      ) : (
        <Box
          sx={{
            mt: 2,
            p: 2,
            borderRadius: '10px',
            border: `1px dashed ${VI.paper3}`,
            backgroundColor: VI.paper,
          }}
        >
          <Typography sx={{ fontSize: 13, color: VI.ink2 }}>
            还没有请求记录。把客户端指向本机代理后，这里会自动按模型统计。
          </Typography>
        </Box>
      )}
    </Box>
  );
}

export default ModelUsagePanel;
