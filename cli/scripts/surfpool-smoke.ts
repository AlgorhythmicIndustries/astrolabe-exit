import {
  address,
  getBase64EncodedWireTransaction,
} from '@solana/kit';
import { keypairFromFile } from '../src/keypair.js';
import {
  LOCALNET_PROGRAM_ID,
  activeDestination,
  assertEd25519EscapeSigner,
  buildExecuteEscapeSolInstruction,
  deriveEscapeConfig,
  deriveSmartAccount,
  parseEscapeConfig,
  parseSettings,
  warnInvalidEscapeSigners,
} from '../src/lib.js';
import { createExitRpc, signInstructions } from '../src/rpc.js';

const RPC_URL = 'http://127.0.0.1:8899';
const PROGRAM_ID = process.env.ASTROLABE_PROGRAM_ID
  ? address(process.env.ASTROLABE_PROGRAM_ID)
  : LOCALNET_PROGRAM_ID;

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

async function main(): Promise<void> {
  if (process.env.ASTROLABE_RUN_SURFPOOL_SMOKE !== '1') {
    throw new Error(
      'Live smoke is disabled. Run `npm run test:surfpool` to opt in explicitly.',
    );
  }

  const settings = address(requiredEnv('ASTROLABE_SURFPOOL_SETTINGS'));
  const mode = process.env.ASTROLABE_SURFPOOL_MODE ?? 'inspect';
  if (mode !== 'inspect' && mode !== 'simulate') {
    throw new Error('ASTROLABE_SURFPOOL_MODE must be "inspect" or "simulate".');
  }

  const { rpc, exitRpc } = createExitRpc(RPC_URL);
  try {
    await rpc.getVersion().send();
  } catch (error) {
    throw new Error(
      `Surfpool is not reachable at ${RPC_URL}: `
        + `${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const escapeConfig = await deriveEscapeConfig(settings, PROGRAM_ID);
  const [settingsAccount, escapeConfigAccount] = await Promise.all([
    exitRpc.getAccountInfo(settings),
    exitRpc.getAccountInfo(escapeConfig),
  ]);
  if (!settingsAccount) {
    throw new Error(
      `Settings fixture ${settings} is absent on ${RPC_URL}. `
        + 'Run program-v2 test 16 in the current Surfpool session or provide its current fixture.',
    );
  }
  if (!escapeConfigAccount) {
    throw new Error(
      `EscapeConfig fixture ${escapeConfig} is absent on ${RPC_URL}. `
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
    settings,
    escapeConfig,
    activeDestination: destination,
    pendingDestination: config.pendingDestination ?? null,
    pendingActivationTs: config.pendingActivationTs.toString(),
    signers,
  }, null, 2));

  if (mode === 'inspect') {
    console.log('Surfpool inspect smoke passed; no transaction was simulated or submitted.');
    return;
  }

  const signerPath = requiredEnv('ASTROLABE_SURFPOOL_ESCAPE_SIGNER');
  const escapeSigner = await keypairFromFile(signerPath);
  assertEd25519EscapeSigner(signers, escapeSigner.address);
  const accountIndex = Number(process.env.ASTROLABE_SURFPOOL_ACCOUNT_INDEX ?? '0');
  const [smartAccount, accountBump] = await deriveSmartAccount(
    settings,
    accountIndex,
    PROGRAM_ID,
  );
  if (!await exitRpc.getAccountInfo(smartAccount)) {
    throw new Error(
      `Smart-account fixture ${smartAccount} is absent on ${RPC_URL}.`,
    );
  }

  const instruction = buildExecuteEscapeSolInstruction({
    programId: PROGRAM_ID,
    settings,
    escapeConfig,
    smartAccount,
    escapeSigner: escapeSigner.address,
    destination,
    accountIndex,
    accountBump,
    lamports: 0n,
  });
  const { signed } = await signInstructions({
    rpc,
    instructions: [instruction],
    feePayer: escapeSigner,
    signers: [escapeSigner],
  });
  const result = await rpc.simulateTransaction(getBase64EncodedWireTransaction(signed), {
    encoding: 'base64',
  }).send();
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
