'use strict';

/*
 * Screens for Astrolabe Exit. Words used everywhere, and only these:
 *   exit key        the Escape signer file
 *   safe wallet     the escape destination
 *   freeze          the compromise lock
 *   waiting transfer  a pending send or cash-out
 */

const api = window.exit;
const root = document.getElementById('app');

const ICON = {
  mail: '<svg viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="11" width="36" height="26" rx="3"/><path d="M7 13l17 13 17-13"/></svg>',
  wallet: '<svg viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M38 16V11a3 3 0 0 0-3-3H10a4 4 0 0 0 0 8h28a3 3 0 0 1 3 3v6"/><path d="M6 12v24a4 4 0 0 0 4 4h28a3 3 0 0 0 3-3v-6"/><path d="M43 25v8H34a4 4 0 0 1 0-8z"/></svg>',
  exit: '<svg viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6H8v36h12"/><path d="M18 24h24"/><path d="M33 15l9 9-9 9"/></svg>',
  freeze: '<svg viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M16 3v26M4.7 9.5l22.6 13M4.7 22.5l22.6-13"/><path d="M12 5l4 4 4-4M12 27l4-4 4 4"/></svg>',
  unfreeze: '<svg viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="14" width="20" height="14" rx="2"/><path d="M11 14V9a5 5 0 0 1 9.6-2"/></svg>',
  check: '<svg viewBox="0 0 40 40" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21l8 8 16-17"/></svg>',
  key: '<svg viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="15" cy="24" r="8"/><path d="M23 24h20M37 24v7M43 24v5"/></svg>',
};

/**
 * The route this app takes: your exit key, straight to your safe wallet, with
 * no Astrolabe in between. The web app draws the same picture; Emergency Exit's
 * has Astrolabe in the middle.
 */
function route() {
  return `<div class="route" role="img" aria-label="Your exit key goes straight to your safe wallet, without Astrolabe.">
    <span class="node key">${ICON.key}<small>Your exit key</small></span>
    <span class="arrow"><i></i><small>without Astrolabe</small></span>
    <span class="node">${ICON.wallet}<small>Safe wallet</small></span>
  </div>`;
}
const eeMark = `<span class="ee-mark">${ICON.mail}</span>`;

const state = {
  screen: 'welcome',
  network: null,
  view: null,          // overview from the main process
  unfinished: null,    // outcome of an earlier unfinished run
  error: null,
  busyText: null,
  report: null,
  decision: null,      // { action, pendingDestination } chosen on the confirm screen
  prepareOnly: false,
  prepared: null,
  moveTarget: null,
  qr: null,
  accounts: [],
  keyAddress: null,
  lookup: null,
};

// ---------------------------------------------------------------- helpers

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function chunks(address) {
  return esc(address).match(/.{1,4}/g).map((part) => `<span>${part}</span>`).join('');
}

function addressBlock(address, { warn = false, small = false } = {}) {
  return `<div class="wallet${warn ? ' warn' : ''}"><div class="addr${small ? ' small' : ''}" aria-label="${esc(address)}">${chunks(address)}</div></div>`;
}

/** Twelve word boxes, refilled from state after an error. */
function wordInputs() {
  const values = state.wordInputs ?? Array(12).fill('');
  const cells = values.map((value, i) => `<li><label for="w${i + 1}">${i + 1}</label><input type="text" id="w${i + 1}" class="word-input mono" data-index="${i}" value="${esc(value)}" autocomplete="off" autocapitalize="off" spellcheck="false" ${i === (state.wordFocus ?? 0) ? 'autofocus' : ''}></li>`).join('');
  return `<ol class="word-inputs">${cells}</ol>`;
}

function short(address) {
  return address ? `${address.slice(0, 4)}…${address.slice(-4)}` : '';
}

