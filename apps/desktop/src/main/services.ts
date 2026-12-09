import { promises as fs } from 'node:fs';
import path from 'node:path';
import { assertGameId, isPathInside, isValidGameId } from '@game-fart/shared';
import type { CommandType } from '@game-fart/shared';
import { readDgfPackage } from '@game-fart/package-format';
import { SaveStore } from '@game-fart/save-system';
import type { AppSnapshot, DesktopEvent, ImportOutcome, LibraryStats } from '../shared/api.js';
import type { AppDatabase } from './db.js';
import { AppDatabase as Database } from './db.js';
import { BridgeServer } from './bridge.js';
import { DownloadService } from './downloader.js';
import { LibraryService } from './library.js';
import { Logger, quietLogger, type LogSink } from './logger.js';
import { libraryLayout, type LibraryLayout } from './paths.js';
import { RuntimeService } from './runtime.js';
import { SavesService } from './saves.js';
import { SettingsService } from './settings.js';
import { ShortcutService } from './shortcuts.js';

export interface ServiceOptions {
  userDataDir: string;
  homeDir: string;
  wasmPath: string;
  executablePath: string;
  version: string;
}

/**
 * Wires every subsystem together and owns the single event bus that the UI and
 * the native messaging bridge listen to.
 */
export class AppServices {
  readonly logger: Logger;
  readonly settings: SettingsService;
  readonly db: AppDatabase;
  readonly layout: LibraryLayout;
  readonly library: LibraryService;
  readonly saveStore: SaveStore;
  readonly runtime: RuntimeService;
  readonly saves: SavesService;
  readonly shortcuts: ShortcutService;
  readonly downloads: DownloadService;
  readonly bridge: BridgeServer;
  private readonly listeners = new Set<(event: DesktopEvent) => void>();

  private constructor(
    private readonly options: ServiceOptions,
    parts: {
      logger: Logger;
      settings: SettingsService;
      db: AppDatabase;
      layout: LibraryLayout;
      library: LibraryService;
      saveStore: SaveStore;
      runtime: RuntimeService;
      saves: SavesService;
      shortcuts: ShortcutService;
      downloads: DownloadService;
      bridge: BridgeServer;
    },
  ) {
    this.logger = parts.logger;
    this.settings = parts.settings;
    this.db = parts.db;
    this.layout = parts.layout;
    this.library = parts.library;
    this.saveStore = parts.saveStore;
    this.runtime = parts.runtime;
    this.saves = parts.saves;
    this.shortcuts = parts.shortcuts;
    this.downloads = parts.downloads;
    this.bridge = parts.bridge;
  }

  static async create(options: ServiceOptions): Promise<AppServices> {
    const settings = await SettingsService.load(options.userDataDir, options.homeDir, quietLogger);
    const layout = libraryLayout(settings.get().libraryPath);
    const logger = new Logger(layout.logs);
    const db = await Database.open(layout.dbFile, options.wasmPath, logger);
    const saveStore = new SaveStore(layout.saves, layout.backups);

    let emit: (event: DesktopEvent) => void = () => undefined;
    let broadcastDownloads: (progress: unknown) => void = () => undefined;
    let broadcastPackageCreated: (gameId: string) => void = () => undefined;
    let services: AppServices | null = null;

    let bridge: BridgeServer | null = null;
    const broadcast = (event: string, payload: unknown): void => bridge?.broadcast(event, payload);
    broadcastDownloads = (progress) => broadcast('DOWNLOAD_PROGRESS', progress);
    broadcastPackageCreated = (gameId) => {
      const game = db.getGame(gameId);
      broadcast('PACKAGE_CREATED', { gameId, name: game?.name ?? '', installed: true, path: game?.path ?? null });
    };

    const library = new LibraryService({ layout, db, saveStore, logger, onChanged: () => emit({ type: 'library-changed' }) });
    await library.ensureLayout();

    const runtime = new RuntimeService({
      layout,
      db,
      saveStore,
      settings,
      logger,
      onClosed: (gameId) => emit({ type: 'runtime-closed', gameId }),
      onEvent: (event) => emit(event),
    });
    const saves = new SavesService({ saveStore, db, runtime, library, logger, onChanged: () => emit({ type: 'library-changed' }) });
    const shortcuts = new ShortcutService({
      layout,
      db,
      executablePath: options.executablePath,
      logger,
      onChanged: () => emit({ type: 'library-changed' }),
    });
    const downloads = new DownloadService({
      layout,
      library,
      settings,
      logger,
      onProgress: (progress) => {
        emit({ type: 'download-progress', progress });
        broadcastDownloads(progress);
      },
      onCompleted: () => {
        emit({ type: 'library-changed' });
      },
    });

    bridge = new BridgeServer(
      path.join(options.userDataDir, 'bridge.json'),
      {
        handleCommand: (type, payload) =>
          services ? services.handleCommand(type, payload) : Promise.reject(new Error('Game Fart is still starting.')),
      },
      (level, message) => logger[level](`bridge.${level}`, { message }),
    );

    const instance = new AppServices(options, {
      logger,
      settings,
      db,
      layout,
      library,
      saveStore,
      runtime,
      saves,
      shortcuts,
      downloads,
      bridge,
    });
    services = instance;
    emit = (event) => instance.emit(event);
    // The package ID that was just installed is announced by the library change.
    downloads.setCompletionHook((gameId) => broadcastPackageCreated(gameId));
    instance.logger.info('app.services-ready', { version: options.version, libraryPath: layout.root });
    instance.cleanupStaleInstalls().catch((error: unknown) => instance.logger.warn('install.cleanup-failed', { message: String(error) }));
    return instance;
  }

