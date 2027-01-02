/**
 * Local Surfpool end-to-end run of the desktop app.
 *
 * Phase 1 runs the app's setup: it creates an exit key, prints the backup
 * sheet (to PDF here) and saves the key file. This script then plays
 * Astrolabe's part: it builds a smart account the way
 * cli/scripts/live-exit.ts does and registers the app-made key
 * as its Escape signer (matured destination, a Pending Emergency Exit, SOL +
 * USDC + WSOL + a non-canonical USDC account, exit key left at 0 SOL).
 * Phase 2 opens the account by typing the 12 words and runs every exit
 * action, after someone with the admin key staged three settings changes.
 * Phase 3 refills the account with another exit and another change waiting, and
 * answers the questions "Move everything" then asks. All phases drive the real Electron app (src/e2e.ts) under xvfb;
 * the end state is checked on chain.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateKeyPair, getAddressEncoder, createSignerFromKeyPair, type Address } from '@solana/kit';
import { keypairFromFile } from '../../cli/src/keypair.js';
import { LOCALNET_PROGRAM_ID, deriveEmailExitConfig, deriveEscapeConfig, deriveSmartAccount } from '../../cli/src/lib.js';
import { airdrop, rpc, sendTx, loadKeypairSigner } from '../../../astrolabe-program-v2/sdk/tests/helpers/common.js';
import { FEE_PAYER_KEYPAIR_PATH } from '../../../astrolabe-program-v2/sdk/tests/helpers/paths.js';
import { createEd25519SmartAccount } from '../../../astrolabe-program-v2/sdk/tests/helpers/smartAccount.js';
import { warpEscapeActivationToPast } from '../../../astrolabe-program-v2/sdk/tests/helpers/escape.js';
import { configureDirectTransferEe, commitEeNonce, loadEeContext } from '../../../astrolabe-program-v2/sdk/tests/helpers/ee.js';
import { commitAndVerifyEeLocal, eeStatusOf } from '../../../astrolabe-program-v2/sdk/tests/helpers/eeLocal.js';
import { fundTokenAccount } from '../../../astrolabe-program-v2/sdk/tests/helpers/surfpool.js';
import { applyStagedSettingsChanges, fetchSettingsChanges, settingsChangesPda } from '../../../astrolabe-program-v2/sdk/tests/helpers/settingsChanges.js';
import { getAddSignerAsAuthorityInstruction } from '../../../astrolabe-program-v2/sdk/src/generated/instructions/addSignerAsAuthority.js';
import { getRemoveSignerAsAuthorityInstruction } from '../../../astrolabe-program-v2/sdk/src/generated/instructions/removeSignerAsAuthority.js';
import { patchInstructionData } from '../../../astrolabe-program-v2/sdk/src/instructionPatch.js';
import { withProgramAddress } from '../../../astrolabe-program-v2/sdk/src/programAddress.js';

const RPC = 'http://127.0.0.1:8899';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' as Address;
const WSOL = 'So11111111111111111111111111111111111111112' as Address;
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' as Address;
const HERE = new URL('..', import.meta.url).pathname;
const DIR = join(HERE, 'e2e-output');

function keygen(path: string): void {
  const made = spawnSync('solana-keygen', ['new', '--no-bip39-passphrase', '--force', '-o', path], { encoding: 'utf8' });
  if (made.status !== 0) throw new Error(made.stderr || 'solana-keygen failed');
}

/** Stages a new key. It waits until someone applies it, or the exit key cancels it. */
async function stageAddKey(settings: Address, key: Address, permissions: number, emergencyExitState?: Address): Promise<void> {
  const admin = await loadKeypairSigner(FEE_PAYER_KEYPAIR_PATH);
  const raw = new Uint8Array(35);
  raw.set(new Uint8Array(getAddressEncoder().encode(key)), 1);
  raw[34] = permissions;
  const ix = withProgramAddress(getAddSignerAsAuthorityInstruction, {
    settings, authority: admin, feePayer: admin, systemProgram: '11111111111111111111111111111111' as Address,
    settingsChanges: await settingsChangesPda(settings),
    ...(emergencyExitState ? { emergencyExitState } : {}), // required once an exit is configured
    keyType: 0, signerKey: raw.slice(1, 34), permissionsMask: permissions,
  });
  const accounts = [...(ix.accounts ?? [])];
  accounts[0] = { ...accounts[0], role: 1 };
  // Placeholders stay: the settings-changes account is read by position (index 5).
  await sendTx([patchInstructionData({ ...ix, accounts }, 10, raw)], admin);
}

