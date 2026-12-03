import { app } from 'electron';
import {
  autoUpdater,
  type UpdateCheckResult as ElectronUpdateCheckResult,
  type UpdateInfo,
} from 'electron-updater';
import { EVENT, type EventChannel } from '../../shared/ipcChannels';
import {
  errorMessageOf,
  type UpdateCheckResult,
  type UpdateConfig,
  type UpdateProgress,
  type UpdateSourceId,
} from '../../shared/ipcTypes';
import {
  buildEffectiveSources,
  evaluateSources,
  labelOf,
  type Candidate,
  type EffectiveSource,
  type SourceEvaluation,
} from '../../shared/updateSources';
import type { SafeLogger } from './logger';

interface UpdaterDeps {
  /** 每次检查都读最新配置，避免设置改了还要重启 */
  getUpdateConfig: () => UpdateConfig;
  logger: SafeLogger;
  onEvent: (channel: EventChannel, payload: unknown) => void;
}

function releaseNotesText(info: UpdateInfo | null | undefined): string {
  const notes: unknown = info?.releaseNotes;
  if (typeof notes === 'string') return notes;
  if (Array.isArray(notes)) return notes.map((item: { note?: string }) => item.note ?? '').join('\n');
  return '';
}

/**
 * 双更新源：两源都查（各自独立 try/catch 互不中断）→ 取版本最大 → 同版本按 order 靠前。
 * 两个源都用 generic provider（setFeedURL 传字符串），无分支差异。
 * download() 严格复用被选中源的 feedURL，绝不「从 A 检查、去 B 下载」。
 */
export class UpdaterService {
  private readonly deps: UpdaterDeps;
  private chosen: Candidate | null = null;
  private lastEvaluation: SourceEvaluation | null = null;
  private notesByUrl: Record<string, string> = {};
  private checking: Promise<UpdateCheckResult> | null = null;
  private quiet: boolean = false;

  constructor(deps: UpdaterDeps) {
    this.deps = deps;
    autoUpdater.autoDownload = false;
    autoUpdater.allowDowngrade = false;
    this.forwardEvents();
  }

  /**
   * 必须在首次 check() 之前调用：用 setFeedURL 覆盖 resources/app-update.yml 的打包默认值。
   * 这里只为「有个合法默认值」，选源由 checkWithFallback() 决定。
   */
  configureSources(): EffectiveSource[] {
    const sources: EffectiveSource[] = buildEffectiveSources(this.deps.getUpdateConfig());
    autoUpdater.setFeedURL(sources[0].url);
    this.deps.logger.info('更新源已配置', {
      sources: sources.map((source: EffectiveSource) => `${source.id}:${source.url}`).join(' | '),
    });
    return sources;
  }

