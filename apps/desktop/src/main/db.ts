import { promises as fs } from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database, type SqlValue } from 'sql.js';
import type { GameRecord, OfflineStatus, PlaySession, SaveSlotInfo } from '@game-fart/shared';
import type { Logger } from './logger.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  engine TEXT NOT NULL,
  path TEXT NOT NULL,
  package_id TEXT,
  thumbnail TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  offline_status TEXT NOT NULL DEFAULT 'unknown',
  hidden INTEGER NOT NULL DEFAULT 0,
  favorite INTEGER NOT NULL DEFAULT 0,
  shortcut_path TEXT,
  genre TEXT,
  description TEXT,
  entry_point TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_played_at TEXT,
  play_seconds INTEGER NOT NULL DEFAULT 0,
  save_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS packages (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  package_hash TEXT NOT NULL,
  format_version INTEGER NOT NULL,
  installed_at TEXT NOT NULL,
  source TEXT,
  file_count INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS save_slots (
  game_id TEXT NOT NULL,
  slot TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  label TEXT,
  kind TEXT NOT NULL,
  PRIMARY KEY (game_id, slot)
);
CREATE TABLE IF NOT EXISTS save_backups (
  game_id TEXT NOT NULL,
  backup_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  label TEXT,
  PRIMARY KEY (game_id, backup_id)
);
CREATE TABLE IF NOT EXISTS play_sessions (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  seconds INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS shortcuts (
  game_id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS games_last_played ON games(last_played_at);
`;

interface GameRow {
  id: string;
  name: string;
  version: string;
  engine: string;
  path: string;
  package_id: string | null;
  thumbnail: string | null;
  size: number;
  offline_status: string;
  hidden: number;
  favorite: number;
  shortcut_path: string | null;
  genre: string | null;
  description: string | null;
  entry_point: string;
  created_at: string;
  last_played_at: string | null;
  play_seconds: number;
  save_count: number;
}

function toGame(row: GameRow): GameRecord {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    engine: row.engine,
    path: row.path,
    packageId: row.package_id,
    thumbnail: row.thumbnail,
    size: row.size,
    offlineStatus: row.offline_status as OfflineStatus,
    hidden: row.hidden === 1,
    favorite: row.favorite === 1,
    shortcutPath: row.shortcut_path,
    genre: row.genre,
    description: row.description,
    entryPoint: row.entry_point,
    createdAt: row.created_at,
    lastPlayedAt: row.last_played_at,
    playSeconds: row.play_seconds,
    saveCount: row.save_count,
  };
}

/**
 * SQLite through sql.js (WASM). The database file is exported atomically after
 * each change, so a crash cannot leave a half written database.
 */
export class AppDatabase {
  private flushTimer: NodeJS.Timeout | null = null;
  private closed = false;

  private constructor(
    private readonly db: Database,
    private readonly file: string,
    private readonly logger: Logger,
  ) {}

  static async open(file: string, wasmPath: string, logger: Logger): Promise<AppDatabase> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const SQL = await initSqlJs({ locateFile: () => wasmPath });
    let bytes: Uint8Array | undefined;
    try {
      bytes = await fs.readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const db = bytes ? new SQL.Database(bytes) : new SQL.Database();
    db.run(SCHEMA);
    db.run('PRAGMA user_version = 1');
    const instance = new AppDatabase(db, file, logger);
    await instance.flush();
    logger.info('database.opened', { file, size: bytes?.byteLength ?? 0 });
    return instance;
  }

  private rows<T>(sql: string, params: SqlValue[] = []): T[] {
    const statement = this.db.prepare(sql);
    try {
      statement.bind(params);
      const out: T[] = [];
      while (statement.step()) out.push(statement.getAsObject() as T);
      return out;
    } finally {
      statement.free();
    }
  }

  private run(sql: string, params: SqlValue[] = []): void {
    this.db.run(sql, params);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush().catch((error: unknown) => this.logger.error('database.flush-failed', { message: String(error) }));
    }, 300);
  }

  async flush(): Promise<void> {
    if (this.closed) return;
    const bytes = this.db.export();
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, bytes);
    await fs.rename(tmp, this.file);
  }

  async close(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    await this.flush();
    this.db.close();
    this.closed = true;
  }

  listGames(): GameRecord[] {
    return this.rows<GameRow>('SELECT * FROM games ORDER BY created_at DESC').map(toGame);
  }

  getGame(id: string): GameRecord | null {
    const rows = this.rows<GameRow>('SELECT * FROM games WHERE id = ?', [id]);
    return rows[0] ? toGame(rows[0]) : null;
  }

  insertGame(game: GameRecord): void {
    this.db.run(
      `INSERT INTO games (id, name, version, engine, path, package_id, thumbnail, size, offline_status, hidden, favorite, shortcut_path, genre, description, entry_point, created_at, last_played_at, play_seconds, save_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        game.id,
        game.name,
        game.version,
        game.engine,
        game.path,
        game.packageId,
        game.thumbnail,
        game.size,
        game.offlineStatus,
        game.hidden ? 1 : 0,
        game.favorite ? 1 : 0,
        game.shortcutPath,
        game.genre,
        game.description,
        game.entryPoint,
        game.createdAt,
        game.lastPlayedAt,
        game.playSeconds,
        game.saveCount,
      ],
    );
    this.scheduleFlush();
  }

  updateGame(gameId: string, fields: Partial<Pick<GameRecord, 'name' | 'hidden' | 'favorite' | 'shortcutPath' | 'lastPlayedAt' | 'playSeconds' | 'saveCount' | 'offlineStatus' | 'thumbnail' | 'size' | 'version' | 'genre' | 'description' | 'packageId'>>): void {
    const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
    if (entries.length === 0) return;
    const columnMap: Record<string, string> = {
      name: 'name',
      hidden: 'hidden',
      favorite: 'favorite',
      shortcutPath: 'shortcut_path',
      lastPlayedAt: 'last_played_at',
      playSeconds: 'play_seconds',
      saveCount: 'save_count',
      offlineStatus: 'offline_status',
      thumbnail: 'thumbnail',
      size: 'size',
      version: 'version',
      genre: 'genre',
      description: 'description',
      packageId: 'package_id',
    };
    const sets: string[] = [];
    const values: SqlValue[] = [];
    for (const [key, value] of entries) {
      const column = columnMap[key];
      if (!column) continue;
      sets.push(`${column} = ?`);
      values.push(typeof value === 'boolean' ? (value ? 1 : 0) : (value as SqlValue));
    }
    values.push(gameId);
    this.run(`UPDATE games SET ${sets.join(', ')} WHERE id = ?`, values);
  }

  deleteGame(gameId: string): void {
    this.db.run('BEGIN');
    try {
      this.db.run('DELETE FROM games WHERE id = ?', [gameId]);
      this.db.run('DELETE FROM packages WHERE game_id = ?', [gameId]);
      this.db.run('DELETE FROM save_slots WHERE game_id = ?', [gameId]);
      this.db.run('DELETE FROM save_backups WHERE game_id = ?', [gameId]);
      this.db.run('DELETE FROM shortcuts WHERE game_id = ?', [gameId]);
      this.db.run('COMMIT');
    } catch (error) {
      this.db.run('ROLLBACK');
      throw error;
    }
    this.scheduleFlush();
  }

  addPackage(record: { id: string; gameId: string; packageHash: string; formatVersion: number; installedAt: string; source: string; fileCount: number; size: number }): void {
    this.run(
      'INSERT OR REPLACE INTO packages (id, game_id, package_hash, format_version, installed_at, source, file_count, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [record.id, record.gameId, record.packageHash, record.formatVersion, record.installedAt, record.source, record.fileCount, record.size],
    );
  }

  getPackageForGame(gameId: string): { id: string; packageHash: string } | null {
    const rows = this.rows<{ id: string; package_hash: string }>(
      'SELECT id, package_hash FROM packages WHERE game_id = ? ORDER BY installed_at DESC LIMIT 1',
      [gameId],
    );
    return rows[0] ? { id: rows[0].id, packageHash: rows[0].package_hash } : null;
  }

  startPlaySession(session: PlaySession): void {
    this.run('INSERT INTO play_sessions (id, game_id, started_at, ended_at, seconds) VALUES (?, ?, ?, ?, ?)', [
      session.id,
      session.gameId,
      session.startedAt,
      session.endedAt,
      session.seconds,
    ]);
    this.updateGame(session.gameId, { lastPlayedAt: session.startedAt });
  }

  endPlaySession(sessionId: string, gameId: string, seconds: number, endedAt: string): void {
    this.run('UPDATE play_sessions SET ended_at = ?, seconds = ? WHERE id = ?', [endedAt, seconds, sessionId]);
    const game = this.getGame(gameId);
    if (game) this.updateGame(gameId, { playSeconds: game.playSeconds + seconds });
  }

  listPlaySessions(gameId: string, limit = 20): PlaySession[] {
    return this.rows<{ id: string; game_id: string; started_at: string; ended_at: string | null; seconds: number }>(
      'SELECT * FROM play_sessions WHERE game_id = ? ORDER BY started_at DESC LIMIT ?',
      [gameId, limit],
    ).map((row) => ({
      id: row.id,
      gameId: row.game_id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      seconds: row.seconds,
    }));
  }

  upsertSaveSlot(info: SaveSlotInfo): void {
    this.run('INSERT OR REPLACE INTO save_slots (game_id, slot, saved_at, size, label, kind) VALUES (?, ?, ?, ?, ?, ?)', [
      info.gameId,
      info.slot,
      info.savedAt,
      info.size,
      info.label ?? null,
      info.kind,
    ]);
    this.refreshSaveCount(info.gameId);
  }

  deleteSaveSlot(gameId: string, slot: string): void {
    this.run('DELETE FROM save_slots WHERE game_id = ? AND slot = ?', [gameId, slot]);
    this.refreshSaveCount(gameId);
  }

  listSaveSlots(gameId: string): SaveSlotInfo[] {
    return this.rows<{ game_id: string; slot: string; saved_at: string; size: number; label: string | null; kind: string }>(
      'SELECT * FROM save_slots WHERE game_id = ? ORDER BY saved_at DESC',
      [gameId],
    ).map((row) => ({
      gameId: row.game_id,
      slot: row.slot,
      savedAt: row.saved_at,
      size: row.size,
      kind: row.kind as SaveSlotInfo['kind'],
      ...(row.label ? { label: row.label } : {}),
    }));
  }

  upsertBackup(info: SaveSlotInfo): void {
    this.run('INSERT OR REPLACE INTO save_backups (game_id, backup_id, created_at, size, label) VALUES (?, ?, ?, ?, ?)', [
      info.gameId,
      info.slot,
      info.savedAt,
      info.size,
      info.label ?? null,
    ]);
  }

  deleteBackup(gameId: string, backupId: string): void {
    this.run('DELETE FROM save_backups WHERE game_id = ? AND backup_id = ?', [gameId, backupId]);
  }

  listBackups(gameId: string): SaveSlotInfo[] {
    return this.rows<{ game_id: string; backup_id: string; created_at: string; size: number; label: string | null }>(
      'SELECT * FROM save_backups WHERE game_id = ? ORDER BY created_at DESC',
      [gameId],
    ).map((row) => ({
      gameId: row.game_id,
      slot: row.backup_id,
      savedAt: row.created_at,
      size: row.size,
      kind: 'backup' as const,
      ...(row.label ? { label: row.label } : {}),
    }));
  }

  private refreshSaveCount(gameId: string): void {
    const rows = this.rows<{ count: number }>('SELECT COUNT(*) AS count FROM save_slots WHERE game_id = ?', [gameId]);
    this.run('UPDATE games SET save_count = ? WHERE id = ?', [rows[0]?.count ?? 0, gameId]);
  }

  setShortcut(gameId: string, shortcutPath: string | null): void {
    if (shortcutPath) {
      this.run('INSERT OR REPLACE INTO shortcuts (game_id, path, created_at) VALUES (?, ?, ?)', [gameId, shortcutPath, new Date().toISOString()]);
    } else {
      this.run('DELETE FROM shortcuts WHERE game_id = ?', [gameId]);
    }
    this.run('UPDATE games SET shortcut_path = ? WHERE id = ?', [shortcutPath, gameId]);
  }

  getKv(key: string): string | null {
    const rows = this.rows<{ value: string }>('SELECT value FROM app_kv WHERE key = ?', [key]);
    return rows[0]?.value ?? null;
  }

  setKv(key: string, value: string): void {
    this.run('INSERT OR REPLACE INTO app_kv (key, value) VALUES (?, ?)', [key, value]);
  }

  totalSize(): number {
    const rows = this.rows<{ total: number | null }>('SELECT SUM(size) AS total FROM games');
    return rows[0]?.total ?? 0;
  }
}
