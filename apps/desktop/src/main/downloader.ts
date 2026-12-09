import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AnalysisResult, DownloadProgress, MissingResource } from '@game-fart/shared';
import { MAX_PACKAGE_BYTES, parseAnalysis } from '@game-fart/shared';
import {
  analyzeGame,
  buildPackageFiles,
  validatePackageFiles,
  type AnalyzerFetcher,
  type FetchResult,
} from '@game-fart/analyzer';
import { createDgfPackage } from '@game-fart/package-format';
import type { DownloadRequest } from '../shared/api.js';
import type { LibraryLayout } from './paths.js';
import type { Logger } from './logger.js';
import type { LibraryService } from './library.js';
import type { SettingsService } from './settings.js';
import { safeFileStem } from './paths.js';

export class DownloadError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DownloadError';
    this.code = code;
  }
}

const USER_AGENT = 'GameFart/0.1 (local desktop app)';
const TIMEOUT_MS = 45_000;
const CONCURRENCY = 4;
const MAX_RETRIES = 2;

class CancelledError extends Error {
  constructor() {
    super('The download was cancelled.');
    this.name = 'CancelledError';
  }
}

function combineSignals(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Node transport for the analyzer and the download engine. */
export class NodeFetcher implements AnalyzerFetcher {
  async fetchResource(url: string, options: { signal?: AbortSignal; readBody?: boolean } = {}): Promise<FetchResult> {
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, status: 0, url, error: 'Only http and https resources can be downloaded.' };
    }
    const method = options.readBody ? 'GET' : 'HEAD';
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        redirect: 'follow',
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
        signal: combineSignals(options.signal),
      });
    } catch (error) {
      return { ok: false, status: 0, url, error: describeFetchError(error) };
    }
    if (!options.readBody && (response.status === 403 || response.status === 405 || response.status === 501)) {
      // Some servers refuse HEAD. Ask again with GET and drop the body.
      try {
        await response.body?.cancel();
        response = await fetch(url, {
          method: 'GET',
          redirect: 'follow',
          headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
          signal: combineSignals(options.signal),
        });
      } catch (error) {
        return { ok: false, status: 0, url, error: describeFetchError(error) };
      }
    }
    const restricted = response.status === 401 || response.status === 403;
    const contentType = response.headers.get('content-type') ?? undefined;
    const declaredSize = Number(response.headers.get('content-length'));
    const size = Number.isFinite(declaredSize) && declaredSize > 0 ? declaredSize : undefined;
    if (!response.ok) {
      await response.body?.cancel();
      return {
        ok: false,
        status: response.status,
        url: response.url || url,
        ...(contentType ? { contentType } : {}),
        restricted,
        error: `HTTP ${response.status}`,
      };
    }
    if (!options.readBody) {
      await response.body?.cancel();
      return {
        ok: true,
        status: response.status,
        url: response.url || url,
        ...(contentType ? { contentType } : {}),
        ...(size ? { size } : {}),
      };
    }
    const data = new Uint8Array(await response.arrayBuffer());
    return {
      ok: true,
      status: response.status,
      url: response.url || url,
      data,
      size: data.byteLength,
      ...(contentType ? { contentType } : {}),
    };
  }
}

function describeFetchError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/abort/i.test(message)) return 'The request took too long and was stopped.';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) return 'The server could not be found.';
  if (/ECONNREFUSED|ECONNRESET|socket/i.test(message)) return 'The server closed the connection.';
  return `The request failed: ${message}`;
}

interface Job {
  id: string;
  controller: AbortController;
  cancelled: boolean;
  progress: DownloadProgress;
  lastEmitted: string;
}

export class DownloadService {
  private readonly jobs = new Map<string, Job>();
  private readonly fetcher = new NodeFetcher();
  private completionHook: ((gameId: string) => void) | null = null;

  /** The desktop app uses this to tell the extension that a package is ready. */
  setCompletionHook(hook: (gameId: string) => void): void {
    this.completionHook = hook;
  }

