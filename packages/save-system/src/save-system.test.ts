import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SaveSnapshot } from '@game-fart/shared';
import { SaveStore, MAX_BACKUPS_PER_GAME } from '../src/store.js';
import { validateSnapshot, describeParts } from '../src/snapshot.js';
import { CompositeSaveProvider, providersFor } from '../src/providers.js';

function snapshot(overrides: Partial<SaveSnapshot> = {}): SaveSnapshot {
  return {
    version: 1,
    gameId: 'test-game',
    capturedAt: new Date().toISOString(),
    origin: 'gamefart://game/test-game',
    localStorage: { coins: '150', level: '4' },
    indexedDb: [
      {
        name: 'inventory',
        version: 1,
        stores: [
          {
            name: 'items',
            keyPath: 'id',
            autoIncrement: false,
            indexes: [],
            records: [{ key: 'sword', value: { id: 'sword', count: 1 } }],
          },
        ],
      },
    ],
    cookies: [],
    ...overrides,
  };
}

describe('snapshot validation', () => {
  it('accepts a valid snapshot and reports its parts', () => {
    const clean = validateSnapshot(snapshot());
    expect(clean.localStorage['coins']).toBe('150');
    expect(describeParts(clean)).toEqual(['localStorage', 'indexedDb']);
  });

  it('rejects wrong versions, wrong games and non-string storage', () => {
    expect(() => validateSnapshot({ ...snapshot(), version: 2 })).toThrow(/version/);
    expect(() => validateSnapshot(snapshot(), 'other-game')).toThrow(/different game/);
    expect(() => validateSnapshot({ ...snapshot(), localStorage: { a: 1 } })).toThrow(/not text/);
    expect(() => validateSnapshot({ ...snapshot(), indexedDb: 'nope' })).toThrow(/IndexedDB/);
  });
});

describe('save providers', () => {
  it('detects which mechanisms a game uses', () => {
    const providers = providersFor(snapshot({ cookies: [{ name: 'sid', value: 'x', domain: 'x', path: '/', secure: false, httpOnly: false }] }));
    expect(providers.map((p) => p.id)).toEqual(['local-storage', 'indexed-db', 'cookies']);
    const composite = new CompositeSaveProvider(providers);
    expect(composite.count(snapshot())).toBe(3);
    expect(Object.keys(composite.extract(snapshot()))).toContain('indexed-db');
  });
});

describe('SaveStore', () => {
  let root: string;
  let store: SaveStore;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'gamefart-saves-'));
    store = new SaveStore(path.join(root, 'saves'), path.join(root, 'backups'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('saves, lists and loads slots', async () => {
    const saved = await store.save('test-game', 'slot-1', snapshot());
    expect(saved.kind).toBe('manual');
    await store.save('test-game', 'auto', snapshot({ localStorage: { coins: '5' } }));
    const slots = await store.listSlots('test-game');
    expect(slots.map((slot) => slot.slot).sort()).toEqual(['auto', 'slot-1']);
    const loaded = await store.load('test-game', 'slot-1');
    expect(loaded.localStorage['level']).toBe('4');
    expect((await fs.readFile(path.join(root, 'saves', 'test-game', 'slot-1', 'snapshot.json'), 'utf8')).length).toBeGreaterThan(10);
  });

  it('overwrites a slot safely', async () => {
    await store.save('test-game', 'slot-2', snapshot());
    await store.save('test-game', 'slot-2', snapshot({ localStorage: { coins: '999' } }));
    expect((await store.load('test-game', 'slot-2')).localStorage['coins']).toBe('999');
  });

  it('rejects path traversal in slots and game ids', async () => {
    await expect(store.save('test-game', '../../evil', snapshot())).rejects.toThrow(/slot/);
    await expect(store.load('../other', 'slot-1')).rejects.toThrow(/game id/);
    await expect(store.backup('test-game', snapshot())).resolves.toBeTruthy();
    await expect(store.restoreBackup('test-game', '../../etc')).rejects.toThrow(/backup id/);
  });

  it('deletes slots and reports missing saves', async () => {
    await store.save('test-game', 'slot-1', snapshot());
    await store.delete('test-game', 'slot-1');
    await expect(store.load('test-game', 'slot-1')).rejects.toThrow(/empty/);
  });

  it('creates and restores versioned backups', async () => {
    const first = await store.save('test-game', 'slot-1', snapshot());
    expect(first.slot).toBe('slot-1');
    const backup = await store.backup('test-game', snapshot({ localStorage: { coins: '1' } }), 'before boss');
    const backups = await store.listBackups('test-game');
    expect(backups).toHaveLength(1);
    const restored = await store.restoreBackup('test-game', backup.slot);
    expect(restored.localStorage['coins']).toBe('1');
    await store.deleteBackup('test-game', backup.slot);
    expect(await store.listBackups('test-game')).toHaveLength(0);
  });

  it('backs up the latest slot when no snapshot is given', async () => {
    await expect(store.backup('test-game')).rejects.toThrow(/no save data/);
    await store.save('test-game', 'slot-3', snapshot());
    const backup = await store.backup('test-game');
    expect(backup.kind).toBe('backup');
  });

  it('renames slots', async () => {
    await store.save('test-game', 'slot-1', snapshot());
    const renamed = await store.rename('test-game', 'slot-1', 'Before the final level');
    expect(renamed.label).toBe('Before the final level');
    expect((await store.listSlots('test-game'))[0]?.label).toBe('Before the final level');
  });

  it('prunes old backups', async () => {
    await store.save('test-game', 'slot-1', snapshot());
    for (let i = 0; i < MAX_BACKUPS_PER_GAME + 4; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await store.backup('test-game');
    }
    expect((await store.listBackups('test-game')).length).toBe(MAX_BACKUPS_PER_GAME);
  });

  it('rejects a corrupted snapshot file', async () => {
    await store.save('test-game', 'slot-1', snapshot());
    await fs.writeFile(path.join(root, 'saves', 'test-game', 'slot-1', 'snapshot.json'), '{"version":1');
    await expect(store.load('test-game', 'slot-1')).rejects.toThrow();
  });
});
