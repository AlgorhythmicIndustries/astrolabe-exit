/**
 * Electron main process. Secret keys are read and held here only; the window
 * receives addresses, balances and results, never key material.
 */
import { BrowserWindow, app, clipboard, dialog, ipcMain, shell, type WebContents } from 'electron';
import { address, type Address } from '@solana/kit';
import type { ExitSigner } from '../../cli/src/mlDsa.js';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import QRCode from 'qrcode';
import { BUILD_EPOCH, copyAge } from './age.js';
import { checkWords, exitKeysFromWords, keyFromWords, newWords, SAFE_WALLET_PATH, type ExitKey } from './keys.js';
import { backupSheetHtml, safeWalletSheetHtml } from './sheet.js';
import {
  LOCAL,
  MAINNET,
  UserError,
  cancelAndUnfreeze,
  cancelEmergencyExit,
  cancelEscapeDestination,
  cancelPending,
  cancelSettingsChanges,
  checkSubAccount,
  configureDestination,
  connect,
  fetchSettings,
  findAccounts,
  isLocalNetwork,
  loadKeyFile,
  networkMlDsaStatus,
  moveEverything,
  moveOne,
  openSession,
  overview,
  setLock,
  type CompromiseResponseReport,
  type Network,
  type SeenChange,
  type Session,
} from './core.js';

export type FilePurpose = 'exit-key' | 'admin-key' | 'fee-payer-key' | 'save-report' | 'save-key';

export type StartOptions = {
  /** Replaces the native file dialogs (used by the end-to-end test). */
  pickFile?: (purpose: FilePurpose) => Promise<string | null>;
  show?: boolean;
  /** Prints a loaded backup-sheet window; the test saves a PDF instead. */
  print?: (sheet: BrowserWindow) => Promise<boolean>;
};

type State = {
  network: Network;
  escapeSigner: ExitSigner | null;
  /** Every key the typed words can stand for; empty when a file was opened. */
  wordKeys: ExitSigner[];
  feePayer: ExitSigner | null;
  settingsHint: Address | null;
  session: Session | null;
  lastReport: CompromiseResponseReport | null;
  busy: boolean;
  /** A key being created. Its words are dropped once setup ends. */
  setup: (ExitKey & { words: string[] | null; savedPath: string | null }) | null;
  /**
   * A paper safe wallet being made. Only its words and address are kept, the
   * words only until the person has typed them back. Nothing goes to disk.
   */
  paperWallet: { words: string[] | null; address: Address } | null;
};

const state: State = {
  network: MAINNET,
  escapeSigner: null,
  wordKeys: [],
  feePayer: null,
  settingsHint: null,
  session: null,
  lastReport: null,
  busy: false,
  setup: null,
  paperWallet: null,
};

function prefsPath(): string {
  return join(app.getPath('userData'), 'network.json');
}

function reportPath(settings: string): string {
  const dir = join(app.getPath('userData'), 'reports');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, `${settings}.json`);
}

function loadNetwork(): Network {
  try {
    const saved = JSON.parse(readFileSync(prefsPath(), 'utf8')) as Network;
    if (saved.rpcUrl && saved.programId) return saved;
  } catch {
    // First run, or unreadable: use mainnet.
  }
  return MAINNET;
}

function saveNetwork(network: Network): void {
  writeFileSync(prefsPath(), JSON.stringify(network, null, 2));
}

function writeReport(report: CompromiseResponseReport): void {
  const path = reportPath(report.settings);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

function readReport(settings: string): CompromiseResponseReport | undefined {
  const path = reportPath(settings);
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as CompromiseResponseReport;
  } catch {
    return undefined;
  }
}

