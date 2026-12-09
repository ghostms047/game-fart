import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { NativeMessagingHost } from '@game-fart/native-messaging';
import type { CommandType } from '@game-fart/shared';

export interface BridgeInfo {
  port: number;
  token: string;
  pid: number;
  startedAt: string;
}

export interface BridgeCommandHandler {
  handleCommand(type: CommandType, payload: Record<string, unknown>): Promise<unknown>;
}

/**
 * Local bridge between the Chrome native messaging host and the running desktop
 * app. It listens only on 127.0.0.1, needs the random token from a mode 0600
 * file, and speaks the same validated protocol as native messaging.
 */
export class BridgeServer {
  private server: net.Server | null = null;
  private readonly token = randomBytes(24).toString('hex');
  private readonly hosts = new Set<NativeMessagingHost>();
  private info: BridgeInfo | null = null;

  constructor(
    private readonly file: string,
    private readonly handler: BridgeCommandHandler,
    private readonly log: (level: 'info' | 'warn' | 'error', message: string) => void,
  ) {}

  async start(): Promise<BridgeInfo> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const server = net.createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('The local bridge could not get a port.');
    this.server = server;
    this.info = { port: address.port, token: this.token, pid: process.pid, startedAt: new Date().toISOString() };
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.info, null, 2), { mode: 0o600 });
    await fs.rename(tmp, this.file);
    await fs.chmod(this.file, 0o600).catch(() => undefined);
    this.log('info', `Local bridge listening on 127.0.0.1:${address.port}`);
    return this.info;
  }

  private accept(socket: net.Socket): void {
    let authenticated = false;
    const host = new NativeMessagingHost(
      {
        handleCommand: async (type, payload) => {
          if (!authenticated) {
            if (type === 'AUTH' && typeof payload['token'] === 'string' && payload['token'] === this.token) {
              authenticated = true;
              this.hosts.add(host);
              return { authenticated: true, pid: process.pid, version: 1 };
            }
            throw new Error('The local bridge rejected this connection: bad token.');
          }
          return this.handler.handleCommand(type, payload);
        },
        emit: (event, payload) => host.sendEvent(event, payload),
        log: (level, message) => this.log(level, message),
      },
      socket,
    );
    socket.on('error', (error) => this.log('warn', `Bridge socket error: ${error.message}`));
    socket.on('close', () => this.hosts.delete(host));
    host.attach(socket);
  }

  /** Send an event to every connected extension. */
  broadcast(event: string, payload: unknown): void {
    for (const host of this.hosts) host.sendEvent(event, payload);
  }

  async stop(): Promise<void> {
    this.hosts.clear();
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
      this.server = null;
    });
    await fs.rm(this.file, { force: true }).catch(() => undefined);
  }

  get bridgeInfo(): BridgeInfo | null {
    return this.info ? { ...this.info } : null;
  }
}

/** Client side, used by the `--native-host` process. */
export async function connectBridge(
  bridgeFile: string,
  options: { spawnDesktop: () => void; timeoutMs?: number },
): Promise<{ socket: net.Socket; info: BridgeInfo }> {
  const deadline = Date.now() + (options.timeoutMs ?? 25_000);
  let spawned = false;
  for (;;) {
    try {
      const info = JSON.parse(await fs.readFile(bridgeFile, 'utf8')) as BridgeInfo;
      const socket = await tryConnect(info);
      if (socket) return { socket, info };
    } catch {
      // The desktop app is not running yet.
    }
    if (!spawned) {
      spawned = true;
      options.spawnDesktop();
    }
    if (Date.now() > deadline) {
      throw new Error('Game Fart Desktop did not start in time. Open Game Fart and try again.');
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function tryConnect(info: BridgeInfo): Promise<net.Socket | null> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: info.port });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(null);
    }, 1500);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}

export function bridgeRequestId(): string {
  return randomUUID();
}
