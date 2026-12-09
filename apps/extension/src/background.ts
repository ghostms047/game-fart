import { analyzeGame } from '@game-fart/analyzer';
import type { AnalysisResult, DownloadProgress, ObservedRequest, ProtocolEvent, StorageUsage } from '@game-fart/shared';
import { NetworkCapture } from './capture.js';
import { BrowserFetcher } from './fetcher.js';
import { NativeClient } from './native.js';
import type { BackgroundToPopup, ExtensionState, PopupToBackground } from './messages.js';
import { inspectPageInTab, type PageInspection } from './page-inspect.js';

const STORAGE_KEY = 'gamefart.state';
const native = new NativeClient();
const capture = new NetworkCapture();

let state: ExtensionState = {
  stage: 'idle',
  pageUrl: '',
  pageTitle: '',
  gameName: '',
  hostConnected: false,
};

let currentJobId: string | null = null;
let analyzeController: AbortController | null = null;

function publish(extra?: Partial<ExtensionState>): void {
  if (extra) state = { ...state, ...extra };
  const message: BackgroundToPopup = { type: 'STATE', state };
  void chrome.runtime.sendMessage(message).catch(() => undefined);
  void chrome.storage.session.set({ [STORAGE_KEY]: state }).catch(() => undefined);
}

async function activeTab(): Promise<chrome.tabs.Tab> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('There is no active tab.');
  return tab;
}

function requireHttp(url: string | undefined): string {
  if (!url) throw new Error('Open a game page first.');
  if (!/^https?:\/\//i.test(url)) throw new Error('Game Fart can only analyze http and https pages.');
  return url;
}

async function inspectPage(tabId: number | undefined): Promise<PageInspection | null> {
  if (tabId === undefined) return null;
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: inspectPageInTab,
    });
    return (injection?.result as PageInspection | undefined) ?? null;
  } catch {
    // Some pages refuse script injection. Static analysis still works.
    return null;
  }
}

function runtimeFromInspection(inspection: PageInspection | null): { storage?: StorageUsage; iframes?: PageInspection['iframes'] } | undefined {
  if (!inspection) return undefined;
  return {
    storage: { ...inspection.storage, evidence: [] },
    iframes: inspection.iframes,
  };
}

/** Wait for the observed network to go quiet, with a hard ceiling. */
async function observeNetwork(tabId: number): Promise<ObservedRequest[]> {
  capture.begin(tabId);
  try {
    await chrome.tabs.reload(tabId);
  } catch {
    // The tab may reject a reload; the current run still records requests.
  }
  const started = Date.now();
  const minimum = 2500;
  const quietAfter = 4000;
  const maximum = 15_000;
  const poll = 400;
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, poll));
    const elapsed = Date.now() - started;
    const quiet = Date.now() - capture.lastRequestAt;
    const count = capture.requestCount;
    if (elapsed >= minimum && quiet >= quietAfter) break;
    if (elapsed >= maximum) break;
    if (elapsed > minimum) {
      publish({ message: `Observing network activity… ${count} requests seen.` });
    }
  }
  return capture.stop();
}

async function analyze(pageUrl?: string, name?: string, deep = false): Promise<void> {
  analyzeController?.abort();
  analyzeController = new AbortController();
  const tab = await activeTab();
  const url = requireHttp(pageUrl ?? tab.url);
  publish({
    stage: 'analyzing',
    pageUrl: url,
    pageTitle: tab.title ?? '',
    gameName: name ?? tab.title ?? 'Game',
    message: deep ? 'Reloading the game to observe its network activity…' : 'Finding game resources…',
    error: undefined,
    analysis: undefined,
    progress: undefined,
    gameId: undefined,
    canDeepAnalyze: false,
  });

  try {
    let observations: ObservedRequest[] = [];
    if (deep) {
      observations = await observeNetwork(tab.id!);
      if (analyzeController.signal.aborted) throw new Error('The analysis was cancelled.');
      publish({
        message: `Observed ${observations.length} network request${observations.length === 1 ? '' : 's'}. Building the resource graph…`,
      });
    }

    const inspection = await inspectPage(tab.id);
    const runtime = runtimeFromInspection(inspection);
    const fetcher = new BrowserFetcher(url);
    let lastUpdate = 0;
    const analysis: AnalysisResult = await analyzeGame({
      pageUrl: url,
      fetcher,
      ...(name ? { name } : {}),
      signal: analyzeController.signal,
      ...(observations.length > 0 ? { observations } : {}),
      ...(runtime ? { runtime } : {}),
      deep: deep || observations.length > 0,
      onProgress: (done, total, resourceUrl) => {
        const now = Date.now();
        if (now - lastUpdate < 200) return;
        lastUpdate = now;
        let host = '';
        try {
          host = new URL(resourceUrl).hostname;
        } catch {
          host = resourceUrl;
        }
        publish({ message: `Checking ${done} of ${total} resources… (${host})` });
      },
    });
    publish({
      stage: 'ready',
      gameName: analysis.name,
      analysis,
      canDeepAnalyze: true,
      message: `${analysis.summary.totalResources} resources found.${
        observations.length > 0 ? ` ${observations.length} requests observed.` : ''
      }`,
    });
  } catch (error) {
    const message = (error as Error).message;
    publish({
      stage: 'failed',
      error: /cancelled/i.test(message) ? 'The analysis was cancelled.' : message,
      message: undefined,
      canDeepAnalyze: true,
    });
  }
}

