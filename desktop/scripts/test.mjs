// Bundles the unit tests with the app's build settings (one @solana/kit: the CLI's) and runs them.
import { build } from 'esbuild';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tests = readdirSync(join(root, 'tests')).filter((file) => file.endsWith('.test.mts'));
for (const file of tests) {
  const outfile = join(root, 'build/tests', file.replace(/\.mts$/, '.mjs'));
  await build({
    entryPoints: [join(root, 'tests', file)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'warning',
    define: { __BUILD_EPOCH__: 'null' },
    alias: { '@solana/kit': join(root, '../cli/node_modules/@solana/kit') },
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  await import(pathToFileURL(outfile).href);
}
