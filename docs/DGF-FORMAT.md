# DGF package format

DGF means **Game Fart Game**. A `.dgf` file is a ZIP container with a fixed layout and a versioned
manifest. The extension of the container is `.dgf`, but the bytes are a normal ZIP (`PK\x03\x04`), so any
ZIP tool can inspect it.

## Container layout

```
manifest.json                 the manifest, see below
files/<path>                  every game file, POSIX paths, no "..", no drive letters
saves/snapshot.json           optional: one saved state (SaveSnapshot v1)
saves/backups.json            optional: list of versioned save states
```

Only those entries are allowed. A package with any other entry is rejected, because a reader must never
extract something the manifest does not describe.

## Manifest

```json
{
  "format": "DGF",
  "formatVersion": 1,
  "gameId": "drift-hunters",
  "name": "Drift Hunters",
  "version": "2026-12-09",
  "engine": "html5",
  "entryPoint": "index.html",
  "createdAt": "2026-12-09T10:42:00.000Z",
  "offlineCompatible": true,
  "offlineStatus": "offline-ready",
  "pageUrl": "https://example.com/game",
  "description": "Packaged from example.com with Game Fart.",
  "thumbnail": "assets/cover.png",
  "files": [
    { "path": "index.html", "size": 812, "sha256": "…64 hex…", "kind": "html", "sourceUrl": "https://example.com/game/" }
  ],
  "totalSize": 193273528,
  "saveDataIncluded": true,
  "backupsIncluded": false,
  "metadata": { "adapter": "generic", "warnings": "…" }
}
```

- `gameId` must match `^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$`. It is used in URLs, folder names and shortcut
  arguments.
- `entryPoint` must be a safe relative HTML path and must appear in `files`.
- `offlineStatus` is one of `offline-ready`, `partial`, `not-compatible`, `unknown`. `offlineCompatible`
  is kept for older readers and is true for ready and partial packages.
- `thumbnail` is a file path inside the package, used by the library.
- `files[].sha256` is the SHA-256 of the uncompressed bytes.
- `totalSize` must equal the sum of all file sizes.

## Integrity and validation

On import the desktop app:

1. Checks the ZIP signature and the 4 GiB size cap.
2. Reads `manifest.json` and validates every field, path and hash format.
3. Rejects unsafe paths (`..`, absolute paths, backslashes, drive letters), duplicate paths and an entry
   point that is not listed.
4. Rejects unexpected ZIP entries.
5. Recomputes SHA-256 and the size of every file and compares them with the manifest.
6. Checks the total size again, then extracts into a temporary folder using normalized paths that are
   verified to stay inside the game folder.
7. Replaces an older installation only after extraction succeeds.

Any failure leaves the existing installation untouched and returns a readable message.

## Versioning

`formatVersion` is an integer. A reader must refuse a version it does not know (the desktop app reports
"Package format version N is not supported"). New optional fields can be added inside a version; unknown
fields are ignored. Breaking layout changes need a new version and a new reader.

## Export

Export rebuilds a package from the installed files and the stored manifest, and can add:

- the latest save snapshot (`saveDataIncluded`),
- save slots and the ten newest backups (`backupsIncluded`).

The result is validated by the same reader, so an exported package is always a valid DGF.
