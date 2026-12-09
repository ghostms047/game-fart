import { describe, expect, it } from 'vitest';
import type { ExternalService, ResourceNode } from '@game-fart/shared';
import { analyzeGame } from '../src/graph.js';
import { detectEngine } from '../src/engines.js';
import { classifyUrl, collectExternalServices } from '../src/domains.js';
import { assessOffline } from '../src/offline.js';
import { detectStorage } from '../src/storage.js';
import { scanJavaScript } from '../src/scanner.js';
import { buildImportMap, buildPackageFiles, rewriteHtml, validatePackageFiles } from '../src/package-build.js';
import type { AnalyzerFetcher, FetchResult } from '../src/types.js';

interface FakeResponse {
  body?: string;
  contentType?: string;
  status?: number;
  restricted?: boolean;
  finalUrl?: string;
}

function fakeFetcher(site: Record<string, FakeResponse>, failures: Record<string, string> = {}): AnalyzerFetcher {
  return {
    async fetchResource(url, options): Promise<FetchResult> {
      const clean = url.split('#')[0]!;
      if (failures[clean]) return { ok: false, status: 0, url: clean, error: failures[clean] };
      const entry = site[clean];
      if (!entry) return { ok: false, status: 404, url: clean };
      const status = entry.status ?? 200;
      if (status >= 400) return { ok: false, status, url: clean, restricted: entry.restricted };
      const body = entry.body ?? '';
      const bytes = new TextEncoder().encode(body);
      return {
        ok: true,
        status,
        url: entry.finalUrl ?? clean,
        contentType: entry.contentType ?? 'application/octet-stream',
        size: bytes.byteLength,
        ...(options?.readBody ? { data: bytes } : {}),
      };
    },
  };
}

function node(overrides: Partial<ResourceNode> = {}): ResourceNode {
  return {
    url: 'https://game.test/index.html',
    path: 'index.html',
    kind: 'html',
    availability: 'local-available',
    size: 10,
    depth: 0,
    downloadable: true,
    ...overrides,
  };
}

const EMPTY_STORAGE = { localStorage: false, indexedDb: false, cacheStorage: false, cookies: false, serviceWorker: false, evidence: [] };

describe('engine detection', () => {
  it('needs an API signature for high confidence', () => {
    const godot = detectEngine({
      urls: ['https://x.test/game/godot.js', 'https://x.test/game/game.pck'],
      texts: ['engine.startgame(this)'],
    });
    expect(godot.id).toBe('godot');
    expect(godot.confidence).toBe('high');
    expect(godot.evidence.length).toBeGreaterThan(1);
  });

  it('treats a filename alone as medium confidence', () => {
    const phaser = detectEngine({ urls: ['https://x.test/phaser.min.js'], texts: [] });
    expect(phaser.id).toBe('phaser');
    expect(phaser.confidence).toBe('medium');
  });

  it('returns unknown for a page without markers', () => {
    expect(detectEngine({ urls: [], texts: [] }).id).toBe('unknown');
  });

  it('detects Unity from its loader API', () => {
    const unity = detectEngine({
      urls: ['https://cdn.test/Build/game.framework.js', 'https://cdn.test/Build/game.wasm'],
      texts: ['createUnityInstance(canvas, config)'],
    });
    expect(unity.id).toBe('unity');
    expect(unity.confidence).toBe('high');
  });
});

describe('domain classification', () => {
  it('separates game assets from services', () => {
    expect(classifyUrl('https://x.test/game/asset.png').class).toBe('game-asset');
    expect(classifyUrl('https://x.test/api/scores').class).toBe('game-api');
    expect(classifyUrl('https://www.google-analytics.com/collect').class).toBe('analytics');
    expect(classifyUrl('https://securepubads.g.doubleclick.net/tag/js/gpt.js').class).toBe('ad');
    expect(classifyUrl('https://auth0.com/oauth/token').class).toBe('authentication');
    expect(classifyUrl('https://game.pusher.com/app/key').class).toBe('multiplayer');
    expect(classifyUrl('https://www.google-analytics.com/collect').packageable).toBe(false);
  });

  it('groups external services by host', () => {
    const services = collectExternalServices([
      'https://www.google-analytics.com/collect',
      'https://www.google-analytics.com/gtag/js',
      'https://x.test/game.js',
    ]);
    expect(services).toHaveLength(1);
    expect(services[0]?.urls).toHaveLength(2);
  });
});