/** Turns any failure into a sentence a person can act on, keeping the detail for support. */
function friendly(error: unknown): { code: string; message: string; detail?: string } {
  if (error instanceof UserError) return { code: error.code, message: error.message };
  const detail = error instanceof Error ? error.message : String(error);
  if (/insufficient (lamports|funds)|no record of a prior credit|InsufficientFundsForRent|InsufficientFundsForFee/i.test(detail)) {
    return {
      code: 'fee-funds',
      message: 'Your exit key does not have enough SOL to pay the network fee.',
      detail,
    };
  }
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network/i.test(detail)) {
    return { code: 'offline', message: 'The Solana network could not be reached. Check your internet connection and try again.', detail };
  }
  if (/429|Too many requests|rate limit/i.test(detail)) {
    return { code: 'rate-limited', message: 'The network is busy. Wait a minute, then try again.', detail };
  }
  if (/blockhash expired/i.test(detail)) {
    return { code: 'expired', message: 'The network took too long to confirm. Nothing was lost. Try again.', detail };
  }
  return { code: 'unknown', message: 'This step did not go through.', detail };
}

type Result<T> = { ok: true; value: T } | { ok: false; error: ReturnType<typeof friendly> };

function handle<A extends unknown[], T>(channel: string, fn: (...args: A) => Promise<T>): void {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, value: await fn(...(args as A)) } satisfies Result<T>;
    } catch (error) {
      console.error(`[${channel}]`, error);
      return { ok: false, error: friendly(error) } satisfies Result<T>;
    }
  });
}

/** The typed words as one phrase, or a UserError naming what is wrong. */
function checkedWords(input: string[]): { phrase: string } {
  const checked = checkWords(input);
  if (checked.ok) return checked;
  const messages = {
    count: 'Type all 12 words.',
    'unknown-word': `Word ${checked.position} is not one of the backup words. Check its spelling.`,
    checksum: 'These words do not belong together. Check that each word is spelled right and in the right order.',
  } as const;
  throw new UserError(`words-${checked.reason}${checked.position ? `-${checked.position}` : ''}`, messages[checked.reason]);
}

let printHook: StartOptions['print'];

/** Prints a sheet from a hidden, script-free window. */
async function printSheet(html: string): Promise<boolean> {
  const sheet = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, javascript: false },
  });
  try {
    await sheet.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    if (printHook) return await printHook(sheet);
    return await new Promise<boolean>((resolve, reject) => {
      sheet.webContents.print({}, (success, reason) => {
        if (success || /cancel/i.test(reason)) resolve(success);
        else reject(new Error(reason));
      });
    });
  } finally {
    sheet.destroy();
  }
}

function requireSession(): Session {
  if (!state.session) throw new UserError('no-session', 'Open your exit key first.');
  return state.session;
}

/** Serialises chain-changing actions: a second click while one runs is refused, not queued. */
async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  if (state.busy) throw new UserError('busy', 'Another step is still running. Wait for it to finish.');
  state.busy = true;
  try {
    return await fn();
  } finally {
    state.busy = false;
  }
}

async function nativePick(window: BrowserWindow, purpose: FilePurpose): Promise<string | null> {
  if (purpose === 'save-key') {
    const result = await dialog.showSaveDialog(window, {
      title: 'Save your exit key',
      defaultPath: join(app.getPath('documents'), 'Astrolabe exit key.json'),
      filters: [{ name: 'Exit key', extensions: ['json'] }],
    });
    return result.canceled ? null : result.filePath ?? null;
  }
  if (purpose === 'save-report') {
    const result = await dialog.showSaveDialog(window, {
      title: 'Save a record of what happened',
      defaultPath: 'astrolabe-exit-record.json',
    });
    return result.canceled ? null : result.filePath ?? null;
  }
  const titles: Record<Exclude<FilePurpose, 'save-report' | 'save-key'>, string> = {
    'exit-key': 'Open your exit key',
    'admin-key': 'Open your admin key',
    'fee-payer-key': 'Open the key that pays network fees',
  };
  const result = await dialog.showOpenDialog(window, {
    title: titles[purpose],
    properties: ['openFile'],
    filters: [{ name: 'Key files', extensions: ['json', 'txt', 'key'] }, { name: 'All files', extensions: ['*'] }],
  });
  return result.canceled ? null : result.filePaths[0] ?? null;
}