  /** 检查更新（双源 → 取最高）；并发调用复用同一 Promise，避免重复请求。 */
  async checkWithFallback(): Promise<UpdateCheckResult> {
    if (this.checking) return this.checking;
    this.checking = this.runCheck().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async runCheck(): Promise<UpdateCheckResult> {
    this.emitProgress({ status: 'checking', percent: 0, message: '正在检查更新（两个源）' });
    const currentVersion: string = app.getVersion();
    const sources: EffectiveSource[] = this.configureSources();

    this.quiet = true;
    this.notesByUrl = {};
    let evaluation: SourceEvaluation;
    try {
      evaluation = await evaluateSources(sources, currentVersion, async (source: EffectiveSource) => {
        autoUpdater.setFeedURL(source.url);
        const result: ElectronUpdateCheckResult | null = await autoUpdater.checkForUpdates();
        const info: UpdateInfo | undefined = result?.updateInfo;
        if (info?.version) this.notesByUrl[source.url] = releaseNotesText(info);
        return info?.version ?? '';
      });
    } finally {
      this.quiet = false;
    }
    this.lastEvaluation = evaluation;

    const attempts = evaluation.attempts;
    if (!evaluation.best) {
      const message: string = evaluation.failureSummary || '更新源均不可达';
      this.emitProgress({ status: 'error', percent: 0, message });
      this.deps.logger.warn('更新检查全部失败', { detail: message });
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseNotes: '',
        source: null,
        feedUrl: null,
        sourcesTried: attempts.map((item) => item.source),
        attempts,
      };
    }

    const best: Candidate = evaluation.best;
    // 只有「确实更高」才锁定下载源；否则清空，避免误触发下载。
    this.chosen = evaluation.updateAvailable ? best : null;
    if (evaluation.updateAvailable) {
      // 把 feed 复位到命中源：保证 download() 与 check 同源（签名/文件名才对得上）。
      autoUpdater.setFeedURL(best.url);
    }

    const releaseNotes: string = this.notesByUrl[best.url] ?? '';
    const versionSummary: string = attempts
      .filter((item) => item.ok)
      .map((item) => `${labelOf(item.source)} ${item.version ?? '?'}`)
      .join(' / ');

    if (!evaluation.updateAvailable) {
      this.emitProgress({
        status: 'idle',
        percent: 100,
        message: `已是最新版本（${versionSummary}）`,
        version: best.version,
        source: best.source,
      });
    } else {
      this.emitProgress({
        status: 'available',
        percent: 0,
        version: best.version,
        source: best.source,
        message: `发现 ${best.version}（${labelOf(best.source)}）`,
      });
      this.deps.onEvent(EVENT.updateAvailable, {
        version: best.version,
        releaseNotes,
        source: best.source,
      });
    }

    return {
      currentVersion,
      latestVersion: best.version,
      updateAvailable: evaluation.updateAvailable,
      releaseNotes,
      source: best.source,
      feedUrl: best.url,
      sourcesTried: attempts.map((item) => item.source),
      attempts,
    };
  }

  async download(): Promise<void> {
    if (!this.chosen) throw new Error('尚未发现可用更新，请先检查更新');
    autoUpdater.setFeedURL(this.chosen.url);
    this.emitProgress({
      status: 'downloading',
      percent: 0,
      message: '正在下载更新',
      version: this.chosen.version,
      source: this.chosen.source,
    });
    await autoUpdater.downloadUpdate();
  }

  install(): void {
    this.emitProgress({ status: 'installing', percent: 100, message: '正在安装更新' });
    autoUpdater.quitAndInstall(false, true);
  }

  /** 自检与设置页需要：最近一次逐源结果。 */
  getLastEvaluation(): SourceEvaluation | null {
    return this.lastEvaluation;
  }

  getChosenSource(): UpdateSourceId | null {
    return this.chosen?.source ?? null;
  }

  private emitProgress(progress: UpdateProgress): void {
    this.deps.onEvent(EVENT.updateProgress, progress);
  }

  private forwardEvents(): void {
    autoUpdater.on('checking-for-update', () => {
      if (this.quiet) return;
      this.emitProgress({ status: 'checking', percent: 0 });
    });
    autoUpdater.on('update-available', (info: UpdateInfo) => {
      if (this.quiet) return;
      this.emitProgress({ status: 'available', percent: 0, version: info.version });
    });
    autoUpdater.on('update-not-available', () => {
      if (this.quiet) return;
      this.emitProgress({ status: 'idle', percent: 100, message: '已是最新版本' });
    });
    autoUpdater.on('download-progress', (progress: { percent: number }) => {
      if (this.quiet) return;
      this.emitProgress({
        status: 'downloading',
        percent: Math.round(progress.percent),
        message: '正在下载更新',
        source: this.chosen?.source ?? null,
      });
    });
    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
      if (this.quiet) return;
      this.emitProgress({
        status: 'downloaded',
        percent: 100,
        version: info.version,
        source: this.chosen?.source ?? null,
      });
      this.deps.onEvent(EVENT.updateDownloaded, {
        version: info.version,
        source: this.chosen?.source ?? null,
      });
    });
    autoUpdater.on('error', (error: Error) => {
      const message: string = errorMessageOf(error);
      this.deps.logger.error('更新失败', error);
      if (this.quiet) return;
      this.emitProgress({ status: 'error', percent: 0, message });
    });
  }
}
