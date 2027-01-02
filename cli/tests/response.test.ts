import { Buffer } from 'node:buffer';
import {
  AccountRole,
  address,
  generateKeyPairSigner,
  getAddressDecoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from '@solana/kit';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROGRAM_ID,
  PendingAssetKind,
  PENDING_OFFRAMP_DISCRIMINATOR_B58,
  PENDING_TRANSFER_DISCRIMINATOR_B58,
  ESCAPE_CONFIG_DISCRIMINATOR,
  ESCAPE_CONFIG_LEN,
  ESCAPE_DESTINATION_OFFSET,
  ESCAPE_PENDING_ACTIVATION_TS_OFFSET,
  ESCAPE_PENDING_DESTINATION_OFFSET,
  PERMISSION_ESCAPE,
  PENDING_OFFRAMP_ACCOUNT_SIZE,
  PENDING_TRANSFER_ACCOUNT_SIZE,
  SETTINGS_COMPROMISE_LOCK_OFFSET,
  SETTINGS_DISCRIMINATOR,
  SETTINGS_HEADER_LEN,
  SETTINGS_SIGNER_LEN,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ID,
  addressBytes,
  deriveAssociatedTokenAddress,
  deriveEmergencyExitState,
  deriveEscapeConfig,
  derivePendingOfframp,
  derivePendingTransfer,
  deriveSettingsChanges,
  deriveSmartAccount,
  enumeratePendingActivity,
  writeU64Le,
} from '../src/lib.js';
import {
  runCompromiseResponse,
  type CompromiseResponseReport,
  type EscapeDestinationDecision,
  type ResponsePhase,
} from '../src/response.js';
import { settingsChangesData } from './settingsChangesFixture.js';
import { TOKEN_2022_PROGRAM_ID } from '../src/responseTypes.js';
import type { AccountInfo, ExitRpc } from '../src/rpc.js';

const addressDecoder = getAddressDecoder();
const NOW_SECONDS = 1_700_000_000n;

function key(fill: number): Address {
  return addressDecoder.decode(Uint8Array.from({ length: 32 }, () => fill));
}

function account(data: Buffer, owner: Address = DEFAULT_PROGRAM_ID, lamports = 1_000): AccountInfo {
  return { data: Uint8Array.from(data), owner, lamports };
}

function settingsData(signer: Address, locked = false): Buffer {
  const data = Buffer.alloc(SETTINGS_HEADER_LEN + 4 + SETTINGS_SIGNER_LEN);
  data[0] = SETTINGS_DISCRIMINATOR;
  data[1] = 1;
  data[SETTINGS_COMPROMISE_LOCK_OFFSET] = locked ? 1 : 0;
  data.writeUInt32LE(1, SETTINGS_HEADER_LEN);
  data[SETTINGS_HEADER_LEN + 4] = 0;
  Buffer.from(addressBytes(signer)).copy(data, SETTINGS_HEADER_LEN + 5);
  data[SETTINGS_HEADER_LEN + 38] = PERMISSION_ESCAPE;
  return data;
}

function escapeConfigData(settings: Address, destination: Address): Buffer {
  const data = Buffer.alloc(ESCAPE_CONFIG_LEN);
  data[0] = ESCAPE_CONFIG_DISCRIMINATOR;
  data[1] = 1;
  Buffer.from(addressBytes(settings)).copy(data, 8);
  Buffer.from(addressBytes(destination)).copy(data, ESCAPE_DESTINATION_OFFSET);
  return data;
}

function writeAddress(data: Buffer, offset: number, value: Address): void {
  Buffer.from(addressBytes(value)).copy(data, offset);
}

