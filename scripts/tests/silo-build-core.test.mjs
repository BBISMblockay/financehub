// The build core (supabase/functions/_shared/silo-build-core.mjs) and its
// verbatim browser copy (v2/silo-build-core.mjs): one merge rule everywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as C from '../../supabase/functions/_shared/silo-build-core.mjs';

test('the canvas copy is byte-for-byte the shared core', async () => {
  const a = await readFile(new URL('../../supabase/functions/_shared/silo-build-core.mjs', import.meta.url), 'utf8');
  const b = await readFile(new URL('../../v2/silo-build-core.mjs', import.meta.url), 'utf8');
  assert.equal(b, a, 'cp supabase/functions/_shared/silo-build-core.mjs v2/silo-build-core.mjs');
});

test('rows come from the first array of objects, keyed by their own id', () => {
  const cols = [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'From', type: 'text', field: 'from.email' }, { name: 'Status', type: 'choice' }];
  const rows = C.rowsFromSource(C.findRows({ result: { threads: [{ id: 'a', subject: 'Hi', from: { email: 'b@x' } }, { id: 'a', subject: 'dup' }, { threadId: 'z', subject: 'Z' }] } }), { columns: cols, source: 'C1' });
  assert.deepEqual(rows, [{ _key: 'a', _source: 'C1', Subject: 'Hi', From: 'b@x' }, { _key: 'z', _source: 'C1', Subject: 'Z', From: '' }]);
});

test('refresh keeps own columns by key and the person\'s added rows; append adds only new keys first', () => {
  const cols = [{ name: 'Bill', field: 'title' }, { name: 'Status' }];
  const cur = [{ _key: '1', Bill: 'a', Status: 'Done' }, { _key: 'm', _manual: true, Bill: 'mine', Status: '' }];
  const r = C.mergeRows(cur, [{ _key: '2', Bill: 'b' }, { _key: '1', Bill: 'a2' }], cols, 'refresh');
  assert.deepEqual(r.rows.map((x) => [x._key, x.Bill, x.Status]), [['2', 'b', ''], ['1', 'a2', 'Done'], ['m', 'mine', '']]);
  assert.equal(r.added, 1);
  const a = C.mergeRows(cur, [{ _key: '1', Bill: 'changed' }, { _key: '3', Bill: 'c' }], cols, 'append');
  assert.deepEqual(a.rows.map((x) => [x._key, x.Bill]), [['3', 'c'], ['1', 'a'], ['m', 'mine']]);
});

test('a rename keeps the values; a removed column goes', () => {
  const out = C.reshapeRows([{ _key: '1', Owner: 'Jo', Old: 'x' }], [C.cleanColumn({ name: 'Assignee', from: 'Owner' })]);
  assert.deepEqual(out, [{ _key: '1', Assignee: 'Jo' }]);
});

test('columns and schedules are cleaned', () => {
  assert.equal(C.cleanColumn({ name: '_key' }), null);
  assert.deepEqual(C.cleanColumn({ name: 'S', type: 'choice' }), { name: 'S', type: 'choice', options: ['Open', 'Done'] });
  assert.equal(C.cleanColumn({ name: 'X', field: 'a;drop' }).field, undefined);
  assert.equal(C.cleanSchedule({ cadence: 'hourly' }), null);
  assert.deepEqual(C.cleanSchedule({ cadence: 'daily', at: '25:00', mode: 'append' }), { cadence: 'daily', at: '07:00', mode: 'append' });
  assert.equal(C.scheduleLabel({ cadence: 'weekdays', at: '07:00', mode: 'append' }), 'Every weekday 7:00 AM · adds new rows');
});

