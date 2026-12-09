import { normalizePackagePath } from '@game-fart/shared';

function sanitizeSegment(segment: string): string {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // Keep the raw segment when it is not valid percent encoding.
  }
  const cleaned = decoded.replace(/[^A-Za-z0-9._@-]+/g, '_').replace(/^\.+$/, '_');
  return cleaned.length > 0 ? cleaned.slice(0, 120) : '_';
}

/**
 * Map absolute URLs to safe paths inside the package. The entry document always
 * becomes index.html, same-origin files keep their relative layout and other
 * hosts go below external/<host>/.
 */
export function createPathAllocator(baseUrl: string): (url: string, isEntry?: boolean) => string {
  const base = new URL(baseUrl);
  const baseDir = base.pathname.endsWith('/') ? base.pathname : base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1);
  const used = new Map<string, string>();

  return (rawUrl: string, isEntry = false): string => {
    if (isEntry) {
      if (!used.has('index.html')) used.set('index.html', rawUrl);
      return 'index.html';
    }
    let path: string;
    try {
      const url = new URL(rawUrl);
      const segments = url.pathname.split('/').filter(Boolean).map(sanitizeSegment);
      if (url.origin === base.origin) {
        const relative = url.pathname.startsWith(baseDir) ? url.pathname.slice(baseDir.length) : null;
        if (relative !== null && relative.length > 0) {
          path = relative.split('/').filter(Boolean).map(sanitizeSegment).join('/');
        } else if (relative === '') {
          path = 'index.html';
        } else {
          path = `_root/${segments.join('/')}`;
        }
      } else {
        path = `external/${sanitizeSegment(url.hostname)}/${segments.join('/')}`;
      }
      if (!path || path.endsWith('/')) path = `${path}index.html`;
      if (!/\.[A-Za-z0-9]{1,8}$/.test(path)) path = `${path}.bin`;
    } catch {
      path = `invalid/${sanitizeSegment(rawUrl)}.bin`;
    }

    let candidate = normalizePackagePath(path) ?? `file-${used.size}.bin`;
    const existing = used.get(candidate);
    if (existing && existing !== rawUrl) {
      const dot = candidate.lastIndexOf('.');
      const stem = dot > 0 ? candidate.slice(0, dot) : candidate;
      const ext = dot > 0 ? candidate.slice(dot) : '';
      let counter = 2;
      while (used.has(`${stem}~${counter}${ext}`)) counter += 1;
      candidate = `${stem}~${counter}${ext}`;
    }
    used.set(candidate, rawUrl);
    return candidate;
  };
}

/** Relative URL from one package file to another, both POSIX paths. */
export function relativePackagePath(fromFile: string, toFile: string): string {
  const fromParts = fromFile.split('/').slice(0, -1);
  const toParts = toFile.split('/');
  let common = 0;
  while (common < fromParts.length && common < toParts.length - 1 && fromParts[common] === toParts[common]) {
    common += 1;
  }
  const up = fromParts.length - common;
  const down = toParts.slice(common).join('/');
  const prefix = up > 0 ? '../'.repeat(up) : './';
  return `${prefix}${down}`;
}
