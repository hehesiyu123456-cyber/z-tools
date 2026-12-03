import * as http from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import * as https from 'node:https';

export interface UpstreamRequestOptions {
  baseUrl: string;
  path: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface UpstreamResponse {
  statusCode: number;
  headers: IncomingHttpHeaders;
  stream: IncomingMessage;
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

/** 回环地址判定：仅用于本机联调/集成测试，远程上游永远是 HTTPS。 */
function isLoopbackHost(hostname: string): boolean {
  const host: string = String(hostname ?? '').toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

export function joinUrl(baseUrl: string, requestPath: string): string {
  const base: string = String(baseUrl ?? '').replace(/\/+$/, '');
  const suffix: string = String(requestPath ?? '');
  const normalizedSuffix: string = suffix.startsWith('/') ? suffix : `/${suffix}`;
  return `${base}${normalizedSuffix}`;
}

/**
 * 上游客户端：原样透传状态码/响应头，支持超时与 abort；不落盘请求体与 K。
 * 安全边界：远程只允许 https；http 仅放行 127.0.0.1/localhost/::1（本机代理联调与集成测试）。
 */
export class UpstreamClient {
  request(options: UpstreamRequestOptions): Promise<UpstreamResponse> {
    let url: URL;
    try {
      url = new URL(joinUrl(options.baseUrl, options.path));
    } catch {
      return Promise.reject(new Error('上游地址无效'));
    }

    const useHttps: boolean = url.protocol === 'https:';
    if (!useHttps && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
      return Promise.reject(new Error('上游必须使用 HTTPS（仅本机回环允许 HTTP）'));
    }

    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(options.headers)) {
      if (value === undefined) continue;
      if (HOP_BY_HOP.has(name.toLowerCase())) continue;
      headers[name] = value;
    }
    headers.host = url.host;
    // 强制 identity，避免压缩流无法解析 usage；响应头仍原样透传。
    headers['accept-encoding'] = 'identity';

    const transport: typeof https | typeof http = useHttps ? https : http;

    return new Promise<UpstreamResponse>((resolve, reject) => {
      const request = transport.request(
        {
          protocol: url.protocol,
          hostname: url.hostname.replace(/^\[|\]$/g, ''),
          port: url.port || (useHttps ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: options.method,
          headers,
          timeout: options.timeoutMs ?? 120_000,
        },
        (response: IncomingMessage) => {
          resolve({
            statusCode: response.statusCode ?? 502,
            headers: response.headers,
            stream: response,
          });
        },
      );

      request.on('timeout', () => {
        request.destroy(new Error('上游响应超时'));
      });
      request.on('error', (error: Error) => reject(error));

      if (options.signal) {
        if (options.signal.aborted) {
          request.destroy(new Error('客户端已中断'));
        } else {
          options.signal.addEventListener(
            'abort',
            () => request.destroy(new Error('客户端已中断')),
            { once: true },
          );
        }
      }

      request.end(options.body);
    });
  }
}
