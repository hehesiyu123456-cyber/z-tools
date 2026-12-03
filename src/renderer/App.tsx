import { useEffect } from 'react';
import { Alert, Box, Snackbar } from '@mui/material';
import { VI } from '../shared/viTokens';
import { AboutPage } from './components/AboutPage';
import { AddKeyDialog } from './components/AddKeyDialog';
import { BrandFooter } from './components/BrandFooter';
import { CapSetting } from './components/CapSetting';
import { ClientOnboardingCard } from './components/ClientOnboardingCard';
import { CostBadge } from './components/CostBadge';
import { EndpointNotice } from './components/EndpointNotice';
import { ModelUsagePanel } from './components/ModelUsagePanel';
import { MyUsageCard } from './components/MyUsageCard';
import { OfflineBanner } from './components/OfflineBanner';
import { OwnershipCard } from './components/OwnershipCard';
import { ProviderList } from './components/ProviderList';
import { ProxyStatusCard } from './components/ProxyStatusCard';
import { QuotaPanel } from './components/QuotaPanel';
import { SelfCheckPage } from './components/SelfCheckPage';
import { SettingsPage } from './components/SettingsPage';
import { TitleBar } from './components/TitleBar';
import { UpdateDialog } from './components/UpdateDialog';
import { useDesktopStore } from './store/useDesktopStore';

/** 主界面：左 Provider 列表 + 右详情；设置/关于/自检为右栏路由态。 */
export function App(): JSX.Element {
  const page = useDesktopStore((state) => state.page);
  const error = useDesktopStore((state) => state.error);
  const notice = useDesktopStore((state) => state.notice);
  const clearError = useDesktopStore((state) => state.clearError);
  const clearNotice = useDesktopStore((state) => state.clearNotice);

  useEffect(() => {
    const unsubscribe: () => void = useDesktopStore.getState().bindEvents();
    void useDesktopStore.getState().hydrate();
    return unsubscribe;
  }, []);

  return (
    <Box
      sx={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: VI.paper,
        overflow: 'hidden',
      }}
    >
      <TitleBar />
      <OfflineBanner />

      <Box sx={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <ProviderList />
        <Box
          sx={{
            flex: 1,
            minWidth: 0,
            overflowY: 'auto',
            p: 2.25,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {page === 'main' && (
            <>
              <QuotaPanel />
              <MyUsageCard />
              <ModelUsagePanel />
              <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
                <Box sx={{ flex: '1 1 320px', minWidth: 280 }}>
                  <ProxyStatusCard />
                </Box>
                <Box sx={{ flex: '1 1 320px', minWidth: 280 }}>
                  <OwnershipCard />
                </Box>
              </Box>
              <ClientOnboardingCard />
              <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
                <Box sx={{ flex: '1 1 300px', minWidth: 280 }}>
                  <CostBadge />
                </Box>
                <Box sx={{ flex: '1 1 300px', minWidth: 280 }}>
                  <CapSetting />
                </Box>
              </Box>
            </>
          )}
          {page === 'settings' && <SettingsPage />}
          {page === 'selfcheck' && <SelfCheckPage />}
          {page === 'about' && <AboutPage />}
        </Box>
      </Box>

      <EndpointNotice />
      <BrandFooter />

      <AddKeyDialog />
      <UpdateDialog />

      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={5000}
        onClose={() => clearNotice()}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity="success" onClose={() => clearNotice()} sx={{ fontSize: 12 }}>
          {notice}
        </Alert>
      </Snackbar>

      <Snackbar
        open={Boolean(error)}
        autoHideDuration={6000}
        onClose={() => clearError()}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity="error" onClose={() => clearError()} sx={{ fontSize: 12 }}>
          {error}
        </Alert>
      </Snackbar>
    </Box>
  );
}

export default App;
