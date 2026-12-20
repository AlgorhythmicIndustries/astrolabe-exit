import {
  AccountRole,
  type Address,
  type Instruction,
  type ProgramDerivedAddress,
} from '@solana/kit';
import { Buffer } from 'node:buffer';
import {
  addressBytes,
  derivePda,
  DISCRIMINATOR_CANCEL_OFFRAMP,
  DISCRIMINATOR_CANCEL_SEND,
  ix,
  meta,
  PENDING_OFFRAMP_DISCRIMINATOR_B58,
  PENDING_TRANSFER_DISCRIMINATOR_B58,
  SEED_PENDING_OFFRAMP,
  SEED_PENDING_TRANSFER,
  SEED_PREFIX,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ID,
  writeU64Le,
} from './constants.js';
import {
  decodePendingOfframp,
  decodePendingTransfer,
  PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR,
  PENDING_OFFRAMP_ACCOUNT_SIZE,
  PENDING_OFFRAMP_SETTINGS_OFFSET,
  PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR,
  PENDING_TRANSFER_ACCOUNT_SIZE,
  PENDING_TRANSFER_SETTINGS_OFFSET,
  PendingAssetKind,
  type PendingTransferAccount,
} from './pending.js';
import type { ExitRpc } from './rpc.js';

export type PendingSendSummary = {
  address: string;
  nonce: string;
  assetKind: 'sol' | 'token';
  accountIndex: number;
  recipientGrossAmount: string;
  expectedRecipientNetAtInitiation: string;
  platformFeeGrossAmount: string;
  escrowTargetAmount: string;
  actualSourceDebit: string;
  createdAt: string;
  executableAt: string;
  mature: boolean;
  secondsUntilMaturity: string;
  destinationOwner: string;
  mint: string;
  tokenProgram: string;
  sourceTokenAccount: string;
  escrowTokenAccount: string;
  feeRecipient: string;
  rentRefundDestination: string;
  risk: {
    oracleValid: boolean;
    oraclePrice: string;
    oracleExponent: number;
    oraclePublishTime: string;
    oracleConfidence: string;
    oracleLastRefreshSlot: string;
    zeroFeeFallback: boolean;
    expectedTransferFeeAtInitiation: boolean;
    token2022OrIssuerControlled: boolean;
  };
};

export type PendingOfframpSummary = {
  address: string;
  nonce: string;
  assetKind: 'sol' | 'token';
  accountIndex: number;
  amount: string;
  actualSourceDebit: string;
  createdAt: string;
  executableAt: string;
  mature: boolean;
  secondsUntilMaturity: string;
  mint: string;
  tokenProgram: string;
  sourceTokenAccount: string;
  escrowTokenAccount: string;
  rentRefundDestination: string;
  destination: null;
  risk: {
    destinationBoundOnlyAtCompletion: boolean;
    token2022OrIssuerControlled: boolean;
    sourceDebitExceedsEscrowAmount: boolean;
  };
};

export type PendingEnumerationError = {
  kind: 'send' | 'offramp';
  address: string;
  error: string;
};

export type EnumeratedPendingSend = {
  address: Address;
  account: ReturnType<typeof decodePendingTransfer>;
  summary: PendingSendSummary;
};

export type EnumeratedPendingOfframp = {
  address: Address;
  account: ReturnType<typeof decodePendingOfframp>;
  summary: PendingOfframpSummary;
};

function assetKindLabel(kind: PendingAssetKind): 'sol' | 'token' {
  return kind === PendingAssetKind.Sol ? 'sol' : 'token';
}

function maturity(executableAt: bigint, nowUnixSeconds: bigint): {
  mature: boolean;
  secondsUntilMaturity: string;
} {
  const remaining = executableAt > nowUnixSeconds ? executableAt - nowUnixSeconds : 0n;
  return { mature: remaining === 0n, secondsUntilMaturity: remaining.toString() };
}

export async function derivePendingTransfer(
  settings: Address,
  nonce: bigint,
  programId: Address,
): Promise<Address> {
  return (await derivePendingTransferWithBump(settings, nonce, programId))[0];
}

