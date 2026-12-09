import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCreateShortcutPowerShell,
  buildCreateShortcutScript,
  buildLauncherArguments,
  buildRemoveShortcutPowerShell,
  readLaunchId,
} from '../src/windows.js';

// path.resolve keeps the tests platform neutral; the logic is the same on Windows.
const base = {
  executablePath: path.resolve('/apps/Game Fart/GameFart.exe'),
  shortcutsDir: path.resolve('/users/player/Game Fart/shortcuts'),
  gameName: 'Drift Hunters',
};

describe('shortcut arguments', () => {
  it('builds a validated launcher argument', () => {
    expect(buildLauncherArguments('drift-hunters')).toBe('--launch-game drift-hunters');
  });

  it('rejects unsafe game ids', () => {
    for (const id of ['../../evil', 'a; rm -rf /', 'x', 'UPPER', 'has space', 'a'.repeat(80), '']) {
      expect(() => buildLauncherArguments(id)).toThrow();
    }
  });

  it('reads only a validated launch id from argv', () => {
    expect(readLaunchId(['GameFart.exe', '--launch-game', 'drift-hunters'])).toBe('drift-hunters');
    expect(readLaunchId(['--launch-game', '../evil'])).toBeNull();
    expect(readLaunchId(['--launch-game'])).toBeNull();
  });
});

describe('shortcut script', () => {
  it('targets GameFart.exe with the game id, not a game file', () => {
    const built = buildCreateShortcutScript({ ...base, gameId: 'drift-hunters' });
    expect(built.targetPath).toBe(base.executablePath);
    expect(built.arguments).toBe('--launch-game drift-hunters');
    expect(built.shortcutPath).toBe(path.join(base.shortcutsDir, 'Drift Hunters.lnk'));
    expect(built.workingDirectory).toBe(path.dirname(base.executablePath));
  });

  it('escapes quotes in the display name and description', () => {
    const script = buildCreateShortcutPowerShell({ ...base, gameName: "Bob's 'Game'", gameId: 'bobs-game' });
    expect(script).toContain("Bob''s ''Game''.lnk'");
    expect(script).toContain('WScript.Shell');
    expect(script).toContain('$shortcut.Save()');
  });

  it('refuses relative paths and cleans line breaks in names', () => {
    expect(() => buildCreateShortcutScript({ ...base, gameId: 'ok-game', executablePath: 'GameFart.exe' })).toThrow(/absolute/);
    const built = buildCreateShortcutScript({ ...base, gameId: 'ok-game', gameName: 'bad\nname' });
    expect(built.shortcutPath.endsWith('bad name.lnk')).toBe(true);
  });

  it('removes only absolute .lnk paths', () => {
    expect(buildRemoveShortcutPowerShell(path.resolve('/games/Test.lnk'))).toContain('Remove-Item');
    expect(() => buildRemoveShortcutPowerShell('Test.lnk')).toThrow();
    expect(() => buildRemoveShortcutPowerShell(path.resolve('/games/Test.exe'))).toThrow();
  });
});
