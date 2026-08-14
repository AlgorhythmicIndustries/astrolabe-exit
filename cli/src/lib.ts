import {
  decodePendingOfframp,
  decodePendingTransfer,
  PENDING_OFFRAMP_ACCOUNT_SIZE,
  PENDING_TRANSFER_ACCOUNT_SIZE,
  PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR,
  PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR,
  PENDING_OFFRAMP_SETTINGS_OFFSET,
  PENDING_TRANSFER_SETTINGS_OFFSET,
  PendingAssetKind,
} from '@astrolabe/program-v2-sdk';
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  type Connection,
} from '@solana/web3.js';
import { Buffer } from 'node:buffer';

export {
  PENDING_OFFRAMP_ACCOUNT_SIZE,
  PENDING_TRANSFER_ACCOUNT_SIZE,
};

export const DEFAULT_PROGRAM_ID = new PublicKey('7v2QZzbXYTw7Qv1UJN1KaMgPhdP6Y9x9WvczYV21a47o');
export const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
);

export const SETTINGS_DISCRIMINATOR = 2;
export const ESCAPE_CONFIG_DISCRIMINATOR = 6;
export const SETTINGS_HEADER_LEN = 24;
export const SETTINGS_COMPROMISE_LOCK_OFFSET = 5;
export const DISCRIMINATOR_SET_COMPROMISE_LOCK = 35;
export const DISCRIMINATOR_CANCEL_SEND = 30;
export const DISCRIMINATOR_CANCEL_OFFRAMP = 33;
export const SETTINGS_SIGNER_LEN = 35;
export const ESCAPE_CONFIG_LEN = 112;
export const ESCAPE_DESTINATION_OFFSET = 40;
export const ESCAPE_PENDING_DESTINATION_OFFSET = 72;
export const ESCAPE_PENDING_ACTIVATION_TS_OFFSET = 104;
export const PERMISSION_ESCAPE = 1 << 2;
export const DISCRIMINATOR_EXECUTE_ESCAPE_TOKEN = 26;
export const DISCRIMINATOR_EXECUTE_ESCAPE_SOL = 27;
export const TOKEN_ACCOUNT_OWNER_OFFSET = 32;

const SEED_PREFIX = Buffer.from('smart_account');
const SEED_ESCAPE_CONFIG = Buffer.from('escape_config');
const SEED_SMART_ACCOUNT = Buffer.from('smart_account');
const SEED_EMERGENCY_EXIT = Buffer.from('emergency_exit');
const SEED_PENDING_TRANSFER = Buffer.from('pending_transfer');
const SEED_PENDING_OFFRAMP = Buffer.from('pending_offramp');

export type SettingsSigner = {
  keyType: 'ed25519' | 'secp256r1' | `unknown-${number}`;
  identity: string;
  permissionsMask: number;
  canEscape: boolean;
};

