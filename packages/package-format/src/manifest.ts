import type { DgfManifest, DgfManifestFile, OfflineStatus, ResourceKind } from '@game-fart/shared';
import { normalizePackagePath, isValidGameId } from '@game-fart/shared';
import { sha256Hex } from './sha256.js';

export const DGF_FORMAT_VERSION = 1 as const;

export interface DgfInputFile {
  /** POSIX path relative to the game root. */
  path: string;
  data: Uint8Array;
  kind?: ResourceKind;
  sourceUrl?: string;
}

export interface DgfBuildMetadata {
  gameId: string;
  name: string;
  version?: string;
  entryPoint: string;
  pageUrl?: string;
  description?: string;
  genre?: string;
  offlineStatus?: OfflineStatus;
  /** Path of an image file inside the package, used as the library thumbnail. */
  thumbnail?: string;
  createdAt?: string;
  metadata?: Record<string, string>;
}

export class DgfValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DgfValidationError';
    this.code = code;
  }
}

export function buildManifest(meta: DgfBuildMetadata, files: readonly DgfInputFile[]): DgfManifest {
  if (!isValidGameId(meta.gameId)) {
    throw new DgfValidationError('bad-manifest', 'The game id is not valid.');
  }
  const entryPoint = normalizePackagePath(meta.entryPoint);
  if (!entryPoint || !entryPoint.toLowerCase().endsWith('.html')) {
    throw new DgfValidationError('bad-manifest', 'The entry point must be an HTML file inside the package.');
  }
  const seen = new Set<string>();
  let totalSize = 0;
  const manifestFiles: DgfManifestFile[] = files.map((file) => {
    const path = normalizePackagePath(file.path);
    if (!path) {
      throw new DgfValidationError('unsafe-path', `Unsafe package path: ${file.path}`);
    }
    if (seen.has(path)) {
      throw new DgfValidationError('duplicate-path', `Duplicate package path: ${path}`);
    }
    seen.add(path);
    totalSize += file.data.byteLength;
    const record: DgfManifestFile = {
      path,
      size: file.data.byteLength,
      sha256: sha256Hex(file.data),
      kind: file.kind ?? guessKindFromPath(path),
    };
    if (file.sourceUrl) record.sourceUrl = file.sourceUrl;
    return record;
  });
  if (!seen.has(entryPoint)) {
    throw new DgfValidationError('entry-point-missing', `The entry point "${entryPoint}" is not in the package.`);
  }
  const thumbnail = meta.thumbnail ? normalizePackagePath(meta.thumbnail) ?? undefined : undefined;

  const manifest: DgfManifest = {
    format: 'DGF',
    formatVersion: DGF_FORMAT_VERSION,
    gameId: meta.gameId,
    name: meta.name,
    version: meta.version ?? '1.0',
    engine: 'html5',
    entryPoint,
    createdAt: meta.createdAt ?? new Date().toISOString(),
    offlineCompatible: meta.offlineStatus ? meta.offlineStatus === 'offline-ready' || meta.offlineStatus === 'partial' : true,
    offlineStatus: meta.offlineStatus ?? 'offline-ready',
    files: manifestFiles,
    totalSize,
  };
  if (thumbnail && seen.has(thumbnail)) manifest.thumbnail = thumbnail;
  if (meta.pageUrl) manifest.pageUrl = meta.pageUrl;
  if (meta.description) manifest.description = meta.description;
  if (meta.genre) manifest.genre = meta.genre;
  if (meta.metadata) manifest.metadata = meta.metadata;
  return manifest;
}

const KIND_BY_EXTENSION: Record<string, ResourceKind> = {
  html: 'html',
  htm: 'html',
  js: 'javascript',
  mjs: 'javascript',
  css: 'css',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  avif: 'image',
  ico: 'image',
  mp3: 'audio',
  ogg: 'audio',
  wav: 'audio',
  m4a: 'audio',
  aac: 'audio',
  mp4: 'video',
  webm: 'video',
  ogv: 'video',
  woff: 'font',
  woff2: 'font',
  ttf: 'font',
  otf: 'font',
  wasm: 'wasm',
  json: 'json',
  txt: 'data',
  atlas: 'data',
  bin: 'data',
  glb: 'data',
  gltf: 'data',
  tmx: 'data',
  xml: 'data',
  csv: 'data',
};

export function guessKindFromPath(path: string): ResourceKind {
  const match = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(path);
  if (!match?.[1]) return 'other';
  return KIND_BY_EXTENSION[match[1].toLowerCase()] ?? 'other';
}

