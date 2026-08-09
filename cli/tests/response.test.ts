import { Buffer } from 'node:buffer';
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from '@solana/web3.js';
import { PendingAssetKind } from '@astrolabe/program-v2-sdk';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROGRAM_ID,
  ESCAPE_CONFIG_DISCRIMINATOR,
  ESCAPE_CONFIG_LEN,
  ESCAPE_DESTINATION_OFFSET,
  PERMISSION_ESCAPE,
  PENDING_OFFRAMP_ACCOUNT_SIZE,
  PENDING_TRANSFER_ACCOUNT_SIZE,
  SETTINGS_COMPROMISE_LOCK_OFFSET,
  SETTINGS_DISCRIMINATOR,
  SETTINGS_HEADER_LEN,
  SETTINGS_SIGNER_LEN,
  TOKEN_PROGRAM_ID,
  deriveAssociatedTokenAddress,
  deriveEscapeConfig,
  derivePendingOfframp,
  derivePendingTransfer,
  deriveSmartAccount,
  enumeratePendingActivity,
} from '../src/lib.js';
import {
  runCompromiseResponse,
  type CompromiseResponseReport,
  type ResponsePhase,
} from '../src/response.js';

function key(fill: number): PublicKey {
  return new PublicKey(Uint8Array.from({ length: 32 }, () => fill));
}

function account(data: Buffer, owner = DEFAULT_PROGRAM_ID, lamports = 1_000): {
  data: Buffer;
  executable: boolean;
  lamports: number;
  owner: PublicKey;
  rentEpoch: number;
} {
  return { data, executable: false, lamports, owner, rentEpoch: 0 };
}

function settingsData(signer: PublicKey, locked = false): Buffer {
  const data = Buffer.alloc(SETTINGS_HEADER_LEN + 4 + SETTINGS_SIGNER_LEN);
  data[0] = SETTINGS_DISCRIMINATOR;
  data[1] = 1;
  data[SETTINGS_COMPROMISE_LOCK_OFFSET] = locked ? 1 : 0;
  data.writeUInt32LE(1, SETTINGS_HEADER_LEN);
  data[SETTINGS_HEADER_LEN + 4] = 0;
  signer.toBuffer().copy(data, SETTINGS_HEADER_LEN + 5);
  data[SETTINGS_HEADER_LEN + 38] = PERMISSION_ESCAPE;
  return data;
}

function escapeConfigData(settings: PublicKey, destination: PublicKey): Buffer {
  const data = Buffer.alloc(ESCAPE_CONFIG_LEN);
  data[0] = ESCAPE_CONFIG_DISCRIMINATOR;
  data[1] = 1;
  settings.toBuffer().copy(data, 8);
  destination.toBuffer().copy(data, ESCAPE_DESTINATION_OFFSET);
  return data;
}

function writeAddress(data: Buffer, offset: number, value: PublicKey): void {
  value.toBuffer().copy(data, offset);
}

function pendingSendFixture(params: {
  settings: PublicKey;
  nonce: bigint;
  accountIndex?: number;
  assetKind?: PendingAssetKind;
  mint?: PublicKey;
  source?: PublicKey;
  escrow?: PublicKey;
}): { address: PublicKey; data: Buffer } {
  const accountIndex = params.accountIndex ?? 0;
  const assetKind = params.assetKind ?? PendingAssetKind.Sol;
  const smart = deriveSmartAccount(params.settings, accountIndex, DEFAULT_PROGRAM_ID)[0];
  const address = derivePendingTransfer(params.settings, params.nonce, DEFAULT_PROGRAM_ID);
  const bump = PublicKey.findProgramAddressSync(
    [
      Buffer.from('smart_account'),
      Buffer.from('pending_transfer'),
      params.settings.toBuffer(),
      (() => {
        const value = Buffer.alloc(8);
        value.writeBigUInt64LE(params.nonce);
        return value;
      })(),
    ],
    DEFAULT_PROGRAM_ID,
  )[1];
  const system = SystemProgram.programId;
  const mint = assetKind === PendingAssetKind.Sol ? system : (params.mint ?? key(81));
  const source = assetKind === PendingAssetKind.Sol ? system : (params.source ?? key(82));
  const escrow = assetKind === PendingAssetKind.Sol ? system : (params.escrow ?? key(83));
  const data = Buffer.alloc(PENDING_TRANSFER_ACCOUNT_SIZE);
  data[0] = 7;
  data[1] = 1;
  data[2] = bump;
  data[3] = 0;
  data[4] = assetKind;
  data[5] = accountIndex;
  data[6] = 1;
  data.writeBigUInt64LE(params.nonce, 8);
  data.writeBigUInt64LE(1_000n, 16);
  data.writeBigUInt64LE(990n, 24);
  data.writeBigUInt64LE(10n, 32);
  data.writeBigUInt64LE(1_010n, 40);
  data.writeBigUInt64LE(1_010n, 48);
  data.writeBigUInt64LE(500n, 56);
  data.writeBigInt64LE(100n, 64);
  data.writeBigInt64LE(200n, 72);
  data.writeBigInt64LE(123n, 80);
  data.writeBigInt64LE(90n, 88);
  data.writeBigUInt64LE(2n, 96);
  data.writeBigUInt64LE(999n, 104);
  data.writeInt32LE(-8, 112);
  writeAddress(data, 120, params.settings);
  writeAddress(data, 152, smart);
  writeAddress(data, 184, mint);
  writeAddress(data, 216, assetKind === PendingAssetKind.Sol ? system : TOKEN_PROGRAM_ID);
  writeAddress(data, 248, source);
  writeAddress(data, 280, escrow);
  writeAddress(data, 312, key(84));
  writeAddress(data, 344, key(85));
  writeAddress(data, 408, key(86));
  writeAddress(data, 440, key(87));
  return { address, data };
}

