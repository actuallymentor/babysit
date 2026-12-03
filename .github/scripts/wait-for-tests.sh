#!/usr/bin/env bash

# Release gate: wait for Behavior regression tests (test.yml) on one commit,
# exit 0 once any non-PR run of it passed there.
#
#   GH_TOKEN=… SHA=<commit> .github/scripts/wait-for-tests.sh
#
# Needs `actions: read` (+ `contents: read` for the sparse checkout). Used by
# every job that publishes a release artifact or a `:latest` image, so nothing
# ships from a commit whose tests never passed.
#
# A commit can carry several runs (push, re-runs, manual dispatches). Any
# success counts, so a flaky push run rescued by a dispatch still releases;
# it fails only when none succeeded and none is still pending.

set -euo pipefail

: "${SHA:?SHA is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"

# Verdict over this commit's non-PR runs, as `<verdict> <url>`:
#   pass     some run succeeded (a push run preferred for the link)
#   pending  none succeeded yet, at least one still queued or running
#   fail     every run completed without success
#   none     no run registered yet
# shellcheck disable=SC2016  # jq variables, not shell ones
VERDICT='
  [ .workflow_runs[] | select( .event != "pull_request" ) ] as $runs
  | ( [ $runs[] | select( .status == "completed" and .conclusion == "success" ) ]
      | sort_by( .event != "push" ) ) as $passed
  | ( [ $runs[] | select( .status != "completed" ) ] ) as $pending
  | if   ( $passed | length ) > 0  then "pass \( $passed[0].html_url )"
    elif ( $pending | length ) > 0 then "pending \( $pending[0].html_url )"
    elif ( $runs | length ) > 0    then "fail \( $runs[0].html_url )"
    else "none -"
    end
'

verdict() {
  gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/test.yml/runs?head_sha=${SHA}&per_page=50" --jq "$VERDICT"
}

waited=0
while true; do

  state="" url=""
  read -r state url <<< "$(verdict)" || true

  case "$state" in

    pass)
      echo "Behavior regression tests passed (${url})"
      exit 0
      ;;

    fail)
      echo "::error::Behavior regression tests did not pass on ${SHA} (${url}); not publishing"
      exit 1
      ;;

    pending) ;;

    *)
      # The push event may not have registered its run yet (or the API blinked)
      if [ "$waited" -ge 600 ]; then
        echo "::error::No Behavior regression tests run found for ${SHA}"
        exit 1
      fi
      ;;

  esac

  sleep 20
  waited=$(( waited + 20 ))

done
