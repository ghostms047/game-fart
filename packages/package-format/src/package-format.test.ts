import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { zipSync, strToU8, unzipSync } from 'fflate';
import { sha256, sha256Hex } from '../src/sha256.js';
import { createDgfPackage, readDgfPackage } from '../src/writer.js';
import { DgfValidationError } from '../src/manifest.js';

const enc = (text: string) => new TextEncoder().encode(text);

function samplePackage() {
  return createDgfPackage({
    gameId: 'test-game',
    name: 'Test Game',
    version: '1.2.0',
    entryPoint: 'game/index.html',
    pageUrl: 'https://example.com/game',
    thumbnail: 'art/thumb.png',
    offlineStatus: 'offline-ready',
    files: [
      { path: 'game/index.html', data: enc('<html><canvas></canvas></html>'), kind: 'html' },
      { path: 'game/game.js', data: enc('console.log("hi")'), kind: 'javascript' },
      { path: 'art/thumb.png', data: enc('not really a png'), kind: 'image' },
    ],
  });
}

describe('sha256', () => {
  it('matches node crypto for many lengths', () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 1000, 100000]) {
      const data = new Uint8Array(length).map((_, i) => (i * 31) % 256);
      const expected = createHash('sha256').update(data).digest('hex');
      expect(sha256Hex(data)).toBe(expected);
    }
  });

  it('returns 32 bytes', () => {
    expect(sha256(enc('abc')).byteLength).toBe(32);
  });
});

describe('DGF package', () => {
  it('round-trips files, manifest and thumbnail', () => {
    const created = samplePackage();
    const loaded = readDgfPackage(created.bytes);
    expect(loaded.manifest.gameId).toBe('test-game');
    expect(loaded.manifest.entryPoint).toBe('game/index.html');
    expect(loaded.manifest.thumbnail).toBe('art/thumb.png');
    expect(loaded.files).toHaveLength(3);
    expect(loaded.manifest.offlineCompatible).toBe(true);
    expect(loaded.packageHash).toBe(created.packageHash);
    expect(new TextDecoder().decode(loaded.files[0]!.data)).toContain('canvas');
  });

  it('rejects a tampered file', () => {
    const created = samplePackage();
    // Rewrite one file and keep the manifest, so only the hash can catch it.
    const entries: Record<string, Uint8Array> = { ...unzipSync(created.bytes) };
    entries['files/game/game.js'] = strToU8('alert("tampered")');
    const tampered = zipSync(entries);
    expect(() => readDgfPackage(tampered)).toThrowError(DgfValidationError);
    try {
      readDgfPackage(tampered);
    } catch (error) {
      expect((error as DgfValidationError).code).toBe('hash-mismatch');
    }
  });

  it('rejects path traversal in the manifest', () => {
    const manifest = {
      format: 'DGF',
      formatVersion: 1,
      gameId: 'evil-game',
      name: 'Evil',
      version: '1',
      engine: 'html5',
      entryPoint: '../index.html',
      createdAt: new Date().toISOString(),
      offlineCompatible: true,
      offlineStatus: 'offline-ready',
      files: [{ path: '../../windows/system32/evil.js', size: 1, sha256: 'a'.repeat(64), kind: 'javascript' }],
      totalSize: 1,
    };
    const bytes = zipSync({
      'manifest.json': strToU8(JSON.stringify(manifest)),
      'files/index.html': strToU8('x'),
    });
    expect(() => readDgfPackage(bytes)).toThrowError(/entry point|Unsafe/i);
  });

  it('rejects packages without a manifest', () => {
    const bytes = zipSync({ 'files/index.html': strToU8('<html></html>') });
    expect(() => readDgfPackage(bytes)).toThrowError(DgfValidationError);
  });

  it('rejects non-zip input', () => {
    expect(() => readDgfPackage(strToU8('hello'))).toThrowError(/signature/);
  });

  it('rejects unexpected extra entries', () => {
    const created = samplePackage();
    const entries: Record<string, Uint8Array> = { ...unzipSync(created.bytes) };
    entries['files/extra.js'] = strToU8('bad');
    expect(() => readDgfPackage(zipSync(entries))).toThrowError(/does not list/);
  });

  it('keeps an embedded save snapshot', () => {
    const created = createDgfPackage({
      gameId: 'save-game',
      name: 'Save Game',
      entryPoint: 'index.html',
      files: [{ path: 'index.html', data: enc('<html></html>') }],
      saveSnapshot: { version: 1, localStorage: { score: '10' } },
    });
    const loaded = readDgfPackage(created.bytes);
    expect(loaded.manifest.saveDataIncluded).toBe(true);
    expect(loaded.saveSnapshot).toEqual({ version: 1, localStorage: { score: '10' } });
  });

  it('rejects an unsafe archive entry name', () => {
    const created = samplePackage();
    const entries: Record<string, Uint8Array> = { ...unzipSync(created.bytes) };
    entries['files/../../escape.txt'] = strToU8('x');
    expect(() => readDgfPackage(zipSync(entries))).toThrowError(DgfValidationError);
  });
});
