import path from 'node:path';
import type { GameRecord } from '@game-fart/shared';
import { WindowsShortcutManager, ShortcutError } from '@game-fart/shortcut-manager';
import type { LibraryLayout } from './paths.js';
import type { AppDatabase } from './db.js';
import type { Logger } from './logger.js';

export class ShortcutService {
  private readonly manager: WindowsShortcutManager;

  constructor(
    private readonly deps: {
      layout: LibraryLayout;
      db: AppDatabase;
      executablePath: string;
      logger: Logger;
      onChanged?: () => void;
    },
  ) {
    this.manager = new WindowsShortcutManager(deps.executablePath);
  }

  get available(): boolean {
    return this.manager.available;
  }

  private target(game: GameRecord) {
    const icon = this.iconFor(game);
    return {
      executablePath: this.deps.executablePath,
      gameId: game.id,
      gameName: game.name,
      shortcutsDir: this.deps.layout.shortcuts,
      ...(icon ? { iconPath: icon } : {}),
    };
  }

  private iconFor(game: GameRecord): string | null {
    if (!game.thumbnail) return null;
    if (!/\.ico$/i.test(game.thumbnail)) {
      // Windows accepts .ico for shortcuts. Other formats are left to the app icon.
      return null;
    }
    const full = path.join(game.path, game.thumbnail);
    return full;
  }

  async enable(game: GameRecord): Promise<string> {
    if (!this.available) {
      throw new ShortcutError('Windows shortcuts (.lnk) can only be created on Windows. Favorites still work on this platform.');
    }
    await this.deps.db.flush();
    const shortcutPath = await this.manager.create(this.target(game));
    this.deps.db.setShortcut(game.id, shortcutPath);
    await this.deps.db.flush();
    this.deps.logger.info('shortcut.created', { gameId: game.id, shortcutPath });
    this.deps.onChanged?.();
    return shortcutPath;
  }

  async disable(game: GameRecord): Promise<void> {
    if (game.shortcutPath) {
      try {
        await this.manager.remove(game.shortcutPath);
      } catch (error) {
        this.deps.logger.warn('shortcut.remove-failed', { gameId: game.id, message: (error as Error).message });
      }
    }
    this.deps.db.setShortcut(game.id, null);
    await this.deps.db.flush();
    this.deps.logger.info('shortcut.removed', { gameId: game.id });
    this.deps.onChanged?.();
  }

  async removeForGame(game: GameRecord): Promise<void> {
    await this.disable(game);
  }

  /** Recreate every shortcut, for example after the library folder moved. */
  async repairAll(): Promise<{ repaired: number; failed: string[] }> {
    const games = this.deps.db.listGames().filter((game) => game.favorite || game.shortcutPath);
    if (!this.available) {
      this.deps.logger.warn('shortcut.repair-unsupported', { games: games.length });
      return { repaired: 0, failed: games.map((game) => `${game.name}: Windows shortcuts are not available on this platform.`) };
    }
    let repaired = 0;
    const failed: string[] = [];
    for (const game of games) {
      try {
        const shortcutPath = await this.manager.repair(this.target(game));
        this.deps.db.setShortcut(game.id, shortcutPath);
        repaired += 1;
      } catch (error) {
        failed.push(`${game.name}: ${(error as Error).message}`);
      }
    }
    await this.deps.db.flush();
    this.deps.logger.info('shortcut.repair', { repaired, failed: failed.length });
    this.deps.onChanged?.();
    return { repaired, failed };
  }

  /** Remove .lnk files whose game no longer exists. */
  async pruneOrphans(): Promise<number> {
    const games = this.deps.db.listGames();
    const expected = new Set(games.map((game) => path.basename(this.manager.shortcutPath(this.deps.layout.shortcuts, game.name)).toLowerCase()));
    let removed = 0;
    for (const shortcut of await this.manager.list(this.deps.layout.shortcuts)) {
      if (!expected.has(path.basename(shortcut).toLowerCase())) {
        try {
          await this.manager.remove(shortcut);
          removed += 1;
        } catch {
          // Ignore files that cannot be removed.
        }
      }
    }
    return removed;
  }
}
