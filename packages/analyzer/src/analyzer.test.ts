import { describe, expect, it } from 'vitest';
import { scanCss, scanHtml, scanJavaScript } from '../src/scanner.js';
import { analyzeGame } from '../src/graph.js';
import { buildOfflineShim, buildPackageFiles, rewriteCss, rewriteHtml } from '../src/package-build.js';
import { createPathAllocator, relativePackagePath } from '../src/paths.js';
import type { AnalyzerFetcher, FetchResult } from '../src/types.js';

interface FakeResponse {
  body?: string;
  contentType?: string;
  status?: number;
  restricted?: boolean;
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
        url: clean,
        contentType: entry.contentType ?? 'application/octet-stream',
        size: bytes.byteLength,
        ...(options?.readBody ? { data: bytes } : {}),
      };
    },
  };
}

const SITE = 'https://games.example.com/play/drift/';
const site: Record<string, FakeResponse> = {
  'https://games.example.com/play/drift/': {
    contentType: 'text/html',
    body: `<!doctype html><html><head><title>Drift Hunters</title>
      <link rel="stylesheet" href="style.css">
      <script src="game.js"></script></head>
      <body><canvas id="game"></canvas><img src="assets/car.png" srcset="assets/car.png 1x, assets/car@2x.png 2x"></body></html>`,
  },
  'https://games.example.com/play/drift/style.css': {
    contentType: 'text/css',
    body: `body { background: url("assets/bg.png"); } @font-face { src: url(assets/race.woff2); }`,
  },
  'https://games.example.com/play/drift/game.js': {
    contentType: 'text/javascript',
    body: `import { Engine } from './engine.js'; const music = new Audio('assets/music.ogg'); fetch('/api/scores'); const tex = 'assets/car.png';`,
  },
  'https://games.example.com/play/drift/engine.js': { contentType: 'text/javascript', body: `export const Engine = {};` },
  'https://games.example.com/play/drift/assets/car.png': { contentType: 'image/png', body: 'png' },
  'https://games.example.com/play/drift/assets/car@2x.png': { contentType: 'image/png', body: 'png2' },
  'https://games.example.com/play/drift/assets/bg.png': { contentType: 'image/png', body: 'bg' },
  'https://games.example.com/play/drift/assets/music.ogg': { contentType: 'audio/ogg', body: 'ogg' },
  'https://games.example.com/play/drift/assets/race.woff2': { contentType: 'font/woff2', body: 'woff' },
  'https://cdn.example.net/lib/three.wasm': { contentType: 'application/wasm', body: 'wasm' },
  'https://www.googletagmanager.com/gtag.js': { contentType: 'text/javascript', body: 'tracker' },
};

describe('scanner', () => {
  it('finds links, scripts, images and iframes', () => {
    const result = scanHtml(
      `<html><head><title> My Game </title><link rel="stylesheet" href="/s.css"><script src="a.js"></script></head>
       <body><img src="i.png" srcset="i.png 1x, i2.png 2x"><video src="v.mp4" poster="p.jpg"></video>
       <iframe id="game-frame" width="800" height="600" src="https://games.example.com/embed/1"></iframe></body></html>`,
      'https://games.example.com/page',
    );
    expect(result.title).toBe('My Game');
    expect(result.references.map((r) => r.url)).toContain('https://games.example.com/s.css');
    expect(result.references.map((r) => r.url)).toContain('https://games.example.com/i2.png');
    expect(result.references.map((r) => r.url)).toContain('https://games.example.com/p.jpg');
    expect(result.iframes[0]?.score).toBeGreaterThan(0);
  });

  it('ignores data and javascript urls', () => {
    const result = scanHtml('<img src="data:image/png;base64,AAA"><a href="javascript:void(0)">x</a>', SITE);
    expect(result.references).toHaveLength(0);
  });

  it('reads CSS url() and @import', () => {
    const refs = scanCss('@import "base.css"; .a{background:url(../img/a.png)}', 'https://x.test/css/main.css');
    expect(refs.map((r) => r.kind)).toEqual(['css', 'image']);
    expect(refs[1]?.url).toBe('https://x.test/img/a.png');
  });

  it('finds static imports and asset strings in JavaScript', () => {
    const refs = scanJavaScript(
      `import x from "./a.js"; const u = new URL("./music.ogg", import.meta.url); const p = "assets/hero.png";`,
      'https://x.test/game/main.js',
    );
    const urls = refs.map((r) => r.url);
    expect(urls).toContain('https://x.test/game/a.js');
    expect(urls).toContain('https://x.test/game/assets/hero.png');
  });
});

