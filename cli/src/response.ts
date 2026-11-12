import {
  AccountRole,
  address,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from '@solana/kit';
import { Buffer } from 'node:buffer';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  PENDING_CANCEL_LABEL,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ID,
  activeDestination,
  addressFromBytes,
  assertEd25519EscapeSigner,
  buildCancelEscapeDestinationInstruction,
  buildCancelPendingInstruction,
  deriveSwapFeeUsage,
  buildExecuteEscapeSolInstruction,
  buildExecuteEscapeTokenInstruction,
  buildSetCompromiseLockInstruction,
  deriveAssociatedTokenAddress,
  deriveEmergencyExitState,
  deriveEscapeConfig,
  deriveSmartAccount,
  enumeratePendingActivity,
  parseEscapeConfig,
  parseSettings,
  parseSettingsHeader,
  type EnumeratedPendingOfframp,
  type EscapeConfig,
  type EnumeratedPendingSend,
  type PendingCancelKind,
  type PendingEnumerationError,
  type PendingOfframpSummary,
  type PendingSendSummary,
} from './lib.js';
import type { ExitRpc } from './rpc.js';

export const TOKEN_2022_PROGRAM_ID = address(
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
);

export type ResponsePhase =
  | 'lock'
  | 'cancel-escape-destination'
  | 'cancel-send'
  | 'cancel-offramp'
  | 'sweep-config'
  | 'sweep-token'
  | 'sweep-sol'
  | 'verification';
export type ResponseOperationStatus = 'succeeded' | 'failed' | 'already-complete' | 'skipped';

export type ResponseOperation = {
  id: string;
  attempt: number;
  phase: ResponsePhase;
  target: string;
  status: ResponseOperationStatus;
  signature?: string;
  error?: string;
  detail?: Record<string, string | number | boolean | null>;
  recordedAt: string;
};

export type TokenSweepSnapshot = {
  accountIndex: number;
  smartAccount: string;
  sourceToken: string;
  destinationToken: string;
  mint: string;
  tokenProgram: string;
  rawAmount: string;
  extensionBearing: boolean;
  frozen: boolean;
  rentOnly: boolean;
};

export type SolSweepSnapshot = {
  accountIndex: number;
  smartAccount: string;
  balanceLamports: string;
  rentExemptMinimumLamports: string;
  spendableLamports: string;
};

export type CompromiseResponseReport = {
  schema: 'astrolabe-compromise-response/v1';
  attempt: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  outcome: 'running' | 'complete' | 'partial' | 'blocked';
  rpcUrl: string;
  programId: string;
  settings: string;
  escapeSigner: string;
  feePayer: string;
  accountIndices: number[];
  lockConfirmed: boolean;
  destination: string | null;
  pending: {
    sends: PendingSendSummary[];
    offramps: PendingOfframpSummary[];
    enumerationErrors: PendingEnumerationError[];
  };
  remainingPending: {
    sends: PendingSendSummary[];
    offramps: PendingOfframpSummary[];
    enumerationErrors: PendingEnumerationError[];
  } | null;
  sweeps: { tokens: TokenSweepSnapshot[]; sol: SolSweepSnapshot[] };
  operations: ResponseOperation[];
};

export type ResponseSubmit = (
  instructions: Instruction[],
  context: { phase: ResponsePhase; target: Address },
) => Promise<string>;
/** The operator's call on a pending escape destination, named so a different one is not touched. */
export type EscapeDestinationDecision = {
  action: 'cancel' | 'keep';
  pendingDestination: Address;
};

export type RunCompromiseResponseParams = {
  connection: ExitRpc;
  rpcUrl: string;
  programId: Address;
  settings: Address;
  escapeSigner: KeyPairSigner;
  feePayer: KeyPairSigner;
  accountIndices: number[];
  submit: ResponseSubmit;
  escapeDestinationDecision?: EscapeDestinationDecision;
  resumeReport?: CompromiseResponseReport;
  onReport?: (report: CompromiseResponseReport) => void | Promise<void>;
  now?: () => Date;
};

