# Astrolabe Exit CLI

Independent escape-only withdrawal tooling for `astrolabe-program-v2`.

This CLI does not call Astrolabe backend APIs and does not use the Astrolabe frontend or fee payer. It reads public Solana RPC, derives the `EscapeConfig` and smart-account PDAs locally, builds only the direct escape instructions, and signs with a portable Ed25519 key that has the on-chain `Escape` permission.

Instruction and pending-account layouts are handwritten in `src/lib.ts` and `src/pending.ts`. `@astrolabe/program-v2-sdk` is a `devDependency` used by `npm test` as the Codama/layout parity oracle. Do not promote it to a runtime dependency. `./scripts/test-money-path.py` already runs `cd astrolabe-exit-cli && npm test`.

## Build

```bash
npm install
npm run build
```

## Inspect Escape State

```bash
npm start -- show \
  --rpc https://api.mainnet-beta.solana.com \
  --settings <SETTINGS_PDA>
```

The output includes the active destination, pending destination, pending activation timestamp, and registered signers. An escape signer must be an Ed25519 signer with the `Escape` permission bit set.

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
3. cancels each pending send and offramp in its own transaction using the
   accounts bound in the pending state;
4. enumerates canonical SPL Token and Token-2022 accounts, creates the
   configured destination ATA idempotently, and sweeps each token;
5. sweeps spendable SOL last while preserving smart-account rent.

Failures are recorded per operation and do not prevent independent later
operations. A failed/unconfirmed lock is the exception: cancellation and sweep
phases do not start because lock-first ordering could not be established.
Already-closed pending PDAs and already-empty assets are successful no-ops.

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
default smart-account index. Any indices discovered in pending state are added
automatically. Transactions are intentionally small legacy transactions; the
workflow does not require address lookup tables.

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

## Dry Run

Add `--dry-run` to print a base64 transaction instead of submitting. This is useful for review or third-party fee-payer flows.

## Security Boundaries

- The CLI cannot build arbitrary smart-account execution transactions.
- On-chain rules reject any SOL destination other than the active configured escape destination.
- On-chain rules reject token escapes unless the destination token account is owned by the active configured escape destination.
- A stolen escape signer can trigger an exit to the user's pre-registered destination, but cannot redirect funds to the attacker unless the destination wallet is also compromised.
- Destination setup and changes must be authorized through the normal admin path and activate only after the on-chain delay.
- Only **Ed25519** signers may be registered with the `Escape` permission; passkeys cannot hold `Escape` (enforced on-chain and in this CLI).
