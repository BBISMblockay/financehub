/* Assertions for the v2 suites.
 *
 * Deliberately tiny and dependency-free. The unit suites must run with
 * nothing installed -- `node v2/tests/run.js --unit` on a clean checkout --
 * because a test you cannot run without a working npm install is a test
 * nobody runs. */
'use strict';

function createReporter(suiteName) {
  let pass = 0;
  let fail = 0;
  // Non-zero while test() is running its body, so an assertion it makes is
  // counted once, by test(), and not again by the assertion itself.
  let depth = 0;
  const failures = [];

  /* A breadcrumb for the watchdog in harness.js: when a suite hangs, the
     last thing it got through is the only clue to WHERE, and a hung run
     prints nothing else. Kept on the global so the two files need no
     wiring between them. */
  const breadcrumb = (name) => { globalThis.__V2_LAST_ASSERT__ = name || '(unnamed)'; };

  /* A mutation sweep asks one question of each run: does the suite fail? The
     first failed assertion answers it, so the sweep sets this and the run ends
     there with the same exit code 1. Never set for a normal run, which has to
     report everything that is wrong. */
  // each-guard.sh looks for this line: it is how a failed assertion is told
  // from a browser that would not start, which exits 1 as well.
  const stopAtFirstFailure = (message) => {
    if (process.env.V2_TEST_STOP_AT_FIRST_FAILURE !== '1') return;
    if (message) console.log('  FAIL ' + message);
    console.log(`\n  ${suiteName}: stopped at the first failure`);
    process.exit(1);
  };

  /** Assert a condition. `detail` is printed only on failure. */
  function ok(name, cond, detail) {
    breadcrumb(name);
    if (cond) {
      pass += 1;
      if (process.env.V2_TEST_VERBOSE) console.log('  ok   ' + name);
    } else {
      fail += 1;
      failures.push(name);
      console.log('  FAIL ' + name + (detail ? '\n        ' + detail : ''));
      stopAtFirstFailure();
    }
  }

  /** Run `fn`, counting a throw as a failure with its message. */
  function test(name, fn) {
    breadcrumb(name);
    depth += 1;
    try { fn(); pass += 1; if (process.env.V2_TEST_VERBOSE) console.log('  ok   ' + name); }
    catch (err) {
      fail += 1;
      failures.push(name);
      console.log('  FAIL ' + name + '\n        ' + (err && err.message ? err.message : String(err)));
      stopAtFirstFailure();
    } finally { depth -= 1; }
  }

  /* eq / has / not / truthy THROW, which aborts the suite -- deliberately, so
     a page that is already wrong is not driven further. They must still be
     COUNTED, both ways:
       - a suite written only in these read "0/0 passed" and looked like a
         suite that asserts nothing (integrations-klaviyo-card and
         integrations-ad-platform-cards both did, over the Integrations page
         that had just broken for every tenant);
       - a failure counted here is a failure in summary(), so the runner's own
         exit code no longer depends on each suite remembering to set one.
     `depth` keeps a call made INSIDE test() from being counted twice: test()
     already counts its own pass or failure. */
  const count = (ok, name) => {
    breadcrumb(name);
    if (depth) return;
    if (ok) { pass += 1; if (process.env.V2_TEST_VERBOSE) console.log('  ok   ' + (name || '')); }
    else { fail += 1; failures.push(name || 'assertion'); }
  };
  const throwing = (ok, name, message) => {
    count(ok, name);
    if (ok) return;
    if (!depth) stopAtFirstFailure(message);
    throw new Error(message);
  };

  const eq = (actual, expected, msg) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    throwing(a === e, msg, `${msg ? msg + ': ' : ''}expected ${e}, got ${a}`);
  };
  const has = (haystack, needle, msg) => throwing(
    String(haystack).includes(needle), msg,
    `${msg ? msg + ': ' : ''}expected to contain ${JSON.stringify(needle)}\n        got: ${haystack}`);
  const not = (haystack, needle, msg) => throwing(
    !String(haystack).includes(needle), msg,
    `${msg ? msg + ': ' : ''}expected NOT to contain ${JSON.stringify(needle)}\n        got: ${haystack}`);
  const truthy = (v, msg) => throwing(!!v, msg, msg || 'expected truthy');

  function summary() {
    const total = pass + fail;
    console.log(`\n  ${suiteName}: ${pass}/${total} passed` + (fail ? ` — ${fail} FAILED` : ''));
    return { suite: suiteName, pass, fail, total, failures };
  }

  return { ok, test, eq, has, not, truthy, summary, get pass() { return pass; }, get fail() { return fail; } };
}

module.exports = { createReporter };
