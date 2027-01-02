import { Buffer } from 'node:buffer';
import type { Address } from '@solana/kit';
import { addressBytes } from '../src/lib.js';

/** The on-chain bytes of a settings-changes account (program-v2 `state/settings_changes.rs`). */
export function settingsChangesData(params: {
  settings: Address;
  rentPayer: Address;
  signers?: { slot: number; readyAt: bigint; action: number; keyType: number; key: number; mask: number }[];
  policy?: { readyAt: bigint; policy: number };
  exit?: { readyAt: bigint; recoveryAddress: Address; configUpdatedAt: bigint; timelockStart: bigint; commitCounter: number };
}): Buffer {
  const data = Buffer.alloc(512);
  data[0] = 16;
  data[1] = 1;
  data[2] = 255;
  data.set(addressBytes(params.settings), 8);
  data.set(addressBytes(params.rentPayer), 40);
  for (const signer of params.signers ?? []) {
    const at = 72 + signer.slot * 48;
    data.writeBigInt64LE(signer.readyAt, at);
    data[at + 8] = signer.action;
    data[at + 9] = signer.keyType;
    data.fill(signer.key, at + 10, at + 43);
    data[at + 43] = signer.mask;
  }
  if (params.policy) {
    data.writeBigInt64LE(params.policy.readyAt, 264);
    data[272] = params.policy.policy;
  }
  if (params.exit) {
    data.writeBigInt64LE(params.exit.readyAt, 280);
    data.writeBigInt64LE(params.exit.configUpdatedAt, 296);
    data.writeBigInt64LE(params.exit.timelockStart, 304);
    data.writeUInt32LE(params.exit.commitCounter, 312);
    data[316] = 12;
    data.set(addressBytes(params.exit.recoveryAddress), 320);
  }
  return data;
}
