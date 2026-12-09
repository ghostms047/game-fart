import { useEffect, useMemo, useState } from 'react';
import type { GameRecord, SaveCollection } from '../../shared/api.js';
import { api } from '../api.js';
import { SaveManager } from '../components/SaveManager.js';
import { formatBytes } from '../format.js';

export function SavesPage(props: {
  games: GameRecord[];
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
}): JSX.Element {
  const [gameId, setGameId] = useState<string>(props.games[0]?.id ?? '');
  const [saves, setSaves] = useState<SaveCollection | null>(null);
  const [loading, setLoading] = useState(false);

  const game = useMemo(() => props.games.find((entry) => entry.id === gameId) ?? null, [props.games, gameId]);

  useEffect(() => {
    if (!gameId && props.games[0]) setGameId(props.games[0].id);
  }, [gameId, props.games]);

  const load = async (): Promise<void> => {
    if (!gameId) return;
    setLoading(true);
    try {
      setSaves(await api.listSaves(gameId));
    } catch (error) {
      props.notify('error', (error as Error).message);
      setSaves(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [gameId]);

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>Saves</h1>
          <p className="muted">Save slots and backups for every installed game.</p>
        </div>
        <select className="input select" value={gameId} onChange={(event) => setGameId(event.target.value)} aria-label="Select game">
          {props.games.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </select>
      </header>

      {props.games.length === 0 ? (
        <div className="empty">
          <h2>No games installed</h2>
          <p className="muted">Install a game first. Then you can save and restore progress here.</p>
        </div>
      ) : !game ? null : loading || !saves ? (
        <p className="muted">Loading saves…</p>
      ) : (
        <>
          <div className="save-summary">
            <span>
              <strong>{game.name}</strong> • {formatBytes(game.size)}
            </span>
            <span className="muted">
              {saves.slots.length} slot{saves.slots.length === 1 ? '' : 's'} • {saves.backups.length} backup{saves.backups.length === 1 ? '' : 's'}
            </span>
          </div>
          <SaveManager
            gameId={game.id}
            gameName={game.name}
            saves={saves}
            onChanged={async () => {
              await load();
            }}
            notify={props.notify}
          />
        </>
      )}
    </section>
  );
}
