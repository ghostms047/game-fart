#!/usr/bin/env node
/**
 * Registers the Game Fart native messaging host for Chrome on Windows.
 *
 * Usage (development):
 *   node tools/install-native-host.mjs --install --extension-id=<32 letters>
 *
 * Usage (packaged app):
 *   node tools/install-native-host.mjs --install --extension-id=<id> --exe="C:\Program Files\Game Fart\Game Fart.exe"
 *
 * Chrome can only start an .exe from a native messaging manifest, so this script
 * compiles tools/host-launcher.cs with the C# compiler that ships with Windows.
 * The launcher reads a small conf file and pipes stdio to GameFart.exe
 * --native-host. Everything is written under %LOCALAPPDATA%\GameFart and the
 * current user's Chrome registry key.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST_NAME = 'com.gamefart.host';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function fail(message) {
  console.error(`Game Fart: ${message}`);
  process.exit(1);
}

function argValue(name) {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : null;
}

function findCsc() {
  const windir = process.env['WINDIR'] ?? 'C:\\Windows';
  const candidates = [
    path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  try {
    const where = execFileSync('where.exe', ['csc.exe'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
    if (where[0]) return where[0];
  } catch {
    // Not on PATH.
  }
  return null;
}

const installing = process.argv.includes('--install');
const uninstalling = process.argv.includes('--uninstall');
if (!installing && !uninstalling) fail('use --install or --uninstall.');

if (process.platform !== 'win32') {
  fail('native messaging registration is only implemented for Windows.');
}

const dataDir = path.join(process.env['LOCALAPPDATA'] ?? os.homedir(), 'GameFart', 'native');
const manifestPath = path.join(dataDir, `${HOST_NAME}.json`);
const launcherPath = path.join(dataDir, 'GameFartHost.exe');
const registryKey = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`;

if (uninstalling) {
  try {
    execFileSync('reg.exe', ['delete', registryKey, '/f'], { stdio: 'ignore' });
    console.log('Removed the Chrome native messaging host registration.');
  } catch {
    console.log('The Chrome native messaging host was not registered.');
  }
  for (const file of [manifestPath, launcherPath]) rmSync(file, { force: true });
  process.exit(0);
}

const extensionId = argValue('extension-id');
if (!extensionId || !/^[a-p]{32}$/.test(extensionId)) {
  fail('pass --extension-id=<32 letters a-p> from chrome://extensions (Developer mode → Game Fart id).');
}

let appExe = argValue('exe');
let appArgs = '--native-host';
if (!appExe) {
  appExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (!existsSync(appExe)) {
    fail('electron.exe was not found. Run "npm install" or pass --exe="C:\\path\\Game Fart.exe".');
  }
  appArgs = `"${path.join(root, 'apps', 'desktop')}" --native-host`;
} else if (!existsSync(appExe)) {
  fail(`the executable does not exist: ${appExe}`);
}

mkdirSync(dataDir, { recursive: true });
writeFileSync(path.join(dataDir, 'GameFartHost.conf'), `${appExe}\n${appArgs}\n`, 'utf8');

const source = path.join(root, 'tools', 'host-launcher.cs');
const csc = findCsc();
if (!csc) {
  fail('the .NET Framework C# compiler (csc.exe) was not found. Install .NET Framework 4 or build GameFartHost.exe from tools/host-launcher.cs.');
}
try {
  execFileSync(csc, ['/nologo', '/target:exe', `/out:${launcherPath}`, source], { stdio: 'inherit' });
} catch (error) {
  fail(`the launcher could not be compiled: ${error.message}`);
}

const manifest = {
  name: HOST_NAME,
  description: 'Game Fart desktop bridge',
  path: launcherPath,
  type: 'stdio',
  allowed_origins: [`chrome-extension://${extensionId}/`],
};
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

try {
  execFileSync('reg.exe', ['add', registryKey, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], { stdio: 'ignore' });
} catch (error) {
  fail(`the registry key could not be written: ${error.message}`);
}

console.log('Game Fart native host installed.');
console.log(`  launcher: ${launcherPath}`);
console.log(`  target:   ${appExe} ${appArgs}`);
console.log(`  manifest: ${manifestPath}`);
console.log('Restart Chrome, then reload the extension.');
copyFileSync(source, path.join(dataDir, 'host-launcher.cs'));