async function pendingSendFixture(params: {
  settings: Address;
  nonce: bigint;
  accountIndex?: number;
  assetKind?: PendingAssetKind;
  mint?: Address;
  source?: Address;
  escrow?: Address;
}): Promise<{ address: Address; data: Buffer }> {
  const accountIndex = params.accountIndex ?? 0;
  const assetKind = params.assetKind ?? PendingAssetKind.Sol;
  const [smart] = await deriveSmartAccount(params.settings, accountIndex, DEFAULT_PROGRAM_ID);
  const [pda, bump] = await getProgramDerivedAddress({
    programAddress: DEFAULT_PROGRAM_ID,
    seeds: [
      Buffer.from('smart_account'),
      Buffer.from('pending_transfer'),
      addressBytes(params.settings),
      writeU64Le(params.nonce),
    ],
  });
  const expected = await derivePendingTransfer(params.settings, params.nonce, DEFAULT_PROGRAM_ID);
  if (pda !== expected) {
    throw new Error('pending send fixture PDA mismatch');
  }
  const system = SYSTEM_PROGRAM_ADDRESS;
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
  return { address: pda, data };
}

async function pendingOfframpFixture(params: {
  settings: Address;
  nonce: bigint;
  accountIndex?: number;
}): Promise<{ address: Address; data: Buffer }> {
  const accountIndex = params.accountIndex ?? 0;
  const [smart] = await deriveSmartAccount(params.settings, accountIndex, DEFAULT_PROGRAM_ID);
  const [pda, bump] = await getProgramDerivedAddress({
    programAddress: DEFAULT_PROGRAM_ID,
    seeds: [
      Buffer.from('smart_account'),
      Buffer.from('pending_offramp'),
      addressBytes(params.settings),
      writeU64Le(params.nonce),
    ],
  });
  const expected = await derivePendingOfframp(params.settings, params.nonce, DEFAULT_PROGRAM_ID);
  if (pda !== expected) {
    throw new Error('pending offramp fixture PDA mismatch');
  }
  const data = Buffer.alloc(PENDING_OFFRAMP_ACCOUNT_SIZE);
  data[0] = 8;
  data[1] = 1;
  data[2] = bump;
  data[3] = 0;
  data[4] = PendingAssetKind.Sol;
  data[5] = accountIndex;
  data.writeBigUInt64LE(params.nonce, 8);
  data.writeBigUInt64LE(2_000n, 16);
  data.writeBigUInt64LE(2_000n, 24);
  data.writeBigUInt64LE(0n, 32);
  data.writeBigUInt64LE(2_000n, 40);
  data.writeBigUInt64LE(2_000n, 48);
  data.writeBigUInt64LE(500n, 56);
  data.writeBigInt64LE(100n, 64);
  data.writeBigInt64LE(200n, 72);
  writeAddress(data, 120, params.settings);
  writeAddress(data, 152, smart);
  for (const offset of [184, 216, 248, 280]) writeAddress(data, offset, SYSTEM_PROGRAM_ADDRESS);
  writeAddress(data, 312, SYSTEM_PROGRAM_ADDRESS);
  writeAddress(data, 376, key(88));
  writeAddress(data, 408, key(89));
  return { address: pda, data };
}

function tokenData(mint: Address, owner: Address, amount: bigint): Buffer {
  const data = Buffer.alloc(165);
  writeAddress(data, 0, mint);
  writeAddress(data, 32, owner);
  data.writeBigUInt64LE(amount, 64);
  data[108] = 1;
  return data;
}

