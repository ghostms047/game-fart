import type { SaveSlotInfo, SaveSnapshot } from '@game-fart/shared';
import type { SaveStore } from '@game-fart/save-system';
import { SaveNotFoundError, validateSnapshot } from '@game-fart/save-system';
import type { SaveCollection } from '../shared/api.js';
import type { AppDatabase } from './db.js';
import type { LibraryService } from './library.js';
import type { Logger } from './logger.js';
import type { RuntimeService } from './runtime.js';

export class SavesService {
  constructor(
    private readonly deps: {
      saveStore: SaveStore;
      db: AppDatabase;
      runtime: RuntimeService;
      library: LibraryService;
      logger: Logger;
      onChanged?: () => void;
    },
  ) {}

  async save(gameId: string, slot: string, label?: string): Promise<SaveSlotInfo> {
    const game = this.deps.db.getGame(gameId);
    if (!game) throw new Error('That game is not installed.');
    const snapshot = await this.deps.runtime.captureSnapshot(gameId);
    const info = await this.deps.saveStore.save(gameId, slot, snapshot, label);
    this.deps.db.upsertSaveSlot(info);
    await this.deps.db.flush();
    this.deps.logger.info('save.written', { gameId, slot, bytes: info.size });
    this.deps.onChanged?.();
    return info;
  }

  async load(gameId: string, slot: string): Promise<void> {
    const game = this.deps.db.getGame(gameId);
    if (!game) throw new Error('That game is not installed.');
    const snapshot = await this.deps.saveStore.load(gameId, slot);
    if (this.deps.runtime.isRunning(gameId)) {
      await this.deps.runtime.applySnapshot(gameId, snapshot);
    } else {
      await this.deps.runtime.launch(game, { pendingSave: snapshot });
    }
    this.deps.logger.info('save.loaded', { gameId, slot });
    this.deps.onChanged?.();
  }

  async list(gameId: string): Promise<SaveCollection> {
    const slots = await this.deps.saveStore.listSlots(gameId);
    const backups = await this.deps.saveStore.listBackups(gameId);
    return { slots, backups, running: this.deps.runtime.isRunning(gameId) };
  }

  async backupNow(gameId: string, label?: string): Promise<SaveSlotInfo> {
    let snapshot: SaveSnapshot | undefined;
    if (this.deps.runtime.isRunning(gameId)) {
      snapshot = await this.deps.runtime.captureSnapshot(gameId);
    }
    const info = await this.deps.saveStore.backup(gameId, snapshot, label);
    this.deps.db.upsertBackup(info);
    await this.deps.db.flush();
    this.deps.logger.info('backup.created', { gameId, backupId: info.slot, bytes: info.size });
    this.deps.onChanged?.();
    return info;
  }

  async restoreBackup(gameId: string, backupId: string): Promise<void> {
    const snapshot = await this.deps.saveStore.restoreBackup(gameId, backupId);
    if (this.deps.runtime.isRunning(gameId)) {
      await this.deps.runtime.applySnapshot(gameId, snapshot);
    } else {
      const game = this.deps.db.getGame(gameId);
      if (!game) throw new Error('That game is not installed.');
      await this.deps.runtime.launch(game, { pendingSave: snapshot });
    }
    this.deps.logger.info('backup.restored', { gameId, backupId });
    this.deps.onChanged?.();
  }

  async deleteSlot(gameId: string, slot: string): Promise<void> {
    await this.deps.saveStore.delete(gameId, slot);
    this.deps.db.deleteSaveSlot(gameId, slot);
    await this.deps.db.flush();
    this.deps.logger.info('save.deleted', { gameId, slot });
    this.deps.onChanged?.();
  }

  async renameSlot(gameId: string, slot: string, label: string): Promise<SaveSlotInfo> {
    const info = await this.deps.saveStore.rename(gameId, slot, label);
    this.deps.db.upsertSaveSlot(info);
    await this.deps.db.flush();
    this.deps.onChanged?.();
    return info;
  }

  async deleteBackup(gameId: string, backupId: string): Promise<void> {
    await this.deps.saveStore.deleteBackup(gameId, backupId);
    this.deps.db.deleteBackup(gameId, backupId);
    await this.deps.db.flush();
    this.deps.logger.info('backup.deleted', { gameId, backupId });
    this.deps.onChanged?.();
  }

  /** Copy disk state into the database after an import or a folder move. */
  async syncIndex(gameId: string): Promise<void> {
    for (const slot of await this.deps.saveStore.listSlots(gameId)) this.deps.db.upsertSaveSlot(slot);
    for (const backup of await this.deps.saveStore.listBackups(gameId)) this.deps.db.upsertBackup(backup);
    await this.deps.db.flush();
  }

  /** Import save data that came inside a DGF package. */
  async adoptPackageSaves(gameId: string, snapshot: unknown | null, backups: unknown | null): Promise<void> {
    if (snapshot) {
      try {
        const clean = validateSnapshot(snapshot, gameId);
        const info = await this.deps.saveStore.save(gameId, 'slot-1', clean, 'Imported with the package');
        this.deps.db.upsertSaveSlot(info);
      } catch (error) {
        this.deps.logger.warn('package.save-import-skipped', { gameId, message: String(error) });
      }
    }
    if (Array.isArray(backups)) {
      for (const entry of backups.slice(0, 20)) {
        if (typeof entry !== 'object' || entry === null) continue;
        const record = entry as { snapshot?: unknown };
        try {
          if (record.snapshot) {
            const info = await this.deps.saveStore.backup(gameId, validateSnapshot(record.snapshot, gameId), 'Imported backup');
            this.deps.db.upsertBackup(info);
          }
        } catch {
          // Ignore saves that do not belong to this game.
        }
      }
    }
    await this.deps.db.flush();
    this.deps.onChanged?.();
  }

  /** Remove saves of a game that is being uninstalled. */
  async removeAll(gameId: string): Promise<void> {
    await this.deps.saveStore.delete(gameId, 'slot-1').catch(() => undefined);
    try {
      const slots = await this.deps.saveStore.listSlots(gameId);
      for (const slot of slots) await this.deps.saveStore.delete(gameId, slot.slot);
      const backups = await this.deps.saveStore.listBackups(gameId);
      for (const backup of backups) await this.deps.saveStore.deleteBackup(gameId, backup.slot);
    } catch (error) {
      if (!(error instanceof SaveNotFoundError)) throw error;
    }
  }
}
