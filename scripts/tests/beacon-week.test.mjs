// The played working week (scripts/beacon-bank/week.mjs + week-run.mjs): what
// its browser may reach, whose records it clears, and how it is started. No
// database, no network, no model. The live run is beacon-week.yml, by hand.
//
//   node --test scripts/tests/beacon-week.test.mjs
//   BEACON_WEEK_MUTATION=<name> node scripts/tests/beacon-week.test.mjs   (must fail)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const BANK = join(ROOT, 'scripts/beacon-bank');
const mutation = process.env.BEACON_WEEK_MUTATION || '';
const MUTATIONS = {
  anyfunction: ["  if (name !== 'silo-action-run' || !body || typeof body !== 'object') return false;", ''],
  carryany: ['return !body.mode && allowRun.has(body.action_id);', 'return true;'],
  anymode: ["typeof body.mode === 'string' && body.mode.startsWith('draft')", 'true'],
  clearall: [".delete().eq('company_entity_id', company).in('created_by', users).in('id', ids)", ".delete().eq('company_entity_id', company).in('id', ids)"],
  clearanywhere: [".delete().eq('company_entity_id', company)", '.delete()'],
  clearunlisted: [".in('id', ids);", ';'],
  halfreset: ['  if (Object.keys(await owned(admin, company, users, tables)).length) throw', '  if (false) throw'],
  resetalways: ['  if (!reset) throw', '  if (false) throw'],
  anybuild: ["  if (added.length) return { ok: false, why: 'made_another' };\n", ''],
  anyversion: ["last.version !== now.version", 'false'],
  anyopened: ["last.id !== saved", 'false'],
  pressdelete: ['|submit)', '|submit|delete)'],
  pressapproval: ["=== 'payment_approve'", "=== 'never'"],
  presstrusted: ['r.ok && !moved.length', 'false'],
  anyrecord: ['ids.every((id) => ours.has(id))', 'true'],
  unreadsafe: ['    if (error) return false;', ''],
  anyrpc: ['if (!REVIEW_SAVES.has(rpc) || ', 'if ('],
  anymoney: ["NEVER.test(String(j.p_capability || ''))", 'false'],
  anytable: ["table === 'payment_requests' && method === 'POST'", 'true'],
  samecontent: ['same(was.spec, now.spec)', 'false'],
  anycontent: ['billsDue && ', 'false && '],
  anysource: ["/\\bpayment_requests(_v)?\\b/i.test(q) && ", ''],
  anystate: ["return method === 'PATCH' && id.length === 1 && ", 'return true || '],
  anyupsert: ['!/resolution=/.test(prefer) && ', ''],
  anychat: ['if (users.includes(r.created_by)) ours', 'ours'],
  lookwrites: ["writeTargets(method, url, body) === true", 'true', 'look.mjs'],
  lookcalls: ["  if (path.startsWith('/functions/v1/')) return false;\n", '', 'look.mjs'],
  lookuploads: ["(method === 'POST' && path.startsWith('/storage/v1/object/sign/'))", "method === 'POST'", 'look.mjs'],
  lookloads: ['|:\\/\\//i.test(css)', '/i.test("")', 'look.mjs'],
  lookcomments: ['i.test(css)) throw', "i.test(css.replace(/\\/\\*[\\s\\S]*?\\*\\//g, ''))) throw", 'look.mjs'],
  lookanywhere: ["|| origins.has(new URL(url).origin)", '|| true', 'look.mjs'],
  lookdepartment: ['if (who[0].department !== PEOPLE.finance.department) throw', 'if (false) throw', 'look.mjs'],
  lookoutsider: ['if (!member.length) throw', 'if (false) throw', 'look.mjs'],
  lookneveropened: ["was.absent && now.absent ? [] : ['did not open']", '[]', 'look.mjs'],
  lookunsettled: ['if (!was.settled || !now.settled)', 'if (false)', 'look.mjs'],
  lookanyfilter: ['includes(String(r[k])) : false', 'includes(String(r[k])) : true', 'look.mjs'],
  lookcovers: ['|| got.length) return null', ') return null', 'look.mjs'],
  lookgap: ['if (problems || notChecked.length)', 'if (problems)', 'look.mjs'],
  lookdeaf: ["${c.deaf ? ' (cannot be pressed)' : ''}", '', 'look.mjs'],
  looknarrow: [' || (c.w < 44 && c.w < p.w)', '', 'look.mjs'],
  looklost: ["if (a.join('\\n') !== b.join('\\n'))", 'if (false)', 'look.mjs'],
  looksmaller: ['(c.h < 44 && c.h < p.h)', 'false', 'look.mjs'],
  lookasks: ['if (!asked.has(r)) out', 'if (false) out', 'look.mjs'],
  lookfaint: ['<= f.ratio)) out', '<= f.ratio) && false) out', 'look.mjs'],
  lookunguarded: ['  await guard(admin, args.company);\n', '', 'look.mjs'],
  livefillany: [" && ['fill', 'brief'].includes(body.mode) && !body.action_id", '', 'live.mjs'],
  livecalls: ['if (!mayCallLive(r.url(), body))', 'if (false)', 'live.mjs'],
  liveunguarded: ['  await guard(admin, args.company);\n', '', 'live.mjs'],
  livefiles: ["if (!/^[a-z][a-z-]{0,40}$/.test(a.play)) throw", 'if (false) throw', 'live.mjs'],
  livehalfpaid: ["h.status === 'settled' && ", '', 'live.mjs'],
  livewrites: ["(rpc && READS.has(rpc)) || (table && OWN_STATE.has(table)) ? writeTargets(method, url, body, self, prefer) : false", 'writeTargets(method, url, body, self, prefer)', 'live.mjs'],
  liveweek: ['const targets = writeTargetsLive(', 'const targets = writeTargets(', 'live.mjs'],
  liveelsewhere: ['of.length !== 1 || ', '', 'live.mjs'],
  liveresets: ["await person(admin, args.company, script.who", "await roleUser(admin, args.company, script.who", 'live.mjs'],
  livelate: ["  const second = await person(", "  await startClean(admin, args.company, [me.id], args.reset, script.makes || OWNED);\n  const second = await person(", 'live.mjs'],
  livekeptonly: ['right && there[i][1]', 'right', 'live/ask-about.mjs'],
  livegives: ['users.includes(body?.p_to) && ', '', 'live/findings.mjs'],
  livetaskany: ['body?.is_private === true && ', '', 'live/briefs.mjs'],
  livetaskid: ["!('id' in body) && ", '', 'live/briefs.mjs'],
  liveupsert: [" || /resolution=/.test(prefer)", '', 'live.mjs'],
  livewords: ['if (!mine.length || mine.length !== l.rows.length) return', 'if (false) return', 'live/briefs.mjs'],
  liveanybill: [' && ours.includes(body.p_key)', '', 'live/findings.mjs'],
  liveplaces: ['Object.values(a).every(Boolean) && flat(a) === flat(b)', 'true', 'live/arrange.mjs'],
  livefailedread: ['!theirs.error && Array.isArray(theirs.data) && theirs.data.length === 0', '!(theirs.data || []).length', 'live/tracker-views.mjs'],
  livechoice: [" && body?.p_area === 'purchasing' && body.p_stance === 'first'", '', 'live/workflows.mjs'],
  livewide: ['OWNED.filter((x) => tables.includes(x))', 'OWNED'],
  livetwice: ['holds.length === ids.length && ', '', 'live.mjs'],
  raiseany: ["  if (!script.raises || method !== 'POST') return false;", "  if (method !== 'POST') return false;", 'live.mjs'],
  raiseother: [' || row.created_by !== user', '', 'live.mjs'],
  raiseelsewhere: ['row.company_entity_id !== company || ', '', 'live.mjs'],
  raiseapproved: ["row.workflow_status === 'new' && ", '', 'live.mjs'],
  raisereal: [" && /^WEEK-\\d+$/.test(row.invoice_number || '')", '', 'live.mjs'],
  raiseover: ["headers['x-upsert'] !== 'true' && ", '', 'live.mjs'],
  raisefolder: ["return headers['x-upsert'] !== 'true' && (await bills(admin, company, user)).includes(folder);", "return headers['x-upsert'] !== 'true';", 'live.mjs'],
  raisefile: ['return (await bills(admin, company, user)).includes(row.payment_request_id);', 'return true;', 'live.mjs'],
  raisekept: ['    if (!empty) kept.push(id);', '', 'live.mjs'],
  raisepage: ['if (!data.length) { empty = true; break; }', 'if (data.length < 101) empty = true;', 'live.mjs'],
  raiseorphan: ['  if (kept.length) rows.payment_requests =', '  if (false) rows.payment_requests =', 'live.mjs'],
  raisereset: ["if (script.raises && args.reset && (await dropFiles(", "if (script.raises && args.reset && !(await dropFiles(", 'live.mjs'],
  phoneany: ['return said === undefined ? route.fallback() : ', 'return ', 'live/phone.mjs'],
  phoneother: ['ours = body?.p_id === f.id', 'ours = true', 'live/phone.mjs'],
  noguard: ['  await guard(admin, args.company);\n', ''],
};
assert.ok(!mutation || MUTATIONS[mutation], `Unknown mutation ${mutation}`);

