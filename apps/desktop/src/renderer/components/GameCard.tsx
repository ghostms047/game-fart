import { useEffect, useRef, useState } from 'react';
import type { GameRecord } from '../../shared/api.js';
import { api, assetUrl } from '../api.js';
import { formatBytes, formatDate, offlineLabel } from '../format.js';

export interface GameCardProps {
  game: GameRecord;
  onPlay: () => void;
  onSaves: () => void;
  onMore: () => void;
  onRefresh: () => void;
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export function GameCard({ game, onPlay, onSaves, onMore, onRefresh, notify }: GameCardProps): JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const offline = offlineLabel(game.offlineStatus);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [menuOpen]);

  const run = async (action: () => Promise<unknown>, success?: string): Promise<void> => {
    setBusy(true);
    try {
      await action();
      if (success) notify('info', success);
      onRefresh();
      setMenuOpen(false);
    } catch (error) {
      notify('error', (error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={`game-card ${game.hidden ? 'is-hidden' : ''}`}>
      <div className="thumb">
        {game.thumbnail ? (
          <img src={assetUrl(game.id, game.thumbnail)} alt="" loading="lazy" />
        ) : (
          <div className="thumb-placeholder" aria-hidden="true">
            <span>{game.name.slice(0, 1).toUpperCase()}</span>
          </div>
        )}
        {game.favorite ? <span className="badge-favorite" title="Favorite">★</span> : null}
        {game.hidden ? <span className="badge-hidden">Hidden</span> : null}
      </div>
      <div className="card-body">
        <div className="card-title" title={game.name}>
          {game.name}
        </div>
        <div className="card-meta">
          HTML5 • {formatBytes(game.size)} {game.genre ? `• ${game.genre}` : ''}
        </div>
        <div className="card-status">
          <span className={`status ${offline.tone}`}>{offline.text}</span>
          <span className="muted">
            {game.saveCount > 0 ? `${game.saveCount} save${game.saveCount === 1 ? '' : 's'}` : 'No saves'}
          </span>
        </div>
        <div className="card-meta muted">Last played: {formatDate(game.lastPlayedAt)}</div>
        <div className="card-actions">
          <button type="button" className="btn primary" onClick={onPlay} disabled={busy}>
            Play
          </button>
          <button type="button" className="btn" onClick={onSaves} disabled={busy}>
            Saves
          </button>
          <div className="more" ref={menuRef}>
            <button type="button" className="btn icon" aria-label={`More options for ${game.name}`} onClick={() => setMenuOpen((open) => !open)}>
              ⋯
            </button>
            {menuOpen ? (
              <div className="menu" role="menu">
                <button type="button" onClick={onMore}>
                  Details
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void run(
                      () => api.setFavorite(game.id, !game.favorite),
                      game.favorite ? 'Removed from favorites.' : 'Added to favorites.',
                    )
                  }
                >
                  {game.favorite ? 'Remove favorite' : 'Mark favorite'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => api.setShortcut(game.id, !game.shortcutPath),
                      game.shortcutPath ? 'Shortcut removed.' : 'Shortcut created on the desktop.',
                    )
                  }
                >
                  {game.shortcutPath ? 'Remove desktop shortcut' : 'Create desktop shortcut'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void run(() => api.setHidden(game.id, !game.hidden), game.hidden ? 'Game is visible again.' : 'Game moved to Private Games.')
                  }
                >
                  {game.hidden ? 'Show in library' : 'Hide in Private Games'}
                </button>
                <button type="button" onClick={() => void api.showItemInFolder(game.path)}>
                  Show game files
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    if (!window.confirm(`Uninstall ${game.name}? Saves and backups for this game are deleted too.`)) return;
                    void run(() => api.removeGame(game.id), `${game.name} was uninstalled.`);
                  }}
                >
                  Uninstall
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  );
}
