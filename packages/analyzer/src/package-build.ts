import type { AnalysisResult } from '@game-fart/shared';
import { MAX_FILE_BYTES, MAX_PACKAGE_BYTES, MAX_PACKAGE_FILES, normalizePackagePath } from '@game-fart/shared';
import type { DgfInputFile } from '@game-fart/package-format';
import { AnalysisError } from './types.js';
import { scanCss } from './scanner.js';
import { relativePackagePath } from './paths.js';

export const OFFLINE_SHIM_FILE = 'gamefart-offline-shim.js';

export interface PackageBuildResult {
  files: DgfInputFile[];
  entryPoint: string;
  missing: string[];
  rewrittenCount: number;
}

const HTML_ATTRIBUTE_PATTERN = /(\s(?:src|href|poster|data)\s*=\s*)(["'])([^"']+)\2/gi;

function mapUrl(raw: string, fromUrl: string, urlToPath: Map<string, string>, fromPath: string): string | null {
  try {
    const absolute = new URL(raw.trim(), fromUrl);
    absolute.hash = '';
    const target = urlToPath.get(absolute.toString());
    if (!target) return null;
    return relativePackagePath(fromPath, target);
  } catch {
    return null;
  }
}

/** Rewrite HTML references that Game Fart packaged, so the copy loads offline. */
export function rewriteHtml(
  html: string,
  documentUrl: string,
  documentPath: string,
  urlToPath: Map<string, string>,
): { html: string; rewritten: number } {
  let rewritten = 0;
  // A <base> tag would send packaged relative references back to the network.
  let output = html.replace(/<base\b[^>]*>/gi, '');
  output = output.replace(HTML_ATTRIBUTE_PATTERN, (match, prefix: string, quote: string, value: string) => {
    const mapped = mapUrl(value, documentUrl, urlToPath, documentPath);
    if (!mapped) return match;
    rewritten += 1;
    return `${prefix}${quote}${mapped}${quote}`;
  });

  // srcset lists
  output = output.replace(/(\ssrcset\s*=\s*)(["'])([^"']+)\2/gi, (match, prefix: string, quote: string, value: string) => {
    let changed = false;
    const next = value
      .split(',')
      .map((candidate: string) => {
        const parts = candidate.trim().split(/\s+/);
        const raw = parts[0];
        if (!raw) return candidate;
        const mapped = mapUrl(raw, documentUrl, urlToPath, documentPath);
        if (mapped) {
          changed = true;
          return [mapped, ...parts.slice(1)].join(' ');
        }
        return candidate.trim();
      })
      .join(', ');
    if (!changed) return match;
    rewritten += 1;
    return `${prefix}${quote}${next}${quote}`;
  });

  // inline style attributes and <style> blocks
  output = output.replace(/(\sstyle\s*=\s*)(["'])([^"']*)\2/gi, (match, prefix: string, quote: string, value: string) => {
    const next = rewriteCss(value, documentUrl, documentPath, urlToPath).css;
    if (next === value) return match;
    rewritten += 1;
    return `${prefix}${quote}${next}${quote}`;
  });
  output = output.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (match, open: string, css: string, close: string) => {
    const next = rewriteCss(css, documentUrl, documentPath, urlToPath).css;
    if (next === css) return match;
    rewritten += 1;
    return `${open}${next}${close}`;
  });
  return { html: output, rewritten };
}

/** Rewrite url() and @import references in a stylesheet. */
export function rewriteCss(
  css: string,
  styleUrl: string,
  stylePath: string,
  urlToPath: Map<string, string>,
): { css: string; rewritten: number } {
  let rewritten = 0;
  const replaceUrl = (raw: string): string | null => {
    const mapped = mapUrl(raw, styleUrl, urlToPath, stylePath);
    if (mapped) rewritten += 1;
    return mapped;
  };
  let output = css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*))\s*\)/gi, (match, a?: string, b?: string, c?: string) => {
    const raw = a ?? b ?? c ?? '';
    const mapped = replaceUrl(raw.trim());
    return mapped ? `url("${mapped}")` : match;
  });
  output = output.replace(/(@import\s+)(["'])([^"']+)\2/gi, (match, prefix: string, quote: string, raw: string) => {
    const mapped = replaceUrl(raw);
    return mapped ? `${prefix}${quote}${mapped}${quote}` : match;
  });
  return { css: output, rewritten };
}

