import { zipSync, strToU8, unzipSync, strFromU8 } from 'fflate';
import type { DgfManifest } from '@game-fart/shared';
import { MAX_FILE_BYTES, MAX_PACKAGE_BYTES, MAX_PACKAGE_FILES, normalizePackagePath } from '@game-fart/shared';
import {
  buildManifest,
  DgfValidationError,
  validateManifest,
  type DgfBuildMetadata,
  type DgfInputFile,
} from './manifest.js';
import { sha256Hex } from './sha256.js';

export const MANIFEST_ENTRY = 'manifest.json';
export const FILES_PREFIX = 'files/';
export const SAVES_PREFIX = 'saves/';

export interface CreatePackageOptions extends DgfBuildMetadata {
  files: DgfInputFile[];
  /** Optional save snapshot (JSON serializable) to embed in the package. */
  saveSnapshot?: unknown;
  /** Optional list of versioned save backups to embed in the package. */
  backups?: unknown;
  compressionLevel?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
}

export interface CreatedPackage {
  bytes: Uint8Array;
  manifest: DgfManifest;
  packageHash: string;
}

/** Build a .dgf package in memory. */
export function createDgfPackage(options: CreatePackageOptions): CreatedPackage {
  const { files, saveSnapshot, backups, compressionLevel } = options;
  if (files.length > MAX_PACKAGE_FILES) {
    throw new DgfValidationError('too-large', `Packages are limited to ${MAX_PACKAGE_FILES} files.`);
  }
  const manifest = buildManifest(options, files);
  if (manifest.totalSize > MAX_PACKAGE_BYTES) {
    throw new DgfValidationError('too-large', 'The package is larger than the 4 GiB limit.');
  }
  if (saveSnapshot !== undefined) manifest.saveDataIncluded = true;
  if (backups !== undefined) manifest.backupsIncluded = true;

  const zipEntries: Record<string, [Uint8Array, { level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 }]> = {};
  const level = (compressionLevel ?? 6) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  zipEntries[MANIFEST_ENTRY] = [strToU8(JSON.stringify(manifest, null, 2)), { level }];
  for (const file of files) {
    const path = normalizePackagePath(file.path);
    if (!path) throw new DgfValidationError('unsafe-path', `Unsafe package path: ${file.path}`);
    // Already-compressed media gains nothing from deflate and costs CPU.
    const fileLevel = file.kind && ['image', 'audio', 'video', 'wasm'].includes(file.kind) && file.data.byteLength > 64 * 1024 ? 0 : level;
    zipEntries[`${FILES_PREFIX}${path}`] = [file.data, { level: fileLevel }];
  }
  if (saveSnapshot !== undefined) {
    zipEntries[`${SAVES_PREFIX}snapshot.json`] = [strToU8(JSON.stringify(saveSnapshot, null, 2)), { level }];
  }
  if (backups !== undefined) {
    zipEntries[`${SAVES_PREFIX}backups.json`] = [strToU8(JSON.stringify(backups, null, 2)), { level }];
  }
  const bytes = zipSync(zipEntries, { mtime: new Date(manifest.createdAt) });
  return {
    bytes,
    manifest,
    packageHash: sha256Hex(bytes),
  };
}

export interface DgfPackageFile {
  path: string;
  data: Uint8Array;
  sha256: string;
  kind: string;
}

export interface DgfPackage {
  manifest: DgfManifest;
  files: DgfPackageFile[];
  saveSnapshot: unknown | null;
  backups: unknown | null;
  packageHash: string;
  byteLength: number;
}

/** Parse and fully verify a .dgf package. Throws DgfValidationError. */
export function readDgfPackage(bytes: Uint8Array): DgfPackage {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new DgfValidationError('empty', 'The package is empty.');
  }
  if (bytes.byteLength > MAX_PACKAGE_BYTES) {
    throw new DgfValidationError('too-large', 'The package is larger than the 4 GiB limit.');
  }
  // ZIP local file header: "PK\x03\x04"
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
    throw new DgfValidationError('not-a-zip', 'The file is not a DGF package (invalid container signature).');
  }
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch (error) {
    throw new DgfValidationError('corrupt', `The package container is corrupt: ${(error as Error).message}`);
  }
  const names = Object.keys(entries);
  if (names.length > MAX_PACKAGE_FILES + 8) {
    throw new DgfValidationError('too-large', `Packages are limited to ${MAX_PACKAGE_FILES} files.`);
  }
  const manifestBytes = entries[MANIFEST_ENTRY];
  if (!manifestBytes) {
    throw new DgfValidationError('missing-manifest', 'The package has no manifest.json.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(manifestBytes));
  } catch {
    throw new DgfValidationError('bad-manifest', 'The package manifest is not valid JSON.');
  }
  const manifest = validateManifest(parsed);

  const expected = new Set(manifest.files.map((file) => `${FILES_PREFIX}${file.path}`));
  const saveEntry = `${SAVES_PREFIX}snapshot.json`;
  const backupsEntry = `${SAVES_PREFIX}backups.json`;
  for (const name of names) {
    if (name === MANIFEST_ENTRY || name === saveEntry || name === backupsEntry) continue;
    if (!name.startsWith(FILES_PREFIX)) {
      throw new DgfValidationError('unexpected-entry', `The package contains an unexpected entry: ${name}`);
    }
    if (!expected.has(name)) {
      throw new DgfValidationError('unexpected-entry', `The package contains a file that the manifest does not list: ${name}`);
    }
  }

  let totalSize = 0;
  const files: DgfPackageFile[] = manifest.files.map((record) => {
    const data = entries[`${FILES_PREFIX}${record.path}`];
    if (!data) {
      throw new DgfValidationError('missing-entry', `The package is missing the file: ${record.path}`);
    }
    if (data.byteLength > MAX_FILE_BYTES) {
      throw new DgfValidationError('too-large', `File ${record.path} is larger than the single file limit.`);
    }
    if (data.byteLength !== record.size) {
      throw new DgfValidationError('hash-mismatch', `The size of ${record.path} does not match the manifest.`);
    }
    const hash = sha256Hex(data);
    if (hash !== record.sha256) {
      throw new DgfValidationError('hash-mismatch', `The integrity check failed for ${record.path}.`);
    }
    totalSize += data.byteLength;
    if (totalSize > MAX_PACKAGE_BYTES) {
      throw new DgfValidationError('too-large', 'The package is larger than the 4 GiB limit.');
    }
    return { path: record.path, data, sha256: hash, kind: record.kind };
  });
  if (totalSize !== manifest.totalSize) {
    throw new DgfValidationError('bad-manifest', 'The manifest total size does not match the package contents.');
  }
  let saveSnapshot: unknown | null = null;
  const saveBytes = entries[saveEntry];
  if (saveBytes) {
    try {
      saveSnapshot = JSON.parse(strFromU8(saveBytes));
    } catch {
      throw new DgfValidationError('save-invalid', 'The embedded save data is not valid JSON.');
    }
  }
  let backups: unknown | null = null;
  const backupBytes = entries[backupsEntry];
  if (backupBytes) {
    try {
      backups = JSON.parse(strFromU8(backupBytes));
    } catch {
      throw new DgfValidationError('save-invalid', 'The embedded save backups are not valid JSON.');
    }
  }
  return {
    manifest,
    files,
    saveSnapshot,
    backups,
    packageHash: sha256Hex(bytes),
    byteLength: bytes.byteLength,
  };
}
