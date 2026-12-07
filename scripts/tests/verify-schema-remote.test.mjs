/* The SQL splitter and failure reader behind scripts/verify-schema-remote.mjs.
 *
 * The scheduled production check is only as good as this split: a statement
 * cut in half runs as two broken statements (a red run for a non-problem),
 * and two statements glued together return only the second's rows (a green
 * run that never looked at the first). Both failure shapes are silent in a
 * diff, so they are pinned here -- and pinned against the REAL verify file,
 * not only against toy inputs.
 *
 * No network, no database, no install. Run:
 *   node scripts/tests/verify-schema-remote.test.mjs
 */
import { readFileSync, readdirSync } from 'node:fs';
import { splitSqlStatements, isReadOnlyStatement, findFailures } from '../lib/sql-statements.mjs';
import { readShared } from '../lib/shared-file-fragments.mjs';

let failures = 0;
let count = 0;
function test(name, fn) {
  count++;
  try { fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures++; console.log(`  FAIL ${name}\n       ${err.message}`); }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function ok(cond, what) { if (!cond) throw new Error(what); }

console.log('\n-- splitting --');

test('a semicolon inside a string literal does not end the statement', () => {
  const st = splitSqlStatements(`select 'MISSING — run this; then that' as status;\nselect 2;`);
  eq(st.length, 2, 'statement count');
  ok(st[0].text.includes('then that'), 'first statement kept its whole literal');
});

// There is deliberately no test for a doubled quote ('') inside a literal:
// one was written and could not be made to fail, because the text between two
// adjacent literals is still quoted and a ';' there is never a boundary.
// A test that passes against the bug it names is credited as coverage it
// does not provide.
test('a doubled quote still yields a whole, single statement', () => {
  const st = splitSqlStatements(`select 'it''s; fine' as s; select 1;`);
  eq(st.length, 2, 'statement count');
  eq(st[0].text, "select 'it''s; fine' as s", 'statement text verbatim');
});

test('a semicolon in a -- comment is not a statement boundary', () => {
  const st = splitSqlStatements(`-- note; with a semicolon\nselect 1;\n-- trailing; comment`);
  eq(st.length, 1, 'statement count');
  eq(st[0].text, 'select 1', 'comment stripped from the statement');
});

test('a semicolon in a /* block */ comment is not a statement boundary', () => {
  const st = splitSqlStatements(`select /* a; b */ 1;\nselect 2;`);
  eq(st.length, 2, 'statement count');
  eq(st[0].text, 'select  1', 'block comment removed');
});

test('a dollar-quoted body with semicolons stays one statement', () => {
  const st = splitSqlStatements(`select $$a; b; c$$ as s; select 1;`);
  eq(st.length, 2, 'statement count');
  ok(st[0].text.includes('$$a; b; c$$'), 'dollar quote intact');
});

test('a trailing statement without a semicolon is still emitted', () => {
  const st = splitSqlStatements(`select 1;\nselect 2`);
  eq(st.length, 2, 'statement count');
  eq(st[1].text, 'select 2', 'last statement');
});

test('blank statements (;;) are dropped', () => {
  eq(splitSqlStatements(`select 1;;\n;\nselect 2;`).length, 2, 'statement count');
});

test('each statement carries the section header above it, and the line it starts on', () => {
  const st = splitSqlStatements(`-- 1. Core tables\nselect 1;\n\n-- 2. Policies\n-- more prose; here\nselect\n  2;\nselect 3;`);
  eq(st[0].section, '1. Core tables', 'section 1');
  eq(st[0].line, 2, 'line of statement 1');
  eq(st[1].section, '2. Policies', 'section 2');
  eq(st[1].line, 6, 'line of statement 2');
  eq(st[2].section, '2. Policies', 'section persists until the next header');
});

test('a boxed ── header counts as a section too', () => {
  const st = splitSqlStatements(`-- ── Storage isolation ────\nselect 1;`);
  eq(st[0].section, '── Storage isolation ────', 'boxed header');
});

console.log('\n-- the real verify file --');

// Base file AND every fragment in supabase/verify_v2_schema.d/, which is what
// the production runner now sends (the base is frozen, so a new check is only
// ever in a fragment). Pinning these structural guards against the base alone
// would leave every future check unchecked: an unbalanced quote or a ';' in a
// message string there merges or splits statements, and the fragment checker
// only notices when the result stops starting with select/with.
// Split PER SOURCE, the way scripts/verify-schema-remote.mjs does. Splitting
// the concatenation instead would let a fragment with no section header of its
// own inherit the base's last header silently, while in production that
// statement is logged as "(no section header)".
const PARTS = readShared('verify').parts;
const REAL = PARTS.map((part) => part.text).join('\n\n');
const real = PARTS.flatMap((part) =>
  splitSqlStatements(part.text).map((s) => ({ ...s, file: part.path })));

test('splits supabase/verify_v2_schema.sql into the number of terminators it has', () => {
  // Count ';' that are outside literals/comments the cheap way: the file's
  // convention is one statement per terminating ';' at end of line. If the
  // splitter and this count ever disagree, one of them is wrong about the
  // file, and that is worth a look either way.
  // Comment lines are skipped: a prose comment that happens to end in ';' is
  // not a statement, and counting it made the tolerance absorb comments rather
  // than disagreements (PR #773's first CI run failed on exactly that).
  const terminators = REAL.split('\n')
    .filter((line) => !/^\s*--/.test(line) && /;\s*$/.test(line)).length;
  // Some statements end ';' mid-line after a closing paren; allow the split
  // count to be >= the end-of-line count but never less.
  ok(real.length >= terminators - 5 && real.length <= terminators + 5,
    `split ${real.length} statements against ${terminators} end-of-line terminators`);
  ok(real.length > 100, `only ${real.length} statements -- the file has far more`);
});

test('every statement in the real file is a SELECT or WITH', () => {
  const bad = real.filter((s) => !isReadOnlyStatement(s.text));
  eq(bad.length, 0, `non-read-only statements: ${bad.map((s) => `line ${s.line}: ${s.text.slice(0, 40)}`).join(' | ')}`);
});

test('every statement in the real file sits under a section header', () => {
  const orphans = real.filter((s) => !s.section);
  eq(orphans.length, 0, `statements with no section: ${orphans.map((s) => `${s.file}:${s.line}`).join(', ')}`);
});

test('no statement in the real file was cut inside a literal (balanced quotes)', () => {
  const unbalanced = real.filter((s) => (s.text.replace(/''/g, '').match(/'/g) || []).length % 2 === 1);
  eq(unbalanced.length, 0, `unbalanced quotes at ${unbalanced.map((s) => `${s.file}:${s.line}`).join(', ')}`);
});

// A statement that swallowed the one after it has BALANCED quotes and
// BALANCED parens -- both checks above pass it happily. That is not
// hypothetical: 20260916's backfill check was inserted on top of the previous
// check's `else 'ok' end as status;`, so two selects became one unterminated
// CASE. The whole file still split, still read as SELECT-only, still balanced;
// Postgres rejected it with a bare "syntax error at or near select" and the
// daily drift run exited 1 having silently skipped both checks.
//
// The file's convention gives a precise signal: exactly one `as check_name`
// per statement. Two means one statement ate another.
test('no statement in the real file declares check_name twice (a swallowed statement)', () => {
  const doubled = real
    .map((s) => ({ s, n: (s.text.match(/\bas\s+check_name\b/gi) || []).length }))
    .filter((x) => x.n > 1);
  eq(doubled.length, 0,
    `statements declaring check_name more than once: ${doubled.map((x) => `line ${x.s.line} (${x.n}x)`).join(', ')}`);
});

// The same break seen from the other side: every CASE opened must be closed.
test('every case opened in the real file is closed', () => {
  const unclosed = real.filter((s) => {
    const t = s.text.replace(/'(?:[^']|'')*'/g, "''");
    return (t.match(/\bcase\b/gi) || []).length !== (t.match(/\bend\b/gi) || []).length;
  });
  eq(unclosed.length, 0, `unclosed case at lines ${unclosed.map((s) => s.line).join(', ')}`);
});

test('no statement in the real file was cut inside parentheses', () => {
  const unbalanced = real.filter((s) => {
    const t = s.text.replace(/'(?:[^']|'')*'/g, '');
    return (t.match(/\(/g) || []).length !== (t.match(/\)/g) || []).length;
  });
  eq(unbalanced.length, 0, `unbalanced parens at lines ${unbalanced.map((s) => s.line).join(', ')}`);
});

// has_table_privilege RAISES on a relation that does not exist, and a raise
// aborts the whole statement it sits in, so one mistyped relation name turns a
// correct production into a red drift run naming a thing nobody ever built.
// That happened: 20261207183000 creates the TABLE product_price_ref, the
// check asked about `v_product_price_ref`, and the nightly run reported
// "v_product_price_ref does not exist" against a production that was right.
// The cheap, non-brittle signal is that a relation this file asks about must
// be mentioned at least SOMEWHERE in the migrations. A few relations predate
// the migrations folder (entities, entity_memberships,
// inventory_on_hand_current_mv) but are all still named by later migrations,
// so no allowlist is needed and none is kept here to rot.
test('every relation the real file asks has_table_privilege about exists in the migrations', () => {
  const asked = [...new Set(
    [...REAL.matchAll(/has_table_privilege\(\s*'[a-z]+'\s*,\s*'public\.([a-z_0-9]+)'/g)].map((m) => m[1]),
  )];
  ok(asked.length > 40, `only ${asked.length} relations matched -- the pattern stopped matching the file`);
  const migDir = new URL('../../supabase/migrations/', import.meta.url);
  const migrations = readdirSync(migDir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => readFileSync(new URL(f, migDir), 'utf8'))
    .join('\n');
  const unknown = asked.filter((n) => !new RegExp(`\\b${n}\\b`).test(migrations));
  eq(unknown.length, 0,
    `relation names no migration ever mentions (a raise here aborts the whole check): ${unknown.join(', ')}`);
});

console.log('\n-- reading results --');

test('a status cell starting MISSING / CRITICAL / STALE is a failure', () => {
  const f = findFailures([
    { status: 'MISSING — run 20260616060000' },
    { a: 'ok', b: 'CRITICAL — seo_tasks grew a publication column' },
    { x: 'STALE POLICY' },
  ]);
  eq(f.length, 3, 'failures found');
  eq(f[1].column, 'b', 'names the column');
});

test('ok, numbers, nulls and lowercase data values are not failures', () => {
  const f = findFailures([
    { status: 'ok', n: 0, x: null, prio: 'critical', name: 'missing_since' },
    { status: 'ok (only the two excluded by name)' },
  ]);
  eq(f.length, 0, `false positives: ${JSON.stringify(f)}`);
});

test('every failure-shaped literal in the REAL verify file is recognised', () => {
  // The file's convention: an uppercase word, then ' — ', then the message.
  // A status word the reader does not know would make the scheduled check
  // report ok over a row that says otherwise -- the worst outcome it has.
  const literals = [...REAL.matchAll(/'([A-Z]{3,}[^']*?)'/g)].map((m) => m[1]);
  const messages = literals.filter((l) => / — /.test(l));
  ok(messages.length > 300, `only ${messages.length} failure-shaped literals found; expected hundreds`);
  const missed = messages.filter((m) => findFailures([{ s: m }]).length === 0);
  eq(missed.length, 0, `unrecognised: ${[...new Set(missed.map((m) => m.split(' ')[0]))].join(', ')}`);
  // Vocabulary actually present, so a word is not silently carried by the
  // shape rule alone -- if the list drifts from the file, this names it.
  for (const w of ['MISSING', 'CRITICAL', 'BROKEN', 'STALE', 'UNEXPECTED']) {
    ok(findFailures([{ s: `${w}: no separator` }]).length === 1, `${w} must be a known word, not only a shape`);
  }
});

test('data literals in the real file that merely start with capitals are not failures', () => {
  const f = findFailures([
    { t: 'BASE TABLE' }, { m: 'AMZN Mktp US*2A4XY9' }, { m: 'ADOBE  *ACROPRO SUBS' }, { c: 'CTE' },
  ]);
  eq(f.length, 0, `false positives: ${JSON.stringify(f)}`);
});

test('a status word never seen before is still caught by its shape', () => {
  eq(findFailures([{ s: 'NEWWORD — something is off' }]).length, 1, 'shape rule');
  eq(findFailures([{ s: 'Newword — prose, not a status' }]).length, 0, 'mixed case is prose');
});

test('a non-array result (an error object) yields no failures rather than throwing', () => {
  eq(findFailures({ message: 'boom' }).length, 0, 'object');
  eq(findFailures(null).length, 0, 'null');
});

test('isReadOnlyStatement refuses anything but SELECT/WITH', () => {
  ok(isReadOnlyStatement('  SELECT 1'), 'select');
  ok(isReadOnlyStatement('with x as (select 1) select * from x'), 'with');
  ok(!isReadOnlyStatement('update profiles set role = null'), 'update');
  ok(!isReadOnlyStatement('delete from x'), 'delete');
  ok(!isReadOnlyStatement('select_into_trap'), 'a word that merely starts with select');
});

console.log(`\n${count - failures}/${count} passed`);
process.exit(failures ? 1 : 0);