async function openAccount(settings: Address) {
  if (!state.escapeSigner) throw new UserError('no-key', 'Open your exit key first.');
  state.session = await openSession({
    network: state.network,
    escapeSigner: state.escapeSigner,
    settings,
    feePayer: state.feePayer ?? undefined,
  });
  state.lastReport = readReport(settings) ?? null;
  return {
    status: 'ready' as const,
    overview: await overview(state.session),
    unfinished: state.lastReport && state.lastReport.outcome !== 'complete' ? state.lastReport.outcome : null,
  };
}

/** Exit key → account. Searches by key unless an exit kit names the account. */
async function locateAccount() {
  if (!state.escapeSigner) throw new UserError('no-key', 'Open your exit key first.');
  if (state.settingsHint) return openAccount(state.settingsHint);
  const { exitRpc, programId } = connect(state.network);
  const matches = await findAccounts(exitRpc, programId, state.escapeSigner.address);
  const usable = matches.filter((match) => match.canEscape && match.ed25519);
  if (usable.length === 1) return openAccount(usable[0].settings);
  if (usable.length > 1) return { status: 'choose' as const, accounts: usable.map((match) => match.settings) };
  if (matches.length > 0) return { status: 'not-exit-key' as const, key: state.escapeSigner.address };
  return { status: 'not-found' as const, key: state.escapeSigner.address };
}

function progress(contents: WebContents, report: CompromiseResponseReport): void {
  if (!contents.isDestroyed()) contents.send('exit:progress', report);
}