test('shared grid parser accepts actual JSON rows, never guesses missing or malformed rows', () => {
  const example = { threads: [{ id: 'a', subject: 'Hi' }] };
  assert.deepEqual(C.appResultRows({ structured: example }, 'threads'), example.threads);
  assert.deepEqual(C.appResultRows({ structured: null, text: JSON.stringify(example) }), example.threads);
  assert.deepEqual(C.appResultRows({ structured: { threads: [] } }, 'threads'), []);
  assert.deepEqual(C.appResultRows({ text: '[]' }), []);
  assert.deepEqual(C.appResultRows({ structured: {} }, null, {}, { allowEmpty: true }), [], 'an append read takes {} as no matches');
  assert.deepEqual(C.appResultRows({ structured: { threads: [] } }, null, {}, { allowEmpty: true }), []);
  assert.throws(() => C.appResultRows({ structured: {} }), /existing rows were kept/, 'a replacing read still fails closed on {}');
  assert.throws(() => C.appResultRows({ text: 'prose' }, null, {}, { allowEmpty: true }), /existing rows were kept/, 'unparseable is never empty');
  for (const structured of [{ threads: [42] }, { threads: 'unavailable' }, { error: 'quota' }, { threads: [], nextPageToken: 'x' }])
    assert.throws(() => C.appResultRows({ structured }, null, {}, { allowEmpty: true }), /existing rows were kept/, 'malformed is not empty: ' + JSON.stringify(structured));
  assert.throws(() => C.appResultRows({ structured: [{ id: 1 }] }, 'threads', {}, { allowEmpty: true }), /existing rows were kept/, 'a named path that is not a list still fails');
  assert.throws(() => C.appResultRows({ structured: [{ id:'wrong', value:'other' }] }, null, {columns:[{field:'subject'}],key:'id'}), /existing rows were kept/);
  assert.throws(() => C.appResultRows({ structured: [{ subject:'a' }] }, null, {columns:[{field:'subject'}],key:'id'}), /existing rows were kept/);
  for (const [reply, path] of [
    [{ text: 'unavailable' }, null], [{ structured: null }, 'threads'],
    [{ structured: { threads: [] } }, null], [{ structured: example }, 'missing'],
    [{ structured: { threads: [42, { id: 'a' }] } }, 'threads'],
    [{ structured: { threads: 'nothing' } }, 'threads'],
  ]) assert.throws(() => C.appResultRows(reply, path), /existing rows were kept/);
});

test('manual refresh preserves user rows on an invalid app result; text JSON works again', async () => {
  const { refresh } = await import('../../v2/silo-builds.mjs');
  const columns = [{ name: 'Subject', field: 'subject' }, { name: 'Status' }, { name: 'Notes' }];
  const build = { spec: { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads' }], blocks: [{ type: 'grid', source: 'C1', rows_path: 'threads', key: 'id', columns }] }, rows: [{ _key: 'a', _source: 'C1', Subject: 'Original', Status: 'Done', Notes: 'Mine' }], schedule: { mode: 'refresh' } };
  const o = { db: { auth: { getSession: async () => ({data:{session:{access_token:'fixture'}}}) } }, functionsUrl: 'https://test.invalid' };
  const before = structuredClone(build.rows);
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, text: 'unreadable' }));
    const broken = await refresh(build, o, { withApps: true });
    assert.match(broken.gridError, /existing rows were kept/);
    assert.deepEqual(build.rows, before);
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, text: JSON.stringify({ threads: [{ id:'a', subject:'Updated' }] }) }));
    const corrected = await refresh(build, o, { withApps: true });
    assert.equal(corrected.gridError, null);
    assert.deepEqual(build.rows, [{ ...before[0], Subject:'Updated' }]);
  } finally { globalThis.fetch = original; }
});

test('a partially shaped app collection is refused as a whole; explicit null is legitimate', () => {
  const grid = {columns:[{field:'subject'},{field:'from'},{name:'Status'}],key:'id'};
  assert.throws(() => C.appResultRows({structured:{threads:[{id:'a',subject:'Updated',from:'x'},{id:'b',subject:'Other'}]}},'threads',grid),/existing rows were kept/);
  assert.deepEqual(C.appResultRows({structured:{threads:[{id:'a',subject:'Updated',from:null}]}},'threads',grid),[{id:'a',subject:'Updated',from:null}]);
});

test('manual refresh rejects mixed valid and malformed rows rather than blanking a previous subject', async () => {
  const { refresh } = await import('../../v2/silo-builds.mjs');
  const columns=[{name:'Subject',field:'subject'},{name:'Status'}];
  const build={spec:{sources:[{id:'C1',kind:'app',connection:'Gmail',tool:'search_threads'}],blocks:[{type:'grid',source:'C1',key:'id',rows_path:'threads',columns}]},rows:[{_key:'a',_source:'C1',Subject:'Old A',Status:'Done'},{_key:'b',_source:'C1',Subject:'Old B',Status:'Open'}],schedule:{mode:'refresh'}};
  const before=structuredClone(build.rows);
  const original=globalThis.fetch;
  try {
    globalThis.fetch=async()=>new Response(JSON.stringify({ok:true,structured:{threads:[{id:'a',subject:'Updated'},{id:'b',status:'Done'}]}}));
    const o={db:{auth:{getSession:async()=>({data:{session:{access_token:'fixture'}}})}},functionsUrl:'https://test.invalid'};
    const out=await refresh(build,o,{withApps:true});
    assert.match(out.gridError,/existing rows were kept/);
    assert.deepEqual(build.rows,before);
  } finally { globalThis.fetch=original; }
});

// A change to a build (applyRevision, v2/silo-builds.mjs). 2026-12-28: a change
// to a tracker read Gmail again, and the one email it found replaced every row.
const { applyRevision, normalise } = await import('../../v2/silo-builds.mjs');
const APP = { id: 'C1', kind: 'app', connection: 'Mail', tool: 'search', arguments: { q: 'a' } };
const made = (columns, rows, { schedule, source = APP, key = 'id', ...more } = {}) => normalise({ title: 'T', rows, schedule, ...more,
  spec: { sources: source ? [source] : [], blocks: [{ type: 'grid', title: 'T', ...(source ? { source: source.id } : {}), ...(key ? { key } : {}), columns }] } });
