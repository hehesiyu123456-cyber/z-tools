import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Typography,
} from '@mui/material';
import { keyframes } from '@emotion/react';
import ChevronLeftOutlined from '@mui/icons-material/ChevronLeftOutlined';
import ChevronRightOutlined from '@mui/icons-material/ChevronRightOutlined';
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import { useEffect, useMemo, useState } from 'react';
import type { NoticeDTO, NoticeLevel } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

/** 已关闭公告的本地名单：只存 id，不上传、不写主进程文件。 */
const DISMISS_KEY = 'zt.dismissedNotices';
/** 超过这个长度才跑马灯：短文案静止更稳，也不至于把 4 个字来回拽。 */
const MARQUEE_MIN_CHARS = 44;

const marquee = keyframes`
  from {
    transform: translateX(0);
  }
  to {
    transform: translateX(-50%);
  }
`;

interface LevelStyle {
  label: string;
  text: string;
  background: string;
  weight: number;
}

/** 三级配色全部取自 VI；强调色只占极小面积（<=8%），正文仍走 ink2 保证可读。 */
const LEVEL_STYLE: Record<NoticeLevel, LevelStyle> = {
  info: { label: '公告', text: VI.ink2, background: VI.paper2, weight: 500 },
  warning: { label: '提醒', text: VI.spark, background: VI.sparkWash, weight: 600 },
  critical: { label: '重要', text: VI.flareDeep, background: VI.flareWash, weight: 700 },
};

function readDismissed(): string[] {
  try {
    const raw: string | null = window.localStorage.getItem(DISMISS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item: unknown): item is string => typeof item === 'string').slice(-100);
  } catch {
    return [];
  }
}

function writeDismissed(ids: string[]): void {
  try {
    window.localStorage.setItem(DISMISS_KEY, JSON.stringify(ids.slice(-100)));
  } catch {
    // 隐私模式/配额满：静默放弃，本次会话内仍然生效
  }
}

/** 无公告时的降级形态：保留原有常驻端点提示，一字不改。 */
function DegradedNotice(): JSX.Element {
  return (
    <Box
      sx={{
        px: 2,
        py: 1,
        borderTop: `1px solid ${VI.paper3}`,
        backgroundColor: VI.paper2,
        flexShrink: 0,
      }}
    >
      <Typography variant="caption" sx={{ color: VI.ink2, lineHeight: 1.6 }}>
        端点提示：Coding <span className="mono">/api/coding/paas/v4</span> 与 Anthropic{' '}
        <span className="mono">/api/anthropic</span> 占套餐额度；通用{' '}
        <span className="mono">/api/paas/v4</span> 为通用计费，不占套餐额度。本软件仅提示，不拦截调用。
      </Typography>
    </Box>
  );
}

/**
 * 号主通知栏：有公告时走跑马灯（悬停暂停、点击看全文、× 关闭）；
 * 无公告 / 两源都失败时降级为常驻端点提示，界面完全不塌。
 */
