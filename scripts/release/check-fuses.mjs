// Stops a release whose Electron binary does not have the switches set in
// desktop/package.json ("electronFuses"). Reads the packed binary itself, so a
// packaging change that silently drops them is caught.
//
//   node scripts/release/check-fuses.mjs <path to the app's executable or .app>
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const [target] = process.argv.slice(2);
if (!target) throw new Error('usage: check-fuses.mjs <executable or .app>');
const desktop = new URL('../../desktop/', import.meta.url);
// The package does not export its FuseState enum: the wire holds ASCII '0' (off) or '1' (on).
const [OFF, ON] = [0x30, 0x31];
const { FuseV1Options, getCurrentFuseWire } = createRequire(new URL('package.json', desktop))('@electron/fuses');
const wanted = JSON.parse(readFileSync(new URL('package.json', desktop), 'utf8')).build.electronFuses;

const wire = await getCurrentFuseWire(target);
const wrong = [];
for (const [name, on] of Object.entries(wanted)) {
  const option = FuseV1Options[name[0].toUpperCase() + name.slice(1)];
  if (option === undefined) throw new Error(`unknown fuse ${name}`);
  if (wire[option] !== (on ? ON : OFF)) wrong.push(name);
}
if (wrong.length > 0) throw new Error(`${target}: fuses not set: ${wrong.join(', ')}`);
console.log(`fuses set: ${Object.keys(wanted).join(', ')}`);
