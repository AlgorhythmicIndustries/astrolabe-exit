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

## Releases and checking a download

Every release of the desktop app is **reproducible**: building the same
commit always gives the same bytes. Anyone can check that a download was
built from this source, without trusting Astrolabe.

**Build.** A `v*` tag runs [`release.yml`](.github/workflows/release.yml),
which calls [`scripts/release/reproduce.sh`](scripts/release/reproduce.sh).
That script exports the tagged commit with `git archive` (never a working
tree), builds it inside the environment pinned by
[`scripts/release/Dockerfile`](scripts/release/Dockerfile) (base image by
digest, `squashfs-tools` by exact version), with the clock set to the
commit's time. Install scripts are off; electron-builder checks the Electron
runtime against Electron's published SHA-256 sums.

**Release files.**

| File | What it is |
| --- | --- |
| `astrolabe-exit-<version>.AppImage` | The Linux app |
| `app.asar` | The app's own code, the same on every platform |
| `release-manifest.json` | Commit, build environment and SHA-256 of each file |
| `SHA256SUMS` | The same fingerprints, for `sha256sum -c` |
| `astrolabe-exit-<version>.dmg`, `astrolabe-exit-setup-<version>.exe` | Signed Mac and Windows apps, once signing is set up ([docs/signing.md](docs/signing.md)) |
| `SHA256SUMS-signed` | Their fingerprints |

Signed files can't be rebuilt byte for byte, because the signature holds a
timestamp. Instead, the release only goes out if the `app.asar` inside each
signed file is exactly the reproducible one; [docs/signing.md](docs/signing.md)
shows how to check that yourself.

**Check where a file came from.** GitHub signs a build provenance
attestation for each release file (Sigstore, recorded in its public log):

```bash
gh attestation verify astrolabe-exit-0.1.0.AppImage --repo AlgorhythmicIndustries/astrolabe-exit
```

**Rebuild it yourself.** With git and Docker:

```bash
git clone https://github.com/AlgorhythmicIndustries/astrolabe-exit
cd astrolabe-exit
scripts/release/reproduce.sh v0.1.0 ../rebuild
# Your rebuild's fingerprints must equal the release's:
diff ../rebuild/SHA256SUMS <(curl -sL https://github.com/AlgorhythmicIndustries/astrolabe-exit/releases/download/v0.1.0/SHA256SUMS) && echo identical
```

**Vouch for a release.** `scripts/release/rebuild-report.sh` does the same
rebuild and comparison, then writes a report you can add to
[`rebuilds/`](rebuilds/README.md). Astrolabe's website lists those reports
when someone checks their download.

The AppImage's filesystem is repacked with `squashfs-tools` after
electron-builder, because electron-builder's own packer stamps files with
the build time. The files inside are unchanged.

## Licence

Apache License 2.0. See [LICENSE](LICENSE).
