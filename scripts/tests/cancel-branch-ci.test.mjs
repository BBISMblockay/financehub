// What a closed pull request's branch may have cancelled.
//
// The choice is the whole risk here: cancelling one run too many stops work
// somebody is waiting on or writing rows, and this job holds `actions: write`.
// So the choice is a pure function and these are its boundaries -- another
// branch, a run that has already finished, a run somebody started BY HAND, and
// the cancelling run itself, which cancelling would stop halfway through.
//
// Run: node --test scripts/tests/cancel-branch-ci.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { cancellable } from '../cancel-branch-ci.mjs';

const runs = [
  { id: 1, head_branch: 'feature', status: 'queued', event: 'pull_request', name: 'v2 page tests' },
  { id: 2, head_branch: 'feature', status: 'in_progress', event: 'push', name: 'Sync logic tests' },
  { id: 3, head_branch: 'feature', status: 'completed', event: 'push', name: 'PostgREST embeds' },
  { id: 4, head_branch: 'main', status: 'queued', event: 'push', name: 'v2 page tests' },
  { id: 5, head_branch: 'another', status: 'in_progress', event: 'push', name: 'Sync logic tests' },
  { id: 6, head_branch: 'feature', status: 'waiting', event: 'pull_request', name: 'Deploy' },
  { id: 7, head_branch: 'feature', status: 'queued', event: 'pull_request', name: 'Free merged branch CI' },
  { id: 8, head_branch: 'feature', status: 'in_progress', event: 'workflow_dispatch', name: 'Backfill company entity' },
];

test('only this branch, only what is still spending a slot, never itself', () => {
  const ids = cancellable(runs, { branch: 'feature', selfRunId: 7 }).map((r) => r.id);
  assert.deepEqual(ids, [1, 2, 6]);
});

test('a run somebody started by hand is never cancelled', () => {
  const picked = cancellable(runs, { branch: 'feature', selfRunId: 7 });
  assert.ok(!picked.some((r) => r.id === 8),
    'a dispatched backfill killed mid-write leaves exactly the partial state the sync scripts warn about');
  assert.deepEqual(cancellable([{ id: 11, head_branch: 'feature', status: 'queued', event: 'repository_dispatch' },
    { id: 12, head_branch: 'feature', status: 'queued', event: 'schedule' }],
  { branch: 'feature', selfRunId: 0 }), []);
});

test('the default branch is refused outright, whatever it is called', () => {
  assert.deepEqual(cancellable(runs, { branch: 'main', selfRunId: 7 }), [],
    "main's own runs, auto-apply included, are never this job's to cancel");
  assert.deepEqual(cancellable(runs, { branch: 'feature', selfRunId: 7, defaultBranch: 'feature' }), [],
    'the guard follows the repository\'s default branch, not the word "main"');
  assert.deepEqual(cancellable(runs, { branch: '', selfRunId: 7 }), [],
    'a branch nobody named cancels nothing');
});

test('a sibling copy of this same cleanup is left to finish', () => {
  const ids = cancellable(runs, { branch: 'feature', selfRunId: 999, selfWorkflow: 'Free merged branch CI' })
    .map((r) => r.id);
  assert.deepEqual(ids, [1, 2, 6], 'two pull requests on one branch must not cancel each other\'s cleanup');
});

test('a branch with nothing in flight asks for nothing', () => {
  assert.deepEqual(cancellable(runs, { branch: 'gone', selfRunId: 7 }), []);
  assert.deepEqual(cancellable(undefined, { branch: 'feature', selfRunId: 7 }), []);
  assert.deepEqual(cancellable([null, { head_branch: 'feature' }], { branch: 'feature' }), []);
});

test('the run id is compared as text, so a numeric id still matches itself', () => {
  const ids = cancellable([{ id: 7, head_branch: 'feature', status: 'queued', event: 'push', name: 'self' }],
    { branch: 'feature', selfRunId: '7' }).map((r) => r.id);
  assert.deepEqual(ids, [], 'GitHub hands the run id to the step as a string');
});
