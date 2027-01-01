// A scheduled tracker of recent mail reads on from where it stopped
// (_shared/silo-build-window.mjs through the real runner): made-up mailboxes,
// run after run, and every match ends up in the tracker exactly once.
//
// Mutations (SILO_BUILD_WINDOW_MUTATION=<name>; CI requires each to FAIL): MUTS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const W_ = '_shared/silo-build-window.mjs', C_ = '_shared/silo-build-core.mjs', H_ = 'silo-build-run/handler.mjs';
const MUTS = {
  forgets: [W_, '    if (!again && !done(first, has)) open.push({ ...first });', ''],
  neveron: [W_, '    for (let n = 0, i = 0; i < left.length', '    for (let n = 0, i = 0; i < 0'],
  nooverlap: [W_, 'export const OVERLAP = HOUR;', 'export const OVERLAP = 0;'],
  gapskipped: [W_, 'was.to - OVERLAP, sure ? now - 1 : start)', 'now - 1, start)'],
  pastheld: [W_, ' && taken.get(w).every((p) => p.rows.every((r) => has(r._key)));', ';'],
  neverends: [W_, 'return !!pages && !pages[pages.length - 1].next;', 'return !!pages;'],
  fewowed: [W_, 'export const OWED_PAGES = 20;', 'export const OWED_PAGES = 4;'],
  blocked: [W_, '[...left.filter((w) => w !== at), ...halves(at)]', '[...halves(at), ...left.filter((w) => w !== at)]'],
  emptystops: [W_, "got.next || '', rows: got.rows }]);\n    return got.next || '';", "got.next || '', rows: got.rows }]);\n    return got.rows.length ? got.next || '' : '';"],
  evicts: [C_, 'if (held || now.length + adds.length >= ROWS_MAX || bytes + takes > BYTES_MAX) { held += 1; continue; }', 'if (now.length + adds.length >= ROWS_MAX) now.pop();'],
  bytesblind: [C_, ' || bytes + takes > BYTES_MAX', ''],
  quietfull: [H_, 'merged.held ? heldWords(merged.held) : ', ''],
  quietrest: [H_, 'fresh.more || rest ||', 'fresh.more ||'],
  twosaves: [H_, "place ? db.rpc('silo_build_store_run_v3', { ...run, p_place: place }) : ", ''],
  unreadplace: [H_, "if (held.error) throw new Refusal('Where the last run stopped could not be read.', 502);", ''],
  quietsave: [H_, "p_outcome: 'failed', p_note: 'What was read could not", "p_outcome: 'ok', p_note: 'What was read could not"],
  onebad: [H_, 'grid, { allowEmpty, loose });', 'grid, { allowEmpty });'],
  quietbad: [H_, 'rest || flaws ?', 'rest ?'],
  lostbad: [C_, "    if (!rows.some((x) => x._key === row._key)) rows.push(row);", "    if (ok) rows.push(row);"],
  anyshape: [C_, 'if (list.length >= 5 && (', 'if (false && ('],
  readsbad: [C_, '(#\\d+$|unread:)', '(#\\d+$)'],
  sameid: [W_, 'if (!sure && (ids.size || !got.next)) same = false;', 'sure = true;'],
  nobeginning: [H_, "        check(await db.from('silo_build_reading').insert(", "        void ("],
  unsure: [W_, 'sure ? now - 1 : start', 'same ? now - 1 : start'],
  markfails: [W_, '} catch { /* not known', '} catch (e) { throw e; /* not known'],
  oneold: [W_, '    if (first.from >= start) throw error;', '    throw error;'],
  neveralone: [W_, 'return w.to - w.from > 1 ? ', 'return false ? '],
  quietempty: [C_, "if (list === undefined && allowEmpty", 'if (false && allowEmpty'],
};
const MUT = process.env.SILO_BUILD_WINDOW_MUTATION || '';
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);
const dir = await mkdtemp(join(tmpdir(), 'build-window-'));
await cp(new URL('../../supabase/functions/', import.meta.url), dir, { recursive: true });
if (MUT) {
  const [file, from, to] = MUTS[MUT], p = join(dir, file), s = await readFile(p, 'utf8');
  if (!s.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
  await writeFile(p, s.split(from).join(to));
}
const load = (f) => import(pathToFileURL(join(dir, f)).href);
const W = await load(W_), C = await load(C_), H = await load(H_);

const DAY = 86400, T0 = 1800000000, BOX = 'cccccccc-0000-4000-8000-000000000001', BOX2 = 'cccccccc-0000-4000-8000-000000000002';
const QUERY = '{subject:invoice subject:bill filename:invoice "invoice attached" "amount due"} newer_than:2d -from:me';
/** A made-up mailbox: threads { id, at }, newest first, `marks` its page marks. */
function mailbox(threads) {
  const box = { threads: [...threads], asked: [], down: false, emptyAt: new Set(), failAt: null };
  box.read = async (q) => {
    if (q.toolName !== 'search_threads') return { ok: true, structured: { body: 'x' } };
    const nth = box.asked.push({ ...q.args, box: q.connectionId });
    if (box.down || box.failAt === nth) return { ok: false, error: 'Gmail did not answer.' };
    const from = Number(/after:(\d+)/.exec(q.args.query)?.[1]), to = Number(/before:(\d+)/.exec(q.args.query)?.[1]);
    assert.ok(from < to, 'an exact stretch of time is asked for'); assert.doesNotMatch(q.args.query, /newer_than/);
    const [mark, off] = (q.args.pageToken || '').split('@');
    if (q.args.pageToken && mark !== `${q.connectionId}|${from}|${to}`) return { ok: false, error: 'Invalid page token.' };
    const all = box.threads.filter((t) => t.at >= from && t.at < to).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
    const at = Number(off || 0), size = q.args.pageSize, blank = box.emptyAt.delete(nth);
    const page = blank ? [] : all.slice(at, at + size), next = blank ? at : at + size;
    return { ok: true, structured: { ...(page.length ? { threads: page.map((t) => ('raw' in t ? t.raw : { id: t.id, subject: 'Invoice ' + t.id })) } : {}), ...(next < all.length ? { nextPageToken: `${q.connectionId}|${from}|${to}@${next}` } : {}) } };
  };
  return box;
}
/** One tracker and the two saves, as the database keeps them. */
function tracker({ rows = [], box = BOX, query = QUERY, pages = 4 } = {}) {
  const t = { rows, place: null, version: 1, runs: [], failSave: 0, refuse: 0, readError: null,
    spec: { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', connection_id: box, tool: 'search_threads', rows_path: 'threads', pages, arguments: { query, pageSize: 50, view: 'THREAD_VIEW_SUMMARY' } }],
      blocks: [{ type: 'grid', source: 'C1', key: 'id', rows_path: 'threads', columns: [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Status', type: 'choice', options: ['Open', 'Done'], start: 'Open' }, { name: 'Bill', type: 'text' }] }] },
    schedule: { cadence: 'daily', at: '07:00', mode: 'append' } };
  const save = (a, place) => {
    if (a.p_rows && t.failSave > 0) { t.failSave -= 1; return { data: null, error: { message: 'connection lost' } }; }
    if (a.p_rows && t.refuse > 0) { t.refuse -= 1; t.version += 1; return { data: false, error: null }; }
    if (a.p_rows && a.p_version !== t.version) return { data: false, error: null };
    if (a.p_rows) { const was = new Set(t.rows.map((r) => r._key)); t.told = [...(t.told || []), ...a.p_rows.filter((r) => !was.has(r._key)).map((r) => r._key)]; t.rows = structuredClone(a.p_rows); t.version += 1; if (place) t.place = structuredClone(place); }
    t.runs.push({ outcome: a.p_outcome, note: a.p_note, added: a.p_added, place: !!place });
    return { data: true, error: null };
  };
  t.build = () => ({ id: 'b1', company_entity_id: 'co', created_by: 'u1', title: 'Vendor invoices', owner_live: t.ownerLive !== false, version: t.version, schedule: t.schedule, spec: t.spec, rows: structuredClone(t.rows) });
  t.db = {
    async rpc(name, a) {
      if (name === 'silo_build_store_run_v2') return save(a);
      if (name === 'silo_build_store_run_v3') return save(a, a.p_place);
      if (name === 'silo_build_claim_v2') return { data: t.due ? (t.due = false, [t.build()]) : [], error: null };
      if (name === 'silo_build_owner_connections') return { data: [], error: null };
      if (name === 'silo_actions_enabled') return { data: true, error: null };
      return { data: null, error: { message: 'unexpected ' + name } };
    },
    from: (table) => ({ insert: async (r) => { assert.equal(table, 'silo_build_reading'); if (t.place) return { error: { message: 'duplicate' } }; t.place = structuredClone(r.place); return { data: null, error: null }; }, select: () => ({ eq: () => ({ maybeSingle: async () => (table === 'silo_build_reading' ? { data: t.place ? { place: structuredClone(t.place) } : null, error: t.readError } : { data: t.build(), error: null }) }) }) }),
  };
  t.run = (box, at, over = {}) => H.runBuild({ db: t.db, build: t.build(), read: box.read, clock: () => at * 1000, ...over });
  t.keys = () => t.rows.map((r) => r._key);
  return t;
}
const mail = (n, at, step = 60, name = 'm') => Array.from({ length: n }, (_, i) => ({ id: `${name}${i}`, at: at - 1 - i * step }));
/** Every match once, and told once. */
const whole = (t, box) => {
  assert.equal(new Set(t.keys()).size, t.rows.length, 'no row twice');
  assert.deepEqual([...t.keys()].sort(), box.threads.map((x) => x.id).sort());
  assert.equal(new Set(t.told).size, t.told.length, 'no notice twice');
};

test('over 200 matches in two days: the next runs read the rest, and then it is complete', async () => {
  const box = mailbox(mail(430, T0)), t = tracker();
  assert.equal(await t.run(box, T0), 'partial');
  assert.equal(t.rows.length, 200); assert.match(t.runs[0].note, /More matched; the next run reads on\./);
  // New mail arrives every day too, and goes first.
  box.threads.push(...mail(30, T0 + DAY, 60, 'n'));
  assert.equal(await t.run(box, T0 + DAY), 'ok');
  assert.equal(t.rows.length, 460);
  assert.equal(t.keys()[0], 'n0');
  assert.equal(await t.run(box, T0 + 2 * DAY), 'ok');
  whole(t, box);
  assert.deepEqual(t.place.left, []);
  assert.equal(await t.run(box, T0 + 3 * DAY), 'ok'); assert.equal(t.runs.at(-1).note, 'Nothing new.');
  whole(t, box);
});

test('the same second over a page boundary, and mail that turns up late at the edge of a stretch', async () => {
  const box = mailbox(Array.from({ length: 260 }, (_, i) => ({ id: 's' + i, at: T0 - 100 }))), t = tracker();
  await t.run(box, T0);
  box.threads.push({ id: 'late', at: T0 - 5 }, { id: 'edge', at: T0 });
  await t.run(box, T0 + DAY); await t.run(box, T0 + 2 * DAY);
  whole(t, box);
  // And where nothing is owed, so only the early start of the next stretch finds it.
  const few = mailbox(mail(5, T0)), u = tracker(); await u.run(few, T0); assert.deepEqual(u.place.left, []);
  few.threads.push({ id: 'late', at: T0 - 5 }); await u.run(few, T0 + DAY); whole(u, few);
});

test('an empty page with a next page is not the end', async () => {
  const box = mailbox(mail(120, T0)), t = tracker();
  box.emptyAt.add(2);
  assert.equal(await t.run(box, T0), 'ok');
  whole(t, box);
});

test('a day with no mail is a clean run, and an answer that is not a list is not', async () => {
  const t = tracker();
  assert.equal(await t.run(mailbox([]), T0), 'ok'); assert.equal(t.place.to, T0);
  for (const bad of [{ error: 'quota' }, { threads: 'no' }, { nextPageToken: 7 }, { threads: null }]) {
    assert.equal(await H.runBuild({ db: t.db, build: t.build(), read: async () => ({ ok: true, structured: bad }), clock: () => (T0 + DAY) * 1000 }), 'failed');
    assert.equal(t.place.to, T0);
  }
});

test('days missed are read, not skipped', async () => {
  const box = mailbox(mail(5, T0)), t = tracker();
  await t.run(box, T0);
  box.threads.push({ id: 'gap', at: T0 + 2 * DAY });
  box.down = true;
  assert.equal(await t.run(box, T0 + DAY), 'failed'); assert.equal(t.place.to, T0); assert.match(t.runs.at(-1).note, /Gmail did not answer/);
  box.down = false;
  assert.equal(await t.run(box, T0 + 6 * DAY), 'ok');
  whole(t, box);
});

test('the first runs of all fail: nothing of those days is lost', async () => {
  const box = mailbox(mail(5, T0)), t = tracker(); box.down = true;
  for (let d = 0; d < 5; d += 1) assert.equal(await t.run(box, T0 + d * DAY), 'failed');
  box.down = false; await t.run(box, T0 + 5 * DAY); whole(t, box);
});

test('a page that fails part way keeps what was read, says so, and goes on from there', async () => {
  const box = mailbox(mail(180, T0)), t = tracker();
  box.failAt = 3;
  assert.equal(await t.run(box, T0), 'partial');
  assert.equal(t.rows.length, 100); assert.match(t.runs[0].note, /Stopped early: Gmail did not answer\./);
  assert.equal(await t.run(box, T0 + DAY), 'ok');
  whole(t, box);
});

test('a save that fails leaves the place where it was, is recorded, and the next run has it all', async () => {
  const box = mailbox(mail(430, T0)), t = tracker();
  const handler = (at) => H.createBuildRunHandler({ env: (k) => (k === 'SILO_CRON_KEY' ? 'k' : ''), createDb: () => t.db, clock: () => at * 1000, read: box.read });
  t.failSave = 1;
  await assert.rejects(t.run(box, T0));
  assert.equal(t.place.to, T0 - 2 * DAY + W.OVERLAP, 'only where it begins'); assert.equal(t.rows.length, 0);
  // Through the handler the clock calls: the failure is on the tracker.
  t.due = true; t.failSave = 0; t.ownerLive = true;
  const real = t.db.rpc; t.db.rpc = (n, a) => (n === 'silo_actions_enabled' || n === 'silo_build_owner_connections' ? real(n, a) : n === 'silo_build_store_run_v2' && a.p_rows === null && !t.threw ? (t.threw = true, Promise.reject(new Error('lost'))) : real(n, a));
  await handler(T0)(new Request('https://x', { method: 'POST', headers: { 'x-silo-cron-key': 'k' }, body: '{}' }));
  assert.equal(t.runs.at(-1).outcome, 'failed'); assert.match(t.runs.at(-1).note, /could not be saved/);
  t.db.rpc = real;
  for (let d = 1; d <= 3; d += 1) await t.run(box, T0 + d * DAY);
  whole(t, box);
});

test('the owner saves meanwhile: the rows and the place go in together on the new version', async () => {
  const box = mailbox(mail(260, T0)), t = tracker();
  t.refuse = 1; await t.run(box, T0);
  assert.equal(t.rows.length, 200); assert.equal(t.place.left.length, 1);
  await t.run(box, T0 + DAY);
  whole(t, box);
  t.refuse = 2; box.threads.push({ id: 'x', at: T0 + DAY + 5 });
  const was = structuredClone(t.place);
  assert.equal(await t.run(box, T0 + 2 * DAY), 'partial'); assert.match(t.runs.at(-1).note, /kept changing/); assert.deepEqual(t.place, was);
  await t.run(box, T0 + 3 * DAY); whole(t, box);
});

test('no page mark of one run is used in the next', async () => {
  const box = mailbox(mail(900, T0, 180)), t = tracker();
  const once = (now) => ({ read: async (q) => { const p = q.args?.pageToken; assert.ok(!p || now.has(p), 'handed out in this run'); const r = await box.read(q); if (r.structured?.nextPageToken) now.add(r.structured.nextPageToken); return r; } });
  for (let d = 0; d <= 3; d += 1) await t.run(once(new Set()), T0 + d * DAY);
  assert.deepEqual(t.place.left, []); whole(t, box);
});

test('mail deleted or answered between two runs hides none of the rest', async () => {
  for (const n of [1, 10, 60, 200]) {
    const box = mailbox(mail(430, T0)), t = tracker(); await t.run(box, T0);
    // Already read, so their rows stay; the pages behind them move up.
    const gone = new Set(t.keys().slice(0, n)); box.threads = box.threads.filter((x) => !gone.has(x.id));
    for (let d = 1; d <= 5; d += 1) await t.run(box, T0 + d * DAY);
    assert.deepEqual(box.threads.filter((x) => !t.keys().includes(x.id)), [], `${n} deleted`);
    assert.equal(t.rows.length, 430); assert.equal(new Set(t.told).size, 430); assert.deepEqual(t.place.left, []); assert.equal(t.runs.at(-1).outcome, 'ok');
  }
  // Answered: an unread one moves to the front of its list, where the last run has been.
  const box = mailbox(mail(430, T0)), t = tracker(); await t.run(box, T0); box.threads[300].at = T0 - 1;
  await t.run(box, T0 + 2 * DAY); await t.run(box, T0 + 3 * DAY); whole(t, box);
  assert.ok(t.place.left.every((w) => !('token' in w)));
});

test('more than one run can hold, and some of it deleted every day: cut shorter until it is all read', async () => {
  const box = mailbox(mail(1500, T0, 100)), t = tracker(); await t.run(box, T0);
  for (let d = 1; d <= 8; d += 1) {
    const gone = new Set((t.place.mark?.ids || [])); box.threads = box.threads.filter((x) => !gone.has(x.id));
    box.threads.push(...mail(3, T0 + d * DAY, 60, `e${d}_`)); await t.run(box, T0 + d * DAY);
  }
  assert.deepEqual(box.threads.filter((x) => !t.keys().includes(x.id)), []); assert.deepEqual(t.place.left, []);
});

test('a mailbox that goes down while the rest is read loses no place', async () => {
  const box = mailbox(mail(430, T0)), t = tracker();
  await t.run(box, T0);
  const was = structuredClone(t.place.left);
  const real = box.read; let n = 0;
  await t.run({ read: (q) => ((n += 1) === 1 ? real(q) : Promise.resolve({ ok: false, error: 'Gmail did not answer.' })) }, T0 + DAY);
  for (const w of was) assert.ok(t.place.left.some((x) => x.from === w.from && x.to === w.to && x.token === w.token));
  await t.run(box, T0 + 2 * DAY); await t.run(box, T0 + 3 * DAY);
  whole(t, box);
});

test('one stretch that cannot be read does not hold up the others', async () => {
  const box = mailbox([...mail(60, T0, 60, 'bad'), ...mail(60, T0 - DAY, 60, 'good')]), t = tracker();
  t.place = { of: W.stretchOf(t.spec.sources[0], t.spec.blocks[0], 'append').of, to: T0 + DAY, left: [{ from: T0 - 4000, to: T0 }, { from: T0 - DAY - 4000, to: T0 - DAY }] };
  const broken = { read: (q) => (q.args.query.includes(`before:${T0} `) ? Promise.resolve({ ok: false, error: 'That part is broken.' }) : box.read(q)) };
  await t.run(broken, T0 + 2 * DAY); await t.run(broken, T0 + 3 * DAY);
  assert.equal(t.rows.length, 60); assert.ok(t.keys().every((k) => k.startsWith('good')));
  await t.run(box, T0 + 4 * DAY); whole(t, box);
});

test('another mailbox: its own marks, every stretch owed, and its last two days', async () => {
  const one = mailbox(mail(430, T0)), t = tracker();
  await t.run(one, T0);
  const two = mailbox([...mail(430, T0, 60, 'two'), { id: 'new', at: T0 + 10 }]);
  t.spec.sources[0].connection_id = BOX2;
  for (let d = 1; d <= 4; d += 1) await t.run(two, T0 + 600 + d * DAY);
  assert.ok(two.asked.every((a) => a.box === BOX2 && !(a.pageToken || '').startsWith(BOX + '|')), 'no page mark of the old one is used');
  assert.ok(two.threads.every((x) => t.keys().includes(x.id)), 'nothing of the new mailbox is skipped');
  assert.equal(new Set(t.keys()).size, t.rows.length); assert.equal(new Set(t.told).size, t.told.length);
});

test('no access: nothing is read and the place stays', async () => {
  const box = mailbox(mail(3, T0)), t = tracker();
  await t.run(box, T0);
  const was = structuredClone(t.place);
  assert.equal(await H.runBuild({ db: t.db, build: t.build(), fetchImpl: async () => { throw new Error('read'); }, now: () => new Date(), clock: () => (T0 + DAY) * 1000 }), 'failed');
  assert.match(t.runs.at(-1).note, /No connected system called "Gmail"/);
  const asked = box.asked.length; t.ownerLive = false;
  assert.equal(await t.run(box, T0 + DAY), 'skipped');
  assert.equal(box.asked.length, asked); assert.deepEqual(t.place, was);
});

test('where it stopped cannot be read: nothing is guessed', async () => {
  const box = mailbox(mail(3, T0)), t = tracker();
  t.readError = { message: 'no such table' };
  assert.equal(await t.run(box, T0), 'failed');
  assert.match(t.runs[0].note, /Where the last run stopped could not be read/); assert.equal(box.asked.length, 0);
});

const full = (n) => Array.from({ length: n }, (_, i) => ({ _key: 'old' + i, _source: 'C1', Subject: 'Kept ' + i, Status: i === n - 1 ? 'Open' : 'Done', Bill: i === n - 1 ? 'INV-7' : '', _links: i === n - 1 ? { bill: 'abc' } : undefined }));
test('a full tracker of 2,000 drops nothing, says so, and goes on when there is room', async () => {
  const rows = JSON.parse(JSON.stringify(full(2000))), box = mailbox(mail(70, T0)), t = tracker({ rows });
  assert.equal(await t.run(box, T0), 'partial');
  assert.match(t.runs[0].note, /^Nothing new\. Full: 70 not added\. Remove rows you are done with to go on\./);
  assert.deepEqual(t.rows, rows, 'the oldest open, linked row and every decision stay');
  assert.deepEqual(t.told, []);
  // Again, a day on: still nothing counted as new, still all owed.
  await t.run(box, T0 + DAY); assert.equal(t.runs.at(-1).added, 0); assert.deepEqual(t.rows, rows);
  // Room for 55 rows, then for the rest.
  const clear = (n) => { let k = n; t.rows = t.rows.filter((r) => !(r.Status === 'Done' && k-- > 0)); t.version += 1; };
  clear(55); await t.run(box, T0 + 5 * DAY);
  assert.equal(t.rows.length, 2000); assert.match(t.runs.at(-1).note, /Added 55 new\. Full: 15 not added/);
  clear(40); assert.equal(await t.run(box, T0 + 6 * DAY), 'ok');
  assert.ok(box.threads.every((x) => t.keys().includes(x.id))); assert.equal(new Set(t.told).size, t.told.length);
  const kept = t.rows.find((r) => r._key === 'old1999'); assert.deepEqual([kept.Status, kept.Bill, kept._links], ['Open', 'INV-7', { bill: 'abc' }]);
});

test('full by size before it is full by rows', async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ _key: 'old' + i, _source: 'C1', Subject: 'x'.repeat(770), Status: 'Open' }));
  const src = Array.from({ length: 60 }, (_, i) => ({ _key: 'k' + i, _source: 'C1', Subject: 'y'.repeat(790) }));
  const out = C.mergeRows(rows, src, [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Status', type: 'choice' }], 'append');
  assert.ok(out.held > 0 && out.added > 0 && out.held + out.added === 60);
  assert.equal(out.rows.length, 1000 + out.added); assert.ok(JSON.stringify(out.rows).length <= 850000);
});

test('time runs out: what was read is kept, and the rest is next', async () => {
  const box = mailbox(mail(180, T0)), t = tracker(); let ms = T0 * 1000;
  const slow = { read: async (q) => { ms += 25000; return box.read(q); } };
  assert.equal(await H.runBuild({ db: t.db, build: t.build(), read: slow.read, clock: () => ms }), 'partial');
  assert.equal(t.rows.length, 100);
  await t.run(box, T0 + DAY); whole(t, box);
});

test('only a list of recent mail is read this way', () => {
  const g = { key: 'id' }, s = (query, over = {}) => ({ id: 'C1', kind: 'app', connection: 'Gmail', tool: 't', pages: 4, arguments: { query }, ...over });
  for (const q of [QUERY, 'invoice newer_than:2d', '(subject:a OR subject:b) newer_than:7d', '"a OR b" newer_than:1m']) assert.ok(W.stretchOf(s(q), g, 'append'), q);
  assert.equal(W.stretchOf(s('x newer_than:2d'), g, 'append').args({ from: 5, to: 9 }, 'p').query, 'x after:5 before:9');
  for (const q of ['invoice', 'a OR newer_than:2d', '{a newer_than:2d}', '(a newer_than:2d)', '-newer_than:2d', '"see newer_than:2d now"', 'newer_than:2d after:2027/01/01', 'newer_than:2d newer_than:3d', 'newer_than:0d', '{a newer_than:2d']) assert.equal(W.stretchOf(s(q), g, 'append'), null, q);
  assert.equal(W.stretchOf(s('newer_than:2d'), g, 'refresh'), null); assert.equal(W.stretchOf(s('newer_than:2d'), {}, 'append'), null); assert.equal(W.stretchOf(s('newer_than:2d', { pages: 1 }), g, 'append'), null);
});

test('a place that cannot be understood is not half used, and a long list of stretches stays short', async () => {
  assert.equal(W.cleanPlace({ of: 'x', to: 5, left: [{ from: 9, to: 3 }] }), null);
  const left = Array.from({ length: 40 }, (_, i) => ({ from: 1000 + i * 100, to: 1100 + i * 100 }));
  const got = await W.readOn({ stretch: { of: 'x', days: 2, pages: 2, args: (w) => w }, saved: { of: 'x', to: T0, left }, now: T0 + 50, readPage: async () => ({ rows: [], next: 'more' }) });
  const next = got.place(() => true);
  assert.equal(next.left.length, W.LEFT_MAX);
  for (const w of left) assert.ok(next.left.some((x) => x.from <= w.from && x.to >= w.to), 'every second still owed');
});

/* ------------------------------------------------ one bad email among others */
const daily = (days, n = 3) => Array.from({ length: days * n }, (_, i) => ({ id: 'd' + i, at: T0 - 1000 + Math.floor(i / n) * DAY - (i % n) * 60 }));
test('an email with no subject, three a day for 30 days: it is in with a blank, said once, and holds up nothing', async () => {
  const box = mailbox(daily(30)), t = tracker(); box.threads[7].raw = { id: 'd7' };
  for (let d = 0; d < 30; d += 1) await t.run({ read: (q) => box.read(q) }, T0 + d * DAY);
  whole(t, box);
  assert.deepEqual(t.runs.map((r) => r.outcome), t.runs.map((_, d) => (d === 2 ? 'partial' : 'ok')));
  assert.equal(t.runs[2].note, 'Added 3 new. 1 came with something missing, left blank.');
  const row = t.rows.find((r) => r._key === 'd7'); assert.equal(row.Subject ?? '', ''); assert.equal(row.Status, 'Open');
});

test('an entry with no id, or no email at all: a row says it could not be read, once, and nothing waits for it', async () => {
  for (const [raw, words] of [[{ subject: 'Invoice 9' }, 'Invoice 9'], [{ id: '', from: 'x' }, 'Could not be read'], [null, 'Could not be read'], ['odd', 'Could not be read']]) {
    const box = mailbox(daily(6)), t = tracker(); box.threads[4].raw = raw;
    // Something to read in full: never asked for a row that has no id.
    t.spec.blocks[0].detail = { tool: 'get_thread', argument: 'threadId', text: 'body' };
    for (let d = 0; d < 6; d += 1) await t.run(box, T0 + d * DAY);
    const bad = t.rows.filter((r) => String(r._key).startsWith('unread:'));
    assert.equal(bad.length, 1); assert.equal(bad[0].Subject, words); assert.equal('_due' in bad[0] || '_full' in bad[0], false); assert.ok(t.rows.some((r) => r._full === 'x'));
    assert.equal(t.rows.length, 18); assert.ok(box.threads.every((x) => x.id === 'd4' || t.keys().includes(x.id)));
    assert.equal(t.runs[1].outcome, 'partial'); assert.match(t.runs[1].note, /1 could not be read, marked in its row\./);
    assert.ok(t.runs.slice(2).every((r) => r.outcome === 'ok')); assert.equal(new Set(t.told).size, t.told.length);
  }
});

test('a whole page that changed shape is still refused, and is read once it is right', async () => {
  const box = mailbox(mail(8, T0)), t = tracker(), right = box.read;
  for (const wrong of [(x) => ({ id: x.id, title: x.subject }), (x) => ({ subject: x.subject })]) {
    assert.equal(await t.run({ read: async (q) => { const r = await right(q); if (r.structured.threads) r.structured.threads = r.structured.threads.map(wrong); return r; } }, T0), 'failed');
    assert.match(t.runs.at(-1).note, /did not return the expected grid fields/); assert.equal(t.rows.length, 0); assert.equal(t.place.to, T0 - 2 * DAY + W.OVERLAP);
  }
  await t.run(box, T0 + DAY); whole(t, box);
});

test('an email its mailbox cannot list at all ends up alone: the others are read, and it is still said', async () => {
  const box = mailbox(daily(30)), t = tracker(), poison = box.threads[7];
  const read = async (q) => { const m = /after:(\d+) before:(\d+)/.exec(q.args?.query || ''); return m && poison.at >= +m[1] && poison.at < +m[2] ? { ok: false, error: 'Internal error.' } : box.read(q); };
  for (let d = 0; d < 30; d += 1) await t.run({ read }, T0 + d * DAY);
  assert.deepEqual(box.threads.filter((x) => !t.keys().includes(x.id)).map((x) => x.id), ['d7']);
  assert.equal(t.runs.at(-1).outcome, 'partial'); assert.match(t.runs.at(-1).note, /Stopped early: Internal error\./);
  assert.ok(t.place.left.every((w) => w.to - w.from === 1)); assert.ok(t.place.left.some((w) => w.from <= poison.at && w.to > poison.at));
  await t.run(box, T0 + 30 * DAY); await t.run(box, T0 + 31 * DAY); whole(t, box);
});

/* ------------------------------ the same connection, signed in to another account */
test('another account under the same connection: its recent days and every stretch owed are read', async () => {
  for (const old of [1, 430, 0]) {
    const one = mailbox(mail(old, T0)), t = tracker(); await t.run(one, T0);
    const two = mailbox([1, 20, 40].map((h) => ({ id: 'two' + h, at: T0 + DAY - h * 3600 })));
    const owed = mail(60, T0 - 15 * 3600, 60, 'owed'); if (old === 430) two.threads.push(...owed);
    const marks = new Set(t.place.left.map((w) => w.token));
    await t.run(two, T0 + DAY); await t.run(two, T0 + 2 * DAY);
    assert.ok(two.threads.every((x) => t.keys().includes(x.id)), `all of it, after ${old}`);
    assert.ok(two.asked.every((a) => !a.pageToken || !marks.has(a.pageToken)), 'no page mark of the old account is used');
    assert.equal(new Set(t.keys()).size, t.rows.length); assert.equal(new Set(t.told).size, t.told.length);
  }
});

test('the same account signed in again changes nothing, and one page a run is what it costs to know', async () => {
  const box = mailbox(daily(5)), t = tracker();
  for (let d = 0; d < 5; d += 1) await t.run(box, T0 + d * DAY);
  whole(t, box); assert.equal(box.asked.length, 1 + 4 * 2);
  const froms = box.asked.map((a) => Number(/after:(\d+)/.exec(a.query)[1])); assert.equal(froms.at(-1), T0 + 3 * DAY - W.OVERLAP);
  // A quiet day keeps what it knows it by; asking for it may fail, and the run goes on.
  await t.run(box, T0 + 5 * DAY); const mark = t.place.mark; assert.ok(mark.ids.length);
  box.failAt = box.asked.length + 1;
  assert.equal(await t.run(box, T0 + 6 * DAY), 'ok'); assert.deepEqual(t.place.mark, mark); whole(t, box);
});
