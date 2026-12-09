import type { AnalysisResult, DownloadProgress } from '@game-fart/shared';

export type PopupToBackground =
  | { type: 'ANALYZE'; pageUrl?: string; name?: string }
  | { type: 'ANALYZE_DEEP' }
  | { type: 'CANCEL_ANALYZE' }
  | { type: 'START_DOWNLOAD'; allowPartial?: boolean }
  | { type: 'PACKAGE_ANYWAY' }
  | { type: 'CANCEL_DOWNLOAD' }
  | { type: 'OPEN_GAME' }
  | { type: 'GET_STATE' }
  | { type: 'RESET' };

export type ExtensionStage =
  | 'idle'
  | 'analyzing'
  | 'ready'
  | 'downloading'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ExtensionState {
  stage: ExtensionStage;
  pageUrl: string;
  pageTitle: string;
  gameName: string;
  analysis?: AnalysisResult;
  progress?: DownloadProgress;
  gameId?: string;
  message?: string;
  error?: string;
  hostConnected: boolean;
  /** True when the current page can still be observed with "Analyze Deeper". */
  canDeepAnalyze?: boolean;
}

export type BackgroundToPopup =
  | { type: 'STATE'; state: ExtensionState }
  | { type: 'PROGRESS'; state: ExtensionState };