  private async cleanupStaleInstalls(): Promise<void> {
    const entries = await fs.readdir(this.layout.games).catch(() => [] as string[]);
    for (const entry of entries) {
      if (!entry.startsWith('.install-') && !entry.startsWith('.old-')) continue;
      await fs.rm(path.join(this.layout.games, entry), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  subscribe(listener: (event: DesktopEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: DesktopEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.logger.warn('event.listener-failed', { message: String(error) });
      }
    }
  }

  async stats(): Promise<LibraryStats> {
    const games = this.db.listGames();
    const saveBytes = (await this.directorySize(this.layout.saves)) + (await this.directorySize(this.layout.backups));
    return {
      gameCount: games.length,
      totalBytes: games.reduce((sum, game) => sum + game.size, 0),
      hiddenCount: games.filter((game) => game.hidden).length,
      saveBytes,
      cacheBytes: await this.library.cacheUsage(),
    };
  }

  private async directorySize(directory: string): Promise<number> {
    let total = 0;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) total += await this.directorySize(full);
      else if (entry.isFile()) total += (await fs.stat(full).catch(() => ({ size: 0 }))).size;
    }
    return total;
  }

  async snapshot(): Promise<AppSnapshot> {
    return {
      games: this.db.listGames(),
      settings: this.settings.get(),
      downloads: this.downloads.list(),
      stats: await this.stats(),
      platform: process.platform,
      version: this.options.version,
      logsPath: this.layout.logs,
    };
  }

  async importFromPath(filePath: string): Promise<ImportOutcome> {
    if (!path.isAbsolute(filePath)) throw new Error('The import path must be an absolute path.');
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error('Select a .dgf package or a .zip file.');
    if (filePath.toLowerCase().endsWith('.dgf')) {
      const bytes = new Uint8Array(await fs.readFile(filePath));
      const pkg = readDgfPackage(bytes);
      const outcome = await this.library.installPackageBytes(bytes, filePath);
      await this.saves.adoptPackageSaves(pkg.manifest.gameId, pkg.saveSnapshot, pkg.backups);
      return outcome;
    }
    return this.library.importFile(filePath);
  }

  async removeGame(gameId: string): Promise<void> {
    assertGameId(gameId);
    const game = this.db.getGame(gameId);
    if (!game) throw new Error('That game is not installed.');
    if (this.runtime.isRunning(gameId)) this.runtime.close(gameId);
    await this.shortcuts.removeForGame(game);
    await this.saves.removeAll(gameId);
    await this.library.remove(gameId);
    this.emit({ type: 'library-changed' });
  }

  async setShortcut(gameId: string, enabled: boolean): Promise<void> {
    assertGameId(gameId);
    const game = this.db.getGame(gameId);
    if (!game) throw new Error('That game is not installed.');
    if (enabled) await this.shortcuts.enable(game);
    else await this.shortcuts.disable(game);
  }

  async launchGame(gameId: string): Promise<void> {
    assertGameId(gameId);
    const game = this.db.getGame(gameId);
    if (!game) throw new Error('That game is not installed.');
    await this.runtime.launch(game);
  }