async function createHarness(params: {
  sendCount?: number;
  offrampCount?: number;
  withToken?: boolean;
  locked?: boolean;
  pendingDestination?: Address;
  pendingActivationTs?: bigint;
  smartLamports?: number;
  exitStatus?: number;
  exitStartedAt?: bigint;
  settingsChanges?: boolean;
}) {
  const escapeSigner = await generateKeyPairSigner();
  const feePayer = await generateKeyPairSigner();
  const settings = key(50);
  const destination = key(51);
  const [smart] = await deriveSmartAccount(settings, 0, DEFAULT_PROGRAM_ID);
  const settingsBuffer = settingsData(escapeSigner.address, params.locked);
  const escapeConfig = await deriveEscapeConfig(settings, DEFAULT_PROGRAM_ID);
  const escapeConfigBuffer = escapeConfigData(settings, destination);
  if (params.pendingDestination) {
    writeAddress(escapeConfigBuffer, ESCAPE_PENDING_DESTINATION_OFFSET, params.pendingDestination);
    escapeConfigBuffer.writeBigInt64LE(
      params.pendingActivationTs ?? 0n,
      ESCAPE_PENDING_ACTIVATION_TS_OFFSET,
    );
  }
  const exitState = await deriveEmergencyExitState(settings, DEFAULT_PROGRAM_ID);
  const exitBuffer = Buffer.alloc(160);
  exitBuffer[0] = 3;
  exitBuffer[3] = params.exitStatus ?? 0;
  exitBuffer.writeUInt32LE(259_200, 104);
  exitBuffer.writeBigInt64LE(params.exitStartedAt ?? NOW_SECONDS - 10n, 112);
  const changesAccount = await deriveSettingsChanges(settings, DEFAULT_PROGRAM_ID);
  let changesBuffer: Buffer | null = params.settingsChanges ? settingsChangesData({
    settings,
    rentPayer: key(70),
    signers: [
      { slot: 0, readyAt: 100n, action: 2, keyType: 0, key: 71, mask: 4 },
      { slot: 1, readyAt: 200n, action: 1, keyType: 1, key: 72, mask: 3 },
    ],
  }) : null;
  const sends = new Map<string, Buffer>();
  const offramps = new Map<string, Buffer>();
  for (let i = 0; i < (params.sendCount ?? 1); i += 1) {
    const fixture = await pendingSendFixture({ settings, nonce: BigInt(i + 1) });
    sends.set(fixture.address, fixture.data);
  }
  for (let i = 0; i < (params.offrampCount ?? 1); i += 1) {
    const fixture = await pendingOfframpFixture({ settings, nonce: BigInt(i + 101) });
    offramps.set(fixture.address, fixture.data);
  }
  const mint = key(52);
  const sourceToken = await deriveAssociatedTokenAddress(smart, mint, TOKEN_PROGRAM_ID);
  const sourceData = tokenData(mint, smart, params.withToken === false ? 0n : 300n);
  let sourceClosed = false;
  let smartLamports = params.smartLamports ?? 2_000;
  const phases: ResponsePhase[] = [];
  const filters: unknown[] = [];
  const cancelledBits: number[] = [];

  const connection: ExitRpc = {
    getProgramAccounts: async (_program, config) => {
      filters.push(config.filters);
      const dataSize = (config.filters[0] as { dataSize: number }).dataSize;
      const entries = dataSize === PENDING_TRANSFER_ACCOUNT_SIZE ? sends : offramps;
      return [...entries].map(([pubkey, data]) => ({
        pubkey: address(pubkey),
        account: account(data),
      }));
    },
    getAccountInfo: async (accountAddress) => {
      if (accountAddress === settings) return account(settingsBuffer);
      if (accountAddress === escapeConfig) return account(escapeConfigBuffer);
      if (accountAddress === exitState) return params.exitStatus === undefined ? null : account(exitBuffer);
      if (accountAddress === changesAccount) return changesBuffer && account(changesBuffer);
      if (accountAddress === smart && smartLamports === 0) return null;
      if (accountAddress === smart) return account(Buffer.alloc(0), DEFAULT_PROGRAM_ID, smartLamports);
      if (accountAddress === sourceToken) {
        return sourceClosed ? null : account(sourceData, TOKEN_PROGRAM_ID);
      }
      if (sends.has(accountAddress)) return account(sends.get(accountAddress)!);
      if (offramps.has(accountAddress)) return account(offramps.get(accountAddress)!);
      return null;
    },
    getTokenAccountsByOwner: async (_owner, filter) => (
      filter.programId === TOKEN_PROGRAM_ID && !sourceClosed
        ? [{ pubkey: sourceToken, account: account(sourceData, TOKEN_PROGRAM_ID) }]
        : []
    ),
    getMinimumBalanceForRentExemption: async () => 1_000,
  };

  const defaultSubmit = async (
    instructions: Instruction[],
    context: { phase: ResponsePhase; target: Address },
  ): Promise<string> => {
    phases.push(context.phase);
    if (context.phase === 'cancel-emergency-exit') exitBuffer[3] = 0;
    if (context.phase === 'cancel-settings-changes') {
      cancelledBits.push(instructions[0].data![1]);
      changesBuffer = null;
    }
    if (context.phase === 'lock') settingsBuffer[SETTINGS_COMPROMISE_LOCK_OFFSET] = 1;
    if (context.phase === 'cancel-escape-destination') {
      escapeConfigBuffer.fill(0, ESCAPE_PENDING_DESTINATION_OFFSET);
    }
    if (context.phase === 'cancel-send') sends.delete(context.target);
    if (context.phase === 'cancel-offramp') offramps.delete(context.target);
    if (context.phase === 'sweep-token') sourceClosed = true;
    if (context.phase === 'sweep-sol') smartLamports = 1_000;
    return `sig-${context.phase}-${phases.length}`;
  };

  const run = (overrides: {
    submit?: typeof defaultSubmit;
    resumeReport?: CompromiseResponseReport;
    escapeDestinationDecision?: EscapeDestinationDecision;
    cancelEmergencyExit?: boolean;
    cancelSettingsChanges?: 'all' | { change: number; readyAt: bigint }[];
  } = {}) => runCompromiseResponse({
    connection,
    rpcUrl: 'http://localhost:8899',
    programId: DEFAULT_PROGRAM_ID,
    settings,
    escapeSigner,
    feePayer,
    accountIndices: [0],
    submit: overrides.submit ?? defaultSubmit,
    resumeReport: overrides.resumeReport,
    escapeDestinationDecision: overrides.escapeDestinationDecision,
    cancelEmergencyExit: overrides.cancelEmergencyExit,
    cancelSettingsChanges: overrides.cancelSettingsChanges,
    now: () => new Date(Number(NOW_SECONDS) * 1000),
  });

  return {
    connection,
    settings,
    destination,
    sends,
    offramps,
    sourceData,
    phases,
    filters,
    cancelledBits,
    run,
    defaultSubmit,
  };
}

