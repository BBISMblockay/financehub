#!/usr/bin/env bash
# Deploys the edge functions a merge changed, one after another, inside the
# SAME job that applied the merge's migrations.
#
# Why this is a script and not a call to deploy-edge-function.yml any more:
# calling that workflow once per function made every function its own job, and
# every job waits in GitHub's runner queue on its own. Measured on the merge of
# #1602 (2026-12-08): about one minute of real work -- 10s of migrations, 24s
# and 18s of deploys -- spread over three queue waits of 3m15s, 1m29s and
# 2m58s, and the run behind it waited for all of that too. One job is one wait.
#
# What it keeps from the called workflow, each pinned by
# scripts/tests/deploy-edge-functions.test.mjs:
#   * main only. Production deploys come from main (CLAUDE.md).
#   * the --no-verify-jwt list has ONE home, deploy-edge-function.yml. It is
#     READ from there, never copied here: a function missing from a second
#     copy would be redeployed with JWT verification on and reject its own
#     callers before the handler runs.
#   * one function at a time, in case two of them share a file.
#   * a failed function does not stop the ones after it (the old matrix was
#     fail-fast: false), and the run is red if any failed.
#   * a slug reaches the shell only after it is checked.
#
# usage: deploy-edge-functions.sh <file with one function slug per line>
set -uo pipefail

LIST_FILE="${1:-}"
PROJECT_REF="${SUPABASE_PROJECT_REF:-}"
DEPLOY_WORKFLOW="${DEPLOY_WORKFLOW_FILE:-.github/workflows/deploy-edge-function.yml}"
FUNCTIONS_DIR="${FUNCTIONS_DIR:-supabase/functions}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"

stop() { echo "::error::$1"; exit 1; }

[ -n "$LIST_FILE" ] && [ -f "$LIST_FILE" ] || stop "no list of functions to deploy was given"
[ "${GITHUB_REF:-}" = "refs/heads/main" ] || stop "edge functions deploy from main only (this is ${GITHUB_REF:-an unknown ref})"
[[ "$PROJECT_REF" =~ ^[a-z]{20}$ ]] || stop "SUPABASE_PROJECT_REF must be a 20-letter Supabase project ref"
[ -n "${SUPABASE_ACCESS_TOKEN:-}" ] || stop "SUPABASE_ACCESS_TOKEN secret is not set"

# Exactly one NO_JWT_FUNCTIONS="..." line, and not an empty one. Anything else
# means the list moved or was reshaped, and guessing "no function is public"
# would break every webhook and OAuth callback this push touched.
[ -f "$DEPLOY_WORKFLOW" ] || stop "$DEPLOY_WORKFLOW not found, so the --no-verify-jwt list cannot be read"
mapfile -t no_jwt_lines < <(sed -n 's/^[[:space:]]*NO_JWT_FUNCTIONS="\([^"]*\)"[[:space:]]*$/\1/p' "$DEPLOY_WORKFLOW")
[ "${#no_jwt_lines[@]}" -eq 1 ] || stop "expected exactly one NO_JWT_FUNCTIONS line in $DEPLOY_WORKFLOW, found ${#no_jwt_lines[@]}"
NO_JWT_FUNCTIONS="${no_jwt_lines[0]}"
[ -n "${NO_JWT_FUNCTIONS// /}" ] || stop "NO_JWT_FUNCTIONS in $DEPLOY_WORKFLOW is empty"

{ echo ""; echo "### Edge function deploys"; echo ""; } >> "$SUMMARY"

failed=0
deployed=0
while IFS= read -r slug || [ -n "$slug" ]; do
  [ -n "$slug" ] || continue
  if [[ ! "$slug" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]]; then
    echo "::error::refusing '$slug' -- not a function slug"
    echo "- \`$slug\`: refused, not a function slug" >> "$SUMMARY"
    failed=$((failed + 1))
    continue
  fi
  entry="$FUNCTIONS_DIR/$slug/index.ts"
  if [ ! -f "$entry" ]; then
    echo "::error::$entry not found"
    echo "- \`$slug\`: failed, $entry not found" >> "$SUMMARY"
    failed=$((failed + 1))
    continue
  fi

  echo "::group::Deploy $slug"
  echo "Project ref : $PROJECT_REF"
  echo "Commit      : $(git rev-parse HEAD 2>/dev/null || echo unknown)"
  echo "Bytes       : $(wc -c < "$entry")"
  echo "SHA256      : $(sha256sum "$entry" | cut -d' ' -f1)"
  # verify_jwt is passed ONLY for a function on the list. Every other function
  # keeps the default, which is verification on.
  if [[ " $NO_JWT_FUNCTIONS " == *" $slug "* ]]; then
    echo "Public      : yes (--no-verify-jwt)"
    supabase functions deploy "$slug" --no-verify-jwt --project-ref "$PROJECT_REF" --yes
  else
    supabase functions deploy "$slug" --project-ref "$PROJECT_REF" --yes
  fi
  status=$?
  echo "::endgroup::"

  if [ "$status" -eq 0 ]; then
    deployed=$((deployed + 1))
    echo "- \`$slug\`: deployed" >> "$SUMMARY"
  else
    failed=$((failed + 1))
    echo "::error::deploy of $slug failed (exit $status)"
    echo "- \`$slug\`: FAILED (exit $status)" >> "$SUMMARY"
  fi
done < "$LIST_FILE"

echo "Deployed $deployed, failed $failed."
[ "$failed" -eq 0 ] || exit 1
[ "$deployed" -gt 0 ] || stop "the list of functions to deploy was empty"