export type EscapeConfig = {
  destination: PublicKey | null;
  pendingDestination: PublicKey | null;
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

export function parseSettingsHeader(data: Buffer): { compromiseLocked: boolean; eeConfigured: boolean } {
  if (data.length < SETTINGS_HEADER_LEN || data[0] !== SETTINGS_DISCRIMINATOR) {
    throw new Error('Account is not an Astrolabe settings account.');
  }
  return {
    eeConfigured: data[4] !== 0,
    compromiseLocked: data[SETTINGS_COMPROMISE_LOCK_OFFSET] !== 0,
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
  address: PublicKey;
  account: ReturnType<typeof decodePendingTransfer>;
  summary: PendingSendSummary;
};

export type EnumeratedPendingOfframp = {
  address: PublicKey;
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

export function derivePendingTransfer(
  settings: PublicKey,
  nonce: bigint,
  programId: PublicKey,
): PublicKey {
  return derivePendingTransferWithBump(settings, nonce, programId)[0];
}

function derivePendingTransferWithBump(
  settings: PublicKey,
  nonce: bigint,
  programId: PublicKey,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [SEED_PREFIX, SEED_PENDING_TRANSFER, settings.toBuffer(), writeU64Le(nonce)],
    programId,
  );
}

export function derivePendingOfframp(
  settings: PublicKey,
  nonce: bigint,
  programId: PublicKey,
): PublicKey {
  return derivePendingOfframpWithBump(settings, nonce, programId)[0];
}

function derivePendingOfframpWithBump(
  settings: PublicKey,
  nonce: bigint,
  programId: PublicKey,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [SEED_PREFIX, SEED_PENDING_OFFRAMP, settings.toBuffer(), writeU64Le(nonce)],
    programId,
  );
}

export async function enumeratePendingActivity(
  connection: Pick<Connection, 'getProgramAccounts'>,
  programId: PublicKey,
  settings: PublicKey,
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
        { memcmp: { offset: 0, bytes: '8' } },
        { memcmp: { offset: PENDING_TRANSFER_SETTINGS_OFFSET, bytes: settings.toBase58() } },
      ],
    }),
    connection.getProgramAccounts(programId, {
      filters: [
        { dataSize: PENDING_OFFRAMP_ACCOUNT_SIZE },
        { memcmp: { offset: 0, bytes: '9' } },
        { memcmp: { offset: PENDING_OFFRAMP_SETTINGS_OFFSET, bytes: settings.toBase58() } },
      ],
    }),
  ]);

  const settingsBase58 = settings.toBase58();
  const errors: PendingEnumerationError[] = [];
  const sends = sendAccounts.flatMap(({ pubkey, account }) => {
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
      const [expected, bump] = derivePendingTransferWithBump(settings, decoded.nonce, programId);
      if (!expected.equals(pubkey) || decoded.bump !== bump) {
        throw new Error(`non-canonical PDA; expected ${expected.toBase58()}`);
      }
      if (decoded.recipientGrossAmount === 0n
        || decoded.escrowTargetAmount
          !== decoded.recipientGrossAmount + decoded.platformFeeGrossAmount
        || decoded.actualSourceDebit < decoded.escrowTargetAmount) {
        throw new Error('invalid PendingTransfer amount invariants');
      }
      const timing = maturity(decoded.executableAt, nowUnixSeconds);
      return [{
        address: pubkey,
        account: decoded,
        summary: {
          address: pubkey.toBase58(),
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
              && decoded.tokenProgram !== TOKEN_PROGRAM_ID.toBase58(),
          },
        },
      }];
    } catch (error) {
      errors.push({
        kind: 'send',
        address: pubkey.toBase58(),
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  });

  const offramps = offrampAccounts.flatMap(({ pubkey, account }) => {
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
      const [expected, bump] = derivePendingOfframpWithBump(settings, decoded.nonce, programId);
      if (!expected.equals(pubkey) || decoded.bump !== bump) {
        throw new Error(`non-canonical PDA; expected ${expected.toBase58()}`);
      }
      if (
        decoded.amount === 0n
        || decoded.escrowTargetAmount !== decoded.amount + decoded.platformFeeGrossAmount
        || decoded.actualSourceDebit < decoded.escrowTargetAmount
      ) {
        throw new Error('invalid PendingOfframp amount invariants');
      }
      const timing = maturity(decoded.executableAt, nowUnixSeconds);
      return [{
        address: pubkey,
        account: decoded,
        summary: {
          address: pubkey.toBase58(),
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
              && decoded.tokenProgram !== TOKEN_PROGRAM_ID.toBase58(),
            sourceDebitExceedsEscrowAmount: decoded.actualSourceDebit > decoded.amount,
          },
        },
      }];
    } catch (error) {
      errors.push({
        kind: 'offramp',
        address: pubkey.toBase58(),
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  });

  return { sends, offramps, errors };
}

export async function fetchPendingActivity(
  connection: Pick<Connection, 'getProgramAccounts'>,
  programId: PublicKey,
  settings: PublicKey,
): Promise<{
  sends: PendingSendSummary[];
  offramps: PendingOfframpSummary[];
  errors: PendingEnumerationError[];
}> {
  const activity = await enumeratePendingActivity(connection, programId, settings);
  return {
    sends: activity.sends.map(({ summary }) => summary),
    offramps: activity.offramps.map(({ summary }) => summary),
    errors: activity.errors,
  };
}

export function buildSetCompromiseLockInstruction(params: {
  programId: PublicKey;
  settings: PublicKey;
  escapeSigner: PublicKey;
  locked: boolean;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: params.programId,
    keys: [
      { pubkey: params.settings, isSigner: false, isWritable: true },
      { pubkey: params.escapeSigner, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([DISCRIMINATOR_SET_COMPROMISE_LOCK, params.locked ? 1 : 0]),
  });
}

export function buildCancelSendInstruction(params: {
  programId: PublicKey;
  settings: PublicKey;
  smartAccount: PublicKey;
  payer: PublicKey;
  signer: PublicKey;
  pendingTransfer: PublicKey;
  rentDestination: PublicKey;
  sourceToken: PublicKey;
  escrowToken: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  nonce: bigint;
  assetKind: PendingAssetKind;
}): TransactionInstruction {
  const mintKey = params.assetKind === PendingAssetKind.Token
    ? { pubkey: params.mint, isSigner: false, isWritable: true }
    : { pubkey: SystemProgram.programId, isSigner: false, isWritable: false };
  return new TransactionInstruction({
    programId: params.programId,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: params.settings, isSigner: false, isWritable: false },
      { pubkey: params.smartAccount, isSigner: false, isWritable: true },
      { pubkey: params.signer, isSigner: true, isWritable: false },
      { pubkey: params.pendingTransfer, isSigner: false, isWritable: true },
      { pubkey: params.rentDestination, isSigner: false, isWritable: true },
      { pubkey: params.sourceToken, isSigner: false, isWritable: true },
      { pubkey: params.escrowToken, isSigner: false, isWritable: true },
      mintKey,
      {
        pubkey: params.assetKind === PendingAssetKind.Token ? params.tokenProgram : SystemProgram.programId,
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([DISCRIMINATOR_CANCEL_SEND]), writeU64Le(params.nonce)]),
  });
}