const dir = join(mkdtempSync(join(tmpdir(), 'beacon-week-')), 'scripts/beacon-bank');
mkdirSync(join(dir, 'live'), { recursive: true });
for (const f of ['scenarios.mjs', 'score.mjs', 'run.mjs', 'week.mjs', 'week-run.mjs', 'look.mjs', 'live.mjs', 'live/ask-about.mjs', 'live/tracker-views.mjs', 'live/findings.mjs', 'live/email-links.mjs', 'live/arrange.mjs', 'live/invoice-steps.mjs', 'live/reply-bell.mjs', 'live/briefs.mjs', 'live/workflows.mjs', 'live/phone.mjs']) copyFileSync(join(BANK, f), join(dir, f));
writeFileSync(join(dir, 'run.mjs'), readFileSync(join(dir, 'run.mjs'), 'utf8')
  .replace("'../../supabase/", `'${pathToFileURL(ROOT).href}/supabase/`));
writeFileSync(join(dir, 'live/tracker-views.mjs'), readFileSync(join(dir, 'live/tracker-views.mjs'), 'utf8').replaceAll("'../../../supabase/", `'${pathToFileURL(ROOT).href}/supabase/`));
writeFileSync(join(dir, 'live/phone.mjs'), readFileSync(join(dir, 'live/phone.mjs'), 'utf8').replaceAll("'../../../v2/", `'${ROOT.replace(/\/$/, '')}/v2/`));
if (mutation) {
  const [from, to, file = 'week-run.mjs'] = MUTATIONS[mutation];
  const p = join(dir, file); const src = readFileSync(p, 'utf8');
  assert.ok(src.includes(from), `mutation ${mutation} no longer matches`);
  writeFileSync(p, src.replace(from, to));
}
const W = await import(pathToFileURL(join(dir, 'week-run.mjs')).href);
const V = await import(pathToFileURL(join(dir, 'live.mjs')).href);
const L = await import(pathToFileURL(join(dir, 'look.mjs')).href);
const { WEEK, PEOPLE, pick, textOf } = await import(pathToFileURL(join(dir, 'week.mjs')).href);
const { fill } = await import(pathToFileURL(join(dir, 'scenarios.mjs')).href);
const runner = readFileSync(join(dir, 'week-run.mjs'), 'utf8');

const fn = (name) => `https://x.supabase.co/functions/v1/${name}`;

test('the browser can ask and prepare, and nothing else leaves it', () => {
  assert.equal(W.mayCall(fn('silo-chat'), { question: 'hi' }), true);
  assert.equal(W.mayCall(fn('silo-action-run'), { mode: 'draft' }), true);
  assert.equal(W.mayCall('https://x.supabase.co/rest/v1/tasks', null), true, 'its own reads and saves are the database\'s to judge');
  for (const name of ['stripe-invoice', 'send-email', 'shopify-sync', 'silo-chat-prompt-warm']) assert.equal(W.mayCall(fn(name), { mode: 'draft' }), false, name);
  assert.equal(W.mayCall(fn('silo-action-run'), { mode: 'call' }), false, 'a connected app');
  assert.equal(W.mayCall(fn('silo-action-run'), {}), false);
  assert.equal(W.mayCall(fn('silo-action-run'), null), false);
});

