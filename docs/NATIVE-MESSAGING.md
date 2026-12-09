# Native messaging

## Pieces

```
Chrome extension  ──stdio frames──►  GameFart.exe --native-host  ──authenticated TCP frames──►  desktop bridge
```

- Chrome starts the host declared by `com.gamefart.host`.
- `--native-host` starts the same Electron app in headless mode, reads `%APPDATA%/<app>/bridge.json`
  (written with mode 0600 by the running desktop app) and connects to `127.0.0.1:<port>`.
- The first frame must be `AUTH` with the random token. The bridge rejects everything else.
- If the desktop app is not running, the host starts it and waits up to 25 seconds for the bridge file.

## Framing

Chrome native messaging: a 4-byte little-endian length, then that many bytes of UTF-8 JSON. The maximum
message is 16 MB; empty or oversized frames are rejected.

Request:

```json
{ "v": 1, "id": "1700000000-3", "type": "START_DOWNLOAD", "payload": { "analysis": { } } }
```

Response:

```json
{ "v": 1, "id": "1700000000-3", "ok": true, "result": { "jobId": "…", "stage": "analyzing" } }
```

Error:

```json
{ "v": 1, "id": "1700000000-3", "ok": false, "error": { "code": "INTERNAL", "message": "…" } }
```

Events (no id):

```json
{ "v": 1, "type": "event", "event": "DOWNLOAD_PROGRESS", "payload": { "jobId": "…", "percent": 42 } }
```

## Commands

| Type | Payload | Result |
| --- | --- | --- |
| `PING` | – | app version |
| `GET_LIBRARY` | – | visible games only (hidden games are not exposed) |
| `ANALYZE` | `pageUrl`, optional `name` | `AnalysisResult` |
| `START_DOWNLOAD` | `analysis` or `pageUrl`, optional `name` | initial `DownloadProgress` |
| `CANCEL_DOWNLOAD` | `jobId` | `{ cancelled: true }` |
| `IMPORT_PACKAGE` | absolute `path` to `.dgf` or `.zip` | import outcome |
| `OPEN_GAME` | `gameId` | `{ launched: true }` |
| `SAVE_GAME` | `gameId`, `slot` | save info |
| `LOAD_GAME` | `gameId`, `slot` | `{ loaded: true }` |

Every payload is validated. Unknown commands, bad ids, bad URLs and malformed JSON are rejected without
running anything. No message can execute a command, a shell, or a file path that the user did not choose.

## Install (Windows)

1. Build the app: `npm run build`.
2. Load `apps/extension/dist` as an unpacked extension, copy its 32-letter id.
3. Run:

```bash
node tools/install-native-host.mjs --install --extension-id=<id>
```

For a packaged app add `--exe="C:\Program Files\Game Fart\Game Fart.exe"`.

Chrome only starts an `.exe` from a native messaging manifest, so the script compiles
`tools/host-launcher.cs` with the C# compiler that ships with Windows
(`%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`). The tiny launcher reads
`GameFartHost.conf` and pipes stdio to `GameFart.exe --native-host`. If `csc.exe` is not
available the script stops with a clear message instead of registering a path that would not work.

Remove the registration with:

```bash
node tools/install-native-host.mjs --uninstall
```

The script writes only under `%LOCALAPPDATA%\GameFart\native` and the current user's Chrome registry key.
Chrome must be restarted after the change.