export function buildCancelOfframpInstruction(params: {
  programId: PublicKey;
  settings: PublicKey;
  smartAccount: PublicKey;
  payer: PublicKey;
  signer: PublicKey;
  pendingOfframp: PublicKey;
  rentDestination: PublicKey;
  sourceToken: PublicKey;
  escrowToken: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  nonce: bigint;
  assetKind: PendingAssetKind;
}): TransactionInstruction {
  const mintKey = params.assetKind === PendingAssetKind.Token
    ? { pubkey: params.mint, isSigner: false, isWritable: true }
    : { pubkey: SystemProgram.programId, isSigner: false, isWritable: false };
  return new TransactionInstruction({
    programId: params.programId,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: params.settings, isSigner: false, isWritable: false },
      { pubkey: params.smartAccount, isSigner: false, isWritable: true },
      { pubkey: params.signer, isSigner: true, isWritable: false },
      { pubkey: params.pendingOfframp, isSigner: false, isWritable: true },
      { pubkey: params.rentDestination, isSigner: false, isWritable: true },
      { pubkey: params.sourceToken, isSigner: false, isWritable: true },
      { pubkey: params.escrowToken, isSigner: false, isWritable: true },
      mintKey,
      {
        pubkey: params.assetKind === PendingAssetKind.Token ? params.tokenProgram : SystemProgram.programId,
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([DISCRIMINATOR_CANCEL_OFFRAMP]), writeU64Le(params.nonce)]),
  });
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
      identity: new PublicKey(key.subarray(0, 32)).toBase58(),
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
  const destination = new PublicKey(
    data.subarray(ESCAPE_DESTINATION_OFFSET, ESCAPE_DESTINATION_OFFSET + 32),
  );
  const pendingDestination = new PublicKey(
    data.subarray(
      ESCAPE_PENDING_DESTINATION_OFFSET,
      ESCAPE_PENDING_DESTINATION_OFFSET + 32,
    ),
  );
  return {
    destination: destination.equals(PublicKey.default) ? null : destination,
    pendingDestination: pendingDestination.equals(PublicKey.default) ? null : pendingDestination,
    pendingActivationTs: data.readBigInt64LE(ESCAPE_PENDING_ACTIVATION_TS_OFFSET),
  };
}

export function activeDestination(
  config: EscapeConfig,
  nowUnixSeconds = BigInt(Math.floor(Date.now() / 1000)),
): PublicKey {
  if (config.destination) {
    return config.destination;
  }
  if (config.pendingDestination && config.pendingActivationTs <= nowUnixSeconds) {
    return config.pendingDestination;
  }
  throw new Error('Escape destination is not active yet.');
}

