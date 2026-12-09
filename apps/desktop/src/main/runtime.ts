import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { BrowserWindow, net, protocol, session } from 'electron';
import type { SaveSnapshot } from '@game-fart/shared';
import { buildCaptureScript, buildRestoreScript, validateSnapshot } from '@game-fart/save-system';
import type { GameRecord } from '@game-fart/shared';
import type { LibraryLayout } from './paths.js';
import type { Logger } from './logger.js';
import type { AppDatabase } from './db.js';
import type { SaveStore } from '@game-fart/save-system';
import type { SettingsService } from './settings.js';

export class RuntimeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'RuntimeError';
    this.code = code;
  }
}

const MIME_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  txt: 'text/plain; charset=utf-8',
  xml: 'application/xml',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  atlas: 'text/plain; charset=utf-8',
};

/** Registers the two custom schemes. Call before app.whenReady(). */
export function registerGameSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'gamefart',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        allowServiceWorkers: true,
      },
    },
    {
      scheme: 'gamefart-asset',
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    },
  ]);
}

interface RunningGame {
  window: BrowserWindow;
  sessionId: string;
  startedAt: number;
  autoSaveTimer: NodeJS.Timeout | null;
  pendingLoad: SaveSnapshot | null;
  saving: boolean;
}

/**
 * Owns the Chromium runtime for games. Each game gets its own persistent
 * session partition, so localStorage, IndexedDB, cookies and Cache Storage stay
 * isolated and survive restarts. Game content never gets Node or Electron APIs.
 */
export class RuntimeService {
  private readonly running = new Map<string, RunningGame>();

  constructor(
    private readonly deps: {
      layout: LibraryLayout;
      db: AppDatabase;
      saveStore: SaveStore;
      settings: SettingsService;
      logger: Logger;
      onClosed: (gameId: string) => void;
      onEvent?: (event: { type: 'toast'; level: 'info' | 'warn' | 'error'; message: string }) => void;
    },
  ) {}

