/**
 * Chain work for the desktop app. Everything that builds or signs an
 * instruction comes from astrolabe-exit-cli's library; this file only finds
 * the account, summarises it for people, and sequences the CLI's own calls.
 */
import {
  address,
  createKeyPairSignerFromBytes,
  getBase58Encoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
  type Rpc,
  type SolanaRpcApi,
} from '@solana/kit';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { isMlDsaKeyFile, mlDsaSignerFromKeyFile, mlDsaStatus, type ExitSigner, type MlDsaStatus } from '../../cli/src/mlDsa.js';
import {
  DEFAULT_PROGRAM_ID,
  LOCALNET_PROGRAM_ID,
  SETTINGS_HEADER_LEN,
  SETTINGS_SIGNER_LEN,
  TOKEN_PROGRAM_ID,
  PHOENIX_PROGRAM_ID,
  WRAPPED_SOL_MINT,
  activeDestination,
  addressBytes,
  addressFromBytes,
  buildCancelEmergencyExitInstruction,
  buildCancelEscapeDestinationInstruction,
  buildCancelSettingsChangesInstruction,
  emergencyExitCancelDeadline,
  fetchEmergencyExit,
  planEmergencyExitCancel,
  buildCancelPendingInstruction,
  buildConfigureEscapeDestinationInstruction,
  buildExecuteEscapeSolInstruction,
  buildExecuteEscapeTokenInstruction,
  buildSetCompromiseLockInstruction,
  decodePendingOfframp,
  decodePendingTransfer,
  deriveAssociatedTokenAddress,
  deriveEmergencyExitState,
  deriveEscapeConfig,
  deriveSmartAccount,
  parseAmount,
  discoverKaminoObligations,
  discoverKaminoVaultFarms,
  enumeratePendingActivity,
  fetchOptionalEscapeConfig,
  fetchSettings,
  fetchSettingsChanges,
  isOvertaken,
  stillWaiting,
  parseEscapeConfig,
  parseSettings,
  type EscapeConfig,
  type PendingCancelKind,
  type PendingOfframpSummary,
  type PendingSendSummary,
  type SettingsChangeId,
} from '../../cli/src/lib.js';
import {
  TOKEN_2022_PROGRAM_ID,
  runCompromiseResponse,
  type CompromiseResponseReport,
  type EscapeDestinationDecision,
} from '../../cli/src/response.js';
import { createAtaIdempotent } from '../../cli/src/responseTypes.js';
import {
  createExitRpc,
  sendAndConfirmInstructions,
  signInstructions,
  type ExitRpc,
} from '../../cli/src/rpc.js';

export { DEFAULT_PROGRAM_ID, LOCALNET_PROGRAM_ID };
export type { CompromiseResponseReport };

export type Network = { rpcUrl: string; programId: string };
export const MAINNET: Network = {
  rpcUrl: 'https://api.mainnet-beta.solana.com',
  programId: DEFAULT_PROGRAM_ID,
};
export const LOCAL: Network = { rpcUrl: 'http://127.0.0.1:8899', programId: LOCALNET_PROGRAM_ID };

/** Signer slots probed when looking for the Settings account that lists the key. */
const SIGNER_SLOTS_PROBED = 16;
/** Sub-accounts checked for money. `respond` adds any index pending activity reveals. */
const ACCOUNT_INDICES_PROBED = 4;
/** Lamports per transaction, with headroom for a priority fee. */
const FEE_PER_TX = 10_000n;

const KNOWN_TOKENS: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'PYUSD',
  '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH': 'USDG',
  So11111111111111111111111111111111111111112: 'SOL (wrapped)',
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 'JitoSOL',
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 'mSOL',
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 'JUP',
};

// ---------------------------------------------------------------- key files

export type LoadedKey = {
  signer: ExitSigner;
  /** An exit kit can name its account and network, so nothing else is asked for. */
  hints: { settings?: Address; network?: Network };
};

/**
 * Accepts a Solana CLI keypair (JSON byte array), an exit kit
 * (`{ secretKey, settings?, rpcUrl?, programId? }`), or a base58 secret key
 * as exported by wallet apps. An ML-DSA-44 key file only if `network` accepts
 * such keys, or does not answer: a failed check must not block an exit.
 */
