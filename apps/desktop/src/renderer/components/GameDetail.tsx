import { useEffect, useState } from 'react';
import type { GameDetail as GameDetailData, GameRecord } from '../../shared/api.js';
import { api, assetUrl } from '../api.js';
import { formatBytes, formatDate, formatPlayTime, offlineLabel } from '../format.js';
import { SaveManager } from './SaveManager.js';

export function GameDetail(props: {
  game: GameRecord;
  onClose: () => void;
  onChanged: () => void;
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
  initialTab?: 'overview' | 'saves';
}): JSX.Element {
  const [detail, setDetail] = useState<GameDetailData | null>(null);
  const [tab, setTab] = useState<'overview' | 'saves'>(props.initialTab ?? 'overview');
  const [includeSave, setIncludeSave] = useState(false);
  const [includeBackups, setIncludeBackups] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = async (): Promise<void> => {
    try {
      setDetail(await api.getGameDetail(props.game.id));
    } catch (error) {
      props.notify('error', (error as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, [props.game.id]);

  const game = detail?.game ?? props.game;
  const offline = offlineLabel(game.offlineStatus);

  const action = async (fn: () => Promise<unknown>, success: string): Promise<void> => {
    setBusy(true);
    try {
      await fn();
      props.notify('info', success);
      await load();
      props.onChanged();
    } catch (error) {
      props.notify('error', (error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={`${game.name} details`} onClick={props.onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <div className="modal-title">
            {game.thumbnail ? <img src={assetUrl(game.id, game.thumbnail)} alt="" /> : <div className="private-avatar">{game.name.slice(0, 1)}</div>}
            <div>
              <h2>{game.name}</h2>
              <p className="muted">
                HTML5 • v{game.version} • {formatBytes(game.size)}
              </p>
            </div>
          </div>
          <button type="button" className="btn icon" onClick={props.onClose} aria-label="Close">
            ×
          </button>
        </header>

        <div className="tabs">
          <button type="button" className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')}>
            Overview
          </button>
          <button type="button" className={tab === 'saves' ? 'active' : ''} onClick={() => setTab('saves')}>
            Saves & backups
          </button>
        </div>

        <div className="modal-body">
          {tab === 'overview' ? (
            <>
              <div className="detail-grid">
                <div>
                  <span className="label">Offline status</span>
                  <span className={`status ${offline.tone}`}>{offline.text}</span>
                </div>
                <div>
                  <span className="label">Last played</span>
                  <span>{formatDate(game.lastPlayedAt)}</span>
                </div>
                <div>
                  <span className="label">Play time</span>
                  <span>{formatPlayTime(game.playSeconds)}</span>
                </div>
                <div>
                  <span className="label">Added</span>
                  <span>{formatDate(game.createdAt)}</span>
                </div>
                <div>
                  <span className="label">Game id</span>
                  <code>{game.id}</code>
                </div>
                <div>
                  <span className="label">Package source</span>
                  <span>{game.packageId ? `${game.packageId.slice(0, 12)}…` : 'Local import'}</span>
                </div>
              </div>
              {game.description ? <p className="description">{game.description}</p> : null}
              {detail?.analysisWarnings.length ? (
                <div className="warning-box">
                  <strong>Package notes</strong>
                  <ul>
                    {detail.analysisWarnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="action-row">
                <button type="button" className="btn primary" onClick={() => void action(() => api.launchGame(game.id), 'Game started.')} disabled={busy}>
                  Play
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void action(() => api.setFavorite(game.id, !game.favorite), game.favorite ? 'Favorite removed.' : 'Marked as favorite.')}
                >
                  {game.favorite ? '★ Favorite' : '☆ Favorite'}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void action(() => api.setShortcut(game.id, !game.shortcutPath), game.shortcutPath ? 'Shortcut removed.' : 'Shortcut created.')}
                >
                  {game.shortcutPath ? 'Remove shortcut' : 'Create shortcut'}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void action(() => api.setHidden(game.id, !game.hidden), game.hidden ? 'Game is visible again.' : 'Moved to Private Games.')}
                >
                  {game.hidden ? 'Unhide' : 'Hide'}
                </button>
                <button type="button" className="btn" onClick={() => void api.showItemInFolder(game.path)}>
                  Show files
                </button>
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => {
                    if (!window.confirm(`Uninstall ${game.name}? Saves and backups for this game are deleted too.`)) return;
                    void action(async () => {
                      await api.removeGame(game.id);
                      props.onClose();
                    }, `${game.name} was uninstalled.`);
                  }}
                >
                  Uninstall
                </button>
              </div>

              <div className="export-box">
                <h3>Export package</h3>
                <label>
                  <input type="checkbox" checked={includeSave} onChange={(event) => setIncludeSave(event.target.checked)} /> Include the latest save data
                </label>
                <label>
                  <input type="checkbox" checked={includeBackups} onChange={(event) => setIncludeBackups(event.target.checked)} /> Include backups
                </label>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void action(
                      () => api.exportGame(game.id, { includeSaveData: includeSave, includeBackups }),
                      'Package exported.',
                    )
                  }
                >
                  Export .dgf
                </button>
              </div>
            </>
          ) : detail ? (
            <SaveManager
              gameId={game.id}
              gameName={game.name}
              saves={detail.saves}
              onChanged={async () => {
                await load();
                props.onChanged();
              }}
              notify={props.notify}
            />
          ) : (
            <p className="muted">Loading saves…</p>
          )}
        </div>
      </div>
    </div>
  );
}
