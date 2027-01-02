import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// The release build sets the clock to the commit's time. The app warns when its
// copy is old; a development build has no date and never warns.
const epoch = process.env.SOURCE_DATE_EPOCH;
if (epoch && !/^\d+$/.test(epoch)) throw new Error(`SOURCE_DATE_EPOCH is not a number: ${epoch}`);
const shared = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: 'linked',
  logLevel: 'warning',
  define: { __BUILD_EPOCH__: epoch || 'null' },
  // One copy of @solana/kit: the CLI's, the build its tests run against.
  alias: { '@solana/kit': join(root, '../cli/node_modules/@solana/kit') },
};
await build({ ...shared, entryPoints: { main: 'src/main.ts', preload: 'src/preload.ts', e2e: 'src/e2e.ts' }, outdir: 'build', outExtension: { '.js': '.cjs' } });

const fonts = join(root, 'renderer/fonts');
mkdirSync(fonts, { recursive: true });
for (const [pkg, variants] of [
  ['@fontsource-variable/besley', ['wght']],
  ['@fontsource-variable/instrument-sans', ['wght']],
  ['@fontsource/atkinson-hyperlegible-mono', ['400', '500']],
]) {
  const name = pkg.split('/')[1];
  const source = join(root, 'node_modules', pkg);
  for (const variant of variants) {
    const file = `${name}-latin-${variant}-normal.woff2`;
    cpSync(join(source, 'files', file), join(fonts, file));
  }
  cpSync(join(source, 'LICENSE'), join(fonts, `${name}-LICENSE.txt`));
}
console.log('built');