async function addEscapeSigner(settings: Address, escapeSigner: Address): Promise<void> {
  await stageAddKey(settings, escapeSigner, 4);
  await applyStagedSettingsChanges(settings, await loadKeypairSigner(FEE_PAYER_KEYPAIR_PATH));
}

async function stageRemoveKey(settings: Address, key: Address, emergencyExitState?: Address): Promise<void> {
  const admin = await loadKeypairSigner(FEE_PAYER_KEYPAIR_PATH);
  const identity = new Uint8Array(getAddressEncoder().encode(key));
  const ix = withProgramAddress(getRemoveSignerAsAuthorityInstruction, {
    settings, authority: admin, feePayer: admin, systemProgram: '11111111111111111111111111111111' as Address,
    settingsChanges: await settingsChangesPda(settings),
    ...(emergencyExitState ? { emergencyExitState } : {}), // required once an exit is configured
    identityKey: identity,
  });
  const accounts = [...(ix.accounts ?? [])];
  accounts[0] = { ...accounts[0], role: 1 };
  await sendTx([patchInstructionData({ ...ix, accounts }, 11, identity)], admin);
}

async function someKey(): Promise<Address> {
  return (await createSignerFromKeyPair(await generateKeyPair())).address;
}

async function waitingBits(settings: Address): Promise<number> {
  return ((await fetchSettingsChanges(settings))?.changes ?? []).reduce((bits, { change }) => bits | change, 0);
}

async function setRawTokenAccount(owner: Address, mint: Address, amount: bigint): Promise<Address> {
  const account = await someKey();
  const rent = await rpc.getMinimumBalanceForRentExemption(165n).send();
  const data = Buffer.alloc(165);
  data.set(Buffer.from(getAddressEncoder().encode(mint)), 0);
  data.set(Buffer.from(getAddressEncoder().encode(owner)), 32);
  data.writeBigUInt64LE(amount, 64);
  data[108] = 1;
  await setAccount(account, TOKEN_PROGRAM, data, Number(rent));
  return account;
}

async function setAccount(account: Address, owner: Address, data: Buffer, lamports: number): Promise<void> {
  const response = await fetch(RPC, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'surfnet_setAccount', params: [account, {
      lamports, owner, data: data.toString('hex'), executable: false }] }),
  });
  const body = await response.json() as { error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
}

async function tokenAmount(owner: Address, mint: Address): Promise<bigint> {
  const result = await rpc.getTokenAccountsByOwner(owner, { mint }, { encoding: 'jsonParsed' }).send();
  return (result.value ?? []).reduce((sum, entry) => sum + BigInt(entry.account.data.parsed.info.tokenAmount.amount as string), 0n);
}

async function lamportsOf(account: Address): Promise<bigint> {
  const info = await rpc.getAccountInfo(account, { encoding: 'base64' }).send();
  return info.value ? info.value.lamports : 0n;
}

