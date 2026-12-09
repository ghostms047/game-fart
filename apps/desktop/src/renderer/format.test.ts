import { describe, expect, it } from 'vitest';
import { chordConflictsWithTyping, chordFromEvent, matchesChordStep, parseChordSteps } from './format.js';

function keyEvent(key: string, modifiers: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}): KeyboardEvent {
  return {
    key,
    ctrlKey: modifiers.ctrlKey ?? false,
    altKey: modifiers.altKey ?? false,
    shiftKey: modifiers.shiftKey ?? false,
    metaKey: modifiers.metaKey ?? false,
  } as KeyboardEvent;
}

describe('private games chord', () => {
  it('parses a sequence into steps', () => {
    const steps = parseChordSteps('Ctrl+Z+X');
    expect(steps).toHaveLength(2);
    expect([...steps![0]!.modifiers]).toEqual(['Ctrl']);
    expect(steps![0]!.key).toBe('Z');
    expect([...steps![1]!.modifiers]).toEqual([]);
    expect(steps![1]!.key).toBe('X');
  });

  it('parses a single chord', () => {
    const steps = parseChordSteps('Ctrl+Shift+P');
    expect(steps).toHaveLength(1);
    expect([...steps![0]!.modifiers].sort()).toEqual(['Ctrl', 'Shift']);
    expect(steps![0]!.key).toBe('P');
  });

  it('rejects invalid chords', () => {
    expect(parseChordSteps('')).toBeNull();
    expect(parseChordSteps('Ctrl')).toBeNull();
    expect(parseChordSteps('Ctrl+')).toBeNull();
    expect(parseChordSteps('Ctrl++X')).toBeNull();
    expect(parseChordSteps('Hyper+Z')).toBeNull();
  });

  it('matches modifier and key exactly', () => {
    const steps = parseChordSteps('Ctrl+Z+X')!;
    expect(matchesChordStep(keyEvent('z', { ctrlKey: true }), steps[0]!)).toBe(true);
    expect(matchesChordStep(keyEvent('z'), steps[0]!)).toBe(false);
    expect(matchesChordStep(keyEvent('x', { ctrlKey: true }), steps[1]!)).toBe(false);
    expect(matchesChordStep(keyEvent('X'), steps[1]!)).toBe(true);
  });

  it('flags sequences that would eat typing', () => {
    expect(chordConflictsWithTyping(parseChordSteps('Ctrl+Z+X')!)).toBe(true);
    expect(chordConflictsWithTyping(parseChordSteps('Ctrl+Shift+P')!)).toBe(false);
  });

  it('builds chord text from a key event', () => {
    expect(chordFromEvent(keyEvent('p', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+P');
    expect(chordFromEvent(keyEvent('Control', { ctrlKey: true }))).toBeNull();
    expect(chordFromEvent(keyEvent('a'))).toBeNull();
  });
});
