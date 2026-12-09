import type { SaveSnapshot } from '@game-fart/shared';
import { describeParts, type SnapshotPart } from './snapshot.js';

export interface SaveProvider {
  readonly id: string;
  readonly label: string;
  readonly part: SnapshotPart;
  /** True when the snapshot contains data for this provider. */
  supports(snapshot: SaveSnapshot): boolean;
  /** The provider specific payload of a snapshot. */
  extract(snapshot: SaveSnapshot): unknown;
  /** Number of entries, shown in the UI. */
  count(snapshot: SaveSnapshot): number;
}

export const localStorageSaveProvider: SaveProvider = {
  id: 'local-storage',
  label: 'localStorage',
  part: 'localStorage',
  supports: (snapshot) => Object.keys(snapshot.localStorage).length > 0,
  extract: (snapshot) => snapshot.localStorage,
  count: (snapshot) => Object.keys(snapshot.localStorage).length,
};

export const indexedDbSaveProvider: SaveProvider = {
  id: 'indexed-db',
  label: 'IndexedDB',
  part: 'indexedDb',
  supports: (snapshot) => snapshot.indexedDb.length > 0,
  extract: (snapshot) => snapshot.indexedDb,
  count: (snapshot) => snapshot.indexedDb.reduce((sum, db) => sum + db.stores.reduce((n, s) => n + s.records.length, 0), 0),
};

export const cookieSaveProvider: SaveProvider = {
  id: 'cookies',
  label: 'Cookies',
  part: 'cookies',
  supports: (snapshot) => snapshot.cookies.length > 0,
  extract: (snapshot) => snapshot.cookies,
  count: (snapshot) => snapshot.cookies.length,
};

export const cacheSaveProvider: SaveProvider = {
  id: 'cache-storage',
  label: 'Cache Storage',
  part: 'cacheStorage',
  supports: (snapshot) => Object.keys(snapshot.cacheStorage ?? {}).length > 0,
  extract: (snapshot) => snapshot.cacheStorage ?? {},
  count: (snapshot) => Object.keys(snapshot.cacheStorage ?? {}).length,
};

/** A provider that reports on every storage mechanism a game uses. */
export class CompositeSaveProvider implements SaveProvider {
  readonly id = 'composite';
  readonly label = 'All game storage';
  readonly part: SnapshotPart = 'localStorage';

  constructor(private readonly providers: readonly SaveProvider[] = ALL_PROVIDERS) {}

  supports(snapshot: SaveSnapshot): boolean {
    return this.providers.some((provider) => provider.supports(snapshot));
  }

  extract(snapshot: SaveSnapshot): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const provider of this.providers) {
      if (provider.supports(snapshot)) out[provider.id] = provider.extract(snapshot);
    }
    return out;
  }

  count(snapshot: SaveSnapshot): number {
    return this.providers.reduce((sum, provider) => sum + (provider.supports(snapshot) ? provider.count(snapshot) : 0), 0);
  }

  parts(snapshot: SaveSnapshot): string[] {
    return describeParts(snapshot);
  }
}

export const ALL_PROVIDERS: readonly SaveProvider[] = [
  localStorageSaveProvider,
  indexedDbSaveProvider,
  cookieSaveProvider,
  cacheSaveProvider,
];

export function providersFor(snapshot: SaveSnapshot): SaveProvider[] {
  return ALL_PROVIDERS.filter((provider) => provider.supports(snapshot));
}
