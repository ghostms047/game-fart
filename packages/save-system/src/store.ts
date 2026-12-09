import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SaveSlotInfo, SaveSnapshot } from '@game-fart/shared';
import { assertGameId } from '@game-fart/shared';
import { SaveNotFoundError, SaveValidationError } from './errors.js';
import { validateSnapshot } from './snapshot.js';

export const SAVE_SLOTS = ['slot-1', 'slot-2', 'slot-3', 'auto'] as const;
export type SaveSlot = (typeof SAVE_SLOTS)[number];
export const DEFAULT_SLOT_LABELS: Record<SaveSlot, string> = {
  'slot-1': 'Slot 1',
  'slot-2': 'Slot 2',
  'slot-3': 'Slot 3',
  auto: 'Auto save',
};

const SLOT_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const BACKUP_ID_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$/;
export const MAX_BACKUPS_PER_GAME = 20;

function assertSlot(slot: string): string {
  if (!SLOT_PATTERN.test(slot)) throw new SaveValidationError(`"${slot}" is not a valid save slot name.`);
  return slot;
}

function timestamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

async function writeFileAtomic(filePath: string, data: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, data, 'utf8');
  await fs.rename(tmp, filePath);
}

interface SlotMetadata {
  gameId: string;
  slot: string;
  savedAt: string;
  size: number;
  label?: string;
  kind: 'manual' | 'auto';
}

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** On-disk save slots and versioned backups. */
export class SaveStore {
  constructor(
    private readonly savesRoot: string,
    private readonly backupsRoot: string,
  ) {}

  private gameDir(gameId: string): string {
    assertGameId(gameId);
    return path.join(this.savesRoot, gameId);
  }

  private skillFile(gameId: string, slot: string, name: string): string {
    return path.join(this.gameDir(gameId), assertSlot(slot), name);
  }

  async save(gameId: string, slot: string, snapshot: SaveSnapshot, label?: string): Promise<SaveSlotInfo> {
    assertSlot(slot);
    const clean = validateSnapshot(snapshot, gameId);
    const savedAt = new Date().toISOString();
    const metadata: SlotMetadata = {
      gameId,
      slot,
      savedAt,
      size: JSON.stringify(clean).length,
      kind: slot === 'auto' ? 'auto' : 'manual',
      ...(label ? { label } : {}),
    };
    await writeFileAtomic(this.skillFile(gameId, slot, 'snapshot.json'), JSON.stringify(clean));
    await writeFileAtomic(this.skillFile(gameId, slot, 'meta.json'), JSON.stringify(metadata, null, 2));
    return {
      gameId,
      slot,
      savedAt,
      size: metadata.size,
      kind: metadata.kind,
      ...(label ? { label } : {}),
    };
  }

  async load(gameId: string, slot: string): Promise<SaveSnapshot> {
    assertSlot(slot);
    const raw = await readJson<unknown>(this.skillFile(gameId, slot, 'snapshot.json'));
    if (!raw) throw new SaveNotFoundError(`The save slot "${slot}" is empty.`);
    return validateSnapshot(raw, gameId);
  }

