/** Run with: npm test */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { address } from '@solana/kit';
import { createServer } from 'node:http';
import { loadKeyFile, MAINNET, networkMlDsaStatus } from '../src/core.js';
import { checkWords, exitKeysFromWords, keyFromWords, newWords, slip10Ed25519, EXIT_KEY_PATH, SAFE_WALLET_PATH } from '../src/keys.js';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

// SLIP-0010 test vector 1 (Ed25519).
const seed = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
assert.equal(hex(slip10Ed25519(seed, [])), '2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7');
assert.equal(hex(slip10Ed25519(seed, [0])), '68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3');
assert.equal(hex(slip10Ed25519(seed, [0, 1, 2, 2, 1000000000])), '8f94d394a8e8fd6b1bc2f3f49f5c47e385281d5c17e65324b0f62483e37e8793');

// Wallet-app compatibility of the derivation itself: the well-known
// "abandon ... about" phrase at the Phantom default path, which the paper
// safe wallet uses so its words open in a wallet app.
const abandon = `${'abandon '.repeat(11)}about`;
assert.deepEqual([...SAFE_WALLET_PATH], [44, 501, 0, 0]);
const phantom = await keyFromWords(abandon, SAFE_WALLET_PATH);
assert.equal(phantom.signer.address, 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk');

// The exit key path gives a different address from the same words.
const exit = await keyFromWords(abandon);
assert.notEqual(exit.signer.address, phantom.signer.address);
assert.deepEqual([...EXIT_KEY_PATH], [44, 501, 7000, 0]);
assert.equal(exit.secretKey.length, 64);

// Fresh words round-trip, and are deterministic.
const words = newWords();
assert.equal(words.length, 12);
const first = await keyFromWords(words.join(' '));
const second = await keyFromWords(words.join(' '));
assert.equal(first.signer.address, second.signer.address);

// Typing help and mistakes.
assert.deepEqual(checkWords(words.map((w) => ` ${w.toUpperCase()} `)), { ok: true, phrase: words.join(' ') });
assert.deepEqual(checkWords([...abandon.split(' ').slice(0, 11).map((w) => w.slice(0, 4)), 'abou']), { ok: true, phrase: abandon });
assert.deepEqual(checkWords(abandon.split(' ').slice(0, 11)), { ok: false, reason: 'count' });
const typo = abandon.split(' ');
typo[4] = 'abandn';
assert.deepEqual(checkWords(typo), { ok: false, reason: 'unknown-word', position: 5 });
const swapped = abandon.split(' ');
[swapped[0], swapped[11]] = [swapped[11], swapped[0]];
assert.deepEqual(checkWords(swapped), { ok: false, reason: 'checksum' });

// The words stand for an Ed25519 key only, until ML-DSA-44 is switched on.
const dir = mkdtempSync(join(tmpdir(), 'exit-keys-'));
const save = (name: string, text: string) => {
  writeFileSync(join(dir, name), text);
  return join(dir, name);
};
try {
  delete process.env.ASTROLABE_TEST_ML_DSA;
  const off = await exitKeysFromWords(abandon, { mlDsa: false });
  assert.deepEqual(off.map((key) => key.signer.address), [exit.signer.address]);
  assert.equal(off[0].fileText, `${JSON.stringify([...exit.secretKey])}\n`);
  assert.equal((await loadKeyFile(save('ed.json', off[0].fileText), MAINNET)).signer.address, exit.signer.address);

  process.env.ASTROLABE_TEST_ML_DSA = '1';
  const on = await exitKeysFromWords(abandon, { mlDsa: true });
  // Pinned: changing the path or the derivation would lose every key made with it.
  assert.deepEqual(on.map((key) => key.signer.address), ['2wEKRUqdq8TakoUd4DC11S5tzSfV6rVyPKhW9b5uwtz7', exit.signer.address]);
  const file = save('ml.json', on[0].fileText);
  assert.equal((await loadKeyFile(file, MAINNET)).signer.address, on[0].signer.address);
  delete process.env.ASTROLABE_TEST_ML_DSA;
  await assert.rejects(loadKeyFile(file, MAINNET), { code: 'key-too-new' });
} finally {
  delete process.env.ASTROLABE_TEST_ML_DSA;
  rmSync(dir, { recursive: true });
}

// The network's answer about ML-DSA-44, from a stand-in RPC.
const gate = address('txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL');
let value: unknown;
const server = createServer((_request, response) => {
  if (value === 'silent') return;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({ jsonrpc: '2.0', id: '0', result: { context: { slot: 1 }, value } }));
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const stub = { ...MAINNET, rpcUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
const feature = (data: string) => ({ data: [data, 'base64'], owner: 'Feature111111111111111111111111111111111111', lamports: 1, executable: false, rentEpoch: 0, space: 9 });
value = feature('AYCCphoAAAAA');
assert.equal(await networkMlDsaStatus(stub, [gate]), 'active');
value = feature('AAAAAAAAAAAA');
assert.equal(await networkMlDsaStatus(stub, [gate]), 'inactive');
value = null;
assert.equal(await networkMlDsaStatus(stub, [gate]), 'inactive');
value = 'silent';
assert.equal(await networkMlDsaStatus(stub, [gate]), 'unknown');
server.closeAllConnections();
server.close();
assert.equal(await networkMlDsaStatus(stub, [gate]), 'unknown');

console.log('keys tests passed');
