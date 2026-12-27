#!/usr/bin/env bash
# Rebuild a release and record whether it matches, for anyone who wants to
# vouch for it.
#
#   scripts/release/rebuild-report.sh <tag> <empty-output-dir> "<who you are>" [SHA256SUMS]
#
# Rebuilds <tag> with reproduce.sh, compares the result with the release's
# SHA256SUMS (downloaded from the GitHub release unless a file is given) and
# writes <output-dir>/rebuild-report.json. Exits non-zero if anything
# differs. To add your report to the record, open a pull request that adds it
# as rebuilds/<tag>/<your-name>.json. Needs git, Docker and curl.
set -euo pipefail
tag=${1:?usage: rebuild-report.sh <tag> <empty-output-dir> "<who you are>" [SHA256SUMS]}
out=${2:?usage: rebuild-report.sh <tag> <empty-output-dir> "<who you are>" [SHA256SUMS]}
who=${3:?usage: rebuild-report.sh <tag> <empty-output-dir> "<who you are>" [SHA256SUMS]}
sums_file=${4:-}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)

"$here/reproduce.sh" "$tag" "$out"
out=$(cd "$out" && pwd)

if [ -n "$sums_file" ]; then
  cp "$sums_file" "$out/release-SHA256SUMS"
else
  curl -fsSL "https://github.com/AlgorhythmicIndustries/astrolabe-exit/releases/download/$tag/SHA256SUMS" \
    -o "$out/release-SHA256SUMS"
fi

if diff -u "$out/release-SHA256SUMS" "$out/SHA256SUMS"; then matches=true; else matches=false; fi

json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
{
  printf '{\n'
  printf '  "tag": "%s",\n' "$(json_escape "$tag")"
  printf '  "commit": "%s",\n' "$(git -C "$repo" rev-parse --verify "$tag^{commit}")"
  printf '  "rebuiltBy": "%s",\n' "$(json_escape "$who")"
  printf '  "date": "%s",\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '  "machine": { "os": "%s", "arch": "%s", "docker": "%s" },\n' \
    "$(json_escape "$(uname -sr)")" "$(uname -m)" "$(json_escape "$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo unknown)")"
  printf '  "sha256": {\n'
  awk '{ printf "%s    \"%s\": \"%s\"", (NR > 1 ? ",\n" : ""), $2, $1 } END { printf "\n" }' "$out/SHA256SUMS"
  printf '  },\n'
  printf '  "matchesRelease": %s\n' "$matches"
  printf '}\n'
} > "$out/rebuild-report.json"

cat "$out/rebuild-report.json"
if [ "$matches" != true ]; then
  echo "MISMATCH: this rebuild differs from the release" >&2
  exit 1
fi
echo "This rebuild matches the release."