type TokenSweep = TokenSweepSnapshot & {
  source: Address;
  destination: Address;
  mintKey: Address;
  tokenProgramKey: Address;
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unixSeconds(date: Date): bigint {
  return BigInt(Math.floor(date.getTime() / 1000));
}

function normalizeIndices(indices: number[]): number[] {
  const result = [...new Set(indices)].sort((a, b) => a - b);
  for (const index of result) {
    if (!Number.isInteger(index) || index < 0 || index > 255) {
      throw new Error(`Smart account index must be an integer from 0 to 255: ${index}`);
    }
  }
  return result;
}

function createAtaIdempotent(params: {
  payer: Address;
  ata: Address;
  owner: Address;
  mint: Address;
  tokenProgram: Address;
}): Instruction {
  return {
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
    accounts: [
      { address: params.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: params.ata, role: AccountRole.WRITABLE },
      { address: params.owner, role: AccountRole.READONLY },
      { address: params.mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: params.tokenProgram, role: AccountRole.READONLY },
    ],
    data: Buffer.from([1]),
  };
}

function readTokenAmount(data: Buffer): bigint {
  if (data.length < 165) {
    throw new Error(`token account is ${data.length} bytes; expected at least 165`);
  }
  return data.readBigUInt64LE(64);
}

function validateResume(
  report: CompromiseResponseReport,
  settings: Address,
  programId: Address,
): void {
  if (report.schema !== 'astrolabe-compromise-response/v1') {
    throw new Error(`Unsupported response report schema: ${String(report.schema)}`);
  }
  if (report.settings !== settings || report.programId !== programId) {
    throw new Error('Resume report settings/program id do not match this response invocation.');
  }
}

async function enumerateTokenSweeps(params: {
  connection: ExitRpc;
  smartAccount: Address;
  accountIndex: number;
  destination: Address;
  attempt: number;
  recordedAt: string;
}): Promise<{ sweeps: TokenSweep[]; skipped: ResponseOperation[] }> {
  const sweeps: TokenSweep[] = [];
  const skipped: ResponseOperation[] = [];
  for (const tokenProgram of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    let result;
    try {
      result = await params.connection.getTokenAccountsByOwner(
        params.smartAccount,
        { programId: tokenProgram },
      );
    } catch (error) {
      skipped.push({
        id: `${params.attempt}:sweep-token-enumeration:${tokenProgram}`,
        attempt: params.attempt,
        phase: 'sweep-token',
        target: tokenProgram,
        status: 'failed',
        error: `Token-account enumeration failed: ${message(error)}`,
        detail: { accountIndex: params.accountIndex, smartAccount: params.smartAccount },
        recordedAt: params.recordedAt,
      });
      continue;
    }
    for (const { pubkey, account } of result) {
      try {
        const data = Buffer.from(account.data);
        const amount = readTokenAmount(data);
        const mint = addressFromBytes(data.subarray(0, 32));
        const frozen = data[108] === 2;
        const classic = tokenProgram === TOKEN_PROGRAM_ID && data.length === 165;
        if (frozen) {
          skipped.push({
            id: `${params.attempt}:sweep-token:${pubkey}`,
            attempt: params.attempt,
            phase: 'sweep-token',
            target: pubkey,
            status: 'skipped',
            error: 'Frozen token account cannot be swept or closed.',
            detail: { accountIndex: params.accountIndex, rawAmount: amount.toString(), mint },
            recordedAt: params.recordedAt,
          });
          continue;
        }
        if (amount === 0n && !classic) {
          skipped.push({
            id: `${params.attempt}:sweep-token:${pubkey}`,
            attempt: params.attempt,
            phase: 'sweep-token',
            target: pubkey,
            status: 'skipped',
            error: 'Empty Token-2022 account left open: the escape path closes classic SPL Token accounts only.',
            detail: { accountIndex: params.accountIndex, mint },
            recordedAt: params.recordedAt,
          });
          continue;
        }
        if (amount === 0n && classic) {
          sweeps.push({
            accountIndex: params.accountIndex,
            smartAccount: params.smartAccount,
            sourceToken: pubkey,
            destinationToken: pubkey,
            mint,
            tokenProgram,
            rawAmount: '0',
            extensionBearing: false,
            frozen: false,
            rentOnly: true,
            source: pubkey,
            destination: pubkey,
            mintKey: mint,
            tokenProgramKey: tokenProgram,
          });
          continue;
        }
        const destination = await deriveAssociatedTokenAddress(params.destination, mint, tokenProgram);
        sweeps.push({
          accountIndex: params.accountIndex,
          smartAccount: params.smartAccount,
          sourceToken: pubkey,
          destinationToken: destination,
          mint,
          tokenProgram,
          rawAmount: amount.toString(),
          extensionBearing: data.length > 165,
          frozen: false,
          rentOnly: false,
          source: pubkey,
          destination,
          mintKey: mint,
          tokenProgramKey: tokenProgram,
        });
      } catch (error) {
        skipped.push({
          id: `${params.attempt}:sweep-token-decode:${pubkey}`,
          attempt: params.attempt,
          phase: 'sweep-token',
          target: pubkey,
          status: 'failed',
          error: `Token-account decode failed: ${message(error)}`,
          detail: {
            accountIndex: params.accountIndex,
            tokenProgram,
          },
          recordedAt: params.recordedAt,
        });
      }
    }
  }
  return { sweeps, skipped };
}

type SettingsHeader = ReturnType<typeof parseSettingsHeader>;
type PendingActivity = Awaited<ReturnType<typeof enumeratePendingActivity>>;
type RecordExtra = Partial<Pick<ResponseOperation, 'signature' | 'error' | 'detail'>>;

/** Everything the phases share; built once by `loadResponseContext`. */
type ResponseContext = {
  params: RunCompromiseResponseParams;
  report: CompromiseResponseReport;
  attempt: number;
  header: SettingsHeader;
  activity: PendingActivity;
  clock: () => Date;
  /** Set when sweeping could promote a pending escape destination nobody vouched for. */
  sweepHold: string | null;
  persist: () => Promise<void>;
  record: (
    phase: ResponsePhase,
    target: Address,
    status: ResponseOperationStatus,
    extra?: RecordExtra,
  ) => Promise<void>;
};

/**
 * Lock first, settle any pending escape destination, cancel every pending
 * send/offramp, sweep configured Escape assets, then re-enumerate to grade
 * the outcome. Each phase records every
 * operation into `report.operations` and checkpoints through `onReport`, so a
 * rerun with `resumeReport` is idempotent.
 */
export async function runCompromiseResponse(
  params: RunCompromiseResponseParams,
): Promise<CompromiseResponseReport> {
  const context = await loadResponseContext(params);

  await runLockPhase(context);
  if (!context.report.lockConfirmed) {
    context.report.outcome = 'blocked';
    context.report.completedAt = context.clock().toISOString();
    await context.persist();
    return context.report;
  }

  await runEscapeDestinationPhase(context);
  await runCancelPhases(context);
  await runSweepPhases(context);
  await runVerification(context);
  return context.report;
}

/** Validate the resume report, load settings, enumerate pending activity, and open the report. */
async function loadResponseContext(params: RunCompromiseResponseParams): Promise<ResponseContext> {
  const clock = params.now ?? (() => new Date());
  const startedAt = clock().toISOString();
  if (params.resumeReport) validateResume(params.resumeReport, params.settings, params.programId);
  const attempt = (params.resumeReport?.attempt ?? 0) + 1;
  const initialIndices = normalizeIndices(params.accountIndices.length ? params.accountIndices : [0]);

  const settingsInfo = await params.connection.getAccountInfo(params.settings);
  if (!settingsInfo || settingsInfo.owner !== params.programId) {
    throw new Error(`Settings account not found or has wrong owner: ${params.settings}`);
  }
  const settingsData = Buffer.from(settingsInfo.data);
  assertEd25519EscapeSigner(parseSettings(settingsData), params.escapeSigner.address);
  const header = parseSettingsHeader(settingsData);
  const activity = await enumeratePendingActivity(params.connection, params.programId, params.settings);
  const accountIndices = normalizeIndices([
    ...initialIndices,
    ...activity.sends.map(({ account }) => account.accountIndex),
    ...activity.offramps.map(({ account }) => account.accountIndex),
  ]);

  const report: CompromiseResponseReport = {
    schema: 'astrolabe-compromise-response/v1',
    attempt,
    startedAt,
    updatedAt: startedAt,
    completedAt: null,
    outcome: 'running',
    rpcUrl: params.rpcUrl,
    programId: params.programId,
    settings: params.settings,
    escapeSigner: params.escapeSigner.address,
    feePayer: params.feePayer.address,
    accountIndices,
    lockConfirmed: header.compromiseLocked,
    destination: null,
    pending: {
      sends: activity.sends.map(({ summary }) => summary),
      offramps: activity.offramps.map(({ summary }) => summary),
      enumerationErrors: activity.errors,
    },
    remainingPending: null,
    sweeps: { tokens: [], sol: [] },
    operations: [...(params.resumeReport?.operations ?? [])],
  };

  const persist = async (): Promise<void> => {
    report.updatedAt = clock().toISOString();
    await params.onReport?.(report);
  };
  const record: ResponseContext['record'] = async (phase, target, status, extra = {}) => {
    report.operations.push({
      id: `${attempt}:${phase}:${target}`,
      attempt,
      phase,
      target,
      status,
      ...extra,
      recordedAt: clock().toISOString(),
    });
    await persist();
  };
  await persist();

  return { params, report, attempt, header, activity, clock, sweepHold: null, persist, record };
}

async function readCompromiseLocked(context: ResponseContext): Promise<boolean> {
  const { params } = context;
  const latest = await params.connection.getAccountInfo(params.settings);
  return latest !== null
    && latest.owner === params.programId
    && parseSettingsHeader(Buffer.from(latest.data)).compromiseLocked;
}

/** Phase 1: SetCompromiseLock. Sets `report.lockConfirmed` from a fresh read, never from the send result. */
async function runLockPhase(context: ResponseContext): Promise<void> {
  const { params, report, header, record } = context;
  if (header.compromiseLocked) {
    await record('lock', params.settings, 'already-complete', {
      detail: { compromiseLocked: true },
    });
    return;
  }
  try {
    const signature = await params.submit([
      buildSetCompromiseLockInstruction({
        programId: params.programId,
        settings: params.settings,
        escapeSigner: params.escapeSigner.address,
        locked: true,
      }),
    ], { phase: 'lock', target: params.settings });
    report.lockConfirmed = await readCompromiseLocked(context);
    if (!report.lockConfirmed) {
      await record('lock', params.settings, 'failed', {
        signature,
        error: 'Lock transaction confirmed, but the settings account is not compromise-locked.',
      });
    } else {
      await record('lock', params.settings, 'succeeded', { signature });
    }
  } catch (error) {
    try {
      report.lockConfirmed = await readCompromiseLocked(context);
    } catch {
      report.lockConfirmed = false;
    }
    await record('lock', params.settings, report.lockConfirmed ? 'already-complete' : 'failed', {
      error: message(error),
    });
  }
}

async function readEscapeConfig(
  context: ResponseContext,
  escapeConfig: Address,
): Promise<EscapeConfig | null> {
  const { params } = context;
  const info = await params.connection.getAccountInfo(escapeConfig);
  if (!info || info.owner !== params.programId) return null;
  return parseEscapeConfig(Buffer.from(info.data));
}

/**
 * Phase 2: whoever compromised the account may have staged the pending escape
 * destination, and once matured the first sweep promotes it. It may equally
 * be the user's own first destination, which only a sweep ever promotes. So
 * the operator names it to cancel or keep; until then sweeps are held.
 */
async function runEscapeDestinationPhase(context: ResponseContext): Promise<void> {
  const { params, record } = context;
  const phase = 'cancel-escape-destination';
  const escapeConfig = await deriveEscapeConfig(params.settings, params.programId);
  let config;
  try {
    config = await readEscapeConfig(context, escapeConfig);
  } catch (error) {
    context.sweepHold = `EscapeConfig preflight failed: ${message(error)}`;
    await record(phase, escapeConfig, 'failed', { error: context.sweepHold });
    return;
  }
  const pending = config?.pendingDestination;
  if (!config || !pending) return;

  const detail = {
    pendingDestination: pending,
    activeDestination: config.destination,
    pendingActivationTs: config.pendingActivationTs.toString(),
    matured: config.pendingActivationTs <= unixSeconds(context.clock()),
  };
  const decision = params.escapeDestinationDecision;
  if (decision?.pendingDestination !== pending) {
    context.sweepHold = `Pending escape destination ${pending} needs a decision: rerun with `
      + `--cancel-escape-destination ${pending} or --keep-escape-destination ${pending}.`;
    await record(phase, escapeConfig, 'skipped', { error: context.sweepHold, detail });
    return;
  }
  if (decision.action === 'keep') {
    await record(phase, escapeConfig, 'already-complete', {
      detail: { ...detail, reason: 'kept-by-operator' },
    });
    return;
  }
  try {
    const signature = await params.submit([
      buildCancelEscapeDestinationInstruction({
        programId: params.programId,
        settings: params.settings,
        escapeConfig,
        escapeSigner: params.escapeSigner.address,
      }),
    ], { phase, target: escapeConfig });
    await record(phase, escapeConfig, 'succeeded', { signature, detail });
  } catch (error) {
    let latest;
    try {
      latest = await readEscapeConfig(context, escapeConfig);
    } catch {
      latest = config;
    }
    if (latest?.pendingDestination !== pending) {
      await record(phase, escapeConfig, 'already-complete', { error: message(error), detail });
      return;
    }
    context.sweepHold = `Cancelling pending escape destination ${pending} failed: ${message(error)}`;
    await record(phase, escapeConfig, 'failed', { error: context.sweepHold, detail });
  }
}

/** Phase 3: cancel every enumerated pending send, then every pending offramp. */
async function runCancelPhases(context: ResponseContext): Promise<void> {
  for (const pending of context.activity.sends) {
    await cancelPending(context, { kind: 'send', ...pending });
  }
  for (const pending of context.activity.offramps) {
    await cancelPending(context, { kind: 'offramp', ...pending });
  }
}

const CANCEL_PHASE: Record<PendingCancelKind, ResponsePhase> = {
  send: 'cancel-send',
  offramp: 'cancel-offramp',
};

/**
 * Cancel one pending record. Missing-before-submit and missing-after-failure
 * are both `already-complete`: a competing cancellation or completion closed it.
 */
async function cancelPending(
  context: ResponseContext,
  pending: { kind: PendingCancelKind } & (EnumeratedPendingSend | EnumeratedPendingOfframp),
): Promise<void> {
  const { params, record } = context;
  const phase = CANCEL_PHASE[pending.kind];
  const label = PENDING_CANCEL_LABEL[pending.kind];
  const target = pending.address;
  let current;
  try {
    current = await params.connection.getAccountInfo(target);
  } catch (error) {
    await record(phase, target, 'failed', {
      error: `${label} preflight failed: ${message(error)}`,
    });
    return;
  }
  if (!current) {
    await record(phase, target, 'already-complete', {
      detail: { reason: 'already-closed-before-submit' },
    });
    return;
  }
  try {
    const account = pending.account;
    const [canonicalSmart] = await deriveSmartAccount(params.settings, account.accountIndex, params.programId);
    if (canonicalSmart !== account.smartAccount) {
      throw new Error(`${label} smart account is non-canonical; expected ${canonicalSmart}`);
    }
    const signature = await params.submit([
      buildCancelPendingInstruction({
        kind: pending.kind,
        programId: params.programId,
        settings: params.settings,
        smartAccount: canonicalSmart,
        payer: params.feePayer.address,
        signer: params.escapeSigner.address,
        pending: target,
        account,
        swapFeeUsage: await deriveSwapFeeUsage(params.settings, params.programId),
      }),
    ], { phase, target });
    await record(phase, target, 'succeeded', { signature });
  } catch (error) {
    let lostRace = false;
    try {
      lostRace = await params.connection.getAccountInfo(target) === null;
    } catch {
      // Preserve the original cancellation failure; the report remains resumable.
    }
    await record(phase, target, lostRace ? 'already-complete' : 'failed', {
      error: message(error),
      detail: lostRace ? { reason: 'already-closed-or-lost-race' } : undefined,
    });
  }
}

/** Phase 4: resolve the escape destination, then sweep tokens and SOL from every smart account. */
async function runSweepPhases(context: ResponseContext): Promise<void> {
  const { params, report, record } = context;
  const escapeConfig = await deriveEscapeConfig(params.settings, params.programId);
  if (context.sweepHold) {
    await record('sweep-config', escapeConfig, 'skipped', { error: context.sweepHold });
    return;
  }
  let destination: Address | null = null;
  try {
    const config = await readEscapeConfig(context, escapeConfig);
    if (!config) {
      throw new Error(`EscapeConfig not found or has wrong owner: ${escapeConfig}`);
    }
    destination = activeDestination(config, unixSeconds(context.clock()));
    report.destination = destination;
  } catch (error) {
    await record('sweep-config', escapeConfig, 'failed', { error: message(error) });
    return;
  }

  const emergencyExitState = context.header.eeConfigured
    ? await deriveEmergencyExitState(params.settings, params.programId)
    : undefined;

  for (const accountIndex of report.accountIndices) {
    const [smartAccount, accountBump] = await deriveSmartAccount(
      params.settings,
      accountIndex,
      params.programId,
    );
    let smartInfo;
    try {
      smartInfo = await params.connection.getAccountInfo(smartAccount);
    } catch (error) {
      for (const phase of ['sweep-token', 'sweep-sol'] as const) {
        await record(phase, smartAccount, 'failed', {
          error: `Smart-account preflight failed: ${message(error)}`,
          detail: { accountIndex },
        });
      }
      continue;
    }
    if (!smartInfo) {
      await record('sweep-sol', smartAccount, 'already-complete', {
        detail: { accountIndex, reason: 'smart-account-absent' },
      });
      continue;
    }

    const sweep = { escapeConfig, destination, emergencyExitState, smartAccount, accountIndex, accountBump };
    await sweepTokens(context, sweep);
    await sweepSol(context, { ...sweep, smartAccountDataLength: smartInfo.data.length });
  }
}

type SweepTarget = {
  escapeConfig: Address;
  destination: Address;
  emergencyExitState: Address | undefined;
  smartAccount: Address;
  accountIndex: number;
  accountBump: number;
};

/** Sweep every token account the smart account owns, then close empty classic accounts. */
async function sweepTokens(context: ResponseContext, sweep: SweepTarget): Promise<void> {
  const { params, report, record, attempt, clock, persist } = context;
  const { smartAccount, accountIndex } = sweep;
  let enumerated;
  try {
    enumerated = await enumerateTokenSweeps({
      connection: params.connection,
      smartAccount,
      accountIndex,
      destination: sweep.destination,
      attempt,
      recordedAt: clock().toISOString(),
    });
  } catch (error) {
    await record('sweep-token', smartAccount, 'failed', {
      error: `Token enumeration failed: ${message(error)}`,
      detail: { accountIndex },
    });
    return;
  }
  report.operations.push(...enumerated.skipped);
  report.sweeps.tokens.push(...enumerated.sweeps.map(({
    source: _source,
    destination: _destination,
    mintKey: _mint,
    tokenProgramKey: _program,
    ...snapshot
  }) => snapshot));
  await persist();

  for (const token of enumerated.sweeps) {
    let latest;
    try {
      latest = await params.connection.getAccountInfo(token.source);
    } catch (error) {
      await record('sweep-token', token.source, 'failed', {
        error: `Source token preflight failed: ${message(error)}`,
        detail: { accountIndex },
      });
      continue;
    }
    if (!latest) {
      await record('sweep-token', token.source, 'already-complete', {
        detail: { accountIndex, reason: 'source-closed-before-submit' },
      });
      continue;
    }
    const latestAmount = readTokenAmount(Buffer.from(latest.data));
    if (latestAmount === 0n && !token.rentOnly) {
      await record('sweep-token', token.source, 'already-complete', {
        detail: { accountIndex, reason: 'source-empty-before-submit' },
      });
      continue;
    }
    try {
      const instruction = buildExecuteEscapeTokenInstruction({
        programId: params.programId,
        settings: params.settings,
        escapeConfig: sweep.escapeConfig,
        smartAccount,
        escapeSigner: params.escapeSigner.address,
        sourceToken: token.source,
        destinationToken: token.rentOnly ? SYSTEM_PROGRAM_ADDRESS : token.destination,
        mint: token.rentOnly ? SYSTEM_PROGRAM_ADDRESS : token.mintKey,
        tokenProgram: token.tokenProgramKey,
        accountIndex,
        accountBump: sweep.accountBump,
        amount: 0n,
        emergencyExitState: sweep.emergencyExitState,
        reclaimRent: true,
      });
      const signature = await params.submit(
        token.rentOnly
          ? [instruction]
          : [
              createAtaIdempotent({
                payer: params.feePayer.address,
                ata: token.destination,
                owner: sweep.destination,
                mint: token.mintKey,
                tokenProgram: token.tokenProgramKey,
              }),
              instruction,
            ],
        { phase: 'sweep-token', target: token.source },
      );
      await record('sweep-token', token.source, 'succeeded', { signature });
    } catch (error) {
      let empty = false;
      try {
        const latestAfter = await params.connection.getAccountInfo(token.source);
        empty = latestAfter === null
          || (!token.rentOnly && readTokenAmount(Buffer.from(latestAfter.data)) === 0n);
      } catch {
        // Preserve the original sweep failure; a rerun will re-read the source.
      }
      await record('sweep-token', token.source, empty ? 'already-complete' : 'failed', {
        error: message(error),
        detail: empty ? { accountIndex, reason: 'empty-after-submit-error-or-lost-race' } : { accountIndex },
      });
    }
  }
}

/** Sweep spendable lamports (balance above rent-exempt minimum) from one smart account. */
async function sweepSol(
  context: ResponseContext,
  sweep: SweepTarget & { smartAccountDataLength: number },
): Promise<void> {
  const { params, report, record, persist } = context;
  const { smartAccount, accountIndex } = sweep;
  let preflight: { rentMinimum: bigint; balance: bigint };
  try {
    const rentMinimum = BigInt(
      await params.connection.getMinimumBalanceForRentExemption(sweep.smartAccountDataLength),
    );
    const latestSmart = await params.connection.getAccountInfo(smartAccount);
    preflight = { rentMinimum, balance: BigInt(latestSmart?.lamports ?? 0) };
  } catch (error) {
    await record('sweep-sol', smartAccount, 'failed', {
      error: `SOL sweep preflight failed: ${message(error)}`,
      detail: { accountIndex },
    });
    return;
  }
  const { rentMinimum, balance } = preflight;
  const spendableOf = (lamports: bigint): bigint => (lamports > rentMinimum ? lamports - rentMinimum : 0n);
  const spendable = spendableOf(balance);
  report.sweeps.sol.push({
    accountIndex,
    smartAccount,
    balanceLamports: balance.toString(),
    rentExemptMinimumLamports: rentMinimum.toString(),
    spendableLamports: spendable.toString(),
  });
  await persist();
  if (spendable === 0n) {
    await record('sweep-sol', smartAccount, 'already-complete', {
      detail: { accountIndex, reason: 'no-spendable-lamports' },
    });
    return;
  }
  try {
    const signature = await params.submit([
      buildExecuteEscapeSolInstruction({
        programId: params.programId,
        settings: params.settings,
        escapeConfig: sweep.escapeConfig,
        smartAccount,
        escapeSigner: params.escapeSigner.address,
        destination: sweep.destination,
        accountIndex,
        accountBump: sweep.accountBump,
        lamports: 0n,
        emergencyExitState: sweep.emergencyExitState,
      }),
    ], { phase: 'sweep-sol', target: smartAccount });
    await record('sweep-sol', smartAccount, 'succeeded', { signature });
  } catch (error) {
    let afterSpendable = spendable;
    try {
      const after = await params.connection.getAccountInfo(smartAccount);
      afterSpendable = spendableOf(BigInt(after?.lamports ?? 0));
    } catch {
      // Preserve the original sweep failure; a rerun will re-read the balance.
    }
    await record('sweep-sol', smartAccount, afterSpendable === 0n ? 'already-complete' : 'failed', {
      error: message(error),
      detail: afterSpendable === 0n
        ? { accountIndex, reason: 'empty-after-submit-error-or-lost-race' }
        : { accountIndex, remainingSpendableLamports: afterSpendable.toString() },
    });
  }
}

/** Phase 4: re-enumerate pending activity and grade the attempt `complete` / `partial`. */
async function runVerification(context: ResponseContext): Promise<void> {
  const { params, report, record, attempt, clock, persist } = context;
  try {
    const remaining = await enumeratePendingActivity(params.connection, params.programId, params.settings);
    report.remainingPending = {
      sends: remaining.sends.map(({ summary }) => summary),
      offramps: remaining.offramps.map(({ summary }) => summary),
      enumerationErrors: remaining.errors,
    };
  } catch (error) {
    await record('verification', params.settings, 'failed', {
      error: `Final pending-state verification failed: ${message(error)}`,
    });
  }
  const current = report.operations.filter((operation) => operation.attempt === attempt);
  const incomplete = current.some((operation) =>
    operation.status === 'failed' || operation.status === 'skipped');
  const pendingRemain = report.remainingPending === null
    || report.remainingPending.sends.length > 0
    || report.remainingPending.offramps.length > 0
    || report.remainingPending.enumerationErrors.length > 0;
  report.outcome = incomplete || pendingRemain || report.pending.enumerationErrors.length > 0
    ? 'partial' : 'complete';
  report.completedAt = clock().toISOString();
  await persist();
}
