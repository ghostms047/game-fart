import { promises as fs } from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import type { DgfManifest, GameRecord } from '@game-fart/shared';
import {
  createGameId,
  isPathInside,
  MAX_PACKAGE_BYTES,
  MAX_PACKAGE_FILES,
  normalizePackagePath,
  slugify,
  ValidationError,
} from '@game-fart/shared';
import { createDgfPackage, guessKindFromPath, readDgfPackage, validateManifest } from '@game-fart/package-format';
import type { DgfInputFile } from '@game-fart/package-format';
import type { ImportOutcome } from '../shared/api.js';
import type { LibraryLayout } from './paths.js';
import type { Logger } from './logger.js';
import type { AppDatabase } from './db.js';
import type { SaveStore } from '@game-fart/save-system';
import { SaveNotFoundError } from '@game-fart/save-system';

export class LibraryError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'LibraryError';
    this.code = code;
  }
}

const METADATA_DIR = '.gamefart';
const MAX_ZIP_ENTRY_BYTES = 512 * 1024 * 1024;

export interface LibraryDependencies {
  layout: LibraryLayout;
  db: AppDatabase;
  saveStore: SaveStore;
  logger: Logger;
  onChanged?: () => void;
}

/**
 * The library owns installed game files. It never trusts a path or a name that
 * comes from a package: every path is normalized and checked again before a
 * file is written.
 */
export class LibraryService {
  constructor(private readonly deps: LibraryDependencies) {}

  async ensureLayout(): Promise<void> {
    for (const dir of [
      this.deps.layout.root,
      this.deps.layout.games,
      this.deps.layout.saves,
      this.deps.layout.backups,
      this.deps.layout.cache,
      this.deps.layout.shortcuts,
      this.deps.layout.database,
      this.deps.layout.logs,
      this.deps.layout.transfers,
      this.deps.layout.thumbnails,
    ]) {
      await fs.mkdir(dir, { recursive: true });
    }
  }

  list(): GameRecord[] {
    return this.deps.db.listGames();
  }

  get(gameId: string): GameRecord | null {
    return this.deps.db.getGame(gameId);
  }

  gameDirectory(gameId: string): string {
    return path.join(this.deps.layout.games, gameId);
  }

