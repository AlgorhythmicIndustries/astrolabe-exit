#!/usr/bin/env node

import { Command } from 'commander';
import {
  address,
  getBase64EncodedWireTransaction,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from '@solana/kit';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { keypairFromFile } from './keypair.js';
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
  decodePendingOfframp,
  decodePendingTransfer,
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
  runCompromiseResponse,
  type CompromiseResponseReport,
} from './response.js';
import {
  createExitRpc,
  sendAndConfirmInstructions,
  signInstructions,
  type ExitRpc,
} from './rpc.js';
import type { Rpc, SolanaRpcApi } from '@solana/kit';

type CliOptions = {
  rpc: string;
  programId?: string;
};

function programIdFrom(options: CliOptions): Address {
  return options.programId ? address(options.programId) : DEFAULT_PROGRAM_ID;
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
}> {
  const escapeConfig = await deriveEscapeConfig(settings, programId);
  const [settingsAccount, escapeConfigAccount] = await Promise.all([
    connection.getAccountInfo(settings),
    connection.getAccountInfo(escapeConfig),
  ]);
  if (!settingsAccount) {
    throw new Error(`Settings account not found: ${settings}`);
  }
  if (!escapeConfigAccount) {
    throw new Error(`Escape config account not found: ${escapeConfig}`);
  }
  return {
    escapeConfig,
    config: parseEscapeConfig(Buffer.from(escapeConfigAccount.data)),
    signers: parseSettings(Buffer.from(settingsAccount.data)),
    header: parseSettingsHeader(Buffer.from(settingsAccount.data)),
  };
}

async function sendOrPrintGeneric(params: {
  rpc: Rpc<SolanaRpcApi>;
  instruction: Instruction;
  feePayer: KeyPairSigner;
  signers: KeyPairSigner[];
  dryRun?: boolean;
}): Promise<void> {
  if (params.dryRun) {
    const { signed } = await signInstructions({
      rpc: params.rpc,
      instructions: [params.instruction],
      feePayer: params.feePayer,
      signers: params.signers,
    });
    console.log(getBase64EncodedWireTransaction(signed));
    return;
  }
  const sig = await sendAndConfirmInstructions({
    rpc: params.rpc,
    instructions: [params.instruction],
    feePayer: params.feePayer,
    signers: params.signers,
  });
  console.log(sig);
}

