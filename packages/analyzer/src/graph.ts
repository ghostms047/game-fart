import type {
  AnalysisResult,
  ExternalService,
  ObservedRequest,
  OfflineStatus,
  ResourceKind,
  ResourceNode,
  StorageUsage,
} from '@game-fart/shared';
import { slugify } from '@game-fart/shared';
import { guessKindFromPath } from '@game-fart/package-format';
import { selectAdapter, type AnalyzerAdapter } from './adapters/index.js';
import { classifyUrl, collectExternalServices, isExcludedClass } from './domains.js';
import { detectEngine } from './engines.js';
import { buildFrameTree, isExcludedFrame, markSelected, type FrameRecord } from './iframes.js';
import { assessOffline } from './offline.js';
import { buildDownloadPlan } from './plan.js';
import { createPathAllocator } from './paths.js';
import { findServiceWorkerScripts, scanCss, scanHtml, scanJavaScript } from './scanner.js';
import { detectStorage } from './storage.js';
import { AnalysisError, type AnalyzerFetcher, type AnalyzerOptions, type FetchResult } from './types.js';
import { normalizeUrl } from './url.js';

const DEFAULT_MAX_RESOURCES = 5000;
const DEFAULT_MAX_DEPTH = 8;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024 * 1024;
const CONCURRENCY = 6;
const MAX_DOCUMENT_DEPTH = 400;
const MAX_SAMPLES = 40;
const SAMPLE_CHARS = 120_000;
const TEXT_KINDS: ReadonlySet<ResourceKind> = new Set(['html', 'css', 'javascript']);

function toText(data: Uint8Array | undefined): string {
  if (!data) return '';
  const text = new TextDecoder('utf-8').decode(data);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function kindFromContentType(contentType: string | undefined): ResourceKind | null {
  if (!contentType) return null;
  const type = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (type.includes('text/html') || type.includes('application/xhtml')) return 'html';
  if (type.includes('text/css')) return 'css';
  if (type.includes('javascript') || type.includes('ecmascript') || type.includes('json')) {
    return type.includes('json') ? 'json' : 'javascript';
  }
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('font/') || type.includes('woff') || type.includes('ttf') || type.includes('opentype')) return 'font';
  if (type.includes('wasm')) return 'wasm';
  if (type.includes('json')) return 'json';
  if (type.includes('xml') || type.includes('plain') || type.includes('csv')) return 'data';
  return null;
}

function kindFromUrl(url: string): ResourceKind {
  try {
    return guessKindFromPath(new URL(url).pathname);
  } catch {
    return 'other';
  }
}

function resolveKind(hint: ResourceKind, contentType: string | undefined, url: string): ResourceKind {
  const fromType = kindFromContentType(contentType);
  if (fromType) return fromType;
  const fromUrl = kindFromUrl(url);
  if (fromUrl !== 'other') return fromUrl;
  if (hint !== 'other' && hint !== 'data') return hint;
  return hint === 'data' ? 'data' : 'unknown-binary';
}

