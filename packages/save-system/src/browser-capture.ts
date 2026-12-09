import type { SaveSnapshot } from '@game-fart/shared';

/**
 * These two functions run inside the isolated game runtime via
 * webContents.executeJavaScript. Each one must be fully self contained: they are
 * serialized with Function.prototype.toString and get no closure.
 */

export async function captureGameStorage(): Promise<SaveSnapshot & { warnings: string[] }> {
  const warnings: string[] = [];

  const toSafe = (value: unknown, depth = 0): unknown => {
    if (depth > 12) return null;
    if (value === null || value === undefined) return null;
    const type = typeof value;
    if (type === 'string' || type === 'number' || type === 'boolean') return value;
    if (type === 'bigint') return `${String(value)}n`;
    if (type === 'function' || type === 'symbol') return null;
    if (value instanceof Date) return { __gf: 'date', value: value.toISOString() };
    if (value instanceof ArrayBuffer) {
      const bytes = new Uint8Array(value);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)) as number[]);
      }
      return { __gf: 'arraybuffer', base64: btoa(binary) };
    }
    if (ArrayBuffer.isView(value)) {
      const view = value as ArrayBufferView;
      return {
        __gf: 'typedarray',
        type: value.constructor.name,
        base64: btoa(String.fromCharCode.apply(null, Array.from(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)) as number[])),
      };
    }
    if (value instanceof Map) return { __gf: 'map', entries: Array.from(value.entries()).map(([k, v]) => [toSafe(k, depth + 1), toSafe(v, depth + 1)]) };
    if (value instanceof Set) return { __gf: 'set', values: Array.from(value.values()).map((v) => toSafe(v, depth + 1)) };
    if (Array.isArray(value)) return value.map((item) => toSafe(item, depth + 1));
    if (value instanceof Blob) {
      warnings.push('A Blob value was skipped because it cannot be serialized synchronously.');
      return { __gf: 'blob', type: value.type, size: value.size };
    }
    const out: Record<string, unknown> = {};
    try {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        out[key] = toSafe((value as Record<string, unknown>)[key], depth + 1);
      }
    } catch {
      return String(value);
    }
    return out;
  };

  const localStorageData: Record<string, string> = {};
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key === null) continue;
      const value = window.localStorage.getItem(key);
      if (value !== null) localStorageData[key] = value;
    }
  } catch (error) {
    warnings.push(`localStorage could not be read: ${String(error)}`);
  }

  const cookies: SaveSnapshot['cookies'] = [];
  try {
    for (const part of document.cookie.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const separator = trimmed.indexOf('=');
      if (separator <= 0) continue;
      cookies.push({
        name: trimmed.slice(0, separator),
        value: trimmed.slice(separator + 1),
        domain: location.host,
        path: '/',
        secure: false,
        httpOnly: false,
      });
    }
  } catch (error) {
    warnings.push(`Cookies could not be read: ${String(error)}`);
  }

  const indexedDb: SaveSnapshot['indexedDb'] = [];
  try {
    const databases =
      typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [];
    if (typeof indexedDB.databases !== 'function') {
      warnings.push('This runtime cannot list IndexedDB databases automatically.');
    }
    for (const info of databases) {
      if (!info.name) continue;
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(info.name as string);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const stores: SaveSnapshot['indexedDb'][number]['stores'] = [];
      for (const storeName of Array.from(database.objectStoreNames)) {
        try {
          const tx = database.transaction(storeName, 'readonly');
          const store = tx.objectStore(storeName);
          const records = await new Promise<Array<{ key: unknown; value: unknown }>>((resolve, reject) => {
            const keysRequest = store.getAllKeys();
            const valuesRequest = store.getAll();
            valuesRequest.onsuccess = () => {
              const values = valuesRequest.result;
              keysRequest.onsuccess = () => {
                const keys = keysRequest.result;
                resolve(values.map((value, index) => ({ key: toSafe(keys[index]), value: toSafe(value) })));
              };
              keysRequest.onerror = () => reject(keysRequest.error);
            };
            valuesRequest.onerror = () => reject(valuesRequest.error);
          });
          stores.push({
            name: storeName,
            keyPath: (store.keyPath ?? null) as string | string[] | null,
            autoIncrement: store.autoIncrement,
            indexes: Array.from(store.indexNames).map((indexName) => {
              const index = store.index(indexName);
              return {
                name: index.name,
                keyPath: index.keyPath as string | string[],
                unique: index.unique,
                multiEntry: index.multiEntry,
              };
            }),
            records,
          });
        } catch (error) {
          warnings.push(`IndexedDB store "${storeName}" could not be read: ${String(error)}`);
        }
      }
      indexedDb.push({ name: database.name, version: database.version, stores });
      database.close();
    }
  } catch (error) {
    warnings.push(`IndexedDB could not be read: ${String(error)}`);
  }

  return {
    version: 1,
    gameId: '',
    capturedAt: new Date().toISOString(),
    origin: location.origin,
    localStorage: localStorageData,
    indexedDb,
    cookies,
    warnings,
  } as SaveSnapshot & { warnings: string[] };
}

