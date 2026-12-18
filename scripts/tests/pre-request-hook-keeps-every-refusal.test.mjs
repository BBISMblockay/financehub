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
//   | integration-early-return | late-early-return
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

// Every predicate below reads CODE, never prose: `mfa_session_satisfied` is
// named in the migration's own comment above the call, and matching that
// comment is what made the first version of this test miss a `return;` sitting
// between the allowed-path block and the executable call. Raised as P2 in
// review cycle 2 and pinned by the late-early-return mutation.
const uncommented = (sql) => sql.split('\n').map((l) => {
  const i = l.indexOf('--');
  return i === -1 ? l : l.slice(0, i);
}).join('\n');

// The person-only path list is a legitimate early return: an integration never
// reaches it, because silo_api_path_allowed() refuses those three paths first,
// which is what the ordering check above pins. So it is cut out before the gap
// is judged -- everything else between the two is a skip.
const withoutPathList = (code) => {
  const open = code.indexOf('if v_path in (');
  if (open === -1) return code;
  const close = code.indexOf('end if;', open);
  assert.notEqual(close, -1, 'the allowed-path block is not closed');
  return code.slice(0, open) + code.slice(close + 'end if;'.length);
};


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
  let body = uncommented(newest.body);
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

test('an integration still reaches mfa_session_satisfied(), which judges it too', () => {
  let code = uncommented(newest.body);
  const CALL = 'if not public.mfa_session_satisfied()';
  if (MUT === 'integration-early-return') {
    // "A token is not a person mid-login, so skip the two-step rules" -- the
    // shape a reader reaches for. mfa_session_satisfied() has an integration
    // branch of its own, asking whether the GRANT was consented at aal2, so a
    // return here drops a refusal 20261020030000 applied by falling through.
    const close = code.indexOf('end if;', code.lastIndexOf('end if;', code.indexOf('if v_path in (')));
    code = code.slice(0, close) + 'end if;\n    return;\n  end if;' + code.slice(close + 'end if;'.length);
  }
  if (MUT === 'late-early-return') {
    // The same skip, one block further down: after the allowed-path list and
    // immediately before the call. The first version of this test passed it.
    const i = code.indexOf(CALL);
    code = code.slice(0, i) + 'return;\n\n  ' + code.slice(i);
  }
  const integration = code.indexOf('silo_api_is_integration');
  const satisfied = code.indexOf(CALL);
  assert.notEqual(integration, -1, 'the integration block is gone');
  assert.notEqual(satisfied, -1, `the executable \`${CALL}\` is gone`);
  const gap = withoutPathList(code.slice(integration, satisfied));
  assert.ok(!/\breturn\s*;/.test(gap),
    'a return between the integration block and mfa_session_satisfied() skips the aal2 consent '
    + 'refusal that function applies to an integration grant: '
    + JSON.stringify(gap.split('\n').filter((l) => /\breturn\s*;/.test(l))));
});

console.log(`${passed} pre-request hook refusal checks passed (newest definition: ${newest.file})`);