  registerProtocol(): void {
    protocol.handle('gamefart', async (request) => {
      const url = new URL(request.url);
      const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      const gameId = url.hostname !== 'game' ? null : segments[0];
      const relative = segments.slice(1).join('/');
      if (!gameId || !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(gameId) || !relative) {
        return new Response('Not found', { status: 404 });
      }
      const file = this.resolveFile(gameId, relative);
      if (!file) return new Response('Not found', { status: 404 });
      const response = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(response.headers);
      const extension = path.extname(file).slice(1).toLowerCase();
      headers.set('Content-Type', MIME_TYPES[extension] ?? 'application/octet-stream');
      headers.set('Cache-Control', 'no-store');
      return new Response(response.body, { status: response.status, headers });
    });

    protocol.handle('gamefart-asset', async (request) => {
      try {
        const url = new URL(request.url);
        const gameId = url.hostname;
        const relative = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
        const file = this.resolveFile(gameId, relative);
        if (!file) return new Response('Not found', { status: 404 });
        const response = await net.fetch(pathToFileURL(file).toString());
        const headers = new Headers(response.headers);
        const extension = path.extname(file).slice(1).toLowerCase();
        headers.set('Content-Type', MIME_TYPES[extension] ?? 'application/octet-stream');
        return new Response(response.body, { status: response.status, headers });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
  }

  private resolveFile(gameId: string, relative: string): string | null {
    const normalized = relative.replace(/\\/g, '/');
    if (normalized.split('/').some((segment) => segment === '..' || segment === '' || segment === '.')) return null;
    if (normalized.startsWith('/') || normalized.includes('\0')) return null;
    const root = path.join(this.deps.layout.games, gameId);
    const full = path.resolve(root, normalized);
    const normalizedRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!full.replace(/\\/g, '/').startsWith(`${normalizedRoot}/`)) return null;
    return full;
  }

  isRunning(gameId: string): boolean {
    return this.running.has(gameId);
  }

  runningGames(): string[] {
    return [...this.running.keys()];
  }

  async launch(game: GameRecord, options: { pendingSave?: SaveSnapshot } = {}): Promise<void> {
    if (this.running.has(game.id)) {
      this.running.get(game.id)!.window.focus();
      return;
    }
    const partition = `persist:gamefart-${game.id}`;
    const gameSession = session.fromPartition(partition);
    gameSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    gameSession.setPermissionCheckHandler(() => false);
    gameSession.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.url.startsWith('gamefart:') || details.url.startsWith('devtools:') || details.url.startsWith('blob:') || details.url.startsWith('data:');
      callback({ cancel: !allowed });
    });

    const window = new BrowserWindow({
      width: 1280,
      height: 820,
      minWidth: 640,
      minHeight: 480,
      backgroundColor: '#0d0f0e',
      title: game.name,
      autoHideMenuBar: true,
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        devTools: false,
        spellcheck: false,
      },
    });
    window.setMenuBarVisibility(false);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('gamefart://game/')) event.preventDefault();
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      this.deps.logger.error('runtime.crashed', { gameId: game.id, reason: details.reason });
      this.deps.onEvent?.({ type: 'toast', level: 'error', message: `${game.name} stopped because its renderer crashed (${details.reason}).` });
    });
    window.webContents.on('did-fail-load', (_event, code, description) => {
      this.deps.logger.error('runtime.load-failed', { gameId: game.id, code, description });
      this.deps.onEvent?.({ type: 'toast', level: 'error', message: `${game.name} could not start: ${description}.` });
    });

    const startedAt = Date.now();
    const sessionId = randomUUID();
    this.deps.db.startPlaySession({
      id: sessionId,
      gameId: game.id,
      startedAt: new Date(startedAt).toISOString(),
      endedAt: null,
      seconds: 0,
    });

    const runtime: RunningGame = {
      window,
      sessionId,
      startedAt,
      autoSaveTimer: null,
      pendingLoad: options.pendingSave ? validateSnapshot(options.pendingSave, game.id) : null,
      saving: false,
    };
    this.running.set(game.id, runtime);

    window.webContents.on('did-finish-load', () => {
      if (runtime.pendingLoad) {
        const snapshot = runtime.pendingLoad;
        runtime.pendingLoad = null;
        void this.applySnapshot(game.id, snapshot).catch((error: unknown) => {
          this.deps.logger.error('runtime.pending-load-failed', { gameId: game.id, message: String(error) });
        });
      }
      this.startAutoSave(game.id);
    });

    window.on('closed', () => {
      this.stopAutoSave(game.id);
      this.running.delete(game.id);
      const seconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
      try {
        this.deps.db.endPlaySession(sessionId, game.id, seconds, new Date().toISOString());
        void this.deps.db.flush().catch(() => undefined);
      } catch (error) {
        this.deps.logger.warn('runtime.close-record-failed', { gameId: game.id, message: String(error) });
      }
      this.deps.logger.info('runtime.closed', { gameId: game.id, seconds });
      this.deps.onClosed(game.id);
    });

    const entry = game.entryPoint
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    this.deps.logger.info('runtime.launch', { gameId: game.id, entry });
    await window.loadURL(`gamefart://game/${game.id}/${entry}`);
  }

  close(gameId: string): void {
    const runtime = this.running.get(gameId);
    if (runtime) runtime.window.close();
  }

  async shutdown(): Promise<void> {
    for (const [gameId, runtime] of [...this.running.entries()]) {
      this.stopAutoSave(gameId);
      runtime.window.destroy();
    }
    this.running.clear();
  }

  private startAutoSave(gameId: string): void {
    const runtime = this.running.get(gameId);
    if (!runtime) return;
    this.stopAutoSave(gameId);
    const settings = this.deps.settings.get();
    if (!settings.autoSaveEnabled) return;
    const intervalMs = Math.max(1, settings.autoSaveIntervalMinutes) * 60 * 1000;
    runtime.autoSaveTimer = setInterval(() => {
      void this.autoSave(gameId);
    }, intervalMs);
  }

  private stopAutoSave(gameId: string): void {
    const runtime = this.running.get(gameId);
    if (runtime?.autoSaveTimer) {
      clearInterval(runtime.autoSaveTimer);
      runtime.autoSaveTimer = null;
    }
  }

  /** Capture and store an auto save without reloading the running game. */
  async autoSave(gameId: string): Promise<void> {
    const runtime = this.running.get(gameId);
    if (!runtime || runtime.saving) return;
    runtime.saving = true;
    try {
      const snapshot = await this.captureSnapshot(gameId);
      const info = await this.deps.saveStore.save(gameId, 'auto', snapshot, 'Automatic snapshot');
      this.deps.db.upsertSaveSlot(info);
      await this.deps.db.flush();
      this.deps.logger.info('save.auto', { gameId, bytes: info.size });
    } catch (error) {
      this.deps.logger.warn('save.auto-failed', { gameId, message: String(error) });
    } finally {
      runtime.saving = false;
    }
  }

  async captureSnapshot(gameId: string): Promise<SaveSnapshot> {
    const runtime = this.running.get(gameId);
    if (!runtime) throw new RuntimeError('not-running', 'That game is not running. Start it before you save.');
    const raw = (await runtime.window.webContents.executeJavaScript(buildCaptureScript(), true)) as Record<string, unknown>;
    const snapshot = validateSnapshot({ ...raw, gameId }, gameId);
    this.deps.logger.info('save.capture', { gameId, localStorage: Object.keys(snapshot.localStorage).length, databases: snapshot.indexedDb.length });
    return snapshot;
  }

  /** Apply a save into the running game. The page must be loaded already. */
  async applySnapshot(gameId: string, snapshot: SaveSnapshot): Promise<void> {
    const runtime = this.running.get(gameId);
    if (!runtime) throw new RuntimeError('not-running', 'That game is not running.');
    const clean = validateSnapshot(snapshot, gameId);
    const result = (await runtime.window.webContents.executeJavaScript(buildRestoreScript(clean), true)) as {
      applied?: string[];
      warnings?: string[];
    };
    this.deps.logger.info('save.restore', { gameId, applied: result?.applied ?? [] });
    if (result?.warnings && result.warnings.length > 0) {
      this.deps.onEvent?.({ type: 'toast', level: 'warn', message: result.warnings[0]! });
    }
    if (gameId && runtime.window.isDestroyed()) return;
    // A restored save should be visible to the game right away. Reload the page
    // because most games read their storage only at start up.
    runtime.window.webContents.reload();
  }
}
