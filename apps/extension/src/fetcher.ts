import type { AnalyzerFetcher, FetchResult } from '@game-fart/analyzer';

const TIMEOUT_MS = 30_000;

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/abort/i.test(message)) return 'The request took too long and was stopped.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(message)) return 'The browser blocked or lost this request.';
  return message;
}

/**
 * Fetches from the extension service worker. Host permissions let it read
 * cross-origin resources; `credentials: include` sends the cookies the user
 * already has. It never adds headers or tokens the page would not send.
 */
export class BrowserFetcher implements AnalyzerFetcher {
  constructor(private readonly pageUrl: string) {}

  private async request(url: string, method: 'GET' | 'HEAD', signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    return fetch(url, {
      method,
      redirect: 'follow',
      credentials: 'include',
      referrer: this.pageUrl,
      referrerPolicy: 'no-referrer-when-downgrade',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }

  async fetchResource(url: string, options: { signal?: AbortSignal; readBody?: boolean } = {}): Promise<FetchResult> {
    let response: Response;
    try {
      response = await this.request(url, options.readBody ? 'GET' : 'HEAD', options.signal);
    } catch (error) {
      return { ok: false, status: 0, url, error: describe(error) };
    }
    if (!options.readBody && (response.status === 403 || response.status === 405 || response.status === 501)) {
      try {
        await response.body?.cancel();
        response = await this.request(url, 'GET', options.signal);
      } catch (error) {
        return { ok: false, status: 0, url, error: describe(error) };
      }
    }
    const contentType = response.headers.get('content-type') ?? undefined;
    const declared = Number(response.headers.get('content-length'));
    const size = Number.isFinite(declared) && declared > 0 ? declared : undefined;
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: response.status,
        url: response.url || url,
        ...(contentType ? { contentType } : {}),
        restricted: response.status === 401 || response.status === 403,
        error: `HTTP ${response.status}`,
      };
    }
    if (!options.readBody) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: true,
        status: response.status,
        url: response.url || url,
        ...(contentType ? { contentType } : {}),
        ...(size ? { size } : {}),
      };
    }
    const data = new Uint8Array(await response.arrayBuffer());
    return {
      ok: true,
      status: response.status,
      url: response.url || url,
      ...(contentType ? { contentType } : {}),
      data,
      size: data.byteLength,
    };
  }
}
