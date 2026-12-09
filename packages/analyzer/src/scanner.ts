import type { ResourceKind } from '@game-fart/shared';
import { guessKindFromPath } from '@game-fart/package-format';
import type { ExtractedReference } from './types.js';
import { normalizeUrl } from './url.js';

function toUrl(reference: string, base: string): string | null {
  const trimmed = reference.trim();
  if (!trimmed) return null;
  if (/^(data|blob|javascript|mailto|tel|about|chrome-extension|gamefart):/i.test(trimmed)) return null;
  return normalizeUrl(trimmed, base);
}

function kindFor(url: string, fallback: ResourceKind = 'other'): ResourceKind {
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    // Keep the raw value when the URL cannot be parsed.
  }
  const guessed = guessKindFromPath(pathname);
  return guessed === 'other' ? fallback : guessed;
}

function decodeAttribute(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&#38;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

const ATTRIBUTE_PATTERN = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

function attributesOf(tagBody: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  let match: RegExpExecArray | null;
  ATTRIBUTE_PATTERN.lastIndex = 0;
  while ((match = ATTRIBUTE_PATTERN.exec(tagBody)) !== null) {
    const name = match[1]!.toLowerCase();
    const value = match[3] ?? match[4] ?? match[5] ?? '';
    if (!(name in attributes)) attributes[name] = decodeAttribute(value);
  }
  return attributes;
}

const CSS_URL_PATTERN = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*))\s*\)/gi;
const CSS_IMPORT_PATTERN = /@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)')/gi;

export interface HtmlFrame {
  url: string;
  score: number;
  label: string;
  title?: string;
  /** How the frame is embedded. */
  element: 'iframe' | 'embed' | 'object';
}

export interface HtmlScanResult {
  references: ExtractedReference[];
  /** Every embeddable document candidate, best first. */
  iframes: HtmlFrame[];
  title: string;
  baseUrl: string | null;
  /** True when the document has a canvas element. */
  hasCanvas: boolean;
  /** Inline script contents that may hold asset URLs. */
  inlineScripts: string[];
}

/** Score an iframe for "this looks like the game" without site specific rules. */
function scoreIframe(attributes: Record<string, string>, url: string, pageUrl: string): number {
  let score = 0;
  const text = `${attributes['id'] ?? ''} ${attributes['class'] ?? ''} ${attributes['name'] ?? ''} ${attributes['title'] ?? ''}`.toLowerCase();
  if (/game|play|canvas|embed|player/.test(text)) score += 4;
  if (/ads?|banner|promo|social|tracker|analytics|comment|chat|discuss/.test(text)) score -= 5;
  if (attributes['width'] && Number.parseInt(attributes['width'], 10) >= 320) score += 1;
  if (attributes['height'] && Number.parseInt(attributes['height'], 10) >= 240) score += 1;
  if (attributes['allowfullscreen'] !== undefined) score += 1;
  try {
    const target = new URL(url);
    const page = new URL(pageUrl);
    if (target.hostname === page.hostname) score += 2;
    if (/itch\.zone$/.test(target.hostname)) score += 3;
    if (/\/(embed|game|html|play|index\.html)\b/i.test(target.pathname)) score += 2;
    if (target.hostname !== page.hostname) score += 1;
  } catch {
    score -= 1;
  }
  return score;
}

