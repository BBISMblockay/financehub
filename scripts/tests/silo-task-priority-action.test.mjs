import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');
test('task priority uses the native picker enum and established task approval scope', async () => {
  const [ui, existing, added] = await Promise.all([
    read('v2/tasks.html'),
    read('supabase/migrations/20261207060000_silo_action_record_writes.sql'),
    read('supabase/migrations/20261218224000_silo_task_priority_action.sql'),
  ]);
  const select = ui.match(/<select[^>]*id="dPriority"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(select, 'native edit picker still exists');
  const options = [...select[1].matchAll(/<option value="([^"]+)">/g)].map(m => m[1]).sort();
  const registered = [...added.matchAll(/jsonb_build_object\('value', '([^']+)'/g)].map(m => m[1]).sort();
  assert.deepEqual(registered, options);
  assert.match(existing, /'set_task_stage', 'task', 'task_edit', 'launch_tasks'/);
  assert.match(added, /'set_task_priority', 'task priority', 'task_edit', 'launch_tasks', 'none', false/);
  assert.match(added, /'column', 'priority'/);
  assert.match(added, /'find_by', 'task_title'/);
  assert.match(added, /'names', jsonb_build_array\('task priority'\)/);
  assert.doesNotMatch(added, /create\s+(?:or replace\s+)?function|security\s+definer|grant\s+/i);
});
