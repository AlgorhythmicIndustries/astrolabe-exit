#!/usr/bin/env node

import { Command } from 'commander';
import {
  address,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
  type Rpc,
  type SolanaRpcApi,
} from '@solana/kit';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { keypairFromFile } from './keypair.js';
import type { ExitSigner } from './mlDsa.js';
import {
  DEFAULT_PROGRAM_ID,
  PENDING_CANCEL_LABEL,
  PHOENIX_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WRAPPED_SOL_MINT,
  activeDestination,
  addressBytes,
  addressFromBytes,
  assertDestinationTokenMatchesActiveDestination,
  assertEd25519EscapeSigner,
  buildCancelEmergencyExitInstruction,
  buildCancelEscapeDestinationInstruction,
  buildCancelPendingInstruction,
  buildCancelSettingsChangesInstruction,
  buildConfigureEscapeDestinationInstruction,
  buildExecuteEscapeSolInstruction,
  buildExecuteEscapeTokenInstruction,
  buildSetCompromiseLockInstruction,
  deriveAssociatedTokenAddress,
  deriveEmergencyExitState,
  deriveEscapeConfig,
  deriveSmartAccount,
  describeStrandedVenues,
  decodePendingOfframp,
  decodePendingTransfer,
  discoverKaminoObligations,
  discoverKaminoVaultFarms,
  emergencyExitCancelDeadline,
  enumeratePendingActivity,
  fetchEmergencyExit,
  fetchOptionalEscapeConfig,
  fetchSettings,
  fetchSettingsChanges,
  isOvertaken,
  parseAccountIndex,
  parseAccountIndices,
  parseAmount,
  parseEscapeConfig,
  planEmergencyExitCancel,
  warnInvalidEscapeSigners,
  type EscapeConfig,
  type PendingCancelKind,
  type SettingsChanges,
  type SettingsSigner,
} from './lib.js';
import {
  TOKEN_2022_PROGRAM_ID,
  runCompromiseResponse,
  type CompromiseResponseReport,
  type EscapeDestinationDecision,
} from './response.js';
import {
  createExitRpc,
  sendAndConfirmInstructions,
  signInstructions,
  type ExitRpc,
} from './rpc.js';

type CliOptions = {
  rpc: string;
  programId?: string;
};

type SignerOptions = {
  settings: string;
  escapeSigner: string;
  feePayer?: string;
};

/** Shared prelude of every signing command: RPC clients, program id, settings PDA, and keypairs. */
type EscapeContext = {
  programId: Address;
  rpc: Rpc<SolanaRpcApi>;
  exitRpc: ExitRpc;
  settings: Address;
  escapeSigner: ExitSigner;
  feePayer: ExitSigner;
  /** Fee payer plus escape signer, deduplicated when they are the same keypair. */
  signers: ExitSigner[];
};

function programIdFrom(options: CliOptions): Address {
  return options.programId ? address(options.programId) : DEFAULT_PROGRAM_ID;
}

async function loadEscapeContext(globals: CliOptions, options: SignerOptions): Promise<EscapeContext> {
  const { rpc, exitRpc } = createExitRpc(globals.rpc);
  const escapeSigner = await keypairFromFile(options.escapeSigner, exitRpc);
  const feePayer = options.feePayer ? await keypairFromFile(options.feePayer, exitRpc) : escapeSigner;
  return {
    programId: programIdFrom(globals),
    rpc,
    exitRpc,
    settings: address(options.settings),
    escapeSigner,
    feePayer,
    signers: feePayer.address === escapeSigner.address ? [feePayer] : [feePayer, escapeSigner],
  };
}

async function assertDestinationTokenMatchesEscapeConfig(
  connection: ExitRpc,
  config: EscapeConfig,
  destinationToken: Address,
  mint: Address,
  tokenProgram: Address,
): Promise<void> {
  const expectedAta = await deriveAssociatedTokenAddress(activeDestination(config), mint, tokenProgram);
  const account = destinationToken === expectedAta
    ? null
    : await connection.getAccountInfo(destinationToken);
  await assertDestinationTokenMatchesActiveDestination({
    config,
    destinationToken,
    mint,
    tokenProgram,
    tokenAccountData: account ? Buffer.from(account.data) : null,
  });
}

