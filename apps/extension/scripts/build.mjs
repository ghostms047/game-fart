import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outdir = path.join(root, 'dist');

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

const shared = {
  bundle: true,
  platform: 'browser',
  target: 'chrome116',
  format: 'esm',
  sourcemap: false,
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
};

await build({
  ...shared,
  entryPoints: [path.join(root, 'src/background.ts')],
  outfile: path.join(outdir, 'background.js'),
});

await build({
  ...shared,
  entryPoints: [path.join(root, 'src/popup.ts')],
  outfile: path.join(outdir, 'popup.js'),
});

for (const file of ['manifest.json', 'popup.html', 'popup.css']) {
  await cp(path.join(root, 'src', file), path.join(outdir, file));
}

console.log('Extension built in apps/extension/dist');
