import { BrowserWindow, shell } from 'electron';
import * as path from 'node:path';
import type { EventChannel } from '../shared/ipcChannels';

const DEV_SERVER_URL: string = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173';

/** 主窗口管理：无边框自绘标题栏、严格安全开关、关闭即隐藏托盘。 */
export class WindowManager {
  private win: BrowserWindow | null = null;

  create(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;

    const window: BrowserWindow = new BrowserWindow({
      width: 1180,
      height: 760,
      minWidth: 920,
      minHeight: 620,
      frame: false,
      show: false,
      backgroundColor: '#FAF8F4',
      title: 'Z-tools',
      icon: path.join(__dirname, '../../dist-renderer/favicon.ico'),
      webPreferences: {
        preload: path.join(__dirname, '../preload/preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        allowRunningInsecureContent: false,
      },
    });

    window.webContents.setWindowOpenHandler(({ url }: { url: string }) => {
      if (url.startsWith('https://')) void shell.openExternal(url);
      return { action: 'deny' };
    });
    window.on('closed', () => {
      this.win = null;
    });

    if (process.env.NODE_ENV === 'development') {
      void window.loadURL(DEV_SERVER_URL);
    } else {
      void window.loadFile(path.join(__dirname, '../../dist-renderer/index.html'));
    }
    window.once('ready-to-show', () => {
      window.show();
      window.focus();
    });

    this.win = window;
    return window;
  }

  show(): BrowserWindow {
    if (!this.win || this.win.isDestroyed()) return this.create();
    if (this.win.isMinimized()) this.win.restore();
    this.win.show();
    this.win.focus();
    return this.win;
  }

  hideToTray(): void {
    if (this.win && !this.win.isDestroyed()) this.win.hide();
  }

  minimize(): void {
    if (this.win && !this.win.isDestroyed()) this.win.minimize();
  }

  send(channel: EventChannel, payload: unknown): void {
    if (!this.win || this.win.isDestroyed()) return;
    if (this.win.webContents.isDestroyed()) return;
    this.win.webContents.send(channel, payload);
  }
}
