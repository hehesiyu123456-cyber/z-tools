import { randomUUID } from 'node:crypto';
import * as http from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import { EVENT } from '../../shared/ipcChannels';
import type {
  AppSettings,
  LedgerRowDTO,
  ProxyState,
  ProxyStatusDTO,
  TokenUsage,
} from '../../shared/ipcTypes';
import { errorMessageOf } from '../../shared/ipcTypes';
import type { WindowManager } from '../window';
import type { BillingEngine } from './billingEngine';
import type { ConfigStore } from './configStore';
import type { KeyVault } from './keyVault';
import type { LedgerStore } from './ledgerStore';
import type { SafeLogger } from './logger';
import { SseUsageExtractor } from './sseUsageExtractor';
import { UpstreamClient, type UpstreamResponse } from './upstreamClient';

const MAX_BODY_BYTES = 32 * 1024 * 1024;
/** 错误体缓冲上限：只为在 400/422 里找 stream_options 字样，不需要整包。 */
const ERROR_PROBE_BYTES = 64 * 1024;
const HOST = '127.0.0.1' as const;
const ANTHROPIC_BASE = 'https://open.bigmodel.cn/api/anthropic';
const CODING_BASE = 'https://open.bigmodel.cn/api/coding/paas/v4';

export type UpstreamKind = 'anthropic' | 'coding' | 'custom';

/** 单次请求的路由决策（纯函数产出，便于单测）。 */
export interface RouteDecision {
  baseUrl: string;
  kind: UpstreamKind;
  /** 转发给上游的路径：coding 端点会剥掉开头的 /v1 */
  forwardPath: string;
}

interface ProxyServerDeps {
  configStore: ConfigStore;
  keyVault: KeyVault;
  ledgerStore: LedgerStore;
  billing: BillingEngine;
  upstreamClient: UpstreamClient;
  windowManager: WindowManager;
  logger: SafeLogger;
}

interface RequestContext {
  providerId: string;
  model: string;
  endpoint: string;
  upstream: UpstreamKind;
  statusCode: number;
  contentType: string;
  extractor: SseUsageExtractor;
  finalized: boolean;
}

const HOP_BY_HOP: ReadonlySet<string> = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/**
 * coding 基址已经是 `.../paas/v4`，客户端若按 OpenAI 习惯给 `/v1/chat/completions`
 * 就会拼成 `/v4/v1/chat/completions`；这里剥掉开头连续的 `/v1`。
 */
function stripV1Prefix(pathname: string): string {
  let result: string = pathname;
  while (/^\/v1(?=\/|$)/.test(result)) {
    result = result.slice(3);
    if (!result.startsWith('/')) result = `/${result}`;
  }
  return result === '' ? '/' : result;
}

/**
 * 上游自动路由：auto 按请求路径的协议族选择端点。
 * - Anthropic 协议：/v1/messages、/v1/complete → anthropic 端点，路径原样
 * - OpenAI 协议：/chat/completions、/v1/chat/completions、/responses、/completions、
 *   /embeddings、/models → coding 端点，并剥掉开头的 /v1
 */
export function routeRequest(settings: AppSettings, pathname: string): RouteDecision {
  // 调用方传的是 parsedUrl.pathname（不含 query）；这里再兜一层，防止将来有人传整串 URL。
  // query/hash 由调用方单独拼到 forwardPath 后面，所以在函数入口剥掉不会丢信息。
  const barePath: string = pathname.split('?')[0].split('#')[0];
  const requestPath: string = barePath.startsWith('/') ? barePath : `/${barePath}`;
  const customBase: string = String(settings.proxyUpstreamCustom ?? '').trim();

  if (settings.proxyUpstream === 'custom' && customBase) {
    return { baseUrl: customBase, kind: 'custom', forwardPath: requestPath };
  }
  if (settings.proxyUpstream === 'coding') {
    return { baseUrl: CODING_BASE, kind: 'coding', forwardPath: stripV1Prefix(requestPath) };
  }
  if (settings.proxyUpstream === 'anthropic') {
    return { baseUrl: ANTHROPIC_BASE, kind: 'anthropic', forwardPath: requestPath };
  }

  const isAnthropicPath: boolean =
    requestPath === '/v1/messages' ||
    requestPath.startsWith('/v1/messages/') ||
    requestPath === '/v1/complete';
  if (isAnthropicPath) {
    return { baseUrl: ANTHROPIC_BASE, kind: 'anthropic', forwardPath: requestPath };
  }
  return { baseUrl: CODING_BASE, kind: 'coding', forwardPath: stripV1Prefix(requestPath) };
}

