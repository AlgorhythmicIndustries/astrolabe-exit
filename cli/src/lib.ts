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

export {
  decodePendingOfframp,
  decodePendingTransfer,
  PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR,
  PENDING_OFFRAMP_ACCOUNT_SIZE,
  PENDING_OFFRAMP_SETTINGS_OFFSET,
  PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR,
  PENDING_TRANSFER_ACCOUNT_SIZE,
  PENDING_TRANSFER_SETTINGS_OFFSET,
  PendingAssetKind,
};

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
export const KAMINO_LEND_MARKETS: readonly { name: string; market: Address }[] = [
  { name: 'Main Market', market: address('7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF') },
  { name: 'JLP Market', market: address('DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek') },
  { name: 'Maple Market', market: address('6WEGfej9B9wjxRs6t4BYpb9iCXd8CpTpJ8fVSNzHCC5y') },
  { name: 'Huma Market', market: address('52FSGeeokLpgvgAMdqxyt5Hoc2TbUYj5b8yxrEdZ37Vf') },
  { name: 'OnRe Market', market: address('47tfyEG9SsdEnUm9cw5kY9BXngQGqu3LBoop9j5uTAv8') },
  { name: 'Figure Market', market: address('CqAoLuqWtavaVE8deBjMKe8ZfSt9ghR6Vb8nfsyabyHA') },
];
export const KAMINO_EARN_VAULT_FARMS: readonly {
  name: string;
  vault: Address;
  farm: Address;
}[] = [
  {
    name: 'Steakhouse USDC',
    vault: address('HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E'),
    farm: address('9FVjHqduhDPMVqvu3cXiEBjU6nvxvGdCCLRwd9WpVRZj'),
  },
  {
    name: 'Steakhouse High Yield USDC',
    vault: address('BEEfo7xwgK2ZP13Pxo7qqTPzAteKJmXjVWtMWcXSvbn2'),
    farm: address('AfHyEfJxNsFoqzcaczHhyxz6Hbmpjh7Qpk71SLD753Ny'),
  },
  {
    name: 'RWA USDC',
    vault: address('DWSXb18xZApz29vnQpgR2m6MynCT7PznaXt7Ut7M7KaP'),
    farm: address('ArwyAHmnFmbKbUxC2fnK5VUEpspHrnoFtJ22bvEyriKk'),
  },
  {
    name: 'Allez USDC',
    vault: address('A1USdzqDHmw5oz97AkqAGLxEQZfFjASZFuy4T6Qdvnpo'),
    farm: address('CFeJb2yzZJBuqLyZuXMfv1CRUpif7E8HgfwXqHD7Ubea'),
  },
  {
    name: 'USDC Prime',
    vault: address('9E69U4GzWhryRaPe8DYpco6Z9vTZY6gg8w6W2QsBACEj'),
    farm: address('6XmZCys8MMyMZuUGcMJGSDjXRfTxHNkK6xHNn9RmwJK8'),
  },
  {
    name: 'Solana Mobile USDC Earn',
    vault: address('3SMNuqK7m13KorY9gX8DzjQAVXGbhgRVni65Pk6LTBgC'),
    farm: address('GXMTWzXiPnpt1TAR7R7dXAkFjH53HMmZkD8A8EeuXkbt'),
  },
  {
    name: 'Galaxy USDT',
    vault: address('FPQNECVaw9qCHTJ7JRQXQUV94YffmhX3he5khUgx4m3j'),
    farm: address('2CrFm3WpRvsdDx3T8G3BNct9KSncRzutkucZSv9mHEWQ'),
  },
];
export const DISCRIMINATOR_EXECUTE_ESCAPE_TOKEN = 26;
export const DISCRIMINATOR_EXECUTE_ESCAPE_SOL = 27;
export const TOKEN_ACCOUNT_OWNER_OFFSET = 32;

const SEED_PREFIX = Buffer.from('smart_account');
const SEED_ESCAPE_CONFIG = Buffer.from('escape_config');
const SEED_SMART_ACCOUNT = Buffer.from('smart_account');
const SEED_EMERGENCY_EXIT = Buffer.from('emergency_exit');
const SEED_PENDING_TRANSFER = Buffer.from('pending_transfer');
const SEED_PENDING_OFFRAMP = Buffer.from('pending_offramp');

