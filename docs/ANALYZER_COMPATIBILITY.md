# Analyzer compatibility report

This report states what the Game Fart analyzer can and cannot do with real HTML5
game pages. It is a description of the implementation, not a promise.

The analyzer has two modes:

- **Static analysis** reads the page, the iframe hierarchy, HTML, CSS, JavaScript
  modules, service worker scripts and asset URLs.
- **Deep analysis** does the same, and also reloads the page while the extension
  records the network requests that the browser makes. The two resource lists are
  merged and de-duplicated.

Neither mode executes game code as Node code. The game always runs in the
sandboxed Game Fart runtime.

## Supported page structures

| Structure | Support | Notes |
| --- | --- | --- |
| Plain HTML5 game page | Yes | HTML, CSS, JavaScript, JSON, images, audio, video, fonts and WASM are followed. |
| Canvas game | Yes | Canvas use is detected and reported as an engine hint. |
| WebGL game | Yes | WebGL context calls are detected. |
| WebAssembly game | Yes | `.wasm` files are downloaded and packaged. Paths chosen inside WASM code cannot be read. |
| `<iframe>` game | Yes | The frame tree is built recursively. The most game-like readable frame becomes the entry point. |
| `<embed>` / `<object>` game | Partial | The document is followed as a frame candidate. Plugin content is not supported. |
| Game in a nested iframe | Yes | Up to six frame levels are inspected. |
| Script-created iframe | Deep mode | A frame that exists only after JavaScript runs is found from observed `sub_frame` requests. |
| itch.io game page | Yes, when the HTML5 build is public | The page, the HTML5 embed frame and the itch CDN assets are followed. A public "Download" ZIP is not used automatically; import it as a ZIP if you have it. |
| Game Jolt page | Partial | The adapter adds a small frame boost; there is no site-specific download logic. |
| Multiple asset hosts / CDNs | Yes | Assets are stored under `external/<host>/` and rewritten. |
| Unity WebGL, Godot, Phaser, Construct, GameMaker, PixiJS, Three.js, Babylon.js, PlayCanvas | Heuristic detection | See the engine section. |
| Games behind a login, paywall or age gate | No | The page is reported as restricted. Game Fart does not bypass the check. |
| Games that need a native plugin or desktop runtime | No | Only HTML5 content can be packaged. |

## Iframe behavior

1. Every `<iframe>` (and `<embed>`/`<object>`) URL is resolved against the
   document base URL.
2. Frames are scored from structure only: size, id/class/name/title words,
   same-host origin, path words such as `/embed/`, `/game/`, `/play/` and
   `itch.zone`. Advert, tracker and analytics hosts are excluded.
3. Readable frames are fetched and scanned recursively. Frames that need access
   rights are reported, never bypassed.
4. The highest-score readable frame with a score of at least 4 becomes the game
   entry point. The frame tree, with its reasons, is shown in the extension.
5. A readable frame whose content is not HTML is skipped.
6. Cross-origin frames are read with the user's existing browser cookies by the
   extension. The desktop downloader has its own HTTP client and may be refused;
   such a resource is marked "observed by browser, not downloadable".

## Dynamic resource discovery

Deep analysis uses `chrome.webRequest` for one tab. It records only:

- URL, method, status, content type, size, resource type, initiator and time
- redirect chains
- successful `GET`/`HEAD` responses

It does not modify headers, cookies, responses or requests. A reload is needed
because a page cannot be observed without loading it. The observation window
ends after about four seconds of quiet, with a 15 second ceiling.

Static and observed lists are merged into one graph. The same URL is stored once.
Analytics, ad, tracking, authentication and multiplayer URLs are listed as
external services and are not queued for packaging.

### What deep analysis still cannot see

- URLs that are built and used inside a WebAssembly module.
- Requests made by a service worker after the observation window.
- Requests that only happen on a later level, after a long timer, or after a
  login the user has not done.
- Data served from Cache Storage or IndexedDB with no network request.
- Response bodies. The downloader fetches the body again, so a resource that is
  only available with browser-only access (for example a strict CORS or cookie
  rule) can still fail.

## Engines

Engine detection uses evidence, not just file names:

| Engine | Typical evidence |
| --- | --- |
| Unity WebGL | `createUnityInstance`, `.unityweb`, `Build/*.framework.js` |
| Godot HTML5 | `engine.startGame`, `.pck`, `godot.js` |
| Construct | `cr_createRuntime`, `c2runtime.js`/`c3runtime.js`, `.c3p` |
| GameMaker HTML5 | `html5game/*.js`, GameMaker runtime text |
| Phaser | `new Phaser.Game`, `phaser*.js` |
| PixiJS | `new PIXI.Application`, `pixi*.js` |
| Three.js | `THREE.WebGLRenderer`, `three*.js` |
| Babylon.js | `BABYLON.Engine`, `babylon*.js` |
| PlayCanvas | `pc.Application`, `playcanvas*.js` |
| Custom canvas / WebGL / WASM | Canvas, WebGL or WASM use without a known engine |

