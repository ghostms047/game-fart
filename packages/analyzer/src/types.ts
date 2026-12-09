import type { ObservedRequest, ResourceKind, StorageUsage } from '@game-fart/shared';

export interface FetchRequest {
  signal?: AbortSignal;
  /** True when the analyzer needs the bytes (HTML, CSS, JS). */
  readBody?: boolean;
}

export interface FetchResult {
  ok: boolean;
  status: number;
  /** Final URL after redirects. */
  url: string;
  contentType?: string;
  data?: Uint8Array;
  size?: number;
  /** True when the server refused access (401/403/paywall/auth). */
  restricted?: boolean;
  error?: string;
}

/** Transport used by the analyzer. The extension and the desktop both supply one. */
export interface AnalyzerFetcher {
  fetchResource(url: string, options?: FetchRequest): Promise<FetchResult>;
}

export interface FrameObservation {
  url: string;
  parentUrl?: string;
  title?: string;
  readable?: boolean;
}

/** Facts the extension gathered from the live page. */
export interface RuntimeObservation {
  storage?: Partial<StorageUsage>;
  iframes?: FrameObservation[];
}

export interface AnalyzerOptions {
  pageUrl: string;
  fetcher: AnalyzerFetcher;
  /** Optional name override, otherwise taken from the page title. */
  name?: string;
  maxResources?: number;
  maxDepth?: number;
  maxTotalBytes?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number, url: string) => void;
  /** Network requests the browser saw during a controlled observation phase. */
  observations?: ObservedRequest[];
  /** Storage and iframe facts from a live page inspection. */
  runtime?: RuntimeObservation;
  /** True when the deep analysis flow produced this result. */
  deep?: boolean;
}

export interface ExtractedReference {
  url: string;
  kind: ResourceKind;
}

export class AnalysisError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'AnalysisError';
    this.code = code;
  }
}