const SUBJ = { name: 'Subject', field: 'subject' }, BODY = { name: 'Body', field: 'body' }, NOTE = { name: 'Notes' };
const gridOf = (b) => b.spec.blocks[0];

test('a change that reads again keeps the rows its read did not find, in every mode', () => {
  const rows = [{ _key: 'a', Subject: 'A', Notes: 'typed' }, { _key: 'b', Subject: 'B', Notes: '' }, { _key: 'c', Subject: 'C', Notes: '' }, { _key: 'm', _manual: true, Subject: 'mine', Notes: '' }];
  const read = [{ _key: 'c', Subject: 'C', Body: 'text c' }, { _key: 'd', Subject: 'D', Body: 'text d' }];
  for (const schedule of [undefined, { cadence: 'daily', at: '07:00', mode: 'refresh' }, { cadence: 'daily', at: '07:00', mode: 'append' }]) {
    const out = applyRevision(made([SUBJ, NOTE], rows, { schedule }), made([SUBJ, BODY, NOTE], read), 'revise');
    const by = Object.fromEntries(out.rows.map((r) => [r._key, r]));
    assert.deepEqual(Object.keys(by).sort(), ['a', 'b', 'c', 'd', 'm'], JSON.stringify(schedule));
    assert.equal(by.a.Notes, 'typed'); assert.equal(by.c.Body, 'text c'); assert.equal(by.d.Body, 'text d');
  }
});

test('more than 30 rows: the new rows and the new column still arrive', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ _key: 'k' + i, Subject: 'S' + i, Notes: 'n' + i }));
  const out = applyRevision(made([SUBJ, NOTE], rows, { schedule: { cadence: 'daily', mode: 'append' } }), made([SUBJ, BODY, NOTE], [{ _key: 'k3', Subject: 'S3', Body: 'x' }, { _key: 'new', Subject: 'N', Body: 'y' }]), 'revise');
  assert.equal(out.rows.length, 41);
  assert.deepEqual(out.rows.find((r) => r._key === 'k3'), { _key: 'k3', Subject: 'S3', Body: 'x', Notes: 'n3' });
});

test('a refreshing build that now reads something else drops only rows nobody typed in', () => {
  const rows = [{ _key: 'a', Subject: 'A', Notes: 'typed' }, { _key: 'b', Subject: 'B', Notes: '' }];
  const out = applyRevision(made([SUBJ, NOTE], rows), made([SUBJ, NOTE], [{ _key: 'c', Subject: 'C' }], { source: { ...APP, arguments: { q: 'other' } } }), 'revise');
  assert.deepEqual(out.rows.map((r) => r._key), ['c', 'a']);
});

test('a column typed in is never handed to the source', () => {
  const base = made([SUBJ, NOTE], [{ _key: 'a', Subject: 'A', Notes: 'mine' }]);
  const same = applyRevision(base, made([SUBJ, { name: 'Notes', field: 'body' }], [{ _key: 'a', Subject: 'A', Notes: 'from mail' }]), 'revise');
  assert.deepEqual(gridOf(same).columns.map((c) => [c.name, c.field]), [['Subject', 'subject'], ['Notes', undefined], ['Notes (source)', 'body']]);
  assert.deepEqual(same.rows, [{ _key: 'a', Subject: 'A', Notes: 'mine', 'Notes (source)': 'from mail' }]);
  const renamed = applyRevision(base, made([SUBJ, { name: 'Body', field: 'body', from: 'Notes' }], [{ _key: 'a', Subject: 'A', Body: 'from mail' }]), 'revise');
  assert.deepEqual(renamed.rows, [{ _key: 'a', Subject: 'A', Notes: 'mine', Body: 'from mail' }]);
});

test('a written list loses a row only when the change names it', () => {
  const base = made([{ name: 'Step' }, NOTE], [{ _key: 'r1', _manual: true, Step: 'One', Notes: 'x' }, { _key: 'r2', _manual: true, Step: 'Two', Notes: '' }, { _key: 'r3', _manual: true, Step: 'Three', Notes: '' }], { source: null, key: null });
  const out = applyRevision(base, made([{ name: 'Step' }, NOTE], [{ _key: 'r3', _manual: true, Step: 'Three', Notes: 'done' }], { source: null, key: null, removed_rows: ['r2'] }), 'revise');
  assert.deepEqual(out.rows.map((r) => [r._key, r.Notes]), [['r3', 'done'], ['r1', 'x']]);
  assert.deepEqual(out.removed_rows, ['r2'], 'kept out of the draft\'s next read too');
});

