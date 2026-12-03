import {
  Alert,
  Box,
  Button,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import FileDownloadOutlined from '@mui/icons-material/FileDownloadOutlined';
import type { LedgerRowDTO } from '../../shared/ipcTypes';
import { formatPoints, sourceLabel } from '../../shared/quotaRules';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

const EVENT_LABELS: Record<LedgerRowDTO['event'], string> = {
  snapshot: '快照',
  replenish: '5h 回补',
  reset: '周重置',
};

type UsageView = 'snapshot' | 'request';

function localTime(iso: string): string {
  const date: Date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}

/** 右栏·中：快照视图（套餐余量差值）+ 请求明细视图（代理实测）。 */
export function MyUsageCard(): JSX.Element {
  const rows = useDesktopStore((state) => state.rows);
  const selectedId = useDesktopStore((state) => state.selectedId);
  const exportCsv = useDesktopStore((state) => state.exportCsv);
  const [view, setView] = useState<UsageView>('snapshot');

  const snapshotRows: LedgerRowDTO[] = rows.filter((row: LedgerRowDTO) => row.kind !== 'request');
  const requestRows: LedgerRowDTO[] = rows.filter((row: LedgerRowDTO) => row.kind === 'request');
  const visible: LedgerRowDTO[] = (view === 'snapshot' ? snapshotRows : requestRows).slice().reverse();

  return (
    <Box sx={{ p: 2.25, borderRadius: '14px', border: `1px solid ${VI.paper3}`, backgroundColor: VI.paper2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
        <Box>
          <Typography sx={{ fontWeight: 800, fontSize: 16 }}>我的使用记录</Typography>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            {view === 'snapshot' ? '每次快照的差值按本地账本归集' : '代理实测的每一次请求（含 token 与额度点）'}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={view}
            onChange={(_event, value: UsageView | null) => {
              if (value) setView(value);
            }}
            sx={{ '& .MuiToggleButton-root': { py: 0.2, px: 1, fontSize: 11, textTransform: 'none' } }}
          >
            <ToggleButton value="snapshot">快照视图</ToggleButton>
            <ToggleButton value="request">请求明细（代理实测）</ToggleButton>
          </ToggleButtonGroup>
          <Chip
            size="small"
            label={view === 'snapshot' ? sourceLabel('personal', 'estimated') : '个人级 · 代理实测 · API 原样透传'}
            sx={{ backgroundColor: VI.flareWash, color: VI.ink2, fontSize: 11 }}
          />
          {view === 'snapshot' && (
            <Chip
              size="small"
              label="估算 · 按快照差归因"
              sx={{ backgroundColor: VI.paper, color: VI.ink2, fontSize: 11 }}
            />
          )}
          <Button
            size="small"
            disabled={!selectedId}
            startIcon={<FileDownloadOutlined sx={{ fontSize: 16 }} />}
            onClick={() => void exportCsv(selectedId)}
            sx={{ color: VI.ink2, fontSize: 12, minWidth: 0 }}
          >
            导出 CSV
          </Button>
        </Box>
      </Box>

      {visible.length === 0 ? (
        <Alert severity="info" sx={{ mt: 2, fontSize: 13 }}>
          {view === 'snapshot'
            ? '尚无快照记录。添加 K 并建立基线后，每轮差值会自动记入本地账本。'
            : '尚无代理实测请求。把客户端 base url 指向本机代理后，每次请求都会逐条记账。'}
        </Alert>
      ) : (
        <Box sx={{ mt: 1.5, maxHeight: 260, overflowY: 'auto' }}>
          {view === 'snapshot' ? (
            <Table size="small" stickyHeader>
              <TableHead>
                <TableRow>
                  {['时间', '事件', '5h 已用', '周已用', '5h 差值', '周差值'].map((label: string, index: number) => (
                    <TableCell
                      key={label}
                      align={index >= 2 ? 'right' : 'left'}
                      sx={{ fontSize: 11, color: VI.ink3, backgroundColor: VI.paper2 }}
                    >
                      {label}
                    </TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {visible.map((row: LedgerRowDTO) => (
                  <TableRow key={row.id}>
                    <TableCell className="mono" sx={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                      {localTime(row.ts)}
                    </TableCell>
                    <TableCell sx={{ fontSize: 11 }}>
                      {row.event === 'snapshot' ? (
                        EVENT_LABELS[row.event]
                      ) : (
                        <Chip
                          size="small"
                          label={EVENT_LABELS[row.event]}
                          sx={{ fontSize: 10, height: 20, backgroundColor: VI.flareWash, color: VI.ink2 }}
                        />
                      )}
                      {row.attribution === 'pending' && (
                        <Chip
                          size="small"
                          label="待确认"
                          sx={{ ml: 0.5, fontSize: 10, height: 20, backgroundColor: '#FFF3CD', color: '#7A5200' }}
                        />
                      )}
                      {row.event !== 'snapshot' && (
                        <Typography
                          variant="caption"
                          sx={{ display: 'block', mt: 0.25, color: VI.ink3, fontSize: 10, whiteSpace: 'nowrap' }}
                        >
                          本轮不记消耗（{row.event === 'replenish' ? '5h 滚动回补' : '7 天重置'}）
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell align="right" className="mono" sx={{ fontSize: 11 }}>
                      {formatPoints(row.fiveHourUsedPoints)}
                    </TableCell>
                    <TableCell align="right" className="mono" sx={{ fontSize: 11 }}>
                      {formatPoints(row.weeklyUsedPoints)}
                    </TableCell>
                    <TableCell align="right" className="mono" sx={{ fontSize: 11 }}>
                      +{formatPoints(row.deltaFiveHour)}
                    </TableCell>
                    <TableCell align="right" className="mono" sx={{ fontSize: 11, fontWeight: 700 }}>
                      +{formatPoints(row.deltaWeekly)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <Table size="small" stickyHeader>
              <TableHead>
                <TableRow>
                  {['时间', '模型', '输入', '缓存', '输出', '额度点', '口径'].map((label: string, index: number) => (
                    <TableCell
                      key={label}
                      align={index >= 2 ? 'right' : 'left'}
                      sx={{ fontSize: 11, color: VI.ink3, backgroundColor: VI.paper2 }}
                    >
                      {label}
                    </TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {visible.map((row: LedgerRowDTO) => (
                  <TableRow key={row.id}>
                    <TableCell className="mono" sx={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                      {localTime(row.ts)}
                    </TableCell>
                    <TableCell sx={{ fontSize: 11 }}>{row.model ?? '—'}</TableCell>
                    <TableCell align="right" className="mono" sx={{ fontSize: 11 }}>
                      {row.usage?.inputTokens ?? 0}
                    </TableCell>
                    <TableCell align="right" className="mono" sx={{ fontSize: 11 }}>
                      {(row.usage?.cachedInputTokens ?? 0) + (row.usage?.cacheCreationTokens ?? 0)}
                    </TableCell>
                    <TableCell align="right" className="mono" sx={{ fontSize: 11 }}>
                      {row.usage?.outputTokens ?? 0}
                    </TableCell>
                    <TableCell align="right" className="mono" sx={{ fontSize: 11, fontWeight: 700 }}>
                      {formatPoints(row.points ?? 0)}
                    </TableCell>
                    <TableCell align="right" sx={{ fontSize: 10.5, color: VI.ink3 }}>
                      {row.billingMode === 'points' ? 'points' : 'prompts'}
                      {row.isPeak ? ' · 高峰' : ''}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Box>
      )}

      <Typography variant="caption" sx={{ display: 'block', mt: 1.5, color: VI.ink3, lineHeight: 1.6 }}>
        {view === 'snapshot'
          ? '个人级数据为“套餐余量按快照差归因”的估算，非官方个人计量；估算粒度受接口精度限制，跨设备并发本地不可测。多 K 同窗口活跃时标“待确认”，不擅自判定归属。'
          : '请求明细来自本机代理实测：只记录 token 数与模型名，不保存请求体和 K。额度点按当前计费口径计算，口径可在设置里切换。'}
      </Typography>
    </Box>
  );
}

export default MyUsageCard;