/**
 * A small runtime shim: JavaScript that builds absolute URLs keeps working when
 * the URL is in the packaged map. It only patches fetch, XMLHttpRequest, workers
 * and service worker registration. It grants no new permissions.
 */
export function buildOfflineShim(urlToPath: Map<string, string>, entryPath: string): string {
  const map: Record<string, string> = {};
  for (const [url, path] of urlToPath) {
    if (path === entryPath) continue;
    map[url] = relativePackagePath(entryPath, path);
  }
  return `/* Game Fart offline shim. Generated file, do not edit. */
(function () {
  var PACKAGE_MAP = ${JSON.stringify(map)};
  try { window.__GAMEFART_OFFLINE_MAP__ = PACKAGE_MAP; } catch (e) {}
  function absolutize(input) {
    try { return new URL(String(input), document.baseURI).toString(); } catch (e) { return null; }
  }
  function remap(input) {
    var abs = absolutize(input);
    if (abs && Object.prototype.hasOwnProperty.call(PACKAGE_MAP, abs)) return PACKAGE_MAP[abs];
    return input;
  }
  var originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function (input, init) {
      if (typeof input === 'string') input = remap(input);
      else if (input && input.url && typeof Request !== 'undefined') {
        var mapped = remap(input.url);
        if (mapped !== input.url) input = new Request(mapped, input);
      }
      return originalFetch.call(this, input, init);
    };
  }
  var originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var args = Array.prototype.slice.call(arguments);
    args[1] = remap(url);
    return originalOpen.apply(this, args);
  };
  function patchWorker(name) {
    var Original = window[name];
    if (typeof Original !== 'function') return;
    window[name] = function (url, options) {
      return new Original(remap(url), options);
    };
    window[name].prototype = Original.prototype;
  }
  patchWorker('Worker');
  patchWorker('SharedWorker');
  var serviceWorker = navigator.serviceWorker;
  if (serviceWorker && typeof serviceWorker.register === 'function') {
    var originalRegister = serviceWorker.register.bind(serviceWorker);
    serviceWorker.register = function (url, options) {
      try { return originalRegister(remap(url), options); } catch (e) { return originalRegister(url, options); }
    };
  }
})();
`;
}

/**
 * An import map lets packaged ES modules that import absolute or CDN URLs find
 * the local copy. Only URLs that were downloaded are mapped.
 */
export function buildImportMap(urlToPath: Map<string, string>, entryPath: string): Record<string, string> | null {
  const imports: Record<string, string> = {};
  for (const [url, path] of urlToPath) {
    if (path === entryPath) continue;
    if (!/\.m?js(\?|$)/i.test(url)) continue;
    imports[url] = relativePackagePath(entryPath, path);
  }
  return Object.keys(imports).length > 0 ? imports : null;
}

/**
 * Validate the file list before a package is written. Returns a list of
 * problems; an empty list means the package can be created safely.
 */
export function validatePackageFiles(files: readonly DgfInputFile[], entryPoint: string): string[] {
  const issues: string[] = [];
  if (files.length === 0) issues.push('The package has no files.');
  if (files.length > MAX_PACKAGE_FILES) issues.push(`The package has more than ${MAX_PACKAGE_FILES} files.`);
  const entry = normalizePackagePath(entryPoint);
  if (!entry || !entry.toLowerCase().endsWith('.html')) {
    issues.push('The entry point is not a safe HTML path.');
  }
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    const normalized = normalizePackagePath(file.path);
    if (!normalized) {
      issues.push(`Unsafe package path: ${file.path}`);
      continue;
    }
    if (normalized !== file.path) issues.push(`Path is not normalized: ${file.path}`);
    if (seen.has(normalized)) issues.push(`Duplicate package path: ${normalized}`);
    seen.add(normalized);
    if (file.data.byteLength > MAX_FILE_BYTES) issues.push(`File is larger than the per-file limit: ${normalized}`);
    total += file.data.byteLength;
  }
  if (total > MAX_PACKAGE_BYTES) issues.push('The package is larger than the 4 GiB limit.');
  if (entry && !seen.has(entry)) issues.push(`The entry point "${entry}" is not in the package.`);
  if (issues.length > 0) return issues;
  return [];
}

