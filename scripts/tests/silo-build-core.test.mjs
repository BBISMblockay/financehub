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
