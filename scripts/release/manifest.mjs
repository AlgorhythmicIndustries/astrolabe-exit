// Writes dist/release-manifest.json and dist/SHA256SUMS for the files a
// person downloads, plus the app payload (app.asar) that every platform
// shares and that rebuilders compare.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const desktop = '/src/desktop';
const dist = join(desktop, 'dist');
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));
const electron = JSON.parse(
  readFileSync(join(desktop, 'node_modules/electron/package.json'), 'utf8'),
).version;
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

const downloads = readdirSync(dist)
  .filter((name) => /\.(AppImage|dmg|exe|zip)$/.test(name))
  .sort()
  .map((file) => ({
    file,
    platform: /\.AppImage$/.test(file) ? 'linux' : /\.dmg$/.test(file) ? 'mac' : 'windows',
    size: statSync(join(dist, file)).size,
    sha256: sha256(join(dist, file)),
  }));
if (downloads.length === 0) throw new Error('no release files in dist/');

const manifest = {
  name: 'Astrolabe Exit',
  version: pkg.version,
  commit: process.env.COMMIT,
  sourceDateEpoch: Number(process.env.SOURCE_DATE_EPOCH),
  // The build environment: scripts/release/Dockerfile at this commit.
  builderImage: readFileSync('/src/scripts/release/image.txt', 'utf8').trim(),
  squashfsTools: '1:4.5.1-1',
  electron,
  appAsarSha256: sha256(join(dist, 'linux-unpacked/resources/app.asar')),
  downloads,
};
writeFileSync(join(dist, 'release-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(
  join(dist, 'SHA256SUMS'),
  downloads.map((d) => `${d.sha256}  ${d.file}\n`).join('') +
    `${manifest.appAsarSha256}  app.asar\n`,
);
console.log(JSON.stringify(manifest, null, 2));