function formatUnits(raw, decimals) {
  const value = BigInt(raw);
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  let fraction = (value % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  const shown = Math.min(fraction.length, decimals > 6 ? 6 : decimals);
  if (whole > 0n || fraction.slice(0, shown).replace(/0/g, '')) fraction = fraction.slice(0, shown);
  const wholeText = whole.toLocaleString('en-US');
  return fraction ? `${wholeText}.${fraction}` : wholeText;
}

function parseUnits(text, decimals) {
  const clean = text.trim().replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  const [whole, fraction = ''] = clean.split('.');
  if (fraction.length > decimals) return null;
  return (BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0') || '0')).toString();
}

const sol = (lamports) => formatUnits(lamports, 9);

function when(iso) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function fromNow(iso) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'now';
  const minutes = Math.ceil(ms / 60_000);
  if (minutes >= 48 * 60) return `in about ${Math.round(minutes / 1440)} days`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `in ${rest} min`;
  return rest ? `in ${hours} h ${rest} min` : `in ${hours} h`;
}

/** Every balance the exit would move, as people read it. */
function holdings(view) {
  const list = [];
  for (const account of view.accounts) {
    if (BigInt(account.spendableLamports) > 0n) {
      list.push({ label: 'SOL', amount: sol(account.spendableLamports), kind: 'sol', accountIndex: account.index, raw: account.spendableLamports, decimals: 9 });
    }
  }
  const seen = new Set();
  for (const token of view.tokens) {
    const key = `${token.accountIndex}:${token.mint}`;
    const extra = seen.has(key);
    seen.add(key);
    list.push({ label: token.label, amount: formatUnits(token.rawAmount, token.decimals), kind: 'token', frozen: token.frozen, ...token, raw: token.rawAmount, extra });
  }
  return list;
}

/** One line per token, however many accounts hold it. */
function totals(view) {
  const byToken = new Map();
  for (const item of holdings(view)) {
    const key = `${item.kind}:${item.mint ?? 'sol'}:${item.frozen ? 'frozen' : ''}`;
    const entry = byToken.get(key) ?? { label: item.label, decimals: item.decimals, raw: 0n, frozen: item.frozen, subAccounts: new Set() };
    entry.raw += BigInt(item.raw);
    if (item.accountIndex > 0) entry.subAccounts.add(item.accountIndex);
    byToken.set(key, entry);
  }
  return [...byToken.values()].map((entry) => ({ ...entry, amount: formatUnits(entry.raw, entry.decimals) }));
}

function waiting(view) {
  return [
    ...view.pending.sends.map((item) => ({ ...item, kind: 'send', amount: item.recipientGrossAmount, to: item.destinationOwner })),
    ...view.pending.offramps.map((item) => ({ ...item, kind: 'offramp', to: null })),
  ];
}

/** The destination picture: which wallet, and whether someone must vouch for a waiting change. */
function destinationStatus(view) {
  const d = view.destination;
  if (!d.active && !d.pending) return { kind: 'none' };
  if (!d.active) return { kind: 'not-ready', pending: d.pending, at: d.pendingActivatesAt };
  if (d.pending && d.pendingMatured && !d.stored) return { kind: 'first', wallet: d.active };
  if (d.pending && d.pendingMatured) return { kind: 'changed', wallet: d.active, previous: d.stored, at: d.pendingActivatesAt };
  if (d.pending) return { kind: 'change-waiting', wallet: d.active, pending: d.pending, at: d.pendingActivatesAt };
  return { kind: 'set', wallet: d.active };
}

function needsFees(view) {
  return BigInt(view.feePayerLamports) < BigInt(view.estimatedFeeLamports);
}

// ---------------------------------------------------------------- actions

async function call(promise, busyText) {
  state.error = null;
  if (busyText) {
    state.busyText = busyText;
    render();
  }
  const result = await promise;
  state.busyText = null;
  if (!result.ok) {
    state.error = result.error;
    render();
    return null;
  }
  return result.value;
}

function afterLookup(value) {
  if (!value || value.status === 'cancelled') {
    render();
    return;
  }
  state.lookup = value.status;
  if (value.status === 'ready') {
    state.view = value.overview;
    state.unfinished = value.unfinished;
    go('home');
  } else if (value.status === 'choose') {
    state.accounts = value.accounts;
    go('choose');
  } else {
    state.keyAddress = value.key;
    go('not-found');
  }
}

async function refresh() {
  const view = await call(api.refresh(), 'Checking your account…');
  if (view) state.view = view;
  return view;
}

function go(screen) {
  state.screen = screen;
  state.error = null;
  render();
  root.focus();
  window.scrollTo(0, 0);
}

/** Runs a single chain action, then shows either the prepared transaction or the refreshed account. */
async function single(promise, busyText, doneText) {
  const result = await call(promise, busyText);
  if (!result) return;
  if (typeof doneText === 'function') doneText = doneText(result);
  if (result.cancelled) return render();
  if (result.preparedTransaction) {
    state.prepared = result.preparedTransaction;
    go('prepared');
    return;
  }
  await refresh();
  state.flash = doneText;
  render();
}

// ---------------------------------------------------------------- screens

function pageHeader(right = '') {
  return `<div class="top"><span class="name"><span class="mark-key">${ICON.key}</span>Astrolabe Exit</span>${right}</div>`;
}

function errorBox() {
  if (!state.error) return '';
  const { message, detail, code } = state.error;
  const fix = {
    'fee-funds': '<p>Add a little SOL to your exit key, then try again.</p><div class="row"><button class="plain" data-action="show-fees">Show me how</button></div>',
    offline: '',
    'not-a-key': '<p>Your exit key is a small file you saved when you set up this app. It usually ends in <span class="mono">.json</span>.</p>',
  }[code] ?? '';
  return `<div class="error" role="alert"><strong>${esc(message)}</strong>${fix}${detail ? `<details><summary>Technical details</summary><pre>${esc(detail)}</pre></details>` : ''}</div>`;
}

function busy() {
  return `${pageHeader()}<div class="spinner" role="status" aria-label="Working"></div><h1>${esc(state.busyText)}</h1><p class="lead">This can take up to a minute. Keep this window open.</p>`;
}

const screens = {
  welcome() {
    const net = state.network;
    return `${pageHeader()}
      <h1>Move your money out of Astrolabe</h1>
      <p class="lead">This app sends everything in your Astrolabe account to your own safe wallet. It works even when the Astrolabe website and app are down.</p>
      ${errorBox()}
      <div class="actions">
        <button class="exit" data-action="pick-key" autofocus>${ICON.key}<span>Open my exit key</span></button>
        <p class="explain">Your exit key is the file you saved when you set up this app. You can also drag it onto this window.</p>
        <div class="row"><button class="plain" data-action="go" data-to="words">Type my 12 backup words instead</button></div>
      </div>
      <div class="setup-callout">
        <h2>Setting up for the first time?</h2>
        <p>Create the exit key you would use in an emergency. It takes about five minutes, and nothing is sent anywhere.</p>
        <button class="second" data-action="go" data-to="setup-intro">${ICON.key}<span>Create my exit key</span></button>
      </div>
      <p class="quiet footer">Connected to ${net && net.isLocal ? 'a local test network' : 'Solana'}. <button class="link" data-action="network">Change network</button></p>`;
  },

  'not-found'() {
    const notExit = state.lookup === 'not-exit-key';
    return `${pageHeader()}
      <h1>${notExit ? 'This key cannot use Astrolabe Exit' : 'No Astrolabe account uses this key'}</h1>
      <p class="lead">${notExit
        ? 'This key belongs to an Astrolabe account, but it is not the exit key. Look for the file you saved when you set up this app.'
        : 'Check that you opened your exit key, not another file. If you only just created this key, it has to be added to your account in Astrolabe first. If you know your account address, you can enter it instead.'}</p>
      <p class="quiet">Key opened: <span class="mono">${esc(short(state.keyAddress))}</span></p>
      ${errorBox()}
      <div class="row">
        <button class="plain" data-action="pick-key">Open a different file</button>
        <button class="plain" data-action="go" data-to="manual">Enter my account address</button>
      </div>
      <p class="quiet footer"><button class="link" data-action="network">Change network</button></p>`;
  },

  words() {
    return `${pageHeader()}
      <h1>Type your 12 backup words</h1>
      <p class="lead">Type them in the order on your paper. You can paste all 12 into the first box.</p>
      ${errorBox()}
      ${wordInputs()}
      <button class="exit" data-action="open-words">${ICON.key}<span>Open with these words</span></button>
      <p class="row"><button class="link" data-action="go" data-to="welcome">Go back</button></p>`;
  },

  'setup-intro'() {
    return `${pageHeader()}
      <h1>Create your exit key</h1>
      <p class="lead">Your exit key lets you move your money out of Astrolabe on your own, even if the Astrolabe website and app stop working.</p>
      ${route()}
      <div class="note calm"><strong>It can only send money to your safe wallet</strong><p>Your safe wallet is a wallet you own, outside Astrolabe. Even someone who steals your exit key cannot send your money anywhere else.</p></div>
      <h2>What you will do</h2>
      <ol class="steps">
        <li><span class="mark">1</span><span>Write down 12 backup words</span></li>
        <li><span class="mark">2</span><span>Save your exit key file on this computer</span></li>
        <li><span class="mark">3</span><span>Choose your safe wallet</span></li>
        <li><span class="mark">4</span><span>Add both to your account in Astrolabe</span></li>
      </ol>
      <p>The key is made here, on this computer. It is never sent to Astrolabe.</p>
      ${errorBox()}
      <button class="exit" data-action="setup-create">${ICON.key}<span>Create my exit key</span></button>
      <p class="row"><button class="link" data-action="go" data-to="welcome">Go back</button></p>`;
  },

  'setup-words'() {
    const words = state.setupWords;
    return `${pageHeader()}
      <h1>Write down these 12 words</h1>
      <p class="lead">They are a backup of your exit key. If you lose the file, you can type them into this app instead.</p>
      <ol class="wordgrid">${words.map((word, i) => `<li><span class="n">${i + 1}</span><span class="w">${esc(word)}</span></li>`).join('')}</ol>
      <div class="note"><strong>Write them on paper, in this order</strong><p>Do not take a photo of them or save them online. Never type them into a website or a wallet app.</p></div>
      ${errorBox()}
      <div class="row"><button class="plain" data-action="setup-print">Print them instead</button></div>
      <div class="actions">
        <button class="exit" data-action="go" data-to="setup-save">${ICON.check}<span>I have written them down</span></button>
      </div>`;
  },

  'setup-save'() {
    return `${pageHeader()}
      <h1>Save your exit key file</h1>
      <p class="lead">Save it where you will find it again, such as your Documents folder. If you have a USB stick, keep a copy there too.</p>
      <p>The file and your 12 words are the same key. Either one is enough to use this app.</p>
      ${errorBox()}
      <button class="exit" data-action="setup-save">${ICON.key}<span>Save exit key file</span></button>`;
  },

  'setup-wallet'() {
    return `${pageHeader()}
      <h1>Where should your money go?</h1>
      <p class="lead">In an emergency, your exit key sends everything to your safe wallet. It has to be a wallet only you control, outside Astrolabe.</p>
      ${errorBox()}
      <div class="choices">
        <button class="second" data-action="wallet-create">${ICON.key}<span>Make a safe wallet on paper</span></button>
        <p class="explain">This app makes a wallet and gives you 12 words to print or write down. Only the paper can open it. Nothing about it is saved on this computer.</p>
        <button class="second" data-action="wallet-own">${ICON.check}<span>I already have a wallet app</span></button>
        <p class="explain">Use a wallet app on your phone, such as Phantom or Solflare. You will paste its receiving address into Astrolabe.</p>
      </div>
      <div class="note"><strong>Do not use a wallet on this computer, or an exchange</strong><p>Someone who gets into this computer could then take both your exit key and your safe wallet. An exchange may not credit every token sent to it.</p></div>`;
  },

  'wallet-words'() {
    const words = state.walletWords;
    return `${pageHeader()}
      <h1>Write down your safe wallet's 12 words</h1>
      <p class="lead">These words open your safe wallet. They are different from your exit key words. After an exit, you type them into a wallet app to use your money.</p>
      <ol class="wordgrid">${words.map((word, i) => `<li><span class="n">${i + 1}</span><span class="w">${esc(word)}</span></li>`).join('')}</ol>
      <div class="note"><strong>This paper is the only copy</strong><p>Keep it in a different place from your exit key. Do not take a photo of it or save it online. If you print it, print on paper: do not save it as a PDF.</p></div>
      ${errorBox()}
      <div class="row"><button class="plain" data-action="wallet-print">Print them instead</button></div>
      <div class="actions">
        <button class="exit" data-action="go" data-to="wallet-confirm">${ICON.check}<span>I have written them down</span></button>
      </div>
      <p class="row"><button class="link" data-action="wallet-back">Choose a different kind of safe wallet</button></p>`;
  },

  'wallet-confirm'() {
    return `${pageHeader()}
      <h1>Type the 12 words from your paper</h1>
      <p class="lead">This checks that your paper is right. It is the only way to open your safe wallet, so a wrong word now would lock you out later.</p>
      ${errorBox()}
      ${wordInputs()}
      <button class="exit" data-action="wallet-confirm">${ICON.check}<span>Check my paper</span></button>
      <p class="row"><button class="link" data-action="go" data-to="wallet-words">Show the words again</button></p>`;
  },

  'setup-register'() {
    return `${pageHeader()}
      ${state.flash ? `<div class="note calm" role="status"><strong>${esc(state.flash)}</strong></div>` : ''}
      <h1>Add your exit key to Astrolabe</h1>
      ${route()}
      <p class="lead">Astrolabe needs to know this exit key is yours. In Astrolabe, open <strong>Settings</strong> and turn on <strong>Advanced features</strong> (in <strong>Advanced Settings</strong>). Then, under <strong>Account recovery setup</strong>, find <strong>Exit key</strong>. Paste this exit key, choose <strong>Add exit key</strong> and confirm with your passkey. Then, in the same place, set your safe wallet and choose <strong>Set safe wallet</strong>. This is not your Recovery Address: never paste the exit key there.</p>
      <h2>Your exit key</h2>
      ${addressBlock(state.setupAddress)}
      ${state.qr ? `<img class="qr" src="${state.qr}" alt="QR code of the exit key address">` : ''}
      <div class="row"><button class="plain" data-action="copy" data-text="${esc(state.setupAddress)}">Copy exit key</button></div>
      <p class="quiet">This is the key's public address, not a secret. It is safe to paste into Astrolabe.</p>
      <h2>Your safe wallet</h2>
      ${state.safeWallet
        ? `${addressBlock(state.safeWallet)}
      <div class="row"><button class="plain" data-action="copy" data-text="${esc(state.safeWallet)}">Copy safe wallet</button></div>
      <p class="quiet">Your paper safe wallet. Paste this address into Astrolabe as your safe wallet. It is also printed on your paper.</p>`
        : '<p>In your wallet app, choose <strong>Receive</strong> and copy your Solana address. Paste it into Astrolabe as your safe wallet.</p>'}
      ${state.notYet ? '<div class="note"><strong>Not added yet</strong><p>Add it in Astrolabe and confirm with your passkey, then check again. It can take a minute to show up.</p></div>' : ''}
      ${errorBox()}
      <div class="actions">
        <button class="exit" data-action="setup-check">${ICON.check}<span>Check that it is added</span></button>
      </div>
      <p class="footer"><button class="link" data-action="setup-later">I will finish this later</button></p>`;
  },

  manual() {
    return `${pageHeader()}
      <h1>Enter your account address</h1>
      <p class="lead">This is the long address of your Astrolabe account, not of your safe wallet. Astrolabe support can tell you what it is.</p>
      ${errorBox()}
      <label for="settings">Account address</label>
      <input type="text" id="settings" class="mono" autocomplete="off" spellcheck="false">
      <div class="row">
        <button class="plain" data-action="manual-open">Continue</button>
        <button class="link" data-action="go" data-to="welcome">Start again</button>
      </div>`;
  },

  choose() {
    return `${pageHeader()}
      <h1>Which account?</h1>
      <p class="lead">This exit key works for more than one Astrolabe account.</p>
      ${state.accounts.map((account) => `<button class="second" data-action="choose" data-account="${esc(account)}"><span class="mono">${esc(account)}</span></button>`).join('')}`;
  },

  home() {
    const view = state.view;
    const dest = destinationStatus(view);
    const items = totals(view);
    const queue = waiting(view);
    const movable = items.filter((item) => !item.frozen);
    let walletSection;
    if (dest.kind === 'none') {
      walletSection = `<div class="note bad"><strong>No safe wallet is set up</strong><p>Your money cannot leave with this key until a safe wallet is set up. You can still freeze your account so nobody else can use it.</p></div>`;
    } else if (dest.kind === 'not-ready') {
      walletSection = `<h2>Your safe wallet</h2>${addressBlock(dest.pending, { warn: true })}
        <div class="note"><strong>Ready ${esc(fromNow(dest.at))}</strong><p>For your protection, a new safe wallet starts working 72 hours after it is added. It becomes usable on ${esc(when(dest.at))}. Until then, you can freeze your account.</p></div>`;
    } else {
      walletSection = `<h2>Your money goes to your safe wallet</h2>${addressBlock(dest.wallet)}
        <p class="quiet">Check that this matches the address of the wallet you own.</p>`;
      if (dest.kind === 'changed') {
        walletSection += `<div class="note"><strong>Your safe wallet was changed on ${esc(when(dest.at))}</strong><p>It used to be <span class="mono">${esc(short(dest.previous))}</span>. You will be asked to confirm the new one before anything moves.</p></div>`;
      }
      if (dest.kind === 'change-waiting') {
        walletSection += `<div class="note"><strong>Someone asked to change your safe wallet</strong><p>The new wallet would be <span class="mono">${esc(short(dest.pending))}</span>, starting ${esc(when(dest.at))}. If this was not you, block it in More options. Moving your money now still goes to the wallet shown above.</p></div>`;
      }
    }

    const balanceRows = items.length
      ? `<table class="balances"><tbody>${items.map((item) => `<tr><td>${esc(item.label)}${item.frozen ? '<span class="sub">Frozen by its issuer. This app cannot move it.</span>' : ''}${item.subAccounts.size ? `<span class="sub">Includes sub-account ${[...item.subAccounts].join(', ')}</span>` : ''}</td><td>${esc(item.amount)}</td></tr>`).join('')}</tbody></table>`
      : '<p>Your Astrolabe account is empty. There is nothing to move.</p>';

    const stranded = view.stranded.length
      ? `<div class="note calm"><strong>Not moved by this app</strong><p>${view.stranded.map(esc).join('<br>')}</p><p>These are investments, not balances. Close them in Astrolabe, or use Emergency Exit in the Astrolabe app.</p></div>`
      : '';

    const queueSection = queue.length
      ? `<div class="note"><strong>${queue.length === 1 ? '1 transfer is' : `${queue.length} transfers are`} waiting to go out</strong><p>${queue.map((item) => `${esc(formatUnits(item.amount, item.decimals))} ${esc(item.label)} ${item.kind === 'offramp' ? 'to a bank cash-out' : `to <span class="mono">${esc(short(item.to))}</span>`}, sending ${esc(item.mature ? 'any moment' : when(item.executableAt))}`).join('<br>')}</p><p>Moving everything stops these first.</p></div>`
      : '';

    const queueUnknown = view.pending.unknown
      ? '<div class="note"><strong>We could not check for waiting transfers</strong><p>The network was busy. Moving everything checks again and stops any it finds.</p></div>'
      : '';
    const ee = view.emergencyExit;
    let eeSection = '';
    if (ee && ee.status === 'pending' && ee.cancellable) {
      eeSection = `<div class="note bad"><strong>${eeMark}An Emergency Exit is under way</strong><p>It was started ${ee.startedAt ? `on ${esc(when(ee.startedAt))}` : 'recently'}. On ${esc(when(ee.cancelDeadline))} (${esc(fromNow(ee.cancelDeadline))}) it starts moving your money to the recovery address set up in Astrolabe. If you did not start it, stop it now.</p></div>
        <button class="second danger" data-action="cancel-ee"><span>Stop the Emergency Exit</span></button>
        <p class="explain">Your money stays where it is. You can still move it to your safe wallet afterwards.</p>`;
    } else if (ee && ee.blocksSweeps) {
      eeSection = `<div class="note calm"><strong>${eeMark}An Emergency Exit is moving your money</strong><p>It sends your money to the recovery address set up in Astrolabe. Its waiting period has ended, so it can no longer be stopped, and this app cannot move money while it runs.</p></div>`;
    } else if (ee && ee.requestOpen && ee.cancellable) {
      eeSection = `<div class="note"><strong>${eeMark}Someone asked for an Emergency Exit</strong><p>A request was opened ${ee.requestedAt ? `on ${esc(when(ee.requestedAt))}` : 'recently'}. Nothing has moved. If you did not ask for it, withdraw it.</p></div>
        <button class="second danger" data-action="cancel-ee"><span>Withdraw the Emergency Exit request</span></button>`;
    }
    const canMove = !(ee && ee.blocksSweeps) && ['set', 'first', 'changed', 'change-waiting'].includes(dest.kind) && (movable.length > 0 || queue.length > 0);
    const lockButton = view.compromiseLocked
      ? `<button class="second" data-action="lock" data-lock="false">${ICON.unfreeze}<span>Unfreeze my account</span></button><p class="explain">Lets your account be used again in Astrolabe.</p>`
      : `<button class="second" data-action="lock" data-lock="true">${ICON.freeze}<span>Freeze my account</span></button><p class="explain">Stops anyone from using your account. Nothing moves. You can unfreeze it later.</p>`;

    return `${pageHeader(`<button class="link" data-action="forget">Close key</button>`)}
      ${view.compromiseLocked ? '<p><span class="pill">Your account is frozen</span></p>' : ''}
      ${state.flash ? `<div class="note calm" role="status"><strong>${esc(state.flash)}</strong></div>` : ''}
      ${state.unfinished ? `<div class="note"><strong>Your last exit did not finish</strong><p>Press the green button to pick up where it stopped. Nothing is sent twice.</p></div>` : ''}
      ${errorBox()}
      ${eeSection}
      ${walletSection}
      <h2>In your Astrolabe account</h2>
      ${balanceRows}
      ${stranded}
      ${queueSection}
      ${queueUnknown}
      <div class="actions">
        ${canMove ? `<button class="exit" data-action="confirm-all">${ICON.exit}<span>Move everything to my safe wallet</span></button>
        <p class="explain">Freezes your account first, stops waiting transfers, then moves every balance.</p>` : ''}
        ${lockButton}
      </div>
      <p class="footer"><button class="link" data-action="go" data-to="more">More options</button>
      <button class="link spaced" data-action="refresh">Check again</button></p>`;
  },

  fees() {
    const view = state.view;
    const need = BigInt(view.estimatedFeeLamports) - BigInt(view.feePayerLamports);
    return `${pageHeader()}
      <h1>Add a little SOL to pay network fees</h1>
      <p class="lead">Every step costs the Solana network a small fee. Your exit key pays it, and right now it has ${esc(sol(view.feePayerLamports))} SOL.</p>
      <div class="note calm"><strong>Send at least ${esc(sol(need > 0n ? need : 0n))} SOL to your exit key</strong><p>Use any wallet or exchange. This is a fee, not a deposit. It does not go to Astrolabe.</p></div>
      ${addressBlock(view.feePayer)}
      ${state.qr ? `<img class="qr" src="${state.qr}" alt="QR code of the exit key address">` : ''}
      <div class="row">
        <button class="plain" data-action="copy" data-text="${esc(view.feePayer)}">Copy address</button>
        <button class="plain" data-action="fees-check">I have sent it. Check again</button>
      </div>
      ${errorBox()}
      <p class="quiet footer">Someone else can pay instead, if they give you their key file. <button class="link" data-action="fee-payer">Use another key to pay</button></p>
      <p><button class="link" data-action="go" data-to="home">Go back</button></p>`;
  },

  confirm() {
    const view = state.view;
    const dest = destinationStatus(view);
    const items = totals(view).filter((item) => !item.frozen);
    const queue = waiting(view);
    const needsAnswer = view.destination.pending !== null;
    const target = dest.wallet;
    const steps = [];
    if (!view.compromiseLocked) steps.push('Your account is frozen, so nobody else can use it.');
    if (queue.length) steps.push(`${queue.length === 1 ? 'The waiting transfer is' : `All ${queue.length} waiting transfers are`} stopped.`);
    if (items.length) steps.push(`${items.map((item) => `${item.amount} ${item.label}`).join(', ')} ${items.length === 1 ? 'moves' : 'move'} to this wallet.`);

    if (needsAnswer && dest.kind === 'change-waiting') {
      return `${pageHeader()}
        <h1>Was this change to your safe wallet yours?</h1>
        <p class="lead">Someone asked on ${esc(when(new Date(new Date(dest.at).getTime() - 72 * 3_600_000).toISOString()))} to send your money to this wallet instead:</p>
        ${addressBlock(dest.pending, { warn: true })}
        <p>Your money will go to your current safe wallet, <span class="mono">${esc(short(dest.wallet))}</span>, either way.</p>
        <div class="actions">
          <button class="second danger" data-action="run" data-decision="cancel" data-pending="${esc(dest.pending)}"><span>No, block this change and move everything</span></button>
          <button class="second" data-action="run" data-decision="keep" data-pending="${esc(dest.pending)}"><span>Yes, I made this change. Move everything</span></button>
          <p class="row"><button class="link" data-action="go" data-to="home">Go back</button></p>
        </div>`;
    }

    return `${pageHeader()}
      <h1>${needsAnswer ? 'Is this your wallet?' : 'Move everything to this wallet?'}</h1>
      <p class="lead">${dest.kind === 'changed'
        ? `Your safe wallet was changed on ${esc(when(dest.at))}. Only continue if you made that change.`
        : 'Compare it with the wallet you own. The first and last characters are the quickest check.'}</p>
      ${addressBlock(target)}
      <h2>What happens</h2>
      <ol class="steps">${steps.map((text, i) => `<li><span class="mark">${i + 1}</span><span>${esc(text)}</span></li>`).join('')}</ol>
      <button class="exit" data-action="run" ${needsAnswer ? `data-decision="keep" data-pending="${esc(view.destination.pending)}"` : ''}>${ICON.exit}<span>${needsAnswer ? 'Yes, this is my wallet. Move everything' : 'Yes, move everything'}</span></button>
      ${needsAnswer ? `<button class="second danger" data-action="run" data-decision="cancel" data-pending="${esc(view.destination.pending)}"><span>No, I do not recognise this wallet</span></button>
        <p class="explain">We will block this wallet and freeze your account. ${dest.kind === 'changed' ? `Your money then goes to your earlier safe wallet, <span class="mono">${esc(short(dest.previous))}</span>.` : 'Your money stays in Astrolabe, frozen, until a new safe wallet is set up.'}</p>` : ''}
      <p class="row"><button class="link" data-action="go" data-to="home">Go back</button></p>`;
  },

  running() {
    const report = state.report;
    const plan = state.plan ?? {};
    const phases = [
      { name: 'Freeze your account', phases: ['lock'] },
      { name: 'Settle your safe wallet', phases: ['cancel-escape-destination'], show: plan.decision },
      { name: 'Stop waiting transfers', phases: ['cancel-send', 'cancel-offramp'], show: plan.queue },
      { name: 'Move your tokens', phases: ['sweep-config', 'sweep-token'] },
      { name: 'Move your SOL', phases: ['sweep-sol'] },
      { name: 'Check that everything arrived', phases: ['verification'] },
    ].filter((step) => step.show !== false);
    const ops = report ? report.operations.filter((op) => op.attempt === report.attempt) : [];
    const statuses = phases.map((step, i) => {
      const mine = ops.filter((op) => step.phases.includes(op.phase));
      const later = ops.some((op) => phases.slice(i + 1).some((next) => next.phases.includes(op.phase)));
      if (mine.some((op) => op.status === 'failed')) return 'failed';
      if (later || (mine.length && report && report.outcome !== 'running')) return 'done';
      if (mine.length) return 'doing';
      return 'waiting';
    });
    // The first step not yet finished is the one in progress.
    const current = statuses.findIndex((status) => status === 'waiting' || status === 'doing');
    if (current >= 0 && !statuses.includes('doing')) statuses[current] = 'doing';
    const rows = phases.map((step, i) => {
      const status = statuses[i];
      const mark = status === 'done' ? '✓' : status === 'failed' ? '!' : String(i + 1);
      return `<li class="${status}"><span class="mark">${mark}</span><span>${esc(step.name)}</span></li>`;
    }).join('');
    return `${pageHeader()}
      <h1>Moving your money</h1>
      <p class="lead">Keep this window open. This usually takes about a minute.</p>
      <ol class="steps" aria-live="polite">${rows}</ol>`;
  },

  done() {
    const report = state.report;
    const view = state.view;
    const left = totals(view).filter((item) => !item.frozen);
    const ok = report.outcome === 'complete' && left.length === 0;
    const failed = report.operations.filter((op) => op.attempt === report.attempt && op.status === 'failed');
    const held = report.operations.some((op) => op.attempt === report.attempt && op.status === 'skipped' && /destination/i.test(op.error ?? ''));
    const dest = destinationStatus(view);
    const arrivedAt = report.destination ?? dest.wallet;
    if (ok) {
      return `${pageHeader()}
        <div class="done-mark">${ICON.check}</div>
        <h1>Your money is in your safe wallet</h1>
        ${arrivedAt ? addressBlock(arrivedAt) : ''}
        <p class="lead">Open that wallet to see it. Your Astrolabe account stays frozen, so nobody can use it.</p>
        <div class="row">
          ${view.isLocal ? '' : `<button class="plain" data-action="explorer" data-kind="account" data-value="${esc(arrivedAt)}">See it on Solscan</button>`}
          <button class="plain" data-action="save-report">Save a record</button>
          <button class="plain" data-action="go" data-to="home">Done</button>
        </div>`;
    }
    const noWallet = !dest.wallet;
    return `${pageHeader()}
      <h1>${noWallet ? 'Your account is frozen. Your money has not moved' : 'Some of your money did not move'}</h1>
      <p class="lead">${noWallet
        ? 'There is no safe wallet to send it to now. Your money is safe in Astrolabe while the account is frozen. A new safe wallet needs your admin key: see More options, or contact Astrolabe support.'
        : 'What did move is safe in your wallet. You can try again: finished steps are not repeated.'}</p>
      ${left.length ? `<h2>Still in your Astrolabe account</h2><table class="balances"><tbody>${left.map((item) => `<tr><td>${esc(item.label)}</td><td>${esc(item.amount)}</td></tr>`).join('')}</tbody></table>` : ''}
      ${failed.length ? `<div class="error"><strong>${failed.length === 1 ? 'One step' : `${failed.length} steps`} did not go through</strong><details><summary>Technical details</summary><pre>${esc(failed.map((op) => `${op.phase} ${op.target}: ${op.error ?? ''}`).join('\n'))}</pre></details></div>` : ''}
      ${held && !noWallet ? '<div class="note"><strong>Your safe wallet needs a decision</strong><p>Go back and answer whether the safe wallet is yours.</p></div>' : ''}
      ${errorBox()}
      ${noWallet ? '' : `<button class="exit" data-action="confirm-all">${ICON.exit}<span>Try again</span></button>`}
      <div class="row">
        <button class="plain" data-action="save-report">Save a record</button>
        <button class="plain" data-action="go" data-to="home">Back to my account</button>
      </div>`;
  },

  prepared() {
    return `${pageHeader()}
      <h1>Transaction prepared, not sent</h1>
      <p class="lead">This is signed and ready. Anyone can submit it to the Solana network for you. It expires in about a minute.</p>
      <textarea readonly aria-label="Signed transaction">${esc(state.prepared)}</textarea>
      <div class="row">
        <button class="plain" data-action="copy" data-text="${esc(state.prepared)}">Copy</button>
        <button class="plain" data-action="go" data-to="more">Back</button>
      </div>`;
  },

  more() {
    const view = state.view;
    const items = holdings(view);
    const queue = waiting(view);
    const d = view.destination;
    const target = state.moveTarget;
    const moveRows = items.map((item, i) => {
      const open = target === i;
      return `<div class="item"><span><strong>${esc(item.amount)} ${esc(item.label)}</strong>${item.extra ? ' <span class="quiet">extra account</span>' : ''}${item.accountIndex > 0 ? ` <span class="quiet">sub-account ${item.accountIndex}</span>` : ''}</span>
        ${item.frozen ? '<span class="quiet">Frozen by its issuer</span>' : open ? '' : `<button class="plain small" data-action="move-open" data-index="${i}" ${d.active ? '' : 'disabled'}>Move</button>`}</div>
        ${open ? `<div><label for="amount">Amount to move (${esc(item.label)})</label><input type="text" id="amount" value="${esc(item.amount.replace(/,/g, ''))}" inputmode="decimal">
          <div class="row"><button class="plain" data-action="move-one" data-index="${i}">Move to my safe wallet</button><button class="link" data-action="move-close">Cancel</button></div></div>` : ''}`;
    }).join('') || '<p>Nothing to move.</p>';

    return `${pageHeader(`<button class="link" data-action="go" data-to="home">Back</button>`)}
      <h1>More options</h1>
      ${state.flash ? `<div class="note calm" role="status"><strong>${esc(state.flash)}</strong></div>` : ''}
      ${errorBox()}

      <details class="section" open><summary>Move one balance</summary><div>
        <p class="quiet">Moves only what you choose. It does not freeze your account or stop waiting transfers.</p>
        ${moveRows}
      </div></details>

      <details class="section"${queue.length ? ' open' : ''}><summary>Stop a waiting transfer (${queue.length})</summary><div>
        ${queue.map((item) => `<div class="item"><span>${esc(formatUnits(item.amount, item.decimals))} ${esc(item.label)} ${item.kind === 'offramp' ? 'to a bank cash-out' : `to <span class="mono">${esc(short(item.to))}</span>`}<br><span class="quiet">Sends ${esc(item.mature ? 'any moment' : when(item.executableAt))}</span></span>
          <button class="plain small" data-action="cancel-pending" data-kind="${item.kind}" data-address="${esc(item.address)}">Stop it</button></div>`).join('') || '<p>No transfers are waiting.</p>'}
      </div></details>

      <details class="section"${d.pending ? ' open' : ''}><summary>Safe wallet</summary><div>
        ${d.active ? `<p>Your money goes to:</p>${addressBlock(d.active, { small: true })}` : '<p>No safe wallet is active.</p>'}
        ${d.pending ? `<div class="note"><strong>${d.pendingMatured ? 'Recently changed to' : 'Waiting change'}: <span class="mono">${esc(short(d.pending))}</span></strong><p>${d.pendingMatured ? 'Took effect' : 'Takes effect'} ${esc(when(d.pendingActivatesAt))}. If you did not make this change, block it.${d.pendingMatured && !view.compromiseLocked ? ' Because it already took effect, blocking it also freezes your account.' : ''}</p>
          <div class="row"><button class="plain" data-action="cancel-destination" data-address="${esc(d.pending)}">Block this wallet</button></div></div>` : ''}
        <label for="new-destination">Set up a new safe wallet</label>
        <input type="text" id="new-destination" class="mono" placeholder="Wallet address" autocomplete="off" spellcheck="false">
        <p class="quiet">This needs your admin key, not your exit key. The new wallet starts working after 72 hours.</p>
        <div class="row"><button class="plain" data-action="configure">Choose admin key and set up</button></div>
      </div></details>

      <details class="section"${view.emergencyExit && view.emergencyExit.cancellable ? ' open' : ''}><summary>${eeMark}Emergency Exit</summary><div>
        ${!view.emergencyExit ? '<p>Emergency Exit is not set up on this account.</p>'
          : view.emergencyExit.cancellable
            ? `<p>${view.emergencyExit.status === 'pending' ? `An Emergency Exit is waiting. It can be stopped until ${esc(when(view.emergencyExit.cancelDeadline))}.` : 'An Emergency Exit request is open.'}</p><div class="row"><button class="plain" data-action="cancel-ee">${view.emergencyExit.status === 'pending' ? 'Stop the Emergency Exit' : 'Withdraw the request'}</button></div>`
            : `<p>No Emergency Exit is waiting${view.emergencyExit.blocksSweeps ? '. One is running and can no longer be stopped' : ''}.</p>`}
      </div></details>

      <details class="section"><summary>Freeze</summary><div>
        <p>Your account is ${view.compromiseLocked ? 'frozen' : 'not frozen'}.</p>
        <div class="row"><button class="plain" data-action="lock" data-lock="${view.compromiseLocked ? 'false' : 'true'}">${view.compromiseLocked ? 'Unfreeze my account' : 'Freeze my account'}</button></div>
      </div></details>

      <details class="section"><summary>Network fees</summary><div>
        <p>Paid by <span class="mono">${esc(short(view.feePayer))}</span>${view.feePayer === view.escapeSigner ? ' (your exit key)' : ''}, which has ${esc(sol(view.feePayerLamports))} SOL. Moving everything needs about ${esc(sol(view.estimatedFeeLamports))} SOL.</p>
        <div class="row">
          <button class="plain" data-action="fee-payer">Use another key to pay</button>
          ${view.feePayer === view.escapeSigner ? '' : '<button class="plain" data-action="fee-payer-clear">Pay with my exit key</button>'}
          <button class="plain" data-action="show-fees">Add SOL to the payer</button>
        </div>
      </div></details>

      <details class="section"><summary>Prepare without sending</summary><div>
        <label class="check"><input type="checkbox" data-action="toggle-prepare" ${state.prepareOnly ? 'checked' : ''}> Prepare signed transactions on this page instead of sending them</label>
        <p class="quiet">For when someone else will submit them for you. Applies to Move one balance, Stop it, Block this wallet, Stop the Emergency Exit, Freeze and Set up.</p>
      </div></details>

      <details class="section"><summary>Records</summary><div>
        <p>A record of every step is kept after you move your money.</p>
        <div class="row"><button class="plain" data-action="save-report">Save a record</button></div>
      </div></details>

      <details class="section"><summary>Network and account details</summary><div>
        <p>${view.isLocal ? 'Local test network' : 'Solana'}: <span class="mono">${esc(view.network.rpcUrl)}</span></p>
        <p class="quiet">Account <span class="mono">${esc(view.settings)}</span><br>Exit key <span class="mono">${esc(view.escapeSigner)}</span><br>Sub-accounts checked: ${view.accounts.map((a) => a.index).join(', ')}</p>
        <div class="row"><button class="plain" data-action="network">Change network</button></div>
      </div></details>`;
  },

  network() {
    const net = state.network;
    return `${pageHeader()}
      <h1>Network</h1>
      <p class="lead">Leave this on Solana unless Astrolabe support asks you to change it.</p>
      ${errorBox()}
      <div class="row">
        <button class="plain" data-action="set-network" data-preset="mainnet">Solana (normal)</button>
        <button class="plain" data-action="set-network" data-preset="local">Local test network</button>
      </div>
      <label for="rpc">Network address</label>
      <input type="text" id="rpc" class="mono" value="${esc(net.rpcUrl)}" spellcheck="false">
      <label for="program">Astrolabe program</label>
      <input type="text" id="program" class="mono" value="${esc(net.programId)}" spellcheck="false">
      <div class="row">
        <button class="plain" data-action="set-network-custom">Save</button>
        <button class="link" data-action="network-back">Back</button>
      </div>`;
  },
};

function render() {
  if (state.network) {
    const banner = document.getElementById('banner');
    banner.hidden = !state.network.isLocal;
    banner.textContent = 'Local test network. No real money moves here.';
  }
  root.innerHTML = state.busyText ? busy() : screens[state.screen]();
  const auto = root.querySelector('[autofocus]');
  if (auto) auto.focus();
}

// ---------------------------------------------------------------- events

let previousScreen = 'welcome';

async function startExit(decision) {
  state.decision = decision;
  state.report = null;
  state.plan = {
    decision: Boolean(decision),
    queue: waiting(state.view).length > 0 || state.view.pending.unknown,
  };
  go('running');
  api.onProgress((report) => {
    state.report = report;
    if (state.screen === 'running') render();
  });
  const result = await api.moveEverything(decision ?? undefined);
  if (!result.ok) {
    state.error = result.error;
    await refresh();
    go('home');
    state.error = result.error;
    render();
    return;
  }
  state.report = result.value.report;
  state.view = result.value.overview;
  state.unfinished = result.value.report.outcome === 'complete' ? null : result.value.report.outcome;
  go('done');
}

const handlers = {
  async 'open-words'() {
    const inputs = [...document.querySelectorAll('.word-input')];
    state.wordInputs = inputs.map((input) => input.value);
    const result = await api.openWithWords(state.wordInputs);
    if (!result.ok) {
      state.error = result.error;
      const position = /^words-unknown-word-(\d+)$/.exec(result.error.code);
      state.wordFocus = position ? Number(position[1]) - 1 : 0;
      render();
      return;
    }
    state.wordInputs = null;
    state.wordFocus = 0;
    afterLookup(result.value);
  },
  async 'setup-create'() {
    const created = await call(api.setupCreate());
    if (!created) return;
    state.setupWords = created.words;
    state.setupAddress = created.address;
    go('setup-words');
  },
  async 'setup-print'() {
    const printed = await call(api.setupPrint());
    if (printed) {
      state.flash = null;
      go('setup-save');
    }
  },
  async 'setup-save'() {
    const path = await call(api.setupSave());
    if (!path) return;
    state.setupWords = null;
    state.qr = (await api.qr(state.setupAddress)).value ?? null;
    state.notYet = false;
    state.flash = `Saved to ${path}`;
    go('setup-wallet');
  },
  async 'wallet-create'() {
    state.flash = null;
    const created = await call(api.walletCreate());
    if (!created) return;
    state.walletWords = created.words;
    state.wordInputs = null;
    state.wordFocus = 0;
    go('wallet-words');
  },
  async 'wallet-print'() {
    const printed = await call(api.walletPrint());
    if (printed) go('wallet-confirm');
  },
  async 'wallet-confirm'() {
    const inputs = [...document.querySelectorAll('.word-input')];
    state.wordInputs = inputs.map((input) => input.value);
    const result = await api.walletConfirm(state.wordInputs);
    if (!result.ok) {
      state.error = result.error;
      const position = /^words-unknown-word-(\d+)$/.exec(result.error.code);
      state.wordFocus = position ? Number(position[1]) - 1 : 0;
      render();
      return;
    }
    state.wordInputs = null;
    state.wordFocus = 0;
    state.walletWords = null;
    state.safeWallet = result.value;
    state.flash = 'Your paper is right. Your safe wallet is ready.';
    go('setup-register');
  },
  async 'wallet-own'() {
    await api.walletDiscard();
    state.walletWords = null;
    state.safeWallet = null;
    state.flash = null;
    go('setup-register');
  },
  async 'wallet-back'() {
    await api.walletDiscard();
    state.walletWords = null;
    go('setup-wallet');
  },
  async 'setup-check'() {
    state.flash = null;
    const result = await call(api.setupCheck(), 'Looking for your exit key in Astrolabe…');
    if (!result) return;
    if (result.status === 'ready' || result.status === 'choose') {
      state.notYet = false;
      afterLookup(result);
      return;
    }
    state.notYet = true;
    render();
  },
  async 'setup-later'() {
    await api.setupCancel();
    await api.walletDiscard();
    state.walletWords = null;
    state.safeWallet = null;
    state.flash = null;
    go('welcome');
  },
  async 'pick-key'() {
    afterLookup(await call(api.pickKey(), 'Finding your account…'));
  },
  go(el) {
    state.flash = null;
    state.moveTarget = null;
    go(el.dataset.to);
  },
  async forget() {
    await api.forget();
    state.view = null;
    go('welcome');
  },
  async refresh() {
    state.flash = null;
    await refresh();
    render();
  },
  async 'manual-open'() {
    const value = document.getElementById('settings').value;
    afterLookup(await call(api.chooseAccount(value), 'Opening your account…'));
  },
  async choose(el) {
    afterLookup(await call(api.chooseAccount(el.dataset.account), 'Opening your account…'));
  },
  async 'confirm-all'() {
    state.flash = null;
    const view = await refresh();
    if (!view) return;
    if (needsFees(view)) return handlers['show-fees']();
    go('confirm');
  },
  async run(el) {
    const decision = el.dataset.decision
      ? { action: el.dataset.decision, pendingDestination: el.dataset.pending }
      : null;
    await startExit(decision);
  },
  async lock(el) {
    const locked = el.dataset.lock === 'true';
    if (!state.prepareOnly && BigInt(state.view.feePayerLamports) < 10_000n) return handlers['show-fees']();
    await single(api.setLock(locked, state.prepareOnly), locked ? 'Freezing your account…' : 'Unfreezing your account…',
      locked ? 'Your account is frozen. Nobody can use it until you unfreeze it.' : 'Your account is unfrozen.');
  },
  async 'show-fees'() {
    state.qr = (await api.qr(state.view.feePayer)).value ?? null;
    go('fees');
  },
  async 'fees-check'() {
    const view = await refresh();
    if (view && !needsFees(view)) {
      state.flash = 'Your exit key can pay the network fees now.';
      go('home');
    } else render();
  },
  async copy(el) {
    await api.copy(el.dataset.text);
    const label = el.textContent;
    el.textContent = 'Copied';
    setTimeout(() => { el.textContent = label; }, 1500);
  },
  async 'fee-payer'() {
    const payer = await call(api.pickFeePayer());
    if (payer) {
      await refresh();
      state.flash = `Network fees are now paid by ${short(payer)}.`;
      render();
    }
  },
  async 'fee-payer-clear'() {
    await api.clearFeePayer();
    await refresh();
    state.flash = 'Network fees are paid by your exit key again.';
    render();
  },
  'move-open'(el) {
    state.moveTarget = Number(el.dataset.index);
    render();
    document.getElementById('amount')?.focus();
  },
  'move-close'() {
    state.moveTarget = null;
    render();
  },
  async 'move-one'(el) {
    const item = holdings(state.view)[Number(el.dataset.index)];
    const text = document.getElementById('amount').value;
    const raw = parseUnits(text, item.decimals);
    if (!raw || BigInt(raw) <= 0n || BigInt(raw) > BigInt(item.raw)) {
      state.error = { code: 'amount', message: `Enter an amount between 0 and ${item.amount}.` };
      return render();
    }
    state.moveTarget = null;
    const amount = BigInt(raw) === BigInt(item.raw) ? 'all' : raw;
    await single(api.moveOne({
      accountIndex: item.accountIndex,
      kind: item.kind,
      amount,
      tokenAccount: item.account,
      mint: item.mint,
      tokenProgram: item.tokenProgram,
    }, state.prepareOnly), `Moving ${text} ${item.label}…`, `${text} ${item.label} moved to your safe wallet.`);
  },
  async 'cancel-pending'(el) {
    await single(api.cancelPending(el.dataset.kind, el.dataset.address, state.prepareOnly), 'Stopping the transfer…', 'The transfer was stopped. The money stays in your account.');
  },
  async 'cancel-ee'() {
    if (!state.prepareOnly && BigInt(state.view.feePayerLamports) < 10_000n) return handlers['show-fees']();
    await single(api.cancelEmergencyExit(state.prepareOnly), 'Stopping the Emergency Exit…', 'The Emergency Exit is stopped. Your money stays where it is.');
  },
  async 'cancel-destination'(el) {
    await single(api.cancelDestination(el.dataset.address, state.prepareOnly), 'Blocking that wallet…', (result) => result.froze
      ? 'That wallet is blocked. Your account was frozen first, because a change that already took effect can only be blocked while frozen.'
      : 'That wallet is blocked. It will never receive your money.');
  },
  async configure() {
    const value = document.getElementById('new-destination').value;
    if (!value.trim()) {
      state.error = { code: 'empty', message: 'Enter the address of the wallet you own.' };
      return render();
    }
    await single(api.configureDestination(value, state.prepareOnly), 'Setting up your safe wallet…', 'Your new safe wallet is set up. It starts working in 72 hours.');
  },
  'toggle-prepare'(el) {
    state.prepareOnly = el.checked;
  },
  async 'save-report'() {
    const saved = await call(api.saveReport());
    if (saved) {
      state.flash = 'Record saved.';
      render();
    }
  },
  async explorer(el) {
    await api.explorer(el.dataset.kind, el.dataset.value);
  },
  network() {
    previousScreen = state.screen;
    go('network');
  },
  'network-back'() {
    go(previousScreen);
  },
  async 'set-network'(el) {
    const net = await call(api.setNetwork(el.dataset.preset));
    if (net) {
      state.network = net;
      state.view = null;
      go('welcome');
    }
  },
  async 'set-network-custom'() {
    const net = await call(api.setNetwork({
      rpcUrl: document.getElementById('rpc').value,
      programId: document.getElementById('program').value,
    }));
    if (net) {
      state.network = net;
      state.view = null;
      go('welcome');
    }
  },
};

root.addEventListener('click', (event) => {
  const el = event.target.closest('[data-action]');
  if (!el || el.disabled || el.type === 'checkbox') return;
  const handler = handlers[el.dataset.action];
  if (handler) handler(el);
});
root.addEventListener('change', (event) => {
  const el = event.target.closest('input[type="checkbox"][data-action]');
  if (el) handlers[el.dataset.action](el);
});
root.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target.id === 'settings') handlers['manual-open']();
  if (event.target.classList?.contains('word-input')) {
    const index = Number(event.target.dataset.index);
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (event.key === 'Enter' && index === 11) handlers[state.screen === 'wallet-confirm' ? 'wallet-confirm' : 'open-words']();
      else document.getElementById(`w${index + 2}`)?.focus();
    }
  }
});
root.addEventListener('paste', (event) => {
  if (!event.target.classList?.contains('word-input')) return;
  const words = (event.clipboardData?.getData('text') ?? '').trim().split(/[\s,]+/).filter(Boolean);
  if (words.length < 2) return;
  event.preventDefault();
  const start = Number(event.target.dataset.index);
  words.slice(0, 12 - start).forEach((word, offset) => {
    document.getElementById(`w${start + offset + 1}`).value = word;
  });
  document.getElementById(`w${Math.min(start + words.length, 11) + 1}`)?.focus();
});

// Drag and drop the exit key anywhere on the welcome screen.
const drop = document.getElementById('drop');
window.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (state.screen === 'welcome' || state.screen === 'not-found') drop.hidden = false;
});
window.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) drop.hidden = true;
});
window.addEventListener('drop', async (event) => {
  event.preventDefault();
  drop.hidden = true;
  const file = event.dataTransfer?.files?.[0];
  if (!file || !(state.screen === 'welcome' || state.screen === 'not-found')) return;
  afterLookup(await call(api.openDroppedKey(file), 'Finding your account…'));
});

(async () => {
  const net = await api.network();
  state.network = net.ok ? net.value : null;
  render();
})();
