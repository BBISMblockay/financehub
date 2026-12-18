import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const sql = read('supabase/migrations/20261218233001_silo_marketing_item_priority_action.sql');
const page = read('v2/marketing-ops.html');

test('card uses exactly the existing Marketing Ops priority choices and column', () => {
  const native = [...(page.match(/ITEM_PRIORITY = \[([^\]]+)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(x => x[1]);
  const offered = [...sql.matchAll(/'value', '([^']+)', 'label', '[^']+'/g)].map(x => x[1]);
  assert.deepEqual(native, ['low', 'normal', 'high', 'critical']);
  assert.deepEqual(offered, native);
  assert.match(page, /priority: \$\('iPriority'\)\.value/);
  assert.match(sql, /'column', 'priority',\s*'find_by', 'item_title'/);
});

test('marketing card has distinct aliases, exact tenant-scoped target, no grants or provider write', () => {
  const existing = read('supabase/migrations/20261210030000_silo_routine_rules_wider.sql');
  const aliases = s => [...s.matchAll(/'names', jsonb_build_array\(([^)]+)\)/g)]
    .flatMap(x => [...x[1].matchAll(/'([^']+)'/g)].map(y => y[1]));
  const rls = read('supabase/migrations/20260616020000_rls_active_company_isolation.sql');
  assert.match(sql, /'set_marketing_item_priority', 'marketing item priority', 'work_record_edit',\s*'launch_channel_items', false, 'none', true/);
  assert.equal(aliases(sql).length, 3);
  assert.ok(aliases(sql).every(alias => !aliases(existing).includes(alias)));
  assert.match(rls, /launch_channel_items_active_write[\s\S]{1,185}company_entity_id = active_company_id\(\)/);
  assert.doesNotMatch(sql, /security definer|create (function|policy)|grant\b/i);
});
