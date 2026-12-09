import type {
  AnalysisResult,
  DownloadProgress,
  GameRecord,
  OfflineStatus,
  SaveSlotInfo,
  SettingsRecord,
} from '@game-fart/shared';

export type { AnalysisResult, DownloadProgress, GameRecord, SaveSlotInfo, SettingsRecord };

export interface SaveCollection {
  slots: SaveSlotInfo[];
  backups: SaveSlotInfo[];
  running: boolean;
}

export interface ImportOutcome {
  game: GameRecord;
  packageHash: string;
  installedFiles: number;
}

export interface ExportOptions {
  includeSaveData: boolean;
  includeBackups: boolean;
}

export interface LibraryStats {
  gameCount: number;
  totalBytes: number;
  hiddenCount: number;
  saveBytes: number;
  cacheBytes: number;
}

export interface AppSnapshot {
  games: GameRecord[];
  settings: SettingsRecord;
  downloads: DownloadProgress[];
  stats: LibraryStats;
  platform: string;
  version: string;
  logsPath: string;
}

export interface GameDetail {
  game: GameRecord;
  saves: SaveCollection;
  analysisWarnings: string[];
}

export type DesktopEvent =
  | { type: 'library-changed' }
  | { type: 'download-progress'; progress: DownloadProgress }
  | { type: 'runtime-closed'; gameId: string }
  | { type: 'toast'; level: 'info' | 'warn' | 'error'; message: string }
  | { type: 'open-private' }
  | { type: 'settings-changed'; settings: SettingsRecord };

export interface ImportRequest {
  includeSaveData?: boolean;
}

export interface AnalyzeRequest {
  pageUrl: string;
  name?: string;
}

export interface DownloadRequest {
  pageUrl: string;
  name?: string;
  /** A completed analysis from the extension. When absent the desktop analyzes first. */
  analysis?: AnalysisResult;
  /** Build a package even when required files are missing (the UI states this). */
  allowPartial?: boolean;
}

export interface SettingsPatch {
  autoSaveEnabled?: boolean;
  autoSaveIntervalMinutes?: number;
  privateShortcut?: string;
  globalHotkeysEnabled?: boolean;
  theme?: 'dark' | 'light' | 'system';
  startupBehavior?: 'library' | 'last-game';
  downloadPath?: string;
}

export interface DesktopApi {
  getSnapshot(): Promise<AppSnapshot>;
  getGameDetail(gameId: string): Promise<GameDetail>;
  importPackage(): Promise<ImportOutcome | null>;
  importPackagePath(filePath: string): Promise<ImportOutcome>;
  exportGame(gameId: string, options: ExportOptions): Promise<{ path: string } | null>;
  removeGame(gameId: string): Promise<void>;
  setHidden(gameId: string, hidden: boolean): Promise<GameRecord>;
  setFavorite(gameId: string, favorite: boolean): Promise<GameRecord>;
  launchGame(gameId: string): Promise<void>;
  saveGame(gameId: string, slot: string, label?: string): Promise<SaveSlotInfo>;
  loadGame(gameId: string, slot: string): Promise<void>;
  listSaves(gameId: string): Promise<SaveCollection>;
  backupNow(gameId: string, label?: string): Promise<SaveSlotInfo>;
  restoreBackup(gameId: string, backupId: string): Promise<void>;
  deleteSlot(gameId: string, slot: string): Promise<void>;
  renameSlot(gameId: string, slot: string, label: string): Promise<SaveSlotInfo>;
  deleteBackup(gameId: string, backupId: string): Promise<void>;
  analyzeUrl(request: AnalyzeRequest): Promise<AnalysisResult>;
  startDownload(request: DownloadRequest): Promise<DownloadProgress>;
  cancelDownload(jobId: string): Promise<void>;
  showItemInFolder(path: string): Promise<void>;
  updateSettings(patch: SettingsPatch): Promise<SettingsRecord>;
  chooseLibraryPath(): Promise<SettingsRecord | null>;
  chooseDownloadPath(): Promise<SettingsRecord | null>;
  setShortcut(gameId: string, enabled: boolean): Promise<GameRecord>;
  repairShortcuts(): Promise<{ repaired: number; failed: string[] }>;
  clearCache(): Promise<{ freedBytes: number }>;
  openLogs(): Promise<void>;
  getPathForFile(file: File): string;
  onEvent(listener: (event: DesktopEvent) => void): () => void;
}

export interface DesktopBridge {
  api: DesktopApi;
}

export type { OfflineStatus };
