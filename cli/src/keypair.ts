import { createKeyPairSignerFromBytes, type KeyPairSigner } from '@solana/kit';
import { readFileSync } from 'node:fs';

export async function keypairFromFile(path: string): Promise<KeyPairSigner> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(
      `Unable to read keypair at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(raw)) {
    throw new Error(`Keypair at ${path} is not a JSON byte array.`);
  }
  return createKeyPairSignerFromBytes(Uint8Array.from(raw as number[]));
}
