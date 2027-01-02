# Astrolabe Exit (desktop experiment)

The app is called **Astrolabe Exit** so it is never confused with Emergency
Exit, the web app's email-verified recovery to a Recovery Address. The two are
separate ways out with separate destinations.

A desktop app for the escape-only exit, for people who will never open a
terminal. It drives `astrolabe-exit-cli`'s library directly: every instruction
it builds or signs comes from `../cli/src`, so there is one
implementation of the money path, tested once.

Status: experiment. Not reviewed, not signed, not released.

## Setting up: creating the exit key

People who cannot use a terminal cannot run `solana-keygen` either, so the app
makes the key. Choose **Create my exit key** on the first screen to see a
four-step checklist. The current step stays highlighted during setup.

1. **Write down 12 backup words** or choose **Print instead** for a one-page
   sheet with the words, the key’s address, and how to use them.
2. **Save the exit key file** (default `Documents/Astrolabe exit key.json`). It
   is a plain Solana CLI keypair file, so `astrolabe-exit-cli` and support
   tools read it too.
3. **Choose a safe wallet.** Either **Make a safe wallet on paper** or **Use
   my phone wallet**. For the latter, paste its receiving address into
   Astrolabe. The screen warns against a wallet on the same computer,
   which would put both keys behind one break-in, and against exchange deposit
   addresses.
4. **Add both addresses in Astrolabe**. Copy the exit key address or choose
   **Show QR code**. If you made a paper safe wallet, its address appears
   separately. **Check that my exit key is added** searches the chain and
   opens the account once the key is registered.

**The paper safe wallet** (`wallet:*` handlers in `src/app.ts`) is 12 new
BIP39 words derived at `m/44'/501'/0'/0'` (`SAFE_WALLET_PATH`), the first
account Phantom and Solflare open, so after an exit the words go straight into
a wallet app. The app shows them, offers a printed sheet
(`safeWalletSheetHtml`, marked "Safe wallet" and saying the opposite of the
exit key sheet: use these in a wallet app), then asks for all 12 back and
compares the address. The paper is the only copy, so a wrong word must be
caught now. Only the address is kept, in memory; the words are dropped after
the check and never written to disk. Limits: a machine already compromised at
setup sees both sets of words, and printing to a PDF file instead of paper
writes the words to disk (the screen says not to).

The key is made on the user's computer and never sent to Astrolabe, so a
compromised Astrolabe frontend cannot copy it. The words are BIP39 (English,
12 words); the key is derived with SLIP-0010 Ed25519 at `m/44'/501'/7000'/0'`
(`src/keys.ts`). That is deliberately not a wallet app's default path, so the
same words typed into Phantom do not open a wallet at the exit key's address.
`tests/keys.test.mts` checks the SLIP-0010 reference vectors and the standard
Phantom address for the "abandon … about" test phrase.

**Use my 12 backup words** on the first screen opens the account from
the words. Each box accepts a word cut to its first four letters (BIP39 words
are unique by then), pasting all 12 into the first box fills them all, and a
misspelled word is named by number and focused.

**Step 3 in Astrolabe.** In the web app, Settings → **Account recovery
setup** has an **Exit key** section. It appears once **Advanced features** is
on (Advanced Settings), or whenever the account already has an exit key or
safe wallet, or the page is opened from a security email's link
(`astrolabe-frontend/src/app/(authenticated)/settings/ExitKeySettings.tsx`):

1. **Exit key.** Paste the address this app shows, choose **Add exit key**,
   confirm with a Full access passkey. Listed keys have a **Remove** button.
2. **Safe wallet.** Paste a wallet's receiving address, choose **Set safe
   wallet**. It takes effect after the program's delay (72 hours on mainnet).
   With a Direct transfer Emergency Exit, **Use my Recovery Address** fills in
   that address; it is not offered for Swap and Offramp, whose address belongs
   to an exchange.

The backend relays them through three new routes, each authorized by the
session's on-chain Admin passkey and paid by the backend fee payer
(`astrolabe-backend/src/routes/transaction/handlers/exit_key.rs`):

| Route | Instruction | Backend checks |
|-------|-------------|----------------|
| `POST /api/transaction/settings/add-exit-key` | disc 10 | key type Ed25519, 33rd byte 0, permission mask exactly 4 (Escape) |
| `POST /api/transaction/settings/remove-exit-key` | disc 11 | the target is an Escape-only Ed25519 signer on chain, so passkeys cannot be removed this way |
| `POST /api/transaction/settings/configure-escape-destination` | disc 24 | on-curve address, not one of the account's signer keys, and either nonexistent or System-owned (not a token account) |