  async listSlots(gameId: string): Promise<SaveSlotInfo[]> {
    const dir = this.gameDir(gameId);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const slots: SaveSlotInfo[] = [];
    for (const entry of entries) {
      if (!SLOT_PATTERN.test(entry)) continue;
      const metadata = await readJson<SlotMetadata>(path.join(dir, entry, 'meta.json'));
      if (!metadata) continue;
      slots.push({
        gameId,
        slot: entry,
        savedAt: metadata.savedAt,
        size: metadata.size,
        kind: metadata.kind,
        ...(metadata.label ? { label: metadata.label } : {}),
      });
    }
    return slots.sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1));
  }

  async rename(gameId: string, slot: string, label: string): Promise<SaveSlotInfo> {
    const metadata = await readJson<SlotMetadata>(this.skillFile(gameId, slot, 'meta.json'));
    if (!metadata) throw new SaveNotFoundError(`The save slot "${slot}" is empty.`);
    metadata.label = label.slice(0, 60);
    await writeFileAtomic(this.skillFile(gameId, slot, 'meta.json'), JSON.stringify(metadata, null, 2));
    return {
      gameId,
      slot,
      savedAt: metadata.savedAt,
      size: metadata.size,
      kind: metadata.kind,
      label: metadata.label,
    };
  }

  async delete(gameId: string, slot: string): Promise<void> {
    assertSlot(slot);
    await fs.rm(path.join(this.gameDir(gameId), slot), { recursive: true, force: true });
  }

  async hasAny(gameId: string): Promise<boolean> {
    return (await this.listSlots(gameId)).length > 0;
  }

  async backup(gameId: string, snapshot?: SaveSnapshot, label?: string): Promise<SaveSlotInfo> {
    assertGameId(gameId);
    const source = snapshot ? validateSnapshot(snapshot, gameId) : await this.latestSnapshot(gameId);
    if (!source) throw new SaveNotFoundError('There is no save data to back up yet.');
    const base = timestamp();
    let backupId = base;
    let counter = 1;
    while (await readJson(path.join(this.backupsRoot, gameId, backupId, 'snapshot.json'))) {
      backupId = `${base}-${counter}`;
      counter += 1;
    }
    const dir = path.join(this.backupsRoot, gameId, backupId);
    await writeFileAtomic(path.join(dir, 'snapshot.json'), JSON.stringify(source));
    const metadata = {
      gameId,
      backupId,
      createdAt: new Date().toISOString(),
      size: JSON.stringify(source).length,
      ...(label ? { label } : {}),
    };
    await writeFileAtomic(path.join(dir, 'meta.json'), JSON.stringify(metadata, null, 2));
    await this.pruneBackups(gameId);
    return {
      gameId,
      slot: backupId,
      savedAt: metadata.createdAt,
      size: metadata.size,
      kind: 'backup',
      ...(label ? { label } : {}),
    };
  }

  async listBackups(gameId: string): Promise<SaveSlotInfo[]> {
    assertGameId(gameId);
    const dir = path.join(this.backupsRoot, gameId);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const backups: SaveSlotInfo[] = [];
    for (const entry of entries) {
      if (!BACKUP_ID_PATTERN.test(entry)) continue;
      const metadata = await readJson<{ createdAt?: string; size?: number; label?: string }>(path.join(dir, entry, 'meta.json'));
      backups.push({
        gameId,
        slot: entry,
        savedAt: metadata?.createdAt ?? entry,
        size: metadata?.size ?? 0,
        kind: 'backup',
        ...(metadata?.label ? { label: metadata.label } : {}),
      });
    }
    return backups.sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1));
  }

  async restoreBackup(gameId: string, backupId: string): Promise<SaveSnapshot> {
    if (!BACKUP_ID_PATTERN.test(backupId)) throw new SaveValidationError('The backup id is not valid.');
    const raw = await readJson<unknown>(path.join(this.backupsRoot, gameId, backupId, 'snapshot.json'));
    if (!raw) throw new SaveNotFoundError('That backup does not exist.');
    return validateSnapshot(raw, gameId);
  }

  async deleteBackup(gameId: string, backupId: string): Promise<void> {
    if (!BACKUP_ID_PATTERN.test(backupId)) throw new SaveValidationError('The backup id is not valid.');
    await fs.rm(path.join(this.backupsRoot, gameId, backupId), { recursive: true, force: true });
  }

  async latestSnapshot(gameId: string): Promise<SaveSnapshot | null> {
    const slots = await this.listSlots(gameId);
    if (slots.length === 0) return null;
    return this.load(gameId, slots[0]!.slot);
  }

  private async pruneBackups(gameId: string): Promise<void> {
    const backups = await this.listBackups(gameId);
    for (const old of backups.slice(MAX_BACKUPS_PER_GAME)) {
      await this.deleteBackup(gameId, old.slot);
    }
  }
}