const addressEncoder = getAddressEncoder();
const addressDecoder = getAddressDecoder();

export function addressBytes(value: Address): Uint8Array {
  return new Uint8Array(addressEncoder.encode(value));
}

export function addressFromBytes(bytes: Uint8Array): Address {
  return addressDecoder.decode(bytes);
}

function meta(accountAddress: Address, role: AccountRole): { address: Address; role: AccountRole } {
  return { address: accountAddress, role };
}

function ix(
  programAddress: Address,
  accounts: Array<{ address: Address; role: AccountRole }>,
  data: Uint8Array,
): Instruction {
  return { programAddress, accounts, data };
}

async function derivePda(programId: Address, seeds: Uint8Array[]): Promise<ProgramDerivedAddress> {
  return getProgramDerivedAddress({ programAddress: programId, seeds });
}

export type SettingsSigner = {
  keyType: 'ed25519' | 'secp256r1' | `unknown-${number}`;
  identity: string;
  permissionsMask: number;
  canEscape: boolean;
};

export type EscapeConfig = {
  destination: Address | null;
  pendingDestination: Address | null;
  pendingActivationTs: bigint;
};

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
  return BigInt(value);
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

export function parseSettingsHeader(data: Buffer): { compromiseLocked: boolean; eeConfigured: boolean } {
  if (data.length < SETTINGS_HEADER_LEN || data[0] !== SETTINGS_DISCRIMINATOR) {
    throw new Error('Account is not an Astrolabe settings account.');
  }
  return {
    eeConfigured: data[4] !== 0,
    compromiseLocked: data[SETTINGS_COMPROMISE_LOCK_OFFSET] !== 0,
  };
}

export async function fetchSettings(
  connection: Pick<ExitRpc, 'getAccountInfo'>,
  settings: Address,
): Promise<{
  signers: SettingsSigner[];
  header: { compromiseLocked: boolean; eeConfigured: boolean };
}> {
  const settingsAccount = await connection.getAccountInfo(settings);
  if (!settingsAccount) {
    throw new Error(`Settings account not found: ${settings}`);
  }
  const raw = Buffer.from(settingsAccount.data);
  return {
    signers: parseSettings(raw),
    header: parseSettingsHeader(raw),
  };
}

export async function fetchOptionalEscapeConfig(
  connection: Pick<ExitRpc, 'getAccountInfo'>,
  settings: Address,
  programId: Address,
): Promise<{
  escapeConfig: Address;
  config: EscapeConfig | null;
}> {
  const escapeConfig = await deriveEscapeConfig(settings, programId);
  const escapeConfigAccount = await connection.getAccountInfo(escapeConfig);
  return {
    escapeConfig,
    config: escapeConfigAccount ? parseEscapeConfig(Buffer.from(escapeConfigAccount.data)) : null,
  };
}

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

export function buildSetCompromiseLockInstruction(params: {
  programId: Address;
  settings: Address;
  escapeSigner: Address;
  locked: boolean;
}): Instruction {
  return ix(
    params.programId,
    [
      meta(params.settings, AccountRole.WRITABLE),
      meta(params.escapeSigner, AccountRole.READONLY_SIGNER),
    ],
    Buffer.from([DISCRIMINATOR_SET_COMPROMISE_LOCK, params.locked ? 1 : 0]),
  );
}

/**
 * CancelEscapeDestination signed by the Escape key. While compromise-locked
 * this also cancels a pending destination whose delay has elapsed, as long as
 * no sweep has promoted it. The Escape path skips the EE freeze guard, so no
 * EE state account is passed.
 */
export function buildCancelEscapeDestinationInstruction(params: {
  programId: Address;
  settings: Address;
  escapeConfig: Address;
  escapeSigner: Address;
}): Instruction {
  return ix(
    params.programId,
    [
      meta(params.settings, AccountRole.WRITABLE),
      meta(params.escapeConfig, AccountRole.WRITABLE),
      meta(params.escapeSigner, AccountRole.READONLY_SIGNER),
    ],
    Buffer.from([DISCRIMINATOR_CANCEL_ESCAPE_DESTINATION]),
  );
}

