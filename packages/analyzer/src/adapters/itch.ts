import type { AnalyzerAdapter } from './types.js';

/**
 * Optional itch.io adapter. It does not bypass any access control: it only
 * recognises itch.io's HTML5 embed frame and its page title so the generic
 * analyzer picks the right document first.
 */
export const itchAdapter: AnalyzerAdapter = {
  name: 'itch',
  matches: ({ pageUrl }) => /(^|\.)itch\.io$/i.test(new URL(pageUrl).hostname),
  boostIframe: (url) => {
    try {
      const host = new URL(url).hostname;
      if (/itch\.zone$/i.test(host)) return 6;
      if (/(^|\.)itch\.io$/i.test(host)) return 2;
    } catch {
      return 0;
    }
    return 0;
  },
  extractName: ({ pageTitle }) => {
    const cleaned = pageTitle.replace(/\s+by\s+.*$/i, '').replace(/\s*[-|]\s*itch\.io.*$/i, '').trim();
    return cleaned.length > 0 ? cleaned : null;
  },
  warnings: ({ pageHtml, pageUrl }) => {
    const notes: string[] = [];
    const download = findDownloadLink(pageHtml, pageUrl);
    if (download) {
      notes.push(
        `This page offers a downloadable build (${download}). When you legitimately have that ZIP, import it in Game Fart: it is more reliable than a reconstructed build.`,
      );
    } else {
      notes.push(
        'If the creator offers a downloadable HTML5 ZIP on this page, use that package: it is more reliable than a reconstructed build.',
      );
    }
    notes.push('itch.io downloads that need an account or payment stay unavailable. Game Fart does not bypass that check.');
    return notes;
  },
};

/** Find a likely download link without assuming one specific page layout. */
export function findDownloadLink(html: string, pageUrl: string): string | null {
  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(anchorPattern)) {
    const attributes = match[1] ?? '';
    const text = (match[2] ?? '').replace(/<[^>]+>/g, ' ').toLowerCase();
    const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attributes);
    if (!hrefMatch?.[1]) continue;
    const className = /\bclass\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1]?.toLowerCase() ?? '';
    const looksLikeDownload =
      /download/.test(text) || /download/.test(className) || /\/download\b/.test(hrefMatch[1]) || /\.zip(\?|$)/i.test(hrefMatch[1]);
    if (!looksLikeDownload) continue;
    try {
      return new URL(hrefMatch[1], pageUrl).toString();
    } catch {
      continue;
    }
  }
  return null;
}

export const gameJoltAdapter: AnalyzerAdapter = {
  name: 'gamejolt',
  matches: ({ pageUrl }) => /(^|\.)gamejolt\.com$/i.test(new URL(pageUrl).hostname),
  boostIframe: (url) => (/gamejolt\.com|gamejolt\.net/i.test(url) ? 3 : 0),
};
