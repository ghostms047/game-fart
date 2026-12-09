import { GAME_ID_PATTERN } from './types.js';

export type ValidationIssue = { field: string; message: string };

export class ValidationError extends Error {
  readonly issues: ValidationIssue[];
  constructor(message: string, issues: ValidationIssue[] = []) {
    super(message);
    this.name = 'ValidationError';
    this.issues = issues;
  }
}

export function isValidGameId(value: unknown): value is string {
  return typeof value === 'string' && GAME_ID_PATTERN.test(value);
}

export function assertGameId(value: unknown, field = 'gameId'): string {
  if (!isValidGameId(value)) {
    throw new ValidationError(`${field} is not a valid game id.`);
  }
  return value;
}

/** Make a filesystem/URL friendly id out of untrusted text. */
export function slugify(input: string, fallback = 'game'): string {
  const slug = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  const candidate = slug.length >= 2 ? slug : fallback;
  return isValidGameId(candidate) ? candidate : `${candidate}-x`.replace(/^[^a-z0-9]+/, '');
}

export function createGameId(name: string, existing: ReadonlySet<string> = new Set()): string {
  const base = slugify(name);
  if (!existing.has(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base}-${i}`.slice(0, 64);
    if (!existing.has(candidate)) return candidate;
  }
  return `${base.slice(0, 40)}-${Date.now().toString(36)}`;
}

/**
 * Normalize an untrusted package path. Returns null when the path is absolute,
 * contains a traversal segment, a drive letter or a NUL byte.
 */
export function normalizePackagePath(input: string): string | null {
  if (typeof input !== 'string') return null;
  if (input.length === 0 || input.length > 1024) return null;
  if (input.includes('\0') || input.includes('\\')) return null;
  if (/^[a-zA-Z]:/.test(input)) return null;
  if (input.startsWith('/')) return null;
  const parts = input.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') return null;
    if (/^[a-zA-Z]:/.test(part)) return null;
    out.push(part);
  }
  if (out.length === 0) return null;
  return out.join('/');
}

/** True when `child` resolves inside `parent` (both must be absolute). */
export function isPathInside(parent: string, child: string): boolean {
  const normalizedParent = parent.replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedChild = child.replace(/\\/g, '/');
  return normalizedChild === normalizedParent || normalizedChild.startsWith(`${normalizedParent}/`);
}

/** Shortcut arguments are validated with the strict game id format. */
export function parseLaunchGameArgs(argv: readonly string[]): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--launch-game') {
      const value = argv[i + 1];
      return typeof value === 'string' && isValidGameId(value) ? value : null;
    }
    if (typeof arg === 'string' && arg.startsWith('--launch-game=')) {
      const value = arg.slice('--launch-game='.length);
      return isValidGameId(value) ? value : null;
    }
  }
  return null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
