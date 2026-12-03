import { Menu, Tray, type BrowserWindow } from 'electron';
import * as path from 'node:path';

/** 托盘常驻：关闭窗口不退出进程；右键打开 / 检查更新 / 退出。 */
export class TrayManager {
  private tray: Tray | null = null;

  create(win: BrowserWindow, onCheckUpdate: () => void, onQuit: () => void): void {
    if (this.tray && !this.tray.isDestroyed()) return;
    const iconPath: string = path.join(__dirname, '../../dist-renderer/favicon.ico');
    this.tray = new Tray(iconPath);
    this.tray.setToolTip('Z-tools · 额度与用量');
    this.tray.setContextMenu(this.buildMenu(win, onCheckUpdate, onQuit));
    this.tray.on('double-click', () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
    });
  }

  destroy(): void {
    if (this.tray && !this.tray.isDestroyed()) this.tray.destroy();
    this.tray = null;
  }

  private buildMenu(
    win: BrowserWindow,
    onCheckUpdate: () => void,
    onQuit: () => void,
  ): Menu {
    return Menu.buildFromTemplate([
      {
        label: '打开 Z-tools',
        click: () => {
          if (!win.isDestroyed()) {
            win.show();
            win.focus();
          }
        },
      },
      { type: 'separator' },
      { label: '检查更新', click: onCheckUpdate },
      { type: 'separator' },
      { label: '退出', click: onQuit },
    ]);
  }
}
