/**
 * Exit key creation and the 12-word backup.
 *
 * Words are standard BIP39 (English, 128-bit). The key is derived with
 * SLIP-0010 Ed25519 along EXIT_KEY_PATH. The path is deliberately not a wallet
 * app's default (m/44'/501'/0'/0'), so typing these words into a wallet app does
 * not open a wallet at the exit key's address: the words are for this app only.
 */
import { createHmac } from 'node:crypto';
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import {
  createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes,
  getAddressEncoder,
  type KeyPairSigner,
} from '@solana/kit';
import { mlDsaKeyFileText, mlDsaSignerFromSeed, type ExitSigner } from '../../cli/src/mlDsa.js';

/** m/44'/501'/7000'/0' — all hardened, as SLIP-0010 Ed25519 requires. */
export const EXIT_KEY_PATH = [44, 501, 7000, 0] as const;
/**
 * m/44'/501'/7001'/0': the seed of an ML-DSA-44 exit key. Its own path, so the
 * file of one key never holds the secret of the other.
 */
export const ML_DSA_EXIT_KEY_PATH = [44, 501, 7001, 0] as const;
/**
 * m/44'/501'/0'/0': the first account Phantom and Solflare open from 12 words.
 * The paper safe wallet uses it on purpose, so its words work in a wallet app.
 */
export const SAFE_WALLET_PATH = [44, 501, 0, 0] as const;
export const WORD_COUNT = 12;

const HARDENED = 0x80000000;

/** SLIP-0010 Ed25519 private key (32-byte seed) for an all-hardened path. */
export function slip10Ed25519(seed: Uint8Array, path: readonly number[]): Uint8Array {
  let digest = createHmac('sha512', 'ed25519 seed').update(seed).digest();
  let key = digest.subarray(0, 32);
  let chain = digest.subarray(32);
  for (const index of path) {
    const data = Buffer.alloc(37);
    key.copy(data, 1);
    data.writeUInt32BE((index | HARDENED) >>> 0, 33);
    digest = createHmac('sha512', chain).update(data).digest();
    key = digest.subarray(0, 32);
    chain = digest.subarray(32);
  }
  return new Uint8Array(key);
}

export type ExitKey = {
  signer: ExitSigner;
  /** What the key file holds. */
  fileText: string;
};

/** The exit keys these words can stand for, the kind new keys are made as first. */
export async function exitKeysFromWords(phrase: string, { mlDsa }: { mlDsa: boolean }): Promise<ExitKey[]> {
  const ed25519 = await keyFromWords(phrase);
  // The Solana CLI keypair layout, so the CLI and support tools can read it too.
  const keys: ExitKey[] = [{ signer: ed25519.signer, fileText: `${JSON.stringify([...ed25519.secretKey])}\n` }];
  if (mlDsa) {
    const seed = slip10Ed25519(mnemonicToSeedSync(phrase), ML_DSA_EXIT_KEY_PATH);
    const signer = await mlDsaSignerFromSeed(seed);
    keys.unshift({ signer, fileText: mlDsaKeyFileText(seed, signer.address) });
  }
  return keys;
}

/** An Ed25519 key. `secretKey` is 64 bytes: private seed, then public key. */
export async function keyFromWords(
  phrase: string,
  path: readonly number[] = EXIT_KEY_PATH,
): Promise<{ signer: KeyPairSigner; secretKey: Uint8Array }> {
  const seed = slip10Ed25519(mnemonicToSeedSync(phrase), path);
  const probe = await createKeyPairSignerFromPrivateKeyBytes(seed);
  const secretKey = new Uint8Array(64);
  secretKey.set(seed, 0);
  secretKey.set(getAddressEncoder().encode(probe.address), 32);
  return { signer: await createKeyPairSignerFromBytes(secretKey), secretKey };
}

export function newWords(): string[] {
  return generateMnemonic(wordlist, 128).split(' ');
}

export type WordCheck =
  | { ok: true; phrase: string }
  | { ok: false; reason: 'count' | 'unknown-word' | 'checksum'; position?: number };

/**
 * Normalises what a person typed. Every BIP39 word is unique in its first four
 * letters, so a word cut short to four or more letters is completed.
 */
export function checkWords(input: string[]): WordCheck {
  const words = input.map((word) => word.normalize('NFKD').trim().toLowerCase()).filter(Boolean);
  if (words.length !== WORD_COUNT) return { ok: false, reason: 'count' };
  const resolved: string[] = [];
  for (const [index, word] of words.entries()) {
    if (wordlist.includes(word)) {
      resolved.push(word);
      continue;
    }
    const candidates = word.length >= 4 ? wordlist.filter((entry) => entry.startsWith(word)) : [];
    if (candidates.length !== 1) return { ok: false, reason: 'unknown-word', position: index + 1 };
    resolved.push(candidates[0]);
  }
  const phrase = resolved.join(' ');
  if (!validateMnemonic(phrase, wordlist)) return { ok: false, reason: 'checksum' };
  return { ok: true, phrase };
}