test('a changed statement keeps knowing rows by the key it still selects', () => {
  const sql = (s) => ({ id: 'R1', kind: 'sql', sql: s });
  const base = made([SUBJ, NOTE], [{ _key: 'a', Subject: 'A', Notes: 'x' }], { source: sql('select po_id, subject from t'), key: 'po_id' });
  assert.equal(gridOf(applyRevision(base, made([SUBJ, BODY, NOTE], undefined, { source: sql('select po_id, subject, body from t'), key: null }), 'revise')).key, 'po_id');
  assert.equal(gridOf(applyRevision(base, made([SUBJ, BODY, NOTE], undefined, { source: sql('select vendor, subject from t'), key: null }), 'revise')).key, undefined);
});

test('choices make a choice column, whatever the answer called it', () => {
  for (const type of ['dropdown', 'text', undefined, 'choice'])
    assert.deepEqual(C.cleanColumn({ name: 'Status', type, options: ['New', 'Done'] }), { name: 'Status', type: 'choice', options: ['New', 'Done'] });
  assert.equal(C.cleanColumn({ name: 'Body', type: 'text' }).type, 'text');
  assert.equal(C.cleanColumn({ name: 'Due', type: 'date', options: ['x'] }).type, 'date');
});

test('which typed lines are about the open build', async () => {
  const { changeOf, mayChange } = await import('../../v2/silo-builds.mjs');
  for (const q of ['Have SILO fill Action Item', 'add a due date column']) assert.equal(mayChange(q), true, q);
  for (const q of ['open sales week', 'how did hoodies do', 'set it to what?']) assert.equal(mayChange(q), false, q);
  const b = made([SUBJ, NOTE, { name: 'Action Item' }], []);
  for (const q of ['Make Status a dropdown: New, Waiting, Done', 'please add a due date column', 'put overdue rows on top', 'add a chart of rows by owner', 'make Status a dropdown in this tracker', 'please add a column to the tracker',
    'Have SILO fill Action Item from each email, and start Status as New.', 'start Action Item blank']) assert.equal(changeOf(q, b), 'change', q);
  for (const q of ['add the description or notes containing the actual email content', 'change this to weekly', 'make a tracker of open POs', 'show me a table of late shipments', 'add another tracker for Jenny',
    'SILO should write the Action Item', 'Write notes for the ops call']) assert.equal(changeOf(q, b), 'maybe', q);
  for (const q of ['add a task for Jenny to call the factory', 'what is overdue in the tracker?', 'which rows are late', 'create a purchase order', 'have SILO email Jenny', 'write an email about the status', "Write an action item list for Monday's meeting"]) assert.equal(changeOf(q, b), '', q);
});

// ── Trackers that fill themselves ─────────────────────────────────────────
const ACT = { name: 'Action', type: 'text', fill: 'What to do' }, STAT = { name: 'Status', type: 'choice', options: ['New', 'Done'], start: 'New' };
const COLS = [{ name: 'Subject', type: 'text', field: 'subject' }, ACT, STAT, { name: 'Notes', type: 'text' }];

test('a new row starts with its columns\' values and waits for SILO; a row already here is left as it is', () => {
  const was = [{ _key: 'a', Subject: 'A', Action: '', Status: '', Notes: 'x' }];
  const inc = [{ _key: 'b', _source: 'C1', Subject: 'B' }, { _key: 'a', _source: 'C1', Subject: 'A2' }];
  for (const mode of ['append', 'refresh']) {
    const rows = C.mergeRows(was, inc, COLS, mode).rows, b = rows.find((r) => r._key === 'b'), a = rows.find((r) => r._key === 'a');
    assert.deepEqual([b.Status, b._due], ['New', { n: 0 }], mode);
    assert.deepEqual([a.Status, a._due, a.Notes], ['', undefined, 'x'], mode);
  }
  const later = C.mergeRows([{ _key: 'b', Subject: 'B', Action: 'Pay', _ai: { Action: 'Pay' }, _full: 'words', Status: 'New' }], inc, COLS, 'refresh').rows[0];
  assert.deepEqual([later._ai, later._full, later._due], [{ Action: 'Pay' }, 'words', undefined], 'a refresh keeps what was filled and asks nothing again');
  assert.equal(C.newRow({ _key: '#3' }, COLS)._due, undefined, 'a row with no key of its own cannot be found again');
  assert.equal(C.newRow({ _key: 'm1', _manual: true }, COLS)._due, undefined);
});

