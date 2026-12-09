# Game Fart

A local-first library for legitimately offline-capable HTML5 games.

Game Fart is a Windows desktop application (Electron + React + TypeScript) and a Manifest V3 Chrome
extension. The extension reads the resource graph of the game page you are on, the desktop app downloads
only what the server already lets you access, builds a `.dgf` package, installs it, and runs the game in
a controlled Chromium runtime with isolated, persistent storage and a save/backup system.

```
Chrome page → extension analysis → native messaging → desktop download → .dgf package
            → library → Game Fart runtime (isolated Chromium session) → saves and backups
```

Game Fart does not bypass DRM, logins, paywalls or other access checks. Resources that need rights the
user does not have are reported as unavailable.

The analyzer follows iframe hierarchies, CSS assets, JavaScript modules, workers, service worker precache
lists and WebAssembly, guesses the engine with evidence, and classifies offline compatibility. "Analyze
Deeper" also reloads the page and observes its real network requests. See
[docs/ANALYZER_COMPATIBILITY.md](docs/ANALYZER_COMPATIBILITY.md) for what is and is not supported.

## What is here

| Path | Contents |
| --- | --- |
| `apps/desktop` | Electron main process, preload bridge, React library UI, game runtime, download engine, native host mode |
| `apps/extension` | Manifest V3 Chrome extension: analyzer, mini window, native messaging |
| `packages/shared` | Domain types, validation, native messaging protocol |
| `packages/package-format` | DGF reader/writer, SHA-256, manifest validation |
| `packages/analyzer` | Site-agnostic resource graph scanner, iframe tree, engine and offline classification, download plan, offline rewriter |
| `packages/save-system` | Save snapshots, save providers, slot/backup store, in-page capture and restore code |
| `packages/native-messaging` | Chrome native messaging framing and validated host loop |
| `packages/shortcut-manager` | Real Windows `.lnk` creation/repair through PowerShell |
| `test-games/html5-test-game` | Canvas + WebGL game with localStorage, IndexedDB and JSON data |
| `test-games/itch-style-game` | itch.io style wrapper page with a game iframe, modules, worker, service worker and WASM |
| `tests` | Integration tests: package → install → export, HTTP analysis → install |
| `tools` | Native host registration script |
| `docs` | Architecture, DGF format, native messaging, limitations, manual test plan |

## Quick start (development)

```bash
npm install                 # also links the workspace packages
npm run build               # desktop bundles, renderer, extension
npm test                    # unit and integration tests
npm start                   # launches the Electron app (needs a desktop session)
```

The renderer is a normal Vite build; the main and preload code is bundled with esbuild.

### Load the extension

1. Open `chrome://extensions`, enable Developer mode.
2. Choose **Load unpacked** and select `apps/extension/dist`.
3. Copy the 32-letter extension id.

### Install the native messaging host

```bash
node tools/install-native-host.mjs --install --extension-id=<id from chrome://extensions>
```

The script compiles the small C# launcher (`tools/host-launcher.cs`), writes
`%LOCALAPPDATA%\GameFart\native\com.gamefart.host.json` and the
`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.gamefart.host` key. Use `--uninstall` to remove the
registration. For a packaged app pass `--exe="C:\Path\Game Fart.exe"`. Chrome only starts an `.exe` from a
native messaging manifest, which is why the launcher exists.

### Try the test game

The test game is a plain folder, so either:

- serve a test folder, for example `python -m http.server 8080 --directory test-games/html5-test-game` (or
  `test-games/itch-style-game`), open `http://localhost:8080` in Chrome, and use the extension; or
- zip the folder and drag the `.zip` onto Game Fart.

The automated integration test does the same over a temporary HTTP server, so the pipeline is exercised
on every `npm test`.

## Windows build

`apps/desktop/package.json` contains an `electron-builder` configuration (`npm run dist:win -w
@game-fart/desktop`). It was not run in this environment because no Windows host or code-signing
certificate is available. `npm run build` produces the complete `dist` tree.

## Security model in one paragraph

Game files are untrusted. They run in a separate `BrowserWindow` with `sandbox: true`,
`contextIsolation: true`, no preload, no Node integration and no IPC. Each game gets its own persistent
session partition, so one game cannot read another game's storage. A custom `gamefart://` scheme serves
only paths inside the game folder. The library UI is the only window allowed to call IPC, and every IPC
and native message is validated. Shortcuts start `GameFart.exe --launch-game <validated-id>`, never a game
file. See [docs/LIMITATIONS.md](docs/LIMITATIONS.md) for the honest edges of this design.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [DGF package format](docs/DGF-FORMAT.md)
- [Native messaging](docs/NATIVE-MESSAGING.md)
- [Limitations](docs/LIMITATIONS.md)
- [Testing](docs/TESTING.md)
