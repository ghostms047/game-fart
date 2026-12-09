/**
 * Code in this file runs inside the page, not in the extension. The function
 * passed to chrome.scripting.executeScript must be self-contained: it cannot use
 * imports or outer variables. It only reads page state.
 */

export interface InspectedFrame {
  url: string;
  parentUrl?: string;
  title?: string;
  readable: boolean;
}

export interface PageInspection {
  iframes: InspectedFrame[];
  storage: {
    localStorage: boolean;
    indexedDb: boolean;
    cacheStorage: boolean;
    cookies: boolean;
    serviceWorker: boolean;
  };
  hasCanvas: boolean;
  title: string;
}

/** Runs in the page. Reads iframes, storage use and canvas presence. */
export async function inspectPageInTab(): Promise<PageInspection> {
  const result: PageInspection = {
    iframes: [],
    storage: {
      localStorage: false,
      indexedDb: false,
      cacheStorage: false,
      cookies: false,
      serviceWorker: false,
    },
    hasCanvas: document.querySelector('canvas') !== null,
    title: document.title,
  };

  const scanDocument = (doc: Document, parentUrl: string | undefined, depth: number): void => {
    const frames = Array.from(doc.querySelectorAll('iframe, embed, object'));
    for (const frame of frames) {
      const element = frame as HTMLIFrameElement & { data?: string };
      const raw = element.src || element.data || '';
      if (!raw) continue;
      let url = '';
      try {
        url = new URL(raw, doc.baseURI).toString();
      } catch {
        continue;
      }
      if (!/^https?:/i.test(url)) continue;
      let readable = false;
      let childDoc: Document | null = null;
      try {
        childDoc = element.contentDocument;
        readable = childDoc !== null;
      } catch {
        readable = false;
      }
      result.iframes.push({
        url,
        ...(parentUrl ? { parentUrl } : {}),
        ...(element.title ? { title: element.title } : {}),
        readable,
      });
      if (childDoc && depth < 5) scanDocument(childDoc, url, depth + 1);
    }
  };
  scanDocument(document, undefined, 0);

  try {
    result.storage.localStorage = window.localStorage.length > 0;
  } catch {
    result.storage.localStorage = false;
  }
  try {
    result.storage.cookies = document.cookie.length > 0;
  } catch {
    result.storage.cookies = false;
  }
  try {
    const names = await indexedDB.databases();
    result.storage.indexedDb = names.some((database) => Boolean(database.name));
  } catch {
    result.storage.indexedDb = false;
  }
  try {
    const cacheNames = await caches.keys();
    result.storage.cacheStorage = cacheNames.length > 0;
  } catch {
    result.storage.cacheStorage = false;
  }
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    result.storage.serviceWorker = registrations.length > 0;
  } catch {
    result.storage.serviceWorker = false;
  }
  // A worker registration is a strong hint even when no scope is active yet.
  if (!result.storage.serviceWorker) {
    try {
      const controlled = navigator.serviceWorker.controller !== null;
      result.storage.serviceWorker = controlled;
    } catch {
      // Ignore: the API is not available in this context.
    }
  }
  return result;
}
