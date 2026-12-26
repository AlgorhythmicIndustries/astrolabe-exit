/** Run with: npm test */
import assert from 'node:assert/strict';
import { checkWords, keyFromWords, newWords, slip10Ed25519, EXIT_KEY_PATH, SAFE_WALLET_PATH } from '../src/keys.js';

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

console.log('keys tests passed');