async function fetchSettingsAndEscapeConfig(
  connection: ExitRpc,
  settings: Address,
  programId: Address,
): Promise<{
  escapeConfig: Address;
  config: EscapeConfig;
  signers: SettingsSigner[];
  header: { compromiseLocked: boolean; eeConfigured: boolean };
  rentSponsor: Address | null;
}> {
  const [{ signers, header, rentSponsor }, { escapeConfig, config }] = await Promise.all([
    fetchSettings(connection, settings),
    fetchOptionalEscapeConfig(connection, settings, programId),
  ]);
  if (!config) {
    throw new Error(`Escape config account not found: ${escapeConfig}`);
  }
  return { escapeConfig, config, signers, header, rentSponsor };
}

/**
 * Prelude of `escape-sol` / `escape-token`: load settings + escape config,
 * check the signer holds Escape, and derive the smart account and EE state.
 */
async function loadEscapeTarget(context: EscapeContext, accountIndex: number): Promise<{
  escapeConfig: Address;
  config: EscapeConfig;
  smartAccount: Address;
  accountBump: number;
  emergencyExitState: Address | undefined;
  rentSponsor: Address | null;
}> {
  const { escapeConfig, config, signers, header, rentSponsor } =
    await fetchSettingsAndEscapeConfig(context.exitRpc, context.settings, context.programId);
  warnInvalidEscapeSigners(signers);
  assertEd25519EscapeSigner(signers, context.escapeSigner.address);
  const [smartAccount, accountBump] = await deriveSmartAccount(
    context.settings,
    accountIndex,
    context.programId,
  );
  return {
    escapeConfig,
    config,
    smartAccount,
    accountBump,
    emergencyExitState: header.eeConfigured
      ? await deriveEmergencyExitState(context.settings, context.programId)
      : undefined,
    rentSponsor,
  };
}

async function sendOrPrint(
  context: EscapeContext,
  instruction: Instruction,
  dryRun: boolean | undefined,
): Promise<void> {
  const request = {
    rpc: context.rpc,
    instructions: [instruction],
    feePayer: context.feePayer,
    signers: context.signers,
  };
  if (dryRun) {
    const { wire } = await signInstructions(request);
    console.log(wire);
    return;
  }
  console.log(await sendAndConfirmInstructions(request));
}

/** `cancel-pending-send` / `cancel-pending-offramp`: decode the record, build the cancel, send or print. */
async function cancelPending(
  context: EscapeContext,
  kind: PendingCancelKind,
  pending: Address,
  dryRun: boolean | undefined,
): Promise<void> {
  const label = PENDING_CANCEL_LABEL[kind];
  const pendingAccount = await context.exitRpc.getAccountInfo(pending);
  if (!pendingAccount) {
    throw new Error(`${label} not found: ${pending}`);
  }
  const data = Buffer.from(pendingAccount.data);
  const account = kind === 'send' ? decodePendingTransfer(data) : decodePendingOfframp(data);
  const instruction = buildCancelPendingInstruction({
    kind,
    programId: context.programId,
    settings: context.settings,
    smartAccount: account.smartAccount,
    payer: context.feePayer.address,
    signer: context.escapeSigner.address,
    pending,
    account,
  });
  await sendOrPrint(context, instruction, dryRun);
}

function parseEscapeDestinationDecision(options: {
  cancelEscapeDestination?: string;
  keepEscapeDestination?: string;
}): EscapeDestinationDecision | undefined {
  const { cancelEscapeDestination: cancel, keepEscapeDestination: keep } = options;
  if (cancel && keep) {
    throw new Error('Pass only one of --cancel-escape-destination and --keep-escape-destination.');
  }
  if (cancel) return { action: 'cancel', pendingDestination: address(cancel) };
  if (keep) return { action: 'keep', pendingDestination: address(keep) };
  return undefined;
}

