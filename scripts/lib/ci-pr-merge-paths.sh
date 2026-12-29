#!/usr/bin/env bash
# stdout is a validated newline-delimited path list. A nonzero exit means
# the workflow cannot prove scope and must run every gated job.
set -eu
export LC_ALL=C

[[ "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || exit 1

if [[ "${GITHUB_EVENT_NAME:-}" == push ]]; then
  # What this push to main changed. The commit main was at must be a real
  # ancestor of what is checked out: a new branch (all zeros), a forced push or
  # a shallow clone proves nothing.
  [[ "${GITHUB_REF:-}" == refs/heads/main ]] || exit 1
  base="${PUSH_BEFORE_SHA:-}"
  [[ "$base" =~ ^[0-9a-f]{40}$ && "$base" != "$GITHUB_SHA" ]] || exit 1
  head=$(git rev-parse HEAD) || exit 1
  [[ "$head" == "$GITHUB_SHA" ]] || exit 1
  git merge-base --is-ancestor "$base" "$head" 2>/dev/null || exit 1
else
  [[ "${GITHUB_EVENT_NAME:-}" == pull_request ]] || exit 1
  [[ "${GITHUB_REF:-}" =~ ^refs/pull/[0-9]+/merge$ ]] || exit 1
  [[ "${PR_HEAD_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || exit 1

  # The event payload's base may predate the actual merge GitHub checked out.
  # Verify this is the intended synthetic merge, not a raw head or another ref.
  parents=$(git rev-list --parents -n 1 HEAD) || exit 1
  read -r head base pr extra <<< "$parents"
  [[ "$head" == "$GITHUB_SHA" && "$pr" == "$PR_HEAD_SHA" && -z "$extra" ]] || exit 1
  [[ "$base" =~ ^[0-9a-f]{40}$ && "$base" != "$pr" ]] || exit 1
  git cat-file -e "$base^{commit}" && git cat-file -e "$pr^{commit}" || exit 1
fi

raw=$(mktemp)
trap 'rm -f -- "$raw"' EXIT
# Do not collapse a deletion and addition into one rename: the old path can
# select a different guard than the new one.
git diff --no-ext-diff --no-textconv --no-renames --name-only -z "$base" "$head" -- > "$raw" || exit 1
safe=()
while IFS= read -r -d '' path; do
  # Unknown path encodings must select all guards, not feed quoted or
  # multiline filenames to the workflows' line-based area checks.
  [[ "$path" =~ ^[A-Za-z0-9._/@+\ -]+$ ]] || exit 1
  safe+=("$path")
done < "$raw"
[[ -z "${path:-}" ]] || exit 1
if (( ${#safe[@]} )); then printf '%s\n' "${safe[@]}"; fi
