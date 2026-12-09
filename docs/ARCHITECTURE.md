# Architecture

## Processes

```
┌──────────────────────────── Chrome ────────────────────────────┐
│ popup (mini window)  ←→  service worker (analysis)             │
│                                  │ chrome.runtime.connectNative │
└──────────────────────────────────┼─────────────────────────────┘
                                   ▼
                        GameFart.exe --native-host
                                   │ authenticated local bridge
                                   ▼
┌──────────────────────────── Desktop app ───────────────────────┐
│ main process                                                   │
│  ├── AppServices (single event bus)                            │
│  ├── LibraryService  (files, DGF install/export, DB records)   │
│  ├── DownloadService (analyze, download, package, install)     │
│  ├── RuntimeService  (gamefart:// protocol, game windows)       │
│  ├── SavesService    (slots, auto save, backups)               │
│  ├── ShortcutService (Windows .lnk via PowerShell)             │
│  ├── BridgeServer    (127.0.0.1, random token)                 │
│  └── AppDatabase     (SQLite via sql.js, atomic file writes)   │
│ renderer (React UI) ← validated IPC → main                     │
│ game window         ← gamefart://   → protocol handler         │
└────────────────────────────────────────────────────────────────┘
```

The native host is the same executable in a headless mode. It never touches the library: it authenticates
to the running desktop app's bridge and forwards framed messages. If the desktop app is not running, the
host starts it and waits for `bridge.json`.

## Data flow: analyze → install

1. The extension service worker fetches the page and the resource graph with the user's existing cookies.
   It does not run game code and does not send extra credentials.
2. `packages/analyzer` classifies every resource: local-available, external-available,
   external-unavailable, restricted or unknown. The offline status is computed from that graph, never
   guessed from the site name.
3. The analysis is sent to the desktop over native messaging (`START_DOWNLOAD`).
4. `DownloadService` downloads each downloadable resource with retries, a 4 GiB cap, cancellation and
   progress events. Required HTML/JavaScript/CSS/WASM files that fail stop the job with a clear message.
5. `buildPackageFiles` rewrites markup and CSS references to package-relative paths, injects a small
   offline shim for `fetch`/`XHR`, and reports resources that could not be included.
6. `createDgfPackage` hashes every file with SHA-256, writes a versioned manifest and produces the ZIP
   based `.dgf` container.
7. `LibraryService` re-validates the package, extracts it into a temporary folder, verifies every path is
   inside the game folder, then swaps it into place and records it in SQLite.

## Game runtime

- Scheme: `gamefart://game/<game-id>/<path>` (standard, secure, CORS enabled, service workers allowed).
- Each game uses `persist:gamefart-<id>` as its session partition. That partition holds localStorage,
  IndexedDB, cookies, Cache Storage and service worker registrations, so state survives restarts and is
  isolated between games.
- All non-`gamefart:` requests are cancelled. Offline games cannot phone home; games that need a server
  show their partial-offline status instead.
- No preload, no Node, no IPC, no devtools, no window.open, no permission prompts.
- Saves are captured by running a self-contained script in the page (`buildCaptureScript`) that serialises
  localStorage, IndexedDB databases/stores/records and readable cookies. Restore writes them back and
  reloads the page. Auto save runs on a timer and never interrupts the game.

## Storage layout

```
Game Fart/
├── games/<game-id>/            extracted DGF files
│   └── .gamefart/manifest.json
├── saves/<game-id>/slot-1|slot-2|slot-3|auto/{snapshot.json,meta.json}
├── backups/<game-id>/<timestamp>/{snapshot.json,meta.json}
├── cache/
├── shortcuts/<Game>.lnk
├── database/game-fart.sqlite
├── logs/game-fart.log          JSONL, rotated at 2 MB
└── transfers/                  fallback package output
```

Settings live in `<userData>/settings.json` because the library path must be known before the database
opens. Every write is temporary-file-then-rename.

## Database

SQLite is loaded through `sql.js` (WASM) so no native module or compiler is needed on Windows. The in-memory
database is exported and atomically renamed after changes (debounced, plus explicit flushes on important
operations). Tables: `games`, `packages`, `save_slots`, `save_backups`, `play_sessions`, `shortcuts`,
`app_kv`. Game binaries are never stored in SQLite.

## Extension

The MV3 service worker owns analysis and native messaging. It keeps the current state in
`chrome.storage.session`, so closing and reopening the popup shows the same analysis, progress or error.
The popup is a small state machine: idle → analyzing → ready → downloading → completed/failed, with cancel
at every long step.

## Adapters

`packages/analyzer/src/adapters` contains the generic adapter (default), a real itch.io adapter (iframe
hint, title cleanup, creator-ZIP advice) and a Game Jolt hint. Adapters can only improve container
detection and naming; the graph walk and compatibility rules are shared. Register a new adapter with
`registerAdapter()`.

## Result stores

`games` is the source of truth for installed games, but disk state wins for saves. `SavesService.syncIndex`
is available to rebuild the save tables from disk after a restore or a library move.