async function safeFetch(
  fetcher: AnalyzerFetcher,
  url: string,
  readBody: boolean,
  signal?: AbortSignal,
): Promise<FetchResult> {
  try {
    return await fetcher.fetchResource(url, signal ? { readBody, signal } : { readBody });
  } catch (error) {
    return {
      ok: false,
      status: 0,
      url,
      error: (error as Error).message || 'Network request failed.',
    };
  }
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function classifyResult(
  result: FetchResult,
  baseUrl: string,
  entryUrl: string,
): { availability: ResourceNode['availability']; reason?: string } {
  if (result.restricted || result.status === 401 || result.status === 403) {
    return { availability: 'restricted', reason: 'The server refused access. Game Fart does not bypass access checks.' };
  }
  if (result.ok) {
    const baseOrigin = originOf(baseUrl);
    return {
      availability: originOf(result.url) === baseOrigin || result.url === entryUrl ? 'local-available' : 'external-available',
    };
  }
  if (result.status === 404 || result.status === 410) {
    return { availability: 'external-unavailable', reason: `The server reported HTTP ${result.status} (not found).` };
  }
  if (result.status > 0) {
    return { availability: 'external-unavailable', reason: `The server reported HTTP ${result.status}.` };
  }
  return { availability: 'unknown', reason: result.error ?? 'The resource could not be checked.' };
}

interface DocumentTask {
  url: string;
  depth: number;
  text: string;
  kind: 'html' | 'css' | 'javascript';
}

interface FrameAnalysis {
  records: FrameRecord[];
  documents: Map<string, { html: string; depth: number }>;
  selectedUrl: string | null;
}

/**
 * Follow the iframe hierarchy, read every accessible frame and remember which
 * frames look like the real game. Frames from ad or tracking hosts are skipped,
 * never bypassed.
 */
async function analyzeFrames(
  options: AnalyzerOptions,
  pageUrl: string,
  pageHtml: string,
  adapter: AnalyzerAdapter,
  maxDepth: number,
  warnings: string[],
): Promise<FrameAnalysis> {
  const records: FrameRecord[] = [];
  const documents = new Map<string, { html: string; depth: number }>();
  const queued = new Set<string>([pageUrl]);
  const limit = 200;

  const visit = async (documentUrl: string, html: string, depth: number): Promise<void> => {
    if (depth >= maxDepth) return;
    const scan = scanHtml(html, documentUrl);
    const frames = [...scan.iframes];
    // A browser observation can reveal frames that are created by script.
    for (const observedFrame of options.runtime?.iframes ?? []) {
      if (observedFrame.parentUrl && observedFrame.parentUrl !== documentUrl) continue;
      const url = normalizeUrl(observedFrame.url, documentUrl);
      if (!url || frames.some((frame) => frame.url === url)) continue;
      frames.push({
        url,
        score: 3,
        label: observedFrame.title ?? '',
        element: 'iframe',
        ...(observedFrame.title ? { title: observedFrame.title } : {}),
      });
    }
    for (const frame of frames) {
      if (records.length >= limit) {
        warnings.push('The iframe limit was reached. Some frames were not inspected.');
        return;
      }
      if (records.some((record) => record.url === frame.url)) continue;
      const boosted = frame.score + (adapter.boostIframe?.(frame.url) ?? 0);
      const excluded = isExcludedFrame(frame.url);
      const record: FrameRecord = {
        url: frame.url,
        parentUrl: documentUrl,
        depth: depth + 1,
        score: boosted,
        ...(frame.title ? { title: frame.title } : {}),
        readable: false,
        reason: excluded ? 'Skipped: ad or tracking frame.' : 'Frame was not read.',
      };
      records.push(record);
      if (excluded || queued.size >= limit) continue;
      queued.add(frame.url);
      const result = await safeFetch(options.fetcher, frame.url, true, options.signal);
      if (result.ok && result.data) {
        const frameHtml = toText(result.data);
        if (scanHtml(frameHtml, result.url).title === '' && !/<html/i.test(frameHtml)) {
          record.reason = 'The frame is not an HTML document.';
          continue;
        }
        record.readable = true;
        record.reason = 'Readable frame.';
        const finalUrl = result.url || frame.url;
        if (finalUrl !== frame.url) {
          record.url = finalUrl;
          queued.add(finalUrl);
        }
        documents.set(record.url, { html: frameHtml, depth: depth + 1 });
        await visit(record.url, frameHtml, depth + 1);
      } else if (result.restricted || result.status === 401 || result.status === 403) {
        record.reason = 'The frame needs access rights that Game Fart will not bypass.';
      } else {
        record.reason = `The frame could not be read (HTTP ${result.status || 'network error'}).`;
      }
    }
  };

  await visit(pageUrl, pageHtml, 0);

  const candidates = records
    .filter((record) => record.readable && !isExcludedFrame(record.url))
    .sort((a, b) => b.score - a.score || a.depth - b.depth);
  const best = candidates[0];
  let selectedUrl: string | null = null;
  if (best && best.score >= 4) {
    selectedUrl = best.url;
  } else if (best && candidates.length === 1 && best.score >= 2) {
    // Only one readable frame on the page: use it as the game container.
    selectedUrl = best.url;
  }
  return { records, documents, selectedUrl };
}

/**
 * Read the page, pick the game document, follow the resource graph and report
 * what can and cannot be used offline.
 */
export async function analyzeGame(options: AnalyzerOptions): Promise<AnalysisResult> {
  let pageUrl: URL;
  try {
    pageUrl = new URL(options.pageUrl);
  } catch {
    throw new AnalysisError('bad-url', 'The page URL is not valid.');
  }
  if (pageUrl.protocol !== 'http:' && pageUrl.protocol !== 'https:') {
    throw new AnalysisError('bad-url', 'Only http and https game pages can be analyzed.');
  }

  const maxResources = options.maxResources ?? DEFAULT_MAX_RESOURCES;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_BYTES;
  const warnings: string[] = [];
  const nodes = new Map<string, ResourceNode>();
  const serviceUrls = new Set<string>();
  const textSamples: string[] = [];
  const addSample = (text: string) => {
    if (textSamples.length >= MAX_SAMPLES) return;
    textSamples.push(text.slice(0, SAMPLE_CHARS));
  };

  // Cross-origin browser observations the extension collected before analysis.
  const observedByUrl = new Map<string, ObservedRequest>();
  for (const request of options.observations ?? []) {
    const url = normalizeUrl(request.finalUrl ?? request.url) ?? normalizeUrl(request.url);
    if (!url) continue;
    if (!/^GET$/i.test(request.method) && !/^HEAD$/i.test(request.method)) continue;
    if (!request.ok || request.status < 200 || request.status >= 300) continue;
    observedByUrl.set(url, request);
    if (isExcludedClass(classifyUrl(url).class)) {
      serviceUrls.add(url);
      continue;
    }
  }

  const pageResult = await safeFetch(options.fetcher, pageUrl.toString(), true, options.signal);
  if (!pageResult.ok || !pageResult.data) {
    throw new AnalysisError(
      pageResult.status === 401 || pageResult.status === 403 || pageResult.restricted ? 'restricted' : 'page-unavailable',
      pageResult.restricted || pageResult.status === 401 || pageResult.status === 403
        ? 'This page is not readable without access rights. Game Fart does not bypass access checks.'
        : `Game Fart could not read this page. ${pageResult.error ?? `HTTP ${pageResult.status}`}`,
    );
  }
  const pageHtml = toText(pageResult.data);
  const pageScan = scanHtml(pageHtml, pageResult.url);
  addSample(pageHtml);
  const adapter: AnalyzerAdapter = selectAdapter({ pageUrl: pageResult.url, pageHtml, pageTitle: pageScan.title });

  const frameAnalysis = await analyzeFrames(options, pageResult.url, pageHtml, adapter, Math.min(maxDepth, 6), warnings);
  let rootUrl = pageResult.url;
  let rootHtml = pageHtml;
  let rootTitle = pageScan.title;
  if (frameAnalysis.selectedUrl) {
    const selectedDocument = frameAnalysis.documents.get(frameAnalysis.selectedUrl);
    if (selectedDocument) {
      rootUrl = frameAnalysis.selectedUrl;
      rootHtml = selectedDocument.html;
      rootTitle = scanHtml(rootHtml, rootUrl).title || rootTitle;
      addSample(rootHtml);
    }
  } else if (pageScan.iframes.some((frame) => frame.score >= 4)) {
    warnings.push('The game frame could not be read. Game Fart analyzed the page itself instead.');
  }

  const name = (
    options.name?.trim() ||
    adapter.extractName?.({ pageUrl: pageResult.url, pageHtml, pageTitle: rootTitle || pageScan.title }) ||
    rootTitle ||
    pageUrl.hostname
  ).slice(0, 120);
  const baseUrl = rootUrl;
  const pathFor = createPathAllocator(baseUrl);
  const entryPath = pathFor(rootUrl, true);
  const totalBytesSeen = { value: 0 };

  const documents: DocumentTask[] = [{ url: rootUrl, depth: 0, text: rootHtml, kind: 'html' }];
  // Readable frames that are not the game entry are still inspected and packaged.
  for (const [url, document] of frameAnalysis.documents) {
    if (url === rootUrl) continue;
    documents.push({ url, depth: Math.max(1, document.depth), text: document.html, kind: 'html' });
  }

  const pendingFrames: Array<{ url: string; depth: number }> = [];
  const fetched = new Set<string>();
  const queued = new Set<string>([rootUrl]);
  const queue: Array<{ url: string; depth: number; hint: ResourceKind; observed?: ObservedRequest }> = [];

  const pushReference = (url: string, kind: ResourceKind, depth: number) => {
    const normalized = normalizeUrl(url);
    if (!normalized) return;
    const classification = classifyUrl(normalized);
    if (isExcludedClass(classification.class)) {
      serviceUrls.add(normalized);
      return;
    }
    if (nodes.has(normalized) || queued.has(normalized)) return;
    if (queue.length + nodes.size >= maxResources) {
      if (!warnings.includes(`The resource limit of ${maxResources} entries was reached. The package may be incomplete.`)) {
        warnings.push(`The resource limit of ${maxResources} entries was reached. The package may be incomplete.`);
      }
      return;
    }
    queued.add(normalized);
    queue.push({ url: normalized, depth, hint: kind });
  };

  // Runtime observations join the graph immediately. External services stay in
  // the observation list for the UI, but they are never queued for packaging.
  for (const [url, request] of observedByUrl) {
    if (serviceUrls.has(url)) continue;
    if (nodes.has(url) || queued.has(url)) continue;
    const observedKind = kindFromContentType(request.contentType) ?? 'other';
    queued.add(url);
    queue.push({ url, depth: 1, hint: observedKind, observed: request });
  }

  // Register the root document.
  const rootNode: ResourceNode = {
    url: rootUrl,
    path: entryPath,
    kind: 'html',
    availability: 'local-available',
    size: new TextEncoder().encode(rootHtml).byteLength,
    depth: 0,
    downloadable: true,
    contentType: 'text/html',
    discoveredBy: 'static',
    domain: classifyUrl(rootUrl).class,
  };
  nodes.set(rootUrl, rootNode);
  totalBytesSeen.value += rootNode.size ?? 0;

  let completed = 1;
  let documentsProcessed = 0;

  while (documents.length > 0 || queue.length > 0 || pendingFrames.length > 0) {
    if (options.signal?.aborted) throw new AnalysisError('cancelled', 'The analysis was cancelled.');
    const documentTask = documents.shift();
    if (documentTask) {
      documentsProcessed += 1;
      let references;
      if (documentTask.kind === 'html') {
        const documentScan = scanHtml(documentTask.text, documentTask.url);
        references = documentScan.references;
        addSample(documentTask.text);
        for (const frame of documentScan.iframes) {
          const boosted = frame.score + (adapter.boostIframe?.(frame.url) ?? 0);
          if (boosted >= 3 && documentTask.depth + 1 <= maxDepth && !isExcludedFrame(frame.url)) {
            pendingFrames.push({ url: frame.url, depth: documentTask.depth + 1 });
          }
        }
      } else if (documentTask.kind === 'css') {
        references = scanCss(documentTask.text, documentTask.url);
      } else {
        references = scanJavaScript(documentTask.text, documentTask.url);
        addSample(documentTask.text);
        // Service worker scripts often hold a precache list of real assets.
        for (const workerUrl of findServiceWorkerScripts(documentTask.text, documentTask.url)) {
          references.push({ url: workerUrl, kind: 'javascript' });
        }
      }
      for (const reference of references) {
        pushReference(reference.url, reference.kind, documentTask.depth + 1);
      }
      continue;
    }

    const frameTask = pendingFrames.shift();
    if (frameTask && frameTask.depth <= maxDepth && !fetched.has(frameTask.url)) {
      pushReference(frameTask.url, 'html', frameTask.depth);
    }

    if (queue.length === 0) continue;
    const batch = queue.splice(0, CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (item) => {
        if (fetched.has(item.url)) return null;
        fetched.add(item.url);
        const result = await safeFetch(options.fetcher, item.url, false, options.signal);
        return { item, result };
      }),
    );

    for (const entry of results) {
      if (!entry) continue;
      const { item, result } = entry;
      const finalUrl = normalizeUrl(result.url || item.url) ?? item.url;
      const kind = resolveKind(item.hint, result.contentType, finalUrl);
      const size = result.size ?? result.data?.byteLength ?? null;
      const classification = classifyResult(result, baseUrl, rootUrl);
      const observed = item.observed ?? observedByUrl.get(item.url) ?? observedByUrl.get(finalUrl);
      const node: ResourceNode = {
        url: finalUrl,
        path: pathFor(finalUrl),
        kind,
        availability: classification.availability,
        size,
        depth: item.depth,
        downloadable: result.ok,
        domain: classifyUrl(finalUrl).class,
        discoveredBy: observed ? (item.observed ? 'runtime' : 'both') : 'static',
        ...(observed ? { browserObserved: true } : {}),
        ...(observed?.contentHash ? { contentHash: observed.contentHash } : {}),
        ...(classification.reason ? { reason: classification.reason } : {}),
        ...(result.status ? { statusCode: result.status } : {}),
        ...(result.contentType ? { contentType: result.contentType.split(';')[0] ?? result.contentType } : {}),
      };
      if (finalUrl !== item.url) node.redirectedFrom = item.url;
      if (observed && !result.ok) {
        node.reason = `Observed by the browser, but the desktop downloader cannot fetch it (${classification.reason ?? 'browser-only access'}).`;
      }
      nodes.set(item.url, node);
      if (finalUrl !== item.url) nodes.set(finalUrl, node);
      if (size) totalBytesSeen.value += size;
      completed += 1;
      options.onProgress?.(completed, Math.max(completed, nodes.size + queue.length), item.url);

      if (totalBytesSeen.value > maxTotalBytes) {
        warnings.push('The size limit was reached. The package may be incomplete.');
        queue.length = 0;
        break;
      }
      if (
        result.ok &&
        TEXT_KINDS.has(kind) &&
        item.depth <= maxDepth &&
        documentsProcessed < MAX_DOCUMENT_DEPTH &&
        !documents.some((doc) => doc.url === finalUrl)
      ) {
        const textResult = await safeFetch(options.fetcher, finalUrl, true, options.signal);
        if (textResult.ok && textResult.data) {
          if (node.size === null) node.size = textResult.data.byteLength;
          documents.push({
            url: finalUrl,
            depth: item.depth,
            text: toText(textResult.data),
            kind: kind as 'html' | 'css' | 'javascript',
          });
        }
      }
    }
  }

  const resources = Array.from(new Map([...nodes.values()].map((node) => [node.url, node])).values());
  const unavailable = resources.filter((resource) => resource.availability === 'external-unavailable').length;
  const restricted = resources.filter((resource) => resource.availability === 'restricted').length;
  const unknown = resources.filter((resource) => resource.availability === 'unknown').length;
  const downloadable = resources.filter((resource) => resource.downloadable).length;
  const missingCore = resources.filter(
    (resource) => ['html', 'javascript', 'css', 'wasm'].includes(resource.kind) && !resource.downloadable,
  );
  const offlineReasons: string[] = [];
  let offlineStatus: OfflineStatus;
  if (!rootNode.downloadable) {
    offlineStatus = 'not-compatible';
    offlineReasons.push('The game entry page could not be read.');
  } else if (missingCore.some((resource) => resource.kind === 'html' || resource.kind === 'javascript')) {
    offlineStatus = 'not-compatible';
    offlineReasons.push('Required HTML or JavaScript files cannot be downloaded.');
    if (missingCore.some((resource) => resource.availability === 'restricted')) {
      offlineReasons.push('Some required game files need access rights that Game Fart will not bypass.');
    }
  } else if (unavailable + restricted + unknown > 0 || missingCore.length > 0) {
    offlineStatus = 'partial';
    if (unavailable > 0) offlineReasons.push(`${unavailable} resource${unavailable === 1 ? '' : 's'} are not available from the server.`);
    if (restricted > 0) offlineReasons.push(`${restricted} resource${restricted === 1 ? '' : 's'} need access rights that Game Fart will not bypass.`);
    if (unknown > 0) offlineReasons.push(`${unknown} resource${unknown === 1 ? '' : 's'} could not be checked.`);
    if (missingCore.length > 0) offlineReasons.push('Some core game files are missing.');
  } else {
    offlineStatus = 'offline-ready';
  }

  const externalServices: ExternalService[] = collectExternalServices([...serviceUrls]);
  const storage: StorageUsage = detectStorage(textSamples, options.runtime?.storage);
  const engineDetection = detectEngine({
    urls: resources.map((resource) => resource.url),
    texts: textSamples,
    hasCanvas: pageScan.hasCanvas,
  });
  const offline = assessOffline({
    rootReadable: rootNode.downloadable,
    resources,
    externalServices,
    storage,
    texts: textSamples,
    deep: options.deep === true || observedByUrl.size > 0,
  });
  const iframes = markSelected(buildFrameTree(frameAnalysis.records), frameAnalysis.selectedUrl ?? '');
  const plan = buildDownloadPlan({ gameName: name, resources, externalServices, offline });

  const dynamicRisk = resources.some((resource) => resource.kind === 'javascript') && resources.some((resource) => resource.availability === 'external-available');
  if (dynamicRisk) {
    warnings.push(
      'Some assets come from another server. Game Fart adds an offline shim for fetch and XHR, but URLs that JavaScript builds in unusual ways can still fail.',
    );
  }
  if (externalServices.length > 0) {
    warnings.push(
      `${externalServices.length} external service${externalServices.length === 1 ? '' : 's'} cannot be packaged: ${externalServices
        .slice(0, 3)
        .map((service) => `${service.host} (${service.class})`)
        .join(', ')}.`,
    );
  }
  if (options.deep !== true && observedByUrl.size === 0) {
    warnings.push('Analyze Deeper observes the real network requests of the game. Use it when a game loads assets at runtime.');
  }
  if (adapter.warnings) warnings.push(...adapter.warnings({ pageUrl: pageResult.url, pageHtml, pageTitle: rootTitle }));

  const summary = {
    totalResources: resources.length,
    downloadable,
    unavailable,
    restricted,
    unknown,
    estimatedBytes: resources.reduce((sum, resource) => sum + (resource.size ?? 0), 0),
    offlineStatus,
    offlineReasons,
  };

  return {
    gameId: slugify(name),
    name,
    pageUrl: options.pageUrl,
    entryPoint: entryPath,
    baseUrl,
    engine: 'html5',
    resources,
    summary,
    adapter: adapter.name,
    analyzedAt: new Date().toISOString(),
    warnings,
    engineDetection,
    offline,
    storage,
    iframes,
    observedRequests: [...observedByUrl.values()],
    externalServices,
    plan,
    analysisMode: observedByUrl.size > 0 || options.deep === true ? 'deep' : 'static',
  };
}

