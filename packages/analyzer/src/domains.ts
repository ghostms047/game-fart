import type { DomainClass, DomainClassification, ExternalService } from '@game-fart/shared';
import { hostOf } from './url.js';

interface DomainRule {
  class: DomainClass;
  hosts: RegExp[];
  paths?: RegExp[];
  reason: string;
}

/**
 * Host and path heuristics. These only classify what the site already asks for;
 * they never add requests, bypass a check or rewrite a game.
 */
const RULES: DomainRule[] = [
  {
    class: 'analytics',
    hosts: [
      /(^|\.)google-analytics\.com$/,
      /(^|\.)googletagmanager\.com$/,
      /(^|\.)analytics\.google\.com$/,
      /(^|\.)segment\.(io|com)$/,
      /(^|\.)mixpanel\.com$/,
      /(^|\.)amplitude\.com$/,
      /(^|\.)hotjar\.(com|io)$/,
      /(^|\.)posthog\.com$/,
      /(^|\.)plausible\.io$/,
      /(^|\.)matomo\.cloud$/,
      /(^|\.)sentry\.io$/,
      /(^|\.)bugsnag\.com$/,
      /(^|\.)newrelic\.com$/,
    ],
    reason: 'Analytics or error reporting endpoint. It is not part of the game.',
  },
  {
    class: 'ad',
    hosts: [
      /(^|\.)doubleclick\.net$/,
      /(^|\.)googlesyndication\.com$/,
      /(^|\.)adservice\.google\./,
      /(^|\.)adsystem\.com$/,
      /(^|\.)adnxs\.com$/,
      /(^|\.)taboola\.com$/,
      /(^|\.)outbrain\.com$/,
      /(^|\.)criteo\.(com|net)$/,
    ],
    reason: 'Advertisement host. Ads cannot work offline and are not packaged.',
  },
  {
    class: 'tracking',
    hosts: [
      /(^|\.)facebook\.(com|net)$/,
      /(^|\.)connect\.facebook\.net$/,
      /(^|\.)bat\.bing\.com$/,
      /(^|\.)analytics\.twitter\.com$/,
      /(^|\.)tiktok\.com$/,
      /(^|\.)branch\.io$/,
      /(^|\.)appsflyer\.com$/,
    ],
    paths: [/\/tr(\?|$)/, /\/pixel/, /\/collect(\?|$)/],
    reason: 'Tracking pixel or attribution endpoint. It is not packaged.',
  },
  {
    class: 'authentication',
    hosts: [
      /(^|\.)auth0\.com$/,
      /(^|\.)okta\.com$/,
      /(^|\.)accounts\.google\.com$/,
      /(^|\.)login\.microsoftonline\.com$/,
      /(^|\.)facebook\.com$/,
      /(^|\.)discord\.com$/,
      /(^|\.)steamcommunity\.com$/,
      /(^|\.)steampowered\.com$/,
      /(^|\.)oauth\./,
    ],
    paths: [/\/oauth2?\//i, /\/login(\/|$)/i, /\/auth(\/|$)/i, /\/signin(\/|$)/i, /\/token(\/|$)/i],
    reason: 'Authentication endpoint. Game Fart does not package account or login flows.',
  },
  {
    class: 'multiplayer',
    hosts: [
      /(^|\.)pusher\.com$/,
      /(^|\.)pusherapp\.com$/,
      /(^|\.)socket\.io$/,
      /(^|\.)colyseus\.io$/,
      /(^|\.)nakama\.io$/,
      /(^|\.)photonengine\.(com|io)$/,
      /(^|\.)playfabapi\.com$/,
      /(^|\.)supabase\.co$/,
      /(^|\.)firebaseio\.com$/,
      /(^|\.)firestore\.googleapis\.com$/,
    ],
    paths: [/^wss?:\/\//i, /\/realtime\//i, /\/multiplayer\//i, /\/matchmak/i],
    reason: 'Multiplayer or realtime service. It needs a live server and is not packaged.',
  },
];

const GAME_API_PATHS = [/\/api\//i, /\/leaderboard/i, /\/scores?\b/i, /\/highscores?\b/i, /\/save(store)?\b/i, /\/progress\b/i];

/** True when Game Fart must not queue this URL for packaging. */
export function isExcludedClass(domainClass: DomainClass): boolean {
  return (
    domainClass === 'analytics' ||
    domainClass === 'ad' ||
    domainClass === 'tracking' ||
    domainClass === 'authentication' ||
    domainClass === 'multiplayer'
  );
}

export function classifyUrl(url: string): DomainClassification {
  const host = hostOf(url);
  let pathname = '';
  try {
    const parsed = new URL(url);
    pathname = `${parsed.hostname}${parsed.pathname}`;
  } catch {
    pathname = url;
  }
  for (const rule of RULES) {
    const hostMatch = rule.hosts.some((pattern) => pattern.test(host));
    const pathMatch = rule.paths?.some((pattern) => pattern.test(pathname)) ?? false;
    if (hostMatch || pathMatch) {
      return {
        host,
        class: rule.class,
        packageable: !isExcludedClass(rule.class),
        reason: rule.reason,
      };
    }
  }
  if (GAME_API_PATHS.some((pattern) => pattern.test(pathname))) {
    return {
      host,
      class: 'game-api',
      packageable: true,
      reason: 'Game API call. It may answer with live data, so offline behavior is limited.',
    };
  }
  if (!host) {
    return { host: '', class: 'unknown', packageable: false, reason: 'The URL host cannot be read.' };
  }
  return { host, class: 'game-asset', packageable: true, reason: 'Game asset host.' };
}

/** Group excluded hosts into the external service list for the UI. */
export function collectExternalServices(urls: readonly string[]): ExternalService[] {
  const services = new Map<string, ExternalService>();
  for (const url of urls) {
    const classification = classifyUrl(url);
    if (classification.packageable || classification.class === 'unknown') continue;
    const key = `${classification.class}:${classification.host}`;
    const existing = services.get(key);
    if (existing) {
      if (!existing.urls.includes(url) && existing.urls.length < 5) existing.urls.push(url);
      continue;
    }
    services.set(key, {
      host: classification.host,
      class: classification.class,
      reason: classification.reason,
      urls: [url],
    });
  }
  return [...services.values()];
}