/** Throw when the file list is not safe to package. */
export function assertPackageFiles(files: readonly DgfInputFile[], entryPoint: string): void {
  const issues = validatePackageFiles(files, entryPoint);
  if (issues.length > 0) {
    throw new AnalysisError('package-invalid', `The package failed validation: ${issues.join(' ')}`);
  }
}

/**
 * Build the final file list for a DGF package: rewrite markup, add the shim and
 * keep only resources that were downloaded successfully.
 */
export function buildPackageFiles(analysis: AnalysisResult, contents: Map<string, Uint8Array>): PackageBuildResult {
  const urlToPath = new Map<string, string>();
  for (const resource of analysis.resources) {
    if (resource.downloadable) urlToPath.set(resource.url, resource.path);
  }
  const files: DgfInputFile[] = [];
  const missing: string[] = [];
  let rewrittenCount = 0;

  for (const resource of analysis.resources) {
    const data = contents.get(resource.url);
    if (!data || !resource.downloadable) {
      if (!resource.downloadable) missing.push(resource.url);
      continue;
    }
    if (resource.kind === 'html') {
      const text = new TextDecoder('utf-8').decode(data);
      const rewritten = rewriteHtml(text, resource.url, resource.path, urlToPath);
      rewrittenCount += rewritten.rewritten;
      files.push({
        path: resource.path,
        data: new TextEncoder().encode(rewritten.html),
        kind: 'html',
        sourceUrl: resource.url,
      });
    } else if (resource.kind === 'css') {
      const text = new TextDecoder('utf-8').decode(data);
      const rewritten = rewriteCss(text, resource.url, resource.path, urlToPath);
      rewrittenCount += rewritten.rewritten;
      files.push({
        path: resource.path,
        data: new TextEncoder().encode(rewritten.css),
        kind: 'css',
        sourceUrl: resource.url,
      });
    } else {
      files.push({ path: resource.path, data, kind: resource.kind, sourceUrl: resource.url });
    }
  }

  const needsShim = files.some((file) => file.kind === 'html');
  if (needsShim) {
    const shimPath = OFFLINE_SHIM_FILE;
    const shim = buildOfflineShim(urlToPath, analysis.entryPoint);
    files.push({ path: shimPath, data: new TextEncoder().encode(shim), kind: 'javascript' });
    const entry = files.find((file) => file.path === analysis.entryPoint);
    if (entry && entry.kind === 'html') {
      const shimUrl = relativePackagePath(analysis.entryPoint, shimPath);
      const importMap = buildImportMap(urlToPath, analysis.entryPoint);
      const importMapTag = importMap
        ? `<script type="importmap">${JSON.stringify({ imports: importMap }).replace(/</g, '\\u003c')}</script>`
        : '';
      const html = new TextDecoder('utf-8').decode(entry.data);
      const injection = `${importMapTag}<script src="${shimUrl}"></script>`;
      entry.data = new TextEncoder().encode(
        /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${injection}</head>`) : `${injection}${html}`,
      );
    }
  }

  // CSS may point at files that could not be downloaded. Report them.
  for (const file of files) {
    if (file.kind !== 'css') continue;
    const text = new TextDecoder('utf-8').decode(file.data);
    for (const ref of scanCss(text, file.sourceUrl ?? analysis.baseUrl)) {
      if (!urlToPath.has(ref.url) && !missing.includes(ref.url)) missing.push(ref.url);
    }
  }

  return { files, entryPoint: analysis.entryPoint, missing, rewrittenCount };
}