Each sends a security email ("Emergency exit key added / removed", "New safe
wallet set"). Checked on Surfpool on 2026-12-26: the web app's own builders,
signed by the local-dev passkey, went through the backend routes. The
desktop app's account search then found the account and showed the staged
wallet. The refusals (wrong instruction, exit key as wallet, passkey removal)
behaved as expected.

**Cancelling a staged safe wallet from the web app needs one more route.**
`CancelEscapeDestination` (disc 25) accepts a passkey Admin with the backend
fee payer in the authority slot (audit fix ZB-03, tested in
`program/tests/argon_pass1_finding_tests.rs`), but no backend route relays it
yet. Until one does, the web app undoes a stranger's staged wallet by staging
the owner's own wallet again, which replaces it and restarts the delay. The
exit key can also cancel it from this app (freeze, then block).

## What a person does in an emergency

1. Opens their exit key file (or types the 12 words) (button or drag-and-drop). Nothing else is asked.
   The app finds the account by searching Settings signer slots for the key,
   checks sub-accounts 0–3 for money, and reads the safe wallet from chain.
2. Sees where the money goes (the safe wallet, in large groups of four
   characters), what is in the account, any waiting transfers, any Emergency
   Exit under way, and any Kamino or Phoenix position it cannot move.
3. Presses **Move everything to my safe wallet**. A confirm screen names the
   wallet and lists the steps. If the safe wallet change was never used before,
   or changed recently, that screen asks "Is this your wallet?" and the answer
   becomes the CLI's `--keep-escape-destination` / `--cancel-escape-destination`.
4. Watches the steps tick off, then sees "Your money is in your safe wallet".

**Freeze my account** / **Unfreeze my account** is the second button. Everything
else is under **More options**.

## CLI coverage

| CLI command | In the app |
|---|---|
| `show` | Account screen (balances, safe wallet, freeze state, investments it cannot move, Emergency Exit state) |
| `list-pending` | "Transfers waiting to go out" on the account screen and in More options |
| `respond` (+ `--cancel/--keep-escape-destination`, `--cancel-emergency-exit`, `--cancel-settings-changes`, `--account-indices`, `--report`, `--resume`) | Move everything. It asks first whether a waiting Emergency Exit or settings change is yours. Sub-accounts 0–3 are found automatically, others with More options → Network and account details; the report is saved after every step in the app's data folder, and an unfinished run resumes on the next press |
| `set-compromise-lock` (+ `--unlock`) | Freeze / Unfreeze. Unfreezing first shows any waiting change it would let through, and can cancel them in the same transaction |
| `cancel-settings-changes` | Account screen warning → Review these changes, or More options → Waiting changes to your account |
| `cancel-escape-destination` | More options → Safe wallet → Block this wallet. A change that already took effect is blocked by freezing first, in the same transaction (the program only allows it under the lock, ZB9-04) |
| `cancel-pending-send` / `cancel-pending-offramp` | More options → Stop a waiting transfer |
| `cancel-emergency-exit` | Account screen warning → Stop the Emergency Exit (or Withdraw the request). More options → Emergency Exit → Cancel unused codes ends emailed codes |
| `escape-sol` / `escape-token` (+ amount, Token-2022) | More options → Move one balance. Creates the destination token account if needed |
| `configure-destination` | More options → Set up a new safe wallet (asks for the admin key file) |
| `--fee-payer` | More options → Network fees → Use another key to pay; also offered on the fee screen |
| `--dry-run` | More options → Prepare without sending: shows the signed transaction to copy |
| `--rpc`, `--program-id` | Change network (Solana, local test network, or custom) |

Ways in: the 12 backup words, a Solana CLI keypair JSON, a base58 secret key (wallet
export), or an "exit kit" JSON `{ "secretKey": [...], "settings": "...",
"rpcUrl"?: "...", "programId"?: "..." }`, which skips the account search.

## Run and test

Install the CLI first (`cd ../cli && npm ci`): the build bundles the CLI's
source and its single copy of `@solana/kit`.

```bash
npm ci
npm start            # builds and opens the app (defaults to Solana mainnet)
npm run typecheck
npm test             # key derivation and word checks
npm run e2e          # needs local Surfpool on :8899 with the program deployed
npm run dist:linux   # AppImage in dist/ (~123 MB)
```

`npm run e2e` (`scripts/e2e.ts` + `src/e2e.ts`) drives the real Electron app
under `xvfb-run` in two phases, saving screenshots to `e2e-output/screens/`.
Phase 1: the app creates an exit key, prints the backup sheet (to PDF; the
script checks every word and the address are on it) and saves the file (the
script reads it with the CLI's own loader); "Check that my exit key is added" reports
not added. The script then plays Astrolabe: it builds a Surfpool account with
the app-made key as its Escape signer (key at 0 SOL, matured safe wallet, a
Pending Emergency Exit, SOL + USDC + wrapped SOL + a second USDC account).
Phase 2: the app opens the account from the 12 words (after a rejected typo,
with one word cut to four letters), clicks through every screen, and reopens
from the saved file at the end; the script checks on chain that the safe
wallet received everything. Phase 2 covers: account search from the key alone, the fee screen,
stopping the Emergency Exit, freeze and unfreeze, prepare-only, moving part of
one balance, setting up and blocking a safe wallet, and moving everything.

Not covered end to end: stopping a waiting transfer (no Surfpool fixture
creates a real one; the CLI's `tests/response.test.ts` covers that path),
resuming an interrupted exit, Token-2022 extension tokens, sub-accounts above
0, Windows and macOS builds, and mainnet.

## Security model

- Keys are read and held in the Electron main process only. The page gets
  addresses and amounts, never key bytes (`src/app.ts`, `src/preload.ts`). The
  exception is the 12 backup words, which the page shows once and takes back
  when they are typed.
- `contextIsolation`, `sandbox`, no Node in the page, navigation and new
  windows blocked, and a CSP with `connect-src 'none'`: the page cannot reach
  the network at all. Only the main process talks to the configured RPC.
- ML-DSA-44 (quantum-resistant) exit keys are built, here and in the CLI
  (`../cli/src/mlDsa.ts`), but off: Solana has not assigned their feature gates.
  Once a release has the gates, the app asks the network whether they are
  active. Setup makes an ML-DSA-44 key only on a clear yes, and otherwise an
  Ed25519 key. The same 12 words open either kind. A key file of that kind is
  refused if the gates are not active; if the network does not answer, it opens,
  so a failed check cannot block an exit. The paper safe wallet stays Ed25519: its words must open
  in a wallet app, and wallets have not agreed on a path for ML-DSA-44.
- Electron's unused switches are off in the packed app (`electronFuses` in
  `package.json`): it cannot run as plain Node, ignores `NODE_OPTIONS` and the
  `--inspect` debugger flags, and loads code only from `app.asar`. On Mac and
  Windows it also refuses an `app.asar` that was changed after packing; Electron
  has no such check on Linux. Every release build checks the switches in the
  packed binary (`scripts/release/check-fuses.mjs`). This does not stop malware
  already running as the same user, which can read the key file directly.
- A copy built more than 180 days ago says so on the first screen
  (`src/age.ts`), from the commit time built into it. It asks no server and
  never blocks an exit.
- No telemetry, no update server, no Astrolabe backend calls.
- The exit key can only send to the safe wallet already registered on chain,
  so a tampered copy of this app can at worst freeze the account or move money
  to the user's own wallet. The admin-key path (Set up a new safe wallet) is
  the exception and is the strongest argument for dropping it from a consumer
  build.

## What building it showed

- **Registering the key needed new backend routes.** The settings relays
  allowlisted only passkey signers, so the exit key needed its own routes,
  limited to the Escape bit (see setup step 3).
- **Fees are the first wall.** The exit key pays every fee, plus about 0.002
  SOL of rent for each token account the safe wallet does not have yet. A
  freshly made key has 0 SOL, so a stressed user's first screen would be "add
  SOL". The app handles it (amount, QR code, re-check, or another payer), but
  the fix belongs at setup.
- **Public RPC is fragile for this.** Surfpool's mainnet fork rejected most of
  16 parallel `getProgramAccounts` calls, as public RPCs do. The app now
  searches one slot at a time, retries every read with backoff, and treats an
  unanswered search as "try again", never as "no account". An exit kit that
  names the account avoids the search entirely; the waiting-transfer check
  still uses `getProgramAccounts`.
- **Every first exit asks "Is this your wallet?"** The program keeps a new
  safe wallet as pending until the first sweep promotes it, so `respond`
  cannot tell a first wallet from a stolen-admin change. The question doubles
  as an address check, which is no bad thing.
- **A matured wallet change can only be blocked while frozen.** The app
  freezes in the same transaction and says so.

## Delivery

The app is needed exactly when Astrolabe may be down, compromised, or gone, so
nothing about getting or running it can depend on Astrolabe at that moment.

Recommended:

1. **Hand it over at setup, and rehearse.** When someone sets up the emergency
   exit, they download the exit kit (key + account + network in one file) and
   install the app, then open the kit once and see their balance. Nothing is
   sent. A person who has opened it once on a calm day can do it again on a bad
   one.
2. **Prefund the exit key** with about 0.01 SOL at setup (Astrolabe pays), so
   the fee screen never appears in an emergency.
3. **Sign the builds.** Without Apple notarization, macOS refuses to open the
   app with a warning most people will not get past; unsigned Windows builds
   get a SmartScreen warning. Apple Developer ID (99 USD a year) and Azure
   Trusted Signing (about 10 USD a month) cover both. Linux AppImage needs
   none.
4. **Host it away from Astrolabe**: GitHub Releases under a separate
   organization, plus a mirror, with published SHA-256 hashes and reproducible
   builds so anyone can check a copy. No auto-update from Astrolabe servers: a
   compromised Astrolabe must not be able to push a new build.
5. **Ship several RPC endpoints** and rotate on failure, instead of one public
   endpoint.

Open questions:

- **Phones.** Many people in the target audience may not own a computer. The
  same core runs in a browser (`@solana/kit` is browser-native; only
  `node:fs` and `Buffer` need replacing), so a static page on IPFS or GitHub
  Pages, or an offline exit mode inside the Expo app, would reach them. A key
  file is awkward on a phone; a QR code printed at setup may work better.
- **Size.** Electron makes a 123 MB download. A Tauri shell would be ~10 MB but
  needs the core running in the webview (see the phone point: same work).