function writeReportAtomic(path: string, report: CompromiseResponseReport): void {
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function readResponseReport(path: string): CompromiseResponseReport {
  return JSON.parse(readFileSync(path, 'utf8')) as CompromiseResponseReport;
}

/** Plain JSON for `show` and `respond`: one entry per waiting settings change. */
function describeSettingsChanges(
  { changes }: SettingsChanges,
  exit: Awaited<ReturnType<typeof fetchEmergencyExit>>['state'],
) {
  return changes.map((change) => ({
    ...change,
    readyAt: change.readyAt.toString(),
    ...(change.kind === 'exit-settings' ? { bound: undefined, overtakenByExit: isOvertaken(change, exit) } : {}),
  }));
}

/** `all`, or the `change` numbers that `show` prints, comma-separated. */
function parseChangeBits(value: string, waiting: SettingsChanges['changes']): number {
  const all = waiting.reduce((bits, { change }) => bits | change, 0);
  if (value === 'all') return all;
  return value.split(',').reduce((bits, part) => {
    const change = Number(part.trim());
    if (!waiting.some((entry) => entry.change === change)) {
      throw new Error(`No settings change ${part.trim()} is waiting.`);
    }
    return bits | change;
  }, 0);
}

const program = new Command();

program
  .name('astrolabe-exit')
  .description('Independent escape-only withdrawal CLI for Astrolabe smart accounts.')
  .option('--rpc <url>', 'Solana RPC URL', 'https://api.mainnet-beta.solana.com')
  .option('--program-id <address>', 'Astrolabe program id', DEFAULT_PROGRAM_ID);

program
  .command('show')
  .requiredOption('--settings <address>', 'Settings PDA')
  .option('--account-index <index>', 'Smart account index to inspect', '0')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const { exitRpc } = createExitRpc(globals.rpc);
    const settings = address(options.settings);
    const accountIndex = parseAccountIndex(String(options.accountIndex ?? '0'));
    const [{ signers, header }, { escapeConfig, config }] = await Promise.all([
      fetchSettings(exitRpc, settings),
      fetchOptionalEscapeConfig(exitRpc, settings, programIdFrom(globals)),
    ]);
    warnInvalidEscapeSigners(signers);
    const [smartAccount] = await deriveSmartAccount(settings, accountIndex, programIdFrom(globals));
    const smartInfo = await exitRpc.getAccountInfo(smartAccount);
    const tokens = [];
    for (const tokenProgram of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
      const accounts = await exitRpc.getTokenAccountsByOwner(smartAccount, { programId: tokenProgram });
      for (const entry of accounts) {
        const data = Buffer.from(entry.account.data);
        if (data.length < 109) continue;
        const mint = addressFromBytes(data.subarray(0, 32));
        const amount = data.readBigUInt64LE(64);
        tokens.push({
          account: entry.pubkey,
          mint,
          amount: amount.toString(),
          tokenProgram,
          wrappedSol: mint === WRAPPED_SOL_MINT,
          canonical: entry.pubkey === await deriveAssociatedTokenAddress(smartAccount, mint, tokenProgram),
          frozen: data[108] === 2,
          emptyClassic: tokenProgram === TOKEN_PROGRAM_ID && data.length === 165 && amount === 0n,
        });
      }
    }
    const [phoenixTrader] = await getProgramDerivedAddress({
      programAddress: PHOENIX_PROGRAM_ID,
      seeds: [
        new Uint8Array(Buffer.from('trader')),
        addressBytes(smartAccount),
        new Uint8Array([0, 0]),
      ],
    });
    const [phoenix, kaminoObligations, kaminoVaultFarms, exit, settingsChanges] = await Promise.all([
      exitRpc.getAccountInfo(phoenixTrader),
      discoverKaminoObligations(exitRpc, smartAccount),
      discoverKaminoVaultFarms(exitRpc, smartAccount),
      fetchEmergencyExit(exitRpc, settings, programIdFrom(globals)),
      fetchSettingsChanges(exitRpc, settings, programIdFrom(globals)),
    ]);
    const cancelDeadline = exit.state ? emergencyExitCancelDeadline(exit.state) : null;
    let active: Address | null = null;
    if (config) {
      try {
        active = activeDestination(config);
      } catch {
        active = null;
      }
    }
    console.log(JSON.stringify({
      settings,
      accountIndex,
      escapeConfig,
      escapeConfigConfigured: config !== null,
      compromiseLocked: header.compromiseLocked,
      eeConfigured: header.eeConfigured,
      emergencyExit: exit.state
        ? {
            status: exit.state.status,
            timelockStart: exit.state.timelockStart.toString(),
            cancelDeadline: cancelDeadline === null ? null : cancelDeadline.toString(),
            openRequest: exit.request !== null,
            emailExitSetUp: exit.emailExitSetUp,
          }
        : null,
      settingsChanges: describeSettingsChanges(settingsChanges, exit.state),
      destination: config?.destination ?? null,
      pendingDestination: config?.pendingDestination ?? null,
      pendingActivationTs: config ? config.pendingActivationTs.toString() : null,
      activeDestination: active,
      signers,
      smartAccount,
      lamports: smartInfo ? String(smartInfo.lamports) : null,
      tokens,
      phoenixTrader: phoenix ? phoenixTrader : null,
      kaminoObligations,
      kaminoVaultFarms,
      stranded: describeStrandedVenues({
        hasPhoenix: Boolean(phoenix),
        kaminoObligations,
        kaminoVaultFarms,
      }),
    }, null, 2));
  });

