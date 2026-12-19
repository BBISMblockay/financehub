'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const companyId = '11111111-2222-4333-8444-555555555555';
const launchId = '22222222-2222-4333-8444-555555555555';
const foreign = '33333333-2222-4333-8444-555555555555';
const launch = { id: launchId, company_entity_id: companyId, title: 'Sample launch', launch_date: null, status: 'planned', archived_at: null };
const now = () => new Date('2026-12-18T13:00:00.000Z');
const archived = { ...launch, archived_at: '2026-12-18T13:00:00+00:00', archived_by: 'actor' };

function fixture({ switchedOff = false, result = archived, profileCompany = companyId, profileAfter = profileCompany, writeError, throwWrite, list = [] } = {}) {
  let queriedProfile = 0;
  const calls = [];
  const q = {
    update: patch => { calls.push(['update', patch]); return q; },
    select: () => q, eq: (k, v) => { calls.push(['eq', k, v]); return q; },
    is: (k, v) => { calls.push(['is', k, v]); return q; },
    not: (k, op, v) => { calls.push(['not', k, op, v]); return q; },
    order: () => q,
    limit: async size => { calls.push(['limit', size]); return { data: list }; },
    maybeSingle: async () => {
      if (throwWrite) throw Error('connection interrupted');
      return { data: result, error: writeError };
    },
    single: async () => ({ data: { is_active: true, active_company_id: queriedProfile++ ? profileAfter : profileCompany } }),
  };
  return { ctx: { db: { auth: { getUser: async () => ({ data: { user: { id: 'actor' } } }) },
    rpc: async (name, args) => {
      if (name !== 'beacon_save_launch_archive') return { data: null };
      calls.push(['rpc', args]);
      if (switchedOff) return { data: null, error: { message: 'This action is turned off for you in this workspace.' } };
      if (throwWrite) throw Error('connection interrupted');
      return { data: result, error: writeError };
    },
    from: table => { calls.push(['from', table]); return q; } }, companyId, userId: 'actor' }, calls };
}

test('only exact archive or restore chat wording opens the launch review; never delete or publish', () => {
  const window = {};
  vm.runInNewContext(readFileSync(join(__dirname, '../../beacon-native-work.js'), 'utf8'), { window });
  const match = window.SiloBeaconNativeWork.match;
  assert.equal(match('Archive a launch').values.archive, true);
  assert.equal(match('Restore a launch').values.archive, false);
  for (const p of ['Delete a launch', 'Publish a launch', 'Archive a launch and send email']) assert.equal(match(p), null);
});

test('reviewed archive and restore use one native field, exact compare-and-set, and a stamped receipt', async () => {
  const { saveReviewedLaunchArchive } = await import('../../beacon-launch-archive.mjs');
  const before = fixture();
  assert.equal((await saveReviewedLaunchArchive({ ctx: before.ctx, launch, archive: true, reviewed: true, now })).archived, true);
  assert.deepEqual(before.calls.find(c => c[0] === 'rpc')[1], { p_launch: launchId, p_archive: true, p_at: '2026-12-18T13:00:00.000Z',
    p_title: launch.title, p_launch_date: null, p_status: 'planned', p_archived_at: null }, 'every reviewed column is compared in the save');
  const restore = fixture({ result: { ...launch, archived_by: null } });
  assert.equal((await saveReviewedLaunchArchive({ ctx: restore.ctx, launch: archived, archive: false, reviewed: true, now })).archived, false);
  assert.equal(restore.calls.find(c => c[0] === 'rpc')[1].p_archived_at, archived.archived_at);
});