test('SILO writes only in a blank cell, only what the column holds, and it is remembered as its own', () => {
  const cols = [ACT, { name: 'Due', type: 'date', fill: 'd' }, { name: 'Kind', type: 'choice', options: ['Bill', 'PO'], fill: 'k' }, { name: 'Link', type: 'link', fill: 'l' }];
  const rows = [{ _key: 'a', _due: { n: 0 }, Action: 'mine' }, { _key: 'b', _due: { n: 0, cols: ['Due'] } }, { _key: 'c' }];
  const cells = { Action: 'Ship it', Due: '2027-02-30', Kind: 'bill', Link: 'javascript:alert(1)' };
  const out = C.applyFill(rows, cols, { a: { cells }, b: { cells: { ...cells, Due: '2027-02-01' } }, c: { cells } });
  assert.deepEqual(out.rows[0], { _key: 'a', Action: 'mine', Kind: 'Bill', _ai: { Kind: 'Bill' } });
  assert.deepEqual(out.rows[1], { _key: 'b', Due: '2027-02-01', _ai: { Due: '2027-02-01' } }, 'only the columns it was asked for');
  assert.deepEqual([out.rows[2], out.filled], [{ _key: 'c' }, 2], 'a row nobody asked about is not touched');
  assert.equal(C.siloWrote(out.rows[0], 'Kind'), true);
  assert.equal(C.siloWrote({ ...out.rows[0], Kind: 'PO' }, 'Kind'), false, 'edited, it is the person\'s');
});

test('a row that cannot be read is tried three times, then says so', () => {
  let rows = [{ _key: 'a', _due: { n: 0 } }, { _key: 'b', _due: { n: 0 } }];
  for (const n of [1, 2]) { rows = C.applyFill(rows, [ACT], { a: { n, why: 'Could not be read' } }).rows; assert.equal(rows[0]._due.n, n); }
  assert.deepEqual(C.dueRows(rows).map((r) => r._key), ['b', 'a'], 'the others go first');
  rows = C.applyFill(rows, [ACT], { a: { n: 3, why: 'Could not be read' } }).rows;
  assert.deepEqual([rows[0]._due, rows[0]._miss], [undefined, 'Could not be read']);
  assert.deepEqual(C.askFill(rows, [ACT], ['Action']).rows[0], { _key: 'a', _due: { n: 0, cols: ['Action'] } }, 'asked again, it is tried again');
});

test('rows already here fill only when asked, and only where blank', () => {
  const out = C.askFill([{ _key: 'a', Action: 'mine', Status: '' }, { _key: 'b', Action: '', Status: 'Done' }], COLS, ['Action', 'Status']);
  assert.deepEqual(out.rows, [{ _key: 'a', Action: 'mine', Status: 'New' }, { _key: 'b', Action: '', Status: 'Done', _due: { n: 0, cols: ['Action'] } }]);
});

test('the order on screen: finished last, blanks after dates, a dropdown by its own order', () => {
  const rows = [{ d: '2027-03-01', s: 'Late' }, { d: '', s: 'New' }, { d: '2026-01-01', s: 'Done' }, { d: '2026-02-01', s: 'New' }];
  const cols = [{ name: 'd', type: 'date' }, { name: 's', type: 'choice', options: ['New', 'Late', 'Done'] }];
  const over = (r) => r.s === 'Done';
  assert.deepEqual(C.sortedIndexes(rows, cols, { column: 'd', dir: 'asc' }, over), [3, 0, 1, 2]);
  assert.deepEqual(C.sortedIndexes(rows, cols, { column: 'd', dir: 'desc' }, over), [0, 3, 1, 2]);
  assert.deepEqual(C.sortedIndexes(rows, cols, { column: 's', dir: 'asc' }), [1, 3, 0, 2]);
  assert.deepEqual(C.sortedIndexes(rows, cols, { column: 'gone' }, over), [0, 1, 2, 3]);
});

test('a full message reads as words, with its signature and earlier replies apart and nothing dropped', () => {
  assert.equal(C.detailText({ structured: { messages: [{ t: 'old' }, { t: '<p>Hi &amp; bye</p><script>x()</script><br>Two' }] } }, { text: 'messages.last.t' }), 'Hi & bye\n\nTwo');
  assert.equal(C.detailText({ text: '{"a":{"b":"words"}}' }, { text: 'a.b' }), 'words');
  assert.equal(C.detailText({ structured: { a: 1 } }, { text: 'a' }), '');
  const m = C.splitMessage('Please ship.\n\nThanks,\nBrett\nACME\n\nOn Mon, Dec 28, 2026 at 9:00 AM Jen wrote:\n> old');
  assert.deepEqual(m, { body: 'Please ship.', signature: 'Thanks,\nBrett\nACME', earlier: 'On Mon, Dec 28, 2026 at 9:00 AM Jen wrote:\n> old' });
  assert.deepEqual(C.splitMessage('> only a quote'), { body: '> only a quote', signature: '', earlier: '' });
  assert.deepEqual(C.splitMessage('Thanks!'), { body: 'Thanks!', signature: '', earlier: '' });
});

