import type { ObservedRequest } from '@game-fart/shared';

/**
 * Records the requests that one tab makes while the user runs "Analyze Deeper".
 * It observes only. It never changes headers, cookies or responses.
 */
export class NetworkCapture {
  private tabId: number | null = null;
  private startedAt = '';
  private readonly records = new Map<string, ObservedRequest>();
  private readonly chains = new Map<string, { initiator?: string; chain: string[]; method: string }>();
  private lastActivity = 0;
  private installed = false;

  static readonly MAX_RECORDS = 3000;

  begin(tabId: number): void {
    this.install();
    this.tabId = tabId;
    this.startedAt = new Date().toISOString();
    this.records.clear();
    this.chains.clear();
    this.lastActivity = Date.now();
  }

  get active(): boolean {
    return this.tabId !== null;
  }

  get requestCount(): number {
    return this.records.size;
  }

  get lastRequestAt(): number {
    return this.lastActivity;
  }

  stop(): ObservedRequest[] {
    this.tabId = null;
    return [...this.records.values()];
  }

  private install(): void {
    if (this.installed) return;
    this.installed = true;

    chrome.webRequest.onBeforeRequest.addListener(
      (details) => {
        if (this.tabId === null || details.tabId !== this.tabId) return;
        this.chains.set(details.requestId, {
          ...(details.initiator ? { initiator: details.initiator } : {}),
          chain: [details.url],
          method: details.method,
        });
      },
      { urls: ['http://*/*', 'https://*/*'] },
    );

    chrome.webRequest.onBeforeRedirect.addListener(
      (details) => {
        if (this.tabId === null || details.tabId !== this.tabId) return;
        const entry = this.chains.get(details.requestId);
        if (entry) entry.chain.push(details.redirectUrl);
      },
      { urls: ['http://*/*', 'https://*/*'] },
    );

    chrome.webRequest.onCompleted.addListener(
      (details) => {
        if (this.tabId === null || details.tabId !== this.tabId) return;
        this.lastActivity = Date.now();
        if (this.records.size >= NetworkCapture.MAX_RECORDS) return;
        const meta = this.chains.get(details.requestId);
        this.chains.delete(details.requestId);
        const contentType = headerValue(details.responseHeaders, 'content-type');
        const length = Number(headerValue(details.responseHeaders, 'content-length'));
        const request: ObservedRequest = {
          url: details.url,
          method: details.method,
          status: details.statusCode,
          ok: details.statusCode >= 200 && details.statusCode < 300,
          resourceType: details.type,
          firstSeen: this.startedAt,
          ...(contentType ? { contentType } : {}),
          ...(Number.isFinite(length) && length > 0 ? { size: length } : {}),
          ...(details.initiator ? { initiator: details.initiator } : {}),
          ...(meta && meta.chain.length > 1 ? { redirectChain: meta.chain } : {}),
        };
        this.records.set(details.url, request);
      },
      { urls: ['http://*/*', 'https://*/*'] },
      ['responseHeaders'],
    );
  }
}

function headerValue(headers: chrome.webRequest.HttpHeader[] | undefined, name: string): string | undefined {
  const match = headers?.find((header) => header.name.toLowerCase() === name);
  return match?.value ?? undefined;
}
