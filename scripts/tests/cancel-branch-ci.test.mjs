// What a closed pull request's branch may have cancelled.
//
// The choice is the whole risk here: cancelling one run too many stops CI
// somebody is waiting on, and this job holds `actions: write`. So the choice is
// a pure function and these are its boundaries -- another branch, a run that
// has already finished, and the cancelling run itself, which cancelling would
// stop halfway through its own work.
//
// Run: node --test scripts/tests/cancel-branch-ci.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { cancellable } from '../cancel-branch-ci.mjs';

const runs = [
  { id: 1, head_branch: 'feature', status: 'queued', name: 'v2 page tests' },
  { id: 2, head_branch: 'feature', status: 'in_progress', name: 'Sync logic tests' },
  { id: 3, head_branch: 'feature', status: 'completed', name: 'PostgREST embeds' },
  { id: 4, head_branch: 'main', status: 'queued', name: 'v2 page tests' },
  { id: 5, head_branch: 'another', status: 'in_progress', name: 'Sync logic tests' },
  { id: 6, head_branch: 'feature', status: 'waiting', name: 'Deploy' },
  { id: 7, head_branch: 'feature', status: 'queued', name: 'Free merged branch CI' },
];

test('only this branch, only what is still spending a slot, never itself', () => {
  const ids = cancellable(runs, { branch: 'feature', selfRunId: 7 }).map((r) => r.id);
  assert.deepEqual(ids, [1, 2, 6]);
});

test('main is never cleared by another branch closing', () => {
  const ids = cancellable(runs, { branch: 'main', selfRunId: 7 }).map((r) => r.id);
  assert.deepEqual(ids, [4], 'a closed PR targeting main must not cancel main\'s own runs');
});

test('a branch with nothing in flight asks for nothing', () => {
  assert.deepEqual(cancellable(runs, { branch: 'gone', selfRunId: 7 }), []);
  assert.deepEqual(cancellable(undefined, { branch: 'feature', selfRunId: 7 }), []);
  assert.deepEqual(cancellable([null, { head_branch: 'feature' }], { branch: 'feature' }), []);
});

test('the run id is compared as text, so a numeric id still matches itself', () => {
  const ids = cancellable([{ id: 7, head_branch: 'feature', status: 'queued', name: 'self' }],
    { branch: 'feature', selfRunId: '7' }).map((r) => r.id);
  assert.deepEqual(ids, [], 'GitHub hands the run id to the step as a string');
});
