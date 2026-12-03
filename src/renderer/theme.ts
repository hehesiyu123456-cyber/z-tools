import { createTheme } from '@mui/material/styles';
import { MONO_FONT, SANS_FONT, VI } from '../shared/viTokens';

/** 桌面端 MUI 主题：暖纸体系；熔焰橙仅用于强调态，禁止大面积深色块。 */
export const theme = createTheme({
  palette: {
    mode: 'light',
    primary: { main: VI.ink, light: VI.ink3, dark: VI.ink },
    secondary: { main: VI.ink2 },
    success: { main: VI.ok },
    warning: { main: VI.flare },
    error: { main: VI.flareDeep },
    background: { default: VI.paper, paper: VI.paper2 },
    text: { primary: VI.ink, secondary: VI.ink2, disabled: VI.ink3 },
    divider: VI.paper3,
  },
  typography: {
    fontFamily: SANS_FONT,
    h4: { fontWeight: 800, letterSpacing: 0, color: VI.ink },
    h5: { fontWeight: 800, letterSpacing: 0, color: VI.ink },
    h6: { fontWeight: 700, letterSpacing: 0, color: VI.ink },
    subtitle1: { fontWeight: 700, letterSpacing: 0 },
    subtitle2: { fontWeight: 700, letterSpacing: 0 },
    body1: { fontWeight: 400 },
    body2: { fontWeight: 400 },
    button: { textTransform: 'none', fontWeight: 700, letterSpacing: 0 },
    caption: { color: VI.ink3 },
  },
  shape: { borderRadius: 8 },
  components: {
    MuiPaper: {
      styleOverrides: {
        root: {
          backgroundImage: 'none',
          backgroundColor: VI.paper2,
          border: `1px solid ${VI.paper3}`,
          borderRadius: 14,
        },
      },
    },
    MuiCard: { defaultProps: { elevation: 0 } },
    MuiButton: {
      styleOverrides: {
        root: { boxShadow: 'none', paddingInline: 16, letterSpacing: 0 },
        containedPrimary: {
          backgroundColor: VI.flare,
          color: '#FFFFFF',
          '&:hover': { backgroundColor: VI.flareDeep },
        },
      },
    },
    MuiLinearProgress: {
      styleOverrides: { root: { height: 8, borderRadius: 8, backgroundColor: VI.paper3 } },
    },
    MuiChip: {
      styleOverrides: { root: { borderRadius: 8, fontWeight: 600 } },
    },
  },
});

export const monoFontFamily: string = MONO_FONT;

export default theme;
