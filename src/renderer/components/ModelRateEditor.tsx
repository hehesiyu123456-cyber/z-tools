import { useEffect, useState } from 'react';
import { Box, Button, IconButton, TextField, Tooltip, Typography } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import type { BillingConfig, ModelRateOverride } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

interface RateRow {
  model: string;
  normal: string;
  peak: string;
  input: string;
  cachedInput: string;
  output: string;
}

function numberOrUndefined(value: string): number | undefined {
  if (value.trim() === '') return undefined;
  const parsed: number = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function toRow(model: string, override: ModelRateOverride): RateRow {
  return {
    model,
    normal: override.prompts ? String(override.prompts.normal) : '',
    peak: override.prompts ? String(override.prompts.peak) : '',
    input: override.points?.input !== undefined ? String(override.points.input) : '',
    cachedInput: override.points?.cachedInput !== undefined ? String(override.points.cachedInput) : '',
    output: override.points?.output !== undefined ? String(override.points.output) : '',
  };
}

/** 模型倍率覆盖编辑：prompts 双档 / points 三系数，留空即回落内置，可恢复默认。 */
export function ModelRateEditor(): JSX.Element {
  const settings = useDesktopStore((state) => state.settings);
  const setSettings = useDesktopStore((state) => state.setSettings);
  const [rows, setRows] = useState<RateRow[]>([]);

  useEffect(() => {
    if (!settings) return;
    setRows(
      Object.entries(settings.billing.overrides ?? {}).map(([model, override]) =>
        toRow(model, override),
      ),
    );
  }, [settings]);

  const update = (index: number, field: keyof RateRow, value: string): void => {
    setRows((current: RateRow[]) =>
      current.map((row: RateRow, position: number) =>
        position === index ? { ...row, [field]: value } : row,
      ),
    );
  };

  const save = (): void => {
    if (!settings) return;
    const overrides: Record<string, ModelRateOverride> = {};
    for (const row of rows) {
      const model: string = row.model.trim();
      if (!model) continue;
      const override: ModelRateOverride = {};
      const normal: number | undefined = numberOrUndefined(row.normal);
      const peak: number | undefined = numberOrUndefined(row.peak);
      if (normal !== undefined || peak !== undefined) {
        override.prompts = {
          normal: normal ?? 0,
          peak: peak ?? 0,
        };
      }
      const input: number | undefined = numberOrUndefined(row.input);
      const cachedInput: number | undefined = numberOrUndefined(row.cachedInput);
      const output: number | undefined = numberOrUndefined(row.output);
      if (input !== undefined || cachedInput !== undefined || output !== undefined) {
        override.points = {
          input,
          cachedInput,
          output,
        };
      }
      overrides[model] = override;
    }
    const billing: BillingConfig = { ...settings.billing, overrides };
    void setSettings({ billing });
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography sx={{ fontSize: 13, fontWeight: 700, color: VI.ink }}>模型倍率覆盖（留空 = 用内置值）</Typography>
        <Box sx={{ display: 'flex', gap: 0.5 }}>
          <Button
            size="small"
            startIcon={<AddRounded sx={{ fontSize: 16 }} />}
            onClick={() =>
              setRows((current: RateRow[]) => [
                ...current,
                { model: '', normal: '', peak: '', input: '', cachedInput: '', output: '' },
              ])
            }
            sx={{ fontSize: 12 }}
          >
            加一行
          </Button>
          <Button
            size="small"
            onClick={() => {
              setRows([]);
              if (settings) void setSettings({ billing: { ...settings.billing, overrides: {} } });
            }}
            sx={{ fontSize: 12, color: VI.ink3 }}
          >
            恢复默认
          </Button>
        </Box>
      </Box>

      <Box sx={{ mt: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
        {rows.length === 0 && (
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            当前全部使用内置系数：GLM-5.3（1×/3×）、GLM-5.3-Flash（0.4×/1.2×）。未收录的模型会按 GLM-5.3 估算并在界面标注。
          </Typography>
        )}
        {rows.map((row: RateRow, index: number) => (
          <Box key={`row-${index}`} sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
            <TextField
              size="small"
              label="模型"
              value={row.model}
              onChange={(event) => update(index, 'model', event.target.value)}
              sx={{ width: 150 }}
            />
            <TextField
              size="small"
              label="prompts 非高峰"
              type="number"
              value={row.normal}
              onChange={(event) => update(index, 'normal', event.target.value)}
              sx={{ width: 130 }}
            />
            <TextField
              size="small"
              label="prompts 高峰"
              type="number"
              value={row.peak}
              onChange={(event) => update(index, 'peak', event.target.value)}
              sx={{ width: 130 }}
            />
            <TextField
              size="small"
              label="points input"
              type="number"
              value={row.input}
              onChange={(event) => update(index, 'input', event.target.value)}
              sx={{ width: 120 }}
            />
            <TextField
              size="small"
              label="points cached"
              type="number"
              value={row.cachedInput}
              onChange={(event) => update(index, 'cachedInput', event.target.value)}
              sx={{ width: 130 }}
            />
            <TextField
              size="small"
              label="points output"
              type="number"
              value={row.output}
              onChange={(event) => update(index, 'output', event.target.value)}
              sx={{ width: 130 }}
            />
            <Tooltip title="删除该行">
              <IconButton
                size="small"
                onClick={() => setRows((current: RateRow[]) => current.filter((_item, position) => position !== index))}
                sx={{ color: VI.ink3 }}
              >
                <DeleteOutlineRounded sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
          </Box>
        ))}
      </Box>

      <Box sx={{ mt: 1 }}>
        <Button size="small" variant="outlined" onClick={save} sx={{ fontSize: 12 }}>
          保存倍率
        </Button>
      </Box>
    </Box>
  );
}

export default ModelRateEditor;