program
  .command('list-pending')
  .requiredOption('--settings <address>', 'Settings PDA')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const { exitRpc } = createExitRpc(globals.rpc);
    const settings = address(options.settings);
    const activity = await enumeratePendingActivity(exitRpc, programIdFrom(globals), settings);
    console.log(JSON.stringify({
      sends: activity.sends.map(({ summary }) => summary),
      offramps: activity.offramps.map(({ summary }) => summary),
      errors: activity.errors,
    }, null, 2));
  });

program
  .command('set-compromise-lock')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--escape-signer <path>', 'Ed25519 Escape signer keypair')
  .option('--unlock', 'Clear the compromise lock instead of activating it')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to escape signer')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const context = await loadEscapeContext(program.opts<CliOptions>(), options);
    const { signers } = await fetchSettings(context.exitRpc, context.settings);
    assertEd25519EscapeSigner(signers, context.escapeSigner.address);
    const instruction = buildSetCompromiseLockInstruction({
      programId: context.programId,
      settings: context.settings,
      escapeSigner: context.escapeSigner.address,
      locked: !options.unlock,
    });
    await sendOrPrint(context, instruction, options.dryRun);
  });

program
  .command('respond')
  .description('Lock first, settle a pending escape destination, cancel every pending send/offramp, then sweep configured Escape assets.')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--escape-signer <path>', 'Ed25519 Escape signer keypair')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to escape signer')
  .option('--account-indices <csv>', 'Smart account indices to sweep (pending indices are added)', '0')
  .option('--cancel-escape-destination <address>', 'Cancel this pending escape destination before sweeping')
  .option('--keep-escape-destination <address>', 'Keep this pending escape destination; sweeps may promote it')
  .option('--cancel-emergency-exit', 'Also stop a waiting Emergency Exit or exit request')
  .option('--cancel-settings-changes', 'Also cancel every waiting settings change')
  .option('--report <path>', 'Machine-readable checkpoint report path')
  .option('--resume <path>', 'Resume from a prior machine-readable report')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const escapeDestinationDecision = parseEscapeDestinationDecision(options);
    const context = await loadEscapeContext(globals, options);
    const reportPath = options.report
      ?? options.resume
      ?? `compromise-response-${context.settings}.json`;
    const resumeReport = options.resume ? readResponseReport(options.resume) : undefined;
    const report = await runCompromiseResponse({
      connection: context.exitRpc,
      rpcUrl: globals.rpc,
      programId: context.programId,
      settings: context.settings,
      escapeSigner: context.escapeSigner,
      feePayer: context.feePayer,
      accountIndices: parseAccountIndices(options.accountIndices),
      escapeDestinationDecision,
      cancelEmergencyExit: Boolean(options.cancelEmergencyExit),
      cancelSettingsChanges: options.cancelSettingsChanges ? 'all' : undefined,
      resumeReport,
      onReport: (checkpoint) => writeReportAtomic(reportPath, checkpoint),
      submit: (instructions) => sendAndConfirmInstructions({
        rpc: context.rpc,
        instructions,
        feePayer: context.feePayer,
        signers: context.signers,
      }),
    });
    const [exit, waiting] = await Promise.all([
      fetchEmergencyExit(context.exitRpc, context.settings, context.programId).catch(() => null),
      fetchSettingsChanges(context.exitRpc, context.settings, context.programId).catch(() => null),
    ]);
    console.log(JSON.stringify({
      outcome: report.outcome,
      report: reportPath,
      attempt: report.attempt,
      lockConfirmed: report.lockConfirmed,
      pendingBefore: report.pending.sends.length + report.pending.offramps.length,
      pendingAfter: (report.remainingPending?.sends.length ?? 0)
        + (report.remainingPending?.offramps.length ?? 0),
      failedOperations: report.operations.filter((operation) =>
        operation.attempt === report.attempt && operation.status === 'failed').length,
      // Left alone unless asked for, so say what is still there.
      emergencyExitStatus: exit?.state?.status ?? null,
      settingsChangesWaiting: waiting && exit ? describeSettingsChanges(waiting, exit.state) : null,
    }, null, 2));
    if (report.outcome !== 'complete') {
      process.exitCode = 2;
    }
  });

