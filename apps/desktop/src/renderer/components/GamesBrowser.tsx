import { useMemo, useState } from 'react';
import type { GameRecord } from '../../shared/api.js';
import { api } from '../api.js';
import { GameCard } from './GameCard.js';

export type GameFilter = 'all' | 'offline' | 'partial' | 'favorites' | 'recent' | 'hidden';
export type GameSort = 'name' | 'recent' | 'added' | 'size' | 'played';

interface GamesBrowserProps {
  games: GameRecord[];
  title: string;
  subtitle: string;
  includeHiddenFilter: boolean;
  onRefresh: () => void;
  onOpenDetail: (game: GameRecord, tab?: 'overview' | 'saves') => void;
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
  onPlay?: (game: GameRecord) => void;
}

const FILTERS: Array<{ id: GameFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'offline', label: 'Offline ready' },
  { id: 'partial', label: 'Partial offline' },
  { id: 'favorites', label: 'Favorites' },
  { id: 'recent', label: 'Recently played' },
  { id: 'hidden', label: 'Hidden / private' },
];

export function GamesBrowser({
  games,
  title,
  subtitle,
  includeHiddenFilter,
  onRefresh,
  onOpenDetail,
  notify,
  onPlay,
}: GamesBrowserProps): JSX.Element {
  const [filter, setFilter] = useState<GameFilter>('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<GameSort>('recent');
  const [importing, setImporting] = useState(false);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filteredGames = games.filter((game) => {
      switch (filter) {
        case 'offline':
          if (game.offlineStatus !== 'offline-ready') return false;
          break;
        case 'partial':
          if (game.offlineStatus !== 'partial') return false;
          break;
        case 'favorites':
          if (!game.favorite) return false;
          break;
        case 'recent':
          if (!game.lastPlayedAt) return false;
          break;
        case 'hidden':
          if (!game.hidden) return false;
          break;
        default:
          break;
      }
      if (!query) return true;
      return (
        game.name.toLowerCase().includes(query) ||
        game.id.toLowerCase().includes(query) ||
        (game.genre ?? '').toLowerCase().includes(query) ||
        (game.description ?? '').toLowerCase().includes(query)
      );
    });
    const sorted = [...filteredGames];
    switch (sort) {
      case 'name':
        sorted.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case 'added':
        sorted.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
        break;
      case 'size':
        sorted.sort((a, b) => b.size - a.size);
        break;
      case 'played':
        sorted.sort((a, b) => (a.lastPlayedAt ?? '') < (b.lastPlayedAt ?? '') ? 1 : -1);
        break;
      case 'recent':
      default:
        sorted.sort((a, b) => {
          const left = a.lastPlayedAt ?? a.createdAt;
          const right = b.lastPlayedAt ?? b.createdAt;
          return left < right ? 1 : -1;
        });
        break;
    }
    return sorted;
  }, [games, filter, search, sort]);

  const play = async (game: GameRecord): Promise<void> => {
    try {
      await api.launchGame(game.id);
      if (onPlay) onPlay(game);
    } catch (error) {
      notify('error', (error as Error).message);
    }
  };

  const importPackage = async (): Promise<void> => {
    setImporting(true);
    try {
      const result = await api.importPackage();
      if (result) {
        notify('info', `Installed ${result.game.name}.`);
        onRefresh();
      }
    } catch (error) {
      notify('error', `Import failed: ${(error as Error).message}`);
    } finally {
      setImporting(false);
    }
  };

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>{title}</h1>
          <p className="muted">{subtitle}</p>
        </div>
        <div className="header-actions">
          <button type="button" className="btn" onClick={() => void importPackage()} disabled={importing}>
            {importing ? 'Importing…' : 'Import .dgf or .zip'}
          </button>
        </div>
      </header>

      <div className="toolbar">
        <div className="filters" role="group" aria-label="Filters">
          {FILTERS.filter((entry) => entry.id !== 'hidden' || includeHiddenFilter).map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`chip ${filter === entry.id ? 'active' : ''}`}
              onClick={() => setFilter(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <div className="toolbar-right">
          <input
            type="search"
            className="input"
            placeholder="Search games"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search games"
          />
          <select className="input select" value={sort} onChange={(event) => setSort(event.target.value as GameSort)} aria-label="Sort games">
            <option value="recent">Recently played</option>
            <option value="played">Last played</option>
            <option value="name">Name</option>
            <option value="added">Date added</option>
            <option value="size">Size</option>
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="empty">
          <h2>{games.length === 0 ? 'No games installed yet' : 'No games match this filter'}</h2>
          <p className="muted">
            {games.length === 0
              ? 'Use the Game Fart Chrome extension, import a .dgf package, or add a game from the Downloads page.'
              : 'Try another filter or clear the search field.'}
          </p>
          {games.length === 0 ? (
            <button type="button" className="btn primary" onClick={() => void importPackage()}>
              Import a package
            </button>
          ) : null}
        </div>
      ) : (
        <div className="game-grid">
          {filtered.map((game) => (
            <GameCard
              key={game.id}
              game={game}
              onPlay={() => void play(game)}
              onSaves={() => onOpenDetail(game, 'saves')}
              onMore={() => onOpenDetail(game, 'overview')}
              onRefresh={onRefresh}
              notify={notify}
            />
          ))}
        </div>
      )}
    </section>
  );
}
