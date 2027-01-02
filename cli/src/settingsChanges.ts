/**
 * Settings changes that wait 72 hours before they apply (program-v2 P16-01):
 * adding or removing a key, the signer policy, and new Emergency Exit settings.
 * One account lists all of them. The Escape key can cancel any of them until
 * they apply (disc 62), also while the account is locked or an exit runs.
 */
import { AccountRole, type Address, type Instruction } from '@solana/kit';
import { Buffer } from 'node:buffer';
import {
  addressBytes,
  addressFromBytes,
  derivePda,
  ix,
  meta,
  SEED_PREFIX,
  SYSTEM_PROGRAM_ADDRESS,
} from './constants.js';
import type { ExitRpc } from './rpc.js';

export const DISCRIMINATOR_CANCEL_SETTINGS_CHANGES = 62;
export const SETTINGS_CHANGES_DISCRIMINATOR = 16;
export const SETTINGS_CHANGES_LEN = 512;
export const SEED_SETTINGS_CHANGES = Buffer.from('settings_changes');

const SIGNER_SLOTS = 4;
const SIGNERS_OFFSET = 72;
const SIGNER_STRIDE = 48;
const POLICY_OFFSET = 264;
const EXIT_OFFSET = 280;
const CHANGE_POLICY = 1 << SIGNER_SLOTS;
const CHANGE_EXIT = 1 << (SIGNER_SLOTS + 1);

/** The bit that names a change, and when anyone may apply it (Unix seconds). */
export type SettingsChangeId = { change: number; readyAt: bigint };

export type WaitingSettingsChange = SettingsChangeId & (
  | {
      kind: 'add-signer' | 'remove-signer';
      keyType: 'ed25519' | 'passkey' | `unknown-${number}`;
      /** The first 32 bytes of the key, as in the signer list. */
      identity: Address;
      permissionsMask: number;
    }
  | { kind: 'signer-policy'; policy: number }
  | {
      kind: 'exit-settings';
      exitMode: number;
      recoveryAddress: Address;
      /** The exit state they were staged over. They cannot apply once it moves on. */
      bound: ExitVersion;
    }
);

export type ExitVersion = { configUpdatedAt: bigint; timelockStart: bigint; commitCounter: number };

export type SettingsChanges = {
  address: Address;
  /** Gets the account's rent back once nothing is left waiting. Null when there is no account. */
  rentPayer: Address | null;
  changes: WaitingSettingsChange[];
};

export async function deriveSettingsChanges(settings: Address, programId: Address): Promise<Address> {
  const [pda] = await derivePda(programId, [SEED_PREFIX, SEED_SETTINGS_CHANGES, addressBytes(settings)]);
  return pda;
}

export function parseSettingsChanges(data: Buffer): { rentPayer: Address; changes: WaitingSettingsChange[] } {
  if (data.length !== SETTINGS_CHANGES_LEN || data[0] !== SETTINGS_CHANGES_DISCRIMINATOR || data[1] !== 1) {
    throw new Error('Account is not an Astrolabe settings-changes account this version can read.');
  }
  const changes: WaitingSettingsChange[] = [];
  for (let slot = 0; slot < SIGNER_SLOTS; slot += 1) {
    const at = SIGNERS_OFFSET + slot * SIGNER_STRIDE;
    const readyAt = data.readBigInt64LE(at);
    if (readyAt === 0n) continue;
    const action = data[at + 8];
    if (action !== 1 && action !== 2) throw new Error(`Unknown signer change ${action}.`);
    const keyType = data[at + 9];
    changes.push({
      kind: action === 1 ? 'add-signer' : 'remove-signer',
      change: 1 << slot,
      readyAt,
      // Type 2 is a passkey with a post-quantum key beside it.
      keyType: keyType === 0 ? 'ed25519' : keyType === 1 || keyType === 2 ? 'passkey' : `unknown-${keyType}`,
      identity: addressFromBytes(data.subarray(at + 10, at + 42)),
      permissionsMask: data[at + 43],
    });
  }
  const policyReadyAt = data.readBigInt64LE(POLICY_OFFSET);
  if (policyReadyAt !== 0n) {
    changes.push({
      kind: 'signer-policy',
      change: CHANGE_POLICY,
      readyAt: policyReadyAt,
      policy: data[POLICY_OFFSET + 8],
    });
  }
  const exitReadyAt = data.readBigInt64LE(EXIT_OFFSET);
  if (exitReadyAt !== 0n) {
    changes.push({
      kind: 'exit-settings',
      change: CHANGE_EXIT,
      readyAt: exitReadyAt,
      exitMode: data[EXIT_OFFSET + 37],
      recoveryAddress: addressFromBytes(data.subarray(EXIT_OFFSET + 40, EXIT_OFFSET + 72)),
      bound: {
        configUpdatedAt: data.readBigInt64LE(EXIT_OFFSET + 16),
        timelockStart: data.readBigInt64LE(EXIT_OFFSET + 24),
        commitCounter: data.readUInt32LE(EXIT_OFFSET + 32),
      },
    });
  }
  return { rentPayer: addressFromBytes(data.subarray(40, 72)), changes };
}

/** No account means nothing is waiting. */
export async function fetchSettingsChanges(
  connection: Pick<ExitRpc, 'getAccountInfo'>,
  settings: Address,
  programId: Address,
): Promise<SettingsChanges> {
  const account = await deriveSettingsChanges(settings, programId);
  const info = await connection.getAccountInfo(account);
  if (!info || info.owner !== programId) return { address: account, rentPayer: null, changes: [] };
  return { address: account, ...parseSettingsChanges(Buffer.from(info.data)) };
}

/**
 * Whether an exit has overtaken these exit settings. Starting, approving or
 * cancelling an exit does, and they then no longer apply by themselves.
 */
export function isOvertaken(change: WaitingSettingsChange, exit: ExitVersion | null): boolean {
  return change.kind === 'exit-settings' && exit !== null && (
    change.bound.configUpdatedAt !== exit.configUpdatedAt
    || change.bound.timelockStart !== exit.timelockStart
    || change.bound.commitCounter !== exit.commitCounter
  );
}

/**
 * The bits of `wanted` that still name the same change. A slot is reused once
 * it is free, so the time is compared too.
 */
export function stillWaiting(current: WaitingSettingsChange[], wanted: SettingsChangeId[]): number {
  return current
    .filter((change) => wanted.some((id) => id.change === change.change && id.readyAt === change.readyAt))
    .reduce((bits, change) => bits | change.change, 0);
}

/** CancelSettingsChanges (disc 62) signed by the Escape key. `bits` is any set of `change` bits. */
export function buildCancelSettingsChangesInstruction(params: {
  programId: Address;
  settings: Address;
  settingsChanges: Address;
  escapeSigner: Address;
  feePayer: Address;
  rentPayer: Address;
  bits: number;
}): Instruction {
  return ix(
    params.programId,
    [
      meta(params.settings, AccountRole.WRITABLE),
      meta(params.settingsChanges, AccountRole.WRITABLE),
      meta(params.escapeSigner, AccountRole.READONLY_SIGNER),
      meta(params.feePayer, AccountRole.WRITABLE_SIGNER),
      meta(params.rentPayer, AccountRole.WRITABLE),
      meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
    ],
    Buffer.from([DISCRIMINATOR_CANCEL_SETTINGS_CHANGES, params.bits]),
  );
}
