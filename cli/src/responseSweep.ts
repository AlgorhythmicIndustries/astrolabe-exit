import type { Address } from '@solana/kit';
import { Buffer } from 'node:buffer';
import {
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ID,
  activeDestination,
  addressFromBytes,
  buildExecuteEscapeSolInstruction,
  buildExecuteEscapeTokenInstruction,
  deriveAssociatedTokenAddress,
  deriveEmergencyExitState,
  deriveEscapeConfig,
  deriveSmartAccount,
} from './lib.js';
import type { ExitRpc } from './rpc.js';
import {
  TOKEN_2022_PROGRAM_ID,
  createAtaIdempotent,
  message,
  readEscapeConfig,
  readTokenAmount,
  unixSeconds,
  type ResponseContext,
  type ResponseOperation,
  type TokenSweep,
} from './responseTypes.js';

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
          // Nothing left to sweep, so this does not make the response partial.
          skipped.push({
            id: `${params.attempt}:sweep-token:${pubkey}`,
            attempt: params.attempt,
            phase: 'sweep-token',
            target: pubkey,
            status: 'already-complete',
            detail: {
              accountIndex: params.accountIndex,
              mint,
              reason: 'empty-token-2022-left-open',
              note: 'The escape path closes classic SPL Token accounts only.',
            },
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

type SweepTarget = {
  escapeConfig: Address;
  destination: Address;
  emergencyExitState: Address | undefined;
  smartAccount: Address;
  accountIndex: number;
  accountBump: number;
};

/** Phase 4: resolve the escape destination, then sweep tokens and SOL from every smart account. */
export async function runSweepPhases(context: ResponseContext): Promise<void> {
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
    // An account holding 0 SOL does not exist on-chain but can still own tokens,
    // and closing those can return rent to it, so both sweeps always run.
    const sweep = { escapeConfig, destination, emergencyExitState, smartAccount, accountIndex, accountBump };
    await sweepTokens(context, sweep);
    await sweepSol(context, { ...sweep, smartAccountDataLength: smartInfo?.data.length ?? 0 });
  }
}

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
    let latestAmount = 0n;
    try {
      latest = await params.connection.getAccountInfo(token.source);
      if (latest) latestAmount = readTokenAmount(Buffer.from(latest.data));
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
        rentSponsor: context.rentSponsor,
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
