/**
 * Handwritten PendingTransfer / PendingOfframp codecs (D9 Option C).
 *
 * `@astrolabe/program-v2-sdk` stays a test-only parity oracle. Do not import it
 * from production sources or promote it to `dependencies`.
 */
import { getAddressDecoder, type Address } from '@solana/kit';
import { Buffer } from 'node:buffer';

export const PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR = 7;
export const PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR = 8;

export const PENDING_TRANSFER_ACCOUNT_SIZE = 472;
export const PENDING_OFFRAMP_ACCOUNT_SIZE = 440;

export const PENDING_TRANSFER_SETTINGS_OFFSET = 120;
export const PENDING_OFFRAMP_SETTINGS_OFFSET = 120;
/** `network_fee_reserve_lamports` in both layouts. */
export const PENDING_NETWORK_FEE_RESERVE_OFFSET = 116;

export enum PendingAssetKind {
  Sol = 0,
  Token = 1,
}

export type PendingTransferAccount = {
  discriminator: number;
  version: number;
  bump: number;
  status: number;
  assetKind: PendingAssetKind;
  accountIndex: number;
  oracleValid: boolean;
  /** Initiate counted the platform fee against the monthly cap (byte 7). */
  feeUsageReserved?: boolean;
  nonce: bigint;
  recipientGrossAmount: bigint;
  expectedRecipientNetAtInitiation: bigint;
  platformFeeGrossAmount: bigint;
  escrowTargetAmount: bigint;
  actualSourceDebit: bigint;
  stateRentLamports: bigint;
  createdAt: bigint;
  executableAt: bigint;
  oraclePrice: bigint;
  oraclePublishTime: bigint;
  oracleConfidence: bigint;
  oracleLastRefreshSlot: bigint;
  oracleExponent: number;
  networkFeeReserveLamports: number;
  settings: Address;
  smartAccount: Address;
  mint: Address;
  tokenProgram: Address;
  sourceTokenAccount: Address;
  escrowTokenAccount: Address;
  destinationOwner: Address;
  feeRecipient: Address;
  oracleFeedId: Uint8Array;
  initiatingSigner: Address;
  rentRefundDestination: Address;
};

export type PendingOfframpAccount = {
  discriminator: number;
  version: number;
  bump: number;
  status: number;
  assetKind: PendingAssetKind;
  accountIndex: number;
  oracleValid: boolean;
  /** Initiate counted the platform fee against the monthly cap (byte 7). */
  feeUsageReserved?: boolean;
  nonce: bigint;
  amount: bigint;
  expectedRecipientNetAtInitiation: bigint;
  platformFeeGrossAmount: bigint;
  escrowTargetAmount: bigint;
  actualSourceDebit: bigint;
  stateRentLamports: bigint;
  createdAt: bigint;
  executableAt: bigint;
  oraclePrice: bigint;
  oraclePublishTime: bigint;
  oracleConfidence: bigint;
  oracleLastRefreshSlot: bigint;
  oracleExponent: number;
  networkFeeReserveLamports: number;
  settings: Address;
  smartAccount: Address;
  mint: Address;
  tokenProgram: Address;
  sourceTokenAccount: Address;
  escrowTokenAccount: Address;
  feeRecipient: Address;
  oracleFeedId: Uint8Array;
  initiatingSigner: Address;
  rentRefundDestination: Address;
};

const addressDecoder = getAddressDecoder();

function readAddress(data: Buffer, offset: number): Address {
  return addressDecoder.decode(data.subarray(offset, offset + 32));
}

function parseAssetKind(byte: number, label: string): PendingAssetKind {
  if (byte === PendingAssetKind.Sol) {
    return PendingAssetKind.Sol;
  }
  if (byte === PendingAssetKind.Token) {
    return PendingAssetKind.Token;
  }
  throw new Error(`Invalid ${label} asset kind: ${byte}`);
}