export function EndpointNotice(): JSX.Element {
  const notices = useDesktopStore((state) => state.notices);
  const loadNotices = useDesktopStore((state) => state.loadNotices);
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);
  const [cursor, setCursor] = useState<number>(0);
  const [detailOpen, setDetailOpen] = useState<boolean>(false);

  useEffect(() => {
    void loadNotices();
  }, [loadNotices]);

  const visible: NoticeDTO[] = useMemo(
    () => notices.filter((notice: NoticeDTO) => !dismissed.includes(notice.id)),
    [notices, dismissed],
  );

  if (visible.length === 0) return <DegradedNotice />;

  const index: number = Math.min(Math.max(cursor, 0), visible.length - 1);
  const current: NoticeDTO = visible[index];
  const style: LevelStyle = LEVEL_STYLE[current.level] ?? LEVEL_STYLE.info;
  const text: string = `${current.title}｜${current.body}`;
  const scrolling: boolean = text.length > MARQUEE_MIN_CHARS;

  const dismiss = (id: string): void => {
    const next: string[] = [...dismissed, id];
    setDismissed(next);
    writeDismissed(next);
    setCursor(0);
    setDetailOpen(false);
  };

  const step = (delta: number): void => {
    setCursor((value: number) => (value + delta + visible.length) % visible.length);
  };

  const textStyle = {
    fontSize: 12,
    lineHeight: 1.6,
    color: style.text,
    fontWeight: style.weight,
    whiteSpace: 'nowrap' as const,
  };

  return (
    <Box
      sx={{
        px: 2,
        py: 0.75,
        borderTop: `1px solid ${VI.paper3}`,
        backgroundColor: style.background,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        minHeight: 34,
      }}
    >
      <Box
        component="span"
        sx={{
          flexShrink: 0,
          fontSize: 10,
          fontWeight: 800,
          letterSpacing: 0.4,
          px: 0.6,
          py: '1px',
          borderRadius: '4px',
          border: `1px solid ${VI.paper3}`,
          backgroundColor: VI.paper,
          color: style.text,
        }}
      >
        {style.label}
      </Box>

      <Box sx={{ flex: 1, minWidth: 0, overflow: 'hidden', position: 'relative' }}>
        <Box
          role="button"
          tabIndex={0}
          title="点击查看完整公告"
          onClick={() => setDetailOpen(true)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') setDetailOpen(true);
          }}
          sx={{
            display: 'flex',
            width: 'max-content',
            cursor: 'pointer',
            animation: scrolling ? `${marquee} 24s linear infinite` : 'none',
            '&:hover': { animationPlayState: 'paused' },
            '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
          }}
        >
          <Typography component="span" sx={{ ...textStyle, pr: scrolling ? 8 : 0 }}>
            {text}
          </Typography>
          {scrolling && (
            <Typography component="span" sx={{ ...textStyle, pr: 8 }} aria-hidden>
              {text}
            </Typography>
          )}
        </Box>
      </Box>

      {visible.length > 1 && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, flexShrink: 0 }}>
          <IconButton
            size="small"
            aria-label="上一条公告"
            onClick={() => step(-1)}
            sx={{ p: 0.25, color: style.text }}
          >
            <ChevronLeftOutlined sx={{ fontSize: 16 }} />
          </IconButton>
          <Typography variant="caption" className="mono" sx={{ color: VI.ink3, fontSize: 10 }}>
            {index + 1}/{visible.length}
          </Typography>
          <IconButton
            size="small"
            aria-label="下一条公告"
            onClick={() => step(1)}
            sx={{ p: 0.25, color: style.text }}
          >
            <ChevronRightOutlined sx={{ fontSize: 16 }} />
          </IconButton>
        </Box>
      )}

      {current.dismissible && (
        <IconButton
          size="small"
          aria-label="关闭该公告"
          onClick={() => dismiss(current.id)}
          sx={{ p: 0.25, color: VI.ink3, flexShrink: 0 }}
        >
          <CloseOutlined sx={{ fontSize: 16 }} />
        </IconButton>
      )}

      <Dialog
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        maxWidth="sm"
        fullWidth
        PaperProps={{
          sx: { borderRadius: '14px', backgroundColor: VI.paper, border: `1px solid ${VI.paper3}` },
        }}
      >
        <DialogTitle sx={{ fontSize: 15, fontWeight: 800, pb: 0.5, color: VI.ink }}>
          号主公告
        </DialogTitle>
        <DialogContent sx={{ pb: 2 }}>
          {visible.map((notice: NoticeDTO) => {
            const noticeStyle: LevelStyle = LEVEL_STYLE[notice.level] ?? LEVEL_STYLE.info;
            return (
              <Box
                key={notice.id}
                sx={{
                  mt: 1.5,
                  p: 1.5,
                  borderRadius: '10px',
                  border: `1px solid ${VI.paper3}`,
                  backgroundColor: noticeStyle.background,
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mb: 0.5 }}>
                  <Chip
                    size="small"
                    label={noticeStyle.label}
                    sx={{
                      height: 18,
                      fontSize: 10,
                      backgroundColor: VI.paper,
                      color: noticeStyle.text,
                      fontWeight: noticeStyle.weight,
                    }}
                  />
                  <Typography sx={{ fontSize: 13, fontWeight: 700, color: VI.ink }}>
                    {notice.title}
                  </Typography>
                </Box>
                <Typography
                  sx={{ fontSize: 12, color: VI.ink2, whiteSpace: 'pre-wrap', lineHeight: 1.7 }}
                >
                  {notice.body}
                </Typography>
                <Typography
                  variant="caption"
                  sx={{ display: 'block', mt: 0.75, color: VI.ink3, fontSize: 10 }}
                >
                  {new Date(notice.publishedAt).toLocaleString('zh-CN', { hour12: false })}
                  {notice.expiresAt
                    ? ` · 有效期至 ${new Date(notice.expiresAt).toLocaleDateString('zh-CN')}`
                    : ''}
                </Typography>
              </Box>
            );
          })}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, pt: 0 }}>
          <Button onClick={() => setDetailOpen(false)} sx={{ fontSize: 12 }}>
            关闭
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

export default EndpointNotice;