  constructor(
    private readonly deps: {
      layout: LibraryLayout;
      library: LibraryService;
      settings: SettingsService;
      logger: Logger;
      fetcher?: AnalyzerFetcher;
      onProgress: (progress: DownloadProgress) => void;
      onCompleted?: (gameId: string) => void;
    },
  ) {}

  analyze(pageUrl: string, name?: string): Promise<AnalysisResult> {
    this.deps.logger.info('analysis.start', { pageUrl });
    return analyzeGame({
      pageUrl,
      fetcher: this.deps.fetcher ?? this.fetcher,
      ...(name ? { name } : {}),
    }).then((result) => {
      this.deps.logger.info('analysis.done', {
        pageUrl,
        resources: result.summary.totalResources,
        status: result.summary.offlineStatus,
        adapter: result.adapter,
      });
      return result;
    });
  }

  async start(request: DownloadRequest): Promise<DownloadProgress> {
    const job: Job = {
      id: randomUUID(),
      controller: new AbortController(),
      cancelled: false,
      lastEmitted: '',
      progress: {
        jobId: '',
        stage: 'analyzing',
        gameName: request.name ?? 'Game',
        completedAssets: 0,
        totalAssets: 0,
        bytesReceived: 0,
        totalBytes: 0,
        percent: 0,
        message: 'Analyzing the game page…',
      },
    };
    job.progress.jobId = job.id;
    this.jobs.set(job.id, job);
    this.pruneJobs();
    void this.run(job, request).catch((error: unknown) => {
      if (job.cancelled || error instanceof CancelledError) {
        this.update(job, {
          stage: 'cancelled',
          message: 'The download was cancelled.',
          percent: job.progress.percent,
        });
        this.deps.logger.info('download.cancelled', { jobId: job.id });
        return;
      }
      const message = error instanceof Error ? error.message : 'The download failed.';
      this.update(job, { stage: 'failed', error: message, message });
      this.deps.logger.error('download.failed', { jobId: job.id, message });
    });
    return { ...job.progress };
  }

  cancel(jobId: string): void {
    const job = this.jobs.get(jobId);
    if (!job || job.progress.stage === 'completed' || job.progress.stage === 'failed') return;
    job.cancelled = true;
    job.controller.abort();
  }

  list(): DownloadProgress[] {
    return [...this.jobs.values()].map((job) => job.progress);
  }

  private pruneJobs(): void {
    const finished = [...this.jobs.values()].filter((job) => ['completed', 'failed', 'cancelled'].includes(job.progress.stage));
    for (const job of finished.slice(0, Math.max(0, finished.length - 10))) {
      this.jobs.delete(job.id);
    }
  }

  private update(job: Job, patch: Partial<DownloadProgress>): void {
    job.progress = { ...job.progress, ...patch };
    const signature = `${job.progress.stage}:${job.progress.percent}:${job.progress.completedAssets}:${job.progress.error ?? ''}`;
    if (signature === job.lastEmitted && job.progress.stage === 'downloading') return;
    job.lastEmitted = signature;
    this.deps.onProgress({ ...job.progress });
  }

  private ensureActive(job: Job): void {
    if (job.cancelled) throw new CancelledError();
  }

