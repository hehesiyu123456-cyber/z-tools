import * as fs from 'node:fs';

/**
 * tmp + rename 原子写，避免进程中断留下半截文本。
 * 独立成模块（不 import electron）：账本/客户端接入等纯 Node 逻辑可直接复用与单测。
 */
export function atomicWriteText(filePath: string, text: string): void {
  const temporaryPath: string = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(temporaryPath, text, 'utf8');
  try {
    fs.renameSync(temporaryPath, filePath);
  } catch (error: unknown) {
    const code: string = (error as NodeJS.ErrnoException)?.code ?? '';
    if (code === 'EEXIST' || code === 'EPERM') {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      fs.renameSync(temporaryPath, filePath);
      return;
    }
    throw error;
  }
}

/** JSON 版原子写：固定 2 空格缩进 + 末尾换行，和配置文件现有风格一致。 */
export function atomicWriteJson(filePath: string, value: unknown): void {
  atomicWriteText(filePath, `${JSON.stringify(value, null, 2)}\n`);
}