test('who sent a row comes from the source\'s own sender field, whatever the column is called', () => {
  const who = (field, value) => C.rowSender({ X: value }, [{ name: 'X', field }]);
  assert.deepEqual(who('messages.0.sender', 'Jo Reed <Jo@Shop.co>'), { address: 'jo@shop.co', name: 'Jo Reed' });
  assert.deepEqual(who('from.email', 'jo@shop.co'), { address: 'jo@shop.co', name: '' });
  for (const [f, v] of [['to', 'pat@vendor.co'], ['subject', 'pat@vendor.co'], ['snippet', 'pat@vendor.co'], ['from', 'Jo Reed'], ['from', 'Ask pat@vendor.co about it'], [undefined, 'jo@shop.co']]) assert.equal(who(f, v), null, f + ' ' + v);
  assert.equal(C.rowSender({ From: 'pat@vendor.co', By: 'jo@shop.co' }, [{ name: 'From', field: 'to' }, { name: 'By', field: 'sender' }]).address, 'jo@shop.co');
});

test('an unmarked signature folds only when it is the sender\'s own; a request or someone else\'s details never do', () => {
  const ask = 'Please send the list by Friday, including\nany orders still open.', me = 'Jo Reed\njo@shop.co\n555 010 9999 (cell)';
  const jo = { address: 'jo@shop.co', name: 'Jo Reed' }, bare = { address: 'jo.reed@shop.co', name: '' };
  const cut = (t, who = jo) => { const m = C.splitMessage(t, who); return [m.body, m.signature]; };
  assert.deepEqual(cut(ask + '\n' + me), [ask, me]);
  assert.deepEqual(cut(ask + '\n\n' + me + '\n\nOn Mon, Dec 28, 2026 at 9:00 AM Pat wrote:\n> old'), [ask, me]);
  const wide = 'Jo Reed\nHead of Buying\nwww.shop.co\njo.reed@shop.co';
  assert.deepEqual(cut(ask + '\n' + wide, bare), [ask, wide], 'the address spells the name');
  assert.deepEqual(cut('One more thing.\nCall Jo\ncjo@shop.co', { address: 'cjo@shop.co', name: 'Chris Jo' }), ['One more thing.\nCall Jo', 'cjo@shop.co'], 'an initial and a surname prove no name');
  assert.deepEqual(cut('One more thing.\nCall Jo\ncalljo@shop.co', { address: 'calljo@shop.co', name: 'Cal Ljo Reed' }), ['One more thing.\nCall Jo', 'calljo@shop.co'], 'the given name is the one that counts');
  for (const [t, who] of [
    [ask + '\n' + me, null],
    ['Please call the vendor.\nPat Lee\npat@vendor.co\n555 010 1111'],
    ['Please call the vendor.\nPat Lee\npat@vendor.co\njo@shop.co'],
    ['Add us both to the list.\nJo Reed\njo@shop.co\npat@vendor.co'],
    ['Send the invoice to:\n' + me],
    ['Please send the invoice to jo@shop.co'],
    ['Please ring the site lead.\nJo Reed\n555 010 9999'],
    [me], ['\n' + me],
    ['Use my email and the link below.\njo@shop.co\nhttps://vendor.example/register/1042'],
    ['Use my email and this number.\njo@shop.co\n555 010 1111'],
  ]) assert.deepEqual(cut(t, who), [t.trim(), ''], t);
  // With no whole name above it, only the address goes; what stands over it stays.
  for (const said of ['One more thing.\nCall Jo', 'Hi there.\nPay the vendor today', 'Hi there.\nCall Pat', 'Use the portal to confirm.\nhttps://vendor.example/confirm/1042', 'Use the portal to confirm.\nhttps://vendor.example/confirm/1042\n', 'Ring the driver\n555 010 1111'])
    assert.deepEqual(cut(said + '\njo@shop.co'), [said.trim(), 'jo@shop.co'], said);
  assert.deepEqual(cut('Use the portal to confirm.\nhttps://vendor.example/confirm/1042\n\n' + me), ['Use the portal to confirm.\nhttps://vendor.example/confirm/1042', me]);
});

test('stored rows stay under their size: the oldest full texts go, never a cell', () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ _key: String(i), Notes: 'n' + i, _full: 'x'.repeat(1000) }));
  const out = C.fitRows(rows, 3600);
  assert.deepEqual(out.map((r) => !!r._full), [true, true, true, false, false, false]);
  assert.deepEqual(out.map((r) => r.Notes), rows.map((r) => r.Notes));
});

