import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppSnapshot, DesktopEvent, GameRecord } from '../shared/api.js';
import { api } from './api.js';
import { AllGamesPage } from './pages/AllGamesPage.js';
import { DownloadsPage } from './pages/DownloadsPage.js';
import { LibraryPage } from './pages/LibraryPage.js';
import { PrivatePage } from './pages/PrivatePage.js';
import { SavesPage } from './pages/SavesPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { GameDetail } from './components/GameDetail.js';
import { chordConflictsWithTyping, matchesChordStep, parseChordSteps } from './format.js';

type Route = 'library' | 'all' | 'downloads' | 'saves' | 'settings' | 'private';

interface Toast {
  id: number;
  level: 'info' | 'warn' | 'error';
  message: string;
}

const THEME_KEY = 'gamefart.theme';

function applyTheme(theme: 'dark' | 'light' | 'system'): void {
  const effective = theme === 'system' ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : theme;
  document.documentElement.dataset.theme = effective;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // A blocked localStorage is not fatal.
  }
}

export function App(): JSX.Element {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [route, setRoute] = useState<Route>('library');
  const [error, setError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [detail, setDetail] = useState<{ game: GameRecord; tab: 'overview' | 'saves' } | null>(null);
  const [privateUnlocked, setPrivateUnlocked] = useState(false);
  const toastId = useRef(1);
  const refreshTimer = useRef<number | null>(null);
  const chordProgress = useRef<{ index: number; at: number }>({ index: 0, at: 0 });

  const notify = useCallback((level: Toast['level'], message: string) => {
    const id = toastId.current++;
    setToasts((current) => [...current, { id, level, message }].slice(-4));
    window.setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 6500);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await api.getSnapshot();
      setSnapshot(next);
      setError(null);
      applyTheme(next.settings.theme);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const refreshSoon = useCallback(() => {
    if (refreshTimer.current) return;
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      void refresh();
    }, 250);
  }, [refresh]);

  useEffect(() => {
    const unsubscribe = api.onEvent((event: DesktopEvent) => {
      if (event.type === 'toast') {
        notify(event.level, event.message);
        return;
      }
      if (event.type === 'open-private') {
        setPrivateUnlocked(true);
        setRoute('private');
        return;
      }
      if (event.type === 'download-progress') {
        setSnapshot((current) => {
          if (!current) return current;
          const downloads = current.downloads.filter((job) => job.jobId !== event.progress.jobId);
          downloads.unshift(event.progress);
          return { ...current, downloads: downloads.slice(0, 12) };
        });
        if (event.progress.stage === 'completed' || event.progress.stage === 'failed') notify(event.progress.stage === 'completed' ? 'info' : 'error', event.progress.message ?? 'Download finished.');
        return;
      }
      if (event.type === 'settings-changed') {
        setSnapshot((current) => (current ? { ...current, settings: event.settings } : current));
        applyTheme(event.settings.theme);
        return;
      }
      refreshSoon();
      if (event.type === 'runtime-closed') refreshSoon();
    });
    return unsubscribe;
  }, [notify, refreshSoon]);

  useEffect(() => {
    const chord = snapshot?.settings.privateShortcut ?? '';
    const steps = parseChordSteps(chord);
    if (!chord || !steps) {
      chordProgress.current = { index: 0, at: 0 };
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing =
        Boolean(target) &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target!.tagName) || target!.isContentEditable === true);
      // Do not steal a sequence that ends in a plain letter while the user types.
      if (typing && chordConflictsWithTyping(steps)) return;

      const now = Date.now();
      let progress = chordProgress.current;
      if (progress.index > 0 && now - progress.at > 1500) progress = { index: 0, at: 0 };

      if (progress.index === 0) {
        if (matchesChordStep(event, steps[0]!)) {
          event.preventDefault();
          progress = steps.length === 1 ? { index: 0, at: 0 } : { index: 1, at: now };
          if (steps.length === 1) {
            setPrivateUnlocked(true);
            setRoute('private');
          }
        }
      } else if (matchesChordStep(event, steps[progress.index]!)) {
        event.preventDefault();
        const next = progress.index + 1;
        if (next >= steps.length) {
          progress = { index: 0, at: 0 };
          setPrivateUnlocked(true);
          setRoute('private');
        } else {
          progress = { index: next, at: now };
        }
      } else if (matchesChordStep(event, steps[0]!)) {
        progress = { index: 1, at: now };
      } else {
        progress = { index: 0, at: 0 };
      }
      chordProgress.current = progress;
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [snapshot?.settings.privateShortcut]);

  useEffect(() => {
    const onDrop = async (event: DragEvent): Promise<void> => {
      event.preventDefault();
      const file = event.dataTransfer?.files?.[0];
      if (!file) return;
      const filePath = api.getPathForFile(file);
      if (!filePath) {
        notify('error', 'Game Fart could not read the dropped file path.');
        return;
      }
      if (!/\.(dgf|zip)$/i.test(filePath)) {
        notify('warn', 'Drop a .dgf package or an HTML5 .zip file.');
        return;
      }
      try {
        const outcome = await api.importPackagePath(filePath);
        notify('info', `Installed ${outcome.game.name}.`);
        await refresh();
      } catch (cause) {
        notify('error', `Import failed: ${(cause as Error).message}`);
      }
    };
    const prevent = (event: DragEvent): void => event.preventDefault();
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', onDrop as unknown as EventListener);
    return () => {
      window.removeEventListener('dragover', prevent);
      window.removeEventListener('drop', onDrop as unknown as EventListener);
    };
  }, [notify, refresh]);

  const games = snapshot?.games ?? [];
  const visible = useMemo(() => games.filter((game) => !game.hidden), [games]);
  const hidden = useMemo(() => games.filter((game) => game.hidden), [games]);

  const onChanged = useCallback(() => {
    void refresh();
  }, [refresh]);

  if (error && !snapshot) {
    return (
      <div className="boot-error">
        <h1>Game Fart could not load the library</h1>
        <p>{error}</p>
        <button type="button" className="btn primary" onClick={() => void refresh()}>
          Try again
        </button>
        <button type="button" className="btn" onClick={() => void api.openLogs()}>
          Open logs
        </button>
      </div>
    );
  }

  if (!snapshot) {
    return <div className="boot">Starting Game Fart…</div>;
  }

  const navItems: Array<{ id: Route; label: string; count?: number }> = [
    { id: 'library', label: 'Library', count: visible.length },
    { id: 'all', label: 'All Games', count: games.length },
    { id: 'downloads', label: 'Downloads', count: snapshot.downloads.filter((job) => ['analyzing', 'downloading', 'packaging'].includes(job.stage)).length },
    { id: 'saves', label: 'Saves' },
    { id: 'settings', label: 'Settings' },
  ];
  if (privateUnlocked) navItems.push({ id: 'private', label: 'Private', count: hidden.length });

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <span />
          </div>
          <div>
            <strong>Game Fart</strong>
            <small>Offline HTML5 library</small>
          </div>
        </div>
        <nav>
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${route === item.id ? 'active' : ''}`}
              onClick={() => setRoute(item.id)}
            >
              <span>{item.label}</span>
              {typeof item.count === 'number' && item.count > 0 ? <span className="nav-count">{item.count}</span> : null}
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="stat-row">
            <span>{snapshot.stats.gameCount} games</span>
            <span>{snapshot.stats.totalBytes > 0 ? `${Math.round(snapshot.stats.totalBytes / (1024 * 1024 * 1024) * 10) / 10} GB` : '0 GB'}</span>
          </div>
          <button type="button" className="link-button" onClick={() => void api.openLogs()}>
            Open logs
          </button>
          <span className="version">v{snapshot.version}</span>
        </div>
      </aside>

      <main className="main">
        {route === 'library' && (
          <LibraryPage
            games={visible}
            onRefresh={onChanged}
            onOpenDetail={(game, tab) => setDetail({ game, tab: tab ?? 'overview' })}
            notify={notify}
          />
        )}
        {route === 'all' && (
          <AllGamesPage
            games={games}
            onRefresh={onChanged}
            onOpenDetail={(game, tab) => setDetail({ game, tab: tab ?? 'overview' })}
            notify={notify}
          />
        )}
        {route === 'private' && (
          <PrivatePage
            games={hidden}
            onRefresh={onChanged}
            onOpenDetail={(game, tab) => setDetail({ game, tab: tab ?? 'overview' })}
            notify={notify}
            onClose={() => {
              setPrivateUnlocked(false);
              setRoute('library');
            }}
          />
        )}
        {route === 'downloads' && <DownloadsPage snapshot={snapshot} onRefresh={onChanged} notify={notify} />}
        {route === 'saves' && <SavesPage games={games} notify={notify} />}
        {route === 'settings' && <SettingsPage snapshot={snapshot} onRefresh={onChanged} notify={notify} />}
      </main>

      {detail && (
        <GameDetail
          game={detail.game}
          initialTab={detail.tab}
          onClose={() => setDetail(null)}
          onChanged={onChanged}
          notify={notify}
        />
      )}

      <div className="toasts" role="status">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast ${toast.level}`}>
            {toast.message}
          </div>
        ))}
      </div>
    </div>
  );
}