  async readManifest(gameId: string): Promise<DgfManifest | null> {
    try {
      const raw = await fs.readFile(path.join(this.gameDirectory(gameId), METADATA_DIR, 'manifest.json'), 'utf8');
      return validateManifest(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  /** Resolve a file inside an installed game, or null when the path escapes it. */
  resolveAsset(gameId: string, relativePath: string): string | null {
    if (!/^[a-z0-9-]+$/.test(gameId)) return null;
    const normalized = normalizePackagePath(relativePath);
    if (!normalized) return null;
    const root = this.gameDirectory(gameId);
    const full = path.resolve(root, normalized);
    return isPathInside(root, full) ? full : null;
  }

  async installPackageBytes(bytes: Uint8Array, source: string): Promise<ImportOutcome> {
    const pkg = readDgfPackage(bytes);
    this.deps.logger.info('package.validated', { gameId: pkg.manifest.gameId, files: pkg.files.length, hash: pkg.packageHash });
    return this.installValidated(pkg.manifest, pkg.files, pkg.packageHash, source, pkg.byteLength);
  }

  /** Import a plain ZIP that contains an HTML5 game (for example a creator download). */
  async installZipBundle(bytes: Uint8Array, nameHint: string): Promise<ImportOutcome> {
    if (bytes.byteLength > MAX_PACKAGE_BYTES) throw new LibraryError('too-large', 'The ZIP is larger than the 4 GiB limit.');
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(bytes);
    } catch (error) {
      throw new LibraryError('corrupt-zip', `That ZIP file cannot be read: ${(error as Error).message}`);
    }
    const names = Object.keys(entries).filter((name) => !name.endsWith('/') && entries[name]!.byteLength > 0);
    if (names.length === 0) throw new LibraryError('empty-zip', 'That ZIP file has no files.');
    if (names.length > MAX_PACKAGE_FILES) throw new LibraryError('too-large', `ZIP files are limited to ${MAX_PACKAGE_FILES} entries.`);

    // Strip a single shared top level folder, as creator ZIPs usually have one.
    const firstSegments = new Set(names.map((name) => name.split('/')[0]));
    const prefix = firstSegments.size === 1 && !names.includes('index.html') && [...firstSegments][0]!.length > 0 ? `${[...firstSegments][0]}/` : '';

    const files: DgfInputFile[] = [];
    for (const name of names) {
      const relative = prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name;
      const safe = normalizePackagePath(relative);
      if (!safe) throw new LibraryError('unsafe-path', `The ZIP contains an unsafe path: ${name}`);
      const data = entries[name]!;
      if (data.byteLength > MAX_ZIP_ENTRY_BYTES) throw new LibraryError('too-large', `The ZIP entry ${name} is too large.`);
      files.push({ path: safe, data, kind: guessKindFromPath(safe) });
    }
    const htmlFiles = files.filter((file) => file.path.toLowerCase().endsWith('.html'));
    if (htmlFiles.length === 0) throw new LibraryError('no-entry', 'That ZIP has no HTML file to start the game.');
    const entry =
      htmlFiles.find((file) => file.path === 'index.html') ??
      htmlFiles.find((file) => !file.path.includes('/')) ??
      htmlFiles.sort((a, b) => a.path.length - b.path.length)[0]!;

    const existingIds = new Set(this.list().map((game) => game.id));
    const name = path.basename(nameHint, path.extname(nameHint)) || 'Imported game';
    const created = createDgfPackage({
      gameId: createGameId(name, existingIds),
      name,
      entryPoint: entry.path,
      files,
      offlineStatus: 'offline-ready',
      description: 'Imported from a local HTML5 ZIP file.',
    });
    return this.installValidated(created.manifest, files, created.packageHash, 'zip-import', created.bytes.byteLength);
  }

  async importFile(filePath: string): Promise<ImportOutcome> {
    const stat = await fs.stat(filePath);
    if (stat.size > MAX_PACKAGE_BYTES) throw new LibraryError('too-large', 'That file is larger than the 4 GiB limit.');
    const bytes = new Uint8Array(await fs.readFile(filePath));
    if (filePath.toLowerCase().endsWith('.dgf')) return this.installPackageBytes(bytes, filePath);
    if (filePath.toLowerCase().endsWith('.zip')) return this.installZipBundle(bytes, path.basename(filePath));
    throw new LibraryError('unsupported', 'Game Fart can import .dgf packages and HTML5 .zip files.');
  }

  private async installValidated(
    manifest: DgfManifest,
    files: ReadonlyArray<{ path: string; data: Uint8Array }>,
    packageHash: string,
    source: string,
    byteLength: number,
  ): Promise<ImportOutcome> {
    await this.ensureLayout();
    const gameId = manifest.gameId;
    const finalDir = this.gameDirectory(gameId);
    const tempDir = path.join(this.deps.layout.games, `.install-${gameId}-${Date.now()}`);
    await fs.mkdir(tempDir, { recursive: true });

    try {
      let totalSize = 0;
      for (const file of files) {
        const safe = normalizePackagePath(file.path);
        if (!safe) throw new LibraryError('unsafe-path', `The package contains an unsafe path: ${file.path}`);
        const full = path.resolve(tempDir, safe);
        if (!isPathInside(tempDir, full)) throw new LibraryError('unsafe-path', `The package path escapes the game folder: ${file.path}`);
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, file.data);
        totalSize += file.data.byteLength;
      }
      const metadataDir = path.join(tempDir, METADATA_DIR);
      await fs.mkdir(metadataDir, { recursive: true });
      await fs.writeFile(path.join(metadataDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
      await fs.writeFile(path.join(metadataDir, 'package.json'), JSON.stringify({ packageHash, source, installedAt: new Date().toISOString(), byteLength }, null, 2), 'utf8');

      const existing = this.deps.db.getGame(gameId);
      const backupDir = path.join(this.deps.layout.games, `.old-${gameId}-${Date.now()}`);
      if (existing) await fs.rename(finalDir, backupDir);
      await fs.rename(tempDir, finalDir);
      if (existing) await fs.rm(backupDir, { recursive: true, force: true });

      const thumbnail = manifest.thumbnail && manifest.files.some((file) => file.path === manifest.thumbnail) ? manifest.thumbnail : null;
      const record: GameRecord = {
        id: gameId,
        name: manifest.name,
        version: manifest.version,
        engine: 'html5',
        path: finalDir,
        packageId: packageHash,
        thumbnail,
        size: totalSize,
        offlineStatus: manifest.offlineStatus,
        hidden: existing?.hidden ?? false,
        favorite: existing?.favorite ?? false,
        shortcutPath: existing?.shortcutPath ?? null,
        genre: manifest.genre ?? null,
        description: manifest.description ?? null,
        entryPoint: manifest.entryPoint,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        lastPlayedAt: existing?.lastPlayedAt ?? null,
        playSeconds: existing?.playSeconds ?? 0,
        saveCount: existing?.saveCount ?? 0,
      };
      if (existing) {
        this.deps.db.updateGame(gameId, {
          name: record.name,
          version: record.version,
          size: record.size,
          offlineStatus: record.offlineStatus,
          thumbnail: record.thumbnail,
          packageId: record.packageId,
          genre: record.genre,
          description: record.description,
        });
      } else {
        this.deps.db.insertGame(record);
      }
      this.deps.db.addPackage({
        id: `${gameId}:${packageHash.slice(0, 16)}`,
        gameId,
        packageHash,
        formatVersion: manifest.formatVersion,
        installedAt: new Date().toISOString(),
        source,
        fileCount: manifest.files.length,
        size: totalSize,
      });
      await this.deps.db.flush();
      this.deps.logger.info('package.installed', { gameId, name: manifest.name, files: manifest.files.length, size: totalSize, updated: Boolean(existing) });
      this.deps.onChanged?.();
      return { game: this.deps.db.getGame(gameId)!, packageHash, installedFiles: manifest.files.length };
    } catch (error) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  async exportGame(
    gameId: string,
    options: { includeSaveData: boolean; includeBackups: boolean },
    destination: string,
  ): Promise<string> {
    const game = this.deps.db.getGame(gameId);
    if (!game) throw new LibraryError('not-found', 'That game is not installed.');
    const manifest = await this.readManifest(gameId);
    if (!manifest) throw new LibraryError('missing-manifest', 'The installed game has no manifest and cannot be exported.');
    const files: DgfInputFile[] = [];
    for (const record of manifest.files) {
      const full = this.resolveAsset(gameId, record.path);
      if (!full) throw new LibraryError('unsafe-path', `The installed game has an unsafe path: ${record.path}`);
      try {
        const data = new Uint8Array(await fs.readFile(full));
        files.push({ path: record.path, data, kind: record.kind, ...(record.sourceUrl ? { sourceUrl: record.sourceUrl } : {}) });
      } catch {
        throw new LibraryError('missing-file', `The installed game is missing the file ${record.path}.`);
      }
    }
    let saveSnapshot: unknown;
    let backups: unknown;
    if (options.includeSaveData) {
      const latest = await this.deps.saveStore.latestSnapshot(gameId).catch((error: unknown) => {
        if (error instanceof SaveNotFoundError) return null;
        throw error;
      });
      if (latest) saveSnapshot = latest;
    }
    if (options.includeBackups) {
      const slots = await this.deps.saveStore.listSlots(gameId);
      const entries: Array<{ slot: string; snapshot: unknown }> = [];
      for (const slot of slots) {
        try {
          entries.push({ slot: slot.slot, snapshot: await this.deps.saveStore.load(gameId, slot.slot) });
        } catch {
          // A slot that vanished between list and load is skipped.
        }
      }
      for (const backup of (await this.deps.saveStore.listBackups(gameId)).slice(0, 10)) {
        try {
          entries.push({ slot: `backup:${backup.slot}`, snapshot: await this.deps.saveStore.restoreBackup(gameId, backup.slot) });
        } catch {
          // Skip unreadable backups.
        }
      }
      if (entries.length > 0) backups = entries;
    }
    const created = createDgfPackage({
      gameId,
      name: manifest.name,
      version: manifest.version,
      entryPoint: manifest.entryPoint,
      pageUrl: manifest.pageUrl,
      description: manifest.description,
      genre: manifest.genre,
      thumbnail: manifest.thumbnail,
      offlineStatus: manifest.offlineStatus,
      createdAt: manifest.createdAt,
      files,
      ...(saveSnapshot !== undefined ? { saveSnapshot } : {}),
      ...(backups !== undefined ? { backups } : {}),
    });
    await fs.mkdir(path.dirname(destination), { recursive: true });
    const tmp = `${destination}.tmp`;
    await fs.writeFile(tmp, created.bytes);
    await fs.rename(tmp, destination);
    this.deps.logger.info('package.exported', { gameId, destination, bytes: created.bytes.byteLength });
    return destination;
  }

  async remove(gameId: string): Promise<void> {
    const game = this.deps.db.getGame(gameId);
    if (!game) throw new LibraryError('not-found', 'That game is not installed.');
    await fs.rm(this.gameDirectory(gameId), { recursive: true, force: true });
    await fs.rm(path.join(this.deps.layout.saves, gameId), { recursive: true, force: true });
    await fs.rm(path.join(this.deps.layout.backups, gameId), { recursive: true, force: true });
    this.deps.db.deleteGame(gameId);
    await this.deps.db.flush();
    this.deps.logger.info('game.removed', { gameId });
    this.deps.onChanged?.();
  }

  async setHidden(gameId: string, hidden: boolean): Promise<GameRecord> {
    const game = this.deps.db.getGame(gameId);
    if (!game) throw new LibraryError('not-found', 'That game is not installed.');
    this.deps.db.updateGame(gameId, { hidden });
    await this.deps.db.flush();
    this.deps.logger.info('game.visibility', { gameId, hidden });
    this.deps.onChanged?.();
    return this.deps.db.getGame(gameId)!;
  }

  async setFavorite(gameId: string, favorite: boolean): Promise<GameRecord> {
    const game = this.deps.db.getGame(gameId);
    if (!game) throw new LibraryError('not-found', 'That game is not installed.');
    this.deps.db.updateGame(gameId, { favorite });
    await this.deps.db.flush();
    this.deps.onChanged?.();
    return this.deps.db.getGame(gameId)!;
  }

  async setShortcutPath(gameId: string, shortcutPath: string | null): Promise<void> {
    this.deps.db.setShortcut(gameId, shortcutPath);
    await this.deps.db.flush();
    this.deps.onChanged?.();
  }

  async getSavesSummary(gameId: string): Promise<{ slots: number; backups: number; bytes: number }> {
    const slots = await this.deps.saveStore.listSlots(gameId);
    const backups = await this.deps.saveStore.listBackups(gameId);
    return {
      slots: slots.length,
      backups: backups.length,
      bytes: slots.reduce((sum, slot) => sum + slot.size, 0) + backups.reduce((sum, backup) => sum + backup.size, 0),
    };
  }

  async cacheUsage(): Promise<number> {
    const walk = async (dir: string): Promise<number> => {
      let total = 0;
      let entries: import('node:fs').Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return 0;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) total += await walk(full);
        else if (entry.isFile()) total += (await fs.stat(full)).size;
      }
      return total;
    };
    return walk(this.deps.layout.cache);
  }

  async clearCache(): Promise<number> {
    const before = await this.cacheUsage();
    await fs.rm(this.deps.layout.cache, { recursive: true, force: true });
    await fs.mkdir(this.deps.layout.cache, { recursive: true });
    await fs.mkdir(this.deps.layout.thumbnails, { recursive: true });
    this.deps.logger.info('cache.cleared', { freedBytes: before });
    this.deps.onChanged?.();
    return before;
  }
}

/** Small helper shared with tools and tests. */
export function makeGameIdFromName(name: string, existing: ReadonlySet<string> = new Set()): string {
  if (!name.trim()) throw new ValidationError('A game needs a name.');
  return createGameId(slugify(name), existing);
}
