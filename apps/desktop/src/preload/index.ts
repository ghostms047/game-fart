import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopApi, DesktopEvent } from '../shared/api.js';

const INVOKE = 'gf:invoke';
const EVENT = 'gf:event';

function call<T>(method: string, args?: Record<string, unknown>): Promise<T> {
  return ipcRenderer.invoke(INVOKE, method, args ?? {}) as Promise<T>;
}

const api: DesktopApi = {
  getSnapshot: () => call('getSnapshot'),
  getGameDetail: (gameId) => call('getGameDetail', { gameId }),
  importPackage: () => call('importPackage'),
  importPackagePath: (filePath) => call('importPackagePath', { filePath }),
  exportGame: (gameId, options) => call('exportGame', { gameId, options }),
  removeGame: (gameId) => call('removeGame', { gameId }),
  setHidden: (gameId, hidden) => call('setHidden', { gameId, hidden }),
  setFavorite: (gameId, favorite) => call('setFavorite', { gameId, favorite }),
  launchGame: (gameId) => call('launchGame', { gameId }),
  saveGame: (gameId, slot, label) => call('saveGame', { gameId, slot, ...(label ? { label } : {}) }),
  loadGame: (gameId, slot) => call('loadGame', { gameId, slot }),
  listSaves: (gameId) => call('listSaves', { gameId }),
  backupNow: (gameId, label) => call('backupNow', { gameId, ...(label ? { label } : {}) }),
  restoreBackup: (gameId, backupId) => call('restoreBackup', { gameId, backupId }),
  deleteSlot: (gameId, slot) => call('deleteSlot', { gameId, slot }),
  renameSlot: (gameId, slot, label) => call('renameSlot', { gameId, slot, label }),
  deleteBackup: (gameId, backupId) => call('deleteBackup', { gameId, backupId }),
  analyzeUrl: (request) => call('analyzeUrl', { ...request }),
  startDownload: (request) => call('startDownload', { ...request }),
  cancelDownload: (jobId) => call('cancelDownload', { jobId }),
  showItemInFolder: (filePath) => call('showItemInFolder', { path: filePath }),
  updateSettings: (patch) => call('updateSettings', { patch }),
  chooseLibraryPath: () => call('chooseLibraryPath'),
  chooseDownloadPath: () => call('chooseDownloadPath'),
  setShortcut: (gameId, enabled) => call('setShortcut', { gameId, enabled }),
  repairShortcuts: () => call('repairShortcuts'),
  clearCache: () => call('clearCache'),
  openLogs: () => call('openLogs'),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  onEvent: (listener: (event: DesktopEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: DesktopEvent): void => listener(data);
    ipcRenderer.on(EVENT, handler);
    return () => {
      ipcRenderer.removeListener(EVENT, handler);
    };
  },
};

contextBridge.exposeInMainWorld('gameFart', api);
