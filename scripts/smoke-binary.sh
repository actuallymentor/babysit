#!/usr/bin/env bash
# Smoke a compiled babysit binary like a user would, in a throwaway HOME.
# Catches compiled-only breakage that `bun test` (run from source) cannot see.
#
#   bash scripts/smoke-binary.sh dist/babysit-linux-x64

set -euo pipefail

binary="$( realpath "${1:?usage: smoke-binary.sh BINARY}" )"
repo="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
version="$( bun -p "require('$repo/package.json').version" )"

scratch="$( mktemp -d )"
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/home/.babysit" "$scratch/share"

# A fresh HOME would start the hourly background `babysit update`: opt out (v2 config)
echo '{ "version": 2, "auto_update": false }' > "$scratch/home/.babysit/config.json"

# Output and exit code of one command; never piped into grep -q (SIGPIPE under pipefail)
out="" code=0
run() { code=0; out="$( env -i PATH="$PATH" HOME="$scratch/home" TERM=dumb "$binary" "$@" 2>&1 )" || code=$?; }
fail() { echo "✗ $*"; echo "$out" | head -5; exit 1; }
expect_ok() { [ "$code" -eq 0 ] || fail "$1 (exit $code)"; grep -qF -- "$2" <<< "$out" || fail "$1"; }
expect_refused() { [ "$code" -ne 0 ] || fail "$1 (exit 0)"; grep -qF -- "$2" <<< "$out" || fail "$1"; }

# --- version ---
run --version
expect_ok "--version is not v$version" "babysit v$version"
[ "$out" = "babysit v$version" ] || fail "--version prints more than babysit v$version"
echo "✓ --version reports v$version"

# --- named mounts: an ordinary folder is accepted, listed and removed ---
run mounts add smoke "$scratch/share" --read-only
expect_ok "mounts add refused an ordinary folder" "Added smoke"
run mounts list
expect_ok "mounts list does not show smoke" "(read-only)"
run mounts remove smoke
expect_ok "mounts remove failed" "Removed smoke"
echo "✓ mounts add / list / remove"

# --- named mounts: protected sources are refused, for the right reason ---
run mounts add bad /
expect_refused "mounts add accepted /" "source cannot be /"
run mounts add bad "$scratch/home"
expect_refused "mounts add accepted ~" "cannot hold Babysit's control files"
run mounts add bad "$( dirname "$binary" )"
expect_refused "mounts add accepted the binary's folder" "cannot hold Babysit's control files"
run mounts list
expect_ok "mounts list failed" "No named mounts"
echo "✓ mounts add refuses /, ~ and the binary's folder"

echo "binary smoke: ok"