test('absent approval, stale state, and workspace mismatch are never success', async () => {
  const { saveReviewedLaunchArchive } = await import('../../beacon-launch-archive.mjs');
  for (const [opts, reviewed] of [[{}, false], [{ profileCompany: foreign }, true]]) {
    const { ctx, calls } = fixture(opts);
    await assert.rejects(saveReviewedLaunchArchive({ ctx, launch, archive: true, reviewed, now }));
    assert.equal(calls.some(x => x[0] === 'rpc'), false);
  }
  for (const result of [null, { ...archived, archived_by: 'other user' }, { ...archived, company_entity_id: foreign }]) {
    const { ctx } = fixture({ result });
    await assert.rejects(saveReviewedLaunchArchive({ ctx, launch, archive: true, reviewed: true, now }), e => e.reopenRequired === true);
  }
});

test('the review is not a form submission and Enter only works on explicitly focused native buttons', () => {
  const code = readFileSync(join(__dirname, '../../beacon-launch-archive.mjs'), 'utf8');
  assert.match(code, /button\.type = 'button'/);
  assert.doesNotMatch(code, /node\('form'|addEventListener\(['"](?:submit|keydown|keypress)['"]/);
});

test('lost or unverified responses freeze the review; an in-flight workspace switch hides the receipt', async () => {
  const { saveReviewedLaunchArchive } = await import('../../beacon-launch-archive.mjs');
  for (const [config, message] of [
    [{ throwWrite: true }, /could not be confirmed/],
    [{ writeError: { message: 'network failed' } }, /could not be confirmed/],
    [{ profileAfter: foreign }, /workspace could not be verified/],
  ]) {
    const { ctx, calls } = fixture(config);
    await assert.rejects(saveReviewedLaunchArchive({ ctx, launch, archive: true, reviewed: true, now }),
      e => e.reopenRequired === true && message.test(e.message) && !e.message.includes(launchId));
    assert.equal(calls.filter(([call]) => call === 'rpc').length, 1);
    assert.equal(calls.filter(([call, table]) => call === 'from' && table === 'profiles').length, 2);
  }
});

test('capped review offers exact title search in the original workspace, with no link-out', async () => {
  const { listLaunchArchiveReview } = await import('../../beacon-launch-archive.mjs');
  const { ctx, calls } = fixture({ list: Array(100).fill(archived) });
  assert.equal((await listLaunchArchiveReview(ctx, false, '  Sample launch  ')).capped, true);
  assert.deepEqual(calls.slice(2, 7), [['from', 'launch_calendar'], ['eq', 'company_entity_id', companyId],
    ['not', 'archived_at', 'is', null], ['eq', 'title', 'Sample launch'], ['limit', 100]]);
  const code = readFileSync(join(__dirname, '../../beacon-launch-archive.mjs'), 'utf8');
  assert.doesNotMatch(code, /node\(['"](?:a|iframe)['"]|\.href\s*=/);
});

test('check saved status reads only the original record and suppresses it if workspace drifts', async () => {
  const { checkSavedLaunchArchive } = await import('../../beacon-launch-archive.mjs');
  const { ctx, calls } = fixture();
  assert.deepEqual(await checkSavedLaunchArchive({ ctx, launch }), { title: launch.title, archived: true });
  assert.ok(calls.some(c => c[0] === 'eq' && c[1] === 'id' && c[2] === launchId));
  assert.ok(calls.some(c => c[0] === 'eq' && c[1] === 'company_entity_id' && c[2] === companyId));
  assert.ok(!calls.some(c => c[0] === 'update'));
  const drifted = fixture({ profileAfter: foreign });
  await assert.rejects(checkSavedLaunchArchive({ ctx: drifted.ctx, launch }), /workspace changed/);
  assert.ok(!drifted.calls.some(c => c[0] === 'update'));
});

test('an archive switched off for this person is refused by the save itself', async () => {
  const { saveReviewedLaunchArchive } = await import('../../beacon-launch-archive.mjs');
  const off = fixture({ switchedOff: true });
  await assert.rejects(saveReviewedLaunchArchive({ ctx: off.ctx, launch, archive: true, reviewed: true, now }), /turned off for you/);
});
