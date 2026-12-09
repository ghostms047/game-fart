import { useMemo, useState } from 'react';
import type { GameRecord } from '../../shared/api.js';
import { api, assetUrl } from '../api.js';
import { formatBytes } from '../format.js';

export function PrivatePage(props: {
  games: GameRecord[];
  onRefresh: () => void;
  onOpenDetail: (game: GameRecord, tab?: 'overview' | 'saves') => void;
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
  onClose: () => void;
}): JSX.Element {
  const [search, setSearch] = useState('');
  const games = useMemo(
    () => props.games.filter((game) => game.name.toLowerCase().includes(search.trim().toLowerCase())),
    [props.games, search],
  );

  const play = async (game: GameRecord): Promise<void> => {
    try {
      await api.launchGame(game.id);
    } catch (error) {
      props.notify('error', (error as Error).message);
    }
  };

  return (
    <section className="page private-page">
      <header className="page-header">
        <div>
          <h1>Private Games</h1>
          <p className="muted">Hidden games stay fully installed. Hiding is a view setting, not encryption.</p>
        </div>
        <button type="button" className="btn" onClick={props.onClose}>
          Lock panel
        </button>
      </header>
      <input
        type="search"
        className="input"
        placeholder="Search private games"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        aria-label="Search private games"
      />
      {games.length === 0 ? (
        <div className="empty">
          <h2>No private games</h2>
          <p className="muted">Open any game's menu and choose "Hide in Private Games".</p>
        </div>
      ) : (
        <ul className="private-list">
          {games.map((game) => (
            <li key={game.id}>
              {game.thumbnail ? <img src={assetUrl(game.id, game.thumbnail)} alt="" /> : <div className="private-avatar">{game.name.slice(0, 1)}</div>}
              <div className="private-info">
                <strong>{game.name}</strong>
                <span className="muted">HTML5 • {formatBytes(game.size)}</span>
              </div>
              <button type="button" className="btn primary" onClick={() => void play(game)}>
                Play
              </button>
              <button type="button" className="btn" onClick={() => props.onOpenDetail(game)}>
                Details
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
