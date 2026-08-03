#!/usr/bin/env node

import { Command } from 'commander';
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import {
  DEFAULT_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  activeDestination,
  assertDestinationTokenMatchesActiveDestination,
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
  fetchPendingActivity,
  parseAmount,
  parseEscapeConfig,
  parseSettings,
  parseSettingsHeader,
  warnInvalidEscapeSigners,
  type EscapeConfig,
  type SettingsSigner,
} from './lib.js';
import {
  decodePendingOfframp,
  decodePendingTransfer,
} from '@astrolabe/program-v2-sdk';
import {
  runCompromiseResponse,
  type CompromiseResponseReport,
} from './response.js';

type CliOptions = {
  rpc: string;
  programId?: string;
};

function programIdFrom(options: CliOptions): PublicKey {
  return options.programId ? new PublicKey(options.programId) : DEFAULT_PROGRAM_ID;
}

function keypairFromFile(path: string): Keypair {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

async function assertDestinationTokenMatchesEscapeConfig(
  connection: Connection,
  config: EscapeConfig,
  destinationToken: PublicKey,
  mint: PublicKey,
  tokenProgram: PublicKey,
): Promise<void> {
  const expectedAta = deriveAssociatedTokenAddress(activeDestination(config), mint, tokenProgram);
  const account = destinationToken.equals(expectedAta)
    ? null
    : await connection.getAccountInfo(destinationToken);
  assertDestinationTokenMatchesActiveDestination({
    config,
    destinationToken,
    mint,
    tokenProgram,
    tokenAccountData: account ? Buffer.from(account.data) : null,
  });
}

async function fetchSettingsAndEscapeConfig(
  connection: Connection,
  settings: PublicKey,
  programId: PublicKey,
): Promise<{
  escapeConfig: PublicKey;
  config: EscapeConfig;
  signers: SettingsSigner[];
  header: { compromiseLocked: boolean; eeConfigured: boolean };
}> {
  const escapeConfig = deriveEscapeConfig(settings, programId);
  const [settingsAccount, escapeConfigAccount] = await Promise.all([
    connection.getAccountInfo(settings),
    connection.getAccountInfo(escapeConfig),
  ]);
  if (!settingsAccount) {
    throw new Error(`Settings account not found: ${settings.toBase58()}`);
  }
  if (!escapeConfigAccount) {
    throw new Error(`Escape config account not found: ${escapeConfig.toBase58()}`);
  }
  return {
    escapeConfig,
    config: parseEscapeConfig(Buffer.from(escapeConfigAccount.data)),
    signers: parseSettings(Buffer.from(settingsAccount.data)),
    header: parseSettingsHeader(Buffer.from(settingsAccount.data)),
  };
}

async function sendOrPrintGeneric(params: {
  connection: Connection;
  instruction: TransactionInstruction;
  feePayer: Keypair;
  signers: Keypair[];
  dryRun?: boolean;
}): Promise<void> {
  const tx = new Transaction().add(params.instruction);
  tx.feePayer = params.feePayer.publicKey;
  tx.recentBlockhash = (await params.connection.getLatestBlockhash()).blockhash;
  for (const signer of params.signers) {
    tx.partialSign(signer);
  }
  if (params.dryRun) {
    console.log(tx.serialize({ requireAllSignatures: false }).toString('base64'));
    return;
  }
  const sig = await sendAndConfirmTransaction(params.connection, tx, params.signers);
  console.log(sig);
}

async function submitInstructions(params: {
  connection: Connection;
  instructions: TransactionInstruction[];
  feePayer: Keypair;
  escapeSigner: Keypair;
}): Promise<string> {
  const tx = new Transaction().add(...params.instructions);
  const signers = params.escapeSigner.publicKey.equals(params.feePayer.publicKey)
    ? [params.feePayer]
    : [params.feePayer, params.escapeSigner];
  return sendAndConfirmTransaction(params.connection, tx, signers);
}

function writeReportAtomic(path: string, report: CompromiseResponseReport): void {
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function readResponseReport(path: string): CompromiseResponseReport {
  return JSON.parse(readFileSync(path, 'utf8')) as CompromiseResponseReport;
}

function parseAccountIndices(value: string): number[] {
  const indices = value.split(',').map((part) => Number(part.trim()));
  if (indices.some((index) => !Number.isInteger(index) || index < 0 || index > 255)) {
    throw new Error('--account-indices must be a comma-separated list of integers from 0 to 255.');
  }
  return indices;
}

async function sendOrPrint(params: {
  connection: Connection;
  instruction: TransactionInstruction;
  feePayer: Keypair;
  escapeSigner: Keypair;
  dryRun?: boolean;
}): Promise<void> {
  const signers = params.escapeSigner.publicKey.equals(params.feePayer.publicKey)
    ? [params.feePayer]
    : [params.feePayer, params.escapeSigner];
  await sendOrPrintGeneric({
    connection: params.connection,
    instruction: params.instruction,
    feePayer: params.feePayer,
    signers,
    dryRun: params.dryRun,
  });
}

const program = new Command();

program
  .name('astrolabe-exit')
  .description('Independent escape-only withdrawal CLI for Astrolabe smart accounts.')
  .option('--rpc <url>', 'Solana RPC URL', 'https://api.mainnet-beta.solana.com')
  .option('--program-id <address>', 'Astrolabe program id', DEFAULT_PROGRAM_ID.toBase58());

program
  .command('show')
  .requiredOption('--settings <address>', 'Settings PDA')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const connection = new Connection(globals.rpc, 'confirmed');
    const settings = new PublicKey(options.settings);
    const { escapeConfig, config, signers, header } = await fetchSettingsAndEscapeConfig(
      connection,
      settings,
      programIdFrom(globals),
    );
    warnInvalidEscapeSigners(signers);
    console.log(JSON.stringify({
      settings: settings.toBase58(),
      escapeConfig: escapeConfig.toBase58(),
      compromiseLocked: header.compromiseLocked,
      eeConfigured: header.eeConfigured,
      destination: config.destination?.toBase58() ?? null,
      pendingDestination: config.pendingDestination?.toBase58() ?? null,
      pendingActivationTs: config.pendingActivationTs.toString(),
      signers,
    }, null, 2));
  });