function pendingOfframpFixture(params: {
  settings: PublicKey;
  nonce: bigint;
  accountIndex?: number;
}): { address: PublicKey; data: Buffer } {
  const accountIndex = params.accountIndex ?? 0;
  const smart = deriveSmartAccount(params.settings, accountIndex, DEFAULT_PROGRAM_ID)[0];
  const address = derivePendingOfframp(params.settings, params.nonce, DEFAULT_PROGRAM_ID);
  const bump = PublicKey.findProgramAddressSync(
    [
      Buffer.from('smart_account'),
      Buffer.from('pending_offramp'),
      params.settings.toBuffer(),
      (() => {
        const value = Buffer.alloc(8);
        value.writeBigUInt64LE(params.nonce);
        return value;
      })(),
    ],
    DEFAULT_PROGRAM_ID,
  )[1];
  const data = Buffer.alloc(PENDING_OFFRAMP_ACCOUNT_SIZE);
  data[0] = 8;
  data[1] = 1;
  data[2] = bump;
  data[3] = 0;
  data[4] = PendingAssetKind.Sol;
  data[5] = accountIndex;
  data.writeBigUInt64LE(params.nonce, 8);
  data.writeBigUInt64LE(2_000n, 16); // amount
  data.writeBigUInt64LE(2_000n, 24); // expected net
  data.writeBigUInt64LE(0n, 32); // platform fee
  data.writeBigUInt64LE(2_000n, 40); // escrow target
  data.writeBigUInt64LE(2_000n, 48); // actual debit
  data.writeBigUInt64LE(500n, 56); // state rent
  data.writeBigInt64LE(100n, 64); // created
  data.writeBigInt64LE(200n, 72); // executable
  writeAddress(data, 120, params.settings);
  writeAddress(data, 152, smart);
  for (const offset of [184, 216, 248, 280]) writeAddress(data, offset, SystemProgram.programId);
  writeAddress(data, 312, SystemProgram.programId); // fee recipient placeholder
  writeAddress(data, 376, key(88));
  writeAddress(data, 408, key(89));
  return { address, data };
}

function tokenData(mint: PublicKey, owner: PublicKey, amount: bigint): Buffer {
  const data = Buffer.alloc(165);
  writeAddress(data, 0, mint);
  writeAddress(data, 32, owner);
  data.writeBigUInt64LE(amount, 64);
  data[108] = 1;
  return data;
}

