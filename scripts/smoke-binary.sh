#!/usr/bin/env bash
# Smoke a compiled babysit binary like a user would, in a throwaway HOME.
# Catches compiled-only breakage that `bun test` (run from source) cannot see.
#
#   bash scripts/smoke-binary.sh dist/babysit-linux-x64

set -euo pipefail

binary="$( realpath "${1:?usage: smoke-binary.sh BINARY}" )"
version="$( node -p "require('./package.json').version" )"

# Keep the binary out of the scratch tree: its own folder is a protected mount source
scratch="$( mktemp -d )"
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/home" "$scratch/share"

run() { env -i PATH="$PATH" HOME="$scratch/home" TERM=dumb "$binary" "$@" 2>&1; }
fail() { echo "✗ $*"; exit 1; }

# --- version ---
run --version | grep -q "v$version" || fail "--version is not v$version"
echo "✓ --version reports v$version"

# --- named mounts: an ordinary folder is accepted, listed and removed ---
run mounts add smoke "$scratch/share" --read-only | grep -q 'Added smoke' || fail "mounts add refused an ordinary folder"
run mounts list | grep -q '^smoke ' || fail "mounts list does not show smoke"
run mounts remove smoke | grep -q 'Removed smoke' || fail "mounts remove failed"
echo "✓ mounts add / list / remove"

# --- named mounts: protected sources are still refused ---
mkdir -p "$scratch/home/.babysit"
for refused in / "$scratch/home" "$( dirname "$binary" )"; do
    if run mounts add bad "$refused" | grep -q 'Added bad'; then fail "mounts add accepted $refused"; fi
done
echo "✓ mounts add refuses /, ~ and the binary's folder"

echo "binary smoke: ok"