test('a card is carried out only when the step says so, and only that card', () => {
  assert.equal(W.mayCall(fn('silo-action-run'), { action_id: 'a' }), false);
  assert.equal(W.mayCall(fn('silo-action-run'), { action_id: 'a' }, new Set(['b'])), false);
  assert.equal(W.mayCall(fn('silo-action-run'), { action_id: 'a' }, new Set(['a'])), true);
  assert.match(runner, /step\.run \? new Set\(\[\.\.\.cards\]\.filter\(\(\[, cap\]\) => cap === 'create_silo_task'\)/);
});

/** `has` = { table: [ids] } the two users already own; records every delete. */
function fakeAdmin(has = {}, refuse = null, late = {}) {
  const deleted = [];
  return { deleted, from: (table) => {
    const q = { table, eq: {}, in: {} };
    const chain = (end) => { const c = { eq: (k, v) => { q.eq[k] = v; return c; }, in: (k, v) => { q.in[k] = v; return c; }, limit: () => c, then: (ok) => ok(end()) }; return c; };
    return { select: () => chain(() => ({ data: (has[table] || []).map((id) => ({ id })), error: null })),
      delete: () => { deleted.push(q); return chain(() => {
        if (table === refuse) return { error: { code: '23503' } };
        has[table] = (has[table] || []).filter((id) => !(q.in.id || []).includes(id)).concat(late[table] || []);
        return { error: null }; }); } };
  } };
}

test('it deletes only the listed rows, its own users\', in this workspace', async () => {
  const admin = fakeAdmin({ silo_builds: ['b1'], ad_ideas: ['i1', 'i2'] }, 'ad_ideas');
  const left = await W.clear(admin, 'co', ['u1', 'u2'], await W.owned(admin, 'co', ['u1', 'u2']));
  assert.deepEqual(admin.deleted.map((q) => [q.table, q.in.id]), [['silo_builds', ['b1']], ['ad_ideas', ['i1', 'i2']]]);
  for (const q of admin.deleted) { assert.equal(q.eq.company_entity_id, 'co'); assert.deepEqual(q.in.created_by, ['u1', 'u2']); }
  assert.deepEqual(left, ['ad_ideas: 23503'], 'what could not be cleared is said');
});

test('the booking it adds is the finance user\'s, and is cleared with the rest', async () => {
  const b = W.weekBooking('2026-12-25');
  assert.equal(b.booking_ref, W.weekValues.booking); assert.equal(b.eta, '2027-01-04');
  assert.match(runner, /weekBooking\(nextFriday\(\)\), company_entity_id: args\.company, created_by: people\.finance\.id/);
  const admin = fakeAdmin({ shipment_bookings: ['k1'] });
  assert.deepEqual(await W.owned(admin, 'co', ['u1']), { shipment_bookings: ['k1'] });
});

test('records kept from an earlier run stop the next one; only --reset deletes them', async () => {
  const kept = fakeAdmin({ silo_builds: ['b1'] });
  await assert.rejects(W.startClean(kept, 'co', ['u1'], false), /still have 1 silo_builds/);
  assert.equal(kept.deleted.length, 0);
  await W.startClean(kept, 'co', ['u1'], true);
  assert.deepEqual(kept.deleted.map((q) => q.in.id), [['b1']]);
  await W.startClean(fakeAdmin(), 'co', ['u1'], false);
  // More rows than one list holds: the reset must not pass for complete.
  await assert.rejects(W.startClean(fakeAdmin({ silo_builds: ['b1'] }, null, { silo_builds: ['b1001'] }), 'co', ['u1'], true), /still have records/);
});

test('a save is judged by the builds kept: one build, changed in place', () => {
  const b = (id, version, days = version) => ({ id, version, spec: { sources: [{ sql: `d <= today + ${days}` }] } });
  assert.deepEqual(W.keptBuild([], [b('a', 1)]), { ok: true, id: 'a' });
  assert.equal(W.keptBuild([], [b('a', 1), b('b', 1)]).ok, false);
  assert.equal(W.keptBuild([], []).ok, false);
  assert.equal(W.keptBuild([b('a', 1), b('z', 3)], [b('a', 2), b('z', 3)], 'a').ok, true);
  assert.equal(W.keptBuild([b('a', 1)], [b('a', 2), b('b', 1)], 'a').why, 'made_another');
  assert.equal(W.keptBuild([b('a', 1)], [b('a', 1)], 'a').why, 'not_changed');
  assert.equal(W.keptBuild([b('a', 1, 7)], [b('a', 2, 7)], 'a').why, 'same_content', 'a new version of the same thing kept nothing');
});

test('a reopen must read the saved build, its newest version and the change asked for', () => {
  const at = (version, days, id = 'a') => ({ id, version, spec: { sources: [{ sql: `select 1 from payment_requests_v where due_date <= today + ${days}`, id: 'R1' }] } });
  const now = [at(3, 14)];
  const open = (o) => W.reopenedBuild(now, now, 'a', o, 14);
  assert.equal(open([at(3, 14)]).ok, true);
  assert.equal(open([{ ...at(3, 14), spec: { sources: [{ id: 'R1', sql: 'select 1 from payment_requests_v where due_date <= today + 14' }] } }]).ok, true, 'key order is not content');
  assert.equal(open([at(3, 14, 'b')]).why, 'opened_another');
  assert.equal(open([]).why, 'opened_another');
  assert.equal(open([at(2, 14)]).why, 'opened_an_older_version');
  assert.equal(open([at(3, 7)]).why, 'opened_other_content');
  assert.equal(W.reopenedBuild([at(3, 7)], [at(3, 7)], 'a', [at(3, 7)], 14).why, 'bills_look_ahead:7', 'the version moved, the window did not');
  const mixed = { ...at(3, 7) }; mixed.spec = { sources: [...mixed.spec.sources, { id: 'R2', sql: 'select due_date from card_transactions where d <= today + 14 limit 14' }] };
  assert.equal(W.reopenedBuild([mixed], [mixed], 'a', [mixed], 14).why, 'bills_look_ahead:7', 'a 14 in another source is not the bills');
  const w = (...sql) => W.billWindows({ sources: sql.map((q) => ({ sql: `select * from payment_requests where due_date ${q}` })) });
  assert.deepEqual([w("<= current_date + interval '14 days'"), w('<= t + make_interval(days => 14)'), w('<= t + 7', '<= t + 14'), w('is not null limit 14')], [[14], [14], [7, 14], []]);
  assert.equal(W.reopenedBuild(now, [at(4, 14)], 'a', [at(4, 14)]).why, 'reopening_changed_it');
  const bills = WEEK.find((c) => c.id === 'fin-wed-build').steps;
  assert.ok(bills.at(-1).reopen && bills.at(-1).billsDue === 14 && bills.at(-2).save, 'the last save is reopened and read');
});

test('a review is saved with its own save, never a lookup, a delete or an approval', () => {
  assert.equal(W.saveButton(['Find record', 'Propose clearing this value', 'Approve and save']), 2);
  assert.equal(W.saveButton(['Find', 'Change amount due to 480']), 1);
  for (const t of ['Delete BANK idea', 'Approve', 'Pay', 'Find', 'Open page', 'Back to previous work']) assert.equal(W.saveButton([t]), -1, t);
  assert.match(runner, /=== 'payment_approve'\) return \{ ok: false/);
  assert.match(runner, /step\.press && r\.ok && !moved\.length\) r = \{ ok: false/, 'a press that saved nothing is a miss');
});

test('a database write leaves only as page state, or as a review save naming records', () => {
  const at = (p) => 'https://x.supabase.co/rest/v1/' + p;
  const id = '11111111-1111-4111-8111-111111111111'; const me = '22222222-2222-4222-8222-222222222222'; const request = '33333333-3333-4333-8333-333333333333';
  const call = (rpc, body) => W.writeTargets('POST', at('rpc/' + rpc), JSON.stringify(body), [me]);
  assert.equal(W.writeTargets('GET', at('payment_requests?id=eq.' + id), null), true);
  assert.equal(call('chat_run_readonly_query', { q: id }), true);
  assert.deepEqual(W.writeTargets('PATCH', at('silo_builds?id=eq.' + id + '&version=eq.2'), '{}'), [id], 'a saved board is checked like any record');
  assert.equal(W.writeTargets('POST', at('beacon_chats?select=id'), '{}', [], 'return=representation'), true);
  assert.deepEqual(call('beacon_call', { p_capability: 'edit_payment_request', p_args: { id: id.toUpperCase(), by: me }, p_request: request }), [id], 'what it names, less the request and the person');
  assert.deepEqual(call('beacon_create_record', { p_capability: 'create_ad_idea', p_values: { title: 't' }, p_request: request }), []);
  assert.deepEqual(W.writeTargets('POST', at('payment_requests'), JSON.stringify({ id: request, workflow_status: 'new' })), []);
  const never = [
    call('beacon_save_record', { p_mode: 'edit', p_values: {} }), // names no record
    call('beacon_save_record', { p_mode: 'delete', p_id: id }),
    call('beacon_call', { p_capability: 'approve_payment_request', p_args: { id } }),
    call('beacon_call', { p_capability: 'mark_bill_paid', p_args: { id } }),
    call('beacon_approve_payment_request', { p_id: id }), call('something_new', { p_id: id }), call('beacon_edge_request', { p_id: id }),
    W.writeTargets('PATCH', at('payment_requests?id=eq.' + id), '{}'), W.writeTargets('PATCH', at('payment_requests'), '{"workflow_status":"new"}'),
    W.writeTargets('POST', at('payment_requests'), JSON.stringify({ workflow_status: 'approved' })),
    W.writeTargets('DELETE', at('launch_tasks?id=eq.' + id), null), W.writeTargets('POST', at('rpc/beacon_call'), 'not json'),
    W.writeTargets('DELETE', at('silo_builds?id=eq.' + id), null), W.writeTargets('PATCH', at('silo_builds?title=eq.x'), '{}'), W.writeTargets('PATCH', at('silo_builds?id=in.(' + id + ')'), '{}'),
    W.writeTargets('POST', at('silo_builds'), '{}', [], 'resolution=merge-duplicates'), W.writeTargets('POST', at('silo_builds?on_conflict=id'), '{}'),
  ];
  never.forEach((v, i) => assert.equal(v, false, `case ${i}`));
});

test('every record a save names must be read back as the test\'s own', async () => {
  const admin = (rows, broken) => ({ from: (t) => { const c = { select: () => c, eq: () => c, in: (_k, ids) => Promise.resolve(t === broken ? { data: null, error: { code: '57014' } } : { data: (rows[t] || []).filter((r) => ids.includes(r.id)), error: null }) }; return c; } });
  const rows = { payment_requests: [{ id: 'real', created_by: 'x', vendor_name: 'Bankers Co' }, { id: 'mine', created_by: 'u1' }], launch_calendar: [{ id: 'seed', created_by: null, title: 'BANK Test Launch' }],
    silo_builds: [{ id: 'board', created_by: 'u1' }, { id: 'theirs', created_by: 'x', title: 'BANK board' }] };
  const ask = (ids, broken) => W.allOurs(admin(rows, broken), 'co', ['u1'], ids);
  assert.equal(await ask(['mine', 'seed']), true);
  assert.equal(await ask(['mine', 'real']), false);
  assert.equal(await ask(['board']), true);
  assert.equal(await ask(['theirs']), false, 'another person\'s board, whatever it is called');
  assert.equal(await ask(['nowhere']), false, 'not found is not ours');
  assert.equal(await ask(['mine'], 'launch_calendar'), false, 'a failed read is a no');
  assert.equal(await ask(['mine', 'board'], 'beacon_catalog_po_requests'), true, 'that table has no id column, so its read always fails');
  assert.equal(await ask([]), true, 'a new record names none');
  assert.match(runner, /writeTargets\(r\.method\(\)[\s\S]{0,200}allOurs\(admin[\s\S]{0,60}\.catch\(\(\) => false\)/);
});

test('the workspace is checked before anyone is signed in or anything is written', () => {
  const main = runner.slice(runner.indexOf('async function main()'), runner.indexOf('async function play('));
  const at = main.indexOf('await guard(admin, args.company);');
  assert.ok(at > 0);
  for (const later of ['roleUser(', 'startClean(', 'clear(', 'seed(', 'chromium.launch']) assert.ok(main.indexOf(later) > at, later);
  assert.doesNotMatch(runner, /549324ed|3bd934c9/, 'no workspace id in code');
});

test('both people have ordinary access, and every word is filled', () => {
  for (const p of Object.values(PEOPLE)) assert.notEqual(p.membership, 'owner_admin');
  assert.equal(new Set(WEEK.map((c) => c.id)).size, WEEK.length);
  const values = { vendor: 'v', friday: 'f', launch: 'x', promo: 'p', shipmentTracking: 's', ...W.weekValues };
  for (const c of WEEK) {
    assert.ok(PEOPLE[c.who], c.id);
    for (const s of c.steps) {
      const t = textOf(s);
      if (t) assert.doesNotMatch(fill(t, values), /[{}]/, `${c.id}: ${t}`);
      else assert.ok(s.press || s.save || s.reopen, c.id);
    }
  }
  assert.ok(pick(['fin-']).every((c) => c.who === 'finance') && pick(['fin-']).length < WEEK.length);
});

test('arguments are checked', () => {
  const co = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(W.parseArgs(['--company', co, '--email-domain', 'example.com', '--only', 'fin-, mkt-mon']).only, ['fin-', 'mkt-mon']);
  const r = W.parseArgs(['--reset', '--company', co, '--email-domain', 'example.com']);
  assert.ok(r.reset && r.company === co && !W.parseArgs(['--company', co, '--email-domain', 'e.com']).reset);
  assert.throws(() => W.parseArgs(['--email-domain', 'example.com']), /--company/);
  assert.throws(() => W.parseArgs(['--company', co]), /--email-domain/);
  assert.throws(() => W.parseArgs(['--company', co, '--nope', '1']), /unknown/);
});

test('it runs by hand only, never beside the bank, and uploads only what is encrypted', () => {
  const wf = readFileSync(join(ROOT, '.github/workflows/beacon-week.yml'), 'utf8');
  const bank = readFileSync(join(ROOT, '.github/workflows/beacon-bank.yml'), 'utf8');
  assert.match(wf, /workflow_dispatch:/);
  assert.doesNotMatch(wf, /^\s*(schedule|push|pull_request):/m);
  const group = /^concurrency:\n  group: (\S+)\n  cancel-in-progress: false$/m;
  assert.equal(wf.match(group)?.[1], 'beacon-bank');
  assert.equal(bank.match(group)?.[1], 'beacon-bank');
  assert.deepEqual([...wf.matchAll(/^\s+path: (.+)$/gm)].map((m) => m[1]), ['week.enc']);
  assert.match(wf, /openssl smime -encrypt/);
  assert.ok(wf.indexOf('openssl x509') < wf.indexOf('week-run.mjs "'), 'an unreadable certificate stops it before anything is asked');
});

test('the task card a quick answer carries is known, as a slow one is, so its own save is let through', () => {
  const card = { id: 'a1', capability: 'create_silo_task' };
  for (const body of [{ answer: 'x', proposed_actions: [card] }, [{ response: { proposed_actions: [card] } }], { ok: true, action: card }])
    assert.deepEqual(W.cardsIn(body), [['a1', 'create_silo_task']], JSON.stringify(body));
  assert.deepEqual([W.cardsIn(null), W.cardsIn([]), W.cardsIn({ answer: 'x' })], [[], [], []]);
  const src = readFileSync(new URL('../beacon-bank/week-run.mjs', import.meta.url), 'utf8');
  const listens = new RegExp(src.match(/if \(\/(silo_chat_responses\|.*?)\/\.test/)[1]);
  for (const u of ['/rest/v1/silo_chat_responses', '/functions/v1/silo-chat', '/functions/v1/silo-action-run']) assert.ok(listens.test(u), u);
});

test('a look reads and nothing else', () => {
  const at = (p) => `https://x.supabase.co${p}`;
  for (const [m, p] of [['GET', '/rest/v1/silo_builds?select=id'], ['POST', '/rest/v1/rpc/chat_run_readonly_query'], ['GET', '/storage/v1/object/a/b.pdf'], ['POST', '/storage/v1/object/sign/a/b.pdf'], ['GET', '/auth/v1/user']])
    assert.equal(L.mayRead(m, at(p), '{}'), true, `${m} ${p}`);
  for (const [m, p] of [['POST', '/functions/v1/silo-chat'], ['POST', '/functions/v1/silo-action-run'], ['POST', '/rest/v1/beacon_chats'], ['PATCH', '/rest/v1/silo_builds?id=eq.11111111-1111-4111-8111-111111111111'],
    ['POST', '/rest/v1/payment_requests'], ['POST', '/rest/v1/rpc/beacon_save_record'], ['POST', '/rest/v1/rpc/silo_today_read_claim'], ['DELETE', '/rest/v1/silo_builds'], ['POST', '/storage/v1/object/a/b.pdf']])
    assert.equal(L.mayRead(m, at(p), '{}'), false, `${m} ${p}`);
  const src = readFileSync(join(dir, 'look.mjs'), 'utf8');
  assert.ok(src.indexOf('await guard(admin, args.company)') > 0 && src.indexOf('await guard(admin, args.company)') < src.indexOf("await reader("), 'the workspace has to allow it first');
});

test('a stylesheet that could fetch anything is refused', () => {
  assert.equal(L.safeSheet('/* a */ .a { color: var(--b); }'), '/* a */ .a { color: var(--b); }');
  for (const css of ['', '  ', '.a{background:url(//x)}', '.a{background:URL ("x")}', '@import "x";', '.a{background:image-set("https://x" 1x)}', '.a{background:\\75rl(x)}', '.a::after{content:"https://x"}',
    '.a::before{content:"/*"} .b{background:url(//x)} .c::after{content:"*/"}'])
    assert.throws(() => L.safeSheet(css), /look:/, css);
});

test('a look says when a control is lost, renamed, moved or shrunk, and when the page asks for more', () => {
  const c = (name, h = 40, off = false, w = 80, deaf = false) => ({ what: 'button', name, off, deaf, w, h });
  const s = (x = {}) => ({ reached: true, absent: false, settled: true, controls: [c('Save'), c('Share')], requests: ['GET /a'], faint: [{ on: 'x', text: 'old', ratio: 4 }], sideways: false, ...x });
  const phone = { phone: true };
  assert.deepEqual(L.differences(s(), s({ controls: [c('Save', 44), c('Share')] }), phone), []);
  assert.deepEqual(L.differences(s(), s({ controls: [c('Save', 32), c('Share')] })), [], 'a mouse needs no finger-sized press');
  for (const [now, says] of [[{ controls: [c('Save')] }, /number 2.*Share.*none/], [{ controls: [c('Share'), c('Save')] }, /number 1/], [{ controls: [c('Save', 40, true), c('Share')] }, /\(off\)/],
    [{ controls: [c('Save'), c('Share'), c('New')] }, /number 3: none is now.*New/], [{ controls: [c('Save', 32), c('Share')] }, /smaller press/], [{ controls: [c('Save', 40, false, 8), c('Share')] }, /smaller press.*8x40/],
    [{ controls: [c('Save', 40, false, 80, true), c('Share')] }, /cannot be pressed/], [{ settled: false }, /never stopped/], [{ requests: ['GET /a', 'GET /b'] }, /new request: GET \/b/],
    [{ requests: [] }, /request gone/], [{ faint: [{ on: 'x', text: 'old', ratio: 3 }] }, /too faint/], [{ faint: [{ on: 'y', text: 'new', ratio: 4.4 }] }, /too faint/], [{ sideways: true }, /sideways/], [{ reached: false }, /no longer opens/]])
    assert.match(L.differences(s(), s(now), phone).join('; '), says);
  assert.deepEqual(L.differences(s(), s({ faint: [] }), phone), [], 'easier to read is not a fault');
});

test('two visits that ask the same thing are the same requests', () => {
  const k = (id, at) => L.requestKey('POST', `https://x.supabase.co/rest/v1/rpc/f?t=eq.${encodeURIComponent(at)}`, JSON.stringify({ id, at, n: 1 }));
  assert.equal(k('11111111-1111-4111-8111-111111111111', '2026-12-29T07:00:01.123Z'), k('22222222-1111-4111-8111-111111111111', '2026-12-29T07:09:00+00:00'));
  assert.notEqual(L.requestKey('GET', 'https://x.co/rest/v1/a?limit=1'), L.requestKey('GET', 'https://x.co/rest/v1/a?limit=2'));
});

test('the preview takes one stylesheet by its full commit, and never plays the week as well', () => {
  const wf = readFileSync(join(ROOT, '.github/workflows/beacon-week.yml'), 'utf8');
  const shape = new RegExp(wf.match(/=~ (\^\S+\$) \]\]/)[1]);
  assert.ok(shape.test(`${'a'.repeat(40)}:v2/canvas-finish.css`));
  for (const bad of ['main:v2/a.css', `${'a'.repeat(40)}:v2/../x.css`, `${'a'.repeat(40)}:v2/a.js`, `${'a'.repeat(40)}:v2/a.css; ls`]) assert.ok(!shape.test(bad), bad);
  assert.match(wf, /if: inputs\.look != ''/); assert.match(wf, /name: Play the week\n\s+if: inputs\.look == ''/);
  assert.ok(wf.indexOf('openssl x509') < wf.indexOf('look.mjs --'), 'an unreadable certificate stops it first');
});

test('a screen nobody saw is not a match', async () => {
  const s = (x) => ({ reached: false, absent: false, settled: true, controls: [], requests: [], faint: [], sideways: false, ...x });
  assert.deepEqual(L.differences(s(), s()), ['did not open'], 'a screen that should be there and is not, twice, is a fault');
  assert.deepEqual([L.differences(s({ absent: true }), s({ absent: true })), L.unseen(s({ absent: true }), s({ absent: true }))], [[], 'nothing here to open']);
  assert.deepEqual([L.unseen(s({ reached: true }), s({ reached: true })), L.unseen(s(), s())], ['', '']);
  const src = readFileSync(join(dir, 'look.mjs'), 'utf8');
  assert.match(src, /if \(problems \|\| notChecked\.length\) process\.exitCode = 1;/, 'and the run says so');
});

test('a look finds its reader and changes nobody', async () => {
  const admin = (tables) => ({ from: (t) => {
    const q = { select: () => q, eq: () => q, limit: async () => ({ data: tables[t] || [], error: null }) };
    for (const w of ['update', 'insert', 'upsert', 'delete']) q[w] = () => { throw new Error(`wrote ${t}`); };
    return q;
  } });
  const me = { profiles: [{ id: 'u', department: PEOPLE.finance.department }], entity_memberships: [{ role: 'admin' }] };
  assert.equal(await L.reader(admin(me), 'c', 'example.com'), 'bank-finance@example.com');
  await assert.rejects(L.reader(admin({ ...me, profiles: [] }), 'c', 'e.com'), /no bank finance user/);
  await assert.rejects(L.reader(admin({ ...me, entity_memberships: [] }), 'c', 'e.com'), /not a member/);
  await assert.rejects(L.reader(admin({ ...me, profiles: [{ id: 'u', department: 'Marketing' }] }), 'c', 'e.com'), /no longer in finance/);
});

test('the previewed page reaches only where the page goes without it', () => {
  const own = new Set(['https://get-silo.com', 'https://cdn.example.com']);
  for (const u of ['https://get-silo.com/v2/a.css', 'https://cdn.example.com/x.png', 'data:image/png;base64,AA']) assert.equal(L.sameReach(u, own), true, u);
  for (const u of ['https://x.test/a.png', 'http://get-silo.com/a', 'https://get-silo.com.x.test/a']) assert.equal(L.sameReach(u, own), false, u);
});

test('a sample stands in only for a list that came back empty, and only where it was asked for', () => {
  const all = L.samples('co', 'me'); const at = (p) => `https://x.supabase.co/rest/v1/${p}`;
  const id = all.silo_builds[0].id; const board = all.dashboards_v[0].id;
  assert.equal(L.filled(at(`silo_builds?select=*&created_by=eq.me&company_entity_id=eq.co`), [], all).length, 1);
  assert.equal(L.filled(at(`silo_builds?id=eq.${id}`), [], all)[0].id, id);
  assert.equal(L.filled(at(`dashboard_widgets_v?dashboard_id=eq.${board}&order=sort_order.asc`), [], all).length, 2);
  for (const [p, got] of [['silo_builds?created_by=eq.me', [{ id: 1 }]], ['silo_builds?created_by=eq.you', []], ['silo_builds?id=eq.other', []], ['payment_requests?select=*', []], ['silo_builds?id=in.(other)', []], ['silo_builds?select=*&company_entity_id=eq.co&spec=cs.{"asks":["r1"]}&limit=1', []], ['silo_builds?schedule=not.is.null', []], ['silo_builds?or=(id.eq.x)', []], ['silo_builds', null]])
    assert.equal(L.filled(at(p), got, all), null, p);
});

test('a live play: the week\'s calls and a fill, nothing else', () => {
  assert.equal(V.mayCallLive(fn('silo-action-run'), { mode: 'fill', connection: 'x' }), true);
  assert.equal(V.mayCallLive(fn('silo-chat'), { question: 'hi' }), true);
  for (const body of [{ mode: 'call' }, { mode: 'fill', action_id: 'a' }, { action_id: 'a' }, {}, null]) assert.equal(V.mayCallLive(fn('silo-action-run'), body), false, JSON.stringify(body));
  for (const name of ['send-email', 'silo-build-run', 'silo-action-run-2']) assert.equal(V.mayCallLive(fn(name), { mode: 'fill' }), false, name);
  const src = readFileSync(join(dir, 'live.mjs'), 'utf8');
  assert.match(src, /if \(!mayCallLive\(r\.url\(\), body\)\) \{[^}]*return route\.abort\(\)/, 'and the page is held to it');
  assert.match(src, /const admin = createClient[^\n]*\n {2}await guard\(admin, args\.company\);/, 'before anything else is read');
});

test('a live play is named, never a path', () => {
  const co = '549324ed-6e36-45c9-bf7b-b9dbb253d6fc';
  assert.equal(V.parseArgs(['--company', co, '--email-domain', 'example.com', '--play', 'ask-about', '--reset']).reset, true);
  for (const bad of ['../week', 'a/b', 'x.mjs', 'A']) assert.throws(() => V.parseArgs(['--company', co, '--email-domain', 'e.com', '--play', bad]), /name of a file/);
});

test('a question is paid for once: every hold there, closed and priced', async () => {
  const hold = (id, more) => ({ id, user_id: 'u', model: id, status: 'settled', held_micros: 0, provider_cost_micros: 25_000, ...more });
  const of = (ids, holds) => ({ from: (t) => { const c = { select: () => c, eq: () => c, in: () => c, limit: () => c, then: (ok) => ok({ data: t === 'silo_chat_audit_log' ? [{ diagnostics: { context: { credit_requests: ids } } }] : holds, error: null }) }; return c; } });
  const ask = (ids, holds) => V.receipt(of(ids, holds), 'co', 'r', { tries: 1 });
  const good = await ask(['a', 'b'], [hold('a'), hold('b')]);
  assert.equal(good.settled, true); assert.equal(good.cents, 5);
  assert.equal((await ask(['a', 'b'], [hold('a')])).settled, false, 'one is missing');
  assert.equal((await ask(['a'], [hold('a', { status: 'open' })])).settled, false);
  assert.equal((await ask(['a'], [hold('a', { held_micros: 5 })])).settled, false);
  assert.equal((await ask(['a'], [hold('a', { provider_cost_micros: null })])).settled, false);
});

test('a play that names what it makes leaves the rest of that user\'s records alone', async () => {
  const kept = fakeAdmin({ payment_requests: ['p1'] });
  await W.startClean(kept, 'co', ['u1'], false, ['silo_builds']);
  assert.deepEqual(await W.owned(kept, 'co', ['u1'], ['silo_builds']), {}, 'so it is not deleted at the end');
  await assert.rejects(W.startClean(kept, 'co', ['u1'], false), /still have 1 payment_requests/);
  assert.match(readFileSync(join(dir, 'live.mjs'), 'utf8'), /startClean\([^\n]*, makes\);[\s\S]*finish\([^\n]*, makes, script\.raises\);/);
});

test('the tracker play holds what is drawn against what its emails say', async () => {
  const T = await import(pathToFileURL(join(dir, 'live/tracker-views.mjs')).href);
  const now = new Date('2026-12-30T05:00:00Z'), list = T.emails(now);
  assert.equal(T.day(0, now), '2026-12-29', 'the page\'s own day, not the server\'s');
  assert.equal(T.day(3, now), '2027-01-01');
  assert.equal(T.openTotal(list), 15437.6, 'open ones, one balance once');
  for (const e of list) { if (e.amount !== null) assert.ok(e.body.includes(e.amount.toLocaleString('en-US', { minimumFractionDigits: 2 })), e.k); if (e.due) assert.ok(e.body.includes(e.due), e.k); assert.match(e.from, /\.example$/); }
  for (const w of ['$15,437.60', '$15,438', '$15.4K']) assert.equal(T.reads(w, 15437.6), true, w);
  for (const w of ['$27,838', '$15,439', '', '$15.5K']) assert.equal(T.reads(w, 15437.6), false, w);
  assert.deepEqual([T.reads('—', null), T.reads('$0', null)], [true, false], 'nothing stated is not nought');
  assert.deepEqual(T.makes, ['silo_builds']);
});

test('the page of a live play may save its own state and no business record', () => {
  const at = (p) => `https://x.supabase.co/rest/v1/${p}`, id = '549324ed-6e36-45c9-bf7b-b9dbb253d6fc', T = (m, p, b) => V.writeTargetsLive(m, at(p), b && JSON.stringify(b), [], '');
  assert.deepEqual([T('GET', 'payment_requests'), T('POST', 'rpc/chat_run_readonly_query', {}), T('POST', 'silo_builds', {}), T('PATCH', `silo_builds?id=eq.${id}`, {})], [true, true, true, [id]]);
  assert.deepEqual(W.writeTargets('POST', at('payment_requests'), '{"workflow_status":"new"}'), [], 'the week may');
  for (const [m, p, b] of [['POST', 'payment_requests', { workflow_status: 'new' }], ['POST', 'rpc/beacon_create_record', { p_capability: 'x' }], ['POST', 'rpc/beacon_save_record', { p_mode: 'create' }], ['PATCH', `payment_requests?id=eq.${id}`, {}], ['DELETE', `silo_builds?id=eq.${id}`], ['POST', 'entities', {}]])
    assert.equal(T(m, p, b), false, `${m} ${p}`);
  assert.match(readFileSync(join(dir, 'live.mjs'), 'utf8'), /const targets = writeTargetsLive\(/);
});

test('a play\'s own calls stay between the two test users and on the test\'s own bills', async () => {
  const F = await import(pathToFileURL(join(dir, 'live/findings.mjs')).href), db = { from: () => { const q = { select: () => q, eq: () => q, limit: async () => ({ data: [{ id: 'b1' }], error: null }) }; return q; } };
  const at = (script, m, rpc, body) => V.mayAlso(script, db, 'co', ['u1', 'u2'], m, `https://x.supabase.co/rest/v1/rpc/${rpc}`, JSON.stringify(body)), send = { p_to: 'u2', p_type: 'bill', p_key: 'b1' };
  assert.equal(await at(F, 'POST', 'silo_handoff_send', send), true);
  assert.equal(await at(F, 'POST', 'silo_my_items', {}), true);
  for (const b of [{ ...send, p_to: 'someone' }, { ...send, p_key: 'b2' }, { ...send, p_type: 'po' }]) assert.equal(await at(F, 'POST', 'silo_handoff_send', b), false, JSON.stringify(b));
  for (const r of ['silo_handoff_change', 'beacon_assign_bill', 'beacon_approve_payment_request']) assert.equal(await at(F, 'POST', r, send), false, r);
  assert.equal(await at({}, 'POST', 'silo_handoff_send', send), false, 'a play that names no calls has none');
  const upsert = (prefer) => V.mayAlso(F, db, 'co', ['u1', 'u2'], 'POST', 'https://x.supabase.co/rest/v1/rpc/silo_handoff_send', JSON.stringify(send), prefer);
  assert.equal(await upsert('return=representation'), true); assert.equal(await upsert('resolution=merge-duplicates'), false, 'a row already there is not a new one');
  assert.match(F.build().schedule.at, /^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'the table takes no schedule without a time');
  await assert.rejects(V.mayAlso(F, db, 'co', ['u1', 'u2'], 'POST', 'https://x.supabase.co/rest/v1/rpc/silo_handoff_send', '{'));
});

test('a play that raises bills raises only new test bills of its own, and their files', async () => {
  const I = await import(pathToFileURL(join(dir, 'live/invoice-steps.mjs')).href), b1 = '11111111-1111-4111-8111-111111111111', other = b1.replaceAll('1', '2');
  const db = { from: () => { const f = {}, q = { select: () => q, eq: (k, v) => { f[k] = v; return q; }, limit: async () => ({ data: f.company_entity_id === 'co' && f.created_by === 'u1' ? [{ id: b1 }] : [], error: null }) }; return q; } };
  const at = (path, body, { script = I, method = 'POST', headers } = {}) => V.mayRaise(script, db, 'co', 'u1', method, `https://x.supabase.co/${path}`, body && JSON.stringify(body), headers);
  const row = { company_entity_id: 'co', created_by: 'u1', workflow_status: 'new', completed: false, invoice_number: 'WEEK-831' }, file = { company_entity_id: 'co', created_by: 'u1', payment_request_id: b1 };
  const bill = 'rest/v1/payment_requests', files = 'rest/v1/payment_request_files', up = `storage/v1/object/payment-request-files/${b1}/a.pdf`;
  assert.deepEqual([await at(bill, row), await at(files, file), await at(up, null, { headers: { 'x-upsert': 'false' } })], [true, true, true]);
  for (const x of [{ created_by: 'u2' }, { created_by: null }, { company_entity_id: 'co2' }, { workflow_status: 'approved' }, { completed: true }, { melio_forwarded_at: 'x' }, { invoice_number: 'INV-1' }]) assert.equal(await at(bill, { ...row, ...x }), false, JSON.stringify(x));
  for (const x of [{ payment_request_id: other }, { created_by: 'u2' }, { company_entity_id: 'co2' }]) assert.equal(await at(files, { ...file, ...x }), false, JSON.stringify(x));
  for (const [p, b, o] of [[bill, [row]], [bill, row, { method: 'PATCH' }], [bill, row, { headers: { prefer: 'resolution=merge-duplicates' } }], [`${bill}?on_conflict=id`, row], ['rest/v1/payment_request_activity', row], ['rest/v1/rpc/payment_requests', row], [bill, row, { script: {} }],
    [up, null, { headers: { 'x-upsert': 'true' } }], [up, null, { method: 'DELETE' }], [up, null, { method: 'PUT' }], [up.replace(b1, other)], [up.replace('payment-request-files', 'design-files')], [up, null, { script: {} }]]) assert.equal(await at(p, b, o), false, `${o?.method || 'POST'} ${p}`);
  assert.equal(await at(bill, null), false);
  assert.equal(V.mayCallLive(fn('payment-request-submitted-notify'), { payment_request_id: b1 }), false, 'the confirmation is not sent');
});

test('the files of a test bill go before it, and a bill whose files stay is kept', async () => {
  const b1 = '11111111-1111-4111-8111-111111111111', b2 = b1.replaceAll('1', '2');
  const world = (counts, fail = {}) => { const files = Object.fromEntries(Object.entries(counts).map(([b, n]) => [b, Array.from({ length: n }, (_, i) => `f${i}`)])), rows = { payment_requests: Object.keys(counts) }, users = { 'bank-brand@e.com': { id: 'u1', department: PEOPLE.brand.department }, 'bank-finance@e.com': { id: 'u2', department: PEOPLE.finance.department } };
    return { files, rows, storage: { from: (b) => { assert.equal(b, 'payment-request-files'); return { list: async (id, { limit }) => (fail.list === id ? { data: null, error: { message: 'no' } } : { data: files[id].slice(0, limit).map((name) => ({ name })), error: null }),
        remove: async (paths) => { const id = paths[0].split('/')[0]; if (fail.remove === id) return { error: { message: 'no' } }; files[id] = files[id].filter((f) => !paths.includes(`${id}/${f}`)); return { error: null }; } }; } },
      from: (t) => { let del = false, ids = null, mail = ''; const q = { select: () => q, eq: (k, v) => { if (k === 'email') mail = v; return q; }, delete: () => { del = true; return q; }, in: (k, v) => { if (k === 'id') ids = v; return q; }, limit: () => q,
        then: (ok, no) => { if (del) rows[t] = (rows[t] || []).filter((x) => !ids.includes(x)); const data = t === 'profiles' ? [users[mail]] : t === 'entity_memberships' ? [{ entity_id: 'co' }] : (rows[t] || []).map((id) => ({ id })); return Promise.resolve({ data: del ? null : data, error: null }).then(ok, no); } }; return q; } }; };
  const all = world({ [b1]: 230, [b2]: 0 });
  assert.deepEqual(await V.finish(all, 'co', 'u1', ['payment_requests'], true), []); assert.deepEqual([all.files[b1].length, all.rows.payment_requests.length], [0, 0], 'every page of them');
  for (const how of ['list', 'remove']) {
    const fail = { [how]: b1 }, w = world({ [b1]: 1, [b2]: 1 }, fail);
    assert.match((await V.finish(w, 'co', 'u1', ['payment_requests'], true)).join(), /1 bills kept/, how); assert.deepEqual(w.rows.payment_requests, [b1], 'the one that still has a file, and only that');
    const args = { company: 'co', emailDomain: 'e.com', reset: true }, script = { who: 'brand', makes: ['payment_requests'], raises: true };
    await assert.rejects(V.begin(w, args, script), /could not be deleted/); assert.deepEqual(w.rows.payment_requests, [b1]);
    delete fail[how]; await V.begin(w, args, script); assert.deepEqual([w.files[b1].length, w.rows.payment_requests.length], [0, 0], 'and the next reset takes both');
  }
});

test('the reply play hands its answers to a run as the runner writes them', async () => {
  const R = await import(pathToFileURL(join(dir, 'live/reply-bell.mjs')).href), grid = R.build('desktop').spec.blocks[0];
  const row = R.row('WEEK-PO-2', 'Yes.', 'm'), words = grid.replies.words;
  assert.equal(row._ai[words], row[words], 'as SILO wrote it, or it is a person\'s and never told');
  assert.equal(row._look.id, 'm'); assert.ok(grid.columns.some((c) => c.name === words));
  // The status a run left is one the query never returns, or a re-read that never happened looks the same.
  assert.ok(R.row('x').Status && !R.build('desktop').spec.sources[0].sql.includes(R.row('x').Status));
  assert.equal(R.row('x')._look, undefined); assert.equal(R.may('silo_handoff_send'), false);
});

test('the workflows play makes one choice about what comes first, and no other', async () => {
  const W = await import(pathToFileURL(join(dir, 'live/workflows.mjs')).href);
  assert.equal(W.may('silo_today_prefer', { p_area: 'purchasing', p_stance: 'first' }), true);
  for (const [rpc, body] of [['silo_today_prefer', { p_area: 'cash', p_stance: 'first' }], ['silo_today_prefer', { p_area: 'purchasing', p_stance: 'fewer' }], ['silo_today_prefer'], ['silo_handoff_send', {}], ['insert silo_mcp_connections', {}]]) assert.equal(W.may(rpc, body), false, rpc);
});

test('a live play finds its users and changes nobody', async () => {
  const db = (profile, homes) => ({ from: (t) => {
    const q = { select: () => q, eq: () => q, limit: async () => ({ data: t === 'profiles' ? profile : homes, error: null }) };
    for (const w of ['update', 'insert', 'upsert', 'delete']) q[w] = () => { throw new Error(`wrote ${t}`); };
    return q;
  } });
  const me = [{ id: 'u', department: PEOPLE.brand.department }], here = { entity_id: 'co' };
  assert.deepEqual(await V.person(db(me, [here]), 'co', 'brand', 'e.com'), { email: 'bank-brand@e.com', id: 'u' });
  await assert.rejects(V.person(db([], [here]), 'co', 'brand', 'e.com'), /has no brand user/);
  await assert.rejects(V.person(db(me, []), 'co', 'brand', 'e.com'), /no other/);
  await assert.rejects(V.person(db(me, [here, { entity_id: 'two' }]), 'co', 'brand', 'e.com'), /no other/);
  await assert.rejects(V.person(db([{ id: 'u', department: 'finance' }], [here]), 'co', 'brand', 'e.com'), /no longer in/);
  assert.ok(!readFileSync(join(dir, 'live.mjs'), 'utf8').includes('roleUser'));
});

test('a read that failed is not a colleague who can read nothing', async () => {
  const { nothingRead } = await import(pathToFileURL(join(dir, 'live/tracker-views.mjs')).href);
  const me = { data: [{ id: 'u' }], error: null };
  assert.equal(nothingRead(me, { data: [], error: null }), true);
  for (const [a, b] of [[me, { data: null, error: { message: 'x' } }], [me, { data: [{}], error: null }], [{ data: [], error: null }, { data: [], error: null }], [{ data: null, error: {} }, { data: [], error: null }]]) assert.equal(nothingRead(a, b), false);
});

test('live arrange: places are the same only where every block has its own, and its tracker is a build the page would take', async () => {
  const A = await import(pathToFileURL(join(dir, 'live/arrange.mjs')).href);
  const at = { b1: { x: 0, y: 2, w: 12, h: 7 }, b2: { x: 0, y: 0, w: 4, h: 2 } };
  assert.equal(A.samePlaces(at, { b2: { h: 2, w: 4, y: 0, x: 0 }, b1: at.b1 }), true);
  assert.equal(A.samePlaces(at, { ...at, b2: { ...at.b2, x: 1 } }), false);
  assert.equal(A.samePlaces({ b1: null }, { b1: null }), false, 'a block nobody placed is not one in place');
  assert.equal(A.samePlaces({}, {}), false);
  const b = A.build(new Date('2026-12-29T20:00:00Z')), grid = b.spec.blocks.at(-1);
  assert.equal(b.rows.length, 10); assert.ok(b.rows.every((r) => grid.columns.every((c) => c.name in r) && !('_full' in r)));
  assert.ok(!grid.detail && grid.columns.every((c) => !c.fill), 'nothing in it is left for a model to fill');
});

test('live briefs: a sentence is held against its rows, and the page may add this person\'s own private task only', async () => {
  const L = await import(pathToFileURL(join(dir, 'live/briefs.mjs')).href), live = await import(pathToFileURL(join(dir, 'live.mjs')).href);
  const b = L.build(new Date('2026-12-29T20:00:00Z')), rows = b.rows, w = (t, ...ks) => L.wrongIn([{ t, rows: ks }], rows).length;
  assert.deepEqual([w('Invoice 2041 for $640.15 is due.', 'm3'), w('Harbor wants $12,400.50.', 'm1', 'm2'), w('They want $13,040 in all.', 'm1', 'm2', 'm3')], [0, 0, 0]);
  assert.deepEqual([w('Invoice 2041 for $64.', 'm3'), w('All is well.', 'gone'), w('All is well.')], [1, 1, 1]);
  assert.deepEqual(L.moneyBuild().spec.blocks.slice(0, 2).map((x) => x.items.length), [4, 1], 'a block holds four'); assert.ok(b.spec.blocks.at(-1).pay && rows.every((r) => r['Bank changed'] === false));
  const mine = { is_private: true, created_by: 'me', assigned_to_user_id: 'me', task_title: 'WEEK x', company_entity_id: 'co' }, self = { users: ['me', 'you'], company: 'co', ours: [] };
  assert.equal(L.may('insert launch_tasks', mine, self), true);
  for (const [k, v] of [['is_private', false], ['created_by', 'you'], ['assigned_to_user_id', 'you'], ['task_title', 'x'], ['id', 't'], ['launch_id', 'l'], ['company_entity_id', 'other']]) assert.equal(L.may('insert launch_tasks', { ...mine, [k]: v }, self), false, k);
  for (const what of ['insert payment_requests', 'beacon_approve_payment_request', 'launch_tasks']) assert.equal(L.may(what, mine, self), false, what);
  assert.equal(L.sameRows([{ a: 1, b: 2 }, { a: 3 }], [{ a: 3 }, { b: 2, a: 1 }]), true); assert.equal(L.sameRows([{ a: 1 }], [{ a: '' }]), false); assert.equal(L.sameRows([{ a: 1 }], []), false);
  const at = 'https://x.co/functions/v1/silo-action-run'; assert.equal(live.mayCallLive(at, { mode: 'brief' }), true); assert.equal(live.mayCallLive(at, { mode: 'brief', action_id: 'a' }), false);
});

test('an answer that was kept right and drawn wrong is wrong', async () => {
  const { bothSay, says } = await import(pathToFileURL(join(dir, 'live/ask-about.mjs')).href);
  const answers = (a) => [['the amount is right', says(a, 1890.55)], ['the count is right', /two/.test(a)]];
  const said = 'They are $1,890.55 over two bills.';
  assert.deepEqual(bothSay(answers, said, said).map((x) => x[1]), [true, true]);
  assert.deepEqual(bothSay(answers, said, 'They are $1,250.40 over two bills.').map((x) => x[1]), [false, true]);
  assert.deepEqual(bothSay(answers, said, '').map((x) => x[1]), [false, false], 'an answer that never came');
  assert.deepEqual(bothSay(answers, '', said).map((x) => x[1]), [false, false]);
});

test('nothing is cleared until both people of a live play are known to be right', async () => {
  const world = (bad) => { const cleared = []; const users = { 'bank-brand@e.com': { id: 'b', department: PEOPLE.brand.department } };
    const other = Object.keys(PEOPLE).find((w) => w !== 'brand'); users[`bank-${other}@e.com`] = { id: 'o', department: PEOPLE[other].department };
    if (bad) users[bad === 'me' ? 'bank-brand@e.com' : `bank-${other}@e.com`].department = 'elsewhere';
    return { cleared, from: (t) => { const f = {}; const q = { select: () => q, eq: (k, v) => { f[k] = v; return q; }, in: () => q, or: () => q, order: () => q, delete: () => { cleared.push(t); return q; },
      limit: () => q, then: (a, b) => Promise.resolve({ data: t === 'profiles' ? [users[f.email]].filter(Boolean) : t === 'entity_memberships' ? [{ entity_id: 'co' }] : cleared.includes(t) ? [] : [{ id: 'old', created_by: 'b' }], error: null }).then(a, b) }; return q; } }; };
  const args = { company: 'co', emailDomain: 'e.com', reset: true }, script = { who: 'brand', makes: ['silo_builds'] };
  for (const bad of ['me', 'second']) { const w = world(bad); await assert.rejects(V.begin(w, args, script), /no longer in/); assert.deepEqual(w.cleared, [], bad); }
  const w = world(); await V.begin(w, args, script); assert.deepEqual([...new Set(w.cleared)], ['silo_builds']);
});

test('the phone play answers only what its made-up finding is read by', async () => {
  const P = await import(pathToFileURL(join(dir, 'live/phone.mjs')).href);
  let handle = null; await P.tellOf({ route: (_, h) => { handle = h; } });
  // The guard under it, as live.mjs has it: what the play may not call is refused and kept.
  const refused = [];
  const call = async (rpc, body) => { let told = null; const url = `https://x.co/rest/v1/rpc/${rpc}`;
    await handle({ request: () => ({ method: () => 'POST', url: () => url, postDataJSON: () => body }), fulfill: (x) => { told = JSON.parse(x.body); }, fallback: () => { if (!P.may(rpc)) refused.push(rpc); } }); return told; };
  const [f] = await call('silo_findings_list', {});
  assert.equal(f.status, 'open'); assert.equal(await call('silo_finding_ready', { p_id: f.id }), true); await call('silo_finding_opened', { p_id: f.id });
  assert.deepEqual(await call('silo_findings_still', { p_ids: [f.id] }), [{ id: f.id, still: true, same: true }]);
  assert.deepEqual(refused, []);
  const saves = ['silo_finding_set_aside', 'silo_finding_acted', 'silo_finding_bring_back', 'silo_findings_reread'];
  for (const rpc of saves) assert.equal(await call(rpc, { p_id: f.id, p_ids: [f.id] }), null, rpc);
  assert.deepEqual(refused, saves, 'each is refused and written down');
  await call('silo_finding_opened', { p_id: 'another' }); await call('silo_findings_still', { p_ids: [f.id, 'another'] });
  assert.deepEqual(refused.slice(saves.length), ['silo_finding_opened', 'silo_findings_still'], 'and so is another finding');
});