describe('pending enumeration', () => {
  it('uses exact data-size/discriminator/settings filters and decodes report fields', async () => {
    const harness = await createHarness({ sendCount: 1, offrampCount: 1 });
    const result = await enumeratePendingActivity(
      harness.connection,
      DEFAULT_PROGRAM_ID,
      harness.settings,
      150n,
    );
    expect(harness.filters).toEqual([
      [
        { dataSize: 472 },
        { memcmp: { offset: 0, bytes: PENDING_TRANSFER_DISCRIMINATOR_B58 } },
        { memcmp: { offset: 120, bytes: harness.settings } },
      ],
      [
        { dataSize: 440 },
        { memcmp: { offset: 0, bytes: PENDING_OFFRAMP_DISCRIMINATOR_B58 } },
        { memcmp: { offset: 120, bytes: harness.settings } },
      ],
    ]);
    expect(result.errors).toEqual([]);
    expect(result.sends[0]?.summary).toMatchObject({
      recipientGrossAmount: '1000',
      expectedRecipientNetAtInitiation: '990',
      platformFeeGrossAmount: '10',
      destinationOwner: key(84),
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
    const harness = await createHarness({ sendCount: 2, offrampCount: 2 });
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
    const harness = await createHarness({ sendCount: 1, offrampCount: 1 });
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
    const harness = await createHarness({ sendCount: 1, offrampCount: 1 });
    const firstSend = [...harness.sends.keys()][0]!;
    const report = await harness.run({
      submit: async (instructions, context) => {
        if (context.phase === 'lock') {
          const signature = await harness.defaultSubmit(instructions, context);
          harness.sends.delete(firstSend);
          return signature;
        }
        if (context.phase === 'cancel-offramp') {
          harness.offramps.delete(context.target);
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
    const harness = await createHarness({ sendCount: 1, offrampCount: 1 });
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

  it('holds sweeps while a pending escape destination has no operator decision', async () => {
    const staged = key(60);
    const harness = await createHarness({
      pendingDestination: staged,
      pendingActivationTs: NOW_SECONDS - 10n,
    });
    const report = await harness.run();
    expect(harness.phases).toEqual(['lock', 'cancel-send', 'cancel-offramp']);
    const current = report.operations.filter((operation) => operation.attempt === 1);
    expect(current.find((operation) => operation.phase === 'cancel-escape-destination'))
      .toMatchObject({
        status: 'skipped',
        detail: { pendingDestination: staged, activeDestination: harness.destination, matured: true },
      });
    expect(current.find((operation) => operation.phase === 'sweep-config')).toMatchObject({
      status: 'skipped',
      error: expect.stringContaining(`--cancel-escape-destination ${staged}`),
    });
    expect(report.destination).toBeNull();
    expect(report.outcome).toBe('partial');
  });

  it('cancels the named pending escape destination before cancellations and sweeps', async () => {
    const staged = key(60);
    const harness = await createHarness({
      pendingDestination: staged,
      pendingActivationTs: NOW_SECONDS - 10n,
    });
    const report = await harness.run({
      escapeDestinationDecision: { action: 'cancel', pendingDestination: staged },
    });
    expect(harness.phases).toEqual([
      'lock', 'cancel-escape-destination', 'cancel-send', 'cancel-offramp', 'sweep-token', 'sweep-sol',
    ]);
    expect(report.destination).toBe(harness.destination);
    expect(report.outcome).toBe('complete');
  });

  it('touches nothing when the named destination is not the one pending', async () => {
    const harness = await createHarness({
      pendingDestination: key(60),
      pendingActivationTs: NOW_SECONDS + 1_000n,
    });
    const report = await harness.run({
      escapeDestinationDecision: { action: 'cancel', pendingDestination: key(61) },
    });
    expect(harness.phases).not.toContain('cancel-escape-destination');
    expect(harness.phases).not.toContain('sweep-sol');
    expect(report.outcome).toBe('partial');
  });

  it('sweeps to a kept pending destination once it has matured', async () => {
    const staged = key(60);
    const harness = await createHarness({
      pendingDestination: staged,
      pendingActivationTs: NOW_SECONDS - 10n,
    });
    const report = await harness.run({
      escapeDestinationDecision: { action: 'keep', pendingDestination: staged },
    });
    expect(harness.phases).toEqual(['lock', 'cancel-send', 'cancel-offramp', 'sweep-token', 'sweep-sol']);
    expect(report.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        phase: 'cancel-escape-destination',
        status: 'already-complete',
        detail: expect.objectContaining({ reason: 'kept-by-operator' }),
      }),
    ]));
    expect(report.destination).toBe(staged);
    expect(report.outcome).toBe('complete');
  });

  it('holds sweeps when cancelling the pending destination fails', async () => {
    const staged = key(60);
    const harness = await createHarness({
      pendingDestination: staged,
      pendingActivationTs: NOW_SECONDS - 10n,
    });
    const report = await harness.run({
      escapeDestinationDecision: { action: 'cancel', pendingDestination: staged },
      submit: async (instructions, context) => {
        if (context.phase === 'cancel-escape-destination') throw new Error('cancel rejected');
        return harness.defaultSubmit(instructions, context);
      },
    });
    expect(harness.phases).not.toContain('sweep-sol');
    expect(report.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'cancel-escape-destination', status: 'failed' }),
      expect.objectContaining({ phase: 'sweep-config', status: 'skipped' }),
    ]));
    expect(report.outcome).toBe('partial');
  });

  const SWEEPS: ResponsePhase[] = ['cancel-send', 'cancel-offramp', 'sweep-token', 'sweep-sol'];

  it('leaves an Emergency Exit and settings changes alone unless asked', async () => {
    const harness = await createHarness({ exitStatus: 1, settingsChanges: true });
    const report = await harness.run();
    expect(harness.phases).toEqual(['lock', ...SWEEPS]);
    expect(report.outcome).toBe('complete');
  });

  it('stops the exit and cancels the named changes right after the lock', async () => {
    const harness = await createHarness({ exitStatus: 1, settingsChanges: true });
    const report = await harness.run({
      cancelEmergencyExit: true,
      // The second names an earlier change that used the same slot: not touched.
      cancelSettingsChanges: [{ change: 1, readyAt: 100n }, { change: 2, readyAt: 199n }],
    });
    expect(harness.phases).toEqual(['lock', 'cancel-emergency-exit', 'cancel-settings-changes', ...SWEEPS]);
    expect(harness.cancelledBits).toEqual([1]);
    expect(report.outcome).toBe('complete');
  });

  it('cancels every change for "all"', async () => {
    const harness = await createHarness({ settingsChanges: true });
    await harness.run({ cancelSettingsChanges: 'all' });
    expect(harness.cancelledBits).toEqual([3]);
  });

  it('treats an exit and changes that are already gone as done', async () => {
    const harness = await createHarness({ exitStatus: 0 });
    const report = await harness.run({ cancelEmergencyExit: true, cancelSettingsChanges: [{ change: 1, readyAt: 100n }] });
    expect(harness.phases).toEqual(['lock', ...SWEEPS]);
    expect(report.outcome).toBe('complete');
  });

  it('still moves the money when the exit and the changes cannot be stopped, and says so', async () => {
    const harness = await createHarness({ exitStatus: 1, settingsChanges: true });
    const report = await harness.run({
      cancelEmergencyExit: true,
      cancelSettingsChanges: 'all',
      submit: async (instructions, context) => {
        if (context.phase === 'cancel-emergency-exit' || context.phase === 'cancel-settings-changes') throw new Error('refused');
        return harness.defaultSubmit(instructions, context);
      },
    });
    expect(harness.phases).toEqual(['lock', ...SWEEPS]);
    expect(report.operations.filter(({ status }) => status === 'failed').map(({ phase }) => phase))
      .toEqual(['cancel-emergency-exit', 'cancel-settings-changes']);
    expect(report.outcome).toBe('partial');
  });

  it('records an exit whose waiting period is over as not stopped', async () => {
    const harness = await createHarness({ exitStatus: 1, exitStartedAt: NOW_SECONDS - 300_000n });
    const report = await harness.run({ cancelEmergencyExit: true });
    expect(harness.phases).not.toContain('cancel-emergency-exit');
    expect(report.operations.find(({ phase }) => phase === 'cancel-emergency-exit')).toMatchObject({
      status: 'failed', error: expect.stringContaining('can no longer be cancelled'),
    });
  });

  it('resumes from its report and is idempotent after a complete first run', async () => {
    const harness = await createHarness({ sendCount: 1, offrampCount: 1 });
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

describe('sweep coverage', () => {
  it('sweeps tokens from a smart account that holds no SOL', async () => {
    const harness = await createHarness({ sendCount: 0, offrampCount: 0, smartLamports: 0 });
    const report = await harness.run();
    expect(harness.phases).toContain('sweep-token');
    expect(report.outcome).toBe('complete');
  });

  it('is not complete when that token sweep fails', async () => {
    const harness = await createHarness({ sendCount: 0, offrampCount: 0, smartLamports: 0 });
    const report = await harness.run({
      submit: async (instructions, context) => {
        if (context.phase === 'sweep-token') throw new Error('sweep refused');
        return harness.defaultSubmit(instructions, context);
      },
    });
    expect(report.outcome).toBe('partial');
  });

  it('sweeps the account indices of the resumed report again', async () => {
    const harness = await createHarness({ sendCount: 0, offrampCount: 0 });
    const first = await harness.run();
    const second = await harness.run({ resumeReport: { ...first, accountIndices: [0, 3] } });
    expect(second.accountIndices).toEqual([0, 3]);
    expect(second.sweeps.sol.map(({ accountIndex }) => accountIndex)).toEqual([0, 3]);
  });
});

describe('token sweep rent reclaim', () => {
  it('sweeps a funded classic account with a writable smart account so the source closes', async () => {
    const harness = await createHarness({ sendCount: 0, offrampCount: 0 });
    const sweeps: Instruction[][] = [];
    await harness.run({
      submit: async (instructions, context) => {
        if (context.phase === 'sweep-token') sweeps.push(instructions);
        return harness.defaultSubmit(instructions, context);
      },
    });
    expect(sweeps).toHaveLength(1);
    const escape = sweeps[0].at(-1)!;
    expect(sweeps[0]).toHaveLength(2);
    expect(escape.accounts?.[2]?.role).toBe(AccountRole.WRITABLE);
  });

  it('closes an empty classic account with a rent-only instruction', async () => {
    const harness = await createHarness({ sendCount: 0, offrampCount: 0, withToken: false });
    const sweeps: Instruction[][] = [];
    const report = await harness.run({
      submit: async (instructions, context) => {
        if (context.phase === 'sweep-token') sweeps.push(instructions);
        return harness.defaultSubmit(instructions, context);
      },
    });
    expect(sweeps).toHaveLength(1);
    expect(sweeps[0]).toHaveLength(1);
    const accounts = sweeps[0][0].accounts!;
    expect(accounts[2].role).toBe(AccountRole.WRITABLE);
    expect(accounts[5].address).toBe(SYSTEM_PROGRAM_ADDRESS);
    expect(accounts[6].address).toBe(SYSTEM_PROGRAM_ADDRESS);
    expect(report.sweeps.tokens).toEqual([
      expect.objectContaining({ rawAmount: '0', rentOnly: true }),
    ]);
    expect(report.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'sweep-token', status: 'succeeded' }),
    ]));
  });

  it('records a failed rent-only close as failed, not already complete', async () => {
    const harness = await createHarness({ sendCount: 0, offrampCount: 0, withToken: false });
    const report = await harness.run({
      submit: async (instructions, context) => {
        if (context.phase === 'sweep-token') throw new Error('close refused');
        return harness.defaultSubmit(instructions, context);
      },
    });
    expect(report.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'sweep-token', status: 'failed' }),
    ]));
  });

  it('stays complete when only an emptied Token-2022 account is left open', async () => {
    const harness = await createHarness({ sendCount: 0, offrampCount: 0 });
    harness.connection.getTokenAccountsByOwner = async (_owner, filter) => (
      filter.programId === TOKEN_PROGRAM_ID
        ? []
        : [{ pubkey: key(90), account: account(tokenData(key(52), key(91), 0n), TOKEN_2022_PROGRAM_ID) }]
    );
    const report = await harness.run();
    expect(harness.phases).not.toContain('sweep-token');
    expect(report.outcome).toBe('complete');
    expect(report.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'sweep-token', target: key(90), status: 'already-complete' }),
    ]));
  });

  it('keeps going when a source account no longer holds token data', async () => {
    const harness = await createHarness({ sendCount: 0, offrampCount: 0 });
    const read = harness.connection.getAccountInfo;
    const [listed] = await harness.connection.getTokenAccountsByOwner(key(1), { programId: TOKEN_PROGRAM_ID });
    harness.connection.getAccountInfo = async (target, ...rest) => (
      target === listed!.pubkey ? account(Buffer.alloc(0)) : read(target, ...rest)
    );
    const report = await harness.run();
    expect(harness.phases).toContain('sweep-sol');
    expect(report.outcome).toBe('partial');
    expect(report.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'sweep-token', status: 'failed' }),
    ]));
  });

  it('skips a frozen account without submitting', async () => {
    const harness = await createHarness({ sendCount: 0, offrampCount: 0 });
    harness.sourceData[108] = 2;
    const report = await harness.run();
    expect(harness.phases).not.toContain('sweep-token');
    expect(report.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'sweep-token', status: 'skipped' }),
    ]));
  });
});