program
  .command('list-pending')
  .requiredOption('--settings <address>', 'Settings PDA')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const connection = new Connection(globals.rpc, 'confirmed');
    const settings = new PublicKey(options.settings);
    const activity = await fetchPendingActivity(connection, programIdFrom(globals), settings);
    console.log(JSON.stringify(activity, null, 2));
  });

program
  .command('set-compromise-lock')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--escape-signer <path>', 'Ed25519 Escape signer keypair')
  .option('--unlock', 'Clear the compromise lock instead of activating it')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to escape signer')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const programId = programIdFrom(globals);
    const connection = new Connection(globals.rpc, 'confirmed');
    const settings = new PublicKey(options.settings);
    const escapeSigner = keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? keypairFromFile(options.feePayer) : escapeSigner;
    const { signers } = await fetchSettingsAndEscapeConfig(connection, settings, programId);
    assertEd25519EscapeSigner(signers, escapeSigner.publicKey);
    const instruction = buildSetCompromiseLockInstruction({
      programId,
      settings,
      escapeSigner: escapeSigner.publicKey,
      locked: !options.unlock,
    });
    await sendOrPrintGeneric({
      connection,
      instruction,
      feePayer,
      signers: feePayer.publicKey.equals(escapeSigner.publicKey) ? [feePayer] : [feePayer, escapeSigner],
      dryRun: options.dryRun,
    });
  });

