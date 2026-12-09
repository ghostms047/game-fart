import type { IndexedDbSnapshot, SaveSnapshot, SerializedCookie } from '@game-fart/shared';
import { isValidGameId, isRecord } from '@game-fart/shared';
import { SaveValidationError } from './errors.js';

export const SNAPSHOT_VERSION = 1 as const;
export const MAX_SNAPSHOT_BYTES = 512 * 1024 * 1024;

export type SnapshotPart = 'localStorage' | 'indexedDb' | 'cookies' | 'cacheStorage';

export function createEmptySnapshot(gameId: string, origin: string): SaveSnapshot {
  return {
    version: SNAPSHOT_VERSION,
    gameId,
    capturedAt: new Date().toISOString(),
    origin,
    localStorage: {},
    indexedDb: [],
    cookies: [],
    cacheStorage: {},
  };
}

function validateIndexedDb(value: unknown): IndexedDbSnapshot[] {
  if (!Array.isArray(value)) throw new SaveValidationError('IndexedDB data is not a list.');
  return value.map((database, dbIndex) => {
    if (!isRecord(database) || typeof database['name'] !== 'string' || !Array.isArray(database['stores'])) {
      throw new SaveValidationError(`IndexedDB entry ${dbIndex} is malformed.`);
    }
    const stores = database['stores'].map((store, storeIndex) => {
      if (!isRecord(store) || typeof store['name'] !== 'string' || !Array.isArray(store['records'])) {
        throw new SaveValidationError(`IndexedDB store ${storeIndex} is malformed.`);
      }
      const indexes = Array.isArray(store['indexes'])
        ? store['indexes'].filter(isRecord).map((index) => ({
            name: String(index['name'] ?? ''),
            keyPath: (index['keyPath'] ?? '') as string | string[],
            unique: index['unique'] === true,
            multiEntry: index['multiEntry'] === true,
          }))
        : [];
      return {
        name: store['name'],
        keyPath: (store['keyPath'] ?? null) as string | string[] | null,
        autoIncrement: store['autoIncrement'] === true,
        indexes,
        records: store['records'].map((record) => {
          if (!isRecord(record)) throw new SaveValidationError(`IndexedDB record in store ${storeIndex} is malformed.`);
          return { key: record['key'], value: record['value'] };
        }),
      };
    });
    return {
      name: database['name'],
      version: typeof database['version'] === 'number' ? database['version'] : 1,
      stores,
    };
  });
}

function validateCookies(value: unknown): SerializedCookie[] {
  if (!Array.isArray(value)) throw new SaveValidationError('Cookie data is not a list.');
  return value.map((cookie, index) => {
    if (!isRecord(cookie) || typeof cookie['name'] !== 'string' || typeof cookie['value'] !== 'string') {
      throw new SaveValidationError(`Cookie ${index} is malformed.`);
    }
    return {
      name: cookie['name'],
      value: cookie['value'],
      domain: String(cookie['domain'] ?? ''),
      path: String(cookie['path'] ?? '/'),
      secure: cookie['secure'] === true,
      httpOnly: cookie['httpOnly'] === true,
      ...(typeof cookie['expirationDate'] === 'number' ? { expirationDate: cookie['expirationDate'] } : {}),
      ...(typeof cookie['sameSite'] === 'string'
        ? { sameSite: cookie['sameSite'] as SerializedCookie['sameSite'] }
        : {}),
    };
  });
}

/** Validate a snapshot read from disk or sent over IPC. Throws SaveValidationError. */
export function validateSnapshot(raw: unknown, expectedGameId?: string): SaveSnapshot {
  if (!isRecord(raw)) throw new SaveValidationError('The save data is not an object.');
  if (raw['version'] !== SNAPSHOT_VERSION) {
    throw new SaveValidationError(`Save format version ${String(raw['version'])} is not supported.`);
  }
  if (!isValidGameId(raw['gameId'])) throw new SaveValidationError('The save data has no valid game id.');
  if (expectedGameId && raw['gameId'] !== expectedGameId) {
    throw new SaveValidationError('This save belongs to a different game.');
  }
  const localStorage = raw['localStorage'];
  if (!isRecord(localStorage)) throw new SaveValidationError('The save has no localStorage section.');
  const cleanLocal: Record<string, string> = {};
  for (const [key, value] of Object.entries(localStorage)) {
    if (typeof value !== 'string') throw new SaveValidationError(`localStorage value "${key}" is not text.`);
    cleanLocal[key] = value;
  }
  const cacheStorage = isRecord(raw['cacheStorage'])
    ? Object.fromEntries(Object.entries(raw['cacheStorage']).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : undefined;
  const snapshot: SaveSnapshot = {
    version: SNAPSHOT_VERSION,
    gameId: raw['gameId'],
    capturedAt: typeof raw['capturedAt'] === 'string' ? raw['capturedAt'] : new Date().toISOString(),
    origin: typeof raw['origin'] === 'string' ? raw['origin'] : '',
    localStorage: cleanLocal,
    indexedDb: validateIndexedDb(raw['indexedDb'] ?? []),
    cookies: validateCookies(raw['cookies'] ?? []),
    ...(cacheStorage ? { cacheStorage } : {}),
  };
  if (JSON.stringify(snapshot).length > MAX_SNAPSHOT_BYTES) {
    throw new SaveValidationError('The save data is larger than the 512 MB limit.');
  }
  return snapshot;
}

/** Remove empty parts before writing, so a snapshot only shows what a game uses. */
export function describeParts(snapshot: SaveSnapshot): SnapshotPart[] {
  const parts: SnapshotPart[] = [];
  if (Object.keys(snapshot.localStorage).length > 0) parts.push('localStorage');
  if (snapshot.indexedDb.length > 0) parts.push('indexedDb');
  if (snapshot.cookies.length > 0) parts.push('cookies');
  if (snapshot.cacheStorage && Object.keys(snapshot.cacheStorage).length > 0) parts.push('cacheStorage');
  return parts;
}
