import { app, dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { assertGameId, parseAnalysis } from '@game-fart/shared';
import { isValidChord } from './settings.js';
import type { DesktopApi, SettingsPatch } from '../shared/api.js';
import type { AppServices } from './services.js';
import { safeFileStem } from './paths.js';

const INVOKE = 'gf:invoke';
const EVENT = 'gf:event';

export type IpcMethod = keyof Omit<DesktopApi, 'onEvent' | 'getPathForFile'>;

function asString(value: unknown, field: string, maxLength = 4096): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new Error(`"${field}" must be text.`);
  }
  return value;
}

function asBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`"${field}" must be true or false.`);
  return value;
}

function asOptionalString(value: unknown, field: string, maxLength = 200): string | undefined {
  if (value === undefined || value === null) return undefined;
  return asString(value, field, maxLength);
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('The request arguments are malformed.');
  return value as Record<string, unknown>;
}

/**
 * Registers the single validated IPC entry point. The game runtime windows have
 * no preload and no IPC, and this handler only accepts calls from the library
 * window.
 */
export function registerIpc(services: AppServices, getWindow: () => BrowserWindow | null): void {
  const isTrusted = (event: IpcMainInvokeEvent): boolean => {
    const window = getWindow();
    return Boolean(window && !window.isDestroyed() && event.sender.id === window.webContents.id);
  };

  const unsubscribe = services.subscribe((event) => {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send(EVENT, event);
  });

  const relaunch = (): void => {
    app.relaunch();
    app.exit(0);
  };

  ipcMain.handle(INVOKE, async (event, method: unknown, args: unknown) => {
    if (!isTrusted(event)) throw new Error('Game Fart rejected an IPC call from an untrusted window.');
    if (typeof method !== 'string') throw new Error('Unknown IPC method.');
    const payload = args === undefined ? {} : asObject(args);
    switch (method as IpcMethod) {
      case 'getSnapshot':
        return services.snapshot();
      case 'getGameDetail': {
        const gameId = assertGameId(payload['gameId']);
        const game = services.db.getGame(gameId);
        if (!game) throw new Error('That game is not installed.');
        const manifest = await services.library.readManifest(gameId);
        const warnings = manifest?.metadata?.['warnings'] ? manifest.metadata['warnings'].split('\n').filter(Boolean) : [];
        return { game, saves: await services.saves.list(gameId), analysisWarnings: warnings };
      }
      case 'importPackage': {
        const window = getWindow();
        if (!window) return null;
        const result = await dialog.showOpenDialog(window, {
          title: 'Import a game package',
          filters: [
            { name: 'Game Fart packages', extensions: ['dgf'] },
            { name: 'HTML5 ZIP', extensions: ['zip'] },
          ],
          properties: ['openFile'],
        });
        if (result.canceled || !result.filePaths[0]) return null;
        return services.importFromPath(result.filePaths[0]);
      }
      case 'importPackagePath':
        return services.importFromPath(asString(payload['filePath'], 'filePath'));
      case 'exportGame': {
        const gameId = assertGameId(payload['gameId']);
        const game = services.db.getGame(gameId);
        if (!game) throw new Error('That game is not installed.');
        const optionsRaw = payload['options'];
        const options = asObject(optionsRaw);
        const window = getWindow();
        if (!window) return null;
        const defaultPath = path.join(services.settings.get().downloadPath, `${safeFileStem(game.name)}.dgf`);
        const result = await dialog.showSaveDialog(window, {
          title: 'Export game package',
          defaultPath,
          filters: [{ name: 'Game Fart package', extensions: ['dgf'] }],
        });
        if (result.canceled || !result.filePath) return null;
        const destination = result.filePath.toLowerCase().endsWith('.dgf') ? result.filePath : `${result.filePath}.dgf`;
        await services.library.exportGame(gameId, {
          includeSaveData: asBoolean(options['includeSaveData'] ?? false, 'includeSaveData'),
          includeBackups: asBoolean(options['includeBackups'] ?? false, 'includeBackups'),
        }, destination);
        return { path: destination };
      }
      case 'removeGame':
        await services.removeGame(assertGameId(payload['gameId']));
        return null;
      case 'setHidden': {
        const game = await services.library.setHidden(assertGameId(payload['gameId']), asBoolean(payload['hidden'], 'hidden'));
        services.emit({ type: 'library-changed' });
        return game;
      }
      case 'setFavorite': {
        const game = await services.library.setFavorite(assertGameId(payload['gameId']), asBoolean(payload['favorite'], 'favorite'));
        services.emit({ type: 'library-changed' });
        return game;
      }
      case 'launchGame':
        await services.launchGame(assertGameId(payload['gameId']));
        return null;
      case 'saveGame':
        return services.saves.save(assertGameId(payload['gameId']), asString(payload['slot'], 'slot', 32), asOptionalString(payload['label'], 'label', 60));
      case 'loadGame':
        await services.saves.load(assertGameId(payload['gameId']), asString(payload['slot'], 'slot', 32));
        return null;
      case 'listSaves':
        return services.saves.list(assertGameId(payload['gameId']));
      case 'backupNow':
        return services.saves.backupNow(assertGameId(payload['gameId']), asOptionalString(payload['label'], 'label', 60));
      case 'restoreBackup':
        await services.saves.restoreBackup(assertGameId(payload['gameId']), asString(payload['backupId'], 'backupId', 40));
        return null;
      case 'deleteSlot':
        await services.saves.deleteSlot(assertGameId(payload['gameId']), asString(payload['slot'], 'slot', 32));
        return null;
      case 'renameSlot':
        return services.saves.renameSlot(assertGameId(payload['gameId']), asString(payload['slot'], 'slot', 32), asString(payload['label'], 'label', 60));
      case 'deleteBackup':
        await services.saves.deleteBackup(assertGameId(payload['gameId']), asString(payload['backupId'], 'backupId', 40));
        return null;
      case 'analyzeUrl':
        return services.downloads.analyze(asString(payload['pageUrl'], 'pageUrl', 2048), asOptionalString(payload['name'], 'name', 120));
      case 'startDownload':
        return services.downloads.start({
          pageUrl: asString(payload['pageUrl'], 'pageUrl', 2048),
          ...(typeof payload['name'] === 'string' ? { name: payload['name'].slice(0, 120) } : {}),
          ...(payload['analysis'] ? { analysis: parseAnalysis(payload['analysis']) } : {}),
        });
      case 'cancelDownload':
        services.downloads.cancel(asString(payload['jobId'], 'jobId', 80));
        return null;
      case 'showItemInFolder': {
        const filePath = asString(payload['path'], 'path');
        shell.showItemInFolder(filePath);
        return null;
      }
      case 'updateSettings': {
        const patch = asObject(payload['patch']);
        const clean: SettingsPatch = {};
        if (patch['autoSaveEnabled'] !== undefined) clean.autoSaveEnabled = asBoolean(patch['autoSaveEnabled'], 'autoSaveEnabled');
        if (patch['autoSaveIntervalMinutes'] !== undefined) {
          const minutes = Number(patch['autoSaveIntervalMinutes']);
          if (!Number.isFinite(minutes) || minutes < 1 || minutes > 240) throw new Error('The auto save interval must be 1 to 240 minutes.');
          clean.autoSaveIntervalMinutes = Math.round(minutes);
        }
        if (patch['privateShortcut'] !== undefined) {
          const chord = String(patch['privateShortcut']).slice(0, 60);
          if (!isValidChord(chord)) throw new Error('The shortcut must look like Ctrl+Z+X, or be empty to disable it.');
          clean.privateShortcut = chord.trim();
        }
        if (patch['globalHotkeysEnabled'] !== undefined) clean.globalHotkeysEnabled = asBoolean(patch['globalHotkeysEnabled'], 'globalHotkeysEnabled');
        if (patch['theme'] !== undefined) {
          const theme = String(patch['theme']);
          if (!['dark', 'light', 'system'].includes(theme)) throw new Error('Unknown theme.');
          clean.theme = theme as SettingsPatch['theme'];
        }
        if (patch['startupBehavior'] !== undefined) {
          const behavior = String(patch['startupBehavior']);
          if (!['library', 'last-game'].includes(behavior)) throw new Error('Unknown startup behavior.');
          clean.startupBehavior = behavior as SettingsPatch['startupBehavior'];
        }
        if (patch['downloadPath'] !== undefined) clean.downloadPath = asString(patch['downloadPath'], 'downloadPath');
        const settings = await services.settings.update(clean);
        services.emit({ type: 'settings-changed', settings });
        return settings;
      }
      case 'chooseLibraryPath': {
        const window = getWindow();
        if (!window) return null;
        const result = await dialog.showOpenDialog(window, {
          title: 'Choose a new library folder (it must be empty)',
          properties: ['openDirectory', 'createDirectory'],
        });
        if (result.canceled || !result.filePaths[0]) return null;
        const info = await dialog.showMessageBox(window, {
          type: 'warning',
          buttons: ['Move library and restart', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          title: 'Move the library',
          message: 'Game Fart will move all games, saves and backups to the new folder and then restart.',
          detail: `New location: ${result.filePaths[0]}`,
        });
        if (info.response !== 0) return null;
        await services.changeLibraryRoot(result.filePaths[0]);
        relaunch();
        return services.settings.get();
      }
      case 'chooseDownloadPath': {
        const window = getWindow();
        if (!window) return null;
        const result = await dialog.showOpenDialog(window, { title: 'Choose a download folder', properties: ['openDirectory', 'createDirectory'] });
        if (result.canceled || !result.filePaths[0]) return null;
        return services.settings.update({ downloadPath: result.filePaths[0] });
      }
      case 'setShortcut':
        await services.setShortcut(assertGameId(payload['gameId']), asBoolean(payload['enabled'], 'enabled'));
        return null;
      case 'repairShortcuts': {
        const result = await services.shortcuts.repairAll();
        await services.shortcuts.pruneOrphans();
        services.emit({ type: 'library-changed' });
        return result;
      }
      case 'clearCache': {
        const freedBytes = await services.library.clearCache();
        services.emit({ type: 'library-changed' });
        return { freedBytes };
      }
      case 'openLogs':
        await shell.openPath(services.layout.logs);
        return null;
      default:
        throw new Error(`Unknown IPC method "${method}".`);
    }
  });

  ipcMain.handle('gf:renderer-ready', () => true);

  app.on('will-quit', () => unsubscribe());
}

export async function pathExists(filePath: string): Promise<boolean> {
  return fs.access(filePath).then(() => true).catch(() => false);
}
