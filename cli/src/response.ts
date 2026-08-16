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
  PendingAssetKind,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ID,
  activeDestination,
  addressFromBytes,
  assertEd25519EscapeSigner,
  buildCancelOfframpInstruction,
  buildCancelSendInstruction,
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
export type RunCompromiseResponseParams = {
  connection: ExitRpc;
  rpcUrl: string;
  programId: Address;
  settings: Address;
  escapeSigner: KeyPairSigner;
  feePayer: KeyPairSigner;
  accountIndices: number[];
  submit: ResponseSubmit;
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
        if (amount === 0n) continue;
        const mint = addressFromBytes(data.subarray(0, 32));
        const canonicalSource = await deriveAssociatedTokenAddress(params.smartAccount, mint, tokenProgram);
        if (canonicalSource !== pubkey) {
          skipped.push({
            id: `${params.attempt}:sweep-token:${pubkey}`,
            attempt: params.attempt,
            phase: 'sweep-token',
            target: pubkey,
            status: 'skipped',
            error: 'Non-canonical source token account cannot be swept by ExecuteEscapeToken.',
            detail: {
              accountIndex: params.accountIndex,
              expectedSource: canonicalSource,
              rawAmount: amount.toString(),
            },
            recordedAt: params.recordedAt,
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
          frozen: data[108] === 2,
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

export async function runCompromiseResponse(
  params: RunCompromiseResponseParams,
): Promise<CompromiseResponseReport> {
  const clock = params.now ?? (() => new Date());
  const startedAt = clock().toISOString();
  const settingsAddress = params.settings;
  if (params.resumeReport) validateResume(params.resumeReport, params.settings, params.programId);
  const attempt = (params.resumeReport?.attempt ?? 0) + 1;
  const initialIndices = normalizeIndices(params.accountIndices.length ? params.accountIndices : [0]);

  const settingsInfo = await params.connection.getAccountInfo(params.settings);
  if (!settingsInfo || settingsInfo.owner !== params.programId) {
    throw new Error(`Settings account not found or has wrong owner: ${settingsAddress}`);
  }
  const settingsData = Buffer.from(settingsInfo.data);
  const signers = parseSettings(settingsData);
  assertEd25519EscapeSigner(signers, params.escapeSigner.address);
  const initialHeader = parseSettingsHeader(settingsData);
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
    settings: settingsAddress,
    escapeSigner: params.escapeSigner.address,
    feePayer: params.feePayer.address,
    accountIndices,
    lockConfirmed: initialHeader.compromiseLocked,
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
  const record = async (
    phase: ResponsePhase,
    target: Address,
    status: ResponseOperationStatus,
    extra: Partial<Pick<ResponseOperation, 'signature' | 'error' | 'detail'>> = {},
  ): Promise<void> => {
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

  if (initialHeader.compromiseLocked) {
    await record('lock', params.settings, 'already-complete', {
      detail: { compromiseLocked: true },
    });
  } else {
    try {
      const signature = await params.submit([
        buildSetCompromiseLockInstruction({
          programId: params.programId,
          settings: params.settings,
          escapeSigner: params.escapeSigner.address,
          locked: true,
        }),
      ], { phase: 'lock', target: params.settings });
      const confirmed = await params.connection.getAccountInfo(params.settings);
      report.lockConfirmed = confirmed !== null
        && confirmed.owner === params.programId
        && parseSettingsHeader(Buffer.from(confirmed.data)).compromiseLocked;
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
        const latest = await params.connection.getAccountInfo(params.settings);
        report.lockConfirmed = latest !== null
          && latest.owner === params.programId
          && parseSettingsHeader(Buffer.from(latest.data)).compromiseLocked;
      } catch {
        report.lockConfirmed = false;
      }
      await record('lock', params.settings, report.lockConfirmed ? 'already-complete' : 'failed', {
        error: message(error),
      });
    }
  }

  if (!report.lockConfirmed) {
    report.outcome = 'blocked';
    report.completedAt = clock().toISOString();
    await persist();
    return report;
  }

  for (const pending of activity.sends) {
    const target = pending.address;
    let current;
    try {
      current = await params.connection.getAccountInfo(target);
    } catch (error) {
      await record('cancel-send', target, 'failed', {
        error: `PendingTransfer preflight failed: ${message(error)}`,
      });
      continue;
    }
    if (!current) {
      await record('cancel-send', target, 'already-complete', {
        detail: { reason: 'already-closed-before-submit' },
      });
      continue;
    }
    try {
      const account = pending.account;
      const [canonicalSmart] = await deriveSmartAccount(params.settings, account.accountIndex, params.programId);
      if (canonicalSmart !== account.smartAccount) {
        throw new Error(`PendingTransfer smart account is non-canonical; expected ${canonicalSmart}`);
      }
      const system = SYSTEM_PROGRAM_ADDRESS;
      const signature = await params.submit([
        buildCancelSendInstruction({
          programId: params.programId,
          settings: params.settings,
          smartAccount: canonicalSmart,
          payer: params.feePayer.address,
          signer: params.escapeSigner.address,
          pendingTransfer: target,
          rentDestination: address(account.rentRefundDestination),
          sourceToken: account.assetKind === PendingAssetKind.Sol
            ? system : address(account.sourceTokenAccount),
          escrowToken: account.assetKind === PendingAssetKind.Sol
            ? system : address(account.escrowTokenAccount),
          mint: account.assetKind === PendingAssetKind.Sol ? system : address(account.mint),
          tokenProgram: account.assetKind === PendingAssetKind.Sol
            ? system : address(account.tokenProgram),
          nonce: account.nonce,
          assetKind: account.assetKind,
        }),
      ], { phase: 'cancel-send', target });
      await record('cancel-send', target, 'succeeded', { signature });
    } catch (error) {
      let lostRace = false;
      try {
        lostRace = await params.connection.getAccountInfo(target) === null;
      } catch {
        // Preserve the original cancellation failure; the report remains resumable.
      }
      await record('cancel-send', target, lostRace ? 'already-complete' : 'failed', {
        error: message(error),
        detail: lostRace ? { reason: 'already-closed-or-lost-race' } : undefined,
      });
    }
  }

  for (const pending of activity.offramps) {
    const target = pending.address;
    let current;
    try {
      current = await params.connection.getAccountInfo(target);
    } catch (error) {
      await record('cancel-offramp', target, 'failed', {
        error: `PendingOfframp preflight failed: ${message(error)}`,
      });
      continue;
    }
    if (!current) {
      await record('cancel-offramp', target, 'already-complete', {
        detail: { reason: 'already-closed-before-submit' },
      });
      continue;
    }
    try {
      const account = pending.account;
      const [canonicalSmart] = await deriveSmartAccount(params.settings, account.accountIndex, params.programId);
      if (canonicalSmart !== account.smartAccount) {
        throw new Error(`PendingOfframp smart account is non-canonical; expected ${canonicalSmart}`);
      }
      const system = SYSTEM_PROGRAM_ADDRESS;
      const signature = await params.submit([
        buildCancelOfframpInstruction({
          programId: params.programId,
          settings: params.settings,
          smartAccount: canonicalSmart,
          payer: params.feePayer.address,
          signer: params.escapeSigner.address,
          pendingOfframp: target,
          rentDestination: address(account.rentRefundDestination),
          sourceToken: account.assetKind === PendingAssetKind.Sol
            ? system : address(account.sourceTokenAccount),
          escrowToken: account.assetKind === PendingAssetKind.Sol
            ? system : address(account.escrowTokenAccount),
          mint: account.assetKind === PendingAssetKind.Sol ? system : address(account.mint),
          tokenProgram: account.assetKind === PendingAssetKind.Sol
            ? system : address(account.tokenProgram),
          nonce: account.nonce,
          assetKind: account.assetKind,
        }),
      ], { phase: 'cancel-offramp', target });
      await record('cancel-offramp', target, 'succeeded', { signature });
    } catch (error) {
      let lostRace = false;
      try {
        lostRace = await params.connection.getAccountInfo(target) === null;
      } catch {
        // Preserve the original cancellation failure; the report remains resumable.
      }
      await record('cancel-offramp', target, lostRace ? 'already-complete' : 'failed', {
        error: message(error),
        detail: lostRace ? { reason: 'already-closed-or-lost-race' } : undefined,
      });
    }
  }

  const escapeConfig = await deriveEscapeConfig(params.settings, params.programId);
  let destination: Address | null = null;
  try {
    const configInfo = await params.connection.getAccountInfo(escapeConfig);
    if (!configInfo || configInfo.owner !== params.programId) {
      throw new Error(`EscapeConfig not found or has wrong owner: ${escapeConfig}`);
    }
    destination = activeDestination(parseEscapeConfig(Buffer.from(configInfo.data)));
    report.destination = destination;
  } catch (error) {
    await record('sweep-config', escapeConfig, 'failed', { error: message(error) });
  }

  if (destination) {
    for (const accountIndex of accountIndices) {
      const [smartAccount, accountBump] = await deriveSmartAccount(
        params.settings,
        accountIndex,
        params.programId,
      );
      let smartInfo;
      try {
        smartInfo = await params.connection.getAccountInfo(smartAccount);
      } catch (error) {
        await record('sweep-token', smartAccount, 'failed', {
          error: `Smart-account preflight failed: ${message(error)}`,
          detail: { accountIndex },
        });
        await record('sweep-sol', smartAccount, 'failed', {
          error: `Smart-account preflight failed: ${message(error)}`,
          detail: { accountIndex },
        });
        continue;
      }
      if (!smartInfo) {
        await record('sweep-sol', smartAccount, 'already-complete', {
          detail: { accountIndex, reason: 'smart-account-absent' },
        });
        continue;
      }

      try {
        const tokenResult = await enumerateTokenSweeps({
          connection: params.connection,
          smartAccount,
          accountIndex,
          destination,
          attempt,
          recordedAt: clock().toISOString(),
        });
        report.operations.push(...tokenResult.skipped);
        report.sweeps.tokens.push(...tokenResult.sweeps.map(({
          source: _source,
          destination: _destination,
          mintKey: _mint,
          tokenProgramKey: _program,
          ...snapshot
        }) => snapshot));
        await persist();

        for (const sweep of tokenResult.sweeps) {
          const latest = await params.connection.getAccountInfo(sweep.source);
          if (!latest || readTokenAmount(Buffer.from(latest.data)) === 0n) {
            await record('sweep-token', sweep.source, 'already-complete', {
              detail: { accountIndex, reason: 'source-empty-before-submit' },
            });
            continue;
          }
          try {
            const signature = await params.submit([
              createAtaIdempotent({
                payer: params.feePayer.address,
                ata: sweep.destination,
                owner: destination,
                mint: sweep.mintKey,
                tokenProgram: sweep.tokenProgramKey,
              }),
              buildExecuteEscapeTokenInstruction({
                programId: params.programId,
                settings: params.settings,
                escapeConfig,
                smartAccount,
                escapeSigner: params.escapeSigner.address,
                sourceToken: sweep.source,
                destinationToken: sweep.destination,
                mint: sweep.mintKey,
                tokenProgram: sweep.tokenProgramKey,
                accountIndex,
                accountBump,
                amount: 0n,
                emergencyExitState: initialHeader.eeConfigured
                  ? await deriveEmergencyExitState(params.settings, params.programId) : undefined,
              }),
            ], { phase: 'sweep-token', target: sweep.source });
            await record('sweep-token', sweep.source, 'succeeded', { signature });
          } catch (error) {
            let empty = false;
            try {
              const latestAfter = await params.connection.getAccountInfo(sweep.source);
              empty = latestAfter === null
                || readTokenAmount(Buffer.from(latestAfter.data)) === 0n;
            } catch {
              // Preserve the original sweep failure; a rerun will re-read the source.
            }
            await record('sweep-token', sweep.source, empty ? 'already-complete' : 'failed', {
              error: message(error),
              detail: empty ? { accountIndex, reason: 'empty-after-submit-error-or-lost-race' } : { accountIndex },
            });
          }
        }
      } catch (error) {
        await record('sweep-token', smartAccount, 'failed', {
          error: `Token enumeration failed: ${message(error)}`,
          detail: { accountIndex },
        });
      }

      let rentMinimum: number | bigint;
      let latestSmart;
      try {
        rentMinimum = await params.connection.getMinimumBalanceForRentExemption(smartInfo.data.length);
        latestSmart = await params.connection.getAccountInfo(smartAccount);
      } catch (error) {
        await record('sweep-sol', smartAccount, 'failed', {
          error: `SOL sweep preflight failed: ${message(error)}`,
          detail: { accountIndex },
        });
        continue;
      }
      const balance = BigInt(latestSmart?.lamports ?? 0);
      const spendable = balance > BigInt(rentMinimum) ? balance - BigInt(rentMinimum) : 0n;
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
      } else {
        try {
          const signature = await params.submit([
            buildExecuteEscapeSolInstruction({
              programId: params.programId,
              settings: params.settings,
              escapeConfig,
              smartAccount,
              escapeSigner: params.escapeSigner.address,
              destination,
              accountIndex,
              accountBump,
              lamports: 0n,
              emergencyExitState: initialHeader.eeConfigured
                ? await deriveEmergencyExitState(params.settings, params.programId) : undefined,
            }),
          ], { phase: 'sweep-sol', target: smartAccount });
          await record('sweep-sol', smartAccount, 'succeeded', { signature });
        } catch (error) {
          let afterSpendable = spendable;
          try {
            const after = await params.connection.getAccountInfo(smartAccount);
            const afterBalance = BigInt(after?.lamports ?? 0);
            afterSpendable = afterBalance > BigInt(rentMinimum)
              ? afterBalance - BigInt(rentMinimum) : 0n;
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
    }
  }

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
  return report;
}