export async function loadKeyFile(path: string, network: Network): Promise<LoadedKey> {
  const text = readFileSync(path, 'utf8').trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  if (isMlDsaKeyFile(parsed)) {
    const status = await networkMlDsaStatus(network);
    if (status === 'inactive') {
      throw new UserError('key-not-active', 'Solana has not turned on this kind of exit key yet. If you have another exit key, open that one.');
    }
    if (status === 'unsupported') {
      throw new UserError('key-too-new', 'This copy of the app cannot use this kind of exit key. Get the newest copy, and check it in Astrolabe Settings before you open it.');
    }
    return { signer: await mlDsaSignerFromKeyFile(parsed), hints: {} };
  }
  let bytes: Uint8Array;
  const hints: LoadedKey['hints'] = {};
  if (Array.isArray(parsed)) {
    bytes = Uint8Array.from(parsed as number[]);
  } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { secretKey?: unknown }).secretKey)) {
    const kit = parsed as { secretKey: number[]; settings?: string; rpcUrl?: string; programId?: string };
    bytes = Uint8Array.from(kit.secretKey);
    if (kit.settings) hints.settings = address(kit.settings);
    if (kit.rpcUrl || kit.programId) {
      hints.network = {
        rpcUrl: kit.rpcUrl ?? MAINNET.rpcUrl,
        programId: kit.programId ?? MAINNET.programId,
      };
    }
  } else if (typeof parsed === 'string' && /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(parsed)) {
    bytes = new Uint8Array(getBase58Encoder().encode(parsed));
  } else {
    throw new UserError('not-a-key', 'This file is not an exit key.');
  }
  if (bytes.length !== 64) throw new UserError('not-a-key', 'This file is not an exit key.');
  try {
    return { signer: await createKeyPairSignerFromBytes(bytes), hints };
  } catch {
    throw new UserError('not-a-key', 'This file is not an exit key.');
  }
}

const ML_DSA_CHECK_MS = 5_000;

/** `unknown` if the network does not answer in time. */
export async function networkMlDsaStatus(network: Network, gates?: readonly Address[]): Promise<MlDsaStatus | 'unknown'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      mlDsaStatus(createExitRpc(network.rpcUrl).exitRpc, gates),
      new Promise<'unknown'>((resolve) => { timer = setTimeout(() => resolve('unknown'), ML_DSA_CHECK_MS); }),
    ]);
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

/** An error whose message is written for the person using the app. */
export class UserError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

// ---------------------------------------------------------------- session

export type Session = {
  network: Network;
  programId: Address;
  rpc: Rpc<SolanaRpcApi>;
  exitRpc: ExitRpc;
  escapeSigner: ExitSigner;
  feePayer: ExitSigner;
  settings: Address;
  accountIndices: number[];
};

export function signersOf(session: Session): ExitSigner[] {
  return session.feePayer.address === session.escapeSigner.address
    ? [session.feePayer]
    : [session.feePayer, session.escapeSigner];
}

export function connect(network: Network) {
  const { rpc, exitRpc } = createExitRpc(network.rpcUrl);
  // Every read the CLI library makes goes through this adapter, so retrying
  // here covers the orchestrator's reads too. Sends are not retried.
  const retrying: ExitRpc = {
    getAccountInfo: (...args) => withRetry(() => exitRpc.getAccountInfo(...args)),
    getProgramAccounts: (...args) => withRetry(() => exitRpc.getProgramAccounts(...args)),
    getTokenAccountsByOwner: (...args) => withRetry(() => exitRpc.getTokenAccountsByOwner(...args)),
    getMinimumBalanceForRentExemption: (...args) => withRetry(() => exitRpc.getMinimumBalanceForRentExemption(...args)),
  };
  return { rpc, exitRpc: retrying, programId: address(network.programId) };
}

export type AccountMatch = { settings: Address; canEscape: boolean; ed25519: boolean };

/**
 * Finds every Settings account that lists this key. Signer entries sit at
 * fixed 35-byte strides after the header, so one memcmp per slot finds the
 * key wherever it was registered.
 */
export async function findAccounts(
  exitRpc: ExitRpc,
  programId: Address,
  key: Address,
): Promise<AccountMatch[]> {
  // One slot at a time: RPC providers (and Surfpool's mainnet fork) reject
  // bursts of getProgramAccounts, and a rejected slot must not read as "absent".
  const matches = new Map<string, AccountMatch>();
  let unchecked = 0;
  for (let slot = 0; slot < SIGNER_SLOTS_PROBED; slot += 1) {
    let found;
    try {
      found = await exitRpc.getProgramAccounts(programId, {
        filters: [
          { memcmp: { offset: 0, bytes: '3' } }, // discriminator 2 in base58
          { memcmp: { offset: SETTINGS_HEADER_LEN + 4 + slot * SETTINGS_SIGNER_LEN + 1, bytes: key } },
        ],
      });
    } catch {
      unchecked += 1;
      continue;
    }
    for (const { pubkey, account } of found) {
      let signers;
      try {
        signers = parseSettings(Buffer.from(account.data));
      } catch {
        continue;
      }
      const entry = signers.find((signer) => signer.identity === key);
      if (!entry) continue;
      matches.set(pubkey, { settings: pubkey, canEscape: entry.canEscape, ed25519: entry.keyType === 'ed25519' });
    }
    // Keys are almost always on one account: stop at the first usable match.
    if ([...matches.values()].some((match) => match.canEscape && match.ed25519)) break;
  }
  if (matches.size === 0 && unchecked > 0) {
    throw new UserError('search-failed', 'The network did not answer our search for your account. Try again in a minute, or enter your account address.');
  }
  return [...matches.values()];
}

