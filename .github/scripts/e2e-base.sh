#!/usr/bin/env bash

# E2E base image on GHCR: the full production Dockerfile (~3 min to build).
#
#   .github/scripts/e2e-base.sh publish   e2e-base job (main only): build + push a missing tag
#   .github/scripts/e2e-base.sh restore   e2e job: pull the tag, else build locally
#
# Env: OWNER (repository owner). Run from the repo root of a git checkout.
#
# The tag is content-addressed: assets tree hash + ISO week. The same week
# feeds RUNTIME_REFRESH (Chrome layer); agent CLI stages default to latest and
# the runner has no layer cache, so they are fresh on every build.
# Only main (push or dispatch) runs `publish`, and only that exact tag: no
# `:latest`, no registry layer cache. PRs never push, so a PR cannot plant an
# image main would later pull; a PR with main's assets reuses main's tag.

set -euo pipefail

: "${OWNER:?OWNER is required}"

mode="${1:?usage: e2e-base.sh publish|restore}"
week="$(date -u +%G-w%V)"

# `ls-tree` lists mode, blob hash and path per file, so renames and chmods
# change the tag too (hashFiles only sees contents)
assets_hash="$(git ls-tree -r HEAD src/docker/assets | sha256sum | cut -c1-24)"
ref="ghcr.io/${OWNER,,}/babysit-e2e-base:${assets_hash}-${week}"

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
    # Never fails the job: any pull/tag error (no login, no tag, outage)
    # leaves BABYSIT_E2E_SKIP_BASE_BUILD unset, so images.js builds locally
    if docker pull --quiet "$ref" && docker tag "$ref" babysit:e2e-base; then
      echo "Base image cache hit: $ref"
      # images.js trusts the tag instead of rebuilding it
      echo "BABYSIT_E2E_SKIP_BASE_BUILD=1" >> "$GITHUB_ENV"
    else
      # PR with changed assets, fork without registry access, or a publish
      # that failed: images.js builds it locally. Nothing in this job pushes.
      echo "::notice::No published base image $ref; building locally"
    fi
    ;;

  *)
    echo "usage: e2e-base.sh publish|restore" >&2
    exit 2
    ;;

esac
