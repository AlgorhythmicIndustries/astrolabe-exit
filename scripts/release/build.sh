#!/usr/bin/env bash
# Builds the desktop release inside the pinned image (see Dockerfile). Run it
# through reproduce.sh, never directly on a workstation: the image is what
# makes two builds of one commit come out byte-for-byte the same.
set -euo pipefail
: "${SOURCE_DATE_EPOCH:?set to the commit time}"
: "${COMMIT:?set to the commit being built}"
export TZ=UTC LC_ALL=C.UTF-8 LANG=C.UTF-8
export npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false
export CSC_IDENTITY_AUTO_DISCOVERY=false # signing is a separate, later step

cd /src/cli
# The CLI's runtime packages only: its dev tooling (and the program SDK used
# by its tests) is not part of the app.
npm ci --omit=dev --ignore-scripts

cd /src/desktop
# Install scripts stay off: electron-builder fetches the Electron runtime
# itself and checks it against Electron's published SHA-256 sums.
npm ci --ignore-scripts
npm run build
npx electron-builder --linux AppImage --publish never

node /src/scripts/release/check-fuses.mjs dist/linux-unpacked/astrolabe-exit-desktop

# electron-builder's own mksquashfs stamps every file with the build time, so
# two builds differ even though the files inside are identical. Repack the
# AppImage's filesystem with squashfs-tools, which takes its times from
# SOURCE_DATE_EPOCH and packs deterministically. The runtime (the ELF loader
# in front of the filesystem) is kept as electron-builder made it.
appimage=$(ls dist/*.AppImage)
offset=$(node /src/scripts/release/elf-size.mjs "$appimage")
work=$(mktemp -d)
unsquashfs -q -n -o "$offset" -d "$work/root" "$appimage"
find "$work/root" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
head -c "$offset" "$appimage" > "$work/runtime"
mksquashfs "$work/root" "$work/fs.sqfs" -root-owned -noappend -no-xattrs \
  -comp gzip -b 131072 -quiet -no-progress
cat "$work/runtime" "$work/fs.sqfs" > "$appimage"
chmod 755 "$appimage"
rm -rf "$work"

node /src/scripts/release/manifest.mjs
