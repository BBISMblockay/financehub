/* Browser harness for the v2 inventory suite.
 *
 * Same shape as v3/tests/lib/harness.js: a static server over the repo, plus
 * route stubs for the things the page reaches for that are not under test.
 * The PAGE ITSELF is served unmodified from the checkout — the whole point is
 * that the real v2/inventory.html runs the real v2/inventory-signals.js, with
 * only the outside world faked.
 *
 * What is stubbed:
 *   pages/config.js       real credentials, replaced by a fake pointing at
 *                         the in-memory Supabase stand-in
 *   @supabase/supabase-js the stand-in itself, which serves the fixture rows
 *                         and records what was asked for (so a suite can
 *                         assert on the columns requested, not just on pixels)
 *   nav-config / silo-chrome  served from the repo; the sidebar is not under
 *                         test but the page bails without SiloNav
 *   fonts.googleapis.com  empty CSS
 *
 * open() options:
 *   edge             { 'function-name': { status, body, blob, contentType, delay } }
 *                    -- answers for an edge function the page calls with its
 *                    own fetch(). Every call is recorded on
 *                    window.__EDGE_CALLS__ with its url and headers, so a
 *                    suite can assert the caller's own token went with it
 *   ready            predicate evaluated in the page to decide "loaded"
 *   rpc              name -> rows (or a function of the args)
 *   broken           table names whose every read errors
 *   failOnce         table -> message: the FIRST read of that table fails
 *                    with code 57014 (a statement timeout), later reads are
 *                    normal. For pages that retry a read that ran out of time
 *   gateTables       ['table'] -- every list read of those tables waits until
 *                    the page calls window.__RELEASE_TABLE__(table), so a
 *                    suite can act on the page while a read is in flight
 *   (in page)        window.__HOLD_READ__ = (q) => promise|null holds one
 *                    read until that promise settles, so an older read can be
 *                    made to land after a newer one
 *   (in page)        window.__FAIL_WRITES__ = [{ table, code, times }] makes
 *                    the next `times` inserts into that table fail with that
 *                    PostgREST code, so a partial failure and the retry after
 *                    it can be tested
 *   missingColumns   { table: ['col'] } -- reads and writes naming one of
 *                    those columns fail with PostgREST's real 42703, so a
 *                    page that feature-detects an unapplied migration can be
 *                    tested in BOTH database states
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function chromiumPath() {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH) return process.env.PLAYWRIGHT_CHROMIUM_PATH;
  const stable = '/opt/pw-browsers/chromium';
  if (fs.existsSync(stable)) return stable;
  return undefined;
}

function vendored(rel) {
  const file = path.join(__dirname, '..', 'node_modules', rel);
  if (!fs.existsSync(file)) throw new Error(`missing ${rel}: run npm install in v2/tests`);
  return file;
}

function requirePlaywright() {
  try {
    return require('playwright');
  } catch (err) {
    throw new Error(
      'playwright is not installed. Browser suites need it:\n'
      + '    cd v2/tests && npm install && npx playwright install chromium\n'
      + 'Unit suites need nothing: node v2/tests/run.js --unit');
  }
}

/**
 * The fake Supabase client, as a script the page loads instead of the CDN
 * bundle. `window.__FIXTURE_ROWS__` is set by the suite before navigation.
 * Every select is recorded on `window.__QUERIES__`.
 */
