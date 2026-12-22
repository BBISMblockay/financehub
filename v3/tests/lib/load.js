/* Load v3's browser modules into a node VM so the pure ones can be unit
 * tested without a browser.
 *
 * Every file in v3/js is an IIFE that hangs an object off `window`. That is
 * not a module format, and deliberately so -- these pages are served
 * statically with no build step. The consequence for testing is that they
 * cannot be `require`d; they have to be evaluated against a stand-in global.
 *
 * The stubs below are the minimum each file touches at LOAD time. If a new
 * module needs more, add it here rather than in a test, so every suite sees
 * the same environment. */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const V3_JS = path.join(REPO_ROOT, 'v3', 'js');

/**
 * Evaluate the named v3/js files, in order, against one fresh global.
 * Returns that global, so a test reads `g.SiloReportBuilder` etc.
 *
 * Order matters: report-builder.js calls into SiloReportParams and
 * SiloFieldSemantics, so those must be loaded first -- exactly the order
 * the <script> tags use.
 */
/**
 * Evaluate `files`, optionally rewriting each one's SOURCE first.
 *
 * `transform(src, file)` is the mutation-testing hook the browser harness
 * already offers: a suite breaks one guard in the real shipped source and
 * asserts that at least one of its own checks then fails. Without it a unit
 * suite can only prove that the code passes, never that the assertions would
 * notice if it stopped.
 */
function loadV3(files, transform) {
  const g = {};
  g.window = g;
  g.globalThis = g;
  // chart-adapter reads the theme at draw time; field-semantics caches its
  // catalog in sessionStorage. Neither exists in node.
  g.document = {
    documentElement: { getAttribute: () => 'light' },
    getElementById: () => null,
  };
  g.matchMedia = () => ({ matches: false, addEventListener() {} });
  g.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  g.localStorage = g.sessionStorage;
  g.console = console;
  g.setTimeout = setTimeout;
  g.clearTimeout = clearTimeout;
  // Browser globals the modules use at CALL time. Without URL, linkLabel()
  // silently fell into its catch branch and every test exercised the
  // fallback rather than the real path.
  g.URL = URL;
  g.URLSearchParams = URLSearchParams;
  g.Intl = Intl;

  vm.createContext(g);
  for (const f of files) {
    // A name starting with '../' is a SHARED module outside v3/js --
    // v2/beacon-chart-theme.js is the one today. It is resolved from v3/js
    // so the spec reads the same as the page's own <script src>.
    const file = f.startsWith('../') ? path.resolve(V3_JS, f) : path.join(V3_JS, f);
    if (!fs.existsSync(file)) throw new Error(`loadV3: no such module ${f} (looked in ${V3_JS})`);
    const src = fs.readFileSync(file, 'utf8');
    vm.runInContext(transform ? transform(src, f) : src, g, { filename: file });
  }
  return g;
}

/** The pure modules, in dependency order. Most unit suites want all.
 *
 * metrics.js comes before chart-adapter.js because the adapter calls into
 * SiloMetrics at DRAW time for every roll-up and every comparison -- and a
 * suite that loads the adapter without it silently exercises the fallback
 * arithmetic instead of the real path, which is how a KPI comparison test
 * can pass against code that no longer runs in the browser. */
const PURE_MODULES = [
  // The chart theme first: chart-adapter.js REQUIRES it at load time and
  // throws without it, deliberately, so that a page cannot draw unmeasured
  // colours. It lives in v2/ because v2 pages read the same theme.
  '../../v2/beacon-chart-theme.js',
  'report-params.js',
  'field-semantics.js',
  'formula.js',
  'added-data.js',
  'metrics.js',
  'chart-adapter.js',
  'measure-steps.js',
  'report-builder.js',
  'dashboard-layouts.js',
];

module.exports = { loadV3, PURE_MODULES, REPO_ROOT, V3_JS };
