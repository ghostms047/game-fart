import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import initSqlJs from 'sql.js';
import { createDgfPackage, readDgfPackage, guessKindFromPath } from '@game-fart/package-format';
import { analyzeGame, buildPackageFiles } from '@game-fart/analyzer';
import { SaveStore } from '@game-fart/save-system';
import { LibraryService } from '../apps/desktop/src/main/library.js';
import { DownloadService, NodeFetcher } from '../apps/desktop/src/main/downloader.js';
import { SettingsService } from '../apps/desktop/src/main/settings.js';
import type { DownloadProgress } from '@game-fart/shared';
import { libraryLayout } from '../apps/desktop/src/main/paths.js';
import { quietLogger } from '../apps/desktop/src/main/logger.js';

const testGameDir = path.resolve('test-games/html5-test-game');
const itchStyleDir = path.resolve('test-games/itch-style-game');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
};

async function readTree(root: string, prefix = ''): Promise<Array<{ path: string; data: Uint8Array }>> {
  const out: Array<{ path: string; data: Uint8Array }> = [];
  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await readTree(full, relative)));
    else if (entry.isFile()) out.push({ path: relative, data: new Uint8Array(await fs.readFile(full)) });
  }
  return out;
}

describe('DGF lifecycle with the test game', () => {
  let tempRoot: string;
  let layout: ReturnType<typeof libraryLayout>;
  let db: Awaited<ReturnType<typeof import('../apps/desktop/src/main/db.js').AppDatabase.open>>;
  let library: LibraryService;

  beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gamefart-it-'));
    layout = libraryLayout(path.join(tempRoot, 'Game Fart'));
    const SQL = await initSqlJs({ locateFile: () => path.resolve('node_modules/sql.js/dist/sql-wasm.wasm') });
    void SQL;
    const { AppDatabase } = await import('../apps/desktop/src/main/db.js');
    db = await AppDatabase.open(layout.dbFile, path.resolve('node_modules/sql.js/dist/sql-wasm.wasm'), quietLogger);
    const saveStore = new SaveStore(layout.saves, layout.backups);
    library = new LibraryService({ layout, db, saveStore, logger: quietLogger });
    await library.ensureLayout();
  });

  afterAll(async () => {
    await db.close();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('packages the local test game into a valid DGF', async () => {
    const files = (await readTree(testGameDir)).map((file) => ({ ...file, kind: guessKindFromPath(file.path) }));
    const created = createDgfPackage({
      gameId: 'gamefart-test-game',
      name: 'Game Fart Test Game',
      version: '1.0.0',
      entryPoint: 'index.html',
      offlineStatus: 'offline-ready',
      files,
    });
    const parsed = readDgfPackage(created.bytes);
    expect(parsed.manifest.entryPoint).toBe('index.html');
    expect(parsed.manifest.files.length).toBe(files.length);
    expect(parsed.manifest.offlineCompatible).toBe(true);
  });

  it('installs the package and lists the game', async () => {
    const files = (await readTree(testGameDir)).map((file) => ({ ...file, kind: guessKindFromPath(file.path) }));
    const created = createDgfPackage({
      gameId: 'gamefart-test-game',
      name: 'Game Fart Test Game',
      version: '1.0.0',
      entryPoint: 'index.html',
      files,
    });
    const outcome = await library.installPackageBytes(created.bytes, 'integration-test');
    expect(outcome.game.id).toBe('gamefart-test-game');
    expect(outcome.installedFiles).toBe(files.length);
    const installed = library.get('gamefart-test-game');
    expect(installed).not.toBeNull();
    const entry = library.resolveAsset('gamefart-test-game', 'index.html');
    expect(entry).not.toBeNull();
    expect(await fs.readFile(entry!, 'utf8')).toContain('Game Fart Test Game');
  });

  it('rejects a package with a traversal path during install', async () => {
    const malicious = createDgfPackage({
      gameId: 'safe-id',
      name: 'Safe',
      entryPoint: 'index.html',
      files: [{ path: 'index.html', data: new TextEncoder().encode('<html></html>') }],
    });
    // Flip the manifest to a bad path but keep a valid hash for index.html.
    const { unzipSync, zipSync, strToU8, strFromU8 } = await import('fflate');
    const entries: Record<string, Uint8Array> = { ...unzipSync(malicious.bytes) };
    const manifest = JSON.parse(strFromU8(entries['manifest.json']!));
    manifest.files.push({ path: '../escape.js', size: 1, sha256: 'a'.repeat(64), kind: 'javascript' });
    entries['manifest.json'] = strToU8(JSON.stringify(manifest));
    entries['files/../escape.js'] = strToU8('x');
    await expect(library.installPackageBytes(zipSync(entries), 'evil')).rejects.toThrow(/Unsafe|unsafe/);
  });

  it('imports a plain HTML5 ZIP with a top level folder', async () => {
    const { zipSync, strToU8 } = await import('fflate');
    const zip = zipSync({
      'my-game/index.html': strToU8('<html><title>Zipped</title><script src="g.js"></script></html>'),
      'my-game/g.js': strToU8('console.log("zip game")'),
    });
    const outcome = await library.installZipBundle(zip, 'Zipped Game.zip');
    expect(outcome.game.name).toBe('Zipped Game');
    expect(library.get(outcome.game.id)?.entryPoint).toBe('index.html');
  });

  it('exports a package that validates and includes save data', async () => {
    const saveStore = new SaveStore(layout.saves, layout.backups);
    await saveStore.save('gamefart-test-game', 'slot-1', {
      version: 1,
      gameId: 'gamefart-test-game',
      capturedAt: new Date().toISOString(),
      origin: 'gamefart://game/gamefart-test-game',
      localStorage: { 'gamefart-test-settings': '{"volume":30}' },
      indexedDb: [],
      cookies: [],
    });
    const destination = path.join(tempRoot, 'export.dgf');
    await library.exportGame('gamefart-test-game', { includeSaveData: true, includeBackups: false }, destination);
    const parsed = readDgfPackage(new Uint8Array(await fs.readFile(destination)));
    expect(parsed.manifest.saveDataIncluded).toBe(true);
    expect(parsed.saveSnapshot).toMatchObject({ localStorage: { 'gamefart-test-settings': '{"volume":30}' } });
    expect(parsed.files.some((file) => file.path === 'index.html')).toBe(true);
  });

  it('removes a game and its files', async () => {
    await library.remove('gamefart-test-game');
    expect(library.get('gamefart-test-game')).toBeNull();
    expect(library.resolveAsset('gamefart-test-game', 'index.html')).not.toBeNull();
    const dir = path.join(layout.games, 'gamefart-test-game');
    await expect(fs.access(dir)).rejects.toThrow();
  });
});