test('a column holds a start or a fill, never on a source column; the second read is only a tool, an argument and a path', () => {
  assert.deepEqual(C.cleanColumn({ name: 'S', type: 'choice', options: ['New'], start: 'new' }).start, 'New');
  assert.equal(C.cleanColumn({ name: 'S', type: 'choice', options: ['New'], start: 'Old' }).start, undefined);
  const src = C.cleanColumn({ name: 'S', type: 'text', field: 's', start: 'x', fill: 'y' });
  assert.deepEqual([src.start, src.fill], [undefined, undefined]);
  assert.deepEqual(C.cleanDetail({ tool: 'get_thread', argument: 'threadId', text: 'messages.last.body', arguments: { format: 'full', threadId: 'other' }, connection: 'Else' }),
    { tool: 'get_thread', argument: 'threadId', text: 'messages.last.body', arguments: { format: 'full' } });
  assert.equal(C.cleanDetail({ tool: 'x', argument: 'a b', text: 'c' }), null);
  assert.deepEqual(C.detailArguments({ argument: 'id', arguments: { format: 'full' } }, 7), { format: 'full', id: '7' });
});

test('a renamed column keeps what SILO wrote as SILO\'s, and what it still waits for', () => {
  const out = C.reshapeRows([{ _key: 'a', Action: 'Pay', _ai: { Action: 'Pay' }, _due: { n: 1, cols: ['Action'] } }], [{ name: 'To do', type: 'text', from: 'Action' }])[0];
  assert.deepEqual([out['To do'], out._ai, out._due], ['Pay', { 'To do': 'Pay' }, { n: 1, cols: ['To do'] }]);
  const gone = C.reshapeRows([{ _key: 'a', Action: 'Pay', _ai: { Action: 'Pay' }, _due: { n: 1, cols: ['Action'] } }], [{ name: 'Notes', type: 'text' }])[0];
  assert.deepEqual([gone._ai, gone._due], [undefined, undefined]);
});

test('what was typed is laid over what was saved meanwhile, cell by cell', async () => {
  const { laidOver } = await import('../../v2/silo-builds.mjs');
  const cols = [SUBJ, NOTE, { name: 'Owner', type: 'text' }];
  const row = (k, s, n, o, more) => ({ _key: k, Subject: s, Notes: n, Owner: o, ...more });
  const base = made(cols, [row('a', 'A', '', ''), row('b', 'B', '', ''), row('m1', '', 'by hand', '', { _manual: true })]);
  const mine = { ...structuredClone(base), rows: [row('a', 'A', 'typed', ''), row('b', 'B', '', ''), row('m2', '', 'added', '', { _manual: true })] };
  const now = made(cols, [row('n', 'New', '', ''), row('a', 'A2', '', 'Jen'), row('m1', '', 'by hand', '', { _manual: true })]);
  const out = laidOver(base, mine, now);
  assert.deepEqual(out.rows.map((r) => [r._key, r.Subject, r.Notes, r.Owner]), [['n', 'New', '', ''], ['a', 'A2', 'typed', 'Jen'], ['m2', '', 'added', '']],
    'the run\'s rows and values, their typing, their added row, their removed row; one the run took away stays away');
});

const MAIL = (over = {}) => ({ title: 'Mail', schedule: null, spec: {
  sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'from:brett newer_than:2d', max: 25 } }],
  blocks: [{ type: 'grid', source: 'C1', sort: { column: 'Due', dir: 'asc' }, columns: [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Due', type: 'date' },
    { name: 'Action', type: 'text', fill: 'What to do next.' }, { name: 'Status', type: 'choice', options: ['New', 'Done'], start: 'New' }] }], ...over } });
const said = (b) => Object.fromEntries(C.linesOf(b).map((l) => [l.key, l.text]));

test('a build with no words of its own says what it does, from its design', () => {
  assert.deepEqual(said(MAIL()), { purpose: '', reads: 'Gmail: from brett, the last 2 days.', shows: 'Subject, Due, Action and Status.', writes: 'Action: What to do next.',
    order: 'Due, earliest on top. Finished rows last.', runs: 'When you press Refresh. New rows start with Status New.' });
  const b = { ...MAIL({ sources: [{ id: 'S1', kind: 'sql', sql: 'with recent as (select * from public.silo_sales_v2) select * from recent join bank_balances_v b on true' }],
    blocks: [{ type: 'kpi', title: 'Cash', source: 'S1' }] }), schedule: { cadence: 'weekdays', at: '07:00', mode: 'append' } };
  assert.deepEqual(said(b), { purpose: '', reads: 'SILO: sales and bank balances.', shows: 'Cash.', runs: 'Every weekday at 7:00 AM. Adds new rows.' });
});

test('a search SILO cannot put wholly into words is shown as it is', () => {
  const reads = (query) => { const b = MAIL(); b.spec.sources[0].arguments.query = query; return said(b).reads; };
  assert.equal(reads('is:unread newer_than:1d subject:"past due"'), 'Gmail: about "past due", the last day, unread.');
  for (const q of ['from:brett -label:done', 'from:(brett OR dana)', 'samples from:brett']) assert.equal(reads(q), 'Gmail: ' + q + '.');
});