function createHarness(params: {
  sendCount?: number;
  offrampCount?: number;
  withToken?: boolean;
  locked?: boolean;
}) {
  const escapeSigner = Keypair.generate();
  const feePayer = Keypair.generate();
  const settings = key(50);
  const destination = key(51);
  const smart = deriveSmartAccount(settings, 0, DEFAULT_PROGRAM_ID)[0];
  const settingsBuffer = settingsData(escapeSigner.publicKey, params.locked);
  const escapeConfig = deriveEscapeConfig(settings, DEFAULT_PROGRAM_ID);
  const sends = new Map<string, Buffer>();
  const offramps = new Map<string, Buffer>();
  for (let i = 0; i < (params.sendCount ?? 1); i += 1) {
    const fixture = pendingSendFixture({ settings, nonce: BigInt(i + 1) });
    sends.set(fixture.address.toBase58(), fixture.data);
  }
  for (let i = 0; i < (params.offrampCount ?? 1); i += 1) {
    const fixture = pendingOfframpFixture({ settings, nonce: BigInt(i + 101) });
    offramps.set(fixture.address.toBase58(), fixture.data);
  }
  const mint = key(52);
  const sourceToken = deriveAssociatedTokenAddress(smart, mint, TOKEN_PROGRAM_ID);
  const sourceData = tokenData(mint, smart, params.withToken === false ? 0n : 300n);
  let smartLamports = 2_000;
  const phases: ResponsePhase[] = [];
  const filters: unknown[] = [];

  const connection = {
    getProgramAccounts: async (_program: PublicKey, config: { filters?: unknown[] }) => {
      filters.push(config.filters);
      const dataSize = (config.filters?.[0] as { dataSize: number }).dataSize;
      const entries = dataSize === PENDING_TRANSFER_ACCOUNT_SIZE ? sends : offramps;
      return [...entries].map(([address, data]) => ({
        pubkey: new PublicKey(address),
        account: account(data),
      }));
    },
    getAccountInfo: async (address: PublicKey) => {
      const value = address.toBase58();
      if (address.equals(settings)) return account(settingsBuffer);
      if (address.equals(escapeConfig)) return account(escapeConfigData(settings, destination));
      if (address.equals(smart)) return account(Buffer.alloc(0), DEFAULT_PROGRAM_ID, smartLamports);
      if (address.equals(sourceToken)) return account(sourceData, TOKEN_PROGRAM_ID);
      if (sends.has(value)) return account(sends.get(value)!);
      if (offramps.has(value)) return account(offramps.get(value)!);
      return null;
    },
    getTokenAccountsByOwner: async (_owner: PublicKey, filter: { programId: PublicKey }) => ({
      context: { slot: 1 },
      value: filter.programId.equals(TOKEN_PROGRAM_ID)
        ? [{ pubkey: sourceToken, account: account(sourceData, TOKEN_PROGRAM_ID) }]
        : [],
    }),
    getMinimumBalanceForRentExemption: async () => 1_000,
  };

  const defaultSubmit = async (
    _instructions: TransactionInstruction[],
    context: { phase: ResponsePhase; target: PublicKey },
  ): Promise<string> => {
    phases.push(context.phase);
    if (context.phase === 'lock') settingsBuffer[SETTINGS_COMPROMISE_LOCK_OFFSET] = 1;
    if (context.phase === 'cancel-send') sends.delete(context.target.toBase58());
    if (context.phase === 'cancel-offramp') offramps.delete(context.target.toBase58());
    if (context.phase === 'sweep-token') sourceData.writeBigUInt64LE(0n, 64);
    if (context.phase === 'sweep-sol') smartLamports = 1_000;
    return `sig-${context.phase}-${phases.length}`;
  };

  const run = (overrides: {
    submit?: typeof defaultSubmit;
    resumeReport?: CompromiseResponseReport;
  } = {}) => runCompromiseResponse({
    connection: connection as never,
    rpcUrl: 'http://localhost:8899',
    programId: DEFAULT_PROGRAM_ID,
    settings,
    escapeSigner,
    feePayer,
    accountIndices: [0],
    submit: overrides.submit ?? defaultSubmit,
    resumeReport: overrides.resumeReport,
  });

  return {
    connection,
    settings,
    sends,
    offramps,
    sourceData,
    phases,
    filters,
    run,
    defaultSubmit,
  };
}

describe('pending enumeration', () => {
  it('uses exact data-size/discriminator/settings filters and decodes report fields', async () => {
    const harness = createHarness({ sendCount: 1, offrampCount: 1 });
    const result = await enumeratePendingActivity(
      harness.connection as never,
      DEFAULT_PROGRAM_ID,
      harness.settings,
      150n,
    );
    expect(harness.filters).toEqual([
      [
        { dataSize: 472 },
        { memcmp: { offset: 0, bytes: '8' } },
        { memcmp: { offset: 120, bytes: harness.settings.toBase58() } },
      ],
      [
        { dataSize: 440 },
        { memcmp: { offset: 0, bytes: '9' } },
        { memcmp: { offset: 120, bytes: harness.settings.toBase58() } },
      ],
    ]);
    expect(result.errors).toEqual([]);
    expect(result.sends[0]?.summary).toMatchObject({
      recipientGrossAmount: '1000',
      expectedRecipientNetAtInitiation: '990',
      platformFeeGrossAmount: '10',
      destinationOwner: key(84).toBase58(),
      mature: false,
      secondsUntilMaturity: '50',
      risk: { oracleValid: true, expectedTransferFeeAtInitiation: true },
    });
    expect(result.offramps[0]?.summary).toMatchObject({
      amount: '2000',
      destination: null,
      risk: { destinationBoundOnlyAtCompletion: true },
    });
  });
});