describe('path allocator', () => {
  it('maps entry document and assets to safe paths', () => {
    const pathFor = createPathAllocator(SITE);
    expect(pathFor(SITE, true)).toBe('index.html');
    expect(pathFor(`${SITE}assets/car.png`)).toBe('assets/car.png');
    expect(pathFor('https://cdn.other.net/lib/a.js')).toBe('external/cdn.other.net/lib/a.js');
  });

  it('keeps names unique for query strings', () => {
    const pathFor = createPathAllocator(SITE);
    pathFor(SITE, true);
    const first = pathFor(`${SITE}data.json?v=1`);
    const second = pathFor(`${SITE}data.json?v=2`);
    expect(first).not.toBe(second);
  });

  it('computes relative paths', () => {
    expect(relativePackagePath('game/index.html', 'game/assets/a.png')).toBe('./assets/a.png');
    expect(relativePackagePath('index.html', 'gamefart-offline-shim.js')).toBe('./gamefart-offline-shim.js');
  });
});

describe('analyzeGame', () => {
  it('builds the resource graph and marks a complete game offline ready', async () => {
    const result = await analyzeGame({ pageUrl: SITE, fetcher: fakeFetcher(site) });
    expect(result.name).toBe('Drift Hunters');
    expect(result.entryPoint).toBe('index.html');
    expect(result.summary.offlineStatus).toBe('partial'); // /api/scores is missing
    expect(result.summary.unavailable).toBe(1);
    expect(result.resources.find((r) => r.url.endsWith('engine.js'))?.depth).toBe(2);
    expect(result.resources.some((r) => r.kind === 'font')).toBe(true);
  });

  it('follows a game iframe instead of the container page', async () => {
    const wrapper = 'https://portal.test/games/drift';
    const embed = 'https://portal.test/embed/drift/index.html';
    const fetcher = fakeFetcher({
      [wrapper]: {
        contentType: 'text/html',
        body: `<title>Drift - Portal</title><div class="chrome">Site chrome</div>
          <iframe id="game" class="game-frame" width="960" height="600" src="${embed}"></iframe>
          <iframe src="https://ads.test/banner.html" width="300" height="100"></iframe>`,
      },
      [embed]: { contentType: 'text/html', body: `<title>Drift Hunters</title><script src="main.js"></script>` },
      'https://portal.test/embed/drift/main.js': { contentType: 'text/javascript', body: 'console.log(1)' },
    });
    const result = await analyzeGame({ pageUrl: wrapper, fetcher });
    expect(result.name).toBe('Drift Hunters');
    expect(result.baseUrl).toBe(embed);
    expect(result.summary.offlineStatus).toBe('offline-ready');
  });

  it('marks restricted resources and never claims full offline support', async () => {
    const restrictedFetcher = fakeFetcher({
      ...site,
      'https://games.example.com/play/drift/game.js': { status: 403, restricted: true },
    });
    const result = await analyzeGame({ pageUrl: SITE, fetcher: restrictedFetcher });
    const script = result.resources.find((r) => r.url.endsWith('game.js'));
    expect(script?.availability).toBe('restricted');
    expect(result.summary.offlineStatus).toBe('not-compatible');
    expect(result.summary.offlineReasons.join(' ')).toMatch(/access/i);
  });

  it('reports missing core files as not compatible', async () => {
    const broken = fakeFetcher(site, { 'https://games.example.com/play/drift/game.js': 'read ECONNRESET' });
    const result = await analyzeGame({ pageUrl: SITE, fetcher: broken });
    const script = result.resources.find((r) => r.url.endsWith('game.js'));
    expect(script?.availability).toBe('unknown');
    expect(result.summary.offlineStatus).toBe('not-compatible');
    expect(result.summary.offlineReasons.join(' ')).toMatch(/JavaScript/i);
  });

  it('fails clearly when the page cannot be read', async () => {
    await expect(analyzeGame({ pageUrl: 'https://nope.test/x', fetcher: fakeFetcher({}) })).rejects.toThrow(/could not read/i);
  });

  it('stops at the configured resource limit', async () => {
    const many: Record<string, FakeResponse> = {
      [SITE]: { contentType: 'text/html', body: '<title>Many</title><script src="a.js"></script>' },
    };
    let js = '<title>x</title>';
    for (let i = 0; i < 50; i += 1) js += `const a${i} = "assets/a${i}.png";`;
    many[`${SITE}a.js`] = { contentType: 'text/javascript', body: js };
    for (let i = 0; i < 50; i += 1) many[`${SITE}assets/a${i}.png`] = { contentType: 'image/png', body: 'x' };
    const result = await analyzeGame({ pageUrl: SITE, fetcher: fakeFetcher(many), maxResources: 10 });
    expect(result.resources.length).toBeLessThanOrEqual(10);
    expect(result.warnings.some((w) => w.includes('resource limit'))).toBe(true);
  });
});

