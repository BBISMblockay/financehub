import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const load = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const migration = load('../../supabase/migrations/20261218223000_silo_launch_priority_action.sql');
const existing = load('../../supabase/migrations/20261210030000_silo_routine_rules_wider.sql');
const calendar = load('../../v2/launch-calendar.html');

test('launch-priority card mirrors the existing calendar priority choices', () => {
  const ui = calendar.match(/id="priorityInput"[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? '';
  const options = [...ui.matchAll(/<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g)].map(([, value, label]) => [value, label]);
  const card = [...migration.matchAll(/'value', '([^']+)', 'label', '([^']+)'/g)].map(([, value, label]) => [value, label]);
  assert.equal(options.length, 4);
  assert.deepEqual(card, options);
});

test('launch-priority card reuses caller-RLS work edit, touches only priority, and has distinct aliases', () => {
  assert.match(migration, /'set_launch_priority', 'launch priority', 'work_record_edit', 'launch_calendar', false, 'none', true/);
  assert.match(migration, /'column', 'priority',\s*'find_by', 'title'/);
  assert.doesNotMatch(migration, /security definer|create (function|policy)|grant\b/i);
  const aliases = (sql) => [...(sql.match(/'names', jsonb_build_array\(([^)]+)\)/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(([, alias]) => alias);
  const status = existing.split("('set_launch_status'")[1];
  assert.deepEqual(aliases(migration), ['launch priority', 'drop priority']);
  assert.equal(aliases(migration).some((alias) => aliases(status).includes(alias)), false);
});
