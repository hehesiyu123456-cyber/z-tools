import * as fs from 'node:fs';
import * as path from 'node:path';

interface ElectronAppLike {
  getPath(name: 'userData'): string;
}

/**
 * 只在真正取路径时才 require('electron')：
 * 主进程里与原来完全等价，而纯 Node 环境（node:test 单元/集成测试）可以复用同一份仓储代码，
 * 不会因为顶层 import electron 触发二进制加载。
 */
function electronApp(): ElectronAppLike {
  const loaded: unknown = require('electron');
  const app: ElectronAppLike | undefined =
    typeof loaded === 'object' && loaded !== null ? (loaded as { app?: ElectronAppLike }).app : undefined;
  if (!app || typeof app.getPath !== 'function') {
    throw new Error('用户数据路径只能在 Electron 主进程中解析');
  }
  return app;
}

/**
 * 用户数据统一落在 %APPDATA%\Z-tools（升级只替换 %LOCALAPPDATA%\Programs\Z-tools）。
 * 使用 getter 延迟取路径，保证 app.setName('Z-tools') 生效后再解析 userData。
 */
function userDataRoot(): string {
  return electronApp().getPath('userData');
}

export const paths = {
  get root(): string {
    return userDataRoot();
  },
  get configPath(): string {
    return path.join(userDataRoot(), 'config.json');
  },
  get keysDir(): string {
    return path.join(userDataRoot(), 'keys');
  },
  get keysIndexPath(): string {
    return path.join(userDataRoot(), 'keys', 'index.json');
  },
  get ledgerPath(): string {
    return path.join(userDataRoot(), 'ledger.ndjson');
  },
  get cachePath(): string {
    return path.join(userDataRoot(), 'cache.json');
  },
  get exportsDir(): string {
    return path.join(userDataRoot(), 'exports');
  },
  get logDir(): string {
    return path.join(userDataRoot(), 'logs');
  },
  get logPath(): string {
    return path.join(userDataRoot(), 'logs', 'app.log');
  },
};

/** 首次启动时创建全部目录，后续调用幂等。 */
export function ensureDataDirs(): void {
  const directories: string[] = [paths.root, paths.keysDir, paths.exportsDir, paths.logDir];
  for (const directory of directories) {
    if (!fs.existsSync(directory)) fs.mkdirSync(directory, { recursive: true });
  }
}
