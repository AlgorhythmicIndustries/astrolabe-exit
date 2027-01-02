import { createKeyPairSignerFromBytes } from '@solana/kit';
import { readFileSync } from 'node:fs';
import { isMlDsaKeyFile, mlDsaSignerFromKeyFile, mlDsaStatus, type ExitSigner } from './mlDsa.js';
import type { ExitRpc } from './rpc.js';

/** `rpc` is asked whether the network accepts ML-DSA-44 keys; other key files do not need it. */
export async function keypairFromFile(path: string, rpc?: Pick<ExitRpc, 'getAccountInfo'>): Promise<ExitSigner> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(
      `Unable to read keypair at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (isMlDsaKeyFile(raw)) {
    if (!rpc) throw new Error(`The ML-DSA-44 key at ${path} cannot be used here.`);
    const status = await mlDsaStatus(rpc);
    if (status === 'unsupported') throw new Error('This version does not support ML-DSA-44 exit keys. Get the newest version, or use your Ed25519 exit key.');
    if (status === 'inactive') throw new Error('This network has not activated ML-DSA-44 keys yet. Use your Ed25519 exit key.');
    return mlDsaSignerFromKeyFile(raw);
  }
  if (!Array.isArray(raw)) {
    throw new Error(`Keypair at ${path} is not a JSON byte array.`);
  }
  return createKeyPairSignerFromBytes(Uint8Array.from(raw as number[]));
}
