import path from 'node:path';
import { spawn } from 'node:child_process';
import { app, BrowserWindow, dialog, globalShortcut, Menu } from 'electron';
import { readLaunchId } from '@game-fart/shortcut-manager';
import type { SettingsRecord } from '@game-fart/shared';
import { registerIpc } from './ipc.js';
import { Logger } from './logger.js';
import { runNativeHost } from './native-host.js';
import { registerGameSchemes } from './runtime.js';
import { AppServices } from './services.js';

const NATIVE_HOST_MODE = process.argv.includes('--native-host');
registerGameSchemes();

let mainWindow: BrowserWindow | null = null;
let services: AppServices | null = null;
let pendingLaunchId: string | null = readLaunchId(process.argv);
let rendererReady = false;
let quitting = false;

function rendererFile(): string {
  return path.join(__dirname, '..', 'renderer', 'index.html');
}

function preloadFile(): string {
  return path.join(__dirname, '..', 'preload', 'index.cjs');
}

function wasmFile(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'sql-wasm.wasm') : path.join(app.getAppPath(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
}

async function createServices(): Promise<AppServices> {
  const userData = app.getPath('userData');
  const executablePath = app.isPackaged ? process.execPath : process.execPath;
  services = await AppServices.create({
    userDataDir: userData,
    homeDir: app.getPath('home'),
    wasmPath: wasmFile(),
    executablePath,
    version: app.getVersion(),
  });
  services.runtime.registerProtocol();
  await services.bridge.start();
  services.subscribe((event) => {
    if (event.type === 'settings-changed') registerPrivateHotkey(event.settings);
  });
  return services;
}

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1040,
    minHeight: 640,
    backgroundColor: '#0c0f0d',
    title: 'Game Fart',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadFile(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void import('electron').then(({ shell }) => shell.openExternal(url));
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  if (!app.isPackaged) {
    window.webContents.on('before-input-event', (event, input) => {
      if (input.key === 'F12' && input.type === 'keyDown') {
        window.webContents.openDevTools({ mode: 'detach' });
        event.preventDefault();
      }
    });
  }
  window.once('ready-to-show', () => {
    window.show();
    if (pendingLaunchId) {
      const gameId = pendingLaunchId;
      pendingLaunchId = null;
      void launchGame(gameId);
    }
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });
  window.webContents.on('did-finish-load', () => {
    rendererReady = true;
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    services?.logger.error('ui.crashed', { reason: details.reason });
    rendererReady = false;
  });
  void window.loadFile(rendererFile()).catch((error: unknown) => {
    services?.logger.error('ui.load-failed', { message: String(error) });
    dialog.showErrorBox('Game Fart could not start', `The user interface could not be loaded.\n\n${String(error)}`);
  });
  mainWindow = window;
  return window;
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function launchGame(gameId: string): Promise<void> {
  if (!services) {
    pendingLaunchId = gameId;
    return;
  }
  try {
    services.db.setKv('lastGameId', gameId);
    await services.launchGame(gameId);
  } catch (error) {
    services.logger.warn('launch.failed', { gameId, message: String(error) });
    services.emit({ type: 'toast', level: 'error', message: `Game Fart could not start that game. ${(error as Error).message}` });
    showWindow();
  }
}

/** Convert Ctrl+Z+X style chords to an Electron accelerator when possible. */
function chordToAccelerator(chord: string): string | null {
  const parts = chord.split('+').map((part) => part.trim()).filter(Boolean);
  const modifiers = new Set(['Ctrl', 'Alt', 'Shift', 'Meta']);
  const keys = parts.filter((part) => !modifiers.has(part));
  if (keys.length !== 1) return null;
  const modifierMap: Record<string, string> = { Ctrl: 'Control', Alt: 'Alt', Shift: 'Shift', Meta: 'Super' };
  const mapped = parts.map((part) => modifierMap[part] ?? part.toUpperCase());
  return mapped.join('+');
}

function registerPrivateHotkey(settings: SettingsRecord): void {
  globalShortcut.unregisterAll();
  if (!settings.globalHotkeysEnabled || settings.privateShortcut.trim() === '') return;
  const accelerator = chordToAccelerator(settings.privateShortcut);
  if (!accelerator) {
    services?.logger.warn('hotkey.sequence-not-global', { chord: settings.privateShortcut });
    services?.emit({
      type: 'toast',
      level: 'warn',
      message: 'A global hotkey needs one key, for example Ctrl+Shift+P. The Ctrl+Z+X sequence works while Game Fart is focused.',
    });
    return;
  }
  const registered = globalShortcut.register(accelerator, () => {
    showWindow();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('gf:event', { type: 'open-private' });
  });
  if (!registered) {
    services?.logger.warn('hotkey.register-failed', { accelerator });
  }
}

function spawnDesktopFromHost(): void {
  const args = process.argv[1] && !app.isPackaged ? [app.getAppPath()] : [];
  const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', cwd: app.getAppPath() });
  child.unref();
}

async function startNativeHost(): Promise<void> {
  const userData = app.getPath('userData');
  const logger = new Logger(path.join(userData, 'logs'));
  app.dock?.hide();
  await runNativeHost({
    bridgeFile: path.join(userData, 'bridge.json'),
    logger,
    spawnDesktop: spawnDesktopFromHost,
  });
}

async function startDesktop(): Promise<void> {
  Menu.setApplicationMenu(null);
  app.setAppUserModelId('dev.gamefart.desktop');

  app.on('second-instance', (_event, argv) => {
    const gameId = readLaunchId(argv);
    if (gameId) void launchGame(gameId);
    else showWindow();
  });

  try {
    await createServices();
  } catch (error) {
    dialog.showErrorBox('Game Fart could not start', (error as Error).message);
    app.exit(1);
    return;
  }
  if (!mainWindow) createMainWindow();
  registerIpc(services!, () => mainWindow);
  registerPrivateHotkey(services!.settings.get());
  services!.logger.info('app.started', { version: app.getVersion(), pid: process.pid });

  if (!pendingLaunchId) {
    const settings = services!.settings.get();
    const lastGameId = services!.db.getKv('lastGameId');
    if (settings.startupBehavior === 'last-game' && lastGameId && services!.db.getGame(lastGameId)) {
      pendingLaunchId = lastGameId;
      const ready = (): void => {
        const window = mainWindow;
        if (!window) return;
        if (rendererReady) {
          const gameId = pendingLaunchId;
          pendingLaunchId = null;
          if (gameId) void launchGame(gameId);
        } else {
          window.once('ready-to-show', ready);
        }
      };
      ready();
    }
  }
}

if (NATIVE_HOST_MODE) {
  app.disableHardwareAcceleration();
  app.whenReady().then(() => {
    void startNativeHost().catch((error: unknown) => {
      process.stderr.write(`Game Fart native host failed: ${String(error)}\n`);
      app.exit(1);
    });
  });
  app.on('window-all-closed', () => app.quit());
} else {
  const hasLock = app.requestSingleInstanceLock();
  if (!hasLock) {
    app.quit();
  } else {
    app.whenReady().then(() => {
      void startDesktop();
    });
    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') app.quit();
    });
    app.on('activate', () => {
      if (mainWindow) showWindow();
    });
    app.on('before-quit', (event) => {
      if (quitting) return;
      event.preventDefault();
      quitting = true;
      globalShortcut.unregisterAll();
      const dispose = services ? services.dispose() : Promise.resolve();
      void dispose
        .catch((error: unknown) => {
          console.error('Game Fart could not close cleanly', error);
        })
        .finally(() => app.exit(0));
    });
  }
}

export { chordToAccelerator };
