/**
 * ML-DSA-44 exit keys (SIMD-0759 typed signers). SWITCHED OFF: Solana has not
 * activated v2 transactions, so such a key cannot sign anything yet, and its
 * address rules could still change before it can.
 *
 * To switch on, once SIMD-0759 and SIMD-0742 (8 KB transactions) are active on
 * mainnet: re-check the derivation, context and wire format against the final
 * SIMD, run a full exit on mainnet, then set ACTIVE_ON_MAINNET to true.
 *
 * The program needs no change: a typed signer reaches it as an ordinary
 * signer, registered as key type 0 like an Ed25519 key.
 */
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { createHash } from 'node:crypto';
import { getAddressEncoder, getProgramDerivedAddress, type Address, type KeyPairSigner } from '@solana/kit';
import { SYSTEM_PROGRAM_ADDRESS } from './constants.js';

const ACTIVE_ON_MAINNET = false;

/** ASTROLABE_TEST_ML_DSA=1 is for tests against a validator that has v2 transactions. */
export function mlDsaEnabled(): boolean {
  return ACTIVE_ON_MAINNET || process.env.ASTROLABE_TEST_ML_DSA === '1';
}

export const ML_DSA_44_SCHEME = 1;
/** SIMD-0759 "Key derivation": a seed gives the same address in every wallet. */
const KEY_DERIVATION_TAG = 'solana-ml-dsa-44-key-derive-v1';
const KEY_FILE_FORMAT = 'astrolabe-exit-key/ml-dsa-44';

export type MlDsaSigner = {
  scheme: typeof ML_DSA_44_SCHEME;
  address: Address;
  bump: number;
  publicKey: Uint8Array;
  /** The address is the signing context, so a signature is valid for this address only. */
  sign: (message: Uint8Array) => Uint8Array;
};

/** Any key that can hold Escape, or pay for an exit. */
export type ExitSigner = KeyPairSigner | MlDsaSigner;

export function isMlDsaSigner(signer: ExitSigner): signer is MlDsaSigner {
  return 'scheme' in signer && signer.scheme === ML_DSA_44_SCHEME;
}

function sha256(...parts: Uint8Array[]): Uint8Array {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return new Uint8Array(hash.digest());
}

export async function mlDsaSignerFromSeed(seed: Uint8Array): Promise<MlDsaSigner> {
  if (seed.length !== 32) throw new Error('An ML-DSA-44 key seed is 32 bytes.');
  const { publicKey, secretKey } = ml_dsa44.keygen(sha256(Buffer.from(KEY_DERIVATION_TAG), seed));
  const [address, bump] = await getProgramDerivedAddress({
    programAddress: SYSTEM_PROGRAM_ADDRESS,
    seeds: ['typed-signer', Uint8Array.of(ML_DSA_44_SCHEME), sha256(publicKey)],
  });
  const context = new Uint8Array(getAddressEncoder().encode(address));
  return {
    scheme: ML_DSA_44_SCHEME,
    address,
    bump,
    publicKey,
    sign: (message) => ml_dsa44.sign(message, secretKey, { context }),
  };
}

/** The key file. Labelled, so it cannot be mistaken for a 64-byte Ed25519 keypair. */
export function mlDsaKeyFileText(seed: Uint8Array, address: Address): string {
  return `${JSON.stringify({ format: KEY_FILE_FORMAT, address, seed: Buffer.from(seed).toString('hex') }, null, 2)}\n`;
}

export function isMlDsaKeyFile(parsed: unknown): parsed is { seed: unknown; address: unknown } {
  return typeof parsed === 'object' && parsed !== null && (parsed as { format?: unknown }).format === KEY_FILE_FORMAT;
}

export async function mlDsaSignerFromKeyFile(parsed: { seed: unknown; address: unknown }): Promise<MlDsaSigner> {
  if (!mlDsaEnabled()) throw new Error('ML-DSA-44 exit keys do not work on Solana yet. Use your Ed25519 exit key.');
  if (typeof parsed.seed !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.seed)) {
    throw new Error('This ML-DSA-44 key file is damaged: its seed is not 32 bytes of hex.');
  }
  const signer = await mlDsaSignerFromSeed(new Uint8Array(Buffer.from(parsed.seed, 'hex')));
  // Catches a damaged file, and a copy of this app that derives addresses differently.
  if (signer.address !== parsed.address) {
    throw new Error(`This ML-DSA-44 key file names ${String(parsed.address)}, but its seed gives ${signer.address}.`);
  }
  return signer;
}
