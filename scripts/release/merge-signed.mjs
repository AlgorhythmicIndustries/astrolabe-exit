// Adds the code-signed downloads to the release manifest and lists their
// fingerprints in SHA256SUMS-signed. SHA256SUMS itself keeps only the files
// anyone can rebuild byte for byte, so a rebuilder's SHA256SUMS still equals
// the release's.
//
//   node scripts/release/merge-signed.mjs <release dir> [signed-entry.json ...]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, ...entries] = process.argv.slice(2);
if (!dir) throw new Error('usage: merge-signed.mjs <release dir> [entry.json ...]');
const manifestPath = join(dir, 'release-manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

const signed = entries.map((path) => JSON.parse(readFileSync(path, 'utf8')));
for (const entry of signed) {
  if (entry.appAsarSha256 !== manifest.appAsarSha256) {
    throw new Error(`${entry.file}: app.asar differs from the reproducible build`);
  }
}

manifest.downloads = [
  ...manifest.downloads
    .filter((d) => !signed.some((s) => s.file === d.file))
    .map((d) => ({ ...d, reproducible: d.reproducible ?? true, publisher: d.publisher ?? null })),
  ...signed.map(({ appAsarSha256: _, ...d }) => ({ ...d, reproducible: false })),
];
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
if (signed.length > 0) {
  writeFileSync(
    join(dir, 'SHA256SUMS-signed'),
    signed.map((d) => `${d.sha256}  ${d.file}\n`).join(''),
  );
}
console.log(JSON.stringify(manifest, null, 2));
