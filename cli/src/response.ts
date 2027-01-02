import { Buffer } from 'node:buffer';
import {
  PENDING_CANCEL_LABEL,
  assertEd25519EscapeSigner,
  buildCancelEmergencyExitInstruction,
  buildCancelEscapeDestinationInstruction,
  buildCancelPendingInstruction,
  buildCancelSettingsChangesInstruction,
  buildSetCompromiseLockInstruction,
  deriveEscapeConfig,
  deriveSmartAccount,
  enumeratePendingActivity,
  fetchEmergencyExit,
  fetchSettingsChanges,
  parseRentSponsor,
  parseSettings,
  parseSettingsHeader,
  planEmergencyExitCancel,
  stillWaiting,
  type EnumeratedPendingOfframp,
  type EnumeratedPendingSend,
  type PendingCancelKind,
} from './lib.js';
import { runSweepPhases } from './responseSweep.js';
import {
  TOKEN_2022_PROGRAM_ID,
  message,
  normalizeIndices,
  readEscapeConfig,
  unixSeconds,
  validateResume,
  type CompromiseResponseReport,
  type EscapeDestinationDecision,
  type ResponseContext,
  type ResponsePhase,
  type RunCompromiseResponseParams,
} from './responseTypes.js';

export {
  TOKEN_2022_PROGRAM_ID,
  type CompromiseResponseReport,
  type EscapeDestinationDecision,
  type ResponsePhase,
};

/**
 * Lock first, stop an Emergency Exit and settings changes if asked to, settle any pending escape destination, cancel every pending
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

  await runEmergencyExitPhase(context);
  await runSettingsChangesPhase(context);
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
  const initialIndices = normalizeIndices([
    ...(params.accountIndices.length ? params.accountIndices : [0]),
    // A pending record cancelled earlier no longer reveals its account index.
    ...(params.resumeReport?.accountIndices ?? []),
  ]);

  const settingsInfo = await params.connection.getAccountInfo(params.settings);
  if (!settingsInfo || settingsInfo.owner !== params.programId) {
    throw new Error(`Settings account not found or has wrong owner: ${params.settings}`);
  }
  const settingsData = Buffer.from(settingsInfo.data);
  assertEd25519EscapeSigner(parseSettings(settingsData), params.escapeSigner.address);
  const header = parseSettingsHeader(settingsData);
  const rentSponsor = parseRentSponsor(settingsData);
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

  return { params, report, attempt, header, rentSponsor, activity, clock, sweepHold: null, persist, record };
}

async function readCompromiseLocked(context: ResponseContext): Promise<boolean> {
  const { params } = context;
  const latest = await params.connection.getAccountInfo(params.settings);
  return latest !== null
    && latest.owner === params.programId
    && parseSettingsHeader(Buffer.from(latest.data)).compromiseLocked;
}

/** SetCompromiseLock. Sets `report.lockConfirmed` from a fresh read, never from the send result. */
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

/**
 * Stop a waiting Emergency Exit, when asked to. It comes right after the lock
 * because sweeps are refused once the exit's waiting period ends.
 */
async function runEmergencyExitPhase(context: ResponseContext): Promise<void> {
  const { params, record } = context;
  if (!params.cancelEmergencyExit) return;
  const phase = 'cancel-emergency-exit';
  let target = params.settings;
  const nothingToStop = async () => {
    const exit = await fetchEmergencyExit(params.connection, params.settings, params.programId);
    target = exit.emergencyExitState;
    const running = exit.state?.status === 'pending' || exit.state?.status === 'active';
    return { exit, done: !running && exit.request === null };
  };
  try {
    const { exit, done } = await nothingToStop();
    if (done) {
      await record(phase, target, 'already-complete', { detail: { reason: 'nothing-to-stop' } });
      return;
    }
    const settings = await params.connection.getAccountInfo(params.settings);
    planEmergencyExitCancel({
      signers: parseSettings(Buffer.from(settings?.data ?? [])),
      signer: params.escapeSigner.address,
      compromiseLocked: true,
      state: exit.state,
      request: exit.request,
      nowUnixSeconds: unixSeconds(context.clock()),
    });
    const signature = await params.submit([
      buildCancelEmergencyExitInstruction({
        programId: params.programId,
        settings: params.settings,
        emergencyExitState: exit.emergencyExitState,
        emergencyExitRequest: exit.emergencyExitRequest,
        signer: params.escapeSigner.address,
        requestPayer: exit.request?.requestPayer ?? params.feePayer.address,
      }),
    ], { phase, target });
    await record(phase, target, 'succeeded', { signature });
  } catch (error) {
    const done = await nothingToStop().then((latest) => latest.done, () => false);
    await record(phase, target, done ? 'already-complete' : 'failed', { error: message(error) });
  }
}

/** Cancel the waiting settings changes the operator named. The lock holds the others back. */
async function runSettingsChangesPhase(context: ResponseContext): Promise<void> {
  const { params, record } = context;
  const wanted = params.cancelSettingsChanges;
  if (!wanted || wanted.length === 0) return;
  const phase = 'cancel-settings-changes';
  let target = params.settings;
  const read = async () => {
    const waiting = await fetchSettingsChanges(params.connection, params.settings, params.programId);
    target = waiting.address;
    return { waiting, bits: stillWaiting(waiting.changes, wanted === 'all' ? waiting.changes : wanted) };
  };
  try {
    const { waiting, bits } = await read();
    if (bits === 0 || !waiting.rentPayer) {
      await record(phase, target, 'already-complete', { detail: { reason: 'not-waiting-any-more' } });
      return;
    }
    const signature = await params.submit([
      buildCancelSettingsChangesInstruction({
        programId: params.programId,
        settings: params.settings,
        settingsChanges: waiting.address,
        escapeSigner: params.escapeSigner.address,
        feePayer: params.feePayer.address,
        rentPayer: waiting.rentPayer,
        bits,
      }),
    ], { phase, target });
    await record(phase, target, 'succeeded', { signature, detail: { changes: bits } });
  } catch (error) {
    const done = await read().then((latest) => latest.bits === 0, () => false);
    await record(phase, target, done ? 'already-complete' : 'failed', { error: message(error) });
  }
}

/**
 * Whoever compromised the account may have staged the pending escape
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

/** Cancel every enumerated pending send, then every pending offramp. */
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

/** Re-enumerate pending activity and grade the attempt `complete` / `partial`. */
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
