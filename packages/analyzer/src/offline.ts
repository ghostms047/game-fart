import type {
  ExternalService,
  OfflineAssessment,
  OfflineCheck,
  OfflineClass,
  OfflineStatus,
  ResourceNode,
  StorageUsage,
} from '@game-fart/shared';

export interface OfflineInputs {
  /** True when the entry document could be read. */
  rootReadable: boolean;
  resources: readonly ResourceNode[];
  externalServices: readonly ExternalService[];
  storage: StorageUsage;
  /** Lower-cased JavaScript and HTML samples used for runtime API hints. */
  texts: readonly string[];
  /** True when a controlled browser observation phase ran. */
  deep: boolean;
}

/** True when a script clearly opens a WebSocket. */
export function usesWebSocket(texts: readonly string[]): boolean {
  return texts.some((text) => /new\s+websocket\s*\(|wss?:\/\//i.test(text));
}

/** True when a script talks to a remote leaderboard or save service. */
export function usesRemoteGameApi(resources: readonly ResourceNode[]): boolean {
  return resources.some((resource) => resource.domain === 'game-api' && resource.browserObserved === true);
}

function coreMissing(resources: readonly ResourceNode[]): ResourceNode[] {
  return resources.filter(
    (resource) =>
      ['html', 'javascript', 'css', 'wasm'].includes(resource.kind) && !resource.downloadable,
  );
}

/**
 * Turn the resource graph into a clear offline verdict with reasons. This is a
 * statement about what was observed, not a promise that an unknown game runs.
 */
export function assessOffline(input: OfflineInputs): OfflineAssessment {
  const checks: OfflineCheck[] = [];
  const reasons: string[] = [];
  const resources = input.resources;
  const missingCore = coreMissing(resources);
  const missingOther = resources.filter(
    (resource) => !resource.downloadable && !missingCore.includes(resource),
  );
  const analytics = input.externalServices.filter((service) => service.class === 'analytics');
  const tracking = input.externalServices.filter((service) => service.class === 'tracking' || service.class === 'ad');
  const auth = input.externalServices.filter((service) => service.class === 'authentication');
  const multiplayer = input.externalServices.filter((service) => service.class === 'multiplayer');
  const websocket = usesWebSocket(input.texts);
  const remoteApi = usesRemoteGameApi(resources);
  const externalAssets = resources.filter((resource) => resource.availability === 'external-available');
  const unknownResources = resources.filter((resource) => resource.availability === 'unknown');

  checks.push({
    check: 'Game assets discovered',
    ok: resources.length > 0,
    detail: `${resources.length} resource${resources.length === 1 ? '' : 's'} in the graph.`,
  });
  checks.push({
    check: 'All assets downloadable',
    ok: missingCore.length === 0 && missingOther.length === 0,
    detail:
      missingCore.length + missingOther.length === 0
        ? 'Every discovered resource can be downloaded.'
        : `${missingCore.length + missingOther.length} resource${missingCore.length + missingOther.length === 1 ? ' is' : 's are'} not downloadable.`,
  });
  if (input.storage.localStorage) checks.push({ check: 'Storage', ok: true, detail: 'LocalStorage detected.' });
  if (input.storage.indexedDb) checks.push({ check: 'Storage', ok: true, detail: 'IndexedDB detected.' });
  if (input.storage.cacheStorage) checks.push({ check: 'Storage', ok: true, detail: 'Cache Storage detected.' });
  if (input.storage.cookies) checks.push({ check: 'Storage', ok: true, detail: 'Cookies detected.' });
  if (input.storage.serviceWorker) {
    checks.push({ check: 'Service worker', ok: true, detail: 'A service worker script was found.' });
  }
  if (externalAssets.length > 0) {
    checks.push({
      check: 'External assets',
      ok: true,
      detail: `${externalAssets.length} asset${externalAssets.length === 1 ? '' : 's'} come from another host; they are included when they can be packaged.`,
    });
  }
  if (remoteApi) {
    checks.push({ check: 'Remote API', ok: false, detail: 'The game contacts a game API at runtime.' });
    reasons.push('! The game contacts a remote game API. Live data will not answer offline.');
  }
  if (analytics.length > 0) {
    checks.push({ check: 'Analytics', ok: false, detail: 'Analytics endpoint detected.' });
    reasons.push('! An analytics endpoint was detected. Game Fart does not package it.');
  }
  if (tracking.length > 0) {
    checks.push({ check: 'Ads or tracking', ok: false, detail: 'Ad or tracking endpoint detected.' });
    reasons.push('! An ad or tracking endpoint was detected. Game Fart does not package it.');
  }
  if (auth.length > 0) {
    checks.push({ check: 'Authentication', ok: false, detail: 'Authentication endpoint detected.' });
    reasons.push('! The game uses an authentication endpoint. Account-gated content stays unavailable.');
  }
  if (multiplayer.length > 0) {
    checks.push({ check: 'Multiplayer', ok: false, detail: 'Multiplayer service detected.' });
    reasons.push('! Multiplayer needs a live server and will not work offline.');
  }
  if (websocket) {
    checks.push({ check: 'WebSocket', ok: false, detail: 'WebSocket use detected.' });
    reasons.push('! The game opens WebSocket connections. Those need a live server.');
  }
  if (unknownResources.length > 0) {
    checks.push({
      check: 'Unverified resources',
      ok: false,
      detail: `${unknownResources.length} resource${unknownResources.length === 1 ? '' : 's'} could not be checked.`,
    });
    reasons.push(`? ${unknownResources.length} resource${unknownResources.length === 1 ? '' : 's'} could not be checked.`);
  }

  let status: OfflineClass;
  if (!input.rootReadable) {
    status = 'UNKNOWN';
    reasons.push('! The game entry page could not be read.');
  } else if (missingCore.length > 0) {
    status = 'ONLINE_REQUIRED';
    reasons.push('! Required HTML, CSS, JavaScript or WebAssembly files cannot be downloaded.');
    if (missingCore.some((resource) => resource.availability === 'restricted')) {
      reasons.push('! Some files need access rights that Game Fart will not bypass.');
    }
  } else if (auth.length > 0) {
    status = 'ONLINE_REQUIRED';
  } else {
    const limitations =
      missingOther.length > 0 ||
      analytics.length > 0 ||
      tracking.length > 0 ||
      multiplayer.length > 0 ||
      websocket ||
      remoteApi ||
      unknownResources.length > 0;
    if (limitations) {
      status = 'OFFLINE_WITH_LIMITATIONS';
      if (missingOther.length > 0) {
        reasons.push(`! ${missingOther.length} non-core resource${missingOther.length === 1 ? '' : 's'} cannot be downloaded.`);
      }
    } else if (externalAssets.length > 0 || input.deep) {
      status = 'OFFLINE_LIKELY';
    } else {
      status = 'OFFLINE_READY';
      reasons.unshift('+ All discovered assets can be packaged.');
    }
  }

  if (status === 'OFFLINE_READY' || status === 'OFFLINE_LIKELY') {
    if (!reasons.some((reason) => reason.startsWith('+'))) reasons.unshift('+ All discovered assets can be packaged.');
    if (input.storage.localStorage || input.storage.indexedDb) {
      reasons.push('+ Game progress uses browser storage, so Game Fart saves can capture it.');
    }
    if (input.deep) reasons.push('+ A controlled browser observation phase ran.');
  }

  return { status, legacyStatus: toLegacyStatus(status), reasons: [...new Set(reasons)], checks };
}

export function toLegacyStatus(status: OfflineClass): OfflineStatus {
  switch (status) {
    case 'OFFLINE_READY':
    case 'OFFLINE_LIKELY':
      return 'offline-ready';
    case 'OFFLINE_WITH_LIMITATIONS':
      return 'partial';
    case 'ONLINE_REQUIRED':
      return 'not-compatible';
    default:
      return 'unknown';
  }
}

export function offlineLabel(status: OfflineClass): string {
  switch (status) {
    case 'OFFLINE_READY':
      return 'Ready';
    case 'OFFLINE_LIKELY':
      return 'Likely';
    case 'OFFLINE_WITH_LIMITATIONS':
      return 'With limitations';
    case 'ONLINE_REQUIRED':
      return 'Online required';
    default:
      return 'Unknown';
  }
}
