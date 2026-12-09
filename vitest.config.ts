import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const pkg = (name: string) => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@game-fart/shared': pkg('shared'),
      '@game-fart/package-format': pkg('package-format'),
      '@game-fart/analyzer': pkg('analyzer'),
      '@game-fart/save-system': pkg('save-system'),
      '@game-fart/native-messaging': pkg('native-messaging'),
      '@game-fart/shortcut-manager': pkg('shortcut-manager'),
    },
  },
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts', 'tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