describe('storage detection', () => {
  it('finds APIs in source text and from the live page', () => {
    const storage = detectStorage(
      ['localStorage.setItem("a", "b"); indexedDB.open("db"); caches.open("v1"); document.cookie = "x=1"; navigator.serviceWorker.register("sw.js")'],
    );
    expect(storage.localStorage).toBe(true);
    expect(storage.indexedDb).toBe(true);
    expect(storage.cacheStorage).toBe(true);
    expect(storage.cookies).toBe(true);
    expect(storage.serviceWorker).toBe(true);
  });

  it('accepts runtime facts without source evidence', () => {
    const storage = detectStorage([], { ...EMPTY_STORAGE, indexedDb: true, evidence: [] });
    expect(storage.indexedDb).toBe(true);
    expect(storage.localStorage).toBe(false);
  });
});

describe('offline assessment', () => {
  it('marks a complete graph offline ready', () => {
    const result = assessOffline({
      rootReadable: true,
      resources: [node(), node({ url: 'https://game.test/game.js', path: 'game.js', kind: 'javascript' })],
      externalServices: [],
      storage: { ...EMPTY_STORAGE, localStorage: true, evidence: [] },
      texts: ['localStorage.setItem("a","b")'],
      deep: false,
    });
    expect(result.status).toBe('OFFLINE_READY');
    expect(result.legacyStatus).toBe('offline-ready');
    expect(result.reasons.join(' ')).toMatch(/assets/i);
  });

  it('explains analytics and tracking limits', () => {
    const services: ExternalService[] = [
      { host: 'www.google-analytics.com', class: 'analytics', reason: 'Analytics', urls: [] },
      { host: 'www.facebook.com', class: 'tracking', reason: 'Tracking', urls: [] },
    ];
    const result = assessOffline({
      rootReadable: true,
      resources: [node()],
      externalServices: services,
      storage: EMPTY_STORAGE,
      texts: [],
      deep: true,
    });
    expect(result.status).toBe('OFFLINE_WITH_LIMITATIONS');
    expect(result.reasons.some((reason) => /analytics/i.test(reason))).toBe(true);
    expect(result.reasons.some((reason) => /tracking|ad/i.test(reason))).toBe(true);
  });

  it('marks multiplayer and WebSocket use as limitations', () => {
    const result = assessOffline({
      rootReadable: true,
      resources: [node()],
      externalServices: [{ host: 'game.pusher.com', class: 'multiplayer', reason: 'Realtime', urls: [] }],
      storage: EMPTY_STORAGE,
      texts: ['const socket = new WebSocket("wss://game.test/live")'],
      deep: false,
    });
    expect(result.status).toBe('OFFLINE_WITH_LIMITATIONS');
    expect(result.reasons.some((reason) => /websocket/i.test(reason))).toBe(true);
    expect(result.reasons.some((reason) => /multiplayer/i.test(reason))).toBe(true);
  });

  it('requires online access when a core script cannot be downloaded', () => {
    const result = assessOffline({
      rootReadable: true,
      resources: [node({ url: 'https://game.test/boot.js', path: 'boot.js', kind: 'javascript', downloadable: false, availability: 'restricted' })],
      externalServices: [],
      storage: EMPTY_STORAGE,
      texts: [],
      deep: false,
    });
    expect(result.status).toBe('ONLINE_REQUIRED');
    expect(result.legacyStatus).toBe('not-compatible');
    expect(result.reasons.join(' ')).toMatch(/access/i);
  });
});