export async function restoreGameStorage(snapshot: SaveSnapshot): Promise<{ applied: string[]; warnings: string[] }> {
  const applied: string[] = [];
  const warnings: string[] = [];

  const revive = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(revive);
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (record['__gf'] === 'date' && typeof record['value'] === 'string') return new Date(record['value']);
      if (record['__gf'] === 'arraybuffer' && typeof record['base64'] === 'string') {
        const binary = atob(record['base64']);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        return bytes.buffer;
      }
      if (record['__gf'] === 'typedarray' && typeof record['base64'] === 'string') {
        const binary = atob(record['base64']);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        const type = String(record['type'] ?? 'Uint8Array');
        const ctor = (window as unknown as Record<string, unknown>)[type];
        if (typeof ctor === 'function' && type !== 'DataView') {
          try {
            return new (ctor as new (buffer: ArrayBuffer) => unknown)(bytes.buffer);
          } catch {
            return bytes.buffer;
          }
        }
        return bytes.buffer;
      }
      if (record['__gf'] === 'map' && Array.isArray(record['entries'])) {
        return new Map((record['entries'] as Array<[unknown, unknown]>).map(([k, v]) => [revive(k), revive(v)]));
      }
      if (record['__gf'] === 'set' && Array.isArray(record['values'])) {
        return new Set((record['values'] as unknown[]).map(revive));
      }
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(record)) out[key] = revive(item);
      return out;
    }
    return value;
  };

  try {
    for (const cookie of snapshot.cookies) {
      if (!cookie.name) continue;
      document.cookie = `${cookie.name}=${cookie.value}; path=/`;
    }
    if (snapshot.cookies.length > 0) applied.push('cookies');
  } catch (error) {
    warnings.push(`Cookies could not be restored: ${String(error)}`);
  }

  try {
    window.localStorage.clear();
    for (const [key, value] of Object.entries(snapshot.localStorage)) {
      window.localStorage.setItem(key, value);
    }
    applied.push('localStorage');
  } catch (error) {
    warnings.push(`localStorage could not be restored: ${String(error)}`);
  }

  for (const database of snapshot.indexedDb) {
    try {
      const existing = await new Promise<IDBDatabase | null>((resolve) => {
        const request = indexedDB.open(database.name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      });
      if (existing) {
        existing.close();
        await new Promise<void>((resolve) => {
          const request = indexedDB.deleteDatabase(database.name);
          request.onsuccess = () => resolve();
          request.onerror = () => resolve();
          request.onblocked = () => resolve();
        });
      }
      const opened = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(database.name, Math.max(1, database.version));
        request.onupgradeneeded = () => {
          const db = request.result;
          for (const store of database.stores) {
            const definition: IDBObjectStoreParameters = { autoIncrement: store.autoIncrement };
            if (store.keyPath !== null) definition.keyPath = store.keyPath as string | string[];
            const objectStore = db.objectStoreNames.contains(store.name)
              ? request.transaction!.objectStore(store.name)
              : db.createObjectStore(store.name, definition);
            for (const index of store.indexes) {
              if (!objectStore.indexNames.contains(index.name)) {
                objectStore.createIndex(index.name, index.keyPath as string | string[], {
                  unique: index.unique,
                  multiEntry: index.multiEntry,
                });
              }
            }
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const store of database.stores) {
        await new Promise<void>((resolve, reject) => {
          const tx = opened.transaction(store.name, 'readwrite');
          const objectStore = tx.objectStore(store.name);
          for (const record of store.records) {
            try {
              if (store.keyPath === null) objectStore.put(revive(record.value), revive(record.key) as IDBValidKey);
              else objectStore.put(revive(record.value));
            } catch (error) {
              warnings.push(`A record in ${database.name}/${store.name} could not be written: ${String(error)}`);
            }
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      }
      opened.close();
      applied.push(`IndexedDB:${database.name}`);
    } catch (error) {
      warnings.push(`IndexedDB database "${database.name}" could not be restored: ${String(error)}`);
    }
  }

  return { applied, warnings };
}

/** Script text for webContents.executeJavaScript. */
export function buildCaptureScript(): string {
  return `(${captureGameStorage.toString()})()`;
}

export function buildRestoreScript(snapshot: SaveSnapshot): string {
  const json = JSON.stringify(snapshot).replace(/</g, '\\u003c');
  return `(${restoreGameStorage.toString()})(${json})`;
}
