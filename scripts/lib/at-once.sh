#!/usr/bin/env bash
# Run a job's steps several at a time, on the one runner it already has.
#
#   defaults: { run: { shell: 'bash scripts/lib/at-once.sh keep {0}' } }
#   ... the job's steps, written as usual ...
#   - name: Every step above has passed
#     if: ${{ !cancelled() }}
#     shell: bash
#     run: bash scripts/lib/at-once.sh run 4
#
# As a step's shell, `keep` only writes the step down. The last step runs them
# all. Each gets its own copy of the checkout and its own temporary directory,
# because some suites edit a source file to prove a guard and put it back.
#
# A step that must really happen where it stands -- an install -- names
# `shell: bash`. ci-scope-gate.test.mjs holds the shape: the last step is
# always there, runs whatever failed before it, and nothing follows it. It is not
# `always()`: GitHub does not stop such a step when it cancels the run.
set -uo pipefail

kept=${AT_ONCE_DIR:-${RUNNER_TEMP:?}/at-once-${GITHUB_JOB:-job}}

if [ "${1:-}" = keep ]; then
  # Any failure to write a step down fails the step, and so the job: the last
  # step can only count what is here. The script appears whole or not at all.
  set -e
  mkdir -p "$kept"
  n=$(printf '%03d' "$(find "$kept" -name '*.sh' | wc -l)")
  { export -p; printf 'cd "$AT_ONCE_COPY%s" || exit 1\n' "${PWD#"${GITHUB_WORKSPACE:-$PWD}"}"; } > "$kept/$n.env"
  cp -- "${2:?the step}" "$kept/$n.part"
  cmp -s -- "$2" "$kept/$n.part"
  mv -- "$kept/$n.part" "$kept/$n.sh"
  echo "Runs in the last step of this job, as number $n."
  exit 0
fi

# Tracked files are copied; what an install put down is only linked.
checkout() {
  mkdir "$copy/tmp" "$copy/repo" || return 1
  (cd "$AT_ONCE_ROOT" && git ls-files -z | tar --null -T - -cf -) | tar -xf - -C "$copy/repo" || return 1
  local dirs dir
  dirs=$(cd "$AT_ONCE_ROOT" && find . -name node_modules -prune -printf '%P\n') || return 1
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    mkdir -p "$copy/repo/$(dirname "$dir")" && ln -s "$AT_ONCE_ROOT/$dir" "$copy/repo/$dir" || return 1
  done <<< "$dirs"
  ln -s "$AT_ONCE_ROOT/.git" "$copy/repo/.git"
}

if [ "${1:-}" = one ]; then
  n=$2; began=$SECONDS
  copy=$(mktemp -d) && checkout > "$kept/$n.log" 2>&1 || {
    echo "::error::step $n never ran -- its copy of the checkout could not be made"; cat "$kept/$n.log"; rm -rf -- "${copy:-}"; exit 0; }
  # The same shell GitHub gives a step that names none.
  AT_ONCE_COPY="$copy/repo" bash -c '. "$1" || exit 1; export TMPDIR="$3" GITHUB_WORKSPACE="$AT_ONCE_COPY"; exec bash -e "$2"' _ "$kept/$n.env" "$kept/$n.sh" "$copy/tmp" > "$kept/$n.log" 2>&1
  code=$?
  echo "$code" > "$kept/$n.code"
  rm -rf -- "$copy"
  # A step cannot see its own name; the guards it sweeps and the suite do.
  title=$(grep -oE '[A-Z0-9_]+_MUTATION|\bMUT\b|[A-Za-z0-9_./-]+\.(test\.)?(mjs|js|sh)' "$kept/$n.sh" | awk '!seen[$0]++' | head -3 | paste -sd' ')
  # One write, so four of them never print through each other.
  if [ "$code" = 0 ]; then printf '%s\n' "ok   $n  $((SECONDS - began))s  $title"
  else { echo "::group::FAIL $n  $((SECONDS - began))s  $title"; tail -c 60000 "$kept/$n.log"; echo '::endgroup::'
    echo "::error::step $n failed with exit $code: $title"; } > "$kept/$n.out"; cat "$kept/$n.out"; fi
  exit 0
fi

[ "${1:-}" = run ] || { echo "usage: at-once.sh keep <file> | run <how many at once>"; exit 2; }
jobs=${2:?how many at once}
AT_ONCE_ROOT=${GITHUB_WORKSPACE:-$PWD}; export AT_ONCE_ROOT
total=$(find "$kept" -name '*.sh' 2>/dev/null | wc -l)
[ "$total" -gt 0 ] || { echo "::error::no step was kept to run"; exit 1; }
rm -f -- "$kept"/*.code
# The longest list of guards first: it is what the job would end up waiting for.
find "$kept" -name '*.sh' -printf '%s %f\n' | sort -rn | sed 's/.* //; s/\.sh$//' \
  | xargs -P "$jobs" -I{} bash "$0" one {}
ended=$(find "$kept" -name '*.code' | wc -l)
passed=$(cat "$kept"/*.code 2>/dev/null | grep -cx 0)
echo "$passed of $total steps passed."
[ "$ended" = "$total" ] && [ "$passed" = "$total" ]