function registerIpc(window: BrowserWindow, options: StartOptions): void {
  const pick = (purpose: FilePurpose) => (options.pickFile ?? ((p) => nativePick(window, p)))(purpose);

  handle('app:network', async () => ({ ...state.network, isLocal: isLocalNetwork(state.network) }));

  handle('app:setNetwork', async (network: Network | 'mainnet' | 'local') => {
    const next = network === 'mainnet' ? MAINNET : network === 'local' ? LOCAL : {
      rpcUrl: new URL(network.rpcUrl).toString().replace(/\/$/, ''),
      programId: address(network.programId),
    };
    state.network = next;
    saveNetwork(next);
    state.session = null;
    return { ...next, isLocal: isLocalNetwork(next) };
  });

  const useKeyPath = async (path: string | null) => {
    if (!path) return { status: 'cancelled' as const };
    const loaded = await loadKeyFile(path, state.network);
    state.escapeSigner = loaded.signer;
    state.wordKeys = [];
    state.settingsHint = loaded.hints.settings ?? null;
    if (loaded.hints.network) state.network = loaded.hints.network;
    return locateAccount();
  };
  handle('key:pick', async () => useKeyPath(await pick('exit-key')));

  handle('key:words', async (input: string[]) => {
    const checked = checkedWords(input);
    state.settingsHint = null;
    // The words do not say which kind of key was registered, so look for each.
    const mlDsa = ['active', 'unknown'].includes(await networkMlDsaStatus(state.network));
    state.wordKeys = (await exitKeysFromWords(checked.phrase, { mlDsa })).map((key) => key.signer);
    let result: Awaited<ReturnType<typeof locateAccount>> | undefined;
    for (const signer of state.wordKeys) {
      state.escapeSigner = signer;
      result = await locateAccount();
      if (result.status !== 'not-found') break;
    }
    return result!;
  });

  // ---- Setup: create the exit key on this computer. Astrolabe never sees it.
  handle('setup:create', async () => {
    const words = newWords();
    // Only on a clear yes: a key the network refuses could not move any money.
    const mlDsa = await networkMlDsaStatus(state.network) === 'active';
    const [key] = await exitKeysFromWords(words.join(' '), { mlDsa });
    state.setup = { ...key, words, savedPath: null };
    return { words, address: key.signer.address };
  });
  handle('setup:print', async () => {
    const setup = state.setup;
    if (!setup?.words) throw new UserError('no-setup', 'Create your exit key first.');
    return printSheet(backupSheetHtml({ words: setup.words, address: setup.signer.address, createdAt: new Date() }));
  });
  handle('setup:save', async () => {
    const setup = state.setup;
    if (!setup) throw new UserError('no-setup', 'Create your exit key first.');
    const path = await pick('save-key');
    if (!path) return null;
    writeFileSync(path, setup.fileText, { mode: 0o600 });
    setup.savedPath = path;
    setup.words = null;
    return path;
  });
  handle('setup:check', async () => {
    const setup = state.setup;
    if (!setup) throw new UserError('no-setup', 'Create your exit key first.');
    state.escapeSigner = setup.signer;
    state.wordKeys = [];
    state.settingsHint = null;
    const result = await locateAccount();
    if (result.status === 'ready' || result.status === 'choose') state.setup = null;
    return result;
  });
  handle('setup:address', async () => state.setup?.signer.address ?? null);

  // ---- Paper safe wallet: words on paper, only the address kept here.
  handle('wallet:create', async () => {
    const words = newWords();
    const { signer } = await keyFromWords(words.join(' '), SAFE_WALLET_PATH);
    state.paperWallet = { words, address: signer.address };
    return { words, address: signer.address };
  });
  handle('wallet:print', async () => {
    const wallet = state.paperWallet;
    if (!wallet?.words) throw new UserError('no-wallet', 'Make your safe wallet first.');
    return printSheet(safeWalletSheetHtml({ words: wallet.words, address: wallet.address, createdAt: new Date() }));
  });
  /** The person types the words back from paper; the paper is the only copy. */
  handle('wallet:confirm', async (input: string[]) => {
    const wallet = state.paperWallet;
    if (!wallet) throw new UserError('no-wallet', 'Make your safe wallet first.');
    const { phrase } = checkedWords(input);
    const { signer } = await keyFromWords(phrase, SAFE_WALLET_PATH);
    if (signer.address !== wallet.address) {
      throw new UserError(
        'wallet-mismatch',
        'These are not the words of your new safe wallet. Check each word against your paper, in order.',
      );
    }
    wallet.words = null;
    return wallet.address;
  });
  handle('wallet:discard', async () => {
    state.paperWallet = null;
    return true;
  });
  handle('setup:cancel', async () => {
    state.setup = null;
    return true;
  });
  handle('key:open', async (path: string) => useKeyPath(path));
  handle('key:retry', async () => locateAccount());
  handle('account:choose', async (settings: string) => {
    let parsed: Address;
    try {
      parsed = address(settings.trim());
    } catch {
      throw new UserError('bad-address', 'That is not a valid account address. Check it and try again.');
    }
    if (state.wordKeys.length > 1) {
      const { exitRpc } = connect(state.network);
      const { signers } = await fetchSettings(exitRpc, parsed);
      const registered = state.wordKeys.find((key) => signers.some((signer) => signer.identity === key.address));
      if (registered) state.escapeSigner = registered;
    }
    return openAccount(parsed);
  });
  handle('key:forget', async () => {
    state.setup = null;
    state.escapeSigner = null;
    state.wordKeys = [];
    state.feePayer = null;
    state.session = null;
    state.settingsHint = null;
    state.lastReport = null;
    return true;
  });

  handle('account:refresh', async () => overview(requireSession()));

  handle('account:subAccount', async (index: number) => checkSubAccount(requireSession(), index));

  handle('exit:run', async (
    decision?: { action: 'cancel' | 'keep'; pendingDestination: string },
    also: { stopEmergencyExit?: boolean; cancelChanges?: SeenChange[] } = {},
  ) =>
    exclusive(async () => {
      const session = requireSession();
      const report = await moveEverything(session, {
        decision: decision
          ? { action: decision.action, pendingDestination: address(decision.pendingDestination) }
          : undefined,
        stopEmergencyExit: also.stopEmergencyExit,
        cancelChanges: also.cancelChanges,
        resume: state.lastReport ?? undefined,
        onReport: (checkpoint) => {
          writeReport(checkpoint);
          progress(window.webContents, checkpoint);
        },
      });
      state.lastReport = report;
      writeReport(report);
      return { report, overview: await overview(session) };
    }));

  handle('lock:set', async (locked: boolean, prepareOnly: boolean = false) =>
    exclusive(() => setLock(requireSession(), locked, prepareOnly)));

  handle('changes:cancel', async (changes: SeenChange[], prepareOnly: boolean = false) =>
    exclusive(() => cancelSettingsChanges(requireSession(), changes, prepareOnly)));

  handle('lock:cancelAndUnfreeze', async (params: Parameters<typeof cancelAndUnfreeze>[1], prepareOnly: boolean = false) =>
    exclusive(() => cancelAndUnfreeze(requireSession(), params, prepareOnly)));

  handle('pending:cancel', async (kind: 'send' | 'offramp', pending: string, prepareOnly: boolean = false) =>
    exclusive(() => cancelPending(requireSession(), kind, address(pending), prepareOnly)));

  handle('destination:cancel', async (pending: string, prepareOnly: boolean = false) =>
    exclusive(() => cancelEscapeDestination(requireSession(), address(pending), prepareOnly)));

  handle('ee:cancel', async (prepareOnly: boolean = false) =>
    exclusive(() => cancelEmergencyExit(requireSession(), prepareOnly)));

  handle('move:one', async (params: Parameters<typeof moveOne>[1], prepareOnly: boolean = false) =>
    exclusive(() => moveOne(requireSession(), params, prepareOnly)));

  handle('destination:configure', async (destination: string, prepareOnly: boolean = false) =>
    exclusive(async () => {
      let parsed: Address;
      try {
        parsed = address(destination.trim());
      } catch {
        throw new UserError('bad-address', 'That is not a valid wallet address. Check it and try again.');
      }
      const path = await pick('admin-key');
      if (!path) return { cancelled: true };
      const admin = (await loadKeyFile(path, state.network)).signer;
      return configureDestination(requireSession(), admin, parsed, prepareOnly);
    }));

  handle('feePayer:pick', async () => {
    const path = await pick('fee-payer-key');
    if (!path) return null;
    state.feePayer = (await loadKeyFile(path, state.network)).signer;
    if (state.session) state.session.feePayer = state.feePayer;
    return state.feePayer.address;
  });
  handle('feePayer:clear', async () => {
    state.feePayer = null;
    if (state.session) state.session.feePayer = state.session.escapeSigner;
    return true;
  });

  handle('report:save', async () => {
    const session = requireSession();
    const source = reportPath(session.settings);
    if (!existsSync(source)) throw new UserError('no-record', 'There is no record yet. It is made when you move your money.');
    const target = await pick('save-report');
    if (!target) return null;
    copyFileSync(source, target);
    return target;
  });

  handle('app:age', async () => copyAge(BUILD_EPOCH));
  handle('util:copy', async (text: string) => {
    clipboard.writeText(text);
    return true;
  });
  handle('util:qr', async (text: string) =>
    QRCode.toDataURL(text, { margin: 1, width: 240, errorCorrectionLevel: 'M' }));
  handle('util:releases', async () => {
    await shell.openExternal('https://github.com/AlgorhythmicIndustries/astrolabe-exit/releases');
    return true;
  });
  handle('util:explorer', async (kind: 'tx' | 'account', value: string) => {
    if (isLocalNetwork(state.network)) return false;
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,90}$/.test(value)) return false;
    await shell.openExternal(`https://solscan.io/${kind}/${value}`);
    return true;
  });
}

export async function startApp(options: StartOptions = {}): Promise<BrowserWindow> {
  await app.whenReady();
  printHook = options.print;
  state.network = loadNetwork();
  const window = new BrowserWindow({
    width: 920,
    height: 820,
    minWidth: 520,
    minHeight: 560,
    title: 'Astrolabe Exit',
    show: options.show ?? true,
    backgroundColor: '#0B1D2B',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('preload-error', (_event, path, error) => console.error(`preload ${path}:`, error));
  window.webContents.on('console-message', (details) => {
    if (details.level === 'error' || details.level === 'warning') console.error(`[page] ${details.message} (${details.sourceId}:${details.lineNumber})`);
  });
  registerIpc(window, options);
  await window.loadFile(join(__dirname, '..', 'renderer', 'index.html'));
  app.on('window-all-closed', () => app.quit());
  return window;
}