  async changeLibraryRoot(nextRoot: string): Promise<void> {
    if (!path.isAbsolute(nextRoot)) throw new Error('The library path must be absolute.');
    const current = this.settings.get().libraryPath;
    if (path.resolve(current) === path.resolve(nextRoot)) return;
    if (isPathInside(current, nextRoot) || isPathInside(nextRoot, current)) {
      throw new Error('Choose a folder outside the current library folder.');
    }
    await fs.mkdir(nextRoot, { recursive: true });
    const probe = path.join(nextRoot, '.gamefart-write-test');
    try {
      await fs.writeFile(probe, 'ok', { flag: 'wx' });
    } catch {
      throw new Error('That folder is not writable.');
    } finally {
      await fs.rm(probe, { force: true }).catch(() => undefined);
    }
    const existing = (await fs.readdir(nextRoot)).filter((entry) => entry !== '.gamefart-write-test');
    if (existing.length > 0) throw new Error('The new library folder must be empty.');

    await this.db.close();
    for (const key of ['games', 'saves', 'backups', 'cache', 'shortcuts', 'database'] as const) {
      const from = path.join(this.layout.root, key);
      const to = path.join(nextRoot, key);
      const exists = await fs.access(from).then(() => true).catch(() => false);
      if (!exists) continue;
      try {
        await fs.rename(from, to);
      } catch {
        await fs.cp(from, to, { recursive: true, errorOnExist: false });
        await fs.rm(from, { recursive: true, force: true });
      }
    }
    await this.settings.update({ libraryPath: nextRoot });
    this.logger.info('library.moved', { from: current, to: nextRoot });
  }

  /** Commands shared by the IPC UI and the native messaging bridge. */
  async handleCommand(type: CommandType, payload: Record<string, unknown>): Promise<unknown> {
    switch (type) {
      case 'PING':
        return { pong: true, version: 1, app: this.options.version };
      case 'GET_LIBRARY':
        return this.db.listGames().filter((game) => !game.hidden);
      case 'ANALYZE': {
        const pageUrl = requireUrl(payload['pageUrl']);
        const name = typeof payload['name'] === 'string' ? payload['name'] : undefined;
        return this.downloads.analyze(pageUrl, name);
      }
      case 'START_DOWNLOAD': {
        const analysis = payload['analysis'];
        const pageUrl = analysis ? requireAnalysisUrl(analysis) : requireUrl(payload['pageUrl']);
        return this.downloads.start({
          pageUrl,
          ...(typeof payload['name'] === 'string' ? { name: payload['name'] } : {}),
          ...(analysis ? { analysis: analysis as never } : {}),
          ...(payload['allowPartial'] === true ? { allowPartial: true } : {}),
        });
      }
      case 'CANCEL_DOWNLOAD': {
        const jobId = payload['jobId'];
        if (typeof jobId !== 'string') throw new Error('A job id is required.');
        this.downloads.cancel(jobId);
        return { cancelled: true };
      }
      case 'IMPORT_PACKAGE': {
        const filePath = payload['path'];
        if (typeof filePath !== 'string') throw new Error('A package path is required.');
        return this.importFromPath(filePath);
      }
      case 'OPEN_GAME': {
        const gameId = payload['gameId'];
        if (!isValidGameId(gameId)) throw new Error('A valid game id is required.');
        await this.launchGame(gameId);
        return { launched: true };
      }
      case 'SAVE_GAME': {
        const gameId = assertGameId(payload['gameId']);
        const slot = requireSlot(payload['slot']);
        return this.saves.save(gameId, slot, typeof payload['label'] === 'string' ? payload['label'] : undefined);
      }
      case 'LOAD_GAME': {
        const gameId = assertGameId(payload['gameId']);
        const slot = requireSlot(payload['slot']);
        await this.saves.load(gameId, slot);
        return { loaded: true };
      }
      case 'AUTH':
        throw new Error('AUTH is only accepted on the local bridge.');
      default:
        throw new Error('Unknown command.');
    }
  }

  async dispose(): Promise<void> {
    await this.runtime.shutdown();
    // Let the window close handlers write their last play session first.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await this.bridge.stop();
    await this.db.close();
  }
}

function requireUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('A valid page URL is required.');
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https pages are supported.');
  return url.toString();
}

function requireAnalysisUrl(value: unknown): string {
  if (typeof value !== 'object' || value === null || typeof (value as { pageUrl?: unknown }).pageUrl !== 'string') {
    throw new Error('The analysis is missing its page URL.');
  }
  return requireUrl((value as { pageUrl: string }).pageUrl);
}

function requireSlot(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(value)) throw new Error('A valid save slot is required.');
  return value;
}

export type { LogSink };