describe('javascript scanning', () => {
  it('finds XHR calls and dynamic imports', () => {
    const refs = scanJavaScript(
      `const xhr = new XMLHttpRequest(); xhr.open("GET", "api/data.json");
       import("./level-2.js");`,
      'https://x.test/game/main.js',
    );
    const urls = refs.map((ref) => ref.url);
    expect(urls).toContain('https://x.test/game/api/data.json');
    expect(urls).toContain('https://x.test/game/level-2.js');
  });

  it('finds workers, service workers, imports and wasm', () => {
    const refs = scanJavaScript(
      `import x from "./mod.js";
       importScripts("legacy.js");
       new Worker("worker.js");
       new SharedWorker("shared.js");
       navigator.serviceWorker.register("sw.js");
       WebAssembly.instantiateStreaming(fetch("game.wasm"));
       fetch(\`data/level.json\`);`,
      'https://x.test/game/main.js',
    );
    const urls = refs.map((ref) => ref.url);
    expect(urls).toContain('https://x.test/game/mod.js');
    expect(urls).toContain('https://x.test/game/legacy.js');
    expect(urls).toContain('https://x.test/game/worker.js');
    expect(urls).toContain('https://x.test/game/shared.js');
    expect(urls).toContain('https://x.test/game/sw.js');
    expect(urls).toContain('https://x.test/game/game.wasm');
    expect(urls).toContain('https://x.test/game/data/level.json');
  });
});

const WRAPPER = 'https://itch.example.com/neon-drift';
const EMBED = 'https://itch.example.com/embed/neon-drift/index.html';

function itchSite(extraHead = ''): Record<string, FakeResponse> {
  return {
    [WRAPPER]: {
      contentType: 'text/html',
      body: `<title>Neon Drift by Example Studio</title><div class="game_frame">
        <iframe id="game_frame" title="Neon Drift" width="960" height="600" allowfullscreen src="${EMBED}"></iframe>
        <iframe src="https://ads.example.net/banner.html" width="300" height="100"></iframe></div>`,
    },
    [EMBED]: {
      contentType: 'text/html',
      body: `<title>Neon Drift</title><link rel="stylesheet" href="style.css"><link rel="modulepreload" href="engine.js">
        <script type="module" src="game.js"></script>${extraHead}<canvas id="game" width="960" height="600"></canvas>`,
    },
    'https://itch.example.com/embed/neon-drift/style.css': {
      contentType: 'text/css',
      body: `body{background:url("assets/nebula.png")}`,
    },
    'https://itch.example.com/embed/neon-drift/game.js': {
      contentType: 'text/javascript',
      body: `import { start } from "./engine.js";
        localStorage.setItem("save", "1"); indexedDB.open("neon", 1); caches.open("v1");
        new Worker("worker.js"); navigator.serviceWorker.register("sw.js");
        WebAssembly.instantiateStreaming(fetch("game.wasm")); fetch("data/levels.json");`,
    },
    'https://itch.example.com/embed/neon-drift/engine.js': {
      contentType: 'text/javascript',
      body: `const nebula = new Image(); nebula.src = "assets/nebula.png"; export function start() { return nebula; }`,
    },
    'https://itch.example.com/embed/neon-drift/worker.js': {
      contentType: 'text/javascript',
      body: `fetch("data/worker-data.json");`,
    },
    'https://itch.example.com/embed/neon-drift/sw.js': {
      contentType: 'text/javascript',
      body: `caches.open("v1").then((cache) => cache.addAll(["assets/precache.json"]))`,
    },
    'https://itch.example.com/embed/neon-drift/game.wasm': { contentType: 'application/wasm', body: '\0asm' },
    'https://itch.example.com/embed/neon-drift/assets/nebula.png': { contentType: 'image/png', body: 'png' },
    'https://itch.example.com/embed/neon-drift/data/levels.json': { contentType: 'application/json', body: '{"levels":[]}' },
    'https://itch.example.com/embed/neon-drift/data/worker-data.json': { contentType: 'application/json', body: '{}' },
    'https://itch.example.com/embed/neon-drift/assets/precache.json': { contentType: 'application/json', body: '{}' },
  };
}