A file name alone gives at most **medium** confidence. An engine API call in the
JavaScript gives **high** confidence. Everything else is **low** and shown as a
hint only. A game with a renamed engine file will usually show as custom canvas
or WebGL, which is honest.

## Offline classification

| Result | Meaning |
| --- | --- |
| `OFFLINE_READY` | Every discovered resource can be downloaded, no external service is used, and no runtime-only risk was seen. |
| `OFFLINE_LIKELY` | All discovered resources are packaged, but the graph relies on a deep observation or on assets from more than one host. |
| `OFFLINE_WITH_LIMITATIONS` | The game can start, but some non-core resources are missing, or it uses analytics, ads, tracking, a game API, multiplayer or WebSockets. |
| `ONLINE_REQUIRED` | A required HTML/CSS/JavaScript/WASM file cannot be downloaded, or the game needs authentication. |
| `UNKNOWN` | The entry page could not be read. |

Each result carries checks and reasons. The extension shows them. The older
coarse status (`offline-ready`, `partial`, `not-compatible`, `unknown`) is still
written into the `.dgf` manifest for compatibility.

## Service workers and storage

- `navigator.serviceWorker.register(...)` is found in HTML and JavaScript.
- The service worker script is fetched, scanned, and its precache list is added
  to the resource graph.
- Storage use is detected for LocalStorage, IndexedDB, Cache Storage, cookies and
  service workers, from both source text and the live page.
- The save system can capture LocalStorage and IndexedDB. Cache Storage is
  detected and reported; it is not part of the save snapshot format.
- A service worker that rebuilds responses for original HTTP URLs may not work
  under `gamefart://`. The package is marked as having limitations when this
  cannot be verified.

## Packaging behavior

1. The package is validated before it is written: entry point exists, paths are
   safe and normalized, no duplicates, file and total size limits are respected.
2. Known references in HTML and CSS are rewritten to relative package paths.
   `<base>` tags are removed. `srcset`, `poster`, `object data` and inline styles
   are handled.
3. Absolute module URLs that were downloaded get an import map, so packaged
   modules resolve their imports locally.
4. An offline shim remaps `fetch`, `XMLHttpRequest`, `Worker`, `SharedWorker` and
   service worker registration for known absolute URLs. It adds no permissions.
5. Required files that are missing stop the download. The extension shows the
   missing list and offers **Retry missing** or **Package anyway**.

## Authentication, CORS and access control

- A 401 or 403 is reported as restricted. No header, token, cookie or referrer is
  invented.
- The extension uses the cookies the user already has in Chrome. The desktop
  downloader does not copy browser cookies.
- A resource that the browser can read but the desktop cannot is shown as
  "observed by browser: yes; desktop downloadable: no".
- Game Fart never reads or exports session cookies to the desktop app.

## Multiplayer, ads and analytics

These requests are classified and listed, never packaged. A game that needs them
is reported as `OFFLINE_WITH_LIMITATIONS` or `ONLINE_REQUIRED`; it is not
silently presented as fully offline.

## Known incompatible cases

- Games whose entry point is chosen by a login, a purchase or a region check.
- Games that rely on a WebSocket, WebRTC or a matchmaking server for the core
  loop.
- Games that load most assets from a signed URL with a short lifetime.
- Games that use a native browser extension, Flash, Java or a desktop plugin.
- Games with an anti-bot check that blocks automated HTTP clients.
- Games larger than 4 GiB, a single file larger than 512 MiB, or more than
  20 000 files.
- Games whose JavaScript computes every asset URL from opaque data with no
  observed request (for example a first run before the player picks a mode).
- Games that require HTTP-only cookies for asset access, because the custom
  runtime scheme cannot send them.

## Verification status

The analyzer, packaging pipeline and extension build are covered by automated
tests, including a local itch-style fixture with an iframe, inner game, module
imports, a worker, a service worker precache list and a WASM module. The Chrome
extension itself was built but not loaded in Chrome in this environment, and the
desktop window was not started here (no display server). Deep analysis therefore
has not been observed against a live site in this environment; the network
capture code compiles and is type checked, and its merge path is unit tested with
recorded request objects.

## See also

- [LIMITATIONS.md](LIMITATIONS.md) for the complete list of limits.
- [ARCHITECTURE.md](ARCHITECTURE.md) for the system design.
- [TESTING.md](TESTING.md) for the manual test plan.
