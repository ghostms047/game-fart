import { promises as fs } from 'node:fs';
import path from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogSink {
  info(event: string, data?: Record<string, unknown>): void;
  warn(event: string, data?: Record<string, unknown>): void;
  error(event: string, data?: Record<string, unknown>): void;
  flush(): Promise<void>;
}

export const quietLogger: LogSink = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  flush: async () => undefined,
};

const MAX_LOG_BYTES = 2 * 1024 * 1024;

/** Structured JSONL log. Secrets and file contents are never logged. */
export class Logger implements LogSink {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly logsDir: string) {}


  private async write(level: LogLevel, event: string, data?: Record<string, unknown>): Promise<void> {
    const line = JSON.stringify({
      time: new Date().toISOString(),
      level,
      event,
      ...(data ? { data } : {}),
    });
    const file = path.join(this.logsDir, 'game-fart.log');
    try {
      await fs.mkdir(this.logsDir, { recursive: true });
      const stat = await fs.stat(file).catch(() => null);
      if (stat && stat.size > MAX_LOG_BYTES) {
        await fs.rename(file, path.join(this.logsDir, 'game-fart.old.log')).catch(() => undefined);
      }
      await fs.appendFile(file, `${line}\n`, 'utf8');
    } catch {
      // Logging must never break the app.
    }
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  }

  info(event: string, data?: Record<string, unknown>): void {
    this.queue = this.queue.then(() => this.write('info', event, data));
  }

  warn(event: string, data?: Record<string, unknown>): void {
    this.queue = this.queue.then(() => this.write('warn', event, data));
  }

  error(event: string, data?: Record<string, unknown>): void {
    this.queue = this.queue.then(() => this.write('error', event, data));
  }

  flush(): Promise<void> {
    return this.queue;
  }
}