describe('analyzeGame real world structures', () => {
  it('analyzes an itch style page through its game frame', async () => {
    const result = await analyzeGame({ pageUrl: WRAPPER, fetcher: fakeFetcher(itchSite()) });
    expect(result.name).toBe('Neon Drift');
    expect(result.baseUrl).toBe(EMBED);
    expect(result.entryPoint).toBe('index.html');
    expect(result.analysisMode).toBe('static');
    expect(result.iframes?.[0]?.selected).toBe(true);
    const kinds = result.resources.map((resource) => resource.kind);
    expect(kinds).toContain('wasm');
    expect(kinds).toContain('css');
    expect(kinds).toContain('json');
    expect(result.resources.some((resource) => /sw\.js$/.test(resource.url))).toBe(true);
    expect(result.resources.some((resource) => /worker\.js$/.test(resource.url))).toBe(true);
    expect(result.storage).toMatchObject({
      localStorage: true,
      indexedDb: true,
      cacheStorage: true,
      serviceWorker: true,
    });
    expect(result.engineDetection?.id).toBe('custom-wasm');
    expect(result.offline?.status).toBe('OFFLINE_READY');
    expect(result.plan?.downloadable).toBe(result.plan?.discovered);
    expect(result.storage?.evidence.length).toBeGreaterThan(0);
  });

  it('reports analytics as a limitation even with a complete graph', async () => {
    const site = itchSite('<script src="https://www.googletagmanager.com/gtag/js?id=G-1"></script>');
    site['https://www.googletagmanager.com/gtag/js?id=G-1'] = { contentType: 'text/javascript', body: 'window.dataLayer=[]' };
    const result = await analyzeGame({ pageUrl: WRAPPER, fetcher: fakeFetcher(site) });
    expect(result.externalServices?.[0]?.class).toBe('analytics');
    expect(result.offline?.status).toBe('OFFLINE_WITH_LIMITATIONS');
    expect(result.offline?.reasons.join(' ')).toMatch(/analytics/i);
    // The analytics script is reported, not packaged.
    expect(result.resources.some((resource) => resource.url.includes('googletagmanager'))).toBe(false);
    expect(result.plan?.externalServices).toBe(1);
  });

  it('follows nested iframes and selects the innermost game frame', async () => {
    const site: Record<string, FakeResponse> = {
      'https://portal.test/play/outer': {
        contentType: 'text/html',
        body: `<iframe id="outer" width="800" height="600" src="https://portal.test/frame/outer.html"></iframe>`,
      },
      'https://portal.test/frame/outer.html': {
        contentType: 'text/html',
        body: `<title>Outer</title><iframe id="game" class="game-frame" width="960" height="600" src="https://games.test/neon/index.html"></iframe>`,
      },
      'https://games.test/neon/index.html': {
        contentType: 'text/html',
        body: `<title>Neon Drift</title><script src="main.js"></script><canvas></canvas>`,
      },
      'https://games.test/neon/main.js': { contentType: 'text/javascript', body: `console.log("game");` },
    };
    const result = await analyzeGame({ pageUrl: 'https://portal.test/play/outer', fetcher: fakeFetcher(site) });
    expect(result.baseUrl).toBe('https://games.test/neon/index.html');
    expect(result.name).toBe('Neon Drift');
    const outer = result.iframes?.[0];
    expect(outer?.url).toBe('https://portal.test/frame/outer.html');
    expect(outer?.children[0]?.url).toBe('https://games.test/neon/index.html');
    expect(outer?.selected).toBe(true);
    expect(outer?.children[0]?.selected).toBe(true);
    expect(result.summary.offlineStatus).toBe('offline-ready');
  });

  it('keeps a frame tree with candidates and reasons', async () => {
    const site = itchSite();
    site['https://ads.example.net/banner.html'] = { contentType: 'text/html', body: '<title>Ad</title>' };
    const result = await analyzeGame({ pageUrl: WRAPPER, fetcher: fakeFetcher(site) });
    const all = (result.iframes ?? []).flatMap((frame) => [frame, ...frame.children]);
    expect(all.length).toBeGreaterThanOrEqual(1);
    expect(all.every((frame) => frame.origin.length > 0)).toBe(true);
  });

  it('merges runtime observations and deduplicates URLs', async () => {
    const page = 'https://game.test/app/index.html';
    const site: Record<string, FakeResponse> = {
      [page]: { contentType: 'text/html', body: `<title>Late Assets</title><img src="assets/early.png"><script src="game.js"></script>` },
      'https://game.test/app/assets/early.png': { contentType: 'image/png', body: 'early' },
      'https://game.test/app/assets/late.png': { contentType: 'image/png', body: 'late' },
      'https://game.test/app/game.js': { contentType: 'text/javascript', body: `fetch("assets/late.png")` },
    };
    const observations = [
      {
        url: 'https://game.test/app/assets/early.png',
        method: 'GET',
        status: 200,
        contentType: 'image/png',
        ok: true,
        firstSeen: new Date().toISOString(),
        contentHash: 'a'.repeat(64),
      },
      {
        url: 'https://game.test/app/assets/late.png',
        method: 'GET',
        status: 200,
        contentType: 'image/png',
        size: 4,
        ok: true,
        firstSeen: new Date().toISOString(),
      },
      {
        url: 'https://www.google-analytics.com/collect',
        method: 'GET',
        status: 200,
        contentType: 'image/gif',
        ok: true,
        firstSeen: new Date().toISOString(),
      },
    ];
    const result = await analyzeGame({ pageUrl: page, fetcher: fakeFetcher(site), observations, deep: true });
    expect(result.analysisMode).toBe('deep');
    const early = result.resources.filter((resource) => resource.url.endsWith('early.png'));
    expect(early).toHaveLength(1);
    expect(early[0]?.browserObserved).toBe(true);
    expect(early[0]?.contentHash).toBe('a'.repeat(64));
    expect(result.resources.map((resource) => resource.url).filter((url) => url.includes('/collect'))).toEqual([]);
    expect(result.externalServices?.[0]?.host).toBe('www.google-analytics.com');
    expect(result.observedRequests).toHaveLength(3);
    expect(result.offline?.status).toBe('OFFLINE_WITH_LIMITATIONS');
  });

  it('records redirects and does not add the same resource twice', async () => {
    const page = 'https://game.test/redir/index.html';
    const site: Record<string, FakeResponse> = {
      [page]: { contentType: 'text/html', body: `<title>Redirects</title><script src="old.js"></script><img src="assets/a.png"><img src="assets/a.png">` },
      'https://game.test/redir/old.js': {
        contentType: 'text/javascript',
        body: `console.log("moved")`,
        finalUrl: 'https://game.test/redir/new.js',
      },
      'https://game.test/redir/new.js': { contentType: 'text/javascript', body: `console.log("moved")` },
      'https://game.test/redir/assets/a.png': { contentType: 'image/png', body: 'a' },
    };
    const result = await analyzeGame({ pageUrl: page, fetcher: fakeFetcher(site) });
    const redirected = result.resources.find((resource) => resource.url.endsWith('new.js'));
    expect(redirected?.redirectedFrom).toBe('https://game.test/redir/old.js');
    expect(result.resources.filter((resource) => resource.url.endsWith('a.png'))).toHaveLength(1);
    expect(result.resources.filter((resource) => resource.url.endsWith('old.js'))).toHaveLength(0);
  });

  it('handles a simple static HTML game', async () => {
    const page = 'https://simple.test/game/index.html';
    const site: Record<string, FakeResponse> = {
      [page]: { contentType: 'text/html', body: `<title>Simple</title><img src="logo.png"><a href="rules.html">Rules</a>` },
      'https://simple.test/game/logo.png': { contentType: 'image/png', body: 'png' },
    };
    const result = await analyzeGame({ pageUrl: page, fetcher: fakeFetcher(site) });
    expect(result.name).toBe('Simple');
    expect(result.plan?.discovered).toBe(2);
    expect(result.offline?.status).toBe('OFFLINE_READY');
    expect(result.engineDetection?.id).toBe('html5');
  });

  it('detects a custom WebGL game', async () => {
    const page = 'https://gl.test/game/index.html';
    const site: Record<string, FakeResponse> = {
      [page]: { contentType: 'text/html', body: `<title>GL Game</title><canvas></canvas><script src="gl.js"></script>` },
      'https://gl.test/game/gl.js': {
        contentType: 'text/javascript',
        body: `const gl = document.querySelector('canvas').getContext('webgl');`,
      },
    };
    const result = await analyzeGame({ pageUrl: page, fetcher: fakeFetcher(site) });
    expect(result.engineDetection?.id).toBe('custom-webgl');
    expect(result.storage?.localStorage).toBe(false);
  });

  it('keeps unknown binary files instead of rejecting them', async () => {
    const page = 'https://game.test/bin/index.html';
    const site: Record<string, FakeResponse> = {
      [page]: { contentType: 'text/html', body: `<title>Binary</title><script src="game.js"></script>` },
      'https://game.test/bin/game.js': { contentType: 'text/javascript', body: `fetch("payload")` },
      'https://game.test/bin/payload': { contentType: 'application/octet-stream', body: 'raw-bytes' },
    };
    const result = await analyzeGame({ pageUrl: page, fetcher: fakeFetcher(site) });
    const payload = result.resources.find((resource) => resource.url.endsWith('/payload'));
    expect(payload?.kind).toBe('unknown-binary');
    expect(payload?.downloadable).toBe(true);
  });
});