/** Find resource references and embeddable documents in an HTML document. */
export function scanHtml(html: string, documentUrl: string): HtmlScanResult {
  const references: ExtractedReference[] = [];
  const iframes: HtmlScanResult['iframes'] = [];
  let title = '';
  let baseUrl: string | null = null;
  let hasCanvas = false;

  const baseTag = /<base\b([^>]*)>/i.exec(html);
  if (baseTag) {
    const attrs = attributesOf(baseTag[1]!);
    if (attrs['href']) {
      const resolved = toUrl(attrs['href'], documentUrl);
      if (resolved) baseUrl = resolved;
    }
  }
  const effectiveBase = baseUrl ?? documentUrl;

  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (titleTag) title = decodeAttribute(titleTag[1]!.replace(/\s+/g, ' ').trim());

  const add = (raw: string | undefined, fallback: ResourceKind) => {
    if (!raw) return;
    const url = toUrl(raw, effectiveBase);
    if (!url) return;
    references.push({ url, kind: kindFor(url, fallback) });
  };

  const addFrame = (raw: string | undefined, attrs: Record<string, string>, element: HtmlFrame['element']) => {
    if (!raw) return;
    const url = toUrl(raw, effectiveBase);
    if (!url) return;
    const base = scoreIframe(attrs, url, documentUrl);
    const score = element === 'iframe' ? base : base - 1;
    const titleValue = attrs['title'] ?? attrs['name'] ?? '';
    iframes.push({
      url,
      score,
      label: attrs['id'] ?? attrs['class'] ?? attrs['name'] ?? '',
      ...(titleValue ? { title: titleValue } : {}),
      element,
    });
  };

  const tagPattern = /<([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*)>/g;
  let tag: RegExpExecArray | null;
  while ((tag = tagPattern.exec(html)) !== null) {
    const name = tag[1]!.toLowerCase();
    const attrs = attributesOf(tag[2]!);
    switch (name) {
      case 'script':
        add(attrs['src'], 'javascript');
        break;
      case 'link': {
        const rel = (attrs['rel'] ?? '').toLowerCase();
        if (rel.includes('stylesheet')) add(attrs['href'], 'css');
        else if (rel.includes('icon') || rel.includes('apple-touch-icon')) add(attrs['href'], 'image');
        else if (rel.includes('modulepreload') || rel.includes('preload') || rel.includes('prefetch')) {
          const as = (attrs['as'] ?? '').toLowerCase();
          const kind: ResourceKind =
            as === 'script' ? 'javascript' : as === 'style' ? 'css' : as === 'font' ? 'font' : as === 'image' ? 'image' : as === 'fetch' ? 'json' : 'other';
          if (kind !== 'other') add(attrs['href'], kind);
        }
        break;
      }
      case 'img':
        add(attrs['src'], 'image');
        add(attrs['data-src'], 'image');
        add(attrs['data-original'], 'image');
        if (attrs['srcset']) {
          for (const candidate of attrs['srcset'].split(',')) {
            add(candidate.trim().split(/\s+/)[0], 'image');
          }
        }
        break;
      case 'source':
        add(attrs['src'], 'video');
        add(attrs['data-src'], 'video');
        if (attrs['srcset']) {
          for (const candidate of attrs['srcset'].split(',')) add(candidate.trim().split(/\s+/)[0], 'image');
        }
        break;
      case 'video':
        add(attrs['src'], 'video');
        add(attrs['poster'], 'image');
        break;
      case 'audio':
        add(attrs['src'], 'audio');
        break;
      case 'track':
        add(attrs['src'], 'data');
        break;
      case 'input':
        if ((attrs['type'] ?? '').toLowerCase() === 'image') add(attrs['src'], 'image');
        break;
      case 'object':
        addFrame(attrs['data'], attrs, 'object');
        add(attrs['data'], 'other');
        break;
      case 'embed':
        addFrame(attrs['src'], attrs, 'embed');
        add(attrs['src'], 'other');
        break;
      case 'iframe':
        addFrame(attrs['src'], attrs, 'iframe');
        break;
      case 'canvas':
        hasCanvas = true;
        if (attrs['style']) scanInlineCss(attrs['style'], effectiveBase, references);
        break;
      case 'body':
      case 'div':
      case 'section':
        if (attrs['style']) scanInlineCss(attrs['style'], effectiveBase, references);
        break;
      case 'meta': {
        const property = (attrs['property'] ?? attrs['name'] ?? '').toLowerCase();
        if (property === 'og:image' || property === 'twitter:image') add(attrs['content'], 'image');
        if (property === 'og:video' || property === 'twitter:player:stream') add(attrs['content'], 'video');
        break;
      }
      default:
        if (attrs['style']) scanInlineCss(attrs['style'], effectiveBase, references);
        break;
    }
  }

  const styleBlocks = html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi);
  for (const block of styleBlocks) scanCss(block[1] ?? '', effectiveBase, references);

  const inlineScripts: string[] = [];
  const scriptBlocks = html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi);
  for (const block of scriptBlocks) {
    const attrs = attributesOf(block[1]!);
    if (attrs['src']) continue;
    const code = block[2] ?? '';
    if (code.trim().length === 0) continue;
    inlineScripts.push(code);
    for (const reference of scanJavaScript(code, effectiveBase)) references.push(reference);
  }

  iframes.sort((a, b) => b.score - a.score);
  return { references, iframes, title, baseUrl, hasCanvas, inlineScripts };
}

function scanInlineCss(css: string, base: string, out: ExtractedReference[]): void {
  scanCss(css, base, out);
}