  private async run(job: Job, request: DownloadRequest): Promise<void> {
    const analysis = request.analysis ? parseAnalysis(request.analysis) : await this.analyze(request.pageUrl, request.name);
    this.ensureActive(job);
    const usable = analysis.resources.filter((resource) => resource.downloadable && /^https?:\/\//i.test(resource.url));
    const unique = [...new Map(usable.map((resource) => [resource.url, resource])).values()];
    assertDownloadable(analysis, unique.length, request.allowPartial === true);
    const totalBytes = unique.reduce((sum, resource) => sum + (resource.size ?? 0), 0);
    this.update(job, {
      stage: 'downloading',
      gameName: analysis.name,
      totalAssets: unique.length,
      totalBytes,
      percent: 5,
      message: `Downloading ${unique.length} files…`,
    });

    const contents = new Map<string, Uint8Array>();
    let completed = 0;
    let received = 0;
    let index = 0;
    const failures: string[] = [];
    const failedResources: MissingResource[] = [];
    const fetcher = this.deps.fetcher ?? this.fetcher;

    const worker = async (): Promise<void> => {
      for (;;) {
        this.ensureActive(job);
        const current = index;
        index += 1;
        if (current >= unique.length) return;
        const resource = unique[current]!;
        if (contents.has(resource.url)) continue;
        let lastError = 'The file could not be downloaded.';
        let done = false;
        for (let attempt = 0; attempt <= MAX_RETRIES && !done; attempt += 1) {
          this.ensureActive(job);
          try {
            const result = await fetcher.fetchResource(resource.url, { readBody: true, signal: job.controller.signal });
            if (result.ok && result.data) {
              contents.set(resource.url, result.data);
              completed += 1;
              received += result.data.byteLength;
              if (received > MAX_PACKAGE_BYTES) throw new DownloadError('too-large', 'The game is larger than the 4 GiB package limit.');
              const percent = 5 + Math.round((completed / Math.max(1, unique.length)) * 80);
              this.update(job, {
                completedAssets: completed,
                bytesReceived: received,
                percent: Math.min(85, percent),
                message: `Downloading ${completed} of ${unique.length} files…`,
              });
              done = true;
            } else {
              lastError = result.error ?? `HTTP ${result.status}`;
              if (result.status === 401 || result.status === 403 || result.status === 404) break;
              await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
            }
          } catch (error) {
            if (error instanceof CancelledError || job.cancelled) throw new CancelledError();
            lastError = error instanceof DownloadError ? error.message : describeFetchError(error);
            await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
          }
        }
        if (!done) {
          failures.push(`${resource.path}: ${lastError}`);
          failedResources.push({ url: resource.url, path: resource.path, reason: lastError });
          completed += 1;
          this.update(job, { completedAssets: completed, message: `Downloading ${completed} of ${unique.length} files…` });
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, unique.length) }, () => worker()));
    this.ensureActive(job);
    if (contents.size === 0) {
      throw new DownloadError(
        'nothing-downloaded',
        'Game Fart could not download any files. The server may need a login, or it blocks automated downloads.',
      );
    }

    this.update(job, { stage: 'packaging', percent: 88, message: 'Building the .dgf package…' });
    const built = buildPackageFiles(analysis, contents);
    const coreMissing = analysis.resources.filter(
      (resource) => ['html', 'javascript', 'css', 'wasm'].includes(resource.kind) && !contents.has(resource.url),
    );
    const missing: MissingResource[] = [
      ...analysis.resources
        .filter((resource) => !resource.downloadable)
        .map((resource) => ({
          url: resource.url,
          path: resource.path,
          reason: resource.reason ?? 'The analyzer could not download this resource.',
        })),
      ...failedResources,
      ...built.missing
        .filter((url) => !analysis.resources.some((resource) => resource.url === url))
        .map((url) => ({ url, path: url, reason: 'A packaged file still refers to this resource.' })),
    ];
    const uniqueMissing = [...new Map(missing.map((item) => [item.url, item])).values()];
    if (uniqueMissing.length > 0) {
      this.update(job, {
        missing: uniqueMissing,
        message: `${uniqueMissing.length} resource${uniqueMissing.length === 1 ? '' : 's'} could not be downloaded.`,
      });
    }
    if (coreMissing.length > 0 && request.allowPartial !== true) {
      const sample = coreMissing.slice(0, 3).map((resource) => resource.path).join(', ');
      throw new DownloadError(
        'core-missing',
        `Packaging incomplete: ${contents.size} of ${unique.length} resources downloaded. ${coreMissing.length} required game files are missing (${sample}). The game cannot run fully offline.`,
      );
    }
    const entryFile = built.files.find((file) => file.path === built.entryPoint);
    if (!entryFile) {
      throw new DownloadError('entry-missing', 'Game Fart stopped: the game start page is not in the package.');
    }
    const packageIssues = validatePackageFiles(built.files, built.entryPoint);
    if (packageIssues.length > 0) {
      throw new DownloadError('package-invalid', `The package failed validation: ${packageIssues.join(' ')}`);
    }

    const thumbnail = analysis.resources
      .filter((resource) => resource.kind === 'image' && contents.has(resource.url))
      .sort((a, b) => (a.size ?? 0) - (b.size ?? 0))
      .find((resource) => /(thumb|cover|icon|logo|preview|banner)/i.test(resource.path) && (resource.size ?? 0) < 2 * 1024 * 1024);

    const offlineStatus = failures.length > 0 || built.missing.length > 0 ? 'partial' : analysis.summary.offlineStatus;
    const created = createDgfPackage({
      gameId: analysis.gameId,
      name: analysis.name,
      version: new Date().toISOString().slice(0, 10),
      entryPoint: built.entryPoint,
      pageUrl: analysis.pageUrl,
      offlineStatus,
      description: `Packaged from ${new URL(analysis.pageUrl).hostname} with Game Fart.`,
      ...(thumbnail ? { thumbnail: thumbnail.path } : {}),
      files: built.files,
      metadata: {
        adapter: analysis.adapter,
        analyzedAt: analysis.analyzedAt,
        unavailableResources: String(analysis.summary.unavailable),
        warnings: analysis.warnings.join('\n'),
      },
    });

    const directory = await this.resolveDownloadDirectory();
    const destination = await this.uniqueDestination(directory, analysis.name, created.manifest.gameId);
    await fs.writeFile(destination, created.bytes);
    this.deps.logger.info('download.package-written', { jobId: job.id, destination, bytes: created.bytes.byteLength });

    this.update(job, { stage: 'packaging', percent: 94, message: 'Installing the game…', packagePath: destination });
    const outcome = await this.deps.library.installPackageBytes(created.bytes, destination);
    this.update(job, {
      stage: 'completed',
      percent: 100,
      completedAssets: completed,
      bytesReceived: received,
      packagePath: destination,
      gameId: outcome.game.id,
      message: failures.length > 0 ? `Installed with ${failures.length} missing files. This game is only partly offline.` : 'Installed. The game is ready.',
    });
    this.deps.logger.info('download.completed', { jobId: job.id, gameId: outcome.game.id, failures: failures.length });
    this.deps.onCompleted?.(outcome.game.id);
    this.completionHook?.(outcome.game.id);
  }

