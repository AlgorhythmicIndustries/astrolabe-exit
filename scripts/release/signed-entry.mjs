// Records one code-signed download (Mac or Windows) for the release, after
// checking that the app code inside it is exactly the reproducible build's.
//
//   node scripts/release/signed-entry.mjs <platform> <file> <app.asar inside it> \
//     <reproducible app.asar> <publisher> <out.json>
//
// A signed file cannot be rebuilt byte for byte (the signature carries a
// timestamp), so rebuilders compare its app.asar instead. This script stops
// the release if that app.asar differs from the one the Linux build made.
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const [platform, file, asar, reproducibleAsar, publisher, out] = process.argv.slice(2);
if (!out) throw new Error('usage: signed-entry.mjs <platform> <file> <asar> <reproducible asar> <publisher> <out.json>');
if (!['mac', 'windows'].includes(platform)) throw new Error(`unknown platform ${platform}`);
if (!publisher.trim()) throw new Error('no publisher: the file is not signed');

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const appAsarSha256 = sha256(asar);
const expected = sha256(reproducibleAsar);
if (appAsarSha256 !== expected) {
  throw new Error(`${platform} app.asar ${appAsarSha256} differs from the reproducible ${expected}`);
}

const entry = {
  file: basename(file),
  platform,
  size: statSync(file).size,
  sha256: sha256(file),
  publisher: publisher.trim(),
  appAsarSha256,
};
writeFileSync(out, `${JSON.stringify(entry, null, 2)}\n`);
console.log(JSON.stringify(entry, null, 2));
