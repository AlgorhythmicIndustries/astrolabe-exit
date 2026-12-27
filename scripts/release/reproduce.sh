#!/usr/bin/env bash
# Rebuild a commit of Astrolabe Exit exactly as its release was built.
#
#   scripts/release/reproduce.sh <git-ref> <empty-output-dir>
#
# Builds only the committed tree (git archive), inside the pinned image, with
# the clock set to the commit's time. The output dir then holds the release
# files, release-manifest.json and SHA256SUMS. Needs git and Docker.
set -euo pipefail
ref=${1:?usage: reproduce.sh <git-ref> <empty-output-dir>}
out=${2:?usage: reproduce.sh <git-ref> <empty-output-dir>}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
# The build environment: the pinned base image plus pinned squashfs-tools.
image=astrolabe-exit-builder:$(sha256sum "$here/Dockerfile" | cut -c1-12)
docker build -q -t "$image" "$here" >/dev/null

commit=$(git -C "$repo" rev-parse --verify "$ref^{commit}")
epoch=$(git -C "$repo" log -1 --format=%ct "$commit")
mkdir -p "$out"
out=$(cd "$out" && pwd)
if [ -n "$(ls -A "$out")" ]; then echo "output dir must be empty: $out" >&2; exit 1; fi

mkdir "$out/src"
git -C "$repo" archive "$commit" | tar -x -C "$out/src"

docker run --rm \
  --user "$(id -u):$(id -g)" \
  -e HOME=/tmp/home \
  -e SOURCE_DATE_EPOCH="$epoch" \
  -e COMMIT="$commit" \
  -v "$out/src:/src" \
  "$image" bash /src/scripts/release/build.sh

for f in "$out"/src/desktop/dist/*.AppImage "$out"/src/desktop/dist/release-manifest.json "$out"/src/desktop/dist/SHA256SUMS; do
  cp "$f" "$out/"
done
cp "$out/src/desktop/dist/linux-unpacked/resources/app.asar" "$out/app.asar"
echo "built $commit into $out"