program
  .command('cancel-escape-destination')
  .description('Cancel a pending escape destination with the Escape signer. Under the compromise lock this works even after its delay has elapsed, until a sweep promotes it.')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--pending-destination <address>', 'The pending destination expected on chain')
  .requiredOption('--escape-signer <path>', 'Ed25519 Escape signer keypair')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to escape signer')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const context = await loadEscapeContext(program.opts<CliOptions>(), options);
    const { escapeConfig, config, signers } = await fetchSettingsAndEscapeConfig(
      context.exitRpc,
      context.settings,
      context.programId,
    );
    assertEd25519EscapeSigner(signers, context.escapeSigner.address);
    const expected = address(options.pendingDestination);
    if (config.pendingDestination !== expected) {
      throw new Error(
        `Pending escape destination is ${config.pendingDestination ?? 'none'}, not ${expected}.`,
      );
    }
    const instruction = buildCancelEscapeDestinationInstruction({
      programId: context.programId,
      settings: context.settings,
      escapeConfig,
      escapeSigner: context.escapeSigner.address,
    });
    await sendOrPrint(context, instruction, options.dryRun);
  });

program
  .command('cancel-emergency-exit')
  .description('Cancel a Pending Emergency Exit before its timelock ends, withdraw an open exit request, or end every emailed exit code that is not approved yet. Any registered Ed25519 signer may cancel; while the account is compromise-locked only the Escape signer may.')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--escape-signer <path>', 'Ed25519 signer keypair; must hold Escape while the account is compromise-locked')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to the signer')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const context = await loadEscapeContext(program.opts<CliOptions>(), options);
    const [{ signers, header }, exit] = await Promise.all([
      fetchSettings(context.exitRpc, context.settings),
      fetchEmergencyExit(context.exitRpc, context.settings, context.programId),
    ]);
    const plan = planEmergencyExitCancel({
      signers,
      signer: context.escapeSigner.address,
      compromiseLocked: header.compromiseLocked,
      state: exit.state,
      request: exit.request,
      emailExitSetUp: exit.emailExitSetUp,
    });
    const instruction = buildCancelEmergencyExitInstruction({
      programId: context.programId,
      settings: context.settings,
      emergencyExitState: exit.emergencyExitState,
      emergencyExitRequest: exit.emergencyExitRequest,
      signer: context.escapeSigner.address,
      // An open request's rent must go back to whoever paid it.
      requestPayer: exit.request?.requestPayer ?? context.feePayer.address,
    });
    await sendOrPrint(context, instruction, options.dryRun);
    if (!options.dryRun) {
      console.log(JSON.stringify({
        cancelledPendingExit: plan.cancelsPendingExit,
        closedRequest: plan.closesRequest,
        endedEmailCodes: plan.endsEmailCodes,
        requestRentRefundedTo: exit.request?.requestPayer ?? null,
      }, null, 2));
    }
  });

