# Signed Mac and Windows releases

Mac and Windows warn people about apps from unknown developers, and a
person in a hurry will click through that warning for a fake app just as
readily as for the real one. A signed app instead shows Astrolabe's name as
the publisher, and the operating system refuses it if anyone changes it.

The release workflow ([`release.yml`](../.github/workflows/release.yml)) has
a `mac` and a `windows` job for this. Each runs only once its accounts are
set up; until then a release has the Linux build alone.

## How signing fits with reproducible builds

A signed file can't be rebuilt byte for byte: the signature holds a
timestamp and a key only Astrolabe has. So each signed file is checked a
different way:

1. The Linux job builds the app reproducibly. Its `app.asar` (the app's own
   code) is listed in `SHA256SUMS`, and every rebuilder gets the same one.
2. The Mac and Windows jobs build the same commit and sign it. Before the
   release is drafted, [`signed-entry.mjs`](../scripts/release/signed-entry.mjs)
   opens the signed file and checks that its `app.asar` is exactly the
   Linux one. If it differs, there is no release.
3. Signed files are listed in `SHA256SUMS-signed` and in
   `release-manifest.json`, with the publisher name the operating system
   shows. `SHA256SUMS` keeps only the files anyone can rebuild, so a
   rebuilder's `SHA256SUMS` still equals the release's.

Anyone can repeat step 2 on a downloaded file:

```bash
# Mac
hdiutil attach -readonly -nobrowse -mountpoint /tmp/exit astrolabe-exit-<version>.dmg
shasum -a 256 "/tmp/exit/Astrolabe Exit.app/Contents/Resources/app.asar"
hdiutil detach /tmp/exit

# Windows (7-Zip), or Linux with p7zip
7z x -oinstaller astrolabe-exit-setup-<version>.exe
7z x -oapp 'installer/$PLUGINSDIR/app-64.7z'
sha256sum app/resources/app.asar
```

The result must equal the `app.asar` line in the release's `SHA256SUMS`.
Unsigned Mac and Windows builds of v0.1.0 made in the pinned build image
had the same `app.asar` as the Linux build (`de92f2a2…`).

## Mac: Apple Developer ID

Needs an Apple Developer Program membership in the company's name ($99 a
year; enrolling as an organisation needs a D-U-N-S number). Then:

1. Create a **Developer ID Application** certificate and export it with its
   private key as a `.p12` file.
2. In App Store Connect, create an API key for notarization (Users and
   Access → Integrations → App Store Connect API).

Repository secrets:

| Secret | Value |
| --- | --- |
| `MAC_CERT_P12_BASE64` | The `.p12` file, base64 |
| `MAC_CERT_PASSWORD` | Its password |
| `APPLE_API_KEY_P8` | The API key file's contents (`AuthKey_….p8`) |
| `APPLE_API_KEY_ID` | The key's ID |
| `APPLE_API_ISSUER` | The issuer ID shown above the keys |

Then set the repository variable `SIGN_MAC` to `true`. The job builds a
universal app (Apple silicon and Intel), notarizes and staples both the app
and the disk image, and checks them with `codesign`, `spctl` and `stapler`.

## Windows: Azure Trusted Signing

Windows code-signing keys must now be kept in hardware, so a certificate
file can't be stored as a secret. Azure Trusted Signing (Microsoft's
managed signing service, from about $10 a month) holds the key instead.
Microsoft verifies the company before it issues the certificate; check its
current eligibility rules first.

1. Create a Trusted Signing account and a **Public Trust** certificate
   profile, and complete identity validation for the company.
2. Create a Microsoft Entra app registration with a client secret, and
   give it the *Trusted Signing Certificate Profile Signer* role on the
   profile.

Repository secrets:

| Secret | Value |
| --- | --- |
| `AZURE_TENANT_ID` | Entra tenant ID |
| `AZURE_CLIENT_ID` | The app registration's client ID |
| `AZURE_CLIENT_SECRET` | Its client secret |

Repository variables:

| Variable | Value |
| --- | --- |
| `SIGN_WINDOWS` | `true` |
| `WIN_PUBLISHER` | The publisher name exactly as in the certificate |
| `AZURE_SIGNING_ENDPOINT` | The account's endpoint, e.g. `https://eus.codesigning.azure.net` |
| `AZURE_SIGNING_ACCOUNT` | The Trusted Signing account name |
| `AZURE_SIGNING_PROFILE` | The certificate profile name |

At signing time electron-builder installs Microsoft's `TrustedSigning`
PowerShell module from the PowerShell Gallery (version 0.5.0 or later, not
pinned). That module runs with the signing credentials, which is a reason to
keep the Entra app's role limited to this one profile.

## After the first signed release

Add each signed download, with its publisher, to the Astrolabe website's
list of releases (`astrolabe-frontend/src/data/exitAppRelease.ts`), so
**Check my copy** recognises it and tells people which publisher name to
expect.
