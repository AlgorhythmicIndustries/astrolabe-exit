/** Run with: npm test */
import assert from 'node:assert/strict';
import { backupSheetHtml, safeWalletSheetHtml } from '../src/sheet.js';

const words = ['abandon', 'ability', 'able', 'about', 'above', 'absent', 'absorb', 'abstract', 'absurd', 'abuse', 'access', 'accident'];
const address = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const createdAt = new Date('2026-12-26T12:00:00Z');

const wallet = safeWalletSheetHtml({ words, address, createdAt });
for (const word of words) assert.ok(wallet.includes(`>${word}<`), `safe wallet sheet lists ${word}`);
assert.ok(wallet.replace(/\s/g, '').includes(address), 'safe wallet sheet shows the address');
assert.match(wallet, /<title>Astrolabe safe wallet<\/title>/);
assert.match(wallet, /import an existing wallet/);
assert.doesNotMatch(wallet, /Never type these words into a website or a wallet app/);

// The two sheets must not be confused: different titles, opposite advice.
const exit = backupSheetHtml({ words, address, createdAt });
assert.match(exit, /<title>Astrolabe exit key backup<\/title>/);
assert.match(exit, /Never type these words into a website or a wallet app/);

// Words are escaped.
assert.ok(!safeWalletSheetHtml({ words: ['<b>', ...words.slice(1)], address, createdAt }).includes('<b>'));
console.log('sheet tests passed');