program
  .command('respond')
  .description('Lock first, cancel every pending send/offramp, then sweep configured Escape assets.')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--escape-signer <path>', 'Ed25519 Escape signer keypair')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to escape signer')
  .option('--account-indices <csv>', 'Smart account indices to sweep (pending indices are added)', '0')
  .option('--report <path>', 'Machine-readable checkpoint report path')
  .option('--resume <path>', 'Resume from a prior machine-readable report')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const programId = programIdFrom(globals);
    const connection = new Connection(globals.rpc, 'confirmed');
    const settings = new PublicKey(options.settings);
    const escapeSigner = keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? keypairFromFile(options.feePayer) : escapeSigner;
    const reportPath = options.report
      ?? options.resume
      ?? `compromise-response-${settings.toBase58()}.json`;
    const resumeReport = options.resume ? readResponseReport(options.resume) : undefined;
    const report = await runCompromiseResponse({
      connection,
      rpcUrl: globals.rpc,
      programId,
      settings,
      escapeSigner,
      feePayer,
      accountIndices: parseAccountIndices(options.accountIndices),
      resumeReport,
      onReport: (checkpoint) => writeReportAtomic(reportPath, checkpoint),
      submit: (instructions) => submitInstructions({
        connection,
        instructions,
        feePayer,
        escapeSigner,
      }),
    });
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
    }, null, 2));
    if (report.outcome !== 'complete') {
      process.exitCode = 2;
    }
  });

program
  .command('cancel-pending-send')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--pending-transfer <address>', 'PendingTransfer PDA')
  .requiredOption('--escape-signer <path>', 'Any registered signer keypair (Escape recommended during compromise response)')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to escape signer')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const programId = programIdFrom(globals);
    const connection = new Connection(globals.rpc, 'confirmed');
    const settings = new PublicKey(options.settings);
    const pendingTransfer = new PublicKey(options.pendingTransfer);
    const escapeSigner = keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? keypairFromFile(options.feePayer) : escapeSigner;
    const pendingAccount = await connection.getAccountInfo(pendingTransfer);
    if (!pendingAccount) {
      throw new Error(`PendingTransfer not found: ${pendingTransfer.toBase58()}`);
    }
    const pending = decodePendingTransfer(Buffer.from(pendingAccount.data));
    const instruction = buildCancelSendInstruction({
      programId,
      settings,
      smartAccount: new PublicKey(pending.smartAccount),
      payer: feePayer.publicKey,
      signer: escapeSigner.publicKey,
      pendingTransfer,
      rentDestination: new PublicKey(pending.rentRefundDestination),
      sourceToken: new PublicKey(pending.sourceTokenAccount),
      escrowToken: new PublicKey(pending.escrowTokenAccount),
      mint: new PublicKey(pending.mint),
      tokenProgram: new PublicKey(pending.tokenProgram),
      nonce: pending.nonce,
      assetKind: pending.assetKind,
    });
    await sendOrPrintGeneric({
      connection,
      instruction,
      feePayer,
      signers: feePayer.publicKey.equals(escapeSigner.publicKey) ? [feePayer] : [feePayer, escapeSigner],
      dryRun: options.dryRun,
    });
  });