function fakeSupabaseScript() {
  return `
window.__QUERIES__ = [];
(function () {
  // A thenable query builder. Pages await .select(...) directly (no .range),
  // and also chain .gte/.lte/.order/.range, so the builder has to be both a
  // chainable object and a promise.
  function builder(table) {
    var q = { table: table, columns: null, order: null, orders: [], range: null, filters: [], _op: 'select' };

    function broken() {
      return ((window.__FIXTURE_BROKEN__ || []).indexOf(table) !== -1);
    }

    function rows() {
      var all = (window.__FIXTURE_TABLES__ || {})[table] || [];
      // Apply the gte/lte/eq filters the pages use, so a suite can assert on
      // what a date or scope change actually fetched.
      //
      // A filter on a column NO fixture row carries is skipped rather than
      // matching nothing. That is almost entirely for company_entity_id: the
      // pages add .eq('company_entity_id', ...) via scopeQ(), but tenancy is
      // enforced by RLS on the real database, not by the fixture -- so
      // honouring it here would silently empty every table and every suite
      // would assert against a blank page.
      function matchIlike(v, pat) {
        // '%' is the only wildcard these pages use; everything else is
        // literal. Comparing lowercased substrings avoids building a regex
        // (and the backslash escaping that goes with it) entirely.
        var hay = String(v == null ? '' : v).toLowerCase();
        var needle = String(pat).toLowerCase();
        if (needle.indexOf('%') === -1) return hay === needle;
        var segs = needle.split('%').filter(function (x) { return x.length; });
        var pos = 0;
        for (var si = 0; si < segs.length; si++) {
          var at = hay.indexOf(segs[si], pos);
          if (at === -1) return false;
          pos = at + segs[si].length;
        }
        return true;
      }

      // SQL LIKE is case-sensitive (unlike ilike); preserve % and _ wildcards.
      function matchLike(v, pat) {
        if (v == null) return false;
        var pattern = '', chars = Array.from(String(pat));
        for (var i = 0; i < chars.length; i++) {
          var ch = chars[i], escaped = ch === String.fromCharCode(92) && i + 1 < chars.length;
          if (escaped) ch = chars[++i];
          if (!escaped && ch === '%') { pattern += '.*'; continue; }
          if (!escaped && ch === '_') { pattern += '.'; continue; }
          pattern += '.+*?^$()[]{}|'.indexOf(ch) !== -1 || ch === String.fromCharCode(92)
            ? String.fromCharCode(92) + ch : ch;
        }
        return new RegExp('^' + pattern + '$', 's').test(String(v));
      }

      function matchOne(r, col, op, val) {
        var v = r[col];
        if (op === 'eq')    return String(v == null ? '' : v) === String(val);
        if (op === 'is')    return val === 'null' ? (v === null || v === undefined) : String(v) === String(val);
        if (op === 'ilike') return matchIlike(v, val);
        if (op === 'like') return matchLike(v, val);
        if (op === 'neq')   return String(v) !== String(val);
        // Comparisons inside or(), numeric when both sides are numbers, as
        // PostgREST compares a number column. NULL compares false, as in SQL.
        if (op === 'lt' || op === 'gt' || op === 'lte' || op === 'gte') {
          if (v === null || v === undefined) return false;
          var nv = Number(v), nf = Number(val);
          var num = isFinite(nv) && isFinite(nf) && String(v).trim() !== '' && String(val).trim() !== '';
          var a = num ? nv : String(v), b = num ? nf : String(val);
          return op === 'lt' ? a < b : op === 'gt' ? a > b : op === 'lte' ? a <= b : a >= b;
        }
        // "col.not.in.(a,b)" / "col.not.eq.x" inside or(). NULL is never
        // matched by not.in, as in SQL.
        if (op === 'not') {
          var di = String(val).indexOf('.');
          var inner = di === -1 ? '' : String(val).slice(0, di), rest = String(val).slice(di + 1);
          if (inner === 'in') {
            if (v === null || v === undefined) return false;
            // No backslashes: this source is injected from a template string.
            var listed = rest.charAt(0) === '(' && rest.charAt(rest.length - 1) === ')' ? rest.slice(1, -1) : rest;
            return listed.split(',').indexOf(String(v)) === -1;
          }
          if (inner) return !matchOne(r, col, inner, rest);
        }
        return true;
      }

      q.filters.forEach(function (f) {
        if (f.op === 'or') {
          // "col.op.value,col.op.value" -- any clause may match. Split on
          // commas the page did not escape (it escapes a literal comma inside
          // a value with a backslash).
          var BSLASH = String.fromCharCode(92);
          var parts = [];
          var buf = '';
          for (var ci = 0; ci < f.expr.length; ci++) {
            var ch = f.expr[ci];
            if (ch === BSLASH && f.expr[ci + 1] === ',') { buf += ','; ci++; continue; }
            if (ch === ',') { parts.push(buf); buf = ''; continue; }
            buf += ch;
          }
          parts.push(buf);
          var clauses = parts.map(function (c) {
            var idx1 = c.indexOf('.');
            if (idx1 === -1) return null;
            var idx2 = c.indexOf('.', idx1 + 1);
            if (idx2 === -1) return null;
            return { col: c.slice(0, idx1).trim(), op: c.slice(idx1 + 1, idx2), val: c.slice(idx2 + 1) };
          }).filter(Boolean);
          if (!clauses.length) return;
          all = all.filter(function (r) {
            return clauses.some(function (c) { return matchOne(r, c.col, c.op, c.val); });
          });
          return;
        }
        if (f.op === 'not') {
          all = all.filter(function (r) { return !matchOne(r, f.col, f.innerOp, f.val); });
          return;
        }
        var present = all.some(function (r) { return Object.prototype.hasOwnProperty.call(r, f.col); });
        if (!present && f.op !== 'is') return;
        all = all.filter(function (r) {
          var v = r[f.col];
          if (f.op === 'gte') return String(v) >= String(f.val);
          if (f.op === 'lte') return String(v) <= String(f.val);
          if (f.op === 'eq')  return String(v) === String(f.val);
          if (f.op === 'neq') return String(v) !== String(f.val);
          // Numbers compare as numbers; anything else (ISO timestamps) as
          // text, the way gte/lte already do. Number('2026-...') is NaN, so
          // a timestamp lt/gt used to drop every row.
          if (f.op === 'lt' || f.op === 'gt') {
            var nv = Number(v), nf = Number(f.val);
            var numeric = isFinite(nv) && isFinite(nf) && String(v).trim() !== '' && String(f.val).trim() !== '';
            if (f.op === 'lt') return numeric ? nv < nf : String(v) < String(f.val);
            return numeric ? nv > nf : String(v) > String(f.val);
          }
          if (f.op === 'ilike') return matchIlike(v, f.val);
          if (f.op === 'like') return matchLike(v, f.val);
          if (f.op === 'imatch') return v != null && new RegExp(f.val, 'i').test(String(v));
          if (f.op === 'contains') return Object.keys(f.val).every(function (k) { return f.val[k].every(function (x) { return ((v || {})[k] || []).indexOf(x) !== -1; }); });
          if (f.op === 'in') return (f.vals || []).map(String).indexOf(String(v)) !== -1;
          if (f.op === 'is') {
            if (f.val === null || f.val === 'null') return v === null || v === undefined;
            return String(v) === String(f.val);
          }
          return true;
        });
      });
      // order() is recorded but not applied by the fixture layer, so a
      // limit is honoured only alongside the order the suite fixture is
      // already written in.
      if (q.order && q.order.opts && q.order.opts.ascending === false) {
        var col = q.order.col;
        if (all.length && Object.prototype.hasOwnProperty.call(all[0], col)) {
          all = all.slice().sort(function (a, b) { return String(b[col]) > String(a[col]) ? 1 : String(b[col]) < String(a[col]) ? -1 : 0; });
        }
      }
      if (q.range) all = all.slice(q.range[0], q.range[1] + 1);
      if (q.limit) all = all.slice(0, q.limit);
      return all;
    }

    // An UNAPPLIED MIGRATION, modelled honestly. A page that feature-detects a
    // column needs the real answer PostgREST gives for one that does not
    // exist -- code 42703 -- not an empty result, because an empty result is
    // indistinguishable from "the column is there and no row has a value".
    // Set window.__FIXTURE_MISSING_COLUMNS__ = { table: ['col', ...] }.
    function missingColumn(cols) {
      var miss = (window.__FIXTURE_MISSING_COLUMNS__ || {})[table] || [];
      if (!miss.length || !cols) return null;
      var asked = String(cols).split(',').map(function (c) { return c.trim(); });
      for (var i = 0; i < miss.length; i++) {
        if (asked.indexOf(miss[i]) !== -1 || asked.indexOf('*') !== -1 && false) return miss[i];
      }
      return null;
    }

    var api = {
      // PostgREST's count option, implemented for real: a head+exact count
      // returns {data:null, count:N}, and a page that reads .count off a
      // stubbed-to-rows select would silently read undefined and render 0 --
      // which is a NUMBER, so it looks like a measurement rather than a gap.
      select: function (cols, opts) { q.columns = cols; q.count = opts && opts.count; q.head = !!(opts && opts.head); window.__QUERIES__.push(q); return api; },
      // q.order keeps the LAST order() call, which is what every suite
      // written before multi-column ordering reads. q.orders keeps them all,
      // in the order they were made, so a page that breaks ties across
      // several columns can be asserted on without changing what those
      // suites see.
      order:  function (col, opts) { q.order = { col: col, opts: opts }; q.orders.push({ col: col, opts: opts }); return api; },
      eq:     function (col, val) { q.filters.push({ op: 'eq',  col: col, val: val }); return api; },
      // .is(col, null) is how a page asks for "this was never set" -- and a
      // missing method here is a TypeError the page swallows, which reads
      // exactly like the page failing to measure something.
      is:     function (col, val) { q.filters.push({ op: 'is', col: col, val: val }); return api; },
      gte:    function (col, val) { q.filters.push({ op: 'gte', col: col, val: val }); return api; },
      lte:    function (col, val) { q.filters.push({ op: 'lte', col: col, val: val }); return api; },
      // Implemented for real: loadSplits() reads split lines with .in() on a
      // page of transaction ids, and a no-op would hand every fixture split
      // to whichever page asked first.
      in:     function (col, vals) { q.filters.push({ op: 'in', col: col, vals: vals || [] }); return api; },
      // jsonb @>, for the shapes pages ask: { key: [value] }.
      contains: function (col, val) { q.filters.push({ op: 'contains', col: col, val: val }); return api; },
      lt:     function (col, val) { q.filters.push({ op: 'lt',  col: col, val: val }); return api; },
      gt:     function (col, val) { q.filters.push({ op: 'gt',  col: col, val: val }); return api; },
      neq:    function (col, val) { q.filters.push({ op: 'neq', col: col, val: val }); return api; },
      like:   function (col, val) { q.filters.push({ op: 'like', col: col, val: val }); return api; },
      ilike:  function (col, val) { q.filters.push({ op: 'ilike', col: col, val: val }); return api; },
      // The operators with no method of their own; one not listed here throws.
      filter: function (col, op, val) { if (op !== 'imatch') throw new Error('fixture filter: ' + op); q.filters.push({ op: op, col: col, val: val }); return api; },
      // PostgREST's .not(col, op, val). Implemented for real, not stubbed to
      // a no-op: products.html builds its product-type list with
      // .not('product_type','is',null), and a no-op would hand it the null
      // rows it explicitly excluded -- a blank entry in a dropdown, which
      // looks like a real category with no name.
      not:    function (col, op, val) { q.filters.push({ op: 'not', col: col, innerOp: op, val: val }); return api; },
      // PostgREST's or() takes "col.op.value,col.op.value". Implemented for
      // real rather than stubbed to true: the exception filters on
      // sales-verification.html ARE an or(), and a no-op here would let a
      // suite assert on rows the page never actually filtered.
      or:     function (expr) { q.filters.push({ op: 'or', expr: String(expr) }); return api; },
      limit:  function (n) { q.limit = Number(n); return api; },
      range:  function (from, to) { q.range = [from, to]; return api; },
      // Chainable, not a bare promise: products.html (and anything else that
      // needs the id of the row it just created) does
      // .insert(payload).select().single(). A promise has no .select, so a
      // bare one is a TypeError the page swallows -- which reads exactly like
      // the save silently failing. Still thenable with the same resolved
      // shape, so 'await ...insert(r)' keeps working unchanged.
      insert: function (r) {
        q._op = 'insert'; q.rows = r; window.__QUERIES__.push(q);
        var one = Array.isArray(r) ? r[0] : r;
        var created = Object.assign({ id: 'fixture-inserted-id' }, one);
        var mcw = missingColumn(Object.keys(one || {}).join(','));
        var wErr = mcw ? { code: '42703', message: 'column ' + table + '.' + mcw + ' does not exist' } : null;
        // Write-failure injection. A suite sets
        //   window.__FAIL_WRITES__ = [{ table: 't', code: '23505', times: 1 }]
        // and each matching insert consumes one. Without it a PARTIAL failure
        // cannot be reproduced: a page that writes two rows in sequence (a
        // prospect and then its message) is only safe to retry if the second
        // write failing is a state it can finish from, and that is not
        // provable from a fixture where every write succeeds. The attempt is
        // already recorded on __QUERIES__ above, so a suite can assert that
        // the page tried once and only once.
        if (!wErr) {
          var fws = window.__FAIL_WRITES__ || [];
          for (var fi = 0; fi < fws.length; fi++) {
            var fw = fws[fi];
            if (fw.table !== table) continue;
            if (fw.times != null && fw.times <= 0) continue;
            if (fw.times != null) fw.times -= 1;
            wErr = { code: fw.code || '23505', message: fw.message || 'injected write failure' };
            break;
          }
        }
        var ins = {
          select: function () { return ins; },
          single: function () { return Promise.resolve(wErr ? { data: null, error: wErr } : { data: created, error: null }); },
          maybeSingle: function () { return Promise.resolve(wErr ? { data: null, error: wErr } : { data: created, error: null }); },
          then: function (res, rej) { return Promise.resolve(wErr ? { data: null, error: wErr } : { data: r, error: null }).then(res, rej); }
        };
        return ins;
      },
      update: function (patch) {
        q._op = 'update'; q.patch = patch; window.__QUERIES__.push(q);
        var mcu = missingColumn(Object.keys(patch || {}).join(','));
        var uErr = mcu ? { code: '42703', message: 'column ' + table + '.' + mcu + ' does not exist' } : null;
        // Chainable like insert: launch-calendar.html does
        // .update(p).eq('id',id).select().single(). Still thenable with the
        // same resolved shape, so 'await ...update(p).eq(...)' is unchanged.
        // .in() is accepted (and recorded) at either step: a bulk update
        // narrows by a list of ids, e.g. "approve every draft on screen".
        var first = function () {
          var one = Object.assign({ id: 'fixture-updated-id' }, patch || {});
          var oneOf = function () {
            var hook1 = window.__FIXTURE_UPDATE_ONE__;
            var got = typeof hook1 === 'function' ? hook1(table, patch, q.filters) : undefined;
            return got === undefined ? one : got;
          };
          // .select() makes the update return the row it wrote, as PostgREST
          // does -- a page that treats zero rows as an RLS refusal (the real
          // shape of one) must see its successful update as a row.
          var returning = false;
          var upd = {
            eq: function (col, val) { q.filters.push({ op: 'eq', col: col, val: val }); return upd; },
            in: function (col, vals) { q.filters.push({ op: 'in', col: col, vals: vals || [] }); return upd; },
            // .is() and .not() narrow a WRITE as well as a read: an update
            // that may only land while an import has not moved is
            // .update(...).eq('id',id).is('meta->>history_backfill', null)
            // (v2/integration-enrolment.js pinImportState). Missing here,
            // that read as "query.is is not a function" -- a TypeError that
            // looks exactly like a page bug.
            is: function (col, val) { q.filters.push({ op: 'is', col: col, val: val }); return upd; },
            not: function (col, op, val) { q.filters.push({ op: 'not', col: col, innerOp: op, val: val }); return upd; },
            select: function () { returning = true; return upd; },
            // Opt-in: window.__FIXTURE_UPDATE_ONE__(table, patch, filters) says
            // what a single-row update returned; null = it matched no row (a
            // compare-and-set that lost to another writer).
            single: function () { return Promise.resolve(uErr ? { data: null, error: uErr } : { data: oneOf(), error: null }); },
            maybeSingle: function () { return Promise.resolve(uErr ? { data: null, error: uErr } : { data: oneOf(), error: null }); },
            then: function (res, rej) {
              // Opt-in: a test sets window.__FIXTURE_UPDATE_RETURNS__(table, patch,
              // filters) to say which rows an update really changed (a partial
              // success), e.g. a row another person deleted meanwhile.
              var hook = window.__FIXTURE_UPDATE_RETURNS__;
              var rows = returning && typeof hook === 'function' ? hook(table, patch, q.filters) : undefined;
              return Promise.resolve({ data: uErr ? null : (returning ? (rows || [one]) : []), error: uErr }).then(res, rej);
            }
          };
          return upd;
        };
        return {
          eq: function (col, val) { q.filters.push({ op: 'eq', col: col, val: val }); return first(); },
          in: function (col, vals) { q.filters.push({ op: 'in', col: col, vals: vals || [] }); return first(); },
          is: function (col, val) { q.filters.push({ op: 'is', col: col, val: val }); return first(); },
          not: function (col, op, val) { q.filters.push({ op: 'not', col: col, innerOp: op, val: val }); return first(); }
        };
      },
      upsert: function (r) { q._op = 'upsert'; q.rows = r; window.__QUERIES__.push(q); return Promise.resolve({ data: r, error: null }); },
      // .delete().eq(...) resolves; .delete().eq(...).select() resolves with
      // the deleted row, as PostgREST does, so a page can tell an RLS refusal
      // (zero rows) from a delete.
      delete: function () {
        q._op = 'delete'; window.__QUERIES__.push(q);
        // Several filters chain, as they do in the real client: a delete
        // scoped to a row AND its company is two eq calls, and a stub that
        // allowed only one turned a correct page into a TypeError.
        var idVal = null;
        var api = {
          eq: function (c, v) { q.filters.push({ op: 'eq', col: c, val: v }); if (c === 'id' || idVal === null) idVal = v; return api; },
          in: function (c, vals) { q.filters.push({ op: 'in', col: c, vals: vals || [] }); return api; },
          // window.__FIXTURE_DELETE_NONE__: RLS let nothing go.
          select: function () { return Promise.resolve({ data: window.__FIXTURE_DELETE_NONE__ ? [] : [{ id: idVal }], error: null }); },
          then: function (res, rej) { return Promise.resolve({ data: [], error: null }).then(res, rej); }
        };
        return api;
      },
      // A single-row read. Pages use both, and a missing method is a
      // TypeError that reads exactly like a page bug.
      single: function () {
        if (broken()) return Promise.resolve({ data: null, error: { message: 'fixture: ' + table + ' is unreadable' } });
        var r = rows();
        return Promise.resolve(r.length
          ? { data: r[0], error: null }
          : { data: null, error: { message: 'no rows' } });
      },
      maybeSingle: function () {
        if (broken()) return Promise.resolve({ data: null, error: { message: 'fixture: ' + table + ' is unreadable' } });
        var r = rows();
        return Promise.resolve({ data: r.length ? r[0] : null, error: null });
      },
      then:   function (res, rej) {
        var mc = missingColumn(q.columns);
        if (mc) return Promise.resolve({ data: null, error: { code: '42703', message: 'column ' + table + '.' + mc + ' does not exist' } }).then(res, rej);
        var once = window.__FIXTURE_FAIL_ONCE__ && window.__FIXTURE_FAIL_ONCE__[table];
        if (once) {
          delete window.__FIXTURE_FAIL_ONCE__[table];
          (window.__TIMED_OUT__ = window.__TIMED_OUT__ || []).push(table);
          return Promise.resolve({ data: null, error: { code: '57014', message: once } }).then(res, rej);
        }
        if (broken()) return Promise.resolve({ data: null, error: { message: 'fixture: ' + table + ' is unreadable' } }).then(res, rej);
        var got = rows();
        var out = { data: q.head ? null : got, error: null };
        if (q.count) out.count = got.length;
        var gate = window.__FIXTURE_TABLE_GATES__ && window.__FIXTURE_TABLE_GATES__[table];
        // Per-read hold. gateTables releases every waiting read of a table at
        // once, in the order they were issued, so it cannot reproduce an OLDER
        // read landing after a NEWER one -- the case a superseded-read guard
        // exists for. A suite sets window.__HOLD_READ__ = (q) => promise|null
        // and a read it returns a promise for waits on that promise alone.
        var hold = typeof window.__HOLD_READ__ === 'function' ? window.__HOLD_READ__(q) : null;
        var wait = hold || gate;
        return (wait ? wait.then(function () { return out; }) : Promise.resolve(out)).then(res, rej);
      }
    };
    return api;
  }

  window.supabase = {
    createClient: function () {
      return {
        auth: {
          // Resolved on a MACROTASK, not a microtask. A real getSession() is a
          // network round trip, and pages rely on that: planning-scenarios.html
          // awaits it in one <script> and defines its boot function in the
          // NEXT one. An instantly-resolved promise runs the continuation
          // before the parser reaches that second block, so the page silently
          // never boots -- a race no real client can lose.
          getSession: function () {
            return new Promise(function (res, rej) {
              setTimeout(function () {
                // opts.signedOut: no session at all, which is what a page's
                // boot guard is FOR. Without this the fixture always handed
                // every page a session, so no suite could see a guard run and
                // three pages built themselves for anonymous visitors for
                // months with a green board.
                // signedOut: 'error' -- the session could not be READ at all
                // (auth storage blocked, recovery failed). A page must treat
                // that as signed out, not as a page error.
                // signedOut: 'reject' -- getSession() itself rejects, which a
                // real client does when auth storage throws.
                if (window.__FIXTURE_NO_SESSION__ === 'reject') return rej(new Error('fixture: auth storage threw'));
                if (window.__FIXTURE_NO_SESSION__ === 'error') return res({ data: { session: null }, error: { message: 'fixture: auth storage unavailable' } });
                if (window.__FIXTURE_NO_SESSION__) return res({ data: { session: null }, error: null });
                // Carries an access_token and a user id because a real one
                // does, and pages legitimately depend on both: v2/silo-chat.html
                // reads a fresh token per request (a tab open past the token's
                // lifetime was posting an expired one) and scopes its stored
                // conversation by user id. Without these a page that is working
                // correctly refuses to send, which reads as a page bug.
                res({
                  data: {
                    session: {
                      access_token: 'fake-access-token',
                      user: { id: 'test-user', email: 'test@baseballism.com' },
                    },
                  },
                  error: null,
                });
              }, 0);
            });
          },
          getUser: function () {
            if (window.__FIXTURE_NO_SESSION__) return Promise.resolve({ data: { user: null }, error: null });
            return Promise.resolve({ data: { user: { id: 'test-user', email: 'test@baseballism.com' } }, error: null });
          },
          onAuthStateChange: function () {
            return { data: { subscription: { unsubscribe: function () {} } } };
          },
          signOut: function () { return Promise.resolve({ error: null }); },
          // Two-step login (pages/mfa.js). No factor unless a suite sets
          // window.__FIXTURE_MFA__ = { factors: [...] }; a code of 123456 is
          // the right one. Pages that never call it are unaffected.
          mfa: (function () {
            function state() { return window.__FIXTURE_MFA__ || (window.__FIXTURE_MFA__ = { factors: [], calls: [] }); }
            function done(v) { return Promise.resolve(v); }
            return {
              getAuthenticatorAssuranceLevel: function () {
                var on = state().factors.some(function (f) { return f.status === 'verified'; });
                // A suite that needs a session already AT aal2 -- not merely
                // able to reach it -- sets __FIXTURE_MFA__.currentLevel.
                // v2/api-consent.html draws its enrol pane below aal2, so
                // without this no suite can reach that page's own screen.
                return done({
                  data: {
                    currentLevel: state().currentLevel || 'aal1',
                    nextLevel: on ? 'aal2' : (state().currentLevel || 'aal1'),
                  },
                  error: null,
                });
              },
              listFactors: function () {
                var all = state().factors.slice();
                return done({ data: { all: all, totp: all.filter(function (f) { return f.status === 'verified'; }) }, error: null });
              },
              enroll: function (a) {
                state().calls = (state().calls || []).concat(['enroll']);
                var f = { id: 'f' + (state().factors.length + 1), status: 'unverified', factor_type: a.factorType };
                state().factors.push(f);
                return done({ data: { id: f.id, totp: { qr_code: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>', secret: 'FIXTURESECRET' } }, error: null });
              },
              challengeAndVerify: function (a) {
                if (a.code !== '123456') return done({ data: null, error: { code: 'mfa_verification_failed', message: 'Invalid TOTP code entered' } });
                state().factors.forEach(function (f) { if (f.id === a.factorId) f.status = 'verified'; });
                return done({ data: {}, error: null });
              },
              unenroll: function (a) {
                state().calls = (state().calls || []).concat(['unenroll:' + a.factorId]);
                // Supabase reports failures in { error }, not by throwing.
                if (state().unenrollError) return done({ data: null, error: { message: state().unenrollError } });
                state().factors = state().factors.filter(function (f) { return f.id !== a.factorId; });
                return done({ data: {}, error: null });
              }
            };
          })()
        },
        from: builder,
        // Storage and edge functions: present so a page that touches them
        // renders, absent-shaped so nothing here can be mistaken for a real
        // file. products.html reads sample photos out of the sample-images
        // bucket on every drawer open, and an undefined .storage is a
        // TypeError that aborts the handler mid-way -- the drawer opens with
        // half its fields filled, which looks like a page bug.
        storage: {
          from: function (bucket) {
            return {
              list: function () { return Promise.resolve({ data: [], error: null }); },
              // Recorded, so a suite can assert WHICH bucket and path a page wrote.
              upload: function (p) {
                (window.__UPLOADS__ = window.__UPLOADS__ || []).push({ bucket: bucket, path: p });
                return Promise.resolve({ data: null, error: null });
              },
              download: function (p) {
                (window.__DOWNLOADS__ = window.__DOWNLOADS__ || []).push({ bucket: bucket, path: p });
                // A suite that needs real bytes sets window.__FILES__ = { path: base64 }.
                var kept = (window.__FILES__ || {})[p];
                if (kept) return Promise.resolve({ data: new Blob([Uint8Array.from(atob(kept), function (c) { return c.charCodeAt(0); })]), error: null });
                return Promise.resolve({ data: new Blob(['fixture'], { type: 'image/jpeg' }), error: null });
              },
              remove: function () { return Promise.resolve({ data: null, error: null }); },
              getPublicUrl: function (p) { return { data: { publicUrl: 'about:blank#' + p } }; },
              // Deterministic signed links, so a suite can assert WHICH object
              // a page asked to draw. ad-studio.html signs archived creatives.
              createSignedUrls: function (paths) {
                (window.__SIGNED__ = window.__SIGNED__ || []).push(paths.slice());
                return Promise.resolve({ data: paths.map(function (p) { return { path: p, signedUrl: 'https://fixture.local/signed/' + p, error: null }; }), error: null });
              }
            };
          }
        },
        functions: {
          invoke: function (name, opts) {
            (window.__INVOKES__ = window.__INVOKES__ || []).push({ name: name, body: opts && opts.body });
            return Promise.resolve({ data: {}, error: null });
          }
        },
        // Realtime: a page's subscriptions are recorded, and a suite plays an
        // event into them with window.__EMIT__(table, row). Set
        // window.__REALTIME_STATUS__ ('CHANNEL_ERROR', 'TIMED_OUT') before the
        // page subscribes to model a channel that never comes up.
        channel: function (name) {
          var subs = [];
          var ch = {
            name: name,
            on: function (type, filter, cb) { subs.push({ type: type, filter: filter || {}, cb: cb }); return ch; },
            subscribe: function (cb) {
              (window.__CHANNELS__ = window.__CHANNELS__ || []).push({ name: name, subs: subs });
              var st = window.__REALTIME_STATUS__ || 'SUBSCRIBED';
              if (cb) setTimeout(function () { cb(st); }, 0);
              return ch;
            },
            unsubscribe: function () { subs.length = 0; return Promise.resolve('ok'); }
          };
          window.__EMIT__ = function (table, row) {
            (window.__CHANNELS__ || []).forEach(function (c) {
              c.subs.forEach(function (sb) {
                var f = sb.filter;
                if (f.table && f.table !== table) return;
                if (f.filter) {
                  var m = /^(\w+)=eq\.(.*)$/.exec(f.filter);
                  if (m && String(row[m[1]]) !== m[2]) return;
                }
                sb.cb({ schema: 'public', table: table, eventType: 'INSERT', new: row, old: {} });
              });
            });
          };
          return ch;
        },
        removeChannel: function (ch) { if (ch && ch.unsubscribe) ch.unsubscribe(); return Promise.resolve('ok'); },
        // RPCs are CHAINED like table queries on some pages
        // (bi-product-search does sb.rpc(...).range(...)), so this returns
        // the same thenable builder rather than a bare promise.
        rpc: function (name, args) {
          var q = { table: 'rpc:' + name, args: args, _op: 'rpc', range: null };
          window.__QUERIES__.push(q);
          var rows = function () {
            var fx = window.__FIXTURE_RPC__ || {};
            var all = fx[name];
            // Fall back to a table fixture of the same name so a suite does
            // not have to restate the same rows twice.
            if (all === undefined) all = (window.__FIXTURE_TABLES__ || {})[name];
            // A function that ALWAYS answers in production gets its production
            // answer here, so a suite that never mentions it is not quietly
            // testing a state that cannot happen. billing_source_for_company()
            // has a default and returns 'stripe' for every workspace that has
            // not been moved to another rail (20261203050000); a suite that
            // wants the Shopify rail, or a failing read, names it.
            if (all === undefined && name === 'billing_source_for_company') all = 'stripe';
            // The server always knows its own active company, whatever the tab has.
            if (all === undefined && name === 'active_company_id') {
              all = (window.__FIXTURE_SERVER_COMPANY__ || window.__FIXTURE_CACHED_COMPANY__ || { id: 'test-company' }).id;
            }
            if (all === undefined) all = [];
            if (typeof all === 'function') all = all(args) || [];
            if (q.range) all = all.slice(q.range[0], q.range[1] + 1);
            return all;
          };
          var api = {
            range: function (a, b) { q.range = [a, b]; return api; },
            select: function () { return api; },
            eq: function () { return api; },
            order: function () { return api; },
            then: function (res, rej) {
              // A fixture function may return { __error: {message, code} } to
              // model the RPC raising -- PostgREST answers { data: null, error },
              // and a page that only handles the happy path should be caught.
              var r = rows();
              if (r && !Array.isArray(r) && r.__error) return Promise.resolve({ data: null, error: r.__error }).then(res, rej);
              // { __delay: ms, rows: [...] } answers late, to model one query
              // landing after the others (an out-of-order read).
              if (r && !Array.isArray(r) && typeof r.__delay === 'number') {
                var late = r.rows || [];
                return new Promise(function (ok) { setTimeout(function () { ok({ data: late, error: null }); }, r.__delay); }).then(res, rej);
              }
              return Promise.resolve({ data: r, error: null }).then(res, rej);
            }
          };
          return api;
        }
      };
    }
  };
})();
`;
}