test('a line stands while its part does, and says what the part is once it changed another way', () => {
  const b = C.stampWords(MAIL({ words: { purpose: 'Nothing from Brett is missed.', reads: 'Emails from Brett, the last two days.', order: 'Most urgent first.', nope: 'x', runs: 7 } }));
  assert.deepEqual(Object.keys(b.spec.words), ['purpose', 'reads', 'order']);
  assert.equal(said(b).order, 'Most urgent first.');
  b.spec.blocks[0].sort = { column: 'Subject', dir: 'asc' };
  C.stampWords(b);
  assert.deepEqual([said(b).order, said(b).reads, said(b).purpose], ['Subject, A to Z. Finished rows last.', 'Emails from Brett, the last two days.', 'Nothing from Brett is missed.']);
  b.spec.blocks[0].sort = { dir: 'asc', column: 'Due' };
  assert.equal(said(b).order, 'Most urgent first.', 'back as it was, its words are true again');
});

test('a change: the person\'s own words stay word for word; the rest move only with their part', () => {
  const base = C.stampWords(MAIL({ words: { purpose: 'P', reads: 'Brett\'s mail', shows: 'The table', order: 'Soonest first' } }));
  const made = MAIL({ words: { purpose: 'P reworded', reads: 'Mail from Dana', shows: 'A table', order: 'By date' } });
  made.spec.sources[0].arguments.query = 'from:dana';
  assert.deepEqual(said(C.wordsAfter(base, made, { edited: { reads: 'whatever Dana sends' } })), { ...said(base), reads: 'whatever Dana sends' });
  const talked = MAIL({ words: { reads: 'Mail from Dana', shows: 'A table' } }); talked.spec.sources[0].arguments.query = 'from:dana';
  assert.deepEqual([said(C.wordsAfter(base, talked)).reads, said(talked).shows], ['Mail from Dana', 'The table']);
  const not = MAIL(); C.wordsAfter(base, not, { edited: { reads: 'my bank' }, undone: ['reads'] });
  assert.equal(said(not).reads, 'Brett\'s mail', 'what could not be done is not kept as if it were');
});

test('an order by choice is another order when the choices are put in another order', () => {
  const b = MAIL({ words: { order: 'High first.' } }), g = b.spec.blocks[0];
  g.columns.push({ name: 'Priority', type: 'choice', options: ['High', 'Low'] }); g.sort = { column: 'Priority', dir: 'asc' };
  C.stampWords(b);
  assert.equal(said(b).order, 'High first.');
  g.columns.at(-1).options = ['Low', 'High'];
  assert.equal(said(b).order, 'Priority, first choice on top. Finished rows last.');
});

test('a fill counts the rows it read and found nothing in, never one it could not read or a person filled', () => {
  const cols = [{ name: 'A', type: 'text', fill: 'x' }], due = (k, A = '') => ({ _key: k, A, _due: { n: 0 } });
  const r = C.applyFill([due('a'), due('b'), due('c'), due('d', 'typed'), due('e')], cols, { a: { cells: { A: 'Pay' } }, b: { cells: {} }, c: { n: 1, why: 'gone' }, d: { cells: {} } });
  assert.deepEqual([r.filled, r.empty], [1, 1]);
});

test('a line with every column\'s own instruction is kept whole', () => {
  const columns = Array.from({ length: 24 }, (_, i) => ({ name: 'Column number ' + i, type: 'text', fill: 'x'.repeat(300) }));
  const b = { spec: { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 't' }], blocks: [{ type: 'grid', source: 'C1', columns }] } };
  const line = C.linesOf(b).find((l) => l.key === 'writes').text;
  assert.ok(line.length > 7000);
  assert.equal(C.cleanWords({ writes: line }).writes.t, line);
});

test('dates made live leave a line about that read as it was written', async () => {
  const { liveDates, normalise } = await import('../../v2/silo-builds.mjs');
  globalThis.SiloReportDateFreeze = { forAutoSave: () => ({ plan: { queries: ['q'], parameters: [] } }) };
  globalThis.SiloReportParams = { substitute: () => ({ sql: 'select live' }) };
  try {
    const b = liveDates(normalise({ title: 'S', spec: { words: { reads: 'Daily sales this month.' }, sources: [{ id: 'R1', kind: 'sql', sql: "select 1 where d > '2026-12-01'" }], blocks: [{ type: 'line', title: 'Sales', source: 'R1' }] } }), 'sales this month');
    assert.equal(b.spec.sources[0].sql, 'select live');
    assert.equal(C.linesOf(b).find((l) => l.key === 'reads').text, 'Daily sales this month.');
  } finally { delete globalThis.SiloReportDateFreeze; delete globalThis.SiloReportParams; }
});
