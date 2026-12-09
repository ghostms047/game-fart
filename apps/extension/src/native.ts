import type { ProtocolEvent, ProtocolResponse } from '@game-fart/shared';

export const NATIVE_HOST_NAME = 'com.gamefart.host';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: number;
}

/**
 * Thin wrapper around the native messaging port. Requests have ids and time out,
 * so a missing desktop app cannot leave the popup waiting forever.
 */
export class NativeClient {
  private port: chrome.runtime.Port | null = null;
  private readonly pending = new Map<string, Pending>();
  private counter = 0;
  private eventListener: ((event: ProtocolEvent) => void) | null = null;

  get connected(): boolean {
    return this.port !== null;
  }

  onEvent(listener: (event: ProtocolEvent) => void): void {
    this.eventListener = listener;
  }

  connect(): boolean {
    if (this.port) return true;
    try {
      const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
      port.onMessage.addListener((message: unknown) => this.receive(message));
      port.onDisconnect.addListener(() => {
        const message = chrome.runtime.lastError?.message ?? 'The Game Fart desktop app is not reachable.';
        this.port = null;
        for (const pending of this.pending.values()) {
          window.clearTimeout(pending.timer);
          pending.reject(new Error(message));
        }
        this.pending.clear();
      });
      this.port = port;
      return true;
    } catch {
      this.port = null;
      return false;
    }
  }

  private receive(raw: unknown): void {
    const message = raw as ProtocolResponse & Partial<ProtocolEvent>;
    if (message && message.type === 'event') {
      this.eventListener?.(message as ProtocolEvent);
      return;
    }
    if (!message || typeof message.id !== 'string') return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    window.clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new Error(message.error?.message ?? 'The desktop app reported an error.'));
  }

  request(type: string, payload: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<unknown> {
    if (!this.port && !this.connect()) {
      return Promise.reject(new Error('The Game Fart native host is not installed. Run tools/install-native-host.mjs first.'));
    }
    const id = `${Date.now()}-${this.counter++}`;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Game Fart Desktop did not answer in time.'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.port!.postMessage({ v: 1, id, type, payload });
      } catch (error) {
        window.clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error((error as Error).message));
      }
    });
  }

  disconnect(): void {
    this.port?.disconnect();
    this.port = null;
  }
}