const CONFIG_STUB = `
window.__SILO_CONFIG__ = {
  SUPABASE_URL: 'http://localhost/fake',
  SUPABASE_ANON_KEY: 'fake-anon-key',
  // A suite can make the cached (per-tab) company and the server's active
  // company DISAGREE -- window.__FIXTURE_CACHED_COMPANY__ and
  // window.__FIXTURE_SERVER_COMPANY__, via open()'s cachedCompany /
  // serverCompany -- to exercise the sidebar's company-switch handling.
  // ensureActiveCompany() snapshots the server answer when it is CALLED and
  // resolves it only once window.__FIXTURE_ENSURE_GATE__ (open()'s
  // ensureGate) is released, which is how a slow read that started before
  // another tab's switch is modelled. Unset, both return test-company
  // immediately, exactly as before.
  // open()'s noCompany makes ensureActiveCompany() answer null: nothing cached
  // and the server read failed.
  // A cached company of null models a tab with nothing cached (a fresh deep
  // link), which is different from "unset" (test-company).
  getActiveCompany: function () {
    return ('__FIXTURE_CACHED_COMPANY__' in window) ? window.__FIXTURE_CACHED_COMPANY__ : { id: 'test-company' };
  },
  ensureActiveCompany: function () {
    window.__ENSURE_CALLS__ = (window.__ENSURE_CALLS__ || 0) + 1;
    if (window.__FIXTURE_NO_COMPANY__) return Promise.resolve(null);
    var snap = window.__FIXTURE_SERVER_COMPANY__
      || (('__FIXTURE_CACHED_COMPANY__' in window) ? window.__FIXTURE_CACHED_COMPANY__ : null)
      || { id: 'test-company' };
    var gate = window.__FIXTURE_ENSURE_GATE__;
    // The real one writes what it resolved to the tab, so a tab that had nothing
    // cached has it from then on.
    var done = function () {
      if (window.__FIXTURE_CACHED_COMPANY__ === null) window.__FIXTURE_CACHED_COMPANY__ = snap;
      return snap;
    };
    return gate ? gate.then(done) : Promise.resolve().then(done);
  },
  withCompany: function (row) { return row; },
  withCompanyRows: function (rows) { return rows; },
  // Kept identical to the real pages/config.js on purpose: the stub standing
  // in for a helper it does not have is how a page's auth guard can look
  // tested and still be wrong. auth-deep-links.test.js computes this URL from
  // the REAL file and asserts it matches what runs here.
  loginUrl: function (path) {
    var target = (typeof path === 'string' && path) ? path : window.location.pathname + window.location.search + window.location.hash;
    return '/pages/login.html?next=' + encodeURIComponent(target);
  },
  gotoLogin: function (path) { window.location.href = this.loginUrl(path); return false; },
  // Same reasoning as loginUrl: two-step.test.js computes this URL from the
  // REAL pages/config.js and asserts it matches what runs here, so a stub that
  // drifted could not make a broken gate look tested.
  twoStepUrl: function (path) {
    var target = (typeof path === 'string' && path) ? path : window.location.pathname + window.location.search + window.location.hash;
    return '/v2/two-step.html?next=' + encodeURIComponent(target);
  },
  setActiveCompany: function (company) { window.__SET_COMPANY_CALLS__ = (window.__SET_COMPANY_CALLS__ || []).concat([company]); }
};
`;

