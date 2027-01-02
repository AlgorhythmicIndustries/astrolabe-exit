import {
  AccountRole,
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
  type ProgramDerivedAddress,
} from '@solana/kit';
import { Buffer } from 'node:buffer';

/** Base58 encoding of a single discriminator byte for `getProgramAccounts` memcmp. */
export const PENDING_TRANSFER_DISCRIMINATOR_B58 = '8'; // byte 7
export const PENDING_OFFRAMP_DISCRIMINATOR_B58 = '9'; // byte 8

export const SYSTEM_PROGRAM_ADDRESS = address('11111111111111111111111111111111');
export const DEFAULT_PROGRAM_ID = address('ASTRoLc9Vu5CuWtmXLyeB2ndbBeWy5TX13zfwWwnhcR9');
export const LOCALNET_PROGRAM_ID = address('7v2QZzbXYTw7Qv1UJN1KaMgPhdP6Y9x9WvczYV21a47o');
export const TOKEN_PROGRAM_ID = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ASSOCIATED_TOKEN_PROGRAM_ID = address(
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
);

export const SETTINGS_DISCRIMINATOR = 2;
export const ESCAPE_CONFIG_DISCRIMINATOR = 6;
export const SETTINGS_HEADER_LEN = 24;
export const SETTINGS_COMPROMISE_LOCK_OFFSET = 5;
export const DISCRIMINATOR_SET_COMPROMISE_LOCK = 35;
export const DISCRIMINATOR_CANCEL_ESCAPE_DESTINATION = 25;
export const DISCRIMINATOR_CANCEL_SEND = 30;
export const DISCRIMINATOR_CANCEL_OFFRAMP = 33;
export const SETTINGS_SIGNER_LEN = 35;
export const SETTINGS_RENT_SPONSOR_LEN = 32;
export const ESCAPE_CONFIG_LEN = 112;
export const ESCAPE_DESTINATION_OFFSET = 40;
export const ESCAPE_PENDING_DESTINATION_OFFSET = 72;
export const ESCAPE_PENDING_ACTIVATION_TS_OFFSET = 104;
export const PERMISSION_ESCAPE = 1 << 2;
export const DISCRIMINATOR_CONFIGURE_ESCAPE_DESTINATION = 24;
export const RENT_SYSVAR_ADDRESS = address('SysvarRent111111111111111111111111111111111');
export const WRAPPED_SOL_MINT = address('So11111111111111111111111111111111111111112');
export const PHOENIX_PROGRAM_ID = address('EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih');
export const KLEND_PROGRAM_ID = address('KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD');
export const KFARMS_PROGRAM_ID = address('FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr');
export const DISCRIMINATOR_EXECUTE_ESCAPE_TOKEN = 26;
export const DISCRIMINATOR_EXECUTE_ESCAPE_SOL = 27;
export const DISCRIMINATOR_CANCEL_EMERGENCY_EXIT = 15;
export const EMERGENCY_EXIT_STATE_DISCRIMINATOR = 3;
export const EMERGENCY_EXIT_STATE_LEN = 160;
export const EE_STATE_STATUS_OFFSET = 3;
export const EE_STATE_TIMELOCK_DURATION_OFFSET = 104;
export const EE_STATE_COMMIT_COUNTER_OFFSET = 108;
export const EE_STATE_TIMELOCK_START_OFFSET = 112;
export const EE_STATE_CONFIG_UPDATED_AT_OFFSET = 152;
export const EMERGENCY_EXIT_REQUEST_DISCRIMINATOR = 4;
export const EMERGENCY_EXIT_REQUEST_LEN = 112;
export const EE_REQUEST_CREATED_AT_OFFSET = 72;
export const EE_REQUEST_PAYER_OFFSET = 80;
/** `EmergencyExitStatus` in the program. */
export const EE_STATUS = { inactive: 0, pending: 1, active: 2, completed: 3 } as const;
export const TOKEN_ACCOUNT_OWNER_OFFSET = 32;

export const SEED_PREFIX = Buffer.from('smart_account');
export const SEED_ESCAPE_CONFIG = Buffer.from('escape_config');
export const SEED_SMART_ACCOUNT = Buffer.from('smart_account');
export const SEED_EMERGENCY_EXIT = Buffer.from('emergency_exit');
export const SEED_EMERGENCY_EXIT_REQUEST = Buffer.from('ee_request');
export const SEED_EMAIL_EXIT = Buffer.from('email_exit');
export const SEED_PENDING_TRANSFER = Buffer.from('pending_transfer');
export const SEED_PENDING_OFFRAMP = Buffer.from('pending_offramp');

const addressEncoder = getAddressEncoder();
const addressDecoder = getAddressDecoder();

export function addressBytes(value: Address): Uint8Array {
  return new Uint8Array(addressEncoder.encode(value));
}

export function addressFromBytes(bytes: Uint8Array): Address {
  return addressDecoder.decode(bytes);
}

export function meta(
  accountAddress: Address,
  role: AccountRole,
): { address: Address; role: AccountRole } {
  return { address: accountAddress, role };
}

export function ix(
  programAddress: Address,
  accounts: Array<{ address: Address; role: AccountRole }>,
  data: Uint8Array,
): Instruction {
  return { programAddress, accounts, data };
}

export async function derivePda(
  programId: Address,
  seeds: Uint8Array[],
): Promise<ProgramDerivedAddress> {
  return getProgramDerivedAddress({ programAddress: programId, seeds });
}

export function writeU64Le(value: bigint): Buffer {
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new Error(`u64 out of range: ${value.toString()}`);
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(value);
  return buf;
}

export function parseAmount(value: string | undefined): bigint {
  if (!value || value === 'all') {
    return 0n;
  }
  const amount = BigInt(value);
  // The program reads 0 as "everything", which only `all` may ask for.
  if (amount <= 0n) {
    throw new Error('Amount must be greater than 0; use "all" to sweep everything.');
  }
  return amount;
}

export function assertValidAccountIndex(accountIndex: number, label = 'accountIndex'): number {
  if (!Number.isInteger(accountIndex) || accountIndex < 0 || accountIndex > 255) {
    throw new Error(`${label} must be an integer from 0 to 255.`);
  }
  return accountIndex;
}

export function parseAccountIndex(value: string): number {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error('--account-index must be an integer from 0 to 255.');
  }
  return assertValidAccountIndex(Number(trimmed), '--account-index');
}

export function parseAccountIndices(value: string): number[] {
  const parts = value.split(',').map((part) => part.trim());
  if (parts.length === 0 || parts.some((part) => !/^\d+$/.test(part))) {
    throw new Error('--account-indices must be a comma-separated list of integers from 0 to 255.');
  }
  const indices = parts.map((part) => Number(part));
  if (indices.some((index) => !Number.isInteger(index) || index < 0 || index > 255)) {
    throw new Error('--account-indices must be a comma-separated list of integers from 0 to 255.');
  }
  return indices;
}
