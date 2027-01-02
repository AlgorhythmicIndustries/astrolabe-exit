/**
 * End-to-end driver: runs the real app against a local Surfpool fixture made by
 * scripts/e2e.ts, clicks through it like a person would, and saves a
 * screenshot of every screen. File dialogs return the fixture's key paths.
 *
 * Env: E2E_DIR (fixture dir), E2E_PHASE = 'setup' (create a key with the
 * app), 'exit' (open it by its words and run every exit action) or
 * 'questions' (what "Move everything" asks about an exit and changes).
 */
import { app, type BrowserWindow } from 'electron';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startApp, type FilePurpose } from './app.js';

const dir = process.env.E2E_DIR!;
const shots = join(dir, 'screens');
mkdirSync(shots, { recursive: true });
app.setPath('userData', join(dir, 'userdata'));

const picks: Record<FilePurpose, string> = {
  'exit-key': join(dir, 'created-exit-key.json'),
  'admin-key': join(dir, 'admin.json'),
  'fee-payer-key': join(dir, 'created-exit-key.json'),
  'save-report': join(dir, 'saved-record.json'),
  'save-key': join(dir, 'created-exit-key.json'),
};
const phase = process.env.E2E_PHASE ?? 'exit';

let window: BrowserWindow;
let shot = 0;
const log: string[] = [];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const js = <T>(code: string) => window.webContents.executeJavaScript(code) as Promise<T>;

async function screenshot(name: string): Promise<void> {
  await sleep(250);
  shot += 1;
  const file = join(shots, `${String(shot).padStart(2, '0')}-${name}.png`);
  writeFileSync(file, (await window.webContents.capturePage()).toPNG());
  log.push(`screenshot ${file}`);
}

async function waitFor(selector: string, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await js<boolean>(`!!document.querySelector(${JSON.stringify(selector)})`)) return;
    await sleep(200);
  }
  const text = await js<string>('document.body.innerText');
  throw new Error(`Timed out waiting for ${selector}. Page:\n${text}`);
}

async function waitText(text: string, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await js<boolean>(`document.body.innerText.includes(${JSON.stringify(text)})`)) return;
    await sleep(250);
  }
  const page = await js<string>('document.body.innerText');
  throw new Error(`Timed out waiting for "${text}". Page:\n${page}`);
}

