#!/usr/bin/env bash

# E2E base image on GHCR: the full production Dockerfile (~3 min to build).
#
#   .github/scripts/e2e-base.sh publish   e2e-base job: build + push a missing tag
#   .github/scripts/e2e-base.sh restore   e2e job: pull the tag, else build locally
#
# Env: ASSETS_HASH (hashFiles of src/docker/assets), OWNER (repository owner).
#
# The tag is content-addressed: assets hash + ISO week. The same week feeds
# RUNTIME_REFRESH, so volatile layers (Chrome, agent CLIs) refresh weekly.
# Only the trusted `publish` mode ever pushes, and only that exact tag: no
# `:latest`, no registry layer cache a PR could poison for main.

set -euo pipefail

: "${ASSETS_HASH:?ASSETS_HASH is required}"
: "${OWNER:?OWNER is required}"

mode="${1:?usage: e2e-base.sh publish|restore}"
week="$(date -u +%G-w%V)"
ref="ghcr.io/${OWNER,,}/babysit-e2e-base:${ASSETS_HASH:0:24}-${week}"

build() {
  docker build --build-arg "RUNTIME_REFRESH=${week}" -t "$ref" src/docker/assets
}

case "$mode" in

  publish)
    # Already published this week: nothing to do, and no layers to download
    if docker manifest inspect "$ref" > /dev/null 2>&1; then
      echo "Base image already published: $ref"
      exit 0
    fi
    echo "Base image missing: building $ref"
    build
    docker push --quiet "$ref"
    ;;

  restore)
    if docker pull --quiet "$ref"; then
      echo "Base image cache hit: $ref"
      docker tag "$ref" babysit:e2e-base
      # images.js trusts the tag instead of rebuilding it
      echo "BABYSIT_E2E_SKIP_BASE_BUILD=1" >> "$GITHUB_ENV"
    else
      # Fork PRs (e2e-base skipped) or a brand-new tag: images.js builds it
      # locally. Nothing in this job can push.
      echo "::notice::No published base image $ref; building locally"
    fi
    ;;

  *)
    echo "usage: e2e-base.sh publish|restore" >&2
    exit 2
    ;;

esac