describe('package hardening', () => {
  it('removes base tags and rewrites known references', () => {
    const urlToPath = new Map([
      ['https://x.test/game/index.html', 'index.html'],
      ['https://x.test/game/assets/a.png', 'assets/a.png'],
    ]);
    const result = rewriteHtml(
      '<head><base href="https://cdn.test/"></head><img src="https://x.test/game/assets/a.png">',
      'https://x.test/game/index.html',
      'index.html',
      urlToPath,
    );
    expect(result.html).not.toContain('<base');
    expect(result.html).toContain('src="./assets/a.png"');
  });

  it('adds an import map for packaged module URLs', async () => {
    const page = 'https://game.test/mod/index.html';
    const site: Record<string, FakeResponse> = {
      [page]: { contentType: 'text/html', body: `<head><title>Modules</title></head><script type="module" src="https://cdn.test/lib/game.js"></script>` },
      'https://cdn.test/lib/game.js': { contentType: 'text/javascript', body: `export const ready = true;` },
    };
    const result = await analyzeGame({ pageUrl: page, fetcher: fakeFetcher(site) });
    const contents = new Map<string, Uint8Array>();
    for (const resource of result.resources) {
      if (resource.url === page) contents.set(resource.url, new TextEncoder().encode('<head></head>'));
      else contents.set(resource.url, new TextEncoder().encode('export const ready = true;'));
    }
    const built = buildPackageFiles(result, contents);
    const entry = built.files.find((file) => file.path === result.entryPoint);
    const html = new TextDecoder().decode(entry!.data);
    expect(html).toContain('type="importmap"');
    expect(html).toContain('https://cdn.test/lib/game.js');
    expect(buildImportMap(new Map([['https://cdn.test/lib/game.js', 'external/cdn.test/lib/game.js']]), 'index.html')).toHaveProperty(
      'https://cdn.test/lib/game.js',
    );
  });

  it('rejects unsafe or incomplete file lists', () => {
    const entry = new TextEncoder().encode('<html></html>');
    expect(validatePackageFiles([{ path: 'index.html', data: entry }], 'index.html')).toEqual([]);
    expect(validatePackageFiles([{ path: '../escape.js', data: entry }], 'index.html').join(' ')).toMatch(/unsafe/i);
    expect(validatePackageFiles([{ path: 'index.html', data: entry }], 'missing.html').join(' ')).toMatch(/entry point/i);
    expect(
      validatePackageFiles(
        [
          { path: 'index.html', data: entry },
          { path: 'index.html', data: entry },
        ],
        'index.html',
      ).join(' '),
    ).toMatch(/duplicate/i);
  });
});