/** Retries read calls that public RPC endpoints refuse under load. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 6): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
  throw lastError;
}

async function discoverIndices(exitRpc: ExitRpc, settings: Address, programId: Address): Promise<number[]> {
  const found = [0];
  for (let index = 1; index < ACCOUNT_INDICES_PROBED; index += 1) {
    const [smartAccount] = await deriveSmartAccount(settings, index, programId);
    const [info, classic, t22] = await Promise.all([
      exitRpc.getAccountInfo(smartAccount),
      exitRpc.getTokenAccountsByOwner(smartAccount, { programId: TOKEN_PROGRAM_ID }),
      exitRpc.getTokenAccountsByOwner(smartAccount, { programId: TOKEN_2022_PROGRAM_ID }),
    ]);
    if (info || classic.length || t22.length) found.push(index);
  }
  return found;
}

export async function openSession(params: {
  network: Network;
  escapeSigner: ExitSigner;
  settings: Address;
  feePayer?: ExitSigner;
}): Promise<Session> {
  const { rpc, exitRpc, programId } = connect(params.network);
  return {
    network: params.network,
    programId,
    rpc,
    exitRpc,
    escapeSigner: params.escapeSigner,
    feePayer: params.feePayer ?? params.escapeSigner,
    settings: params.settings,
    accountIndices: await discoverIndices(exitRpc, params.settings, programId),
  };
}

// ---------------------------------------------------------------- overview

export type TokenHolding = {
  accountIndex: number;
  account: string;
  mint: string;
  label: string;
  rawAmount: string;
  decimals: number;
  tokenProgram: string;
  frozen: boolean;
  destinationAtaExists: boolean | null;
};

/** A settings change waiting out its 72 hours, for the window to describe. */
export type WaitingChange = {
  change: number;
  /** Unix seconds, as text: with `change` it names exactly this change. */
  readyAt: string;
  takesEffectAt: string;
  ready: boolean;
  /** New exit settings that an exit has overtaken: they do not apply by themselves. */
  overtaken: boolean;
  kind: 'add-signer' | 'remove-signer' | 'signer-policy' | 'exit-settings';
  keyType?: string;
  address?: string;
  /** True when it adds or removes the exit key that is open now. */
  thisKey?: boolean;
  exitKey?: boolean;
  fullAccess?: boolean;
  policy?: number;
};

type AmountLabel = { label: string; decimals: number };

export type Overview = {
  network: Network;
  isLocal: boolean;
  settings: string;
  escapeSigner: string;
  feePayer: string;
  feePayerLamports: string;
  estimatedFeeLamports: string;
  compromiseLocked: boolean;
  destination: {
    active: string | null;
    stored: string | null;
    pending: string | null;
    pendingActivatesAt: string | null;
    pendingMatured: boolean;
  };
  accounts: { index: number; smartAccount: string; spendableLamports: string }[];
  tokens: TokenHolding[];
  pending: {
    sends: (PendingSendSummary & AmountLabel)[];
    offramps: (PendingOfframpSummary & AmountLabel)[];
    errors: number;
    /** True when the network did not answer the check for waiting transfers. */
    unknown: boolean;
  };
  stranded: string[];
  hasAnythingToMove: boolean;
  /** Changes to keys, the signer policy and the Emergency Exit that have not applied yet. */
  settingsChanges: {
    items: WaitingChange[];
    /** True when they could not be read, so the window must not claim there are none. */
    unknown: boolean;
  };
  /** The app-side Emergency Exit (email recovery), which this key can stop while it waits. */
  emergencyExit: {
    status: 'inactive' | 'pending' | 'active' | 'completed';
    startedAt: string | null;
    cancelDeadline: string | null;
    requestOpen: boolean;
    requestedAt: string | null;
    /** Sweeps are refused once the exit is executing (Active, or Pending past its timelock). */
    blocksSweeps: boolean;
    cancellable: boolean;
    /** Exit by email is set up and nothing else is open: a cancel ends any emailed code. */
    emailCodes: boolean;
  } | null;
};