function runApp(phase: 'setup' | 'exit' | 'questions'): void {
  const electron = join(HERE, 'node_modules/.bin/electron');
  const ran = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x1100x24', electron, '--ozone-platform=x11', join(HERE, 'build/e2e.cjs')], {
    cwd: HERE, env: { ...process.env, E2E_DIR: DIR, E2E_PHASE: phase, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11' }, encoding: 'utf8', timeout: 600_000,
  });
  const result = JSON.parse(readFileSync(join(DIR, 'e2e-result.json'), 'utf8')) as { ok: boolean; log: string[] };
  console.log(`--- app, ${phase} phase\n${result.log.join('\n')}`);
  if (!result.ok) {
    console.log(ran.stdout, ran.stderr);
    throw new Error(`UI run failed in the ${phase} phase`);
  }
}

function listFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

/**
 * Opens the words with solana-keygen at the wallet-app path (key=0/0), as a
 * check independent of this app's own derivation. It only reads a terminal,
 * so it runs under `script` with the answers typed in.
 */
function recoverWithSolanaKeygen(phrase: string, outfile: string): void {
  const answers = `sleep 1; printf '%s\\r' "$PHRASE"; sleep 1; printf '\\r'; sleep 1; printf 'y\\r'; sleep 2`;
  spawnSync('bash', ['-c', `(${answers}) | script -qec "solana-keygen recover 'prompt://?key=0/0' -o '${outfile}' --force" /dev/null`], {
    env: { ...process.env, PHRASE: phrase },
    stdio: 'ignore',
  });
  if (!existsSync(outfile)) throw new Error('solana-keygen did not recover the safe wallet');
}