export function assertEd25519EscapeSigner(
  signers: SettingsSigner[],
  escapeSigner: PublicKey,
): void {
  const match = signers.find((signer) => signer.identity === escapeSigner.toBase58());
  if (!match) {
    throw new Error(
      `Escape signer ${escapeSigner.toBase58()} is not registered on this settings account.`,
    );
  }
  if (match.keyType !== 'ed25519') {
    throw new Error(
      'Escape permission requires an Ed25519 signer. Secp256r1 (passkey) signers cannot use the escape path.',
    );
  }
  if (!match.canEscape) {
    throw new Error(
      `Signer ${escapeSigner.toBase58()} is registered but does not have the Escape permission bit.`,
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

export function deriveAssociatedTokenAddress(
  owner: PublicKey,
  mint: PublicKey,
  tokenProgram: PublicKey,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0];
}

export function assertDestinationTokenMatchesActiveDestination(params: {
  config: EscapeConfig;
  destinationToken: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  tokenAccountData: Buffer | null;
}): void {
  const activeDest = activeDestination(params.config);
  const expectedAta = deriveAssociatedTokenAddress(activeDest, params.mint, params.tokenProgram);
  if (params.destinationToken.equals(expectedAta)) {
    return;
  }

  if (!params.tokenAccountData) {
    throw new Error(
      `Destination token account ${params.destinationToken.toBase58()} not found. `
        + `Expected ATA for active escape destination ${activeDest.toBase58()}: ${expectedAta.toBase58()}.`,
    );
  }
  if (params.tokenAccountData.length < TOKEN_ACCOUNT_OWNER_OFFSET + 32) {
    throw new Error(
      `Destination ${params.destinationToken.toBase58()} is not a valid SPL token account.`,
    );
  }
  const owner = new PublicKey(
    params.tokenAccountData.subarray(
      TOKEN_ACCOUNT_OWNER_OFFSET,
      TOKEN_ACCOUNT_OWNER_OFFSET + 32,
    ),
  );
  if (!owner.equals(activeDest)) {
    throw new Error(
      'Provided destination token account does not belong to the active escape destination. '
        + `Active destination: ${activeDest.toBase58()}; token account owner: ${owner.toBase58()}; `
        + `expected ATA: ${expectedAta.toBase58()}.`,
    );
  }
}

export function deriveEscapeConfig(settings: PublicKey, programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [SEED_PREFIX, SEED_ESCAPE_CONFIG, settings.toBuffer()],
    programId,
  )[0];
}

export function deriveSmartAccount(
  settings: PublicKey,
  accountIndex: number,
  programId: PublicKey,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [SEED_PREFIX, settings.toBuffer(), SEED_SMART_ACCOUNT, Buffer.from([accountIndex])],
    programId,
  );
}

export function deriveEmergencyExitState(
  settings: PublicKey,
  programId: PublicKey = DEFAULT_PROGRAM_ID,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [SEED_PREFIX, SEED_EMERGENCY_EXIT, settings.toBuffer()],
    programId,
  )[0];
}

export function buildExecuteEscapeSolInstruction(params: {
  programId: PublicKey;
  settings: PublicKey;
  escapeConfig: PublicKey;
  smartAccount: PublicKey;
  escapeSigner: PublicKey;
  destination: PublicKey;
  accountIndex: number;
  accountBump: number;
  lamports: bigint;
  emergencyExitState?: PublicKey;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: params.programId,
    keys: [
      { pubkey: params.settings, isSigner: false, isWritable: false },
      { pubkey: params.escapeConfig, isSigner: false, isWritable: true },
      { pubkey: params.smartAccount, isSigner: false, isWritable: true },
      { pubkey: params.escapeSigner, isSigner: true, isWritable: false },
      { pubkey: params.destination, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      {
        pubkey: params.emergencyExitState ?? SystemProgram.programId,
        isSigner: false,
        isWritable: false,
      },
    ],
    data: Buffer.concat([
      Buffer.from([DISCRIMINATOR_EXECUTE_ESCAPE_SOL, params.accountIndex, params.accountBump]),
      writeU64Le(params.lamports),
    ]),
  });
}

export function buildExecuteEscapeTokenInstruction(params: {
  programId: PublicKey;
  settings: PublicKey;
  escapeConfig: PublicKey;
  smartAccount: PublicKey;
  escapeSigner: PublicKey;
  sourceToken: PublicKey;
  destinationToken: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  accountIndex: number;
  accountBump: number;
  amount: bigint;
  emergencyExitState?: PublicKey;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: params.programId,
    keys: [
      { pubkey: params.settings, isSigner: false, isWritable: false },
      { pubkey: params.escapeConfig, isSigner: false, isWritable: true },
      { pubkey: params.smartAccount, isSigner: false, isWritable: false },
      { pubkey: params.escapeSigner, isSigner: true, isWritable: false },
      { pubkey: params.sourceToken, isSigner: false, isWritable: true },
      { pubkey: params.destinationToken, isSigner: false, isWritable: true },
      { pubkey: params.mint, isSigner: false, isWritable: false },
      { pubkey: params.tokenProgram, isSigner: false, isWritable: false },
      {
        pubkey: params.emergencyExitState ?? SystemProgram.programId,
        isSigner: false,
        isWritable: false,
      },
    ],
    data: Buffer.concat([
      Buffer.from([DISCRIMINATOR_EXECUTE_ESCAPE_TOKEN, params.accountIndex, params.accountBump]),
      writeU64Le(params.amount),
    ]),
  });
}
