// The PostgREST pre-request hook, public.silo_check_request(), is written by
// more than one migration, and `create or replace` lets a later one drop an
// earlier one's refusals in silence. That is exactly what happened:
// 20261215010000 replaced the whole function to add the two-step rules and
// carried neither developer-API refusal forward, so production ran without
// them from the day it applied. Each suite applied only its OWN migration, so
// no suite could see it; the drift check saw it against production and was
// read six days later.
//
// So this reads every migration that defines the hook, in version order, and
// asserts the newest definition still carries every refusal any earlier one
// introduced. A later migration may ADD a concern; it may never quietly drop
// one. Source-level on purpose: the fault is in what the newest migration says,
// and asking production would only report it after the merge that caused it.
//
// Mutations: HOOK_REFUSALS_MUTATION=drop-order | allow-regression
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const MUT = process.env.HOOK_REFUSALS_MUTATION || '';
const DIR = new URL('../../supabase/migrations/', import.meta.url);
const HOOK = 'public.silo_check_request';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e); process.exit(1); }
};

// A refusal is named by the error code the hook raises, which is also what the
// verify check reads out of the live body. Keyed by the migration that brought
// it, so a failure says who is owed the carry-forward.
const REFUSALS = {
  integration_revoked: '20261020030000 — a revoked connection is refused',
  integration_not_allowed: '20261020030000 — an integration is confined to the API path',
  mfa_required: '20261014000000 — an aal1 session is refused when a factor is enrolled',
  mfa_enrollment_required: '20261215010000 — enrolment is required once the deadline passes',
};

const files = (await readdir(DIR)).filter((f) => f.endsWith('.sql')).sort();
const defining = [];
for (const f of files) {
  const src = await readFile(new URL(f, DIR), 'utf8');
  const i = src.indexOf(`create or replace function ${HOOK}`);
  if (i === -1) continue;
  const end = src.indexOf('\n$$;', i);
  assert.notEqual(end, -1, `${f}: the hook's body is not terminated by $$;`);
  defining.push({ file: f, body: src.slice(i, end + 4) });
}

test('more than one migration defines the hook, which is why this test exists', () => {
  assert.ok(defining.length >= 2, `expected several, got ${defining.map((d) => d.file).join(', ')}`);
});

const newest = defining[defining.length - 1];

test('the newest definition carries every refusal any earlier one introduced', () => {
  let body = newest.body;
  if (MUT === 'allow-regression') body = body.replaceAll('integration_revoked', 'x_removed');
  const introduced = new Set();
  for (const d of defining) {
    for (const code of Object.keys(REFUSALS)) if (d.body.includes(`'${code}'`)) introduced.add(code);
  }
  assert.ok(introduced.size >= 3, `expected the hook's refusals to be found at all, got ${[...introduced]}`);
  const missing = [...introduced].filter((code) => !body.includes(`'${code}'`));
  assert.deepEqual(missing, [], `${newest.file} drops: ${missing.map((c) => `${c} (${REFUSALS[c]})`).join('; ')}`);
});

test('the integration block runs before any early return', () => {
  let body = newest.body;
  if (MUT === 'drop-order') {
    // Put the always-reachable path list first, which is the 20261215010000
    // shape: the early return then runs before anything confines a token.
    const i1 = body.indexOf('if public.silo_api_is_integration()');
    const i2 = body.indexOf('if v_path in (');
    const i3 = body.indexOf('end if;', i2) + 'end if;'.length;
    body = body.slice(0, i1) + body.slice(i2, i3) + '\n\n  ' + body.slice(i1, i2) + body.slice(i3);
  }
  const integration = body.indexOf('silo_api_is_integration');
  const earlyReturn = body.indexOf("if v_path in (");
  assert.notEqual(integration, -1, 'the integration block is gone');
  if (earlyReturn === -1) return; // no early return to be skipped
  assert.ok(integration < earlyReturn,
    'an early `return` placed before the integration block lets a token reach those paths unconfined, '
    + 'which is the confinement the path allowlist exists to apply');
});

console.log(`${passed} pre-request hook refusal checks passed (newest definition: ${newest.file})`);