/** `[disc][nonce u64]`. A cancel refunds the whole network-fee reserve. */
function cancelData(discriminator: number, nonce: bigint): Buffer {
  return Buffer.concat([Buffer.from([discriminator]), writeU64Le(nonce)]);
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
  const mintKey = params.assetKind === PendingAssetKind.Token
    ? meta(params.mint, AccountRole.WRITABLE)
    : meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY);
  return ix(
    params.programId,
    [
      meta(params.payer, AccountRole.WRITABLE_SIGNER),
      meta(params.settings, AccountRole.WRITABLE),
      meta(params.smartAccount, AccountRole.WRITABLE),
      meta(params.signer, AccountRole.READONLY_SIGNER),
      meta(params.pendingTransfer, AccountRole.WRITABLE),
      meta(params.rentDestination, AccountRole.WRITABLE),
      meta(params.sourceToken, AccountRole.WRITABLE),
      meta(params.escrowToken, AccountRole.WRITABLE),
      mintKey,
      meta(
        params.assetKind === PendingAssetKind.Token ? params.tokenProgram : SYSTEM_PROGRAM_ADDRESS,
        AccountRole.READONLY,
      ),
      meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
    ],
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
  const mintKey = params.assetKind === PendingAssetKind.Token
    ? meta(params.mint, AccountRole.WRITABLE)
    : meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY);
  return ix(
    params.programId,
    [
      meta(params.payer, AccountRole.WRITABLE_SIGNER),
      meta(params.settings, AccountRole.WRITABLE),
      meta(params.smartAccount, AccountRole.WRITABLE),
      meta(params.signer, AccountRole.READONLY_SIGNER),
      meta(params.pendingOfframp, AccountRole.WRITABLE),
      meta(params.rentDestination, AccountRole.WRITABLE),
      meta(params.sourceToken, AccountRole.WRITABLE),
      meta(params.escrowToken, AccountRole.WRITABLE),
      mintKey,
      meta(
        params.assetKind === PendingAssetKind.Token ? params.tokenProgram : SYSTEM_PROGRAM_ADDRESS,
        AccountRole.READONLY,
      ),
      meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
    ],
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

export function parseSettings(data: Buffer): SettingsSigner[] {
  if (data.length < SETTINGS_HEADER_LEN + 4 || data[0] !== SETTINGS_DISCRIMINATOR) {
    throw new Error('Account is not an Astrolabe settings account.');
  }
  const signerCount = data.readUInt32LE(SETTINGS_HEADER_LEN);
  const expectedLen = SETTINGS_HEADER_LEN + 4 + signerCount * SETTINGS_SIGNER_LEN;
  if (data.length !== expectedLen) {
    throw new Error(`Unexpected settings account length ${data.length}; expected ${expectedLen}.`);
  }

  const signers: SettingsSigner[] = [];
  let offset = SETTINGS_HEADER_LEN + 4;
  for (let i = 0; i < signerCount; i += 1) {
    const keyType = data[offset];
    const key = data.subarray(offset + 1, offset + 34);
    const permissionsMask = data[offset + 34];
    signers.push({
      keyType: keyType === 0 ? 'ed25519' : keyType === 1 ? 'secp256r1' : `unknown-${keyType}`,
      identity: addressFromBytes(key.subarray(0, 32)),
      permissionsMask,
      canEscape: (permissionsMask & PERMISSION_ESCAPE) !== 0,
    });
    offset += SETTINGS_SIGNER_LEN;
  }
  return signers;
}

export function parseEscapeConfig(data: Buffer): EscapeConfig {
  if (data.length !== ESCAPE_CONFIG_LEN || data[0] !== ESCAPE_CONFIG_DISCRIMINATOR) {
    throw new Error('Account is not an Astrolabe escape config account.');
  }
  const destination = addressFromBytes(
    data.subarray(ESCAPE_DESTINATION_OFFSET, ESCAPE_DESTINATION_OFFSET + 32),
  );
  const pendingDestination = addressFromBytes(
    data.subarray(
      ESCAPE_PENDING_DESTINATION_OFFSET,
      ESCAPE_PENDING_DESTINATION_OFFSET + 32,
    ),
  );
  return {
    destination: destination === SYSTEM_PROGRAM_ADDRESS ? null : destination,
    pendingDestination: pendingDestination === SYSTEM_PROGRAM_ADDRESS ? null : pendingDestination,
    pendingActivationTs: data.readBigInt64LE(ESCAPE_PENDING_ACTIVATION_TS_OFFSET),
  };
}

/** Mirrors the program's lazy promotion: a matured pending destination replaces the active one. */
export function activeDestination(
  config: EscapeConfig,
  nowUnixSeconds = BigInt(Math.floor(Date.now() / 1000)),
): Address {
  if (config.pendingDestination && config.pendingActivationTs <= nowUnixSeconds) {
    return config.pendingDestination;
  }
  if (config.destination) {
    return config.destination;
  }
  throw new Error('Escape destination is not active yet.');
}

export function assertEd25519EscapeSigner(
  signers: SettingsSigner[],
  escapeSigner: Address,
): void {
  const match = signers.find((signer) => signer.identity === escapeSigner);
  if (!match) {
    throw new Error(
      `Escape signer ${escapeSigner} is not registered on this settings account.`,
    );
  }
  if (match.keyType !== 'ed25519') {
    throw new Error(
      'Escape permission requires an Ed25519 signer. Secp256r1 (passkey) signers cannot use the escape path.',
    );
  }
  if (!match.canEscape) {
    throw new Error(
      `Signer ${escapeSigner} is registered but does not have the Escape permission bit.`,
    );
  }
}

export function warnInvalidEscapeSigners(signers: SettingsSigner[]): void {
  for (const signer of signers) {
    if (signer.keyType === 'secp256r1' && signer.canEscape) {
      throw new Error(
        `Invalid on-chain configuration: Secp256r1 signer ${signer.identity} has Escape permission. `
          + 'Only Ed25519 signers may hold Escape; re-register an Ed25519 escape key via add_signer (disc 10).',
      );
    }
  }
}

export async function deriveAssociatedTokenAddress(
  owner: Address,
  mint: Address,
  tokenProgram: Address,
): Promise<Address> {
  const [ata] = await derivePda(ASSOCIATED_TOKEN_PROGRAM_ID, [
    addressBytes(owner),
    addressBytes(tokenProgram),
    addressBytes(mint),
  ]);
  return ata;
}

export async function assertDestinationTokenMatchesActiveDestination(params: {
  config: EscapeConfig;
  destinationToken: Address;
  mint: Address;
  tokenProgram: Address;
  tokenAccountData: Buffer | null;
}): Promise<void> {
  const activeDest = activeDestination(params.config);
  const expectedAta = await deriveAssociatedTokenAddress(activeDest, params.mint, params.tokenProgram);
  if (params.destinationToken === expectedAta) {
    return;
  }

  if (!params.tokenAccountData) {
    throw new Error(
      `Destination token account ${params.destinationToken} not found. `
        + `Expected ATA for active escape destination ${activeDest}: ${expectedAta}.`,
    );
  }
  if (params.tokenAccountData.length < TOKEN_ACCOUNT_OWNER_OFFSET + 32) {
    throw new Error(
      `Destination ${params.destinationToken} is not a valid SPL token account.`,
    );
  }
  const owner = addressFromBytes(
    params.tokenAccountData.subarray(
      TOKEN_ACCOUNT_OWNER_OFFSET,
      TOKEN_ACCOUNT_OWNER_OFFSET + 32,
    ),
  );
  if (owner !== activeDest) {
    throw new Error(
      'Provided destination token account does not belong to the active escape destination. '
        + `Active destination: ${activeDest}; token account owner: ${owner}; `
        + `expected ATA: ${expectedAta}.`,
    );
  }
}

export async function deriveEscapeConfig(settings: Address, programId: Address): Promise<Address> {
  const [pda] = await derivePda(programId, [
    SEED_PREFIX,
    SEED_ESCAPE_CONFIG,
    addressBytes(settings),
  ]);
  return pda;
}

export async function deriveSmartAccount(
  settings: Address,
  accountIndex: number,
  programId: Address,
): Promise<ProgramDerivedAddress> {
  assertValidAccountIndex(accountIndex);
  return derivePda(programId, [
    SEED_PREFIX,
    addressBytes(settings),
    SEED_SMART_ACCOUNT,
    Buffer.from([accountIndex]),
  ]);
}

export async function deriveEmergencyExitState(
  settings: Address,
  programId: Address = DEFAULT_PROGRAM_ID,
): Promise<Address> {
  const [pda] = await derivePda(programId, [
    SEED_PREFIX,
    SEED_EMERGENCY_EXIT,
    addressBytes(settings),
  ]);
  return pda;
}

/**
 * ConfigureEscapeDestination signed by an Ed25519 Admin. When EE is
 * configured the program requires the EE state at account 6 and refuses the
 * change while an exit is Pending or Active.
 */
export function buildConfigureEscapeDestinationInstruction(params: {
  programId: Address;
  settings: Address;
  escapeConfig: Address;
  admin: Address;
  feePayer: Address;
  destination: Address;
  emergencyExitState?: Address;
}): Instruction {
  const accounts = [
    meta(params.settings, AccountRole.WRITABLE),
    meta(params.escapeConfig, AccountRole.WRITABLE),
    meta(params.admin, AccountRole.READONLY_SIGNER),
    meta(params.feePayer, AccountRole.WRITABLE_SIGNER),
    meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
    meta(RENT_SYSVAR_ADDRESS, AccountRole.READONLY),
  ];
  if (params.emergencyExitState) {
    accounts.push(meta(params.emergencyExitState, AccountRole.READONLY));
  }
  return ix(
    params.programId,
    accounts,
    Buffer.concat([
      Buffer.from([DISCRIMINATOR_CONFIGURE_ESCAPE_DESTINATION]),
      Buffer.from(addressBytes(params.destination)),
    ]),
  );
}

export function buildExecuteEscapeSolInstruction(params: {
  programId: Address;
  settings: Address;
  escapeConfig: Address;
  smartAccount: Address;
  escapeSigner: Address;
  destination: Address;
  accountIndex: number;
  accountBump: number;
  lamports: bigint;
  emergencyExitState?: Address;
}): Instruction {
  assertValidAccountIndex(params.accountIndex);
  assertValidAccountIndex(params.accountBump, 'accountBump');
  return ix(
    params.programId,
    [
      meta(params.settings, AccountRole.READONLY),
      meta(params.escapeConfig, AccountRole.WRITABLE),
      meta(params.smartAccount, AccountRole.WRITABLE),
      meta(params.escapeSigner, AccountRole.READONLY_SIGNER),
      meta(params.destination, AccountRole.WRITABLE),
      meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
      meta(params.emergencyExitState ?? SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
    ],
    Buffer.concat([
      Buffer.from([DISCRIMINATOR_EXECUTE_ESCAPE_SOL, params.accountIndex, params.accountBump]),
      writeU64Le(params.lamports),
    ]),
  );
}

export function buildExecuteEscapeTokenInstruction(params: {
  programId: Address;
  settings: Address;
  escapeConfig: Address;
  smartAccount: Address;
  escapeSigner: Address;
  sourceToken: Address;
  destinationToken: Address;
  mint: Address;
  tokenProgram: Address;
  accountIndex: number;
  accountBump: number;
  amount: bigint;
  emergencyExitState?: Address;
  /** Mark the smart account writable so a full classic sweep can close the source and return its rent. */
  reclaimRent?: boolean;
}): Instruction {
  assertValidAccountIndex(params.accountIndex);
  assertValidAccountIndex(params.accountBump, 'accountBump');
  return ix(
    params.programId,
    [
      meta(params.settings, AccountRole.READONLY),
      meta(params.escapeConfig, AccountRole.WRITABLE),
      meta(params.smartAccount, params.reclaimRent ? AccountRole.WRITABLE : AccountRole.READONLY),
      meta(params.escapeSigner, AccountRole.READONLY_SIGNER),
      meta(params.sourceToken, AccountRole.WRITABLE),
      meta(params.destinationToken, AccountRole.WRITABLE),
      meta(params.mint, AccountRole.READONLY),
      meta(params.tokenProgram, AccountRole.READONLY),
      meta(params.emergencyExitState ?? SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
    ],
    Buffer.concat([
      Buffer.from([DISCRIMINATOR_EXECUTE_ESCAPE_TOKEN, params.accountIndex, params.accountBump]),
      writeU64Le(params.amount),
    ]),
  );
}

export interface DiscoveredKaminoObligation {
  marketName: string;
  market: Address;
  obligation: Address;
}

export async function deriveKaminoObligation(owner: Address, market: Address): Promise<Address> {
  const zero = new Uint8Array(32);
  const [pda] = await getProgramDerivedAddress({
    programAddress: KLEND_PROGRAM_ID,
    seeds: [
      new Uint8Array([0]),
      new Uint8Array([0]),
      addressBytes(owner),
      addressBytes(market),
      zero,
      zero,
    ],
  });
  return pda;
}

export async function discoverKaminoObligations(
  rpc: Pick<ExitRpc, 'getAccountInfo'>,
  smartAccount: Address,
): Promise<DiscoveredKaminoObligation[]> {
  const found: DiscoveredKaminoObligation[] = [];
  for (const listing of KAMINO_LEND_MARKETS) {
    const obligation = await deriveKaminoObligation(smartAccount, listing.market);
    const info = await rpc.getAccountInfo(obligation);
    if (info && info.data.length > 0) {
      found.push({
        marketName: listing.name,
        market: listing.market,
        obligation,
      });
    }
  }
  return found;
}

export interface DiscoveredKaminoVaultFarm {
  vaultName: string;
  vault: Address;
  farm: Address;
  userState: Address;
}

export async function deriveKaminoFarmUserState(farm: Address, owner: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: KFARMS_PROGRAM_ID,
    seeds: [new Uint8Array(Buffer.from('user')), addressBytes(farm), addressBytes(owner)],
  });
  return pda;
}

export async function discoverKaminoVaultFarms(
  rpc: Pick<ExitRpc, 'getAccountInfo'>,
  smartAccount: Address,
): Promise<DiscoveredKaminoVaultFarm[]> {
  const found: DiscoveredKaminoVaultFarm[] = [];
  for (const listing of KAMINO_EARN_VAULT_FARMS) {
    const userState = await deriveKaminoFarmUserState(listing.farm, smartAccount);
    const info = await rpc.getAccountInfo(userState);
    if (info && info.data.length > 0) {
      found.push({
        vaultName: listing.name,
        vault: listing.vault,
        farm: listing.farm,
        userState,
      });
    }
  }
  return found;
}

export function describeStrandedVenues(params: {
  hasPhoenix: boolean;
  kaminoObligations: readonly DiscoveredKaminoObligation[];
  kaminoVaultFarms?: readonly DiscoveredKaminoVaultFarm[];
}): string | null {
  const notes: string[] = [];
  if (params.hasPhoenix) {
    notes.push(
      'Phoenix collateral stays in the trader account. This CLI sweeps the wallet, not an open perps position.',
    );
  }
  if (params.kaminoObligations.length > 0) {
    const markets = params.kaminoObligations.map((o) => o.marketName).join(', ');
    notes.push(
      `Kamino Lend obligation(s) found (${markets}) and left in place. This CLI sweeps wallet balances, not Kamino positions.`,
    );
  }
  if (params.kaminoVaultFarms && params.kaminoVaultFarms.length > 0) {
    const vaults = params.kaminoVaultFarms.map((v) => v.vaultName).join(', ');
    notes.push(
      `Kamino Earn vault farm stake(s) found (${vaults}) and left in place. This CLI sweeps wallet balances, not staked Kamino Earn shares.`,
    );
  }
  return notes.length > 0 ? notes.join(' ') : null;
}
