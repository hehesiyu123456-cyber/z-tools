import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import VisibilityOffOutlined from '@mui/icons-material/VisibilityOffOutlined';
import VisibilityOutlined from '@mui/icons-material/VisibilityOutlined';
import type { TierName } from '../../shared/ipcTypes';
import { VI } from '../../shared/viTokens';
import { useDesktopStore } from '../store/useDesktopStore';

const TIERS: readonly TierName[] = ['Lite', 'Pro', 'Max'];

/** K 明文只停留在本输入框，提交后立即清空组件状态。 */
export function AddKeyDialog(): JSX.Element {
  const open = useDesktopStore((state) => state.addDialogOpen);
  const setOpen = useDesktopStore((state) => state.setAddDialogOpen);
  const settings = useDesktopStore((state) => state.settings);
  const addKey = useDesktopStore((state) => state.addKey);
  const error = useDesktopStore((state) => state.error);
  const clearError = useDesktopStore((state) => state.clearError);

  const [key, setKey] = useState<string>('');
  const [tier, setTier] = useState<TierName>('Max');
  const [label, setLabel] = useState<string>('');
  const [showKey, setShowKey] = useState<boolean>(false);

  useEffect(() => {
    if (open) {
      setKey('');
      setTier(settings?.tier ?? 'Max');
      setLabel('');
      setShowKey(false);
      clearError();
    }
  }, [open, settings?.tier, clearError]);

  const submit = (): void => {
    if (!key.trim()) {
      setOpen(true);
      return;
    }
    void addKey({ key: key.trim(), tier, label: label.trim() });
    setKey('');
  };

  return (
    <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm">
      <DialogTitle sx={{ fontWeight: 800 }}>添加 API Key</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}>
        <Alert severity="info" sx={{ fontSize: 12 }}>
          Key 只在本机加密保存（Windows DPAPI），不上传服务器、不写入日志。
        </Alert>
        <TextField
          label="API Key"
          fullWidth
          value={key}
          type={showKey ? 'text' : 'password'}
          onChange={(event) => setKey(event.target.value)}
          placeholder="粘贴号主给你的 K"
          autoComplete="off"
          InputProps={{
            endAdornment: (
              <InputAdornment position="end">
                <IconButton size="small" onClick={() => setShowKey((current: boolean) => !current)}>
                  {showKey ? <VisibilityOffOutlined fontSize="small" /> : <VisibilityOutlined fontSize="small" />}
                </IconButton>
              </InputAdornment>
            ),
          }}
        />
        <TextField
          select
          label="套餐档位"
          value={tier}
          onChange={(event) => setTier(event.target.value as TierName)}
          fullWidth
        >
          {TIERS.map((item: TierName) => (
            <MenuItem key={item} value={item}>
              {item}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          label="备注（可选）"
          fullWidth
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          inputProps={{ maxLength: 60 }}
        />
        <Typography variant="caption" sx={{ color: VI.ink3 }}>
          周/5h 总量由档位决定：Lite 400/80 · Pro 2000/400 · Max 8000/1600。
        </Typography>
        {error && (
          <Alert severity="error" sx={{ fontSize: 12 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={() => setOpen(false)} sx={{ color: VI.ink2 }}>
          取消
        </Button>
        <Button variant="contained" onClick={submit} disabled={!key.trim()}>
          添加并拉取额度
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default AddKeyDialog;
