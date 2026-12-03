#!/usr/bin/env bash

# Release gate: wait for Behavior regression tests (test.yml) on one commit,
# exit 0 only when that run passed.
#
#   GH_TOKEN=… SHA=<commit> .github/scripts/wait-for-tests.sh
#
# Needs `actions: read`. Used by every job that publishes a release artifact
# or a `:latest` image, so nothing ships from a commit whose tests failed.

set -euo pipefail

: "${SHA:?SHA is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"

# Newest non-PR run of test.yml for this commit (push, or a manual dispatch)
latest_run() {
  gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/test.yml/runs?head_sha=${SHA}&per_page=20" \
    --jq '[ .workflow_runs[] | select( .event != "pull_request" ) ][0] // empty | "\(.status) \(.conclusion) \(.html_url)"'
}

waited=0
while true; do

  status="" conclusion="" url=""
  read -r status conclusion url <<< "$(latest_run)" || true

  if [ -z "$status" ]; then
    # The push event may not have registered its run yet
    if [ "$waited" -ge 600 ]; then
      echo "::error::No Behavior regression tests run found for ${SHA}"
      exit 1
    fi
  elif [ "$status" = "completed" ]; then
    echo "Behavior regression tests: ${conclusion} (${url})"
    [ "$conclusion" = "success" ] && exit 0
    echo "::error::Behavior regression tests did not pass on ${SHA}; not publishing"
    exit 1
  fi

  sleep 20
  waited=$(( waited + 20 ))

done
