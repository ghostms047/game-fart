import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: path.join(__dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  build: {
    outDir: path.join(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    target: 'chrome120',
    sourcemap: false,
  },
  resolve: {
    alias: {
      '@game-fart/shared': path.join(__dirname, '../../packages/shared/src/index.ts'),
      '@game-fart/package-format': path.join(__dirname, '../../packages/package-format/src/index.ts'),
      '@game-fart/analyzer': path.join(__dirname, '../../packages/analyzer/src/index.ts'),
      '@game-fart/save-system': path.join(__dirname, '../../packages/save-system/src/index.ts'),
      '@game-fart/native-messaging': path.join(__dirname, '../../packages/native-messaging/src/index.ts'),
      '@game-fart/shortcut-manager': path.join(__dirname, '../../packages/shortcut-manager/src/index.ts'),
    },
  },
});