async function serveDirectory(root: string): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    if (relative.includes('..')) {
      response.writeHead(400).end();
      return;
    }
    const file = path.join(root, relative);
    try {
      const data = await fs.readFile(file);
      response.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Content-Length': data.byteLength,
      });
      if (request.method === 'HEAD') response.end();
      else response.end(data);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { server, baseUrl: `http://127.0.0.1:${address.port}/` };
}

describe('itch style game fixture over HTTP', () => {
  let server: http.Server;
  let baseUrl: string;
  let tempRoot: string;
  let db: Awaited<ReturnType<typeof import('../apps/desktop/src/main/db.js').AppDatabase.open>>;
  let library: LibraryService;
  let layout: ReturnType<typeof libraryLayout>;

  beforeAll(async () => {
    const served = await serveDirectory(itchStyleDir);
    server = served.server;
    baseUrl = served.baseUrl;
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gamefart-itch-'));
    layout = libraryLayout(path.join(tempRoot, 'Game Fart'));
    const { AppDatabase } = await import('../apps/desktop/src/main/db.js');
    db = await AppDatabase.open(layout.dbFile, path.resolve('node_modules/sql.js/dist/sql-wasm.wasm'), quietLogger);
    library = new LibraryService({ layout, db, saveStore: new SaveStore(layout.saves, layout.backups), logger: quietLogger });
    await library.ensureLayout();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('analyzes the frame, service worker and wasm graph, then installs a package', async () => {
    const fetcher = new NodeFetcher();
    const analysis = await analyzeGame({ pageUrl: baseUrl, fetcher });
    expect(analysis.name).toBe('Neon Drift');
    expect(analysis.baseUrl).toBe(`${baseUrl}embed/index.html`);
    expect(analysis.iframes?.[0]?.selected).toBe(true);
    expect(analysis.engineDetection?.id).toBe('custom-wasm');
    expect(analysis.resources.some((resource) => resource.kind === 'wasm')).toBe(true);
    expect(analysis.resources.some((resource) => /sw\.js$/.test(resource.url))).toBe(true);
    expect(analysis.resources.some((resource) => /precache\.json$/.test(resource.url))).toBe(true);
    expect(analysis.resources.some((resource) => /worker-data\.json$/.test(resource.url))).toBe(true);
    expect(analysis.storage?.localStorage).toBe(true);
    expect(analysis.storage?.serviceWorker).toBe(true);
    expect(analysis.offline?.status).toBe('OFFLINE_READY');

    const contents = new Map<string, Uint8Array>();
    for (const resource of analysis.resources) {
      if (!resource.downloadable) continue;
      const result = await fetcher.fetchResource(resource.url, { readBody: true });
      if (result.ok && result.data) contents.set(resource.url, result.data);
    }
    const built = buildPackageFiles(analysis, contents);
    expect(built.missing).toEqual([]);
    expect(built.rewrittenCount).toBeGreaterThan(0);
    const created = createDgfPackage({
      gameId: analysis.gameId,
      name: analysis.name,
      entryPoint: built.entryPoint,
      offlineStatus: analysis.summary.offlineStatus,
      files: built.files,
    });
    const outcome = await library.installPackageBytes(created.bytes, 'itch-fixture');
    const entryPath = path.join(layout.games, outcome.game.id, 'index.html');
    const html = await fs.readFile(entryPath, 'utf8');
    expect(html).toContain('gamefart-offline-shim.js');
    expect(html).not.toContain('<base');
    expect(library.resolveAsset(outcome.game.id, 'game.wasm')).not.toBeNull();
    expect(library.resolveAsset(outcome.game.id, 'assets/tile.png')).not.toBeNull();
    expect(library.resolveAsset(outcome.game.id, 'data/levels.json')).not.toBeNull();
    const shim = await fs.readFile(path.join(layout.games, outcome.game.id, 'gamefart-offline-shim.js'), 'utf8');
    expect(shim).toContain('Worker');
    expect(shim).toContain('serviceWorker');
  });

  it('reports an incomplete package, then builds one when the user chooses Package anyway', async () => {
    const fetcher = new NodeFetcher();
    const analysis = await analyzeGame({ pageUrl: baseUrl, fetcher });
    const settings = await SettingsService.load(path.join(tempRoot, 'userdata'), tempRoot, quietLogger);
    const brokenFetcher = {
      async fetchResource(url: string, options: { signal?: AbortSignal; readBody?: boolean } = {}) {
        if (url.endsWith('/embed/game.js')) {
          return { ok: false, status: 0, url, error: 'The connection was reset.' };
        }
        return fetcher.fetchResource(url, options);
      },
    };
    const events: DownloadProgress[] = [];
    const downloads = new DownloadService({
      layout,
      library,
      settings,
      logger: quietLogger,
      fetcher: brokenFetcher,
      onProgress: (progress) => events.push(progress),
    });

    const waitForFinish = async (jobId: string): Promise<DownloadProgress> => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const current = downloads.list().find((job) => job.jobId === jobId);
        if (current && ['completed', 'failed', 'cancelled'].includes(current.stage)) return current;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('The download did not finish in time.');
    };

    const failedJob = await downloads.start({ pageUrl: baseUrl, analysis, allowPartial: false });
    const failed = await waitForFinish(failedJob.jobId);
    expect(failed.stage).toBe('failed');
    expect(failed.error).toMatch(/Packaging incomplete/i);
    expect(failed.missing?.some((item) => item.url.endsWith('/embed/game.js'))).toBe(true);

    const partial = await downloads.start({
      pageUrl: baseUrl,
      analysis: { ...analysis, gameId: 'neon-drift-partial', name: 'Neon Drift Partial' },
      allowPartial: true,
    });
    const finished = await waitForFinish(partial.jobId);
    expect(finished.stage).toBe('completed');
    expect(finished.gameId).toBe('neon-drift-partial');
    expect(finished.missing?.length ?? 0).toBeGreaterThan(0);
    expect(events.some((event) => event.stage === 'downloading')).toBe(true);
  });
});

describe('analysis to package pipeline over HTTP', () => {
  let server: http.Server;
  let baseUrl: string;
  let tempRoot: string;
  let db: Awaited<ReturnType<typeof import('../apps/desktop/src/main/db.js').AppDatabase.open>>;
  let library: LibraryService;
  let layout: ReturnType<typeof libraryLayout>;

  beforeAll(async () => {
    server = http.createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      if (relative.includes('..')) {
        response.writeHead(400).end();
        return;
      }
      const file = path.join(testGameDir, relative);
      try {
        const data = await fs.readFile(file);
        const types: Record<string, string> = {
          '.html': 'text/html; charset=utf-8',
          '.js': 'text/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.json': 'application/json; charset=utf-8',
        };
        response.writeHead(200, {
          'Content-Type': types[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
          'Content-Length': data.byteLength,
        });
        if (request.method === 'HEAD') response.end();
        else response.end(data);
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${address.port}/`;
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gamefart-pipe-'));
    layout = libraryLayout(path.join(tempRoot, 'Game Fart'));
    const { AppDatabase } = await import('../apps/desktop/src/main/db.js');
    db = await AppDatabase.open(layout.dbFile, path.resolve('node_modules/sql.js/dist/sql-wasm.wasm'), quietLogger);
    library = new LibraryService({ layout, db, saveStore: new SaveStore(layout.saves, layout.backups), logger: quietLogger });
    await library.ensureLayout();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('analyzes the served game, downloads it and installs a playable package', async () => {
    const fetcher = new NodeFetcher();
    const analysis = await analyzeGame({ pageUrl: baseUrl, fetcher });
    expect(analysis.name).toBe('Game Fart Test Game');
    expect(analysis.summary.offlineStatus).toBe('offline-ready');
    expect(analysis.summary.totalResources).toBeGreaterThanOrEqual(4);
    expect(analysis.resources.some((resource) => resource.kind === 'javascript')).toBe(true);
    expect(analysis.resources.some((resource) => resource.kind === 'json')).toBe(true);

    const contents = new Map<string, Uint8Array>();
    for (const resource of analysis.resources) {
      if (!resource.downloadable) continue;
      const result = await fetcher.fetchResource(resource.url, { readBody: true });
      if (result.ok && result.data) contents.set(resource.url, result.data);
    }
    expect(contents.has(baseUrl)).toBe(true);
    const built = buildPackageFiles(analysis, contents);
    expect(built.missing).toEqual([]);
    const created = createDgfPackage({
      gameId: analysis.gameId,
      name: analysis.name,
      entryPoint: built.entryPoint,
      offlineStatus: analysis.summary.offlineStatus,
      files: built.files,
    });
    const outcome = await library.installPackageBytes(created.bytes, 'http-test');
    expect(outcome.game.id).toBe(analysis.gameId);
    const entryPath = path.join(layout.games, outcome.game.id, 'index.html');
    const html = await fs.readFile(entryPath, 'utf8');
    expect(html).toContain('gamefart-offline-shim.js');
    const shim = await fs.readFile(path.join(layout.games, outcome.game.id, 'gamefart-offline-shim.js'), 'utf8');
    expect(shim).toContain('XMLHttpRequest');
    expect(shim).toContain('data/levels.json');
  });
});
