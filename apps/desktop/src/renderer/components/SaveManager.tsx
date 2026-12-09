import { useState } from 'react';
import type { SaveCollection, SaveSlotInfo } from '../../shared/api.js';
import { api } from '../api.js';
import { formatBytes, formatDate } from '../format.js';

const SLOTS = [
  { id: 'slot-1', label: 'Slot 1' },
  { id: 'slot-2', label: 'Slot 2' },
  { id: 'slot-3', label: 'Slot 3' },
  { id: 'auto', label: 'Auto save' },
];

export function SaveManager(props: {
  gameId: string;
  gameName: string;
  saves: SaveCollection;
  onChanged: () => void | Promise<void>;
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
}): JSX.Element {
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, action: () => Promise<unknown>, success: string): Promise<void> => {
    setBusy(key);
    try {
      await action();
      props.notify('info', success);
      await props.onChanged();
    } catch (error) {
      props.notify('error', (error as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const find = (slot: string): SaveSlotInfo | undefined => props.saves.slots.find((entry) => entry.slot === slot);

  return (
    <div className="save-manager">
      <div className={`runtime-state ${props.saves.running ? 'running' : ''}`}>
        {props.saves.running
          ? 'The game is running. Save captures the live browser storage.'
          : 'Start the game to capture a save. You can still load, restore or delete existing saves.'}
      </div>

      <div className="slot-list">
        {SLOTS.map((slot) => {
          const info = find(slot.id);
          const isAuto = slot.id === 'auto';
          return (
            <div key={slot.id} className="slot">
              <div className="slot-head">
                <strong>{slot.label}</strong>
                <span className="muted">{info ? `${formatDate(info.savedAt)} • ${formatBytes(info.size)}` : 'Empty'}</span>
              </div>
              {info?.label ? <div className="slot-label">{info.label}</div> : null}
              <div className="slot-actions">
                {!isAuto ? (
                  <button
                    type="button"
                    className="btn primary small"
                    disabled={!props.saves.running || busy === slot.id}
                    onClick={() => void run(slot.id, () => api.saveGame(props.gameId, slot.id), `${slot.label} saved.`)}
                  >
                    Save
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn small"
                  disabled={!info || busy === slot.id}
                  onClick={() => {
                    if (!info) return;
                    if (!window.confirm(`Load ${slot.label}? The game restarts with that save.`)) return;
                    void run(slot.id, () => api.loadGame(props.gameId, slot.id), `${slot.label} loaded.`);
                  }}
                >
                  Load
                </button>
                {!isAuto ? (
                  <button
                    type="button"
                    className="btn small"
                    disabled={!info || busy === slot.id}
                    onClick={() => {
                      if (!info) return;
                      const label = window.prompt('Name this save slot', info.label ?? '');
                      if (label === null) return;
                      void run(slot.id, () => api.renameSlot(props.gameId, slot.id, label), 'Slot renamed.');
                    }}
                  >
                    Rename
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn small danger"
                  disabled={!info || busy === slot.id}
                  onClick={() => {
                    if (!info) return;
                    if (!window.confirm(`Delete ${slot.label}?`)) return;
                    void run(slot.id, () => api.deleteSlot(props.gameId, slot.id), `${slot.label} deleted.`);
                  }}
                >
                  Delete
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="backups">
        <div className="section-head">
          <h3>Backups</h3>
          <button
            type="button"
            className="btn small"
            disabled={busy === 'backup'}
            onClick={() => void run('backup', () => api.backupNow(props.gameId), 'Backup created.')}
          >
            Back up now
          </button>
        </div>
        {props.saves.backups.length === 0 ? (
          <p className="muted">No backups yet. Game Fart keeps the last 20 backups for this game.</p>
        ) : (
          <ul className="backup-list">
            {props.saves.backups.map((backup) => (
              <li key={backup.slot}>
                <div>
                  <strong>{formatDate(backup.savedAt)}</strong>
                  <span className="muted"> • {formatBytes(backup.size)}</span>
                  {backup.label ? <div className="slot-label">{backup.label}</div> : null}
                </div>
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn small"
                    disabled={busy === backup.slot}
                    onClick={() => {
                      if (!window.confirm('Restore this backup? The current progress is overwritten.')) return;
                      void run(backup.slot, () => api.restoreBackup(props.gameId, backup.slot), 'Backup restored.');
                    }}
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    className="btn small danger"
                    disabled={busy === backup.slot}
                    onClick={() => {
                      if (!window.confirm('Delete this backup?')) return;
                      void run(backup.slot, () => api.deleteBackup(props.gameId, backup.slot), 'Backup deleted.');
                    }}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
