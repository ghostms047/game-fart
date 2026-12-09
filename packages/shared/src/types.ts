/**
 * Shared domain types and runtime validation for Game Fart.
 *
 * This module is used by the desktop app, the Chrome extension, the native
 * messaging host and the tests. It must not import Node or DOM APIs.
 */

export type OfflineStatus = 'offline-ready' | 'partial' | 'not-compatible' | 'unknown';

export type ResourceAvailability =
  | 'local-available'
  | 'external-available'
  | 'external-unavailable'
  | 'restricted'
  | 'unknown';

export type ResourceKind =
  | 'html'
  | 'javascript'
  | 'css'
  | 'image'
  | 'audio'
  | 'video'
  | 'font'
  | 'wasm'
  | 'json'
  | 'data'
  | 'unknown-binary'
  | 'other';

/** Engine guesses. A guess is always heuristic, never a filename-only claim. */
export type EngineId =
  | 'unity'
  | 'godot'
  | 'phaser'
  | 'construct'
  | 'gamemaker'
  | 'pixijs'
  | 'threejs'
  | 'babylonjs'
  | 'playcanvas'
  | 'custom-canvas'
  | 'custom-webgl'
  | 'custom-wasm'
  | 'html5'
  | 'unknown';

export type DetectionConfidence = 'high' | 'medium' | 'low';

export interface EngineDetection {
  id: EngineId;
  label: string;
  confidence: DetectionConfidence;
  evidence: string[];
}

/** How a remote host is used by the game. */
export type DomainClass =
  | 'game-asset'
  | 'game-api'
  | 'analytics'
  | 'ad'
  | 'tracking'
  | 'authentication'
  | 'multiplayer'
  | 'unknown';

export interface DomainClassification {
  host: string;
  class: DomainClass;
  packageable: boolean;
  reason: string;
}

export interface ExternalService {
  host: string;
  class: DomainClass;
  reason: string;
  /** Example URLs seen for this service. */
  urls: string[];
}

export type OfflineClass =
  | 'OFFLINE_READY'
  | 'OFFLINE_LIKELY'
  | 'OFFLINE_WITH_LIMITATIONS'
  | 'ONLINE_REQUIRED'
  | 'UNKNOWN';

export interface OfflineCheck {
  check: string;
  ok: boolean;
  detail: string;
}

export interface OfflineAssessment {
  status: OfflineClass;
  /** The older coarse status kept for the package manifest. */
  legacyStatus: OfflineStatus;
  reasons: string[];
  checks: OfflineCheck[];
}

export interface StorageUsage {
  localStorage: boolean;
  indexedDb: boolean;
  cacheStorage: boolean;
  cookies: boolean;
  serviceWorker: boolean;
  evidence: string[];
}

/** One request seen by the browser during a controlled observation phase. */
export interface ObservedRequest {
  url: string;
  /** Final URL after redirects. */
  finalUrl?: string;
  method: string;
  status: number;
  contentType?: string;
  size?: number;
  resourceType?: string;
  initiator?: string;
  firstSeen: string;
  ok: boolean;
  /** SHA-256 of the response body when the browser could read it. */
  contentHash?: string;
  redirectChain?: string[];
}

export interface IframeCandidate {
  url: string;
  origin: string;
  depth: number;
  score: number;
  title?: string;
  readable: boolean;
  selected: boolean;
  reason: string;
  children: IframeCandidate[];
}

export interface DownloadPlanEntry {
  url: string;
  path: string;
  kind: ResourceKind;
  size: number | null;
  downloadable: boolean;
  domain: DomainClass;
  reason?: string;
}

export interface DownloadPlan {
  gameName: string;
  discovered: number;
  downloadable: number;
  externalServices: number;
  unavailable: number;
  estimatedBytes: number;
  offlineStatus: OfflineClass;
  entries: DownloadPlanEntry[];
}

export interface MissingResource {
  url: string;
  path: string;
  reason: string;
}

export interface ResourceNode {
  /** Absolute URL of the resource. */
  url: string;
  /** URL relative to the game root when possible. */
  path: string;
  kind: ResourceKind;
  availability: ResourceAvailability;
  /** Byte size when known (from Content-Length or the download). */
  size: number | null;
  /** Depth in the resource graph, root = 0. */
  depth: number;
  /** True when the analyzer could download and read this resource. */
  downloadable: boolean;
  /** Reason for a non-downloadable state, shown to the user. */
  reason?: string;
  statusCode?: number;
  contentType?: string;
  /** How the analyzer found the resource. */
  discoveredBy?: 'static' | 'runtime' | 'both';
  /** Domain classification used by the download plan. */
  domain?: DomainClass;
  /** True when the browser saw a successful response for this URL. */
  browserObserved?: boolean;
  /** Original URL when the server redirected. */
  redirectedFrom?: string;
  /** SHA-256 of the body when known (runtime observation). */
  contentHash?: string;
}

export interface AnalysisSummary {
  totalResources: number;
  downloadable: number;
  unavailable: number;
  restricted: number;
  unknown: number;
  estimatedBytes: number;
  offlineStatus: OfflineStatus;
  /** Human readable reasons that lead to a partial / not-compatible status. */
  offlineReasons: string[];
}

