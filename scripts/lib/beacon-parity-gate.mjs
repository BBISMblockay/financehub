// Release/QA evidence gate, not authorization and not a tool registry.
// Attestations must come from a verified coherent Pages/Edge/migration release.
// No UI titles, CI summaries or menu presence can turn into a live capability.
const EVIDENCE_KINDS = new Set(['canvas_open', 'scoped_read', 'review', 'record_result', 'external_receipt',
  'schedule_result', 'background_receipt', 'no_effect_before_review', 'revocation_stops', 'no_duplicate',
  'wrong_company_refused', 'permission_denied', 'expiry_stops']);
const NEEDS = Object.freeze({
  read: ['canvas_open', 'scoped_read'],
  prepare: ['canvas_open', 'review', 'no_effect_before_review'],
  save: ['canvas_open', 'review', 'no_effect_before_review', 'record_result', 'no_duplicate'],
  send: ['canvas_open', 'review', 'no_effect_before_review', 'external_receipt', 'no_duplicate'],
  post: ['canvas_open', 'review', 'no_effect_before_review', 'record_result', 'no_duplicate'],
  approve: ['canvas_open', 'review', 'no_effect_before_review', 'record_result', 'no_duplicate'],
  reverse: ['canvas_open', 'review', 'no_effect_before_review', 'record_result'],
  schedule: ['canvas_open', 'review', 'no_effect_before_review', 'schedule_result', 'no_duplicate'],
  monitor: ['canvas_open', 'background_receipt', 'revocation_stops', 'expiry_stops'],
});
const sha = /^[0-9a-f]{40}$/i;
const ref = /^[a-z0-9#][a-z0-9._:/#?=&+-]{0,240}$/i;

export function evaluateBeaconParity(operations, runs, deployedRevision) {
  if (!Array.isArray(operations) || !Array.isArray(runs) || !sha.test(deployedRevision || '')) throw Error('A deployed revision, operation list, and evidence list are required.');
  const seen = new Set(), byOp = new Map();
  for (const row of runs) {
    if (row?.revision !== deployedRevision || row?.surface !== 'beacon' || row?.tenant !== 'test_company' ||
        !EVIDENCE_KINDS.has(row.kind) || !ref.test(row.reference || '') || !ref.test(row.scenarioId || '') ||
        !['passed', 'failed'].includes(row.status)) continue;
    const prior = byOp.get(row.operationId) || [];
    prior.push(row); byOp.set(row.operationId, prior);
  }
  return operations.map(op => {
    if (!op?.id || seen.has(op.id) || !Object.hasOwn(NEEDS, op.verb)) throw Error('Each operation must have a unique ID and a single supported verb.');
    seen.add(op.id);
    const rows = byOp.get(op.id) || [];
    const expected = [...NEEDS[op.verb], 'wrong_company_refused', ...(op.verb === 'read' ? [] : ['permission_denied'])];
    const scenarios = new Map();
    for (const row of rows) {
      if (row.status !== 'passed') continue;
      const kinds = scenarios.get(row.scenarioId) || new Set();
      kinds.add(row.kind); scenarios.set(row.scenarioId, kinds);
    }
    let missing = expected;
    for (const kinds of scenarios.values()) {
      const gaps = expected.filter(kind => !kinds.has(kind));
      if (gaps.length < missing.length) missing = gaps;
    }
    const hasFailure = rows.some(r => expected.includes(r.kind) && r.status === 'failed');
    return { id: op.id, status: op.implementation === 'absent' ? 'absent'
      : op.implementation !== 'canvas' ? 'not_wired'
      : hasFailure ? 'failed'
      : missing.length ? 'unverified' : 'live', missing };
  });
}

// The planning inventory describes surfaces; it does not contain a proof
// verdict. Split multi-verb legacy rows into independent proof obligations.
const CANVAS_CODE = new Set([
  'code_present_not_live_verified', 'draft_pr_not_deployed', 'existing_approval_path_requires_access',
  'existing_mode_scoped_tool_requires_access', 'existing_private_canvas_requires_explicit_save',
  'existing_read_requires_access', 'live_inline_review_verified_test_company',
  'live_inline_submit_verified_test_company', 'worker_receipt_not_live_verified',
]);
export function parityOperationsFromInventory(inventory) {
  if (inventory?.schema_version !== 1 || !Array.isArray(inventory.operations)) throw Error('Unsupported Beacon inventory.');
  return inventory.operations.flatMap(row => {
    const verbs = [...new Set(String(row.verb).split('/').map(v => v.trim() === 'review' ? 'prepare' : v.trim()))];
    if (verbs.some(verb => !Object.hasOwn(NEEDS, verb))) throw Error('Unmapped inventory verb for ' + row.id);
    const implementation = CANVAS_CODE.has(row.beacon_status) ? 'canvas'
      : row.native_status === 'not_found_in_audit' && row.beacon_status !== 'existing_read_requires_access' ? 'absent' : 'unwired';
    // A multi-verb legacy observation isn't evidence that every operation
    // is wired, so require an explicit split/verification before live status.
    return verbs.map(verb => ({ id: verbs.length === 1 ? row.id : row.id + ':' + verb, verb,
      implementation: verbs.length > 1 && implementation === 'canvas' ? 'unwired' : implementation }));
  });
}
