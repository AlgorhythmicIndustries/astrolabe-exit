# Astrolabe Exit

Tools that let an Astrolabe user move their money out of their smart account
without Astrolabe: no backend, no website, no fee payer of ours. They read
public Solana RPC and sign with the user's own exit key, a portable Ed25519 key
that holds only the on-chain `Escape` permission.

| Folder | What it is |
| --- | --- |
| [`cli/`](cli/) | `astrolabe-exit-cli`: the escape-only withdrawal CLI and the library every money-path instruction comes from. |
| [`desktop/`](desktop/) | Desktop app (Electron) over the CLI's library, for people who will never open a terminal. Experiment: not reviewed, not signed, not released. |

The desktop app builds no instruction of its own: it bundles `cli/src`. Each
folder keeps its own `package-lock.json`.

## Build and test

```bash
cd cli && npm ci && npm test && npm run build
cd ../desktop && npm ci && npm test && npm run typecheck && npm run build
```

## Development checkout

The repo is one folder of the Astrolabe development workspace, next to
`astrolabe-program-v2`. Only development needs that neighbour:

- `cli/`'s tests use `@astrolabe/program-v2-sdk` (`file:../../astrolabe-program-v2/sdk`)
  as a layout parity oracle. It is a dev dependency and never a runtime one:
  the CLI's codecs are handwritten on purpose.
- `cli/scripts/live-exit.ts` and `desktop/scripts/e2e.ts` run against a local
  Surfpool with the program deployed, using the SDK's test helpers.

Building and running the CLI or the app needs only this repo.