async function main(): Promise<void> {
  process.env.ASTROLABE_PROGRAM_ID = LOCALNET_PROGRAM_ID;
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  // Phase 1: the app creates the exit key.
  runApp('setup');
  const created = JSON.parse(readFileSync(join(DIR, 'setup-result.json'), 'utf8')) as {
    words: string[];
    address: string;
    walletWords: string[];
    walletAddress: string;
  };
  const escapePath = join(DIR, 'created-exit-key.json');
  const escapeSigner = (await keypairFromFile(escapePath)).address; // the CLI's own loader
  if (escapeSigner !== created.address) throw new Error(`saved key ${escapeSigner} != shown ${created.address}`);
  const sheet = execFileSync('pdftotext', [join(DIR, 'backup-sheet.pdf'), '-'], { encoding: 'utf8' });
  for (const word of created.words) if (!new RegExp(`\\b${word}\\b`).test(sheet)) throw new Error(`backup sheet is missing "${word}"`);
  if (!sheet.replace(/\s/g, '').includes(created.address)) throw new Error('backup sheet is missing the exit key address');
  console.log(`setup: app made exit key ${escapeSigner}; backup sheet has all 12 words`);

  // The paper safe wallet: the sheet has its words, nothing on disk does, and
  // an independent implementation (solana-keygen, the wallet-app path) opens it.
  const walletSheet = execFileSync('pdftotext', [join(DIR, 'safe-wallet-sheet.pdf'), '-'], { encoding: 'utf8' });
  for (const word of created.walletWords) if (!new RegExp(`\\b${word}\\b`).test(walletSheet)) throw new Error(`safe wallet sheet is missing "${word}"`);
  if (!walletSheet.replace(/\s/g, '').includes(created.walletAddress)) throw new Error('safe wallet sheet is missing its address');
  const phrase = created.walletWords.join(' ');
  for (const file of listFiles(DIR)) {
    if (file.endsWith('.pdf') || file.endsWith('setup-result.json')) continue; // test artefacts
    if (readFileSync(file).includes(phrase)) throw new Error(`safe wallet words were written to ${file}`);
  }
  const safeWalletPath = join(DIR, 'safe-wallet-recovered.json');
  recoverWithSolanaKeygen(phrase, safeWalletPath);
  const recovered = (await keypairFromFile(safeWalletPath)).address;
  if (recovered !== created.walletAddress) throw new Error(`solana-keygen opens ${recovered}, app shows ${created.walletAddress}`);
  console.log(`setup: paper safe wallet ${recovered}; solana-keygen opens it from the words`);

  const nextPath = join(DIR, 'next-destination.json');
  keygen(nextPath);
  copyFileSync(FEE_PAYER_KEYPAIR_PATH, join(DIR, 'admin.json'));
  // The money goes to the paper safe wallet.
  const destination = created.walletAddress;
  const newDestination = (await keypairFromFile(nextPath)).address;

  const { settingsAddress } = await createEd25519SmartAccount();
  const [smartAccount] = await deriveSmartAccount(settingsAddress, 0, LOCALNET_PROGRAM_ID);
  await addEscapeSigner(settingsAddress, escapeSigner);
  const configured = spawnSync('npx', ['tsx', 'src/index.ts', '--rpc', RPC, '--program-id', LOCALNET_PROGRAM_ID,
    'configure-destination', '--settings', settingsAddress, '--destination', destination,
    '--admin-signer', FEE_PAYER_KEYPAIR_PATH], { cwd: join(HERE, '../cli'), encoding: 'utf8' });
  if (configured.status !== 0) throw new Error(`configure-destination failed:\n${configured.stdout}${configured.stderr}`);
  await warpEscapeActivationToPast(await deriveEscapeConfig(settingsAddress, LOCALNET_PROGRAM_ID));
  // An Emergency Exit someone started: Pending if this build verifies mock
  // proofs, otherwise just an open request. The app must offer to stop either.
  const admin = await loadKeypairSigner(FEE_PAYER_KEYPAIR_PATH);
  const ee = await loadEeContext(settingsAddress, admin);
  await configureDirectTransferEe(ee);
  // Someone with the admin key removes the exit key and adds two of their own.
  // After the exit setup: that helper applies whatever is staged.
  await stageRemoveKey(settingsAddress, escapeSigner, ee.eeStatePda);
  await stageAddKey(settingsAddress, await someKey(), 3, ee.eeStatePda);
  await stageAddKey(settingsAddress, await someKey(), 1, ee.eeStatePda);
  if (await waitingBits(settingsAddress) !== 7) throw new Error('the three settings changes are not waiting');
  let eeState = 'pending';
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  try {
    await commitAndVerifyEeLocal(ee, nonce);
  } catch (error) {
    eeState = 'request-open';
    console.log(`EE verify unavailable on this build (${error instanceof Error ? error.message.split('\n')[0] : error}); testing an open request`);
    try {
      await commitEeNonce(ee, crypto.getRandomValues(new Uint8Array(32)));
    } catch {
      // The failed verify may already have left the commit in place.
    }
  }
  await airdrop(smartAccount, 1);
  await fundTokenAccount(smartAccount, USDC, 5_000_000n);
  await fundTokenAccount(smartAccount, WSOL, 2_000_000_000n);
  await setRawTokenAccount(smartAccount, USDC, 2_000_000n);
  writeFileSync(join(DIR, 'fixture.json'), JSON.stringify({ settings: settingsAddress, smartAccount, escapeSigner, destination, newDestination, eeState }, null, 2));
  console.log(`fixture: settings ${settingsAddress}, exit key ${escapeSigner} (0 SOL), destination ${destination}`);

  // Phase 2: open by the words and run every exit action.
  runApp('exit');

  const usdc = await tokenAmount(destination, USDC);
  const wsol = await tokenAmount(destination, WSOL);
  const sol = await lamportsOf(destination);
  const left = await tokenAmount(smartAccount, USDC);
  const record = JSON.parse(readFileSync(join(DIR, 'saved-record.json'), 'utf8')) as { outcome: string };
  console.log(JSON.stringify({ destinationUsdc: usdc.toString(), destinationWsol: wsol.toString(), destinationLamports: sol.toString(), smartAccountUsdcLeft: left.toString(), savedRecordOutcome: record.outcome }, null, 2));
  if (usdc !== 7_000_000n) throw new Error(`destination USDC ${usdc} != 7000000`);
  if (wsol !== 2_000_000_000n) throw new Error(`destination WSOL ${wsol} != 2000000000`);
  if (sol <= 900_000_000n) throw new Error(`destination SOL ${sol} too low`);
  if (left !== 0n) throw new Error(`smart account still holds ${left} USDC`);
  if (record.outcome !== 'complete') throw new Error(`saved record outcome ${record.outcome}`);
  // The words on paper spend the money: send 0.1 SOL out with the recovered key.
  const sent = spawnSync('solana', ['transfer', '--url', RPC, '--keypair', safeWalletPath, '--allow-unfunded-recipient',
    (await keypairFromFile(nextPath)).address, '0.1'], { encoding: 'utf8' });
  if (sent.status !== 0) throw new Error(`spending from the paper safe wallet failed:\n${sent.stdout}${sent.stderr}`);
  console.log('paper safe wallet: words recovered with solana-keygen spent 0.1 SOL');

  if (await waitingBits(settingsAddress) !== 0) throw new Error('settings changes are still waiting after the exit key cancelled them');
  // Phase 3: unfreeze with the CLI, then a new exit and a new change arrive.
  const cli = (...args: string[]) => {
    const ran = spawnSync('npx', ['tsx', 'src/index.ts', '--rpc', RPC, '--program-id', LOCALNET_PROGRAM_ID, ...args],
      { cwd: join(HERE, '../cli'), encoding: 'utf8' });
    if (ran.status !== 0) throw new Error(`CLI ${args[0]} failed:\n${ran.stdout}${ran.stderr}`);
    return ran.stdout;
  };
  cli('set-compromise-lock', '--unlock', '--settings', settingsAddress, '--escape-signer', escapePath);
  await stageAddKey(settingsAddress, await someKey(), 3, ee.eeStatePda);
  await stageRemoveKey(settingsAddress, escapeSigner, ee.eeStatePda);
  const shown = JSON.parse(cli('show', '--settings', settingsAddress)) as { settingsChanges: { change: number; kind: string }[] };
  if (shown.settingsChanges.map(({ kind }) => kind).join() !== 'add-signer,remove-signer') throw new Error(`CLI show lists ${JSON.stringify(shown.settingsChanges)}`);
  cli('cancel-settings-changes', '--settings', settingsAddress, '--escape-signer', escapePath, '--changes', '1');
  if (await waitingBits(settingsAddress) !== 2) throw new Error('the CLI did not cancel exactly the change it was given');
  if (eeState === 'pending') await commitAndVerifyEeLocal(ee, crypto.getRandomValues(new Uint8Array(32)));
  else await commitEeNonce(ee, crypto.getRandomValues(new Uint8Array(32)));
  // Exit by email counts as set up once this account exists; a cancel does not read it.
  await setAccount(await deriveEmailExitConfig(settingsAddress, LOCALNET_PROGRAM_ID), LOCALNET_PROGRAM_ID, Buffer.alloc(144), 2_000_000);
  await airdrop(smartAccount, 1);
  const before = await lamportsOf(destination);
  runApp('questions');
  if (await waitingBits(settingsAddress) !== 0) throw new Error('the waiting change survived "No, cancel it"');
  const exitStatus = await eeStatusOf(ee);
  if (exitStatus !== 0) throw new Error(`the Emergency Exit survived "No, stop it" (status ${exitStatus})`);
  if (await lamportsOf(destination) - before < 900_000_000n) throw new Error('the second exit did not move the SOL');
  console.log('questions: exit stopped, change cancelled, SOL moved');
  console.log('E2E PASSED');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  const logs = (error as { context?: { logs?: string[] } })?.context?.logs;
  if (logs) console.error(logs.join('\n'));
  console.error(JSON.stringify((error as { context?: unknown })?.context ?? null, (_k, v) => typeof v === 'bigint' ? v.toString() : v).slice(0, 3000));
  process.exit(1);
});