function onNativeEvent(event: ProtocolEvent): void {
  if (event.event === 'DOWNLOAD_PROGRESS') {
    const progress = event.payload as DownloadProgress;
    currentJobId = progress.jobId;
    publish({
      stage: progress.stage === 'failed' ? 'failed' : progress.stage === 'cancelled' ? 'cancelled' : progress.stage === 'completed' ? 'completed' : 'downloading',
      progress,
      message: progress.message,
      error: progress.stage === 'failed' ? progress.error ?? 'The download failed.' : undefined,
      ...(progress.gameId ? { gameId: progress.gameId } : {}),
      hostConnected: true,
    });
    return;
  }
  if (event.event === 'PACKAGE_CREATED') {
    const payload = event.payload as { gameId?: string; name?: string };
    publish({
      stage: 'completed',
      message: `${payload.name ?? 'The game'} is installed in Game Fart.`,
      ...(payload.gameId ? { gameId: payload.gameId } : {}),
    });
  }
}

async function startDownload(allowPartial = false): Promise<void> {
  if (!state.analysis) throw new Error('Analyze the page first.');
  try {
    const connected = native.connect();
    if (!connected) throw new Error('The Game Fart native host is not installed. See docs/NATIVE-MESSAGING.md.');
    native.onEvent(onNativeEvent);
    publish({
      stage: 'downloading',
      hostConnected: true,
      error: undefined,
      message: allowPartial ? 'Packaging the game with the files that are available…' : undefined,
    });
    const result = (await native.request('START_DOWNLOAD', {
      analysis: state.analysis,
      pageUrl: state.analysis.pageUrl,
      allowPartial,
    })) as DownloadProgress;
    currentJobId = result.jobId;
    publish({ stage: 'downloading', progress: result, message: result.message, hostConnected: true });
  } catch (error) {
    publish({ stage: 'failed', error: (error as Error).message, hostConnected: native.connected });
  }
}

async function cancelDownload(): Promise<void> {
  if (!currentJobId) return;
  try {
    await native.request('CANCEL_DOWNLOAD', { jobId: currentJobId }, 8000);
    publish({ stage: 'cancelled', message: 'Download cancelled.' });
  } catch (error) {
    publish({ stage: 'failed', error: (error as Error).message });
  }
}

async function openGame(): Promise<void> {
  if (!state.gameId) throw new Error('The game is not installed yet.');
  try {
    await native.request('OPEN_GAME', { gameId: state.gameId }, 30_000);
  } catch (error) {
    publish({ stage: 'failed', error: (error as Error).message });
  }
}

chrome.runtime.onMessage.addListener((message: PopupToBackground, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;
  void (async () => {
    try {
      switch (message.type) {
        case 'GET_STATE': {
          const stored = await chrome.storage.session.get(STORAGE_KEY);
          const saved = stored[STORAGE_KEY] as ExtensionState | undefined;
          if (saved) state = { ...saved, hostConnected: native.connected };
          sendResponse({ ok: true, state });
          return;
        }
        case 'ANALYZE':
          await analyze(message.pageUrl, message.name);
          sendResponse({ ok: true, state });
          return;
        case 'ANALYZE_DEEP':
          await analyze(state.pageUrl || undefined, undefined, true);
          sendResponse({ ok: true, state });
          return;
        case 'START_DOWNLOAD':
          await startDownload(message.allowPartial === true);
          sendResponse({ ok: true, state });
          return;
        case 'PACKAGE_ANYWAY':
          await startDownload(true);
          sendResponse({ ok: true, state });
          return;
        case 'CANCEL_DOWNLOAD':
          await cancelDownload();
          sendResponse({ ok: true, state });
          return;
        case 'CANCEL_ANALYZE':
          analyzeController?.abort();
          analyzeController = null;
          capture.stop();
          publish({ stage: 'idle', message: undefined, error: undefined });
          sendResponse({ ok: true, state });
          return;
        case 'OPEN_GAME':
          await openGame();
          sendResponse({ ok: true, state });
          return;
        case 'RESET':
          currentJobId = null;
          state = { stage: 'idle', pageUrl: '', pageTitle: '', gameName: '', hostConnected: native.connected };
          publish();
          sendResponse({ ok: true, state });
          return;
        default:
          sendResponse({ ok: false, error: 'Unknown message.' });
      }
    } catch (error) {
      sendResponse({ ok: false, error: (error as Error).message, state });
    }
  })();
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  publish({ stage: 'idle' });
});
