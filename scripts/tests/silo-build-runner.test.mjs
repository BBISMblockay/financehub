// supabase/functions/silo-build-run: a scheduled build runs as its owner,
// merges without losing the person's own columns, never overwrites an edit
// saved meanwhile, and reads a connected app only through a read tool.
//
// Mutations (SILO_BUILD_RUNNER_MUTATION=<name>, CI requires a FAIL each):
//   nokeyed    the clock's key is not checked
//   ownerdead  a build whose owner left still runs
//   overwrite  a refused store (the owner saved meanwhile) is not retried on the new version
//   keepown    a refresh drops the person's own columns
//   stalemerge a retry merges a read made for a source, grid or mode the owner has since changed
//   emptyfails an append build fails on an app's "no matches" answer ({}), so a quiet day reads as broken
//   anyempty   an append build takes ANY rowless object as "nothing new", hiding a malformed answer
//   replytyped a reply is written over what the person typed
//   replyquiet a mailbox that could not be searched is recorded as a clean run
//   replystale an answer to an email since sent again stays on its row
//   replyreplay a save the owner made meanwhile is gone over with this run's older read
//   replysame  the same newest rows are looked for every run
//   replyholds rows are not stored when the mailbox cannot be searched
//   replyid    a later message with the same words is not put on record
//   boxname    a list is read from whichever connection has the name, not the one it is bound to
//   fillname   so is each row's full text
//   replyname  so are the replies
//   onepage    only the first page of an app's list is read
//   quietmore  a list longer than what was read is recorded as a clean run
//   vaguenote  a refused answer is recorded only as "could not be read", not what was wrong
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MUT = process.env.SILO_BUILD_RUNNER_MUTATION || '';
const MUTS = ['nokeyed', 'ownerdead', 'overwrite', 'keepown', 'stalemerge', 'emptyfails', 'anyempty', 'vaguenote', 'replytyped', 'replyquiet', 'replyholds', 'replystale', 'replysame', 'replyreplay', 'replyid', 'boxname', 'fillname', 'replyname', 'onepage', 'quietmore'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);
const FN = new URL('../../supabase/functions/', import.meta.url);
const dir = await mkdtemp(join(tmpdir(), 'build-run-'));
await cp(FN, dir, { recursive: true });
const swap = async (file, from, to) => {
  const p = join(dir, file);
  const s = await readFile(p, 'utf8');
  if (!s.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
  await writeFile(p, s.split(from).join(to));
};
if (MUT === 'emptyfails') await swap('silo-build-run/handler.mjs', "    const allowEmpty = build.schedule?.mode === 'append';", "    const allowEmpty = false;");
if (MUT === 'anyempty') await swap('_shared/silo-build-core.mjs', "rowObject(value) && Object.values(value).every((v) => Array.isArray(v) && v.length === 0)", "rowObject(value)");
if (MUT === 'vaguenote') await swap('silo-build-run/handler.mjs', "error instanceof Refusal || error?.silo_build_core ? error.message", "error instanceof Refusal ? error.message");
if (MUT === 'replytyped') await swap('_shared/silo-reply-match.mjs', "if (was !== '' && (was === v || ai !== was)) continue;", "if (was !== '' && was === v) continue;");
if (MUT === 'replyquiet') await swap('silo-build-run/handler.mjs', "const outcome = looked?.unread || fresh.more || rest || flaws ? 'partial' : 'ok';", "const outcome = 'ok';");
if (MUT === 'boxname') await swap('silo-build-run/handler.mjs', "connectionId: source.connection_id, toolName: source.tool", "toolName: source.tool");
if (MUT === 'fillname') await swap('silo-build-run/handler.mjs', "connectionId: source.connection_id, toolName, args", "toolName, args");
if (MUT === 'replyname') await swap('silo-build-run/handler.mjs', "connectionId: grid.replies.connection_id, ", "");
if (MUT === 'onepage') await swap('_shared/silo-build-core.mjs', "if (!next || page >= most)", "if (true)");
if (MUT === 'quietmore') await swap('silo-build-run/handler.mjs', "if (all.more) rows.more = true;", "");
if (MUT === 'replystale') await swap('_shared/silo-reply-match.mjs', "if (!of || (r._look && r._look.of) !== of) {", "if (false) {");
if (MUT === 'replyreplay') await swap('silo-build-run/handler.mjs', "if (grid.replies && readState(", "if (false && readState(");
if (MUT === 'replysame') await swap('_shared/silo-reply-match.mjs', "a.last - b.last || ", "");
if (MUT === 'replyid') await swap('_shared/silo-reply-match.mjs', " || (row._look.id || '') !== id", "");
if (MUT === 'replyholds') await swap('_shared/silo-reply-match.mjs', "} catch (e) { why = why || String((e && e.message) || e); }", "} catch (e) { throw e; }");
if (MUT === 'nokeyed') await swap('silo-build-run/handler.mjs', "if (!sameSecret(req.headers.get('x-silo-cron-key'), secret)) return", "if (false) return");
if (MUT === 'ownerdead') await swap('silo-build-run/handler.mjs', "  if (!build.owner_live) {", "  if (false) {");
if (MUT === 'overwrite') await swap('silo-build-run/handler.mjs', "    current = { rows: again.rows, version: again.version };", "    current = { rows: again.rows, version: build.version };");
if (MUT === 'stalemerge') await swap('silo-build-run/handler.mjs', "    if (!sameRead(spec, build.schedule, again.spec, again.schedule, grid)) {", "    if (false) {");
if (MUT === 'keepown') await swap('_shared/silo-build-core.mjs', "    for (const n of own) row[n] = was && n in was ? was[n] : (row[n] ?? '');", "    for (const n of own) row[n] = '';");
const R = await import(pathToFileURL(join(dir, '_shared', 'silo-reply-match.mjs')).href);
const H = await import(pathToFileURL(join(dir, 'silo-build-run', 'handler.mjs')).href);

const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const SQL = 'select id, title, amount from bills';
const cols = [{ name: 'Bill', type: 'text', field: 'title' }, { name: 'Amount', type: 'money', field: 'amount' }, { name: 'Status', type: 'choice', options: ['Open', 'Done'] }];
function fakeDb({ due = [], reads = {}, refuseStoreOnce = false, latest = null } = {}) {
  const calls = [];
  let refused = false;
  const db = {
    calls,
    async rpc(name, args) {
      calls.push([name, args]);
      if (name === 'silo_build_claim_v2') { const d = due.splice(0); return { data: d, error: null }; }
      if (name === 'silo_build_read_as_owner') return { data: reads[args.p_sql] ?? [], error: null };
      if (name === 'silo_actions_enabled') return { data: true, error: null };
      if (name === 'silo_build_owner_connections') return { data: [{ id: 'c1', label: 'Gmail', company_entity_id: 'co', tool_allowlist: ['search_threads', 'send_message'], write_allowlist: ['send_message'], enabled: true }], error: null };
      if (name === 'silo_build_store_run_v2') {
        if (refuseStoreOnce && !refused && args.p_rows) { refused = true; return { data: false, error: null }; }
        if (latest && args.p_rows && args.p_version !== latest.version) return { data: false, error: null };
        return { data: true, error: null };
      }
      return { data: null, error: { message: 'unexpected ' + name } };
    },
    from() { return { select() { return { eq() { return { maybeSingle: async () => ({ data: latest, error: null }) }; } }; } }; },
  };
  return db;
}
const build = (over = {}) => ({ id: 'b1', company_entity_id: 'co', created_by: OWNER, title: 'Bills', version: 3, owner_live: true,
  schedule: { cadence: 'daily', at: '07:00', mode: 'refresh' },
  spec: { sources: [{ id: 'R1', kind: 'sql', sql: SQL }], blocks: [{ type: 'grid', title: 'Bills', source: 'R1', key: 'id', columns: cols }] },
  rows: [{ _key: '1', _source: 'R1', Bill: 'Old', Amount: 1, Status: 'Done' }], ...over });
const stored = (db) => db.calls.filter(([n]) => n === 'silo_build_store_run_v2').map(([, a]) => a);

test('the clock\'s key is required', async () => {
  const h = H.createBuildRunHandler({ env: (k) => (k === 'SILO_CRON_KEY' ? 'k3y' : ''), createDb: () => fakeDb() });
  const bad = await h(new Request('https://x', { method: 'POST', headers: { 'x-silo-cron-key': 'nope' }, body: '{}' }));
  assert.equal(bad.status, 401);
  const good = await h(new Request('https://x', { method: 'POST', headers: { 'x-silo-cron-key': 'k3y' }, body: '{}' }));
  assert.equal(good.status, 200);
});

test('a refresh re-reads as the owner and keeps the person\'s own column on the same row', async () => {
  const db = fakeDb({ reads: { [SQL]: [{ id: 1, title: 'Creytex', amount: 50 }, { id: 2, title: 'Duerr', amount: 9 }] } });
  assert.equal(await H.runBuild({ db, build: build() }), 'ok');
  const [s] = stored(db);
  assert.equal(s.p_version, 3);
  assert.deepEqual(s.p_rows.map((r) => [r._key, r.Bill, r.Status]), [['1', 'Creytex', 'Done'], ['2', 'Duerr', '']]);
  assert.ok(db.calls.some(([n, a]) => n === 'silo_build_read_as_owner' && a.p_sql === SQL && a.p_build === 'b1'));
});

test('a run stores rows only: blocks it does not know, and ids, are never written over', async () => {
  const base = build(), spec = { ...base.spec, blocks: [{ type: 'kpi', id: 'b2', title: 'Open', view: { of: 'count' } }, { type: 'from_a_newer_page', id: 'b3' }, { ...base.spec.blocks[0], id: 'b1' }] };
  const db = fakeDb({ reads: { [SQL]: [{ id: 1, title: 'Creytex', amount: 50 }] } });
  assert.equal(await H.runBuild({ db, build: build({ spec }) }), 'ok');
  assert.equal(JSON.stringify(stored(db)[0]).includes('spec'), false);
  assert.equal(stored(db)[0].p_rows[0].Bill, 'Creytex');
});

test('append adds only rows never seen, newest first, and says how many', async () => {
  const db = fakeDb({ reads: { [SQL]: [{ id: 1, title: 'x', amount: 1 }, { id: 3, title: 'New', amount: 2 }] } });
  await H.runBuild({ db, build: build({ schedule: { cadence: 'daily', at: '07:00', mode: 'append' } }) });
  const [s] = stored(db);
  assert.deepEqual(s.p_rows.map((r) => r._key), ['3', '1']);
  assert.equal(s.p_rows[1].Bill, 'Old', 'an existing row is left as it was');
  assert.equal(s.p_added, 1);
  assert.match(s.p_note, /Added 1 new/);
});

test('an edit saved meanwhile wins: the run merges into the new version', async () => {
  const latest = { version: 4, spec: build().spec, rows: [{ _key: '1', Bill: 'Old', Amount: 1, Status: 'Paid by me' }] };
  const db = fakeDb({ reads: { [SQL]: [{ id: 1, title: 'Creytex', amount: 50 }] }, latest });
  assert.equal(await H.runBuild({ db, build: build() }), 'ok');
  const s = stored(db);
  assert.equal(s.length, 2);
  assert.equal(s[1].p_version, 4);
  assert.equal(s[1].p_rows[0].Status, 'Paid by me');
});

test('a save meanwhile that changed what is read: the stale read is not merged in', async () => {
  const changed = {
    source: { ...build().spec, sources: [{ id: 'R1', kind: 'sql', sql: SQL + ' where paid' }] },
    columns: { ...build().spec, blocks: [{ ...build().spec.blocks[0], columns: [...cols, { name: 'Owner', type: 'person' }] }] },
  };
  for (const [what, spec, schedule] of [['source', changed.source], ['columns', changed.columns], ['mode', build().spec, { cadence: 'daily', at: '07:00', mode: 'append' }]]) {
    const latest = { version: 4, spec, schedule: schedule || build().schedule, rows: [{ _key: '1', Bill: 'Old', Amount: 1, Status: 'Paid by me' }] };
    const db = fakeDb({ reads: { [SQL]: [{ id: 1, title: 'Creytex', amount: 50 }] }, latest });
    assert.equal(await H.runBuild({ db, build: build() }), 'skipped', what);
    const s = stored(db);
    assert.equal(s.filter((x) => x.p_rows).length, 1, `${what}: only the first, refused, store carried rows`);
    assert.equal(s.at(-1).p_outcome, 'skipped');
  }
});

test('a build whose owner left is skipped, and nothing is read', async () => {
  const db = fakeDb();
  assert.equal(await H.runBuild({ db, build: build({ owner_live: false }) }), 'skipped');
  assert.ok(!db.calls.some(([n]) => n === 'silo_build_read_as_owner'));
  assert.equal(stored(db)[0].p_outcome, 'skipped');
});

test('a connected app is read through the owner\'s visible connections, read tools only', async () => {
  const appBuild = build({ spec: { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'from:brett newer_than:1d' } }],
    blocks: [{ type: 'grid', title: 'Brett', source: 'C1', key: 'id', columns: [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Status', type: 'choice', options: ['Open', 'Done'] }] }] },
    rows: [], schedule: { cadence: 'daily', at: '07:00', mode: 'append' } });
  const seen = [];
  const read = async (a) => { seen.push(a); return { ok: true, structured: { threads: [{ id: 't1', subject: 'Invoice' }, { id: 't2', subject: 'Export' }] } }; };
  const db = fakeDb();
  assert.equal(await H.runBuild({ db, build: appBuild, read }), 'ok');
  assert.equal(seen[0].userId, OWNER, 'as the owner');
  assert.equal(seen[0].rows[0].label, 'Gmail', 'the owner\'s own visible connections');
  assert.deepEqual(seen[0].args, { query: 'from:brett newer_than:1d' });
  assert.deepEqual(stored(db)[0].p_rows.map((r) => r.Subject), ['Invoice', 'Export']);
  // The real read refuses a write tool before any token is touched.
  const writeBuild = { ...appBuild, spec: { ...appBuild.spec, sources: [{ ...appBuild.spec.sources[0], tool: 'send_message' }] } };
  const db2 = fakeDb();
  assert.equal(await H.runBuild({ db: db2, build: writeBuild }), 'failed');
  assert.match(stored(db2)[0].p_note, /changes something outside SILO/);
});

test('scheduled app refresh fails closed on malformed or unknown rows, preserving human columns', async () => {
  const columns = [{ name: 'Subject', field: 'subject' }, { name: 'Status' }, { name: 'Notes' }];
  const appBuild = build({ spec:{sources:[{id:'C1',kind:'app',connection:'Gmail',tool:'search_threads'}],blocks:[{type:'grid',source:'C1',key:'id',rows_path:'threads',columns}]}, rows:[{_key:'a',_source:'C1',Subject:'Before',Status:'Done',Notes:'Keep'}] });
  for (const response of [{ok:true,text:'plain prose'}, {ok:true,structured:{wrong:[]}}, {ok:true,structured:{threads:[42]}}, {ok:true,structured:{threads:null}}, {ok:true,structured:{threads:[{id:'unexpected',value:'other'}]}}]) {
    const db = fakeDb();
    assert.equal(await H.runBuild({db,build:appBuild,read:async()=>response}), 'failed');
    assert.equal(stored(db)[0].p_rows,null);
    assert.equal(stored(db)[0].p_outcome,'failed');
  }
  const db = fakeDb();
  assert.equal(await H.runBuild({db,build:appBuild,read:async()=>({ok:true,text:JSON.stringify({threads:[{id:'a',subject:'After'}]})})}),'ok');
  assert.deepEqual(stored(db)[0].p_rows,[{...appBuild.rows[0],Subject:'After'}]);
  const empty = fakeDb();
  assert.equal(await H.runBuild({db:empty,build:appBuild,read:async()=>({ok:true,structured:{threads:[]}})}),'ok');
  assert.deepEqual(stored(empty)[0].p_rows,[]);
});

test('scheduled SQL refresh fails closed if the RPC returns a non-array', async () => {
  const db = fakeDb({ reads:{[SQL]:{error:'wrong shape'}} });
  assert.equal(await H.runBuild({db,build:build()}),'failed');
  assert.equal(stored(db)[0].p_rows,null);
});

test('two append slots and replay never duplicate rows, retain manual notes', async () => {
  const columns=[{name:'Subject',field:'subject'},{name:'Status'},{name:'Notes'}];
  const appBuild=build({spec:{sources:[{id:'C1',kind:'app',connection:'Gmail',tool:'search_threads'}],blocks:[{type:'grid',source:'C1',key:'id',rows_path:'threads',columns}]},rows:[{_key:'a',_source:'C1',Subject:'Old',Status:'Done',Notes:'Keep'}],schedule:{mode:'append'}});
  for(const ids of [['a','b'],['b','c'],['b','c']]) {
    const db=fakeDb();
    assert.equal(await H.runBuild({db,build:appBuild,read:async()=>({ok:true,structured:{threads:ids.map(id=>({id,subject:id}))}})}),'ok');
    appBuild.rows=stored(db)[0].p_rows;
  }
  assert.deepEqual(appBuild.rows.map(x=>x._key),['c','b','a']);
  assert.equal(appBuild.rows[2].Notes,'Keep');
  assert.equal(appBuild.rows[2].Status,'Done');
});

test('scheduled refresh refuses mixed good and malformed keyed rows instead of writing empty source cells', async () => {
  const columns=[{name:'Subject',field:'subject'},{name:'Status'}];
  const appBuild=build({spec:{sources:[{id:'C1',kind:'app',connection:'Gmail',tool:'search_threads'}],blocks:[{type:'grid',source:'C1',key:'id',rows_path:'threads',columns}]},rows:[{_key:'a',_source:'C1',Subject:'Old A',Status:'Done'},{_key:'b',_source:'C1',Subject:'Old B',Status:'Open'}]});
  const db=fakeDb();
  const before=structuredClone(appBuild.rows);
  assert.equal(await H.runBuild({db,build:appBuild,read:async()=>({ok:true,structured:{threads:[{id:'a',subject:'Updated'},{id:'b',status:'Done'}]}})}),'failed');
  assert.equal(stored(db)[0].p_rows,null);
  assert.equal(stored(db)[0].p_outcome,'failed');
  assert.deepEqual(appBuild.rows,before);
});

test('an append build reads an app\'s "no matches" ({}) as nothing new; a refresh build still fails closed on it', async () => {
  // Gmail answers a search with no matches as an empty object (its tool docs:
  // "An empty JSON object {} represents zero matching items, not an error").
  const columns = [{ name: 'Thread ID', field: 'id' }, { name: 'Messages', field: 'messageCount' }, { name: 'Action Item' }];
  const spec = { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads' }], blocks: [{ type: 'grid', source: 'C1', key: 'id', columns }] };
  const kept = [{ _key: 'a', _source: 'C1', 'Thread ID': 'a', Messages: 2, 'Action Item': 'Reply' }];
  const append = build({ spec, rows: kept, schedule: { cadence: 'daily', at: '07:00', mode: 'append' } });
  const db = fakeDb();
  assert.equal(await H.runBuild({ db, build: append, read: async () => ({ ok: true, structured: {} }) }), 'ok');
  assert.equal(stored(db)[0].p_outcome, 'ok');
  assert.equal(stored(db)[0].p_note, 'Nothing new.');
  assert.deepEqual(stored(db)[0].p_rows, kept, 'rows already there stay as they were');
  const text = fakeDb();
  assert.equal(await H.runBuild({ db: text, build: append, read: async () => ({ ok: true, text: '{}' }) }), 'ok');
  const prose = fakeDb();
  assert.equal(await H.runBuild({ db: prose, build: append, read: async () => ({ ok: true, text: 'plain prose' }) }), 'failed', 'an unreadable answer is still a failure');
  for (const structured of [{ threads: [42] }, { threads: 'unavailable' }]) {
    const bad = fakeDb();
    assert.equal(await H.runBuild({ db: bad, build: append, read: async () => ({ ok: true, structured }) }), 'failed', 'a malformed answer is not a quiet day');
    assert.equal(stored(bad)[0].p_rows, null);
  }
  const refresh = fakeDb();
  assert.equal(await H.runBuild({ db: refresh, build: { ...append, schedule: { ...append.schedule, mode: 'refresh' } }, read: async () => ({ ok: true, structured: {} }) }), 'failed');
  assert.equal(stored(refresh)[0].p_rows, null);
});

test('a refused answer is recorded with what was wrong, not a generic note', async () => {
  const columns = [{ name: 'Subject', field: 'subject' }];
  const appBuild = build({ spec: { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads' }], blocks: [{ type: 'grid', source: 'C1', key: 'id', rows_path: 'threads', columns }] } });
  const db = fakeDb();
  assert.equal(await H.runBuild({ db, build: appBuild, read: async () => ({ ok: true, structured: { threads: [{ id: 'x', other: 1 }] } }) }), 'failed');
  assert.match(stored(db)[0].p_note, /expected grid fields/);
});

// ── Replies about each row ────────────────────────────────────────────────
const POSQL = 'select po_name, sent_to, sent_at from late_pos';
const poCols = [{ name: 'PO', type: 'text', field: 'po_name' }, { name: 'Sent to', type: 'text', field: 'sent_to' }, { name: 'Sent', type: 'date', field: 'sent_at' }, { name: 'Vendor said', type: 'text' }, { name: 'New date', type: 'date' }];
const REPLIES = { connection: 'Gmail', to: 'Sent to', name: 'PO', since: 'Sent', words: 'Vendor said', date: 'New date' };
const late = (over = {}) => build({ spec: { sources: [{ id: 'R1', kind: 'sql', sql: POSQL }], blocks: [{ type: 'grid', title: 'Late', source: 'R1', key: 'po_name', columns: poCols, replies: REPLIES }] }, rows: [], ...over });
const POS = { [POSQL]: [{ po_name: 'PO-7', sent_to: 'mia@harbor.example', sent_at: '2026-12-20T10:00:00Z' }, { po_name: 'PO-8', sent_to: 'mia@harbor.example', sent_at: '2026-12-20T10:00:00Z' }] };
const answers = (calls) => async (q) => { calls.push(q); return { ok: true, structured: q.args.query.includes('"PO-7"') ? { threads: [{ messages: [{ subject: 'Re: PO-7', snippet: 'PO-7 arrives Jan 19', sender: 'mia@harbor.example', date: '2026-12-22T10:00:00Z' }] }] } : {} }; };

test('a run reads the rows from SILO and looks for each one\'s answer in the owner\'s own mailbox', async () => {
  const db = fakeDb({ reads: POS }), calls = [];
  assert.equal(await H.runBuild({ db, build: late(), read: answers(calls) }), 'ok');
  const [s] = stored(db);
  assert.deepEqual(s.p_rows.map((r) => [r._key, r['Vendor said'], r['New date']]), [['PO-7', 'PO-7 arrives Jan 19', '2027-01-19'], ['PO-8', '', '']]);
  assert.equal(s.p_note, 'Refreshed 2 rows. 1 new reply.');
  assert.ok(calls.length === 2 && calls.every((c) => c.toolName === 'search_threads' && c.label === 'Gmail' && c.userId === OWNER && c.rows[0].id === 'c1'));
  // Nothing but its own rows is ever written, and nothing is sent.
  assert.deepEqual([...new Set(db.calls.map(([n]) => n))].sort(), ['silo_actions_enabled', 'silo_build_owner_connections', 'silo_build_read_as_owner', 'silo_build_store_run_v2']);
});

test('which message an answer came in stays with the row, also when the words are the same', async () => {
  const run = async (rows, messages) => { const db = fakeDb({ reads: { [POSQL]: POS[POSQL].slice(0, 1) } }); await H.runBuild({ db, build: late({ rows }), read: async () => ({ ok: true, structured: { threads: [{ messages }] } }) }); return stored(db)[0].p_rows; };
  const mail = (day, id) => ({ ...(id ? { id } : {}), subject: 'Re: PO-7', snippet: 'PO-7 arrives Jan 8', sender: 'mia@harbor.example', date: `2026-12-${day}T10:00:00Z` });
  const one = await run([], [mail(22, 'm1')]); assert.equal(one[0]._look.id, 'm1');
  const again = await run(one, [mail(22, 'm1')]); assert.deepEqual(again, one, 'the same one leaves the row as it was');
  const next = await run(again, [mail(22, 'm1'), mail(24, 'm2')]); assert.deepEqual([next[0]._look.id, next[0]['Vendor said']], ['m2', 'PO-7 arrives Jan 8']);
  const bare = await run([], [mail(22)]); assert.ok(bare[0]._look.id.includes('2026-12-22T10:00:00Z'), 'without an id, when and by whom');
});

test('what the person typed in a reply column stays', async () => {
  const db = fakeDb({ reads: POS });
  await H.runBuild({ db, build: late({ rows: [{ _key: 'PO-7', PO: 'PO-7', 'Vendor said': 'I called them', 'New date': '' }] }), read: answers([]) });
  assert.deepEqual([stored(db)[0].p_rows[0]['Vendor said'], stored(db)[0].p_rows[0]['New date']], ['I called them', '2027-01-19']);
});

test('a mailbox that cannot be searched: the rows are stored, what was found stays, and the run says so', async () => {
  const db = fakeDb({ reads: POS }), had = { 'Vendor said': 'arrives Jan 19' };
  const read = async () => { throw new Error('Gmail needs signing in again before SILO can read it.'); };
  assert.equal(await H.runBuild({ db, build: late({ rows: [{ _key: 'PO-7', PO: 'PO-7', ...had, _ai: had, _look: { of: R.askedOf({ PO: 'PO-7', 'Sent to': 'mia@harbor.example', Sent: '2026-12-20T10:00:00Z' }, REPLIES), at: 1 } }] }), read }), 'partial');
  const [s] = stored(db);
  assert.deepEqual([s.p_outcome, s.p_rows.length, s.p_rows[0]['Vendor said'], s.p_note], ['partial', 2, 'arrives Jan 19', 'Refreshed 2 rows. Gmail could not be searched for 2 rows.']);
});

test('an order sent again, or not sent any more, loses the old answer even when the mailbox cannot be searched', async () => {
  const had = { 'Vendor said': 'arrives Jan 19', 'New date': '2027-01-19' }, was = { _key: 'PO-7', PO: 'PO-7', 'Sent to': 'mia@harbor.example', Sent: '2026-12-20T10:00:00Z', ...had, _ai: had };
  was._look = { of: R.askedOf(was, REPLIES), at: 1 };
  for (const sent_at of [null, '2026-12-26T10:00:00Z']) {
    const db = fakeDb({ reads: { [POSQL]: [{ po_name: 'PO-7', sent_to: 'mia@harbor.example', sent_at }] } });
    await H.runBuild({ db, build: late({ rows: [was] }), read: async () => { throw new Error('down'); } });
    const [r] = stored(db)[0].p_rows;
    assert.deepEqual([r['Vendor said'], r['New date'], r._ai], ['', '', undefined], String(sent_at));
  }
});

test('the owner refreshed while it ran: the newer read and answer stand, and what they only typed does not stop it', async () => {
  const at = { _key: 'PO-7', PO: 'PO-7', 'Sent to': 'mia@harbor.example', Sent: '2026-12-20T10:00:00Z', 'Vendor said': '', 'New date': '' };
  const said = (r, words, when) => { const x = { ...r, 'Vendor said': words, _ai: { 'Vendor said': words } }; x._look = { of: R.askedOf(x, REPLIES), at: when }; return x; };
  const POS7 = { [POSQL]: POS[POSQL].slice(0, 1) }, base = late({ rows: [said(at, 'older', 1)] });
  // Sent again and cleared; and the same email with a newer answer.
  const again = { ...at, Sent: '2026-12-26T10:00:00Z' };
  for (const rows of [[again], [said(at, 'newest', 5)]]) {
    const db = fakeDb({ reads: POS7, latest: { version: 4, spec: base.spec, schedule: base.schedule, rows } });
    assert.equal(await H.runBuild({ db, build: base, read: answers([]) }), 'skipped');
    assert.equal(stored(db).at(-1).p_rows, null);
  }
  const typed = fakeDb({ reads: POS7, latest: { version: 4, spec: base.spec, schedule: base.schedule, rows: [{ ...said(at, 'older', 1), 'New date': '2027-03-01' }] } });
  assert.equal(await H.runBuild({ db: typed, build: base, read: answers([]) }), 'ok');
  assert.deepEqual([stored(typed).at(-1).p_rows[0]['Vendor said'], stored(typed).at(-1).p_rows[0]['New date']], ['PO-7 arrives Jan 19', '2027-03-01']);
});

test('a list longer than one look: the next run starts with the rows this one left', async () => {
  const many = Array.from({ length: 45 }, (_, i) => ({ po_name: 'PO-' + (100 + i), sent_to: 'mia@harbor.example', sent_at: new Date(Date.UTC(2026, 10, 1 + i)).toISOString() }));
  const seen = [], read = async (q) => { seen.push(/"(PO-\d+)"/.exec(q.args.query)[1]); return { ok: true, structured: {} }; };
  const one = fakeDb({ reads: { [POSQL]: many } });
  assert.equal(await H.runBuild({ db: one, build: late(), read, clock: () => 1000 }), 'ok');
  assert.equal(stored(one)[0].p_note, 'Refreshed 45 rows. 5 rows searched next time.');
  await H.runBuild({ db: fakeDb({ reads: { [POSQL]: many } }), build: late({ rows: stored(one)[0].p_rows }), read, clock: () => 2000 });
  assert.equal(new Set(seen).size, 45);
});

test('the person stopped it looking while it ran: the answers are not laid in', async () => {
  const base = late(), spec = structuredClone(base.spec); delete spec.blocks[0].replies;
  const db = fakeDb({ reads: POS, latest: { version: 4, spec, schedule: base.schedule, rows: [] } });
  assert.equal(await H.runBuild({ db, build: base, read: answers([]) }), 'skipped');
  assert.equal(stored(db).at(-1).p_rows, null);
});

const BOX = 'cccccccc-0000-4000-8000-000000000001';
const mailBuild = (source = {}, over = {}) => build({ schedule: { cadence: 'daily', at: '07:00', mode: 'append' }, rows: [],
  spec: { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', connection_id: BOX, tool: 'search_threads', arguments: { query: 'invoice' }, ...source }],
    blocks: [{ type: 'grid', source: 'C1', key: 'id', rows_path: 'threads', columns: [{ name: 'Subject', type: 'text', field: 'subject' }], detail: { tool: 'get_thread', argument: 'threadId', text: 'body' } }] }, ...over });

test('bound to one mailbox, every read names that one, never only its name', async () => {
  const seen = [], read = async (q) => { seen.push([q.toolName, q.connectionId]); return q.toolName === 'get_thread' ? { ok: true, structured: { body: 'Full words' } } : { ok: true, structured: { threads: [{ id: 't1', subject: 'Invoice' }] } }; };
  await H.runBuild({ db: fakeDb(), build: mailBuild(), read });
  assert.deepEqual(seen, [['search_threads', BOX], ['get_thread', BOX]]);
  seen.length = 0;
  const b = late(); b.spec.blocks[0].replies = { ...REPLIES, connection_id: BOX };
  await H.runBuild({ db: fakeDb({ reads: POS }), build: b, read });
  assert.ok(seen.length && seen.every((x) => x[1] === BOX));
});

test('the mailbox is gone and a shared one has its name: the run fails and nothing is read', async () => {
  const db = fakeDb();
  assert.equal(await H.runBuild({ db, build: mailBuild(), fetchImpl: async () => { throw new Error('read'); }, now: () => new Date() }), 'failed');
  assert.match(stored(db)[0].p_note, /No connected system called "Gmail"/);
});

test('an app\'s list is read page after page, up to what the source allows, and the rest is said', async () => {
  const mail = (n) => async (q) => {
    if (q.toolName !== 'search_threads') return { ok: true, structured: { body: 'x' } };
    const at = Number(q.args.pageToken || 0), threads = Array.from({ length: Math.min(50, n - at) }, (_, i) => ({ id: 't' + (at + i), subject: 'S' + (at + i) }));
    return { ok: true, structured: { threads, ...(at + 50 < n ? { nextPageToken: String(at + 50) } : {}) } };
  };
  const all = fakeDb();
  assert.equal(await H.runBuild({ db: all, build: mailBuild({ pages: 4 }), read: mail(120) }), 'ok');
  assert.equal(new Set(stored(all)[0].p_rows.map((r) => r._key)).size, 120);
  const some = fakeDb();
  assert.equal(await H.runBuild({ db: some, build: mailBuild({ pages: 2 }), read: mail(120) }), 'partial');
  assert.equal(stored(some)[0].p_rows.length, 100);
  assert.match(stored(some)[0].p_note, /More than 100 matched, not all were read\./);
});
