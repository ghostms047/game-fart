import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SettingsRecord } from '@game-fart/shared';
import { defaultLibraryRoot } from './paths.js';
import type { LogSink } from './logger.js';

export const DEFAULT_SETTINGS: Omit<SettingsRecord, 'libraryPath' | 'downloadPath'> = {
  autoSaveEnabled: true,
  autoSaveIntervalMinutes: 5,
  privateShortcut: 'Ctrl+Z+X',
  globalHotkeysEnabled: false,
  theme: 'dark',
  startupBehavior: 'library',
};

const CHORD_PATTERN = /^(?:Ctrl|Alt|Shift|Meta)(?:\+(?:Ctrl|Alt|Shift|Meta|[A-Z0-9])){1,4}$/;

export function isValidChord(chord: string): boolean {
  // An empty chord disables the private games shortcut.
  return chord.trim() === '' || CHORD_PATTERN.test(chord.trim());
}

export class SettingsService {
  private current: SettingsRecord;

  private constructor(
    private readonly file: string,
    private readonly defaults: SettingsRecord,
    initial: SettingsRecord,
    private readonly logger: LogSink,
  ) {
    this.current = initial;
  }

  static async load(userDataDir: string, homeDir: string, logger: LogSink): Promise<SettingsService> {
    const file = path.join(userDataDir, 'settings.json');
    const libraryPath = defaultLibraryRoot(homeDir);
    const defaults: SettingsRecord = {
      ...DEFAULT_SETTINGS,
      libraryPath,
      downloadPath: path.join(homeDir, 'Downloads'),
    };
    let loaded: Partial<SettingsRecord> = {};
    try {
      loaded = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<SettingsRecord>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn('settings.read-failed', { message: (error as Error).message });
      }
    }
    const settings: SettingsRecord = {
      ...defaults,
      ...loaded,
      autoSaveIntervalMinutes:
        typeof loaded.autoSaveIntervalMinutes === 'number' && loaded.autoSaveIntervalMinutes >= 1 && loaded.autoSaveIntervalMinutes <= 240
          ? Math.round(loaded.autoSaveIntervalMinutes)
          : defaults.autoSaveIntervalMinutes,
      privateShortcut:
        typeof loaded.privateShortcut === 'string' && isValidChord(loaded.privateShortcut)
          ? loaded.privateShortcut
          : defaults.privateShortcut,
      theme: loaded.theme === 'light' || loaded.theme === 'system' || loaded.theme === 'dark' ? loaded.theme : defaults.theme,
      startupBehavior: loaded.startupBehavior === 'last-game' ? 'last-game' : 'library',
      libraryPath: typeof loaded.libraryPath === 'string' && loaded.libraryPath.length > 0 ? loaded.libraryPath : defaults.libraryPath,
      downloadPath: typeof loaded.downloadPath === 'string' && loaded.downloadPath.length > 0 ? loaded.downloadPath : defaults.downloadPath,
    };
    const service = new SettingsService(file, defaults, settings, logger);
    await service.save(settings);
    return service;
  }

  get(): SettingsRecord {
    return { ...this.current };
  }

  get libraryPath(): string {
    return this.current.libraryPath;
  }

  async update(patch: Partial<SettingsRecord>): Promise<SettingsRecord> {
    const next: SettingsRecord = { ...this.current, ...patch };
    if (patch.privateShortcut !== undefined && !isValidChord(patch.privateShortcut)) {
      throw new Error('The private games shortcut must look like Ctrl+Z+X or Ctrl+Shift+P.');
    }
    if (patch.autoSaveIntervalMinutes !== undefined) {
      if (!Number.isFinite(patch.autoSaveIntervalMinutes) || patch.autoSaveIntervalMinutes < 1 || patch.autoSaveIntervalMinutes > 240) {
        throw new Error('The auto save interval must be between 1 and 240 minutes.');
      }
      next.autoSaveIntervalMinutes = Math.round(patch.autoSaveIntervalMinutes);
    }
    await this.save(next);
    return this.get();
  }

  async save(settings: SettingsRecord): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(settings, null, 2), 'utf8');
    await fs.rename(tmp, this.file);
    this.current = settings;
  }
}