describe('lock-first compromise response', () => {
  it('submits the lock before multiple sends/offramps and all sweeps', async () => {
    const harness = createHarness({ sendCount: 2, offrampCount: 2 });
    const report = await harness.run();
    expect(harness.phases[0]).toBe('lock');
    expect(harness.phases.slice(1, 5)).toEqual([
      'cancel-send', 'cancel-send', 'cancel-offramp', 'cancel-offramp',
    ]);
    expect(harness.phases.slice(5)).toEqual(['sweep-token', 'sweep-sol']);
    expect(report.outcome).toBe('complete');
    expect(report.pending.sends).toHaveLength(2);
    expect(report.pending.offramps).toHaveLength(2);
    expect(report.lockConfirmed).toBe(true);
  });

  it('blocks every cancellation and sweep when the lock cannot be confirmed', async () => {
    const harness = createHarness({ sendCount: 1, offrampCount: 1 });
    const report = await harness.run({
      submit: async (_instructions, context) => {
        harness.phases.push(context.phase);
        throw new Error('lock rejected');
      },
    });
    expect(harness.phases).toEqual(['lock']);
    expect(report.outcome).toBe('blocked');
    expect(report.lockConfirmed).toBe(false);
  });

  it('treats already-closed and lost-race pending accounts as idempotent success', async () => {
    const harness = createHarness({ sendCount: 1, offrampCount: 1 });
    const firstSend = [...harness.sends.keys()][0]!;
    const report = await harness.run({
      submit: async (instructions, context) => {
        if (context.phase === 'lock') {
          const signature = await harness.defaultSubmit(instructions, context);
          harness.sends.delete(firstSend);
          return signature;
        }
        if (context.phase === 'cancel-offramp') {
          harness.offramps.delete(context.target.toBase58());
          throw new Error('RPC timeout after competing cancellation');
        }
        return harness.defaultSubmit(instructions, context);
      },
    });
    const current = report.operations.filter((operation) => operation.attempt === 1);
    expect(current.find((operation) => operation.phase === 'cancel-send')).toMatchObject({
      status: 'already-complete',
      detail: { reason: 'already-closed-before-submit' },
    });
    expect(current.find((operation) => operation.phase === 'cancel-offramp')).toMatchObject({
      status: 'already-complete',
      error: 'RPC timeout after competing cancellation',
    });
    expect(report.outcome).toBe('complete');
  });

  it('continues through cancellation and token-sweep failures and still sweeps SOL', async () => {
    const harness = createHarness({ sendCount: 1, offrampCount: 1 });
    const report = await harness.run({
      submit: async (instructions, context) => {
        if (context.phase === 'cancel-send') throw new Error('cancel failed');
        if (context.phase === 'sweep-token') throw new Error('token sweep failed');
        return harness.defaultSubmit(instructions, context);
      },
    });
    expect(harness.phases).toContain('sweep-sol');
    expect(report.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'cancel-send', status: 'failed' }),
      expect.objectContaining({ phase: 'sweep-token', status: 'failed' }),
      expect.objectContaining({ phase: 'sweep-sol', status: 'succeeded' }),
    ]));
    expect(report.outcome).toBe('partial');
  });

  it('resumes from its report and is idempotent after a complete first run', async () => {
    const harness = createHarness({ sendCount: 1, offrampCount: 1 });
    const first = await harness.run();
    const submissionsAfterFirst = harness.phases.length;
    const second = await harness.run({ resumeReport: first });
    expect(second.attempt).toBe(2);
    expect(second.outcome).toBe('complete');
    expect(harness.phases).toHaveLength(submissionsAfterFirst);
    expect(second.operations.filter((operation) => operation.attempt === 2)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: 'lock', status: 'already-complete' }),
        expect.objectContaining({ phase: 'sweep-sol', status: 'already-complete' }),
      ]),
    );
  });
});