export function decodePendingTransfer(data: Uint8Array | Buffer): PendingTransferAccount {
  const buf = Buffer.from(data);
  if (buf.length !== PENDING_TRANSFER_ACCOUNT_SIZE) {
    throw new Error(`PendingTransfer length ${buf.length}; expected ${PENDING_TRANSFER_ACCOUNT_SIZE}`);
  }
  if (buf[0] !== PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR) {
    throw new Error('Account is not a PendingTransfer');
  }
  const assetKind = parseAssetKind(buf[4] ?? -1, 'PendingTransfer');
  return {
    discriminator: buf[0],
    version: buf[1] ?? 0,
    bump: buf[2] ?? 0,
    status: buf[3] ?? 0,
    assetKind,
    accountIndex: buf[5] ?? 0,
    oracleValid: buf[6] === 1,
    feeUsageReserved: buf[7] === 1,
    nonce: buf.readBigUInt64LE(8),
    recipientGrossAmount: buf.readBigUInt64LE(16),
    expectedRecipientNetAtInitiation: buf.readBigUInt64LE(24),
    platformFeeGrossAmount: buf.readBigUInt64LE(32),
    escrowTargetAmount: buf.readBigUInt64LE(40),
    actualSourceDebit: buf.readBigUInt64LE(48),
    stateRentLamports: buf.readBigUInt64LE(56),
    createdAt: buf.readBigInt64LE(64),
    executableAt: buf.readBigInt64LE(72),
    oraclePrice: buf.readBigInt64LE(80),
    oraclePublishTime: buf.readBigInt64LE(88),
    oracleConfidence: buf.readBigUInt64LE(96),
    oracleLastRefreshSlot: buf.readBigUInt64LE(104),
    oracleExponent: buf.readInt32LE(112),
    networkFeeReserveLamports: buf.readUInt32LE(PENDING_NETWORK_FEE_RESERVE_OFFSET),
    settings: readAddress(buf, PENDING_TRANSFER_SETTINGS_OFFSET),
    smartAccount: readAddress(buf, PENDING_TRANSFER_SETTINGS_OFFSET + 32),
    mint: readAddress(buf, PENDING_TRANSFER_SETTINGS_OFFSET + 64),
    tokenProgram: readAddress(buf, PENDING_TRANSFER_SETTINGS_OFFSET + 96),
    sourceTokenAccount: readAddress(buf, PENDING_TRANSFER_SETTINGS_OFFSET + 128),
    escrowTokenAccount: readAddress(buf, PENDING_TRANSFER_SETTINGS_OFFSET + 160),
    destinationOwner: readAddress(buf, PENDING_TRANSFER_SETTINGS_OFFSET + 192),
    feeRecipient: readAddress(buf, PENDING_TRANSFER_SETTINGS_OFFSET + 224),
    oracleFeedId: buf.subarray(
      PENDING_TRANSFER_SETTINGS_OFFSET + 256,
      PENDING_TRANSFER_SETTINGS_OFFSET + 288,
    ),
    initiatingSigner: readAddress(buf, PENDING_TRANSFER_SETTINGS_OFFSET + 288),
    rentRefundDestination: readAddress(buf, PENDING_TRANSFER_SETTINGS_OFFSET + 320),
  };
}

export function decodePendingOfframp(data: Uint8Array | Buffer): PendingOfframpAccount {
  const buf = Buffer.from(data);
  if (buf.length !== PENDING_OFFRAMP_ACCOUNT_SIZE) {
    throw new Error(`PendingOfframp length ${buf.length}; expected ${PENDING_OFFRAMP_ACCOUNT_SIZE}`);
  }
  if (buf[0] !== PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR) {
    throw new Error('Account is not a PendingOfframp');
  }
  const assetKind = parseAssetKind(buf[4] ?? -1, 'PendingOfframp');
  return {
    discriminator: buf[0],
    version: buf[1] ?? 0,
    bump: buf[2] ?? 0,
    status: buf[3] ?? 0,
    assetKind,
    accountIndex: buf[5] ?? 0,
    oracleValid: buf[6] === 1,
    feeUsageReserved: buf[7] === 1,
    nonce: buf.readBigUInt64LE(8),
    amount: buf.readBigUInt64LE(16),
    expectedRecipientNetAtInitiation: buf.readBigUInt64LE(24),
    platformFeeGrossAmount: buf.readBigUInt64LE(32),
    escrowTargetAmount: buf.readBigUInt64LE(40),
    actualSourceDebit: buf.readBigUInt64LE(48),
    stateRentLamports: buf.readBigUInt64LE(56),
    createdAt: buf.readBigInt64LE(64),
    executableAt: buf.readBigInt64LE(72),
    oraclePrice: buf.readBigInt64LE(80),
    oraclePublishTime: buf.readBigInt64LE(88),
    oracleConfidence: buf.readBigUInt64LE(96),
    oracleLastRefreshSlot: buf.readBigUInt64LE(104),
    oracleExponent: buf.readInt32LE(112),
    networkFeeReserveLamports: buf.readUInt32LE(PENDING_NETWORK_FEE_RESERVE_OFFSET),
    settings: readAddress(buf, PENDING_OFFRAMP_SETTINGS_OFFSET),
    smartAccount: readAddress(buf, PENDING_OFFRAMP_SETTINGS_OFFSET + 32),
    mint: readAddress(buf, PENDING_OFFRAMP_SETTINGS_OFFSET + 64),
    tokenProgram: readAddress(buf, PENDING_OFFRAMP_SETTINGS_OFFSET + 96),
    sourceTokenAccount: readAddress(buf, PENDING_OFFRAMP_SETTINGS_OFFSET + 128),
    escrowTokenAccount: readAddress(buf, PENDING_OFFRAMP_SETTINGS_OFFSET + 160),
    feeRecipient: readAddress(buf, PENDING_OFFRAMP_SETTINGS_OFFSET + 192),
    oracleFeedId: buf.subarray(
      PENDING_OFFRAMP_SETTINGS_OFFSET + 224,
      PENDING_OFFRAMP_SETTINGS_OFFSET + 256,
    ),
    initiatingSigner: readAddress(buf, PENDING_OFFRAMP_SETTINGS_OFFSET + 256),
    rentRefundDestination: readAddress(buf, PENDING_OFFRAMP_SETTINGS_OFFSET + 288),
  };
}
