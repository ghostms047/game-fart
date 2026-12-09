# Limitations (and why)

Game Fart implements the closest correct behaviour where a requirement cannot be met exactly. Every item
below is a known edge, not a hidden failure.

## Runtime and storage

1. **Cookies on a custom scheme.** Chromium does not treat `gamefart://` as an HTTP origin for cookie
   storage. Game Fart captures and restores cookies that JavaScript can read (`document.cookie`). HTTP-only
   cookies set by the original server are not captured. localStorage, IndexedDB and Cache Storage are the
   reliable save mechanisms and are fully supported.
2. **Service workers.** The scheme is registered with `allowServiceWorkers`, and the persistent partition
   keeps registrations. A game whose service worker precaches HTTP URLs may still fail offline because the
   original URLs do not exist in the runtime. Such games show as partial offline after analysis.
3. **Online features are blocked.** All requests outside `gamefart:` are cancelled. Leaderboards, ads,
   analytics and multiplayer cannot connect. This is deliberate: it keeps a game offline and predictable,
   and the analyzer marks these resources as unavailable instead of pretending they work.
4. **In-memory-only progress cannot be saved.** A game that keeps progress only in JavaScript variables and
   never writes to localStorage/IndexedDB has nothing to capture. The save manager reports which storage
   mechanisms a game actually uses.
5. **Restoring a save reloads the game.** Most games read storage only at start-up. Applying a save rewrites
   storage and reloads the page; this is visible and intentional.

## Analyzer

6. **Static scanning, not execution.** HTML tags, CSS `url()`/`@import`, JS static imports, workers,
   service workers, WebAssembly calls, asset-looking string literals and `fetch`/`XHR` calls are detected
   with a tolerant scanner. URLs assembled at runtime from pieces, generated inside WebAssembly, or only
   requested on a later level cannot be found without running untrusted code. An injected offline shim
   remaps known absolute URLs for `fetch`, `XMLHttpRequest`, `Worker`, `SharedWorker` and service worker
   registration; it does not patch every API.
7. **Deep analysis needs a page reload.** "Analyze Deeper" reloads the active tab and records network
   requests with `chrome.webRequest` for up to 15 seconds. It observes; it does not modify headers, cookies
   or responses. Requests after that window, service worker background requests and Cache Storage reads with
   no network call are not seen. The extension has not been loaded into Chrome in this environment, so this
   flow was type checked and its merge path was tested with recorded requests, but not run against a live
   page here.
8. **Sizes are estimates.** Sizes come from `Content-Length`, a browser observation or a downloaded body. A
   server that hides `Content-Length` and refuses `HEAD` gives an unknown size; the estimate is then too low.
9. **Engine detection is a heuristic.** An API call gives high confidence, a file name gives medium, and
   anything else is low. A renamed engine file shows as custom canvas or WebGL. Game Fart never claims an
   engine from a name alone.
10. **External services are reported, not packaged.** Analytics, ad, tracking, authentication and
    multiplayer hosts are classified and listed in the download plan. Removing them can make a game show as
    "with limitations", which is the honest result.
11. **Some servers refuse automated requests.** A 401/403 is reported as restricted and is never bypassed.
    itch.io downloads that require an account or payment stay unavailable. Import the creator's ZIP locally
    if you legitimately have it.
12. **Adapters are hints.** They recognise containers and clean names. They cannot grant access or add
    site-specific bypass rules.
13. **Browser cookies are not sent to the downloader.** The extension analyzes with your existing Chrome
   session, but the desktop downloader uses its own HTTP client without those cookies. A resource that
   only loads with a browser session is reported as unavailable at download time and the package is marked
   partial. Game Fart never asks you to paste session cookies.

## Packages

14. **ZIP limits are checked after decompression.** The 4 GiB total, 512 MiB per file and 20 000 file limits
    are enforced, and the container size is checked first, but `fflate`'s synchronous unzip does not expose
    streaming limits. A hostile, highly compressed ZIP could allocate memory before the limit check stops
    it. Only import packages you trust or that Game Fart produced.
15. **No streaming package creation.** Files are held in memory while a package is built, so very large
    games need enough RAM. The 4 GiB cap keeps this bounded but not small.
16. **No compression tuning UI.** Media is stored without deflate; everything else uses level 6.

## Windows integration

17. **`.lnk` creation needs Windows.** The shortcut manager calls PowerShell `WScript.Shell` with
    `execFile` (no shell string). On other platforms the favorite star works, but the shortcut action
    explains that Windows is required. This build was tested on Linux, so `.lnk` creation and launching
    were not executed; the script construction and argument validation are unit tested.
18. **Global hotkey is one accelerator.** Electron global shortcuts take one key plus modifiers. The
    default `Ctrl+Z+X` sequence works while Game Fart has focus. For a global hotkey use something like
    `Ctrl+Shift+P`; the app tells you when a sequence cannot be registered globally.
19. **Hiding is not encryption.** Private Games keeps hidden games out of the normal library. Files stay
    plain on disk and anyone with access to the PC can read them. The UI does not claim otherwise.
20. **Code signing.** No installer or signature is produced here. `electron-builder` is configured, but
    running it needs a Windows machine and a certificate.

## App lifecycle

21. **Single desktop instance.** Shortcuts and the browser bridge talk to the one running desktop process.
    The native host starts it when it is closed. Two desktop instances are prevented by Electron's single
    instance lock.
22. **Library move restarts the app.** Moving the library closes the database, moves the folders, updates
    settings and relaunches, which is safer than hot-swapping open file handles.
23. **sql.js is in-memory.** The database is small (metadata only) and exported atomically, but a crash
    between writes can lose the last few hundred milliseconds of metadata changes. Game files and saves are
    written directly and are not affected.

## Desktop smoke testing

The Electron binary is not downloaded automatically in this environment (npm install scripts are blocked),
and there is no display server. The main process, preload and renderer were built and type checked, but the
window itself was not opened here. Follow [TESTING.md](TESTING.md) on Windows.
