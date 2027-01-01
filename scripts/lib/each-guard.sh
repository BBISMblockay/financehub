#!/usr/bin/env bash
# Run one suite once per mutation, several at a time, and require every one of
# them to fail it.
#
#   each-guard.sh <ENV_NAME> <how many at once> <seconds per run> <suite command> -- <mutation>...
#
# A sweep is a list of independent runs that mostly wait, so running them one
# after another leaves a four-core runner idle. What each run must prove is
# unchanged: exit 0 is an untested guard, 3 (or a "pattern missing" line) a
# stale one, 4/124/137 a run that never finished (retried once, then named).
#
# The unmutated suite runs FIRST AS A CONTROL, beside itself, at the same
# parallelism, and must pass: a runner too loaded to pass the real page would
# otherwise "catch" every mutation by timing out.
#
# GUARD_STARTS=<file> (optional) lets a guard begin its suite at the part that
# catches it, through V2_TEST_START; the suite still runs every other part after
# it. Every start used has its own unmutated controls, as many side by side as
# the sweep runs, all from that start: guards that share one run together too.
set -uo pipefail

if [ "${1:-}" = "--one" ]; then
  env_name=$2; limit=$3; suite=$4; name=$5
  # Written by this script for every guard, beside the controls it ran.
  start=$(awk -v n="$name" '$1 "" == n "" { print $2 }' "$GUARD_LOGS/starts")
  [ -n "$start" ] && [ -f "$GUARD_LOGS/passed-$start" ] || { echo "::error::mutation $name has no passing control for its start"; exit 1; }
  log="$GUARD_LOGS/$name.log"
  began=$SECONDS
  # A browser suite must say WHY it is red: a failed assertion, or a page that
  # never did what the suite waited for. A browser that did not start, or died,
  # exits 1 just the same and proves nothing.
  browser=''; case "$suite" in *v2/tests/browser/*) browser=1;; esac
  unproven() {
    [ -n "$browser" ] && [ "$code" = 1 ] || return 1
    # First, and whatever else the log says: a suite that catches its own errors
    # reports a dead browser as a failed assertion.
    grep -qE 'browserType\.|browser\.new(Context|Page)|(page, context or browser|[Tt]arget|[Bb]rowser) (has been )?closed|(Page|Target) crashed|page\.[a-zA-Z]+: net::ERR_|EADDRINUSE|EMFILE|EAGAIN' "$log" && return 0
    # An error the suite itself threw is its own verdict: the frame under it is
    # the suite's file, and it is not a Playwright call that gave up.
    awk '/^ *Error: / { said = !/Error: [a-zA-Z]+\.[a-zA-Z$]+: /; next }
         said && /^ +at / { if (/v2\/tests\/browser\/[a-z0-9-]+\.test\.js:[0-9]+/) { found = 1; exit } said = 0 }
         END { exit !found }' "$log" && return 1
    ! grep -qE ': stopped at the first failure$|AssertionError|(waitFor|click|fill|locator)[A-Za-z.()]*: Timeout [0-9]+ ?ms exceeded|page\.(\$?eval|evaluate)[A-Za-z]*: ' "$log"
  }
  for attempt in 1 2; do
    env "$env_name=$name" V2_TEST_STOP_AT_FIRST_FAILURE=1 V2_TEST_START="$start" timeout -k 10 "$limit" bash -c "$suite" >"$log" 2>&1
    code=$?
    case "$code" in 4|124|137) [ "$attempt" = 1 ] && { echo "mutation $name hung; one retry"; continue; };; esac
    [ "$attempt" = 1 ] && unproven && { echo "mutation $name ended without a failed assertion; one retry"; continue; }
    break
  done
  why=''
  case "$code" in
    0) why='did not fail the suite -- the guard it removes is untested';;
    3) why='is stale -- its pattern is no longer in the source';;
    4|124|137) why='hung twice -- the suite never finished, so the guard is untested';;
    *) # Failing before the guard was ever tried is not the guard at work. The
       # suites say so in several ways; the last line is a run that broke.
       if grep -qiE 'pattern (is )?(missing|not found|stale)|could not find its target|unknown mutation|mutation [^ ]+( mutation)? (no longer matches|did not apply|matched nothing)|the [^ ]+ mutation matched nothing' "$log" \
         || grep -qiE "(^|[^a-z0-9_])$name(:.* no longer (carries|matches)| is stale)" "$log"; then
         why='no longer matches the source -- update its pattern, do not leave it dead'
       elif grep -qE 'ERR_MODULE_NOT_FOUND|Cannot find (module|package)|ENOSPC|out of memory|Executable doesn.t exist' "$log"; then
         why='never ran -- the run itself broke'
       # A failed assertion exits 1 in every suite swept here. Anything else is
       # a crash or a command that could not start, and `node --test` folds a
       # crashed file into its own exit 1 and only says so in the log.
       elif [ "$code" != 1 ] || grep -qE "signal: '?SIG|exitCode: ([02-9]|1[0-9])" "$log"; then
         why="ended abnormally (exit $code) -- a crash is not the guard at work"
       elif unproven; then
         why='ended without a failed assertion -- the browser or the suite broke, so the guard is untested'
       fi;;
  esac
  if [ -n "$why" ]; then
    echo "::error::mutation $name $why"; tail -20 "$log"
    exit 1
  fi
  ended=$(sed -n 's/^ *Ended in part \([0-9]*\),.*/\1/p' "$log" | tail -1)
  echo "guard $name $((SECONDS - began))s$([ "$start" = 0 ] || echo " from part $start")$([ "${ended:-$start}" = "$start" ] || echo ", caught in part $ended")"
  exit 0
