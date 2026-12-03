#!/usr/bin/env bash

# Release gate: wait for Behavior regression tests (test.yml) on one commit,
# exit 0 once the newest main run on it passed.
#
#   GH_TOKEN=… SHA=<commit> .github/scripts/wait-for-tests.sh
#
# Needs `actions: read` (+ `contents: read` for the sparse checkout). Used by
# every job that publishes a release artifact or a `:latest` image, so nothing
# ships from a commit whose tests never passed.
#
# Eligible runs: this exact SHA, head_branch main, event push or
# workflow_dispatch. A PR or side-branch run of the same SHA never counts.
# A commit can carry several (push, re-runs, dispatches): wait while any is
# pending, then the newest completed one decides. A failing re-run or
# dispatch supersedes an older success; a newer success rescues a flake.
#
# Test knobs: VERDICT_FIXTURE=<runs.json> replaces the API call,
# POLL_SECONDS / NO_RUN_TIMEOUT shorten the waits.

set -euo pipefail

: "${SHA:?SHA is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"

poll="${POLL_SECONDS:-20}"
no_run_timeout="${NO_RUN_TIMEOUT:-600}"

# Verdict over this commit's eligible runs, as `<verdict> <url>`:
#   none     no eligible run registered yet
#   pending  at least one still queued or running
#   pass     the newest completed run succeeded
#   fail     the newest completed run did not succeed
# Newest = latest attempt start: a re-run restarts the same run id.
# shellcheck disable=SC2016  # jq variables, not shell ones
VERDICT='
  [ .workflow_runs[]
    | select( .head_sha == $sha and .head_branch == "main" )
    | select( .event == "push" or .event == "workflow_dispatch" )
  ] as $runs
  | [ $runs[] | select( .status != "completed" ) ] as $pending
  | ( $runs | sort_by( .run_started_at // .created_at ) | last ) as $newest
  | if   ( $runs | length ) == 0         then "none -"
    elif ( $pending | length ) > 0       then "pending \( $pending[0].html_url )"
    elif $newest.conclusion == "success" then "pass \( $newest.html_url )"
    else "fail \( $newest.html_url )"
    end
'

verdict() {
  if [ -n "${VERDICT_FIXTURE:-}" ]; then
    jq -r --arg sha "$SHA" "$VERDICT" "$VERDICT_FIXTURE"
  else
    gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/test.yml/runs?head_sha=${SHA}&per_page=100" \
      | jq -r --arg sha "$SHA" "$VERDICT"
  fi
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
      echo "::error::Newest Behavior regression tests run on ${SHA} did not pass (${url}); not publishing"
      exit 1
      ;;

    pending) ;;

    *)
      # The push event may not have registered its run yet (or the API blinked)
      if [ "$waited" -ge "$no_run_timeout" ]; then
        echo "::error::No Behavior regression tests run on main found for ${SHA}"
        exit 1
      fi
      ;;

  esac

  sleep "$poll"
  waited=$(( waited + poll ))

done