program
  .command('cancel-settings-changes')
  .description('Cancel settings changes that still wait out their 72 hours: keys being added or removed, the signer policy, new Emergency Exit settings. Works while the account is compromise-locked and during an exit. `show` lists them.')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--changes <list>', '"all", or comma-separated `change` numbers from `show`')
  .requiredOption('--escape-signer <path>', 'Ed25519 Escape signer keypair')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to escape signer')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const context = await loadEscapeContext(program.opts<CliOptions>(), options);
    const [{ signers }, waiting] = await Promise.all([
      fetchSettings(context.exitRpc, context.settings),
      fetchSettingsChanges(context.exitRpc, context.settings, context.programId),
    ]);
    assertEd25519EscapeSigner(signers, context.escapeSigner.address);
    if (!waiting.rentPayer || waiting.changes.length === 0) {
      throw new Error('No settings changes are waiting.');
    }
    await sendOrPrint(context, buildCancelSettingsChangesInstruction({
      programId: context.programId,
      settings: context.settings,
      settingsChanges: waiting.address,
      escapeSigner: context.escapeSigner.address,
      feePayer: context.feePayer.address,
      rentPayer: waiting.rentPayer,
      bits: parseChangeBits(options.changes, waiting.changes),
    }), options.dryRun);
  });

program
  .command('cancel-pending-send')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--pending-transfer <address>', 'PendingTransfer PDA')
  .requiredOption('--escape-signer <path>', 'Any registered signer keypair (Escape recommended during compromise response)')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to escape signer')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const context = await loadEscapeContext(program.opts<CliOptions>(), options);
    await cancelPending(context, 'send', address(options.pendingTransfer), options.dryRun);
  });

program
  .command('cancel-pending-offramp')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--pending-offramp <address>', 'PendingOfframp PDA')
  .requiredOption('--escape-signer <path>', 'Any registered signer keypair (Escape recommended during compromise response)')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to escape signer')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const context = await loadEscapeContext(program.opts<CliOptions>(), options);
    await cancelPending(context, 'offramp', address(options.pendingOfframp), options.dryRun);
  });

program
  .command('escape-sol')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--destination <address>', 'Active configured escape destination')
  .requiredOption('--escape-signer <path>', 'Solana keypair file for signer with Escape permission')
  .option('--fee-payer <path>', 'Solana keypair file for fee payer; defaults to escape signer')
  .option('--account-index <number>', 'Smart account index', '0')
  .option('--lamports <amount>', 'Lamports to transfer; omit or use "all" to sweep spendable SOL')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const context = await loadEscapeContext(program.opts<CliOptions>(), options);
    const destination = address(options.destination);
    const accountIndex = parseAccountIndex(String(options.accountIndex ?? '0'));
    const target = await loadEscapeTarget(context, accountIndex);
    if (activeDestination(target.config) !== destination) {
      throw new Error('Provided destination does not match the active escape destination.');
    }
    const instruction = buildExecuteEscapeSolInstruction({
      programId: context.programId,
      settings: context.settings,
      escapeConfig: target.escapeConfig,
      smartAccount: target.smartAccount,
      escapeSigner: context.escapeSigner.address,
      destination,
      accountIndex,
      accountBump: target.accountBump,
      lamports: parseAmount(options.lamports),
      emergencyExitState: target.emergencyExitState,
    });
    await sendOrPrint(context, instruction, options.dryRun);
  });