export interface AnalysisResult {
  gameId: string;
  name: string;
  pageUrl: string;
  /** URL the entry point must be resolved against. */
  entryPoint: string;
  /** Base URL used to turn absolute URLs back into package paths. */
  baseUrl: string;
  /** Package engine field. Always "html5"; use engineDetection for the real guess. */
  engine: 'html5';
  resources: ResourceNode[];
  summary: AnalysisSummary;
  /** Adapter that produced this result, e.g. "generic" or "itch". */
  adapter: string;
  analyzedAt: string;
  warnings: string[];
  /** Heuristic engine guess with evidence and confidence. */
  engineDetection?: EngineDetection;
  /** Rich offline classification with checks and reasons. */
  offline?: OfflineAssessment;
  /** Storage APIs the game appears to use. */
  storage?: StorageUsage;
  /** Iframe hierarchy that was inspected, with the selected game frame. */
  iframes?: IframeCandidate[];
  /** Requests the browser saw during a deep analysis. */
  observedRequests?: ObservedRequest[];
  /** Remote hosts that Game Fart cannot package. */
  externalServices?: ExternalService[];
  /** Inspectable download plan. */
  plan?: DownloadPlan;
  /** "static" for a page scan, "deep" when network observation ran. */
  analysisMode?: 'static' | 'deep';
}

export interface DgfManifestFile {
  /** POSIX path inside the package, relative to the package root. */
  path: string;
  size: number;
  sha256: string;
  kind: ResourceKind;
  /** Original absolute URL, when the file came from the web. */
  sourceUrl?: string;
}

export interface DgfManifest {
  format: 'DGF';
  formatVersion: 1;
  gameId: string;
  name: string;
  version: string;
  engine: 'html5';
  entryPoint: string;
  createdAt: string;
  offlineCompatible: boolean;
  offlineStatus: OfflineStatus;
  pageUrl?: string;
  description?: string;
  genre?: string;
  thumbnail?: string;
  files: DgfManifestFile[];
  /** Total size of all files. */
  totalSize: number;
  /** Unix permissions are not stored; packages are data-only. */
  saveDataIncluded?: boolean;
  backupsIncluded?: boolean;
  metadata?: Record<string, string>;
}

export interface SaveSlotInfo {
  gameId: string;
  slot: string;
  savedAt: string;
  size: number;
  label?: string;
  kind: 'manual' | 'auto' | 'backup';
}

export interface SaveSnapshot {
  version: 1;
  gameId: string;
  capturedAt: string;
  origin: string;
  localStorage: Record<string, string>;
  /** Raw serialized IndexedDB databases (one entry per database). */
  indexedDb: IndexedDbSnapshot[];
  cookies: SerializedCookie[];
  cacheStorage?: Record<string, string>;
}

export interface IndexedDbSnapshot {
  name: string;
  version: number;
  stores: IndexedDbStoreSnapshot[];
}

export interface IndexedDbStoreSnapshot {
  name: string;
  keyPath: string | string[] | null;
  autoIncrement: boolean;
  indexes: Array<{ name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }>;
  records: Array<{ key: unknown; value: unknown }>;
}

export interface SerializedCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expirationDate?: number;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
}

export interface GameRecord {
  id: string;
  name: string;
  version: string;
  engine: string;
  path: string;
  packageId: string | null;
  thumbnail: string | null;
  size: number;
  offlineStatus: OfflineStatus;
  hidden: boolean;
  favorite: boolean;
  shortcutPath: string | null;
  genre: string | null;
  description: string | null;
  entryPoint: string;
  createdAt: string;
  lastPlayedAt: string | null;
  playSeconds: number;
  saveCount: number;
}

export interface PlaySession {
  id: string;
  gameId: string;
  startedAt: string;
  endedAt: string | null;
  seconds: number;
}

export interface SettingsRecord {
  libraryPath: string;
  downloadPath: string;
  autoSaveEnabled: boolean;
  autoSaveIntervalMinutes: number;
  privateShortcut: string;
  globalHotkeysEnabled: boolean;
  theme: 'dark' | 'light' | 'system';
  startupBehavior: 'library' | 'last-game';
  lastGameId?: string;
}

export interface ShortcutResult {
  gameId: string;
  path: string;
  created: boolean;
}

export type DownloadStage =
  | 'idle'
  | 'analyzing'
  | 'downloading'
  | 'packaging'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface DownloadProgress {
  jobId: string;
  stage: DownloadStage;
  gameName: string;
  completedAssets: number;
  totalAssets: number;
  bytesReceived: number;
  totalBytes: number;
  percent: number;
  message?: string;
  packagePath?: string;
  gameId?: string;
  error?: string;
  /** Resources that could not be downloaded, with a user readable reason. */
  missing?: MissingResource[];
  /** True when the user asked to build a partial package anyway. */
  allowPartial?: boolean;
}

/** Strict id format used for game ids in URLs, shortcut arguments and paths. */
export const GAME_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
export const MAX_PACKAGE_BYTES = 4 * 1024 * 1024 * 1024;
export const MAX_FILE_BYTES = 512 * 1024 * 1024;
export const MAX_PACKAGE_FILES = 20000;