program
  .command('cancel-pending-offramp')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--pending-offramp <address>', 'PendingOfframp PDA')
  .requiredOption('--escape-signer <path>', 'Any registered signer keypair (Escape recommended during compromise response)')
  .option('--fee-payer <path>', 'Fee payer keypair; defaults to escape signer')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const programId = programIdFrom(globals);
    const connection = new Connection(globals.rpc, 'confirmed');
    const settings = new PublicKey(options.settings);
    const pendingOfframp = new PublicKey(options.pendingOfframp);
    const escapeSigner = keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? keypairFromFile(options.feePayer) : escapeSigner;
    const pendingAccount = await connection.getAccountInfo(pendingOfframp);
    if (!pendingAccount) {
      throw new Error(`PendingOfframp not found: ${pendingOfframp.toBase58()}`);
    }
    const pending = decodePendingOfframp(Buffer.from(pendingAccount.data));
    const instruction = buildCancelOfframpInstruction({
      programId,
      settings,
      smartAccount: new PublicKey(pending.smartAccount),
      payer: feePayer.publicKey,
      signer: escapeSigner.publicKey,
      pendingOfframp,
      rentDestination: new PublicKey(pending.rentRefundDestination),
      sourceToken: new PublicKey(pending.sourceTokenAccount),
      escrowToken: new PublicKey(pending.escrowTokenAccount),
      mint: new PublicKey(pending.mint),
      tokenProgram: new PublicKey(pending.tokenProgram),
      nonce: pending.nonce,
      assetKind: pending.assetKind,
    });
    await sendOrPrintGeneric({
      connection,
      instruction,
      feePayer,
      signers: feePayer.publicKey.equals(escapeSigner.publicKey) ? [feePayer] : [feePayer, escapeSigner],
      dryRun: options.dryRun,
    });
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
    const globals = program.opts<CliOptions>();
    const programId = programIdFrom(globals);
    const connection = new Connection(globals.rpc, 'confirmed');
    const settings = new PublicKey(options.settings);
    const destination = new PublicKey(options.destination);
    const escapeSigner = keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? keypairFromFile(options.feePayer) : escapeSigner;
    const accountIndex = Number(options.accountIndex);

    const { escapeConfig, config, signers, header } =
      await fetchSettingsAndEscapeConfig(connection, settings, programId);
    warnInvalidEscapeSigners(signers);
    assertEd25519EscapeSigner(signers, escapeSigner.publicKey);
    if (!activeDestination(config).equals(destination)) {
      throw new Error('Provided destination does not match the active escape destination.');
    }
    const [smartAccount, accountBump] = deriveSmartAccount(settings, accountIndex, programId);
    const instruction = buildExecuteEscapeSolInstruction({
      programId,
      settings,
      escapeConfig,
      smartAccount,
      escapeSigner: escapeSigner.publicKey,
      destination,
      accountIndex,
      accountBump,
      lamports: parseAmount(options.lamports),
      emergencyExitState: header.eeConfigured
        ? deriveEmergencyExitState(settings, programId)
        : undefined,
    });
    await sendOrPrint({ connection, instruction, feePayer, escapeSigner, dryRun: options.dryRun });
  });

program
  .command('escape-token')
  .requiredOption('--settings <address>', 'Settings PDA')
  .requiredOption('--source-token <address>', 'Smart-account-owned source token account')
  .requiredOption('--destination-token <address>', 'Token account owned by active escape destination')
  .requiredOption('--mint <address>', 'Token mint')
  .requiredOption('--escape-signer <path>', 'Solana keypair file for signer with Escape permission')
  .option('--token-program <address>', 'SPL Token or Token-2022 program id', TOKEN_PROGRAM_ID.toBase58())
  .option('--fee-payer <path>', 'Solana keypair file for fee payer; defaults to escape signer')
  .option('--account-index <number>', 'Smart account index', '0')
  .option('--amount <rawAmount>', 'Raw token amount; omit or use "all" to sweep')
  .option('--dry-run', 'Print a base64 transaction instead of submitting')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const programId = programIdFrom(globals);
    const connection = new Connection(globals.rpc, 'confirmed');
    const settings = new PublicKey(options.settings);
    const escapeSigner = keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? keypairFromFile(options.feePayer) : escapeSigner;
    const accountIndex = Number(options.accountIndex);

    const { escapeConfig, config, signers, header } =
      await fetchSettingsAndEscapeConfig(connection, settings, programId);
    warnInvalidEscapeSigners(signers);
    assertEd25519EscapeSigner(signers, escapeSigner.publicKey);
    const destinationToken = new PublicKey(options.destinationToken);
    const mint = new PublicKey(options.mint);
    const tokenProgram = new PublicKey(options.tokenProgram);
    await assertDestinationTokenMatchesEscapeConfig(
      connection,
      config,
      destinationToken,
      mint,
      tokenProgram,
    );
    const [smartAccount, accountBump] = deriveSmartAccount(settings, accountIndex, programId);
    const instruction = buildExecuteEscapeTokenInstruction({
      programId,
      settings,
      escapeConfig,
      smartAccount,
      escapeSigner: escapeSigner.publicKey,
      sourceToken: new PublicKey(options.sourceToken),
      destinationToken,
      mint,
      tokenProgram,
      accountIndex,
      accountBump,
      amount: parseAmount(options.amount),
      emergencyExitState: header.eeConfigured
        ? deriveEmergencyExitState(settings, programId)
        : undefined,
    });
    await sendOrPrint({ connection, instruction, feePayer, escapeSigner, dryRun: options.dryRun });
  });

program.parseAsync().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