async function click(selector: string): Promise<void> {
  await waitFor(selector);
  const ok = await js<boolean>(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el || el.disabled) return false; el.click(); return true; })()`);
  if (!ok) throw new Error(`Cannot click ${selector}`);
  log.push(`click ${selector}`);
}

async function airdrop(to: string, lamports: number): Promise<void> {
  const response = await fetch('http://127.0.0.1:8899', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [to, lamports] }),
  });
  const body = await response.json() as { error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
  await sleep(1500);
}

async function useLocalNetwork(): Promise<void> {
  await waitFor('[data-action="pick-key"]');
  await click('[data-action="network"]');
  await click('[data-preset="local"]');
  await waitFor('[data-action="pick-key"]');
}

async function checkSetupStep(expected: number): Promise<void> {
  const valid = await js<boolean>(`(() => {
    const steps = [...document.querySelectorAll('.checklist li')];
    return steps.length === 4 && steps.every((step, index) =>
      (step.getAttribute('aria-current') === 'step') === (index + 1 === ${expected}) &&
      Boolean(step.querySelector('.mark svg')) === (index + 1 < ${expected})
    );
  })()`);
  if (!valid) throw new Error(`Incorrect setup checklist at step ${expected}`);
}

/** Phase 1: a person with no key creates one. Nothing is on chain yet. */
async function runSetup(): Promise<void> {
  await useLocalNetwork();
  await screenshot('setup-welcome');
  await click('[data-to="setup-intro"]');
  await checkSetupStep(0);
  await screenshot('setup-intro');
  await click('[data-action="setup-create"]');
  await waitFor('.wordgrid');
  const words = await js<string[]>(`[...document.querySelectorAll('.wordgrid .w')].map((el) => el.textContent)`);
  if (words.length !== 12) throw new Error(`expected 12 words, got ${words.length}`);
  await checkSetupStep(1);
  await screenshot('setup-words');
  await click('[data-action="setup-print"]');
  await waitText('Save your exit key file');
  await checkSetupStep(2);
  await screenshot('setup-save');
  await click('[data-action="setup-save"]');

  // Paper safe wallet: words shown, printed, then typed back from the paper.
  await waitText('Where should your money go?');
  await checkSetupStep(3);
  await screenshot('setup-wallet');
  await click('[data-action="wallet-create"]');
  await waitFor('.wordgrid');
  const walletWords = await js<string[]>(`[...document.querySelectorAll('.wordgrid .w')].map((el) => el.textContent)`);
  if (walletWords.length !== 12) throw new Error(`expected 12 safe wallet words, got ${walletWords.length}`);
  if (walletWords.join(' ') === words.join(' ')) throw new Error('safe wallet reused the exit key words');
  await checkSetupStep(3);
  await screenshot('wallet-words');
  await click('[data-action="wallet-print"]');
  await waitText('Type the 12 words from your paper');
  // A wrong paper (two words swapped) is refused.
  const swapped = [walletWords[1], walletWords[0], ...walletWords.slice(2)];
  await typeWords(swapped);
  await click('[data-action="wallet-confirm"]');
  await waitFor('.error, [role="alert"]');
  await checkSetupStep(3);
  await screenshot('wallet-confirm-wrong');
  // The right words, one cut to four letters, are accepted.
  await typeWords(walletWords.map((word, i) => (i === 2 ? word.slice(0, 4) : word)));
  await click('[data-action="wallet-confirm"]');
  await waitText('Your paper is right');
  await waitText('Add your exit key to Astrolabe');
  const addresses = await js<string[]>(`[...document.querySelectorAll('.addr')].map((el) => el.getAttribute('aria-label'))`);
  const [address, walletAddress] = addresses;
  if (!walletAddress) throw new Error('register screen does not show the safe wallet');
  await click('[data-action="setup-check"]');
  await waitText('Not added yet');
  await checkSetupStep(4);
  await screenshot('setup-register');
  writeFileSync(join(dir, 'setup-result.json'), JSON.stringify({ words, address, walletWords, walletAddress }, null, 2));
}

async function typeWords(values: string[]): Promise<void> {
  await js(`(() => { const v = ${JSON.stringify(values)}; v.forEach((w, i) => { document.getElementById('w' + (i + 1)).value = w; }); })()`);
}

async function openSections(): Promise<void> {
  await js(`document.querySelectorAll('details').forEach((el) => { el.open = true; })`);
}

/** Phase 3: an exit and a settings change are waiting when everything moves. */
async function runQuestions(): Promise<void> {
  await useLocalNetwork();
  await click('[data-action="pick-key"]');
  await click('[data-action="confirm-all"]');
  await waitText('Did you ask for this');
  await screenshot('ask-exit');
  await click('[data-question="stopExit"][data-answer="yes"]');
  await waitText('Did you ask for this change?');
  await screenshot('ask-changes');
  await click('[data-question="cancelChanges"][data-answer="yes"]');
  await waitText('The Emergency Exit is stopped.');
  await waitText('The waiting changes to your account are cancelled.');
  await screenshot('confirm-with-answers');
  await click('[data-action="run"]');
  await waitText('Your money is in your safe wallet', 240_000);
  await click('[data-to="home"]');
  await click('[data-to="more"]');
  await openSections(); // text in a closed section does not count as shown
  await waitText('No one has asked to add or remove a key');
  await click('[data-action="cancel-codes"]');
  await waitText('codes sent before now no longer work');
  await js(`document.getElementById('sub-account').value = '300'`);
  await click('[data-action="check-sub-account"]');
  await waitText('from 0 to 255');
  await js(`document.getElementById('sub-account').value = '7'`);
  await click('[data-action="check-sub-account"]');
  await waitText('Sub-account 7 is empty');
  await openSections();
  await screenshot('more-codes');
}

async function run(): Promise<void> {
  window = await startApp({
    pickFile: async (purpose) => picks[purpose],
    print: async (sheet) => {
      const name = /safe wallet/i.test(sheet.webContents.getTitle()) ? 'safe-wallet-sheet.pdf' : 'backup-sheet.pdf';
      writeFileSync(join(dir, name), await sheet.webContents.printToPDF({ pageSize: 'A4' }));
      log.push(`printed ${name}`);
      return true;
    },
  });
  window.setSize(920, 1000);
  window.webContents.on('console-message', (details) => log.push(`console ${details.level}: ${details.message}`));

  log.push(`page: exit=${await js('typeof window.exit')} root=${await js('document.getElementById("app").innerHTML.length')} net=${await js('window.exit && window.exit.network().then(r => JSON.stringify(r))')}`);
  if (phase === 'setup') {
    await runSetup();
    writeFileSync(join(dir, 'e2e-result.json'), JSON.stringify({ ok: true, log }, null, 2));
    return;
  }
  if (phase === 'questions') {
    await runQuestions();
    writeFileSync(join(dir, 'e2e-result.json'), JSON.stringify({ ok: true, log }, null, 2));
    return;
  }
  const fixture = JSON.parse(readFileSync(join(dir, 'fixture.json'), 'utf8')) as {
    escapeSigner: string;
    newDestination: string;
    eeState: 'pending' | 'request-open';
  };
  await useLocalNetwork();
  const { words } = JSON.parse(readFileSync(join(dir, 'setup-result.json'), 'utf8')) as { words: string[] };

  // Open by the 12 words. First with a typo in word 5, then corrected and with
  // word 3 cut to four letters, as people do.
  await click('[data-to="words"]');
  await waitFor('#w1');
  const typed = [...words];
  typed[4] = `${typed[4]}x`;
  await js(`(${JSON.stringify(typed)}).forEach((w, i) => { document.getElementById('w' + (i + 1)).value = w; })`);
  await click('[data-action="open-words"]');
  await waitText('Word 5 is not one of the backup words');
  await screenshot('words-typo');
  typed[4] = words[4];
  typed[2] = words[2].slice(0, 4);
  await js(`(${JSON.stringify(typed)}).forEach((w, i) => { document.getElementById('w' + (i + 1)).value = w; })`);
  await click('[data-action="open-words"]');
  await waitFor('[data-action="confirm-all"]');
  await screenshot('home');

  // The exit key has no SOL: the app must stop and ask for fee money.
  await click('[data-action="confirm-all"]');
  await waitText('Add a little SOL');
  await screenshot('fees');
  await airdrop(fixture.escapeSigner, 1_000_000_000);
  await click('[data-action="fees-check"]');
  await waitText('can pay the network fees now');

  // Someone started an Emergency Exit: the home screen must say so and offer to stop it.
  await waitText(fixture.eeState === 'pending' ? 'An Emergency Exit is under way' : 'Someone asked for an Emergency Exit');
  await screenshot('emergency-exit-warning');
  await click('[data-action="cancel-ee"]');
  await waitText('The Emergency Exit is stopped');
  if (await js<boolean>('!!document.querySelector(\'[data-action="cancel-ee"]\')')) throw new Error('Stop button still shown after the cancel');

  // Three settings changes wait, one of them removing this key.
  await waitText('3 changes to who controls your account are waiting');
  await waitText('Remove this exit key');
  await screenshot('changes-warning');
  await click('[data-action="go"][data-to="changes"]');
  await screenshot('changes');
  await click('[data-action="cancel-change"][data-change="4"]');
  await waitText('The change is cancelled');
  if (await js<number>(`document.querySelectorAll('[data-action="cancel-change"]').length`) !== 2) throw new Error('expected two changes left');
  await click('[data-to="home"]');

  // First exit with a never-swept destination: the app asks whether it is yours.
  await click('[data-action="confirm-all"]');
  await waitText('Did you ask for these changes?');
  await click('[data-question="cancelChanges"][data-answer="no"]');
  await waitText('Is this your wallet?');
  await screenshot('confirm-first-wallet');
  await click('[data-to="home"]');

  // Freeze, then unfreeze.
  await click('[data-action="lock"][data-lock="true"]');
  await waitText('Your account is frozen. Nobody can use it');
  await screenshot('frozen');
  await click('[data-action="lock"][data-lock="false"]');
  await waitText('Before you unfreeze');
  await screenshot('unfreeze');
  await click('[data-action="cancel-and-unfreeze"]');
  await waitText('The waiting changes are cancelled and your account is unfrozen.');
  if (await js<boolean>('!!document.querySelector(\'[data-to="changes"]\')')) throw new Error('Cancelled changes are still shown');
  // With nothing waiting, unfreezing asks nothing.
  await click('[data-action="lock"][data-lock="true"]');
  await waitText('Your account is frozen. Nobody can use it');
  await click('[data-action="lock"][data-lock="false"]');
  await waitText('Your account is unfrozen.');

  // More options: prepare-only freeze, partial move, then a full single move.
  await click('[data-to="more"]');
  await waitFor('[data-action="move-open"]');
  await screenshot('more-options');
  await click('[data-action="toggle-prepare"]');
  await click('[data-action="lock"][data-lock="true"]');
  await waitText('Transaction prepared, not sent');
  await screenshot('prepared');
  await click('[data-to="more"]');
  await click('[data-action="toggle-prepare"]');

  const usdcIndex = await js<number>(`[...document.querySelectorAll('.item')].findIndex((el) => el.innerText.includes('USDC') && el.innerText.includes('5'))`);
  await click(`[data-action="move-open"][data-index="${usdcIndex}"]`);
  await js(`document.getElementById('amount').value = '1.5'`);
  await screenshot('move-one');
  await click(`[data-action="move-one"][data-index="${usdcIndex}"]`);
  await waitText('1.5 USDC moved to your safe wallet');

  // Set up a second safe wallet with the admin key: it waits 72 hours.
  await js(`document.getElementById('new-destination').value = ${JSON.stringify(fixture.newDestination)}`);
  await click('[data-action="configure"]');
  await waitText('Your new safe wallet is set up');
  await screenshot('destination-staged');
  // Block it again with the exit key.
  await click('[data-action="cancel-destination"]');
  await waitText('That wallet is blocked');
  await screenshot('destination-blocked');

  // Staged again and now past its delay: unfreezing would let it through, so it is blocked first.
  // Blocking it above froze the account, and a frozen account cannot stage one.
  await click('[data-to="home"]');
  await click('[data-action="lock"][data-lock="false"]');
  await waitText('Your account is unfrozen.');
  await click('[data-to="more"]');
  await waitFor('#new-destination');
  await js(`document.getElementById('new-destination').value = ${JSON.stringify(fixture.newDestination)}`);
  await click('[data-action="configure"]');
  await waitText('Your new safe wallet is set up');
  await click('[data-to="home"]');
  await click('[data-action="lock"][data-lock="true"]');
  await waitText('Your account is frozen. Nobody can use it');
  await click('[data-action="lock"][data-lock="false"]');
  await waitText('Change your safe wallet to');
  await screenshot('unfreeze-wallet');
  await click('[data-action="cancel-and-unfreeze"]');
  await waitText('The waiting changes are cancelled and your account is unfrozen.');
  await click('[data-to="more"]');

  // The main path: move everything.
  await click('[data-to="home"]');
  await click('[data-action="confirm-all"]');
  await waitFor('[data-action="run"]');
  await screenshot('confirm');
  await click('[data-action="run"]');
  await waitFor('.steps .done');
  await screenshot('running');
  await waitText('Your money is in your safe wallet', 240_000);
  await screenshot('done');
  await click('[data-action="save-report"]');
  await click('[data-to="home"]');
  await waitText('Your Astrolabe account is empty');
  if (await js<boolean>('!!document.querySelector(\'[data-action="confirm-all"]\')')) throw new Error('Exit button still shown on an empty account');
  await screenshot('home-after');

  // The saved file opens the same account.
  await click('[data-action="forget"]');
  await click('[data-action="pick-key"]');
  await waitText('Your Astrolabe account is empty');

  writeFileSync(join(dir, 'e2e-result.json'), JSON.stringify({ ok: true, log }, null, 2));
}

run()
  .catch(async (error: unknown) => {
    log.push(`FAILED ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    try {
      await screenshot('failure');
    } catch {
      // Window may be gone.
    }
    writeFileSync(join(dir, 'e2e-result.json'), JSON.stringify({ ok: false, log }, null, 2));
  })
  .finally(() => app.exit(0));
