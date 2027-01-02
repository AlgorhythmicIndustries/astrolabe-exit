/**
 * ML-DSA-44 exit keys (SIMD-0759 typed signers). They work only where Solana
 * has activated v2 transactions, so `mlDsaStatus` asks the network.
 *
 * SOLANA HAS NOT ASSIGNED THE FEATURE GATES YET, so FEATURE_GATES is empty and
 * these keys are off everywhere. Once SIMD-0759 and SIMD-0742 (8 KB
 * transactions) name their gates: re-check the derivation, context and wire
 * format against the final SIMD, run a full exit on a network where both are
 * active, and make sure the web app and backend accept off-curve exit keys.
 * Then add both addresses. A release with them turns the keys on by itself when
 * mainnet activates the gates.
 *
 * The program needs no change: a typed signer reaches it as an ordinary
 * signer, registered as key type 0 like an Ed25519 key.
 */
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { createHash } from 'node:crypto';
import { getAddressEncoder, getProgramDerivedAddress, type Address, type KeyPairSigner } from '@solana/kit';
import { SYSTEM_PROGRAM_ADDRESS } from './constants.js';
import type { ExitRpc } from './rpc.js';

/** Every gate must be active. Empty: this build does not support these keys. */
const FEATURE_GATES: readonly Address[] = [];
const FEATURE_PROGRAM_ADDRESS = 'Feature111111111111111111111111111111111111';

/** `unsupported`: this build does not know the gates. `inactive`: the network has not activated them. */
export type MlDsaStatus = 'active' | 'inactive' | 'unsupported';

/**
 * Whether ML-DSA-44 keys can sign on this network. Throws if the network does
 * not answer. ASTROLABE_TEST_ML_DSA=1 skips the check, for tests.
 */
export async function mlDsaStatus(
  rpc: Pick<ExitRpc, 'getAccountInfo'>,
  gates: readonly Address[] = FEATURE_GATES,
): Promise<MlDsaStatus> {
  if (process.env.ASTROLABE_TEST_ML_DSA === '1') return 'active';
  if (gates.length === 0) return 'unsupported';
  const accounts = await Promise.all(gates.map((gate) => rpc.getAccountInfo(gate)));
  // A feature account holds Option<u64>: 1 and the slot once active, 0 while it waits.
  const active = accounts.every((account) => account?.owner === FEATURE_PROGRAM_ADDRESS && account.data[0] === 1);
  return active ? 'active' : 'inactive';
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
