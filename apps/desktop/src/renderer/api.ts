import type { DesktopApi } from '../shared/api.js';

declare global {
  interface Window {
    gameFart: DesktopApi;
  }
}

export const api: DesktopApi = window.gameFart;

export function assetUrl(gameId: string, relativePath: string): string {
  const encoded = relativePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `gamefart-asset://${gameId}/${encoded}`;
}
