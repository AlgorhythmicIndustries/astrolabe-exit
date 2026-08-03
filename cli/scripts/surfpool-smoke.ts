import { readFileSync } from 'node:fs';
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
} from '@solana/web3.js';
import {
  DEFAULT_PROGRAM_ID,
  activeDestination,
  assertEd25519EscapeSigner,
  buildExecuteEscapeSolInstruction,
  deriveEscapeConfig,
  deriveSmartAccount,
  parseEscapeConfig,
  parseSettings,
  warnInvalidEscapeSigners,
} from '../src/lib.js';

const RPC_URL = 'http://127.0.0.1:8899';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is required. Program-v2 test 16 generates fresh random state and does not `
        + 'persist its settings address or escape keypair; export the fixture from that run first.',
    );
  }
  return value;
}

function keypairFromFile(path: string): Keypair {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(
      `Unable to read Surfpool escape signer keypair at ${path}: `
        + `${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(raw)) {
    throw new Error(`Surfpool escape signer keypair at ${path} is not a JSON byte array.`);
  }
  return Keypair.fromSecretKey(Uint8Array.from(raw as number[]));
}

async function main(): Promise<void> {
  if (process.env.ASTROLABE_RUN_SURFPOOL_SMOKE !== '1') {
    throw new Error(
      'Live smoke is disabled. Run `npm run test:surfpool` to opt in explicitly.',
    );
  }

  const settings = new PublicKey(requiredEnv('ASTROLABE_SURFPOOL_SETTINGS'));
  const mode = process.env.ASTROLABE_SURFPOOL_MODE ?? 'inspect';
  if (mode !== 'inspect' && mode !== 'simulate') {
    throw new Error('ASTROLABE_SURFPOOL_MODE must be "inspect" or "simulate".');
  }

  const connection = new Connection(RPC_URL, 'confirmed');
  try {
    await connection.getVersion();
  } catch (error) {
    throw new Error(
      `Surfpool is not reachable at ${RPC_URL}: `
        + `${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const escapeConfig = deriveEscapeConfig(settings, DEFAULT_PROGRAM_ID);
  const [settingsAccount, escapeConfigAccount] = await Promise.all([
    connection.getAccountInfo(settings),
    connection.getAccountInfo(escapeConfig),
  ]);
  if (!settingsAccount) {
    throw new Error(
      `Settings fixture ${settings.toBase58()} is absent on ${RPC_URL}. `
        + 'Run program-v2 test 16 in the current Surfpool session or provide its current fixture.',
    );
  }
  if (!escapeConfigAccount) {
    throw new Error(
      `EscapeConfig fixture ${escapeConfig.toBase58()} is absent on ${RPC_URL}. `
        + 'Program-v2 test 16 must configure and activate an escape destination first.',
    );
  }

  const signers = parseSettings(Buffer.from(settingsAccount.data));
  const config = parseEscapeConfig(Buffer.from(escapeConfigAccount.data));
  warnInvalidEscapeSigners(signers);
  const destination = activeDestination(config);
  console.log(JSON.stringify({
    rpc: RPC_URL,
    mode,
    settings: settings.toBase58(),
    escapeConfig: escapeConfig.toBase58(),
    activeDestination: destination.toBase58(),
    pendingDestination: config.pendingDestination?.toBase58() ?? null,
    pendingActivationTs: config.pendingActivationTs.toString(),
    signers,
  }, null, 2));

  if (mode === 'inspect') {
    console.log('Surfpool inspect smoke passed; no transaction was simulated or submitted.');
    return;
  }

  const signerPath = requiredEnv('ASTROLABE_SURFPOOL_ESCAPE_SIGNER');
  const escapeSigner = keypairFromFile(signerPath);
  assertEd25519EscapeSigner(signers, escapeSigner.publicKey);
  const accountIndex = Number(process.env.ASTROLABE_SURFPOOL_ACCOUNT_INDEX ?? '0');
  const [smartAccount, accountBump] = deriveSmartAccount(
    settings,
    accountIndex,
    DEFAULT_PROGRAM_ID,
  );
  if (!await connection.getAccountInfo(smartAccount)) {
    throw new Error(
      `Smart-account fixture ${smartAccount.toBase58()} is absent on ${RPC_URL}.`,
    );
  }

  const instruction = buildExecuteEscapeSolInstruction({
    programId: DEFAULT_PROGRAM_ID,
    settings,
    escapeConfig,
    smartAccount,
    escapeSigner: escapeSigner.publicKey,
    destination,
    accountIndex,
    accountBump,
    lamports: 0n,
  });
  const transaction = new Transaction().add(instruction);
  transaction.feePayer = escapeSigner.publicKey;
  transaction.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  transaction.sign(escapeSigner);
  const result = await connection.simulateTransaction(transaction);
  if (result.value.err) {
    throw new Error(
      `Surfpool ExecuteEscapeSol simulation failed: ${JSON.stringify(result.value.err)}\n`
        + (result.value.logs ?? []).join('\n'),
    );
  }
  console.log('Surfpool ExecuteEscapeSol simulation passed; state was not modified.');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
