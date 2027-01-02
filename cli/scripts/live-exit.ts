/**
 * Surfpool proof for the independence CLI.
 *
 * Creates a smart account with an Ed25519 escape signer, stages a destination
 * with `configure-destination`, funds SOL / USDC / WSOL / a non-canonical token
 * account, and runs `respond` to a fresh address. Every swept classic source
 * must end closed, with its rent included in the SOL sweep.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPair, getAddressEncoder, type Address } from '@solana/kit';
import { createSignerFromKeyPair } from '@solana/kit';
import { keypairFromFile } from '../src/keypair.js';
import { airdrop, rpc, sendTx } from '../../../astrolabe-program-v2/sdk/tests/helpers/common.js';
import { createEd25519SmartAccount } from '../../../astrolabe-program-v2/sdk/tests/helpers/smartAccount.js';
import {
  stripProgramPlaceholderAccounts,
  warpEscapeActivationToPast,
} from '../../../astrolabe-program-v2/sdk/tests/helpers/escape.js';
import { fundTokenAccount } from '../../../astrolabe-program-v2/sdk/tests/helpers/surfpool.js';
import { applyStagedSettingsChanges, settingsChangesPda } from '../../../astrolabe-program-v2/sdk/tests/helpers/settingsChanges.js';
import { getAddSignerAsAuthorityInstruction } from '../../../astrolabe-program-v2/sdk/src/generated/instructions/addSignerAsAuthority.js';
import { patchInstructionData } from '../../../astrolabe-program-v2/sdk/src/instructionPatch.js';
import { withProgramAddress } from '../../../astrolabe-program-v2/sdk/src/programAddress.js';
import {
  LOCALNET_PROGRAM_ID,
  deriveAssociatedTokenAddress,
  deriveEscapeConfig,
  deriveSmartAccount,
} from '../src/lib.js';

const RPC = 'http://127.0.0.1:8899';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' as Address;
const WSOL = 'So11111111111111111111111111111111111111112' as Address;
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' as Address;
const SYSTEM = '11111111111111111111111111111111' as Address;
const HERE = new URL('..', import.meta.url).pathname;

function cli(args: string[]): string {
  const result = spawnSync(
    'npx',
    ['tsx', 'src/index.ts', '--rpc', RPC, '--program-id', LOCALNET_PROGRAM_ID, ...args],
    {
      cwd: HERE,
      encoding: 'utf8',
    },
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status !== 0) {
    throw new Error(`CLI failed (${args[0]}):\n${output}`);
  }
  return result.stdout ?? '';
}

async function writeKeypair(path: string): Promise<Address> {
  const made = spawnSync(
    'solana-keygen',
    ['new', '--no-bip39-passphrase', '--force', '-o', path],
    { encoding: 'utf8' },
  );
  if (made.status !== 0) {
    throw new Error(made.stderr || made.stdout || 'solana-keygen failed');
  }
  return (await keypairFromFile(path)).address;
}

async function addEscapeSigner(settings: Address, escapeSigner: Address): Promise<void> {
  const { loadKeypairSigner } = await import('../../../astrolabe-program-v2/sdk/tests/helpers/common.js');
  const { FEE_PAYER_KEYPAIR_PATH } = await import('../../../astrolabe-program-v2/sdk/tests/helpers/paths.js');
  const admin = await loadKeypairSigner(FEE_PAYER_KEYPAIR_PATH);
  const raw = new Uint8Array(35);
  raw.set(new Uint8Array(getAddressEncoder().encode(escapeSigner)), 1);
  raw[34] = 4;
  const ix = withProgramAddress(getAddSignerAsAuthorityInstruction, {
    settings,
    authority: admin,
    feePayer: admin,
    systemProgram: SYSTEM,
    settingsChanges: await settingsChangesPda(settings),
    keyType: 0,
    signerKey: raw.slice(1, 34),
    permissionsMask: 4,
  });
  const accounts = [...(ix.accounts ?? [])];
  accounts[0] = { ...accounts[0], role: 1 };
  await sendTx([
    stripProgramPlaceholderAccounts(patchInstructionData({ ...ix, accounts }, 10, raw)),
  ], admin);
  await applyStagedSettingsChanges(settings, admin);
}

async function tokenAmount(owner: Address, mint: Address): Promise<bigint> {
  const result = await rpc.getTokenAccountsByOwner(
    owner,
    { mint },
    { encoding: 'jsonParsed' },
  ).send();
  return (result.value ?? []).reduce((sum, entry) => {
    const amount = entry.account.data.parsed.info.tokenAmount.amount as string;
    return sum + BigInt(amount);
  }, 0n);
}

async function lamportsOf(account: Address): Promise<bigint> {
  const info = await rpc.getAccountInfo(account, { encoding: 'base64' }).send();
  return info.value ? info.value.lamports : 0n;
}

async function setRawTokenAccount(owner: Address, mint: Address, amount: bigint): Promise<Address> {
  const signer = await createSignerFromKeyPair(await generateKeyPair());
  const rent = await rpc.getMinimumBalanceForRentExemption(165n).send();
  const data = Buffer.alloc(165);
  data.set(Buffer.from(getAddressEncoder().encode(mint)), 0);
  data.set(Buffer.from(getAddressEncoder().encode(owner)), 32);
  data.writeBigUInt64LE(amount, 64);
  data[108] = 1;
  const response = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'surfnet_setAccount',
      params: [signer.address, {
        lamports: Number(rent),
        owner: TOKEN_PROGRAM,
        data: data.toString('hex'),
        executable: false,
      }],
    }),
  });
  const body = await response.json() as { error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
  return signer.address;
}

async function runEd25519(): Promise<Record<string, string>> {
  const dir = mkdtempSync(join(tmpdir(), 'astrolabe-exit-'));
  const escapePath = join(dir, 'escape.json');
  const destinationPath = join(dir, 'destination.json');
  const escapeSigner = await writeKeypair(escapePath);
  const destination = await writeKeypair(destinationPath);
  await airdrop(escapeSigner, 2);
  const { settingsAddress } = await createEd25519SmartAccount();
  const [smartAccount] = await deriveSmartAccount(settingsAddress, 0, LOCALNET_PROGRAM_ID);
  await addEscapeSigner(settingsAddress, escapeSigner);
  cli([
    'configure-destination',
    '--settings', settingsAddress,
    '--destination', destination,
    '--admin-signer', `${process.env.HOME}/.config/solana/id.json`,
    '--fee-payer', `${process.env.HOME}/.config/solana/id.json`,
  ]);
  const escapeConfig = await deriveEscapeConfig(settingsAddress, LOCALNET_PROGRAM_ID);
  await warpEscapeActivationToPast(escapeConfig);
  await airdrop(smartAccount, 1);
  await fundTokenAccount(smartAccount, USDC, 5_000_000n);
  await fundTokenAccount(smartAccount, WSOL, 2_000_000_000n);
  const sideAccount = await setRawTokenAccount(smartAccount, USDC, 2_000_000n);
  const report = cli([
    'respond',
    '--settings', settingsAddress,
    '--escape-signer', escapePath,
    '--fee-payer', escapePath,
    '--account-indices', '0',
    '--keep-escape-destination', destination,
  ]);
  const usdc = await tokenAmount(destination, USDC);
  const wsol = await tokenAmount(destination, WSOL);
  const sol = await lamportsOf(destination);
  const side = await rpc.getAccountInfo(sideAccount, { encoding: 'base64' }).send();
  const canonical = await deriveAssociatedTokenAddress(smartAccount, USDC, TOKEN_PROGRAM);
  const wsolSource = await deriveAssociatedTokenAddress(smartAccount, WSOL, TOKEN_PROGRAM);
  const sourceAfter = await rpc.getAccountInfo(canonical, { encoding: 'base64' }).send();
  const wsolAfter = await rpc.getAccountInfo(wsolSource, { encoding: 'base64' }).send();
  if (usdc !== 7_000_000n) {
    throw new Error(`Destination USDC ${usdc} != 7000000. CLI output:\n${report}`);
  }
  if (wsol !== 2_000_000_000n) {
    throw new Error(`Destination WSOL ${wsol} != 2000000000. CLI output:\n${report}`);
  }
  if (sol <= 500_000_000n) {
    throw new Error(`Destination received ${sol} lamports; expected the swept SOL.`);
  }
  if (side.value !== null) {
    throw new Error('Non-canonical token account was not closed.');
  }
  if (sourceAfter.value !== null) {
    throw new Error('Canonical USDC account was not closed after the full sweep.');
  }
  if (wsolAfter.value !== null) {
    throw new Error('WSOL account was not closed after the full sweep.');
  }
  return {
    mode: 'ed25519',
    settings: settingsAddress,
    smartAccount,
    destination,
    destinationUsdc: usdc.toString(),
    destinationWsol: wsol.toString(),
    destinationLamports: sol.toString(),
    outcome: 'swept',
  };
}

async function main(): Promise<void> {
  process.env.ASTROLABE_PROGRAM_ID = LOCALNET_PROGRAM_ID;
  console.log(JSON.stringify(await runEd25519(), null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