async function mintDecimals(exitRpc: ExitRpc, mint: Address, cache: Map<string, number>): Promise<number> {
  const cached = cache.get(mint);
  if (cached !== undefined) return cached;
  const info = await exitRpc.getAccountInfo(mint);
  const decimals = info && info.data.length > 44 ? info.data[44] : 0;
  cache.set(mint, decimals);
  return decimals;
}

function shortAddress(value: string): string {
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function isLocalNetwork(network: Network): boolean {
  return /127\.0\.0\.1|localhost|0\.0\.0\.0/.test(network.rpcUrl);
}

export async function overview(session: Session): Promise<Overview> {
  const { exitRpc, programId, settings } = session;
  const [{ header, signers }, { config }, pendingOrNull, payerInfo, exit, changesOrNull] = await Promise.all([
    fetchSettings(exitRpc, settings),
    fetchOptionalEscapeConfig(exitRpc, settings, programId),
    // A failed check must not hide the account: the exit re-checks before acting.
    enumeratePendingActivity(exitRpc, programId, settings).catch(() => null),
    exitRpc.getAccountInfo(session.feePayer.address),
    fetchEmergencyExit(exitRpc, settings, programId),
    fetchSettingsChanges(exitRpc, settings, programId).catch(() => null),
  ]);
  const now = BigInt(Math.floor(Date.now() / 1000));
  let active: Address | null = null;
  if (config) {
    try {
      active = activeDestination(config, now);
    } catch {
      active = null;
    }
  }
  const pendingUnknown = pendingOrNull === null;
  const pending = pendingOrNull ?? { sends: [], offramps: [], errors: [] };
  const pendingIndices = [
    ...pending.sends.map(({ summary }) => summary.accountIndex),
    ...pending.offramps.map(({ summary }) => summary.accountIndex),
  ];
  const indices = [...new Set([...session.accountIndices, ...pendingIndices])].sort((a, b) => a - b);
  session.accountIndices = indices;

  const rentFloor = BigInt(await exitRpc.getMinimumBalanceForRentExemption(0));
  const decimals = new Map<string, number>();
  const accounts: Overview['accounts'] = [];
  const tokens: TokenHolding[] = [];
  const stranded: string[] = [];
  for (const index of indices) {
    const [smartAccount] = await deriveSmartAccount(settings, index, programId);
    const info = await exitRpc.getAccountInfo(smartAccount);
    const lamports = info ? BigInt(info.lamports) : 0n;
    accounts.push({
      index,
      smartAccount,
      spendableLamports: (lamports > rentFloor ? lamports - rentFloor : 0n).toString(),
    });
    for (const tokenProgram of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
      for (const entry of await exitRpc.getTokenAccountsByOwner(smartAccount, { programId: tokenProgram })) {
        const data = Buffer.from(entry.account.data);
        if (data.length < 109) continue;
        const mint = addressFromBytes(data.subarray(0, 32));
        const amount = data.readBigUInt64LE(64);
        if (amount === 0n) continue;
        let destinationAtaExists: boolean | null = null;
        if (active) {
          const ata = await deriveAssociatedTokenAddress(active, mint, tokenProgram);
          destinationAtaExists = (await exitRpc.getAccountInfo(ata)) !== null;
        }
        tokens.push({
          accountIndex: index,
          account: entry.pubkey,
          mint,
          label: KNOWN_TOKENS[mint] ?? `Token ${shortAddress(mint)}`,
          rawAmount: amount.toString(),
          decimals: await mintDecimals(exitRpc, mint, decimals),
          tokenProgram,
          frozen: data[108] === 2,
          destinationAtaExists,
        });
      }
    }
    const [phoenixTrader] = await getProgramDerivedAddress({
      programAddress: PHOENIX_PROGRAM_ID,
      seeds: [new Uint8Array(Buffer.from('trader')), addressBytes(smartAccount), new Uint8Array([0, 0])],
    });
    const [phoenix, kaminoObligations, kaminoVaultFarms] = await Promise.all([
      exitRpc.getAccountInfo(phoenixTrader),
      discoverKaminoObligations(exitRpc, smartAccount),
      discoverKaminoVaultFarms(exitRpc, smartAccount),
    ]);
    if (phoenix) stranded.push('An open Phoenix trading account');
    for (const obligation of kaminoObligations) stranded.push(`A Kamino loan or deposit (${obligation.marketName})`);
    for (const farm of kaminoVaultFarms) stranded.push(`Kamino Earn savings (${farm.vaultName})`);
  }

  // Lock + one tx per pending cancel, per token, per SOL sweep, plus rent for
  // destination token accounts that do not exist yet (the fee payer funds them).
  const txCount = 1n + BigInt(pending.sends.length + pending.offramps.length)
    + BigInt(tokens.length) + BigInt(accounts.length) + 1n
    // Stopping an Emergency Exit and cancelling settings changes, if the person asks for it.
    + (exit.state ? 1n : 0n) + (changesOrNull?.changes.length ? 1n : 0n);
  let ataRent = 0n;
  const ataRentEach = BigInt(await exitRpc.getMinimumBalanceForRentExemption(170));
  for (const token of tokens) if (token.destinationAtaExists === false) ataRent += ataRentEach;

  const withLabel = async <T extends { assetKind: 'sol' | 'token'; mint: string }>(summary: T) =>
    summary.assetKind === 'sol'
      ? { ...summary, label: 'SOL', decimals: 9 }
      : {
          ...summary,
          label: KNOWN_TOKENS[summary.mint] ?? `Token ${shortAddress(summary.mint)}`,
          decimals: await mintDecimals(exitRpc, address(summary.mint), decimals),
        };
  let emergencyExit: Overview['emergencyExit'] = null;
  if (exit.state) {
    const deadline = emergencyExitCancelDeadline(exit.state);
    let cancellable = false;
    try {
      planEmergencyExitCancel({
        signers,
        signer: session.escapeSigner.address,
        compromiseLocked: header.compromiseLocked,
        state: exit.state,
        request: exit.request,
        nowUnixSeconds: now,
      });
      cancellable = true;
    } catch {
      cancellable = false;
    }
    emergencyExit = {
      status: exit.state.status,
      startedAt: exit.state.timelockStart > 0n ? new Date(Number(exit.state.timelockStart) * 1000).toISOString() : null,
      cancelDeadline: deadline === null ? null : new Date(Number(deadline) * 1000).toISOString(),
      requestOpen: exit.request !== null,
      requestedAt: exit.request ? new Date(Number(exit.request.createdAt) * 1000).toISOString() : null,
      blocksSweeps: exit.state.status === 'active'
        || (exit.state.status === 'pending' && deadline !== null && now >= deadline),
      cancellable,
      emailCodes: exit.emailExitSetUp && exit.request === null
        && (exit.state.status === 'inactive' || exit.state.status === 'completed'),
    };
  }
  const settingsChanges: WaitingChange[] = (changesOrNull?.changes ?? []).map((change) => ({
    change: change.change,
    readyAt: change.readyAt.toString(),
    takesEffectAt: new Date(Number(change.readyAt) * 1000).toISOString(),
    ready: change.readyAt <= now,
    overtaken: isOvertaken(change, exit.state),
    kind: change.kind,
    ...(change.kind === 'add-signer' || change.kind === 'remove-signer' ? {
      keyType: change.keyType,
      address: change.identity,
      thisKey: change.identity === session.escapeSigner.address,
      exitKey: change.permissionsMask === 4,
      fullAccess: (change.permissionsMask & 2) !== 0,
    } : {}),
    ...(change.kind === 'signer-policy' ? { policy: change.policy } : {}),
    ...(change.kind === 'exit-settings' ? { address: change.recoveryAddress } : {}),
  }));
  const hasSol = accounts.some((account) => BigInt(account.spendableLamports) > 0n);
  return {
    network: session.network,
    isLocal: isLocalNetwork(session.network),
    settings,
    escapeSigner: session.escapeSigner.address,
    feePayer: session.feePayer.address,
    feePayerLamports: payerInfo ? String(payerInfo.lamports) : '0',
    estimatedFeeLamports: (txCount * FEE_PER_TX + ataRent).toString(),
    compromiseLocked: header.compromiseLocked,
    destination: {
      active,
      stored: config?.destination ?? null,
      pending: config?.pendingDestination ?? null,
      pendingActivatesAt: config?.pendingDestination
        ? new Date(Number(config.pendingActivationTs) * 1000).toISOString()
        : null,
      pendingMatured: Boolean(config?.pendingDestination && config.pendingActivationTs <= now),
    },
    accounts,
    tokens,
    pending: {
      sends: await Promise.all(pending.sends.map(({ summary }) => withLabel(summary))),
      offramps: await Promise.all(pending.offramps.map(({ summary }) => withLabel(summary))),
      errors: pending.errors.length,
      unknown: pendingUnknown,
    },
    stranded,
    hasAnythingToMove: hasSol || tokens.some((token) => !token.frozen),
    settingsChanges: { items: settingsChanges, unknown: changesOrNull === null },
    emergencyExit,
  };
}

// ---------------------------------------------------------------- actions

/** A sent transaction's signature, or the signed transaction when only prepared. */
export type ActionResult = { signature?: string; preparedTransaction?: string };

async function sendOrPrepare(
  session: Session,
  instructions: Instruction[],
  prepareOnly: boolean,
  extraSigners: ExitSigner[] = [],
): Promise<ActionResult> {
  const signers = [...signersOf(session)];
  for (const signer of extraSigners) {
    if (!signers.some((existing) => existing.address === signer.address)) signers.push(signer);
  }
  const request = { rpc: session.rpc, instructions, feePayer: session.feePayer, signers };
  if (prepareOnly) {
    return { preparedTransaction: (await signInstructions(request)).wire };
  }
  return { signature: await sendAndConfirmInstructions(request) };
}

export async function setLock(session: Session, locked: boolean, prepareOnly = false): Promise<ActionResult> {
  return sendOrPrepare(session, [buildSetCompromiseLockInstruction({
    programId: session.programId,
    settings: session.settings,
    escapeSigner: session.escapeSigner.address,
    locked,
  })], prepareOnly);
}

/** Names changes the person saw, so one staged since then is never touched. */
export type SeenChange = { change: number; readyAt: string };

function changeIds(seen: SeenChange[]): SettingsChangeId[] {
  return seen.map(({ change, readyAt }) => ({ change, readyAt: BigInt(readyAt) }));
}

async function cancelChangesInstruction(session: Session, seen: SeenChange[]): Promise<Instruction> {
  const waiting = await fetchSettingsChanges(session.exitRpc, session.settings, session.programId);
  const bits = stillWaiting(waiting.changes, changeIds(seen));
  if (!waiting.rentPayer || bits === 0) {
    throw new UserError('change-gone', 'This change is no longer waiting. It was cancelled, or it already took effect. Check again to see your account now.');
  }
  return buildCancelSettingsChangesInstruction({
    programId: session.programId,
    settings: session.settings,
    settingsChanges: waiting.address,
    escapeSigner: session.escapeSigner.address,
    feePayer: session.feePayer.address,
    rentPayer: waiting.rentPayer,
    bits,
  });
}

/** Cancels waiting settings changes. Works while frozen and during an Emergency Exit. */
export async function cancelSettingsChanges(
  session: Session,
  seen: SeenChange[],
  prepareOnly = false,
): Promise<ActionResult> {
  return sendOrPrepare(session, [await cancelChangesInstruction(session, seen)], prepareOnly);
}

/**
 * Cancels what the person did not ask for and unfreezes, in one transaction:
 * once the account is unfrozen, a change past its 72 hours can apply at once.
 */
export async function cancelAndUnfreeze(
  session: Session,
  params: { changes: SeenChange[]; pendingDestination: string | null },
  prepareOnly = false,
): Promise<ActionResult> {
  const instructions: Instruction[] = [];
  if (params.changes.length) instructions.push(await cancelChangesInstruction(session, params.changes));
  if (params.pendingDestination) {
    const { escapeConfig, config } = await fetchOptionalEscapeConfig(session.exitRpc, session.settings, session.programId);
    if (config?.pendingDestination !== params.pendingDestination) {
      throw new UserError('destination-changed', 'The waiting safe-wallet change is no longer there. Refresh to see the current state.');
    }
    instructions.push(buildCancelEscapeDestinationInstruction({
      programId: session.programId,
      settings: session.settings,
      escapeConfig,
      escapeSigner: session.escapeSigner.address,
    }));
  }
  instructions.push(buildSetCompromiseLockInstruction({
    programId: session.programId,
    settings: session.settings,
    escapeSigner: session.escapeSigner.address,
    locked: false,
  }));
  return sendOrPrepare(session, instructions, prepareOnly);
}

/** Adds a sub-account the search did not reach, so it is shown and moved too. */
export async function checkSubAccount(session: Session, index: number): Promise<Overview> {
  if (!Number.isInteger(index) || index < 0 || index > 255) {
    throw new UserError('bad-index', 'Enter a sub-account number from 0 to 255.');
  }
  session.accountIndices = [...new Set([...session.accountIndices, index])].sort((a, b) => a - b);
  return overview(session);
}

export async function cancelPending(
  session: Session,
  kind: PendingCancelKind,
  pending: Address,
  prepareOnly = false,
): Promise<ActionResult> {
  const info = await session.exitRpc.getAccountInfo(pending);
  if (!info) throw new UserError('already-gone', 'This transfer is no longer waiting. It was already cancelled or completed.');
  const data = Buffer.from(info.data);
  const account = kind === 'send' ? decodePendingTransfer(data) : decodePendingOfframp(data);
  return sendOrPrepare(session, [buildCancelPendingInstruction({
    kind,
    programId: session.programId,
    settings: session.settings,
    smartAccount: account.smartAccount,
    payer: session.feePayer.address,
    signer: session.escapeSigner.address,
    pending,
    account,
  })], prepareOnly);
}

export async function cancelEscapeDestination(
  session: Session,
  expected: Address,
  prepareOnly = false,
): Promise<ActionResult & { froze?: boolean }> {
  const [{ header }, { escapeConfig, config }] = await Promise.all([
    fetchSettings(session.exitRpc, session.settings),
    fetchOptionalEscapeConfig(session.exitRpc, session.settings, session.programId),
  ]);
  if (!config || config.pendingDestination !== expected) {
    throw new UserError('destination-changed', 'The waiting safe-wallet change is no longer there. Refresh to see the current state.');
  }
  const cancel = buildCancelEscapeDestinationInstruction({
    programId: session.programId,
    settings: session.settings,
    escapeConfig,
    escapeSigner: session.escapeSigner.address,
  });
  // A change whose delay has passed can only be blocked by the exit key while
  // the account is frozen (ZB9-04); unfrozen, the program promotes it instead.
  const matured = config.pendingActivationTs <= BigInt(Math.floor(Date.now() / 1000));
  if (matured && !header.compromiseLocked) {
    const lock = buildSetCompromiseLockInstruction({
      programId: session.programId,
      settings: session.settings,
      escapeSigner: session.escapeSigner.address,
      locked: true,
    });
    return { ...(await sendOrPrepare(session, [lock, cancel], prepareOnly)), froze: true };
  }
  return sendOrPrepare(session, [cancel], prepareOnly);
}

async function escapeTarget(session: Session, accountIndex: number): Promise<{
  escapeConfig: Address;
  config: EscapeConfig;
  smartAccount: Address;
  accountBump: number;
  emergencyExitState: Address | undefined;
  rentSponsor: Address | null;
  destination: Address;
}> {
  const [{ header, rentSponsor }, { escapeConfig, config }] = await Promise.all([
    fetchSettings(session.exitRpc, session.settings),
    fetchOptionalEscapeConfig(session.exitRpc, session.settings, session.programId),
  ]);
  if (!config) throw new UserError('no-destination', 'No safe wallet is set up for this account.');
  let destination: Address;
  try {
    destination = activeDestination(config);
  } catch {
    throw new UserError('destination-not-ready', 'Your safe wallet is not ready yet.');
  }
  const [smartAccount, accountBump] = await deriveSmartAccount(session.settings, accountIndex, session.programId);
  return {
    escapeConfig,
    config,
    smartAccount,
    accountBump,
    emergencyExitState: header.eeConfigured
      ? await deriveEmergencyExitState(session.settings, session.programId)
      : undefined,
    rentSponsor,
    destination,
  };
}

/** Moves one balance. `amount` is raw units, or 'all'. */
export async function moveOne(session: Session, params: {
  accountIndex: number;
  kind: 'sol' | 'token';
  amount: string;
  tokenAccount?: string;
  mint?: string;
  tokenProgram?: string;
}, prepareOnly = false): Promise<ActionResult> {
  const target = await escapeTarget(session, params.accountIndex);
  const amount = parseAmount(params.amount);
  if (params.kind === 'sol') {
    return sendOrPrepare(session, [buildExecuteEscapeSolInstruction({
      programId: session.programId,
      settings: session.settings,
      escapeConfig: target.escapeConfig,
      smartAccount: target.smartAccount,
      escapeSigner: session.escapeSigner.address,
      destination: target.destination,
      accountIndex: params.accountIndex,
      accountBump: target.accountBump,
      lamports: amount,
      emergencyExitState: target.emergencyExitState,
    })], prepareOnly);
  }
  const mint = address(params.mint!);
  const tokenProgram = address(params.tokenProgram!);
  const destinationToken = await deriveAssociatedTokenAddress(target.destination, mint, tokenProgram);
  return sendOrPrepare(session, [
    createAtaIdempotent({
      payer: session.feePayer.address,
      ata: destinationToken,
      owner: target.destination,
      mint,
      tokenProgram,
    }),
    buildExecuteEscapeTokenInstruction({
      programId: session.programId,
      settings: session.settings,
      escapeConfig: target.escapeConfig,
      smartAccount: target.smartAccount,
      escapeSigner: session.escapeSigner.address,
      sourceToken: address(params.tokenAccount!),
      destinationToken,
      mint,
      tokenProgram,
      accountIndex: params.accountIndex,
      accountBump: target.accountBump,
      amount,
      emergencyExitState: target.emergencyExitState,
      reclaimRent: true,
      rentSponsor: target.rentSponsor,
    }),
  ], prepareOnly);
}

/** The CLI's `cancel-emergency-exit`: stops a waiting Emergency Exit or withdraws its request. */
export async function cancelEmergencyExit(session: Session, prepareOnly = false): Promise<ActionResult> {
  const [{ signers, header }, exit] = await Promise.all([
    fetchSettings(session.exitRpc, session.settings),
    fetchEmergencyExit(session.exitRpc, session.settings, session.programId),
  ]);
  try {
    planEmergencyExitCancel({
      signers,
      signer: session.escapeSigner.address,
      compromiseLocked: header.compromiseLocked,
      state: exit.state,
      request: exit.request,
      emailExitSetUp: exit.emailExitSetUp,
    });
  } catch (error) {
    throw new UserError('ee-not-cancellable', /timelock ended|already Active/.test(String(error))
      ? 'The Emergency Exit can no longer be stopped: its waiting period has ended.'
      : 'There is no Emergency Exit to stop.');
  }
  return sendOrPrepare(session, [buildCancelEmergencyExitInstruction({
    programId: session.programId,
    settings: session.settings,
    emergencyExitState: exit.emergencyExitState,
    emergencyExitRequest: exit.emergencyExitRequest,
    signer: session.escapeSigner.address,
    requestPayer: exit.request?.requestPayer ?? session.feePayer.address,
  })], prepareOnly);
}

/** Stages a safe wallet. Needs the account's Admin key, not the exit key. */
export async function configureDestination(
  session: Session,
  admin: ExitSigner,
  destination: Address,
  prepareOnly = false,
): Promise<ActionResult> {
  const { header, signers } = await fetchSettings(session.exitRpc, session.settings);
  const entry = signers.find((signer) => signer.identity === admin.address);
  if (!entry || entry.keyType !== 'ed25519' || (entry.permissionsMask & 2) === 0) {
    throw new UserError('not-admin', 'That key is not an admin key for this account.');
  }
  if (header.compromiseLocked) {
    throw new UserError('locked', 'Unfreeze the account first. A frozen account cannot change its safe wallet.');
  }
  const escapeConfig = await deriveEscapeConfig(session.settings, session.programId);
  return sendOrPrepare(session, [buildConfigureEscapeDestinationInstruction({
    programId: session.programId,
    settings: session.settings,
    escapeConfig,
    admin: admin.address,
    feePayer: session.feePayer.address,
    destination,
    emergencyExitState: header.eeConfigured
      ? await deriveEmergencyExitState(session.settings, session.programId)
      : undefined,
  })], prepareOnly, [admin]);
}

/** The CLI's `respond`: lock, settle the destination, cancel pending, sweep, verify. */
export async function moveEverything(session: Session, params: {
  decision?: EscapeDestinationDecision;
  stopEmergencyExit?: boolean;
  cancelChanges?: SeenChange[];
  resume?: CompromiseResponseReport;
  onReport: (report: CompromiseResponseReport) => void;
}): Promise<CompromiseResponseReport> {
  const resumable = params.resume
    && params.resume.outcome !== 'complete'
    && params.resume.settings === session.settings
    && params.resume.programId === session.programId
    ? params.resume
    : undefined;
  return runCompromiseResponse({
    connection: session.exitRpc,
    rpcUrl: session.network.rpcUrl,
    programId: session.programId,
    settings: session.settings,
    escapeSigner: session.escapeSigner,
    feePayer: session.feePayer,
    accountIndices: session.accountIndices,
    escapeDestinationDecision: params.decision,
    cancelEmergencyExit: params.stopEmergencyExit,
    cancelSettingsChanges: changeIds(params.cancelChanges ?? []),
    resumeReport: resumable,
    onReport: params.onReport,
    submit: (instructions) => sendAndConfirmInstructions({
      rpc: session.rpc,
      instructions,
      feePayer: session.feePayer,
      signers: signersOf(session),
    }),
  });
}

export { fetchSettings, parseEscapeConfig, WRAPPED_SOL_MINT };
