import type { StorageUsage } from '@game-fart/shared';

interface StorageRule {
  field: keyof Omit<StorageUsage, 'evidence'>;
  pattern: RegExp;
  evidence: string;
}

const RULES: StorageRule[] = [
  { field: 'localStorage', pattern: /localstorage\s*[.[]/, evidence: 'localStorage access' },
  { field: 'indexedDb', pattern: /indexeddb|idbfactory/, evidence: 'IndexedDB access' },
  { field: 'cacheStorage', pattern: /caches\s*\.|cachestorage/, evidence: 'Cache Storage access' },
  { field: 'cookies', pattern: /document\.cookie|cookieStore/, evidence: 'Cookie access' },
  { field: 'serviceWorker', pattern: /serviceworker/, evidence: 'Service worker registration' },
];

/**
 * Detect storage APIs from static text and from live page inspection. The
 * result tells the save system which mechanisms can hold progress.
 */
export function detectStorage(texts: readonly string[], runtime?: Partial<StorageUsage>): StorageUsage {
  const usage: StorageUsage = {
    localStorage: runtime?.localStorage === true,
    indexedDb: runtime?.indexedDb === true,
    cacheStorage: runtime?.cacheStorage === true,
    cookies: runtime?.cookies === true,
    serviceWorker: runtime?.serviceWorker === true,
    evidence: [],
  };
  const haystack = texts.join('\n').toLowerCase();
  for (const rule of RULES) {
    if (usage[rule.field]) {
      usage.evidence.push(`${rule.evidence} (seen in the live page)`);
      continue;
    }
    if (rule.pattern.test(haystack)) {
      usage[rule.field] = true;
      usage.evidence.push(rule.evidence);
    }
  }
  return usage;
}
