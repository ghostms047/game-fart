import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { assertGameId, isValidGameId } from '@game-fart/shared';

const execFileAsync = promisify(execFile);

export class ShortcutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShortcutError';
  }
}

export interface ShortcutTarget {
  /** Full path of GameFart.exe. */
  executablePath: string;
  /** Game id; the shortcut passes --launch-game <id>. */
  gameId: string;
  /** Display name, used for the .lnk file name and description. */
  gameName: string;
  /** Optional .ico file to use as the shortcut icon. */
  iconPath?: string;
  /** Folder that holds the shortcuts. */
  shortcutsDir: string;
}

export interface BuiltShortcut {
  shortcutPath: string;
  arguments: string;
  targetPath: string;
  workingDirectory: string;
  description: string;
  iconLocation?: string;
}

function cleanDisplayName(name: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : 'Game';
}

function psQuote(value: string): string {
  if (/[\r\n]/.test(value)) throw new ShortcutError('A shortcut value contains a line break.');
  return `'${value.replace(/'/g, "''")}'`;
}

/** The only command line a shortcut may pass to Game Fart. */
export function buildLauncherArguments(gameId: string): string {
  assertGameId(gameId);
  return `--launch-game ${gameId}`;
}

function describeTarget(target: ShortcutTarget): BuiltShortcut {
  const gameId = assertGameId(target.gameId);
  if (!path.isAbsolute(target.executablePath)) {
    throw new ShortcutError('The Game Fart executable path must be absolute.');
  }
  if (!path.isAbsolute(target.shortcutsDir)) {
    throw new ShortcutError('The shortcuts folder must be absolute.');
  }
  const gameName = cleanDisplayName(target.gameName);
  const iconLocation = target.iconPath && path.isAbsolute(target.iconPath) ? `${target.iconPath},0` : undefined;
  return {
    shortcutPath: path.join(target.shortcutsDir, `${gameName}.lnk`),
    arguments: buildLauncherArguments(gameId),
    targetPath: target.executablePath,
    workingDirectory: path.dirname(target.executablePath),
    description: `Launch ${gameName} with Game Fart`,
    ...(iconLocation ? { iconLocation } : {}),
  };
}

export function buildCreateShortcutScript(target: ShortcutTarget): BuiltShortcut {
  return describeTarget(target);
}

/** Script for WScript.Shell. All values are quoted with single quotes. */
export function buildCreateShortcutPowerShell(target: ShortcutTarget): string {
  const built = describeTarget(target);
  const lines = [
    '$ErrorActionPreference = "Stop"',
    '$shell = New-Object -ComObject WScript.Shell',
    `$shortcut = $shell.CreateShortcut(${psQuote(built.shortcutPath)})`,
    `$shortcut.TargetPath = ${psQuote(built.targetPath)}`,
    `$shortcut.Arguments = ${psQuote(built.arguments)}`,
    `$shortcut.WorkingDirectory = ${psQuote(built.workingDirectory)}`,
    `$shortcut.Description = ${psQuote(built.description)}`,
  ];
  if (built.iconLocation) lines.push(`$shortcut.IconLocation = ${psQuote(built.iconLocation)}`);
  lines.push('$shortcut.Save()', 'Write-Output "OK"');
  return lines.join('\n');
}

export function buildRemoveShortcutPowerShell(shortcutPath: string): string {
  if (!path.isAbsolute(shortcutPath) || !shortcutPath.toLowerCase().endsWith('.lnk')) {
    throw new ShortcutError('The shortcut path must be an absolute .lnk path.');
  }
  return `if (Test-Path -LiteralPath ${psQuote(shortcutPath)}) { Remove-Item -LiteralPath ${psQuote(shortcutPath)} -Force }\nWrite-Output "OK"`;
}

async function runPowerShell(script: string): Promise<string> {
  if (process.platform !== 'win32') {
    throw new ShortcutError('Windows shortcuts (.lnk) can only be created on Windows.');
  }
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 20000 },
    );
    return stdout;
  } catch (error) {
    throw new ShortcutError(`Windows could not update the shortcut: ${(error as Error).message}`);
  }
}

/**
 * Creates, repairs and removes real Windows .lnk shortcuts. A shortcut always
 * starts GameFart.exe with a validated game id, never a game file.
 */
export class WindowsShortcutManager {
  constructor(private readonly executablePath: string) {}

  get available(): boolean {
    return process.platform === 'win32';
  }

  shortcutPath(shortcutsDir: string, gameName: string): string {
    return path.join(shortcutsDir, `${cleanDisplayName(gameName)}.lnk`);
  }

  async create(target: ShortcutTarget): Promise<string> {
    const built = describeTarget(target);
    if (!this.available) throw new ShortcutError('Windows shortcuts (.lnk) can only be created on Windows.');
    await fs.mkdir(target.shortcutsDir, { recursive: true });
    await runPowerShell(buildCreateShortcutPowerShell({ ...target, executablePath: this.executablePath }));
    return built.shortcutPath;
  }

  /** Recreate a shortcut in place. This also repairs a moved Game Fart folder. */
  async repair(target: ShortcutTarget): Promise<string> {
    return this.create({ ...target, executablePath: this.executablePath });
  }

  async remove(shortcutPath: string): Promise<void> {
    if (!this.available) return;
    await runPowerShell(buildRemoveShortcutPowerShell(shortcutPath));
  }

  async list(shortcutsDir: string): Promise<string[]> {
    try {
      const entries = await fs.readdir(shortcutsDir);
      return entries.filter((entry) => entry.toLowerCase().endsWith('.lnk')).map((entry) => path.join(shortcutsDir, entry));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  async exists(shortcutPath: string): Promise<boolean> {
    try {
      await fs.access(shortcutPath);
      return true;
    } catch {
      return false;
    }
  }
}

/** Parse a launch id from an argv style command line, safe against injection. */
export function readLaunchId(argv: readonly string[]): string | null {
  const index = argv.indexOf('--launch-game');
  if (index < 0) return null;
  const value = argv[index + 1];
  return value && isValidGameId(value) ? value : null;
}