/** Validate a parsed manifest. Returns a normalized copy or throws. */
export function validateManifest(raw: unknown): DgfManifest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new DgfValidationError('bad-manifest', 'The package manifest is not an object.');
  }
  const m = raw as Record<string, unknown>;
  if (m['format'] !== 'DGF') {
    throw new DgfValidationError('bad-manifest', 'The manifest format is not "DGF".');
  }
  if (m['formatVersion'] !== DGF_FORMAT_VERSION) {
    throw new DgfValidationError(
      'unsupported-version',
      `Package format version ${String(m['formatVersion'])} is not supported. This build supports version ${DGF_FORMAT_VERSION}.`,
    );
  }
  if (!isValidGameId(m['gameId'])) {
    throw new DgfValidationError('bad-manifest', 'The manifest game id is not valid.');
  }
  if (typeof m['name'] !== 'string' || m['name'].trim().length === 0 || m['name'].length > 200) {
    throw new DgfValidationError('bad-manifest', 'The manifest name is missing or too long.');
  }
  const entryPoint = typeof m['entryPoint'] === 'string' ? normalizePackagePath(m['entryPoint']) : null;
  if (!entryPoint || !entryPoint.toLowerCase().endsWith('.html')) {
    throw new DgfValidationError('bad-manifest', 'The manifest entry point is not a safe HTML path.');
  }
  if (!Array.isArray(m['files']) || m['files'].length === 0) {
    throw new DgfValidationError('bad-manifest', 'The manifest has no files.');
  }
  const seen = new Set<string>();
  let total = 0;
  const files: DgfManifestFile[] = m['files'].map((item, index) => {
    if (typeof item !== 'object' || item === null) {
      throw new DgfValidationError('bad-manifest', `File entry ${index} is not an object.`);
    }
    const f = item as Record<string, unknown>;
    if (typeof f['path'] !== 'string') {
      throw new DgfValidationError('bad-manifest', `File entry ${index} has no path.`);
    }
    const path = normalizePackagePath(f['path']);
    if (!path) {
      throw new DgfValidationError('unsafe-path', `Unsafe package path: ${f['path']}`);
    }
    if (seen.has(path)) {
      throw new DgfValidationError('duplicate-path', `Duplicate package path: ${path}`);
    }
    seen.add(path);
    if (typeof f['sha256'] !== 'string' || !/^[a-f0-9]{64}$/.test(f['sha256'])) {
      throw new DgfValidationError('bad-manifest', `File ${path} has no SHA-256 hash.`);
    }
    const size = f['size'];
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 0) {
      throw new DgfValidationError('bad-manifest', `File ${path} has an invalid size.`);
    }
    total += size;
    return {
      path,
      size,
      sha256: f['sha256'],
      kind: typeof f['kind'] === 'string' ? (f['kind'] as ResourceKind) : guessKindFromPath(path),
      ...(typeof f['sourceUrl'] === 'string' ? { sourceUrl: f['sourceUrl'] } : {}),
    };
  });
  if (!seen.has(entryPoint)) {
    throw new DgfValidationError('entry-point-missing', `The entry point "${entryPoint}" is not listed in the manifest.`);
  }
  const offlineStatus = (['offline-ready', 'partial', 'not-compatible', 'unknown'] as const).includes(
    m['offlineStatus'] as OfflineStatus,
  )
    ? (m['offlineStatus'] as OfflineStatus)
    : 'unknown';

  return {
    format: 'DGF',
    formatVersion: DGF_FORMAT_VERSION,
    gameId: m['gameId'],
    name: m['name'],
    version: typeof m['version'] === 'string' ? m['version'] : '1.0',
    engine: 'html5',
    entryPoint,
    createdAt: typeof m['createdAt'] === 'string' ? m['createdAt'] : new Date(0).toISOString(),
    offlineCompatible: m['offlineCompatible'] === true,
    offlineStatus,
    files,
    totalSize: total,
    ...(typeof m['pageUrl'] === 'string' ? { pageUrl: m['pageUrl'] } : {}),
    ...(typeof m['description'] === 'string' ? { description: m['description'] } : {}),
    ...(typeof m['genre'] === 'string' ? { genre: m['genre'] } : {}),
    ...(typeof m['thumbnail'] === 'string' ? { thumbnail: m['thumbnail'] } : {}),
    ...(m['saveDataIncluded'] === true ? { saveDataIncluded: true } : {}),
    ...(m['backupsIncluded'] === true ? { backupsIncluded: true } : {}),
    ...(typeof m['metadata'] === 'object' && m['metadata'] !== null
      ? { metadata: m['metadata'] as Record<string, string> }
      : {}),
  };
}
