import type { IframeCandidate } from '@game-fart/shared';
import { classifyUrl } from './domains.js';
import { hostOf } from './url.js';

export interface FrameRecord {
  url: string;
  parentUrl: string | null;
  depth: number;
  /** Structural score from the HTML scanner. */
  score: number;
  title?: string;
  readable: boolean;
  reason: string;
}

/** Frames from ad or tracking hosts are never game candidates. */
export function isExcludedFrame(url: string): boolean {
  const classification = classifyUrl(url);
  return classification.class === 'ad' || classification.class === 'tracking' || classification.class === 'analytics';
}

/**
 * Build the iframe hierarchy. A record is a root when its parent is not another
 * recorded frame, so a page can have several top level frames.
 */
export function buildFrameTree(records: readonly FrameRecord[]): IframeCandidate[] {
  const known = new Set(records.map((record) => record.url));
  const byParent = new Map<string, FrameRecord[]>();
  for (const record of records) {
    const key = record.parentUrl ?? '';
    if (!record.parentUrl || !known.has(record.parentUrl)) continue;
    const list = byParent.get(key) ?? [];
    list.push(record);
    byParent.set(key, list);
  }

  const toNode = (record: FrameRecord): IframeCandidate => ({
    url: record.url,
    origin: originOf(record.url),
    depth: record.depth,
    score: record.score,
    readable: record.readable,
    selected: false,
    reason: record.reason,
    ...(record.title ? { title: record.title } : {}),
    children: (byParent.get(record.url) ?? []).map(toNode),
  });

  const roots = records.filter((record) => !record.parentUrl || !known.has(record.parentUrl));
  const tree = roots.map(toNode);
  const included = new Set(flatten(tree).map((node) => node.url));
  for (const record of records) {
    if (included.has(record.url)) continue;
    tree.push(toNode(record));
  }
  return tree;
}

function flatten(nodes: readonly IframeCandidate[]): IframeCandidate[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return hostOf(url);
  }
}

/** Mark the chosen frame and its ancestors as selected. */
export function markSelected(tree: IframeCandidate[], selectedUrl: string): IframeCandidate[] {
  const visit = (nodes: IframeCandidate[]): boolean => {
    let found = false;
    for (const node of nodes) {
      const childFound = visit(node.children);
      if (node.url === selectedUrl || childFound) {
        node.selected = true;
        found = true;
      }
    }
    return found;
  };
  visit(tree);
  return tree;
}
