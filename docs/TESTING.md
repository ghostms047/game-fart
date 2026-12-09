# Testing

## Automated

```bash
npm run typecheck    # strict TypeScript for every workspace
npm run lint         # ESLint (typescript-eslint)
npm test             # Vitest: unit + integration
npm run build        # desktop main/preload/renderer + extension
```

Covered by `npm test`:

| Area | Tests |
| --- | --- |
| SHA-256, DGF write/read, tamper detection, traversal, extra entries, embedded saves | `packages/package-format` |
| HTML/CSS/JS scanning, iframe selection, resource limit, offline classification, rewriting, shim | `packages/analyzer` |
| Snapshot validation, providers, slots, overwrite, rename, delete, backups, prune, corrupted file | `packages/save-system` |
| Native messaging framing, fragmented messages, malformed requests, handler errors, events | `packages/native-messaging` |
| Shortcut argument validation, PowerShell escaping, absolute path checks | `packages/shortcut-manager` |
| Package → install → export → uninstall; ZIP import; traversal rejection; HTTP analyze → package → install | `tests/integration.test.ts` |

The integration test serves `test-games/html5-test-game` on `127.0.0.1`, runs the real analyzer with the real
Node fetcher, builds a real DGF, installs it, and checks the rewritten HTML and offline shim.

## Manual checklist (Windows)

The numbers follow the original acceptance list. Items marked *(automated)* are already covered by tests.

1. **Desktop startup** – `npm start`. The window shows Library, All Games, Downloads, Saves, Settings.
2. **Extension loading** – load `apps/extension/dist` unpacked, pin the action.
3. **Native messaging** – install the host, open the popup, click Analyze: no "host not installed" error.
4. **Game analysis** – serve the test game on localhost, analyze it: resource count and kinds appear.
5. **Resource graph** *(automated)* – HTML, CSS, JS and JSON are followed; depths increase.
6. **Package creation** *(automated)* – Download on a ready game writes a `.dgf` in the download folder.
7. **DGF validation** *(automated)* – edit a byte in a package: import must refuse it with an integrity error.
8. **Import** – drag a `.dgf` onto the Library; the game appears.
9. **Export** *(automated)* – detail → Export with saves; re-import the exported file.
10. **Runtime launch** – Play: the game opens in its own window, not in Chrome.
11. **localStorage** – change volume/theme in the test game, close the window, Play again: values stay.
12. **IndexedDB** – add coins and a sword, close, replay: coins, level and inventory return.
13. **Save creation** – with the game running, Saves → Slot 1 → Save.
14. **Save loading** – change progress, Load Slot 1: the game restarts with the saved values.
15. **Multiple slots** – save different values in slots 1–3, load each in turn.
16. **Auto save** – set the interval to 1 minute, play, wait: the auto slot appears.
17. **Backup** – Back up now; a timestamped entry appears under Backups.
18. **Restore** *(automated store level)* – Restore a backup, check the values.
19. **Corrupted package** *(automated)* – see 7.
20. **Path traversal** *(automated)* – a manifest with `../` is rejected.
21. **Shortcut** – More → Create desktop shortcut: a `.lnk` appears in `Game Fart\shortcuts`.
22. **Shortcut launch** – close Game Fart, double-click the shortcut: the app opens and starts that game.
23. **Shortcut repair** – move the Game Fart folder, Settings → Repair shortcuts, double-click again.
24. **Private Games** – More → Hide: the game leaves Library, appears under All Games → Hidden.
25. **Private shortcut** – press the configured chord in the app: the Private panel opens. Change it in
    Settings and confirm the old chord no longer works. With global hotkeys enabled, test an
    accelerator-style chord from another app.

Also check: uninstall removes shortcut, files, saves and backups; Clear cache reports freed bytes; changing
the library folder moves everything and relaunches.