/** 本机代理：127.0.0.1 固定端口；EADDRINUSE 明确报错，绝不随机漂移。 */
export class ProxyServer {
  private readonly deps: ProxyServerDeps;
  private server: http.Server | null = null;
  private state: ProxyState = 'stopped';
  private errorCode: ProxyStatusDTO['errorCode'] = null;
  private errorMessage: string = '';
  private startedAt: string | null = null;
  private requestCount: number = 0;
  private pointsSinceStart: number = 0;
  private pendingRequests: number = 0;
  private lastErrorAt: string | null = null;
  private sockets: Set<Socket> = new Set();

  constructor(deps: ProxyServerDeps) {
    this.deps = deps;
  }

  async start(): Promise<ProxyStatusDTO> {
    if (this.server && this.state === 'listening') return this.getStatus();
    if (this.state === 'starting') return this.getStatus();

    const settings: AppSettings = this.deps.configStore.get();
    const port: number = settings.proxyPort;
    this.state = 'starting';
    this.errorCode = null;
    this.errorMessage = '';
    this.emitStatus();

    const server: http.Server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
      void this.handle(req, res);
    });
    this.server = server;
    server.on('connection', (socket: Socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });

    await new Promise<void>((resolve: () => void) => {
      const onStartError = (error: NodeJS.ErrnoException): void => {
        server.removeListener('listening', onListening);
        this.handleBindError(error, port);
        resolve();
      };
      const onListening = (): void => {
        server.removeListener('error', onStartError);
        server.on('error', (error: Error) => this.handleRuntimeError(error));
        this.state = 'listening';
        this.startedAt = new Date().toISOString();
        this.errorCode = null;
        this.errorMessage = '';
        this.deps.logger.info('代理已监听', { host: HOST, port });
        this.emitStatus();
        resolve();
      };
      server.once('error', onStartError);
      server.once('listening', onListening);
      server.listen(port, HOST);
    });

    return this.getStatus();
  }

  async stop(): Promise<void> {
    const server: http.Server | null = this.server;
    this.server = null;
    this.state = 'stopped';
    this.startedAt = null;
    this.errorCode = null;
    this.errorMessage = '';
    this.pendingRequests = 0;

    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();

    if (server) {
      await new Promise<void>((resolve: () => void) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
    this.deps.logger.info('代理已停止');
    this.emitStatus();
  }

  async restart(): Promise<ProxyStatusDTO> {
    await this.stop();
    return this.start();
  }

  getStatus(): ProxyStatusDTO {
    const settings: AppSettings = this.deps.configStore.get();
    return {
      state: this.state,
      host: HOST,
      port: settings.proxyPort,
      baseUrl: `http://${HOST}:${settings.proxyPort}`,
      upstreamBase: this.upstreamLabel(settings),
      errorCode: this.errorCode,
      errorMessage: this.errorMessage,
      startedAt: this.startedAt,
      requestCount: this.requestCount,
      pointsSinceStart: Math.round(this.pointsSinceStart * 100) / 100,
      pendingRequests: this.pendingRequests,
      lastErrorAt: this.lastErrorAt,
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const abortController: AbortController = new AbortController();
    const context: RequestContext = {
      providerId: 'unbound',
      model: 'unknown',
      endpoint: '',
      upstream: 'anthropic',
      statusCode: 0,
      contentType: '',
      extractor: new SseUsageExtractor(),
      finalized: false,
    };
    const finalize = (): void => {
      if (context.finalized) return;
      context.finalized = true;
      this.pendingRequests = Math.max(0, this.pendingRequests - 1);
      try {
        this.recordIfNeeded(context);
      } catch (error: unknown) {
        this.deps.logger.error('代理记账失败', error);
      }
      this.emitStatus();
    };

    res.on('close', () => {
      if (!context.finalized && !res.writableEnded) {
        abortController.abort();
        finalize();
      }
    });

    try {
      const rawUrl: string = req.url ?? '/';
      if (
        req.method === 'CONNECT' ||
        rawUrl.startsWith('http://') ||
        rawUrl.startsWith('https://')
      ) {
        context.statusCode = 403;
        this.respondError(res, 403, '代理仅接受相对路径请求');
        finalize();
        return;
      }
      const parsedUrl: URL = new URL(rawUrl, `http://${HOST}`);
      if (!this.isMeteredPath(parsedUrl.pathname)) {
        context.statusCode = 404;
        this.respondError(res, 404, '路径不在代理白名单内');
        finalize();
        return;
      }

      context.endpoint = parsedUrl.pathname;
      this.requestCount += 1;
      this.pendingRequests += 1;
      this.emitStatus();

      let body: Buffer;
      try {
        body = await this.collectBody(req);
      } catch (error: unknown) {
        const message: string = errorMessageOf(error);
        context.statusCode = 413;
        this.markError(message);
        this.respondError(res, 413, '请求体超过 32MB 限制');
        finalize();
        return;
      }

      let parsedBody: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(body.toString('utf8'));
        if (typeof parsed === 'object' && parsed !== null) parsedBody = parsed as Record<string, unknown>;
      } catch {
        parsedBody = null;
      }
      if (typeof parsedBody?.model === 'string' && parsedBody.model.trim()) {
        context.model = parsedBody.model.trim();
      }

      const secret: string = this.extractSecret(req.headers);
      if (secret) {
        const provider = this.deps.keyVault.findByFingerprint(this.deps.keyVault.fingerprintOf(secret));
        context.providerId = provider?.id ?? 'unbound';
      }

      const settings: AppSettings = this.deps.configStore.get();
      const route: RouteDecision = routeRequest(settings, parsedUrl.pathname);
      context.upstream = route.kind;

      // OpenAI 流式默认不返回 usage；不注入 stream_options 会全部记成 0 token。
      let forwardBody: Buffer = body;
      let forwardHeaders: Record<string, string | string[] | undefined> = req.headers;
      let injectedStreamOptions = false;
      if (
        route.kind === 'coding' &&
        parsedBody !== null &&
        parsedBody.stream === true &&
        parsedBody.stream_options === undefined
      ) {
        parsedBody.stream_options = { include_usage: true };
        const nextBody: Buffer = Buffer.from(JSON.stringify(parsedBody), 'utf8');
        forwardBody = nextBody;
        // 头必须跟着重建：content-length 不改，上游会挂。
        forwardHeaders = this.buildForwardHeaders(req.headers, nextBody.length);
        injectedStreamOptions = true;
        this.deps.logger.info('已为 OpenAI 流式请求注入 stream_options.include_usage', {
          model: context.model,
        });
      }

      const upstreamPath: string = `${route.forwardPath}${parsedUrl.search}`;
      let upstreamResponse: UpstreamResponse;
      try {
        upstreamResponse = await this.deps.upstreamClient.request({
          baseUrl: route.baseUrl,
          path: upstreamPath,
          method: req.method ?? 'POST',
          headers: forwardHeaders,
          body: forwardBody,
          signal: abortController.signal,
        });
      } catch (error: unknown) {
        const message: string = errorMessageOf(error);
        this.markError(message);
        context.statusCode = 502;
        if (!res.headersSent) this.respondError(res, 502, `上游请求失败：${message}`);
        else res.destroy();
        finalize();
        return;
      }

      // 注入兜底：个别上游不认 stream_options。只对「本次注入过」的 400/422 生效，
      // 其余 4xx/5xx 仍走原来的直通 pipe。
      if (injectedStreamOptions && (upstreamResponse.statusCode === 400 || upstreamResponse.statusCode === 422)) {
        const buffered = await this.bufferErrorBody(upstreamResponse.stream, ERROR_PROBE_BYTES);
        const mentionsStreamOptions: boolean = buffered.head.toString('utf8').includes('stream_options');
        if (!mentionsStreamOptions) {
          context.statusCode = upstreamResponse.statusCode;
          context.contentType = String(upstreamResponse.headers['content-type'] ?? '');
          this.markError(`上游返回 HTTP ${upstreamResponse.statusCode}`);
          this.replayBuffered(res, upstreamResponse, buffered, finalize);
          return;
        }
        try {
          upstreamResponse.stream.destroy();
        } catch {
          // 已结束的流 destroy 会抛，忽略
        }
        this.deps.logger.info('上游不接受 stream_options，已改用原始请求体重发', {
          model: context.model,
          statusCode: upstreamResponse.statusCode,
        });
        try {
          upstreamResponse = await this.deps.upstreamClient.request({
            baseUrl: route.baseUrl,
            path: upstreamPath,
            method: req.method ?? 'POST',
            headers: req.headers,
            body,
            signal: abortController.signal,
          });
        } catch (error: unknown) {
          const message: string = errorMessageOf(error);
          this.markError(message);
          context.statusCode = 502;
          if (!res.headersSent) this.respondError(res, 502, `上游请求失败：${message}`);
          else res.destroy();
          finalize();
          return;
        }
      }

      context.statusCode = upstreamResponse.statusCode;
      context.contentType = String(upstreamResponse.headers['content-type'] ?? '');
      res.writeHead(upstreamResponse.statusCode, this.buildResponseHeaders(upstreamResponse.headers));

      if (upstreamResponse.statusCode >= 400) {
        this.markError(`上游返回 HTTP ${upstreamResponse.statusCode}`);
        upstreamResponse.stream.on('end', () => finalize());
        upstreamResponse.stream.on('error', () => {
          res.destroy();
          finalize();
        });
        upstreamResponse.stream.pipe(res);
        return;
      }

      // SSE tee：先 pipe 给客户端，再把同一 chunk 喂给 extractor（绝不缓冲整体）。
      const tee: PassThrough = new PassThrough();
      tee.pipe(res);
      tee.on('data', (chunk: Buffer) => {
        context.extractor.feed(chunk);
      });
      tee.on('end', () => finalize());
      tee.on('error', (error: Error) => {
        this.markError(errorMessageOf(error));
        res.destroy();
        finalize();
      });
      upstreamResponse.stream.on('error', (error: Error) => {
        this.markError(errorMessageOf(error));
        tee.end();
        if (!res.headersSent) this.respondError(res, 502, '上游流中断');
        else res.destroy();
        finalize();
      });
      upstreamResponse.stream.on('aborted', () => {
        abortController.abort();
        tee.end();
        finalize();
      });
      upstreamResponse.stream.pipe(tee);
    } catch (error: unknown) {
      const message: string = errorMessageOf(error);
      this.markError(message);
      context.statusCode = context.statusCode || 500;
      if (!res.headersSent) this.respondError(res, 502, `代理处理失败：${message}`);
      else res.destroy();
      finalize();
    }
  }

  /** 计量路径白名单：只放行已知协议端点，绝不放行任意路径。 */
  private isMeteredPath(pathname: string): boolean {
    return (
      pathname.startsWith('/v1/') ||
      pathname.startsWith('/chat/') ||
      pathname === '/models' ||
      pathname.startsWith('/models/') ||
      pathname === '/responses' ||
      pathname.startsWith('/responses/') ||
      pathname === '/completions' ||
      pathname === '/embeddings'
    );
  }

  /** 状态栏展示用的上游说明（auto 无法用单一路径表达，给协议族提示）。 */
  private upstreamLabel(settings: AppSettings): string {
    if (settings.proxyUpstream === 'custom' && settings.proxyUpstreamCustom.trim()) {
      return settings.proxyUpstreamCustom.trim();
    }
    if (settings.proxyUpstream === 'coding') return CODING_BASE;
    if (settings.proxyUpstream === 'anthropic') return ANTHROPIC_BASE;
    return '自动（/v1/messages → Anthropic，其余 → Coding）';
  }

  private collectBody(req: IncomingMessage): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size: number = 0;
      let failed: boolean = false;

      req.on('data', (chunk: Buffer) => {
        if (failed) return;
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          failed = true;
          reject(new Error('请求体超过 32MB 限制'));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (!failed) resolve(Buffer.concat(chunks));
      });
      req.on('aborted', () => {
        if (!failed) reject(new Error('客户端已中断'));
      });
      req.on('error', (error: Error) => {
        if (!failed) reject(error);
      });
    });
  }

  /**
   * 缓冲上游错误体（上限 limit 字节）。
   * complete=true 表示整包已读完；false 表示只读了前缀，剩余部分仍在 stream 里。
   */
  private bufferErrorBody(
    stream: IncomingMessage,
    limit: number,
  ): Promise<{ head: Buffer; complete: boolean }> {
    return new Promise<{ head: Buffer; complete: boolean }>((resolve) => {
      const chunks: Buffer[] = [];
      let size: number = 0;
      let settled: boolean = false;

      const settle = (complete: boolean): void => {
        if (settled) return;
        settled = true;
        stream.removeListener('data', onData);
        stream.removeListener('end', onEnd);
        stream.removeListener('error', onError);
        resolve({ head: Buffer.concat(chunks), complete });
      };
      const onData = (chunk: Buffer): void => {
        const room: number = limit - size;
        if (room <= 0) {
          stream.pause();
          settle(false);
          return;
        }
        const slice: Buffer = chunk.length > room ? chunk.subarray(0, room) : chunk;
        chunks.push(slice);
        size += slice.length;
        if (chunk.length > room) {
          stream.pause();
          settle(false);
        }
      };
      const onEnd = (): void => settle(true);
      const onError = (): void => settle(false);

      stream.on('data', onData);
      stream.once('end', onEnd);
      stream.once('error', onError);
    });
  }

  /** 把已缓冲的错误体原样回给客户端；未读完的部分继续 pipe。 */
  private replayBuffered(
    res: ServerResponse,
    response: UpstreamResponse,
    buffered: { head: Buffer; complete: boolean },
    done: () => void,
  ): void {
    if (res.headersSent) {
      res.destroy();
      done();
      return;
    }
    res.writeHead(response.statusCode, this.buildResponseHeaders(response.headers));
    res.write(buffered.head);
    if (buffered.complete) {
      res.end();
      done();
      return;
    }
    response.stream.on('end', () => done());
    response.stream.on('error', () => {
      res.destroy();
      done();
    });
    response.stream.pipe(res);
  }

  /** 复制请求头：去掉 hop-by-hop 与旧 content-length，写入与新 body 一致的长度。 */
  private buildForwardHeaders(
    headers: IncomingHttpHeaders,
    contentLength: number,
  ): Record<string, string | string[]> {
    const result: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined) continue;
      const lower: string = name.toLowerCase();
      if (HOP_BY_HOP.has(lower)) continue;
      if (lower === 'content-length') continue;
      result[lower] = value;
    }
    result['content-length'] = String(contentLength);
    return result;
  }

  private extractSecret(headers: IncomingHttpHeaders): string {
    const candidates: Array<string | string[] | undefined> = [
      headers['x-api-key'],
      headers.authorization,
      headers['api-key'],
    ];
    for (const candidate of candidates) {
      const value: string = Array.isArray(candidate) ? candidate[0] ?? '' : candidate ?? '';
      const trimmed: string = String(value).trim();
      if (!trimmed) continue;
      const bearerMatch: RegExpMatchArray | null = trimmed.match(/^Bearer\s+(.+)$/i);
      return (bearerMatch ? bearerMatch[1] : trimmed).trim();
    }
    return '';
  }

  private buildResponseHeaders(headers: IncomingHttpHeaders): Record<string, string | string[]> {
    const result: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined) continue;
      if (HOP_BY_HOP.has(name.toLowerCase())) continue;
      if (name.toLowerCase() === 'content-length') continue;
      result[name] = value;
    }
    return result;
  }

  private recordIfNeeded(context: RequestContext): void {
    if (context.statusCode < 200 || context.statusCode >= 300) return;
    // count_tokens 按上游规则免计量：自检探活走这个端点，不能把探测成本算进「我的用量」。
    if (context.endpoint.endsWith('/count_tokens')) return;
    const usage: TokenUsage = context.extractor.end();
    const totalTokens: number =
      usage.inputTokens + usage.cachedInputTokens + usage.cacheCreationTokens + usage.outputTokens;
    if (totalTokens === 0 && !context.contentType.includes('text/event-stream')) return;

    const settings: AppSettings = this.deps.configStore.get();
    const cost = this.deps.billing.compute(usage, context.model, new Date(), settings.billing);
    const ts: string = new Date().toISOString();
    const row: LedgerRowDTO = {
      id: randomUUID(),
      ts,
      providerId: context.providerId,
      planSignature: '',
      fiveHourUsedPoints: 0,
      weeklyUsedPoints: 0,
      deltaFiveHour: 0,
      deltaWeekly: 0,
      event: 'snapshot',
      attribution: 'estimated',
      note: '代理实测（本机）',
      schemaVersion: 2,
      kind: 'request',
      model: cost.model,
      usage,
      points: cost.points,
      billingMode: cost.mode,
      isPeak: cost.isPeak,
      endpoint: context.endpoint,
      upstream: context.upstream,
    };
    this.deps.ledgerStore.appendRequest(row);
    this.pointsSinceStart = Math.round((this.pointsSinceStart + cost.points) * 100) / 100;
    this.deps.logger.info('代理请求已记账', {
      providerId: context.providerId,
      endpoint: context.endpoint,
      points: cost.points,
    });
    this.deps.windowManager.send(EVENT.ledgerRequestRecorded, {
      providerId: context.providerId,
      row,
    });
  }

  private markError(message: string): void {
    this.errorMessage = errorMessageOf(message).slice(0, 300);
    this.lastErrorAt = new Date().toISOString();
    this.deps.logger.warn('代理请求异常', { message: this.errorMessage });
  }

  private handleBindError(error: NodeJS.ErrnoException, port: number): void {
    const code: string = error.code ?? 'OTHER';
    this.errorCode =
      code === 'EADDRINUSE' ? 'EADDRINUSE' : code === 'EACCES' ? 'EACCES' : 'OTHER';
    this.errorMessage =
      code === 'EADDRINUSE'
        ? `端口 ${port} 被占用，请改端口或释放占用后重试绑定`
        : code === 'EACCES'
          ? `端口 ${port} 无权限监听，请改用 1024 以上端口`
          : `代理绑定失败：${errorMessageOf(error)}`;
    this.state = 'error';
    this.startedAt = null;
    this.lastErrorAt = new Date().toISOString();
    const failedServer: http.Server | null = this.server;
    this.server = null;
    try {
      // 绑定失败后 close() 可能再抛一次 error，先挂空监听再关闭，避免 unhandled error 炸进程。
      failedServer?.once('error', () => {});
      failedServer?.close();
    } catch {
      // ignore
    }
    this.deps.logger.warn('代理绑定失败', { code, port });
    this.emitStatus();
  }

  private handleRuntimeError(error: Error): void {
    this.markError(errorMessageOf(error));
    this.state = 'error';
    this.errorCode = 'OTHER';
    this.emitStatus();
  }

  private respondError(res: ServerResponse, status: number, message: string): void {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const payload: string = JSON.stringify({ error: { message: errorMessageOf(message) } });
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(payload),
    });
    res.end(payload);
  }

  private emitStatus(): void {
    this.deps.windowManager.send(EVENT.proxyStatus, this.getStatus());
  }
}
