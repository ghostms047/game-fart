import path from 'node:path';

export interface LibraryLayout {
  root: string;
  games: string;
  saves: string;
  backups: string;
  cache: string;
  shortcuts: string;
  database: string;
  logs: string;
  transfers: string;
  thumbnails: string;
  dbFile: string;
}

export function libraryLayout(root: string): LibraryLayout {
  return {
    root,
    games: path.join(root, 'games'),
    saves: path.join(root, 'saves'),
    backups: path.join(root, 'backups'),
    cache: path.join(root, 'cache'),
    shortcuts: path.join(root, 'shortcuts'),
    database: path.join(root, 'database'),
    logs: path.join(root, 'logs'),
    transfers: path.join(root, 'transfers'),
    thumbnails: path.join(root, 'cache', 'thumbnails'),
    dbFile: path.join(root, 'database', 'game-fart.sqlite'),
  };
}

export function defaultLibraryRoot(homeDir: string): string {
  return path.join(homeDir, 'Game Fart');
}

export function safeFileStem(name: string, fallback = 'game'): string {
  const stem = name
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return stem.length > 0 ? stem : fallback;
}