/* How long one suite may run before the harness gives up on it.
 * A hung suite used to take the whole CI job down with it: the job hit its
 * 30-minute cap, reported as CANCELLED, named no test and left a
 * chrome-headless-shell behind for the runner to reap -- so a flake in one
 * browser looked exactly like every guard in the shard being broken. The
 * watchdog turns that into a named, non-zero exit in minutes.
 *
 * Exit 4 is the hang, kept distinct from 1 (a real assertion failure) and 3
 * (a stale mutation pattern) so a caller can retry a hang without hiding a
 * failure. SILO_TEST_SUITE_TIMEOUT_MS overrides it; 0 switches it off. */
const SUITE_TIMEOUT_MS = (() => {
  const raw = process.env.SILO_TEST_SUITE_TIMEOUT_MS;
  if (raw === undefined || raw === '') return 600000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 600000;
})();
const HANG_EXIT_CODE = 4;

async function startSuite(options = {}) {
  const viewport = options.viewport || { width: 1440, height: 900 };
  const { chromium } = requirePlaywright();

  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(String(req.url).split('?')[0]);
    const file = path.join(REPO_ROOT, rel.replace(/^\/+/, ''));
    if (!file.startsWith(REPO_ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end('not found'); return;
    }
    const type = MIME[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    // options.transform lets a suite serve a deliberately BROKEN copy of a
    // page, which is how a page suite mutation-tests itself: break the guard,
    // prove the suite goes red. It only sees text, and only when a suite asks
    // for it, so an ordinary run reads the file off disk unchanged.
    if (options.transform && /^(text|application\/(javascript|json))/.test(type)) {
      res.end(String(options.transform(rel, fs.readFileSync(file, 'utf8'))));
      return;
    }
    res.end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  // Secure-context suites need real Web Locks/crypto, not a shim. Loopback is
  // trustworthy in Chromium; the insecure-origin override did not make the
  // silo.test context secure in CI. Keep the neutral host for demo-aware pages.
  const base = `http://${options.secureContext ? '127.0.0.1' : 'silo.test'}:${port}`;

  // Some pages (projections.html) switch themselves into a built-in DEMO mode
  // when the hostname looks like localhost -- which a test server always does.
  // Map a neutral hostname onto the loopback server so the page runs its REAL
  // Supabase path against the fixtures, rather than its demo seed data.
  const browser = await chromium.launch({
    executablePath: chromiumPath(),
    args: ['--host-resolver-rules=MAP silo.test 127.0.0.1'],
    // A headless browser hides every scrollbar; a suite that lays pages out
    // the way a Windows browser does asks for them.
    ...(options.scrollbars ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {}),
  });
  // options.context: touch, a phone's kind of page, less motion.
  const context = await browser.newContext({ viewport, ...(options.context || {}) });

  // Registered FIRST on purpose: Playwright matches the most recently added
  // route first, so every specific stub below overrides this. Anything
  // external that nothing else claims resolves to an empty 200 rather than
  // hanging the page on an unreachable host.
  await context.route('**://**', async (route) => {
    const url = route.request().url();
    if (url.startsWith(base)) {
      if (process.env.SILO_TEST_LOOPBACK_TRANSPORT !== '1' || options.secureContext) return route.continue();
      // Some cloud egress proxies reject the synthetic silo.test hostname even
      // with Chromium's resolver override. Keep that page origin (demo guards
      // depend on it), but serve the same fixture bytes through loopback.
      const local = url.replace('http://silo.test:', 'http://127.0.0.1:');
      const response = await context.request.get(local);
      return route.fulfill({ response });
    }
    return route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
  });

  await context.route('**/pages/config.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: CONFIG_STUB }));
  await context.route('**/cdn.jsdelivr.net/**supabase**', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: fakeSupabaseScript() }));
  // calendar.html and launch-calendar.html load a LOCAL copy of the SDK
  // rather than the CDN one; serve them the same stand-in.
  await context.route('**/v2/lib/supabase-js.min.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: fakeSupabaseScript() }));
  await context.route('**/fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' }));
  // planning-scenarios.html pulls Tailwind from a CDN. It is a BLOCKING
  // script, so an unreachable CDN stalls parsing and the page never boots --
  // which looks exactly like a page bug. Stub it, and catch anything else
  // external the same way so one unstubbed host cannot hang a suite.
  await context.route('**/cdn.tailwindcss.com/**', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: 'window.tailwind={config:{}};' }));
  await context.route('https://cdn.tailwindcss.com', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: 'window.tailwind={config:{}};' }));


  // A board on the canvas draws with the dashboard page's own libraries
  // (v2/silo-boards.mjs), so they are the real ones, at the versions
  // v3/dashboard.html pins.
  const library = (pattern, rel, contentType) => context.route(pattern, (route) =>
    route.fulfill({ contentType, body: fs.readFileSync(vendored(rel)) }));
  await library('**/cdn.jsdelivr.net/**/echarts**', 'echarts/dist/echarts.min.js', 'text/javascript');
  await library('**/cdn.jsdelivr.net/**/gridstack-all.js', 'gridstack/dist/gridstack-all.js', 'text/javascript');
  await library('**/cdn.jsdelivr.net/**/gridstack.min.css', 'gridstack/dist/gridstack.min.css', 'text/css');
  await library('**/cdn.jsdelivr.net/**/marked**', 'marked/lib/marked.umd.js', 'text/javascript');
  await library('**/cdn.jsdelivr.net/**/purify.min.js', 'dompurify/dist/purify.min.js', 'text/javascript');

  /**
   * Open a page with a table -> rows fixture map.
   *   open('/v2/bi-daily-trend.html', { locations: [...], sales_by_day_verification_v: [...] })
   * `ready` is a predicate evaluated in the page; defaults to the inventory
   * page's status line for backwards compatibility with the existing suite.
   */
  async function open(pathOrRows, tablesOrTags, opts) {
    // Back-compat: the inventory suite calls open(rows, tags).
    let path = '/v2/inventory.html';
    let tables = {};
    let ready = () => {
      const n = document.getElementById('statusLine');
      return n && /location rows|failed/.test(n.textContent);
    };
    if (typeof pathOrRows === 'string') {
      path = pathOrRows;
      tables = tablesOrTags || {};
      if (opts && opts.ready) ready = opts.ready;
    } else {
      tables = { inventory_workboard_v: pathOrRows || [], product_tags: tablesOrTags || [] };
    }

    const page = await context.newPage();
    page.on('pageerror', (e) => { console.log('  [pageerror] ' + e.message); });
    // Opt-in (opts.dialogAction: 'accept' | 'dismiss'), registered BEFORE
    // goto() below -- a dialog a page's own BOOT sequence can raise (an
    // alert() in an error path reached during initial load, not from a
    // later user click) can fire before a test's own page.once('dialog',
    // ...) gets attached, since that line does not run until AFTER open()
    // returns. Playwright auto-dismisses an unlistened dialog with nothing
    // to read it. Every page.__dialogs message is recorded regardless, in
    // order. Left unset (the default for every existing suite), behaviour
    // is exactly as before: no listener, so a test attaching its own
    // page.once('dialog', ...) post-load (the established pattern for a
    // dialog a later CLICK raises) is unaffected.
    page.__dialogs = [];
    if (opts && opts.dialogAction) {
      page.on('dialog', async (d) => {
        page.__dialogs.push(d.message());
        if (opts.dialogAction === 'dismiss') await d.dismiss(); else await d.accept();
      });
      // Pages that ask through Beacon's own dialog (finance-dialog.js) raise
      // no browser dialog at all, so the listener above never sees them and
      // the promise the page is awaiting would hang for the whole test. The
      // same opt-in answers those: a <dialog class="bcn-card"> carrying a
      // form[method=dialog] is pressed on its primary button for 'accept'
      // and its Cancel for 'dismiss', and its text is recorded in the page
      // at window.__BCN_DIALOGS__ in the order it appeared. A dialog the
      // page declares in its own HTML is left alone -- only one created and
      // appended after load is answered.
      await page.addInitScript(({ action }) => {
        window.__BCN_DIALOGS__ = [];
        const answer = (el) => {
          const form = el.querySelector('form[method="dialog"]');
          if (!form) return;
          window.__BCN_DIALOGS__.push((el.textContent || '').trim());
          const btn = action === 'dismiss'
            ? form.querySelector('button[type="button"]')
            : form.querySelector('button[type="submit"]');
          if (btn) btn.click(); else el.close();
        };
        const start = () => new MutationObserver((records) => {
          records.forEach((rec) => {
            rec.addedNodes.forEach((node) => {
              if (node.nodeType === 1 && node.tagName === 'DIALOG' && node.classList.contains('bcn-card')) {
                setTimeout(() => answer(node), 0);
              }
            });
          });
        }).observe(document.body, { childList: true });
        if (document.body) start();
        else document.addEventListener('DOMContentLoaded', start, { once: true });
      }, { action: opts.dialogAction });
    }
    // Function fixtures cannot cross the addInitScript boundary, so RPC
    // fixtures are passed as source and rebuilt inside the page.
    const rpcSrc = {};
    Object.entries((opts && opts.rpc) || {}).forEach(([k, v]) => { rpcSrc[k] = String(v); });
    // Re-runs on every navigation of this page, reload included, so the
    // company fixtures below survive a reload the way real server state does.
    await page.addInitScript(({ t, rpc, broken, failOnce, missingColumns, cachedCompany, serverCompany, ensureGate, gateTables, edge, signedOut, realtimeStatus, noCompany }) => {
      if (noCompany) window.__FIXTURE_NO_COMPANY__ = true;
      if (realtimeStatus) window.__REALTIME_STATUS__ = realtimeStatus;
      if (signedOut) window.__FIXTURE_NO_SESSION__ = signedOut;
      window.__FIXTURE_TABLE_GATES__ = {};
      window.__TABLE_RELEASERS__ = {};
      gateTables.forEach((name) => {
        window.__FIXTURE_TABLE_GATES__[name] = new Promise((release) => { window.__TABLE_RELEASERS__[name] = release; });
      });
      window.__RELEASE_TABLE__ = (name) => { const r = window.__TABLE_RELEASERS__[name]; if (r) r(); };
      window.__FIXTURE_TABLES__ = t;
      window.__FIXTURE_BROKEN__ = broken;
      window.__FIXTURE_FAIL_ONCE__ = failOnce;
      window.__FIXTURE_MISSING_COLUMNS__ = missingColumns;
      if (cachedCompany !== '__unset__') window.__FIXTURE_CACHED_COMPANY__ = cachedCompany;
      if (serverCompany) window.__FIXTURE_SERVER_COMPANY__ = serverCompany;
      if (ensureGate) {
        window.__FIXTURE_ENSURE_GATE__ = new Promise((release) => { window.__RELEASE_ENSURE__ = release; });
      }
      window.__FIXTURE_RPC__ = {};
      Object.entries(rpc).forEach(([k, src]) => {
        // eslint-disable-next-line no-eval
        window.__FIXTURE_RPC__[k] = eval('(' + src + ')');
      });
      // Opt-in (opts.edge): answers for edge functions a page calls with its
      // own fetch(), which supabase.functions.invoke does not see. Keyed by
      // function name; the value is { status, body } or an ARRAY of them, one
      // per call in order, so a first attempt can fail and a second succeed.
      // Anything not named here goes to the real fetch untouched.
      if (edge) {
        window.__EDGE_CALLS__ = [];
        const realFetch = window.fetch.bind(window);
        const seen = {};
        window.fetch = function (url, init) {
          const u = String((url && url.url) || url || '');
          const m = /\/functions\/v1\/([A-Za-z0-9_-]+)/.exec(u);
          const name = m && m[1];
          if (!name || !(name in edge)) return realFetch(url, init);
          let body = null;
          try { body = init && init.body ? JSON.parse(init.body) : null; } catch (e) { body = init && init.body; }
          window.__EDGE_CALLS__.push({
            name: name, body: body, url: u, headers: (init && init.headers) || {},
          });
          const answers = edge[name];
          const n = (seen[name] = (seen[name] || 0) + 1);
          // A named question fixture stays stable across page reloads and
          // rejects unexpected requests rather than advancing an array cursor.
          const lastQuestion = Array.isArray(body?.history) ? body.history[body.history.length - 1]?.content : '';
          const question = typeof lastQuestion === 'string' ? lastQuestion.split('\n\n', 1)[0].trim() : '';
          const a = answers?.byQuestion
            ? (Object.hasOwn(answers.byQuestion, question) ? answers.byQuestion[question]
              : { status: 400, body: { error: 'Unexpected fixture question: ' + question } })
            : Array.isArray(answers) ? (answers[n - 1] || answers[answers.length - 1]) : answers;
          const status = a && a.status ? a.status : 200;
          const reply = {
            ok: status >= 200 && status < 300,
            status: status,
            json: function () { return Promise.resolve((a && a.body) || {}); },
            text: function () { return Promise.resolve(JSON.stringify((a && a.body) || {})); },
            // A function that answers with a FILE (po-document returns a PDF)
            // is read with .blob(); `a.blob` is the bytes to hand back.
            blob: function () {
              return Promise.resolve(new Blob([(a && a.blob) || JSON.stringify((a && a.body) || {})],
                { type: (a && a.contentType) || 'application/json' }));
            },
          };
          // { delay: ms } answers late, the way __delay does for a query.
          return new Promise(function (ok) { a && a.delay ? setTimeout(function () { ok(reply); }, a.delay) : ok(reply); });
        };
      }
    }, {
      t: tables, rpc: rpcSrc, broken: (opts && opts.broken) || [], failOnce: (opts && opts.failOnce) || {},
      edge: (opts && opts.edge) || null,
      missingColumns: (opts && opts.missingColumns) || {},
      cachedCompany: (opts && 'cachedCompany' in opts) ? opts.cachedCompany : '__unset__',
      serverCompany: (opts && opts.serverCompany) || null,
      noCompany: !!(opts && opts.noCompany),
      ensureGate: !!(opts && opts.ensureGate),
      gateTables: (opts && opts.gateTables) || [],
      signedOut: (opts && opts.signedOut) || false,
      // A Realtime channel that never comes up: 'CHANNEL_ERROR' or 'TIMED_OUT'.
      realtimeStatus: (opts && opts.realtimeStatus) || null,
    });
    await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(ready, { timeout: 20000 });
    return page;
  }

  // Armed once the browser exists, so the watchdog can take it down with it:
  // a Chromium left running is what the runner reports as an orphan process.
  // Playwright's own timeouts cover the waits it knows about; this covers the
  // ones it does not, above all an evaluate() awaiting a promise in the page
  // that nothing ever resolves -- that has no timeout at all.
  let watchdog = null;
  let hung = false;
  // Registering these listeners also takes over Node's own crash handling, so
  // they must end the process either way: a suite that throws has to keep
  // failing as loudly as it did before the watchdog existed.
  const bail = (err) => {
    if (hung) process.exit(HANG_EXIT_CODE);
    console.error(err);
    process.exit(1);
  };
  process.on('uncaughtException', bail);
  process.on('unhandledRejection', bail);
  if (SUITE_TIMEOUT_MS > 0) {
    watchdog = setTimeout(() => {
      // Closing the browser rejects whatever the suite was awaiting, which
      // surfaces as an unhandled rejection and would otherwise exit 1 -- the
      // code that means "a real assertion failed". Claim the exit code first
      // and keep it: a hang must never read as a guard the suite caught.
      hung = true;
      process.exitCode = HANG_EXIT_CODE;
      const last = globalThis.__V2_LAST_ASSERT__;
      console.error(`\n  TIMED OUT: this suite ran past ${Math.round(SUITE_TIMEOUT_MS / 1000)}s and was stopped.`);
      console.error(`  Last assertion reached: ${last || '(none -- it hung before the first one)'}`);
      if (process.env.AFFILIATE_UI_MUTATION) console.error(`  Mutation: ${process.env.AFFILIATE_UI_MUTATION}`);
      // Best effort, then go: the point of the watchdog is that this process
      // ends, so nothing here may be awaited.
      browser.close().catch(() => {});
      server.close();
      setTimeout(() => process.exit(HANG_EXIT_CODE), 2000).unref();
    }, SUITE_TIMEOUT_MS);
    // Unref'd so a suite that finishes early is not held open by the timer.
    watchdog.unref();
  }

  async function close() {
    if (watchdog) clearTimeout(watchdog);
    process.off('uncaughtException', bail);
    process.off('unhandledRejection', bail);
    await context.close();
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  return { base, context, open, close };
}

module.exports = { startSuite, REPO_ROOT, fakeSupabaseScript, CONFIG_STUB };