program
  .command('escape-token')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--source-token <address>', 'Smart-account-owned source token account')
  .requiredOption('--destination-token <address>', 'Token account owned by active escape destination')
  .requiredOption('--mint <address>', 'Token mint')
  .requiredOption('--escape-signer <path>', 'Solana keypair file for signer with Escape permission')
  .option('--token-program <address>', 'SPL Token or Token-2022 program id', TOKEN_PROGRAM_ID)
  .option('--fee-payer <path>', 'Solana keypair file for fee payer; defaults to escape signer')
  .option('--account-index <number>', 'Smart account index', '0')
  .option('--amount <rawAmount>', 'Raw token amount; omit or use "all" to sweep')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const context = await loadEscapeContext(program.opts<CliOptions>(), options);
    const accountIndex = parseAccountIndex(String(options.accountIndex ?? '0'));
    const target = await loadEscapeTarget(context, accountIndex);
    const destinationToken = address(options.destinationToken);
    const mint = address(options.mint);
    const tokenProgram = address(options.tokenProgram);
    await assertDestinationTokenMatchesEscapeConfig(
      context.exitRpc,
      target.config,
      destinationToken,
      mint,
      tokenProgram,
    );
    const instruction = buildExecuteEscapeTokenInstruction({
      programId: context.programId,
      settings: context.settings,
      escapeConfig: target.escapeConfig,
      smartAccount: target.smartAccount,
      escapeSigner: context.escapeSigner.address,
      sourceToken: address(options.sourceToken),
      destinationToken,
      mint,
      tokenProgram,
      accountIndex,
      accountBump: target.accountBump,
      amount: parseAmount(options.amount),
      emergencyExitState: target.emergencyExitState,
      reclaimRent: true,
      rentSponsor: target.rentSponsor,
    });
    await sendOrPrint(context, instruction, options.dryRun);
  });

program
  .command('configure-destination')
  .description('Stage an escape destination with an Ed25519 Admin signer. It activates after the on-chain delay (72h in production, 1s on the testing build).')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--destination <address>', 'Self-custody wallet allowed to receive swept assets')
  .requiredOption('--admin-signer <path>', 'Ed25519 Admin keypair')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to the admin signer')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const context = await loadEscapeContext(program.opts<CliOptions>(), {
      settings: options.settings,
      escapeSigner: options.adminSigner,
      feePayer: options.feePayer,
    });
    const { header } = await fetchSettings(context.exitRpc, context.settings);
    if (header.compromiseLocked) {
      throw new Error('The account is compromise-locked; destination changes are refused until it is unlocked.');
    }
    const escapeConfig = await deriveEscapeConfig(context.settings, context.programId);
    const instruction = buildConfigureEscapeDestinationInstruction({
      programId: context.programId,
      settings: context.settings,
      escapeConfig,
      admin: context.escapeSigner.address,
      feePayer: context.feePayer.address,
      destination: address(options.destination),
      emergencyExitState: header.eeConfigured
        ? await deriveEmergencyExitState(context.settings, context.programId)
        : undefined,
    });
    await sendOrPrint(context, instruction, options.dryRun);
    if (options.dryRun) return;
    const stored = await context.exitRpc.getAccountInfo(escapeConfig);
    if (!stored) throw new Error(`Escape config was not created: ${escapeConfig}`);
    const config = parseEscapeConfig(Buffer.from(stored.data));
    console.log(JSON.stringify({
      escapeConfig,
      destination: config.destination ?? null,
      pendingDestination: config.pendingDestination ?? null,
      pendingActivationTs: config.pendingActivationTs.toString(),
    }, null, 2));
  });

program.parseAsync().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