fi

env_name=${1:?env name}; jobs=${2:?how many at once}; limit=${3:?seconds}; suite=${4:?suite command}
[ "${5:-}" = "--" ] || { echo "::error::each-guard.sh wants -- before the mutation names"; exit 2; }
shift 5
[ "$#" -gt 0 ] || { echo "::error::no mutations were given"; exit 2; }
[ "$(printf '%s\n' "$@" | sort | uniq -d)" = '' ] || { echo "::error::a mutation is listed twice"; exit 2; }
GUARD_LOGS=$(mktemp -d); export GUARD_LOGS
trap 'rm -rf -- "$GUARD_LOGS"' EXIT

if [ -n "${GUARD_STARTS:-}" ]; then
  node "$(dirname "$0")/each-guard-starts.mjs" of "$GUARD_STARTS" "$@" >"$GUARD_LOGS/starts" || { echo "::error::$GUARD_STARTS could not be read"; exit 2; }
else
  printf '%s 0\n' "$@" >"$GUARD_LOGS/starts"
fi
mapfile -t orders < <(awk '{ print $2 }' "$GUARD_LOGS/starts" | sort -nu)
controls=()
for order in "${orders[@]}"; do
  for ((i = 0; i < jobs; i++)); do controls+=("$order"); done
done
bad=0
for ((from = 0; from < ${#controls[@]}; from += jobs)); do
  pids=()
  for ((i = from; i < from + jobs; i++)); do
    V2_TEST_START="${controls[$i]}" timeout -k 10 "$limit" bash -c "$suite" >"$GUARD_LOGS/control-$i.log" 2>&1 & pids+=($!)
  done
  for i in "${!pids[@]}"; do
    n=$((from + i))
    wait "${pids[$i]}" || { bad=1; echo "::error::the unmutated suite fails with $jobs at once (from part ${controls[$n]})"; tail -20 "$GUARD_LOGS/control-$n.log"; }
  done
  [ "$bad" = 1 ] || touch "$GUARD_LOGS/passed-${controls[$from]}"
done
[ "$bad" = 0 ] || exit 1
echo "Controls passed: ${#controls[@]} (from part ${orders[*]})"

printf '%s\0' "$@" | xargs -0 -P "$jobs" -I{} bash "$0" --one "$env_name" "$limit" "$suite" {} || exit 1
done_count=$(find "$GUARD_LOGS" -name '*.log' ! -name 'control-*' | wc -l)
[ "$done_count" = "$#" ] || { echo "::error::ran $done_count of $# mutations"; exit 1; }
echo "All $# guards hold."