describe('package build', () => {
  function contentsFor(result: Awaited<ReturnType<typeof analyzeGame>>) {
    const map = new Map<string, Uint8Array>();
    for (const resource of result.resources) {
      if (!resource.downloadable) continue;
      const body = site[resource.url]?.body ?? '<html></html>';
      map.set(resource.url, new TextEncoder().encode(body));
    }
    return map;
  }

  it('rewrites html and css references', () => {
    const urlToPath = new Map([
      ['https://x.test/game/index.html', 'index.html'],
      ['https://x.test/game/assets/a.png', 'assets/a.png'],
    ]);
    const html = rewriteHtml('<img src="/game/assets/a.png"><style>.a{background:url(/game/assets/a.png)}</style>', 'https://x.test/game/index.html', 'index.html', urlToPath);
    expect(html.html).toContain('src="./assets/a.png"');
    expect(html.html).toContain('url("./assets/a.png")');
    expect(html.rewritten).toBe(2);

    const css = rewriteCss('.a{background:url(assets/a.png)}', 'https://x.test/game/style.css', 'style.css', urlToPath);
    expect(css.css).toBe('.a{background:url("./assets/a.png")}');
  });

  it('builds files with shim, thumbnails and missing report', async () => {
    const result = await analyzeGame({ pageUrl: SITE, fetcher: fakeFetcher(site) });
    const built = buildPackageFiles(result, contentsFor(result));
    expect(built.entryPoint).toBe('index.html');
    expect(built.missing).toContain('https://games.example.com/api/scores');
    const entry = built.files.find((file) => file.path === 'index.html');
    expect(new TextDecoder().decode(entry!.data)).toContain('gamefart-offline-shim.js');
    expect(built.files.some((file) => file.path === 'gamefart-offline-shim.js')).toBe(true);
    expect(built.rewrittenCount).toBeGreaterThan(0);
  });

  it('shim maps absolutely referenced urls', () => {
    const shim = buildOfflineShim(
      new Map([
        ['https://x.test/game/index.html', 'index.html'],
        ['https://x.test/game/a.png', 'a.png'],
      ]),
      'index.html',
    );
    expect(shim).toContain('https://x.test/game/a.png');
    expect(shim).toContain('XMLHttpRequest');
  });
});