/** Find url() and @import references in CSS. */
export function scanCss(css: string, styleUrl: string, out: ExtractedReference[] = []): ExtractedReference[] {
  const add = (raw: string | undefined) => {
    if (!raw) return;
    const url = toUrl(raw, styleUrl);
    if (!url) return;
    if (out.some((ref) => ref.url === url)) return;
    out.push({ url, kind: kindFor(url, 'other') });
  };
  let match: RegExpExecArray | null;
  // @import first, so the stylesheet reference keeps the css kind.
  CSS_IMPORT_PATTERN.lastIndex = 0;
  while ((match = CSS_IMPORT_PATTERN.exec(css)) !== null) {
    const raw = match[1] ?? match[2];
    if (!raw) continue;
    const url = toUrl(raw, styleUrl);
    if (url && !out.some((ref) => ref.url === url && ref.kind === 'css')) out.push({ url, kind: 'css' });
  }
  CSS_URL_PATTERN.lastIndex = 0;
  while ((match = CSS_URL_PATTERN.exec(css)) !== null) add(match[1] ?? match[2] ?? match[3]);
  return out;
}

const JS_EXTENSION_PATTERN =
  /(?:^|["'`(=\s,])((?:\.{0,2}\/)?[A-Za-z0-9_@~%+=&.,:/-]+\.(?:html|js|mjs|css|json|png|jpe?g|gif|webp|svg|avif|ico|mp3|ogg|wav|m4a|aac|mp4|webm|ogv|woff2?|ttf|otf|wasm|bin|dat|atlas|glb|gltf|tmx|xml|csv|txt|pck|unityweb|unity3d|bundle|asset|assets|resS))(?=["'`?#),\s])/gi;

/** Static and factory based module loading. */
const JS_IMPORT_PATTERN =
  /(?:\bimport\s*(?:\(\s*)?|\bimportScripts\s*\(\s*|\bfrom\s*|\bnew\s+URL\s*\(\s*|\bnew\s+(?:Shared)?Worker\s*\(\s*|\bserviceWorker\s*\.\s*register\s*\(\s*|\.\s*register\s*\(\s*)["'`]([^"'`\n]+)["'`]/g;

/** Network calls that usually need a server or load an asset at runtime. */
const JS_NETWORK_PATTERN =
  /(?:\bfetch\s*\(\s*|\.open\s*\(\s*["'`][A-Za-z]+["'`]\s*,\s*|\.load(?:Buffer|Texture|Image|Audio)?\s*\(\s*)["'`]([^"'`\n]+)["'`]/g;

/** WebAssembly fetches are always package candidates. */
const JS_WASM_PATTERN = /WebAssembly\s*\.\s*(?:instantiate|instantiateStreaming|compile|compileStreaming)\s*\(/g;

/**
 * Heuristic JavaScript scan. Static imports and asset-looking string literals
 * are found. URLs built from pieces at runtime are left to the runtime
 * observation phase; game code is never executed here.
 */
export function scanJavaScript(script: string, scriptUrl: string): ExtractedReference[] {
  const out: ExtractedReference[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined, fallback: ResourceKind) => {
    if (!raw) return;
    const url = toUrl(raw, scriptUrl);
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, kind: kindFor(url, fallback) });
  };

  const importsAreModules = JS_IMPORT_PATTERN.test(script);
  JS_IMPORT_PATTERN.lastIndex = 0;
  if (importsAreModules) {
    for (const match of script.matchAll(JS_IMPORT_PATTERN)) {
      const specifier = (match[1] ?? '').trim();
      if (!specifier || specifier.startsWith('node:')) continue;
      // Bare package specifiers (for example "react") have no site URL.
      if (!/^(?:\.{0,2}\/|https?:|data:|\/)/i.test(specifier)) continue;
      add(specifier, 'other');
    }
  }

  for (const match of script.matchAll(JS_EXTENSION_PATTERN)) {
    add(match[1], 'other');
  }
  for (const match of script.matchAll(JS_NETWORK_PATTERN)) {
    add(match[1], 'other');
  }
  // A WebAssembly call almost always follows a wasm fetch with a string URL.
  if (JS_WASM_PATTERN.test(script)) {
    for (const match of script.matchAll(/([\w./@-]+\.wasm)/gi)) add(match[1], 'wasm');
  }
  return out;
}

/** True when a script registers a service worker. */
export function findServiceWorkerScripts(text: string, documentUrl: string): string[] {
  const out: string[] = [];
  const pattern = /serviceWorker\s*\.\s*register\s*\(\s*["'`]([^"'`\n]+)["'`]/g;
  for (const match of text.matchAll(pattern)) {
    const url = toUrl(match[1] ?? '', documentUrl);
    if (url) out.push(url);
  }
  return out;
}
