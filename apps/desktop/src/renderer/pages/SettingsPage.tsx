import { useEffect, useState } from 'react';
import type { AppSnapshot, SettingsPatch } from '../../shared/api.js';
import { api } from '../api.js';
import { chordFromEvent, formatBytes } from '../format.js';

export function SettingsPage(props: {
  snapshot: AppSnapshot;
  onRefresh: () => void;
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
}): JSX.Element {
  const settings = props.snapshot.settings;
  const [intervalValue, setIntervalValue] = useState(String(settings.autoSaveIntervalMinutes));
  const [chord, setChord] = useState(settings.privateShortcut);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setIntervalValue(String(settings.autoSaveIntervalMinutes));
    setChord(settings.privateShortcut);
  }, [settings.autoSaveIntervalMinutes, settings.privateShortcut]);

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      event.preventDefault();
      if (event.key === 'Escape') {
        setRecording(false);
        return;
      }
      const pressed = chordFromEvent(event);
      if (!pressed) return;
      setChord(pressed);
      setRecording(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [recording]);

  const update = async (patch: SettingsPatch, success?: string): Promise<void> => {
    setBusy(true);
    try {
      await api.updateSettings(patch);
      if (success) props.notify('info', success);
      props.onRefresh();
    } catch (error) {
      props.notify('error', (error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>Settings</h1>
          <p className="muted">Everything is stored on this PC. Game Fart does not send your library anywhere.</p>
        </div>
      </header>

      <div className="panel">
        <h2>Storage</h2>
        <div className="setting-row">
          <div>
            <strong>Library location</strong>
            <p className="muted">{settings.libraryPath}</p>
          </div>
          <button type="button" className="btn" onClick={() => void api.chooseLibraryPath().then(() => props.onRefresh())} disabled={busy}>
            Change…
          </button>
        </div>
        <div className="setting-row">
          <div>
            <strong>Download location</strong>
            <p className="muted">{settings.downloadPath}</p>
          </div>
          <button type="button" className="btn" onClick={() => void api.chooseDownloadPath().then(() => props.onRefresh())} disabled={busy}>
            Change…
          </button>
        </div>
        <div className="stats-grid">
          <div>
            <span className="label">Games</span>
            <strong>{props.snapshot.stats.gameCount}</strong>
          </div>
          <div>
            <span className="label">Game files</span>
            <strong>{formatBytes(props.snapshot.stats.totalBytes)}</strong>
          </div>
          <div>
            <span className="label">Saves and backups</span>
            <strong>{formatBytes(props.snapshot.stats.saveBytes)}</strong>
          </div>
          <div>
            <span className="label">Cache</span>
            <strong>{formatBytes(props.snapshot.stats.cacheBytes)}</strong>
          </div>
        </div>
        <div className="row-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={async () => {
              try {
                const result = await api.clearCache();
                props.notify('info', `Cleared ${formatBytes(result.freedBytes)} of cache.`);
                props.onRefresh();
              } catch (error) {
                props.notify('error', (error as Error).message);
              }
            }}
          >
            Clear cache
          </button>
          <button type="button" className="btn" onClick={() => void api.openLogs()}>
            Open logs
          </button>
        </div>
      </div>

      <div className="panel">
        <h2>Saves</h2>
        <div className="setting-row">
          <div>
            <strong>Automatic save snapshots</strong>
            <p className="muted">Game Fart copies localStorage, IndexedDB and cookies to the auto slot. It does not change the running game.</p>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.autoSaveEnabled}
              onChange={(event) => void update({ autoSaveEnabled: event.target.checked })}
            />
            <span>{settings.autoSaveEnabled ? 'Enabled' : 'Disabled'}</span>
          </label>
        </div>
        <div className="setting-row">
          <div>
            <strong>Auto save interval</strong>
            <p className="muted">Between 1 and 240 minutes.</p>
          </div>
          <div className="row-actions">
            <input
              type="number"
              className="input number"
              min={1}
              max={240}
              value={intervalValue}
              onChange={(event) => setIntervalValue(event.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void update({ autoSaveIntervalMinutes: Number(intervalValue) }, 'Auto save interval saved.')}
            >
              Save
            </button>
          </div>
        </div>
      </div>

      <div className="panel">
        <h2>Private games</h2>
        <div className="setting-row">
          <div>
            <strong>Open Private Games shortcut</strong>
            <p className="muted">
              Type a chord or a sequence (Ctrl+Z+X), or record one chord. Sequences work while Game Fart is focused. A global
              system hotkey must be one chord, for example Ctrl+Shift+P.
            </p>
          </div>
          <div className="row-actions">
            <input
              className="input chord"
              value={chord}
              onChange={(event) => setChord(event.target.value)}
              placeholder="Ctrl+Z+X"
              aria-label="Private games shortcut"
            />
            <button type="button" className="btn" onClick={() => setRecording(true)}>
              {recording ? 'Press keys…' : 'Record one chord'}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void update({ privateShortcut: chord }, 'Private shortcut saved.')}>
              Save
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void update({ privateShortcut: '' }, 'Private shortcut disabled.')}>
              Disable
            </button>
          </div>
        </div>
        <div className="setting-row">
          <div>
            <strong>Global hotkeys</strong>
            <p className="muted">Only enable this if you want the shortcut to work while another app has focus.</p>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.globalHotkeysEnabled}
              onChange={(event) => void update({ globalHotkeysEnabled: event.target.checked })}
            />
            <span>{settings.globalHotkeysEnabled ? 'Enabled' : 'Disabled'}</span>
          </label>
        </div>
        <div className="setting-row">
          <div>
            <strong>Desktop shortcuts</strong>
            <p className="muted">
              {props.snapshot.platform === 'win32'
                ? 'Recreate every .lnk file. Shortcuts always start GameFart.exe with a checked game id.'
                : 'Windows .lnk files can only be created on Windows. Favorites still work here.'}
            </p>
          </div>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={async () => {
              try {
                const result = await api.repairShortcuts();
                if (result.failed.length > 0) props.notify('warn', `Repaired ${result.repaired}. Problems: ${result.failed[0]}`);
                else props.notify('info', `Repaired ${result.repaired} shortcut${result.repaired === 1 ? '' : 's'}.`);
                props.onRefresh();
              } catch (error) {
                props.notify('error', (error as Error).message);
              }
            }}
          >
            Repair shortcuts
          </button>
        </div>
      </div>

      <div className="panel">
        <h2>Appearance and startup</h2>
        <div className="setting-row">
          <div>
            <strong>Theme</strong>
          </div>
          <select
            className="input select"
            value={settings.theme}
            onChange={(event) => void update({ theme: event.target.value as SettingsPatch['theme'] })}
          >
            <option value="dark">Dark</option>
            <option value="light">Light</option>
            <option value="system">System</option>
          </select>
        </div>
        <div className="setting-row">
          <div>
            <strong>Startup behavior</strong>
          </div>
          <select
            className="input select"
            value={settings.startupBehavior}
            onChange={(event) => void update({ startupBehavior: event.target.value as SettingsPatch['startupBehavior'] })}
          >
            <option value="library">Show the library</option>
            <option value="last-game">Open the last played game</option>
          </select>
        </div>
      </div>

      <p className="muted small">Game Fart {props.snapshot.version} • {props.snapshot.platform}</p>
    </section>
  );
}
