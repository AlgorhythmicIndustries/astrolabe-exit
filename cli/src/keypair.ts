import { createKeyPairSignerFromBytes } from '@solana/kit';
import { readFileSync } from 'node:fs';
import { isMlDsaKeyFile, mlDsaSignerFromKeyFile, type ExitSigner } from './mlDsa.js';

export async function keypairFromFile(path: string): Promise<ExitSigner> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(
      `Unable to read keypair at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (isMlDsaKeyFile(raw)) return mlDsaSignerFromKeyFile(raw);
  if (!Array.isArray(raw)) {
    throw new Error(`Keypair at ${path} is not a JSON byte array.`);
  }
  return createKeyPairSignerFromBytes(Uint8Array.from(raw as number[]));
}
