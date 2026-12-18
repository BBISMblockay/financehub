import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wantsTrackerDraft, cleanTrackerDraft } from './canvas-tracker-lib.mjs';
test('routes a custom canvas tracker, not an existing task or an external tracker', () => {
  assert.equal(wantsTrackerDraft('Make a launch handoff tracker for next week'),true);
  assert.equal(wantsTrackerDraft('Build a tracker in Linear'),false);
  assert.equal(wantsTrackerDraft('What did Brett work on?'),false);
});
test('normalizes display-only text, status and size, leaving unknowns blank', () => {
  assert.deepEqual(cleanTrackerDraft({title:'  Handoff ',items:[{item:' ',notes:'ignore'},{item:'PO follow-up',status:'maybe',url:'ignore'}]}),
    {title:'Handoff',items:[{item:'PO follow-up',notes:'',status:'Not started'}]});
  assert.equal(cleanTrackerDraft({title:'Draft',items:Array.from({length:30},()=>({item:'x'}))}).items.length,24);
  assert.deepEqual(cleanTrackerDraft({title:'Blank',items:[]}),{title:'Blank',items:[]});
});