  private async resolveDownloadDirectory(): Promise<string> {
    const configured = this.deps.settings.get().downloadPath;
    for (const directory of [configured, this.deps.layout.transfers]) {
      try {
        await fs.mkdir(directory, { recursive: true });
        await fs.access(directory);
        return directory;
      } catch {
        continue;
      }
    }
    return this.deps.layout.root;
  }

  private async uniqueDestination(directory: string, gameName: string, gameId: string): Promise<string> {
    const stem = safeFileStem(gameName, 'game');
    let candidate = path.join(directory, `${stem}.dgf`);
    for (let index = 2; index < 1000; index += 1) {
      try {
        await fs.access(candidate);
        candidate = path.join(directory, `${stem} (${index}).dgf`);
      } catch {
        return candidate;
      }
    }
    return path.join(directory, `${stem}-${gameId}.dgf`);
  }
}

function assertDownloadable(analysis: AnalysisResult, downloadableCount: number, allowPartial: boolean): void {
  if (downloadableCount === 0) {
    throw new DownloadError(
      'no-resources',
      'Game Fart found no resources it is allowed to download. This page may require a login, or the game is not an HTML5 game.',
    );
  }
  if (!allowPartial && analysis.summary.offlineStatus === 'not-compatible') {
    throw new DownloadError(
      'not-compatible',
      `Game Fart could not make this game offline: ${analysis.summary.offlineReasons.join(' ') || 'required files are not available.'}`,
    );
  }
}
