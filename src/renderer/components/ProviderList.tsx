import { Box, Button, Typography } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import type { ProviderSummary } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';
import { ProviderCard } from './ProviderCard';

/** 左栏 Provider 卡片列表 + 添加 K 入口。 */
export function ProviderList(): JSX.Element {
  const providers = useDesktopStore((state) => state.providers);
  const selectedId = useDesktopStore((state) => state.selectedId);
  const quotaByProvider = useDesktopStore((state) => state.quotaByProvider);
  const selectProvider = useDesktopStore((state) => state.selectProvider);
  const removeKey = useDesktopStore((state) => state.removeKey);
  const setAddDialogOpen = useDesktopStore((state) => state.setAddDialogOpen);

  return (
    <Box
      sx={{
        width: 306,
        flexShrink: 0,
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        borderRight: `1px solid ${VI.paper3}`,
        backgroundColor: VI.paper,
      }}
    >
      <Box sx={{ p: 2, pb: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Box>
          <Typography sx={{ fontWeight: 800, fontSize: 16 }}>Providers</Typography>
          <Typography variant="caption" sx={{ color: VI.ink3 }}>
            本机加密保存 · 共 {providers.length} 个
          </Typography>
        </Box>
        <Button
          size="small"
          variant="contained"
          startIcon={<AddRounded sx={{ fontSize: 17 }} />}
          onClick={() => setAddDialogOpen(true)}
          sx={{ fontSize: 12, px: 1.25, minWidth: 0 }}
        >
          添加 K
        </Button>
      </Box>

      <Box sx={{ flex: 1, overflowY: 'auto', px: 1.5, pb: 2 }}>
        {providers.map((provider: ProviderSummary) => (
          <Box key={provider.id} sx={{ mb: 1.25 }}>
            <ProviderCard
              provider={provider}
              selected={provider.id === selectedId}
              quota={quotaByProvider[provider.id]}
              onSelect={() => void selectProvider(provider.id)}
              onRemove={() => {
                if (window.confirm(`删除 ${provider.mask}？历史账本会保留。`)) {
                  void removeKey(provider.id);
                }
              }}
            />
          </Box>
        ))}

        {providers.length === 0 && (
          <Box
            onClick={() => setAddDialogOpen(true)}
            sx={{
              mt: 1,
              p: 3,
              borderRadius: '14px',
              border: `1px dashed ${VI.paper3}`,
              textAlign: 'center',
              cursor: 'pointer',
              color: VI.ink3,
              '&:hover': { borderColor: VI.flare, color: VI.ink2 },
            }}
          >
            <AddRounded sx={{ mb: 0.5 }} />
            <Typography variant="body2">粘贴你的 K，开始查看额度</Typography>
          </Box>
        )}
      </Box>
    </Box>
  );
}

export default ProviderList;
