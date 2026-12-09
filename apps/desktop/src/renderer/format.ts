export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** index;
  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return `Today ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatPlayTime(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return `${hours}h ${minutes}m`;
}

export function offlineLabel(status: string): { text: string; tone: 'ok' | 'warn' | 'bad' | 'unknown' } {
  switch (status) {
    case 'offline-ready':
      return { text: 'Offline ready', tone: 'ok' };
    case 'partial':
      return { text: 'Partial offline', tone: 'warn' };
    case 'not-compatible':
      return { text: 'Not offline compatible', tone: 'bad' };
    default:
      return { text: 'Offline status unknown', tone: 'unknown' };
  }
}

export function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return 'unknown';
  const diff = Math.max(0, Date.now() - then);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function normalizeChord(chord: string): string {
  return chord
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('+');
}

const MODIFIERS = new Set(['Ctrl', 'Alt', 'Shift', 'Meta']);

export interface ChordStep {
  modifiers: Set<string>;
  key: string;
}

/**
 * Split "Ctrl+Z+X" into two steps: Ctrl+Z, then X. A trailing single chord such
 * as "Ctrl+Shift+P" becomes one step. Returns null when the text is not valid.
 */
export function parseChordSteps(chord: string): ChordStep[] | null {
  const trimmed = chord.trim();
  if (trimmed.length === 0 || /(^\+|\+$|\+\+)/.test(trimmed)) return null;
  const parts = normalizeChord(trimmed).split('+').filter(Boolean);
  if (parts.length === 0) return null;
  const steps: ChordStep[] = [];
  let modifiers = new Set<string>();
  for (const part of parts) {
    if (MODIFIERS.has(part)) {
      modifiers.add(part);
      continue;
    }
    if (!/^[A-Za-z0-9]$|^(F[1-9]|F1[0-2]|Space|Enter|Tab|Escape|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown)$/.test(part)) {
      return null;
    }
    steps.push({ modifiers, key: part.length === 1 ? part.toUpperCase() : part });
    modifiers = new Set();
  }
  if (modifiers.size > 0) return null;
  return steps.length > 0 ? steps : null;
}

function keyName(event: KeyboardEvent): string {
  return event.key.length === 1 ? event.key.toUpperCase() : event.key;
}

export function matchesChordStep(event: KeyboardEvent, step: ChordStep): boolean {
  if (keyName(event) !== step.key) return false;
  if (event.ctrlKey !== step.modifiers.has('Ctrl')) return false;
  if (event.altKey !== step.modifiers.has('Alt')) return false;
  if (event.metaKey !== step.modifiers.has('Meta')) return false;
  if (step.modifiers.has('Shift') && !event.shiftKey) return false;
  return true;
}

/** True when the sequence contains a step without modifiers and would eat typing. */
export function chordConflictsWithTyping(steps: ChordStep[]): boolean {
  return steps.some((step) => step.modifiers.size === 0);
}

/** Chord text for a single key press, used by the Settings recorder. */
export function chordFromEvent(event: KeyboardEvent): string | null {
  const key = keyName(event);
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Meta');
  if (parts.length === 0) return null;
  parts.push(key);
  return parts.join('+');
}
