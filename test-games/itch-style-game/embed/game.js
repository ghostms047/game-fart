import { start } from './engine.js';

const saveKey = 'neon-drift-save';

export async function boot() {
  localStorage.setItem(saveKey, 'level-1');
  const database = indexedDB.open('neon-drift', 1);
  const cache = await caches.open('neon-drift-v1');
  await cache.add('assets/tile.png');

  const worker = new Worker('worker.js');
  worker.postMessage({ type: 'load' });

  const wasm = await WebAssembly.instantiateStreaming(fetch('game.wasm'));
  const levels = await fetch('data/levels.json').then((response) => response.json());

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => undefined);
  }

  start(document.getElementById('game'), { wasm, levels, database });
}

void boot();