async function derivePendingTransferWithBump(
  settings: Address,
  nonce: bigint,
  programId: Address,
): Promise<ProgramDerivedAddress> {
  return derivePda(programId, [
    SEED_PREFIX,
    SEED_PENDING_TRANSFER,
    addressBytes(settings),
    writeU64Le(nonce),
  ]);
}

export async function derivePendingOfframp(
  settings: Address,
  nonce: bigint,
  programId: Address,
): Promise<Address> {
  return (await derivePendingOfframpWithBump(settings, nonce, programId))[0];
}

async function derivePendingOfframpWithBump(
  settings: Address,
  nonce: bigint,
  programId: Address,
): Promise<ProgramDerivedAddress> {
  return derivePda(programId, [
    SEED_PREFIX,
    SEED_PENDING_OFFRAMP,
    addressBytes(settings),
    writeU64Le(nonce),
  ]);
}

export async function enumeratePendingActivity(
  connection: Pick<ExitRpc, 'getProgramAccounts'>,
  programId: Address,
  settings: Address,
  nowUnixSeconds = BigInt(Math.floor(Date.now() / 1000)),
): Promise<{
  sends: EnumeratedPendingSend[];
  offramps: EnumeratedPendingOfframp[];
  errors: PendingEnumerationError[];
}> {
  const [sendAccounts, offrampAccounts] = await Promise.all([
    connection.getProgramAccounts(programId, {
      filters: [
        { dataSize: PENDING_TRANSFER_ACCOUNT_SIZE },
        { memcmp: { offset: 0, bytes: PENDING_TRANSFER_DISCRIMINATOR_B58 } },
        { memcmp: { offset: PENDING_TRANSFER_SETTINGS_OFFSET, bytes: settings } },
      ],
    }),
    connection.getProgramAccounts(programId, {
      filters: [
        { dataSize: PENDING_OFFRAMP_ACCOUNT_SIZE },
        { memcmp: { offset: 0, bytes: PENDING_OFFRAMP_DISCRIMINATOR_B58 } },
        { memcmp: { offset: PENDING_OFFRAMP_SETTINGS_OFFSET, bytes: settings } },
      ],
    }),
  ]);

  const settingsBase58 = settings;
  const errors: PendingEnumerationError[] = [];
  const sends: EnumeratedPendingSend[] = [];
  for (const { pubkey, account } of sendAccounts) {
    try {
      const data = Buffer.from(account.data);
      if (data.length !== PENDING_TRANSFER_ACCOUNT_SIZE
        || data[0] !== PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR) {
        throw new Error(`unexpected PendingTransfer layout (${data.length} bytes)`);
      }
      const decoded = decodePendingTransfer(data);
      if (decoded.settings !== settingsBase58) {
        throw new Error(`settings binding mismatch: ${decoded.settings}`);
      }
      if (decoded.version !== 1 || decoded.status !== 0) {
        throw new Error(`unsupported PendingTransfer version/status ${decoded.version}/${decoded.status}`);
      }
      const [expected, bump] = await derivePendingTransferWithBump(settings, decoded.nonce, programId);
      if (expected !== pubkey || decoded.bump !== bump) {
        throw new Error(`non-canonical PDA; expected ${expected}`);
      }
      if (decoded.recipientGrossAmount === 0n
        || decoded.escrowTargetAmount
          !== decoded.recipientGrossAmount + decoded.platformFeeGrossAmount
        || decoded.actualSourceDebit < decoded.escrowTargetAmount) {
        throw new Error('invalid PendingTransfer amount invariants');
      }
      const timing = maturity(decoded.executableAt, nowUnixSeconds);
      sends.push({
        address: pubkey,
        account: decoded,
        summary: {
          address: pubkey,
          nonce: decoded.nonce.toString(),
          assetKind: assetKindLabel(decoded.assetKind),
          accountIndex: decoded.accountIndex,
          recipientGrossAmount: decoded.recipientGrossAmount.toString(),
          expectedRecipientNetAtInitiation: decoded.expectedRecipientNetAtInitiation.toString(),
          platformFeeGrossAmount: decoded.platformFeeGrossAmount.toString(),
          escrowTargetAmount: decoded.escrowTargetAmount.toString(),
          actualSourceDebit: decoded.actualSourceDebit.toString(),
          createdAt: decoded.createdAt.toString(),
          executableAt: decoded.executableAt.toString(),
          ...timing,
          destinationOwner: decoded.destinationOwner,
          mint: decoded.mint,
          tokenProgram: decoded.tokenProgram,
          sourceTokenAccount: decoded.sourceTokenAccount,
          escrowTokenAccount: decoded.escrowTokenAccount,
          feeRecipient: decoded.feeRecipient,
          rentRefundDestination: decoded.rentRefundDestination,
          risk: {
            oracleValid: decoded.oracleValid,
            oraclePrice: decoded.oraclePrice.toString(),
            oracleExponent: decoded.oracleExponent,
            oraclePublishTime: decoded.oraclePublishTime.toString(),
            oracleConfidence: decoded.oracleConfidence.toString(),
            oracleLastRefreshSlot: decoded.oracleLastRefreshSlot.toString(),
            zeroFeeFallback: decoded.platformFeeGrossAmount === 0n,
            expectedTransferFeeAtInitiation:
              decoded.expectedRecipientNetAtInitiation < decoded.recipientGrossAmount,
            token2022OrIssuerControlled:
              decoded.assetKind === PendingAssetKind.Token
              && decoded.tokenProgram !== TOKEN_PROGRAM_ID,
          },
        },
      });
    } catch (error) {
      errors.push({
        kind: 'send',
        address: pubkey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const offramps: EnumeratedPendingOfframp[] = [];
  for (const { pubkey, account } of offrampAccounts) {
    try {
      const data = Buffer.from(account.data);
      if (data.length !== PENDING_OFFRAMP_ACCOUNT_SIZE
        || data[0] !== PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR) {
        throw new Error(`unexpected PendingOfframp layout (${data.length} bytes)`);
      }
      const decoded = decodePendingOfframp(data);
      if (decoded.settings !== settingsBase58) {
        throw new Error(`settings binding mismatch: ${decoded.settings}`);
      }
      if (decoded.version !== 1 || decoded.status !== 0) {
        throw new Error(`unsupported PendingOfframp version/status ${decoded.version}/${decoded.status}`);
      }
      const [expected, bump] = await derivePendingOfframpWithBump(settings, decoded.nonce, programId);
      if (expected !== pubkey || decoded.bump !== bump) {
        throw new Error(`non-canonical PDA; expected ${expected}`);
      }
      if (
        decoded.amount === 0n
        || decoded.escrowTargetAmount !== decoded.amount + decoded.platformFeeGrossAmount
        || decoded.actualSourceDebit < decoded.escrowTargetAmount
      ) {
        throw new Error('invalid PendingOfframp amount invariants');
      }
      const timing = maturity(decoded.executableAt, nowUnixSeconds);
      offramps.push({
        address: pubkey,
        account: decoded,
        summary: {
          address: pubkey,
          nonce: decoded.nonce.toString(),
          assetKind: assetKindLabel(decoded.assetKind),
          accountIndex: decoded.accountIndex,
          amount: decoded.amount.toString(),
          actualSourceDebit: decoded.actualSourceDebit.toString(),
          createdAt: decoded.createdAt.toString(),
          executableAt: decoded.executableAt.toString(),
          ...timing,
          mint: decoded.mint,
          tokenProgram: decoded.tokenProgram,
          sourceTokenAccount: decoded.sourceTokenAccount,
          escrowTokenAccount: decoded.escrowTokenAccount,
          rentRefundDestination: decoded.rentRefundDestination,
          destination: null,
          risk: {
            destinationBoundOnlyAtCompletion: true,
            token2022OrIssuerControlled:
              decoded.assetKind === PendingAssetKind.Token
              && decoded.tokenProgram !== TOKEN_PROGRAM_ID,
            sourceDebitExceedsEscrowAmount: decoded.actualSourceDebit > decoded.amount,
          },
        },
      });
    } catch (error) {
      errors.push({
        kind: 'offramp',
        address: pubkey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { sends, offramps, errors };
}

/** `[disc][nonce u64]`. A cancel refunds the whole network-fee reserve. */
function cancelData(discriminator: number, nonce: bigint): Buffer {
  return Buffer.concat([Buffer.from([discriminator]), writeU64Le(nonce)]);
}

function buildCancelInstructionAccounts(params: {
  payer: Address;
  settings: Address;
  smartAccount: Address;
  signer: Address;
  pending: Address;
  rentDestination: Address;
  sourceToken: Address;
  escrowToken: Address;
  mint: Address;
  tokenProgram: Address;
  assetKind: PendingAssetKind;
}) {
  const mintKey = params.assetKind === PendingAssetKind.Token
    ? meta(params.mint, AccountRole.WRITABLE)
    : meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY);
  return [
    meta(params.payer, AccountRole.WRITABLE_SIGNER),
    meta(params.settings, AccountRole.WRITABLE),
    meta(params.smartAccount, AccountRole.WRITABLE),
    meta(params.signer, AccountRole.READONLY_SIGNER),
    meta(params.pending, AccountRole.WRITABLE),
    meta(params.rentDestination, AccountRole.WRITABLE),
    meta(params.sourceToken, AccountRole.WRITABLE),
    meta(params.escrowToken, AccountRole.WRITABLE),
    mintKey,
    meta(
      params.assetKind === PendingAssetKind.Token ? params.tokenProgram : SYSTEM_PROGRAM_ADDRESS,
      AccountRole.READONLY,
    ),
    meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
  ];
}

export function buildCancelSendInstruction(params: {
  programId: Address;
  settings: Address;
  smartAccount: Address;
  payer: Address;
  signer: Address;
  pendingTransfer: Address;
  rentDestination: Address;
  sourceToken: Address;
  escrowToken: Address;
  mint: Address;
  tokenProgram: Address;
  nonce: bigint;
  assetKind: PendingAssetKind;
}): Instruction {
  return ix(
    params.programId,
    buildCancelInstructionAccounts({ ...params, pending: params.pendingTransfer }),
    cancelData(DISCRIMINATOR_CANCEL_SEND, params.nonce),
  );
}

export function buildCancelOfframpInstruction(params: {
  programId: Address;
  settings: Address;
  smartAccount: Address;
  payer: Address;
  signer: Address;
  pendingOfframp: Address;
  rentDestination: Address;
  sourceToken: Address;
  escrowToken: Address;
  mint: Address;
  tokenProgram: Address;
  nonce: bigint;
  assetKind: PendingAssetKind;
}): Instruction {
  return ix(
    params.programId,
    buildCancelInstructionAccounts({ ...params, pending: params.pendingOfframp }),
    cancelData(DISCRIMINATOR_CANCEL_OFFRAMP, params.nonce),
  );
}

export type PendingCancelKind = 'send' | 'offramp';

export const PENDING_CANCEL_LABEL: Record<PendingCancelKind, 'PendingTransfer' | 'PendingOfframp'> = {
  send: 'PendingTransfer',
  offramp: 'PendingOfframp',
};

/**
 * Cancel instruction for a decoded pending record of either kind. SOL pendings
 * store `Address::default()` (the system program) in every token slot and the
 * program requires system placeholders there, so those slots are forced to the
 * system program regardless of what the account holds.
 */
export function buildCancelPendingInstruction(params: {
  kind: PendingCancelKind;
  programId: Address;
  settings: Address;
  smartAccount: Address;
  payer: Address;
  signer: Address;
  pending: Address;
  account: Pick<
    PendingTransferAccount,
    | 'assetKind'
    | 'nonce'
    | 'rentRefundDestination'
    | 'sourceTokenAccount'
    | 'escrowTokenAccount'
    | 'mint'
    | 'tokenProgram'
  >;
}): Instruction {
  const { kind, pending, account, ...shared } = params;
  const isSol = account.assetKind === PendingAssetKind.Sol;
  const tokenSlot = (value: Address): Address => (isSol ? SYSTEM_PROGRAM_ADDRESS : value);
  const common = {
    ...shared,
    rentDestination: account.rentRefundDestination,
    sourceToken: tokenSlot(account.sourceTokenAccount),
    escrowToken: tokenSlot(account.escrowTokenAccount),
    mint: tokenSlot(account.mint),
    tokenProgram: tokenSlot(account.tokenProgram),
    nonce: account.nonce,
    assetKind: account.assetKind,
  };
  return kind === 'send'
    ? buildCancelSendInstruction({ ...common, pendingTransfer: pending })
    : buildCancelOfframpInstruction({ ...common, pendingOfframp: pending });
}