async function submitInstructions(params: {
  rpc: Rpc<SolanaRpcApi>;
  instructions: Instruction[];
  feePayer: KeyPairSigner;
  escapeSigner: KeyPairSigner;
}): Promise<string> {
  const signers = params.escapeSigner.address === params.feePayer.address
    ? [params.feePayer]
    : [params.feePayer, params.escapeSigner];
  return sendAndConfirmInstructions({
    rpc: params.rpc,
    instructions: params.instructions,
    feePayer: params.feePayer,
    signers,
  });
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
  rpc: Rpc<SolanaRpcApi>;
  instruction: Instruction;
  feePayer: KeyPairSigner;
  escapeSigner: KeyPairSigner;
  dryRun?: boolean;
}): Promise<void> {
  const signers = params.escapeSigner.address === params.feePayer.address
    ? [params.feePayer]
    : [params.feePayer, params.escapeSigner];
  await sendOrPrintGeneric({
    rpc: params.rpc,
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
  .option('--program-id <address>', 'Astrolabe program id', DEFAULT_PROGRAM_ID);

program
  .command('show')
  .requiredOption('--settings <address>', 'Settings PDA')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const { exitRpc } = createExitRpc(globals.rpc);
    const settings = address(options.settings);
    const { escapeConfig, config, signers, header } = await fetchSettingsAndEscapeConfig(
      exitRpc,
      settings,
      programIdFrom(globals),
    );
    warnInvalidEscapeSigners(signers);
    console.log(JSON.stringify({
      settings,
      escapeConfig,
      compromiseLocked: header.compromiseLocked,
      eeConfigured: header.eeConfigured,
      destination: config.destination ?? null,
      pendingDestination: config.pendingDestination ?? null,
      pendingActivationTs: config.pendingActivationTs.toString(),
      signers,
    }, null, 2));
  });

program
  .command('list-pending')
  .requiredOption('--settings <address>', 'Settings PDA')
  .action(async (options) => {
    const globals = program.opts<CliOptions>();
    const { exitRpc } = createExitRpc(globals.rpc);
    const settings = address(options.settings);
    const activity = await fetchPendingActivity(exitRpc, programIdFrom(globals), settings);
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
    const { rpc, exitRpc } = createExitRpc(globals.rpc);
    const settings = address(options.settings);
    const escapeSigner = await keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? await keypairFromFile(options.feePayer) : escapeSigner;
    const { signers } = await fetchSettingsAndEscapeConfig(exitRpc, settings, programId);
    assertEd25519EscapeSigner(signers, escapeSigner.address);
    const instruction = buildSetCompromiseLockInstruction({
      programId,
      settings,
      escapeSigner: escapeSigner.address,
      locked: !options.unlock,
    });
    await sendOrPrintGeneric({
      rpc,
      instruction,
      feePayer,
      signers: feePayer.address === escapeSigner.address ? [feePayer] : [feePayer, escapeSigner],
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
    const { rpc, exitRpc } = createExitRpc(globals.rpc);
    const settings = address(options.settings);
    const escapeSigner = await keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? await keypairFromFile(options.feePayer) : escapeSigner;
    const reportPath = options.report
      ?? options.resume
      ?? `compromise-response-${settings}.json`;
    const resumeReport = options.resume ? readResponseReport(options.resume) : undefined;
    const report = await runCompromiseResponse({
      connection: exitRpc,
      rpcUrl: globals.rpc,
      programId,
      settings,
      escapeSigner,
      feePayer,
      accountIndices: parseAccountIndices(options.accountIndices),
      resumeReport,
      onReport: (checkpoint) => writeReportAtomic(reportPath, checkpoint),
      submit: (instructions) => submitInstructions({
        rpc,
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
    const { rpc, exitRpc } = createExitRpc(globals.rpc);
    const settings = address(options.settings);
    const pendingTransfer = address(options.pendingTransfer);
    const escapeSigner = await keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? await keypairFromFile(options.feePayer) : escapeSigner;
    const pendingAccount = await exitRpc.getAccountInfo(pendingTransfer);
    if (!pendingAccount) {
      throw new Error(`PendingTransfer not found: ${pendingTransfer}`);
    }
    const pending = decodePendingTransfer(Buffer.from(pendingAccount.data));
    const instruction = buildCancelSendInstruction({
      programId,
      settings,
      smartAccount: address(pending.smartAccount),
      payer: feePayer.address,
      signer: escapeSigner.address,
      pendingTransfer,
      rentDestination: address(pending.rentRefundDestination),
      sourceToken: address(pending.sourceTokenAccount),
      escrowToken: address(pending.escrowTokenAccount),
      mint: address(pending.mint),
      tokenProgram: address(pending.tokenProgram),
      nonce: pending.nonce,
      assetKind: pending.assetKind,
    });
    await sendOrPrintGeneric({
      rpc,
      instruction,
      feePayer,
      signers: feePayer.address === escapeSigner.address ? [feePayer] : [feePayer, escapeSigner],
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
    const { rpc, exitRpc } = createExitRpc(globals.rpc);
    const settings = address(options.settings);
    const pendingOfframp = address(options.pendingOfframp);
    const escapeSigner = await keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? await keypairFromFile(options.feePayer) : escapeSigner;
    const pendingAccount = await exitRpc.getAccountInfo(pendingOfframp);
    if (!pendingAccount) {
      throw new Error(`PendingOfframp not found: ${pendingOfframp}`);
    }
    const pending = decodePendingOfframp(Buffer.from(pendingAccount.data));
    const instruction = buildCancelOfframpInstruction({
      programId,
      settings,
      smartAccount: address(pending.smartAccount),
      payer: feePayer.address,
      signer: escapeSigner.address,
      pendingOfframp,
      rentDestination: address(pending.rentRefundDestination),
      sourceToken: address(pending.sourceTokenAccount),
      escrowToken: address(pending.escrowTokenAccount),
      mint: address(pending.mint),
      tokenProgram: address(pending.tokenProgram),
      nonce: pending.nonce,
      assetKind: pending.assetKind,
    });
    await sendOrPrintGeneric({
      rpc,
      instruction,
      feePayer,
      signers: feePayer.address === escapeSigner.address ? [feePayer] : [feePayer, escapeSigner],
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
    const { rpc, exitRpc } = createExitRpc(globals.rpc);
    const settings = address(options.settings);
    const destination = address(options.destination);
    const escapeSigner = await keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? await keypairFromFile(options.feePayer) : escapeSigner;
    const accountIndex = Number(options.accountIndex);

    const { escapeConfig, config, signers, header } =
      await fetchSettingsAndEscapeConfig(exitRpc, settings, programId);
    warnInvalidEscapeSigners(signers);
    assertEd25519EscapeSigner(signers, escapeSigner.address);
    if (activeDestination(config) !== destination) {
      throw new Error('Provided destination does not match the active escape destination.');
    }
    const [smartAccount, accountBump] = await deriveSmartAccount(settings, accountIndex, programId);
    const instruction = buildExecuteEscapeSolInstruction({
      programId,
      settings,
      escapeConfig,
      smartAccount,
      escapeSigner: escapeSigner.address,
      destination,
      accountIndex,
      accountBump,
      lamports: parseAmount(options.lamports),
      emergencyExitState: header.eeConfigured
        ? await deriveEmergencyExitState(settings, programId)
        : undefined,
    });
    await sendOrPrint({ rpc, instruction, feePayer, escapeSigner, dryRun: options.dryRun });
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
    const globals = program.opts<CliOptions>();
    const programId = programIdFrom(globals);
    const { rpc, exitRpc } = createExitRpc(globals.rpc);
    const settings = address(options.settings);
    const escapeSigner = await keypairFromFile(options.escapeSigner);
    const feePayer = options.feePayer ? await keypairFromFile(options.feePayer) : escapeSigner;
    const accountIndex = Number(options.accountIndex);

    const { escapeConfig, config, signers, header } =
      await fetchSettingsAndEscapeConfig(exitRpc, settings, programId);
    warnInvalidEscapeSigners(signers);
    assertEd25519EscapeSigner(signers, escapeSigner.address);
    const destinationToken = address(options.destinationToken);
    const mint = address(options.mint);
    const tokenProgram = address(options.tokenProgram);
    await assertDestinationTokenMatchesEscapeConfig(
      exitRpc,
      config,
      destinationToken,
      mint,
      tokenProgram,
    );
    const [smartAccount, accountBump] = await deriveSmartAccount(settings, accountIndex, programId);
    const instruction = buildExecuteEscapeTokenInstruction({
      programId,
      settings,
      escapeConfig,
      smartAccount,
      escapeSigner: escapeSigner.address,
      sourceToken: address(options.sourceToken),
      destinationToken,
      mint,
      tokenProgram,
      accountIndex,
      accountBump,
      amount: parseAmount(options.amount),
      emergencyExitState: header.eeConfigured
        ? await deriveEmergencyExitState(settings, programId)
        : undefined,
    });
    await sendOrPrint({ rpc, instruction, feePayer, escapeSigner, dryRun: options.dryRun });
  });

program.parseAsync().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
