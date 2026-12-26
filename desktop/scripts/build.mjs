import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shared = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: 'linked',
  logLevel: 'warning',
  // One copy of @solana/kit: the CLI's, the build its tests run against.
  alias: { '@solana/kit': join(root, '../cli/node_modules/@solana/kit') },
};
await build({ ...shared, entryPoints: { main: 'src/main.ts', preload: 'src/preload.ts', e2e: 'src/e2e.ts' }, outdir: 'build', outExtension: { '.js': '.cjs' } });

const fonts = join(root, 'renderer/fonts');
mkdirSync(fonts, { recursive: true });
for (const [pkg, file] of [
  ['atkinson-hyperlegible', 'atkinson-hyperlegible-latin-400-normal.woff2'],
  ['atkinson-hyperlegible', 'atkinson-hyperlegible-latin-700-normal.woff2'],
  ['atkinson-hyperlegible-mono', 'atkinson-hyperlegible-mono-latin-400-normal.woff2'],
  ['atkinson-hyperlegible-mono', 'atkinson-hyperlegible-mono-latin-500-normal.woff2'],
]) {
  cpSync(join(root, 'node_modules/@fontsource', pkg, 'files', file), join(fonts, file));
}
console.log('built');
