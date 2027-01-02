# Astrolabe Exit CLI

Independent escape-only withdrawal tooling for `astrolabe-program-v2`.

This CLI does not call Astrolabe backend APIs and does not use the Astrolabe frontend or fee payer. It reads public Solana RPC, derives the `EscapeConfig` and smart-account PDAs locally, builds only the direct escape instructions, and signs with a portable Ed25519 key that has the on-chain `Escape` permission.

Instruction and pending-account layouts are handwritten in `src/lib.ts` and `src/pending.ts`. `@astrolabe/program-v2-sdk` is a `devDependency` used by `npm test` as the Codama/layout parity oracle. Do not promote it to a runtime dependency. `./scripts/test-money-path.py` already runs `cd astrolabe-exit/cli && npm test`.

## Build

```bash
npm install
npm run build
```

## ML-DSA-44 keys (not available yet)

Solana plans to let quantum-resistant ML-DSA-44 keys sign transactions
([SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md)).
The code for such exit keys is in `src/mlDsa.ts` and `encodeV2Transaction` in
`src/rpc.ts`. Before using such a key, the tool asks the network whether the
features are active, and refuses the key if not. Both SIMD-0759 and SIMD-0742
(8 KB transactions, for sweeping tokens) must be.

Solana has not assigned either feature gate yet, so there is nothing to ask
about and every command refuses these keys. `mlDsa.ts` lists what to check
before adding the gates to `FEATURE_GATES`. `ASTROLABE_TEST_ML_DSA=1` skips the
check, for tests against a validator that has v2 transactions.

## Inspect Escape State

```bash
npm start -- show \
  --rpc https://api.mainnet-beta.solana.com \
  --settings <SETTINGS_PDA>
```

The output includes the active destination, pending destination, pending activation timestamp, the settings changes still inside their 72 hours, the Emergency Exit status (with the time its cancel window closes, whether a request is open and whether exit by email is set up), registered signers, the smart account's SOL and token accounts, and a Phoenix trader account when one exists. Liquid token accounts are swept even when they are not the canonical ATA. A Phoenix trader or a Kamino obligation is reported and left in place: those positions are not token balances, and this CLI does not impersonate the emergency-exit oracle.

## Lock-First Compromise Response

Use `respond` when a primary signer or frontend may be compromised:

```bash
npm start -- respond \
  --rpc https://api.mainnet-beta.solana.com \
  --settings <SETTINGS_PDA> \
  --escape-signer ./escape-signer.json \
  --fee-payer ./fee-payer.json \
  --account-indices 0 \
  --report ./compromise-response.json
```

The workflow uses exact 472-byte `PendingTransfer` and 440-byte
`PendingOfframp` account layouts with RPC data-size and settings/discriminator
memcmp filters. It:

1. records every pending amount, maturity, destination/fee binding, and risk field;
2. confirms the compromise lock before submitting any cancellation;
3. settles a pending escape destination (see below);
4. cancels each pending send and offramp in its own transaction using the
   accounts bound in the pending state;
5. enumerates canonical SPL Token and Token-2022 accounts, creates the
   configured destination ATA idempotently, and sweeps each token;
6. sweeps spendable SOL last while preserving smart-account rent.

Failures are recorded per operation and do not prevent independent later
operations. A failed/unconfirmed lock is the exception: cancellation and sweep
phases do not start because lock-first ordering could not be established.
Already-closed pending PDAs and already-empty assets are successful no-ops.

### Pending escape destination

A pending escape destination may have been staged by whoever holds a stolen
Admin key. Once its 72-hour delay has elapsed, the first sweep promotes it and
sends funds there. It may equally be your own first destination: the program
only promotes a pending destination lazily, so a destination you set up and
never swept from is still stored as pending. `respond` cannot tell these
apart, so when one is pending it records the address, its activation time and
whether it has matured, skips the sweeps, and asks you to rerun with one of:

```bash
  --cancel-escape-destination <PENDING_DESTINATION>   # cancel it, then sweep to the active destination
  --keep-escape-destination <PENDING_DESTINATION>     # keep it; sweeps go to it once matured
```

Naming the address means a different pending destination is never touched.
While the account is compromise-locked, the Escape signer can cancel even a
matured pending destination, as long as no sweep has promoted it. With no
active destination left, sweeps stay refused, and staging a new one needs the
Admin path once the lock is cleared. The same cancel is available on its own:

```bash
npm start -- cancel-escape-destination \
  --rpc https://api.mainnet-beta.solana.com \
  --settings <SETTINGS_PDA> \
  --pending-destination <PENDING_DESTINATION> \
  --escape-signer ./escape-signer.json
```

### Emergency Exit and settings changes

`respond` leaves a waiting Emergency Exit and waiting settings changes alone,
because either may be your own. Its output says what is still there. Add one or
both of these to stop them right after the lock:

```bash
  --cancel-emergency-exit     # stop a waiting exit, or withdraw an open request
  --cancel-settings-changes   # cancel every waiting settings change
```

If either cannot be stopped, the sweeps still run and the outcome is `partial`.

The JSON report is rewritten atomically after every checkpoint. Resume safely
by re-reading current chain state:

```bash
npm start -- respond \
  --rpc https://api.mainnet-beta.solana.com \
  --settings <SETTINGS_PDA> \
  --escape-signer ./escape-signer.json \
  --resume ./compromise-response.json
```

Use `--account-indices 0,1` when the settings PDA controls more than the
default smart-account index. Any indices discovered in pending state, and the
indices of a resumed report, are added automatically. Transactions are intentionally small legacy transactions; the
workflow does not require address lookup tables.

## Cancel an Emergency Exit

```bash
npm start -- cancel-emergency-exit \
  --rpc https://api.mainnet-beta.solana.com \
  --settings <SETTINGS_PDA> \
  --escape-signer ./escape-signer.json
```

Cancels a Pending Emergency Exit before its timelock ends (72 hours in
production), or withdraws an exit request that was committed but not yet
verified. It also ends every exit code that was emailed but not yet approved, so
use it if you get an exit email you did not ask for. Any registered Ed25519 signer may cancel. While the account is
compromise-locked, only the Escape signer may: a stolen primary key cannot stop
the owner's exit during the freeze (program-v2 P10-01). Passkeys cannot sign
here; cancel with a passkey in the app.

The command reads the exit state first and refuses when there is nothing the
program would cancel: the exit is not configured, already Active, past its
timelock, or Inactive/Completed with no open request on an account that has no
exit by email. It does not look up emailed codes: on an account with exit by
email it always sends the cancel, which changes nothing if no code is open. An open request's rent is
refunded to the wallet that paid for it, as the program requires. `respond`
does not cancel an exit unless you pass `--cancel-emergency-exit`: the exit pays out only to the recovery address
configured before the lock, and the lock blocks changing it.

## Cancel waiting settings changes

Adding or removing a key, changing the signer policy and replacing the Emergency
Exit settings wait 72 hours before they apply. Someone with a stolen Admin key
could use this to remove your Escape key, so check `show`: `settingsChanges`
lists what waits, each with a `change` number.

```bash
npm start -- cancel-settings-changes \
  --rpc https://api.mainnet-beta.solana.com \
  --settings <SETTINGS_PDA> \
  --escape-signer ./escape-signer.json \
  --changes all            # or the numbers from `show`, such as 1,4
```

This works while the account is compromise-locked and during an exit. The lock
holds waiting changes back but does not cancel them: once it is cleared, a
change whose 72 hours have passed can apply at once. Cancel it before you unlock.

## Escape SOL

```bash
npm start -- escape-sol \
  --rpc https://api.mainnet-beta.solana.com \
  --settings <SETTINGS_PDA> \
  --destination <ACTIVE_ESCAPE_DESTINATION> \
  --escape-signer ./escape-signer.json \
  --fee-payer ./fee-payer.json \
  --lamports all
```

Omit `--fee-payer` to pay fees with the escape signer. `--lamports all` and omitted `--lamports` both sweep all spendable SOL while preserving smart-account rent.

## Escape Tokens

```bash
npm start -- escape-token \
  --rpc https://api.mainnet-beta.solana.com \
  --settings <SETTINGS_PDA> \
  --source-token <SMART_ACCOUNT_TOKEN_ACCOUNT> \
  --destination-token <TOKEN_ACCOUNT_OWNED_BY_ESCAPE_DESTINATION> \
  --mint <MINT> \
  --escape-signer ./escape-signer.json \
  --fee-payer ./fee-payer.json \
  --amount all
```

For Token-2022, pass `--token-program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`.

A full sweep of a classic SPL Token account also closes the source account, so its rent stays in the smart account and leaves with the SOL sweep. Wrapped SOL is delivered as WSOL. `respond` closes already-empty classic accounts the same way. Token-2022 sources stay open after the sweep, and frozen accounts are reported and skipped.

## Configure Destination

```bash
npm start -- configure-destination \
  --rpc https://api.mainnet-beta.solana.com \
  --settings <SETTINGS_PDA> \
  --destination <SELF_CUSTODY_WALLET> \
  --admin-signer ./admin.json \
  --fee-payer ./fee-payer.json
```

`--admin-signer` must be an Ed25519 signer with the `Admin` permission. The destination is staged and becomes active after the on-chain delay (72 hours in production). The command refuses while the compromise lock is set, because the program rejects destination setup under the lock.

## Dry Run

Add `--dry-run` to print a base64 transaction instead of submitting. This is useful for review or third-party fee-payer flows.

## Security Boundaries

- The CLI cannot build arbitrary smart-account execution transactions.
- On-chain rules reject any SOL destination other than the active configured escape destination.
- On-chain rules reject token escapes unless the destination token account is owned by the active configured escape destination.
- A stolen escape signer can trigger an exit to the user's pre-registered destination, but cannot redirect funds to the attacker unless the destination wallet is also compromised.
- Destination setup and changes must be authorized through the normal admin path and activate only after the on-chain delay. The Escape signer can cancel a pending change but never stage one.
- Only **Ed25519** signers may be registered with the `Escape` permission; passkeys cannot hold `Escape` (enforced on-chain and in this CLI).

