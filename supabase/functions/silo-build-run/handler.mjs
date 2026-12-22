// SILO builds on a schedule: every five minutes the clock asks this function
// to run the builds that are due (silo_build_claim_v2 moves each slot as it
// claims it, so one slot is one run).
//
// For each build, as its OWNER and never as anyone else:
//   * a grid sourced from a SILO statement is re-read through
//     silo_build_read_as_owner (the owner's RLS, the owner's workspace, and
//     only a statement the build already holds);
//   * a grid sourced from a connected app is read through
//     readVisibleConnection with the connections the owner can see now
//     (silo_build_owner_connections, under the owner's RLS) -- a read tool
//     only, the same check a person's own read gets;
//   * the rows are merged (refresh keeps the person's own columns; append
//     adds only rows never seen) and stored only if the build is still the
//     version that was read, so an edit saved meanwhile always wins.
// Nothing here writes a business record or sends anything.
import { mergeRows, rowsFromSource, appResultRows, requireRowArray } from '../_shared/silo-build-core.mjs';
import { readVisibleConnection, Refusal } from '../silo-action-run/handler.mjs';

export const RUN_BUDGET_MS = 100000;
export const ROOM_MS = 30000;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !a.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function check({ data, error }) {
  if (error) throw new Error(String(error.message || error));
  return data;
}

/** Fresh rows for a build's grid from its source, as the owner. */
export async function freshRows({ db, build, grid, source, fetchImpl, now, actionsOn, read = readVisibleConnection }) {
  if (source.kind === 'sql') {
    const rows = check(await db.rpc('silo_build_read_as_owner', { p_build: build.id, p_sql: source.sql }));
    return rowsFromSource(requireRowArray(rows), { columns: grid.columns, key: grid.key || null, source: source.id });
  }
  if (source.kind === 'app') {
    if (!actionsOn) throw new Refusal('Connected apps are not switched on for this workspace.', 403);
    const visible = check(await db.rpc('silo_build_owner_connections', { p_build: build.id })) || [];
    const got = await read({
      rows: visible, label: source.connection, toolName: source.tool, args: source.arguments || {},
      admin: db, fetchImpl, now, userId: build.created_by,
    });
    if (!got.ok) throw new Refusal(got.error || 'The connected app did not answer.', 502);
    const allowEmpty = build.schedule?.mode === 'append';
    return rowsFromSource(appResultRows(got, grid.rows_path || source.rows_path || null, grid, { allowEmpty }), { columns: grid.columns, key: grid.key || null, source: source.id });
  }
  throw new Refusal('This build names a source SILO cannot read.', 400);
}

function sameRead(spec, schedule, spec2, schedule2, grid) {
  const g2 = (spec2?.blocks || []).find((b) => b?.type === 'grid' && b.source);
  if (!g2 || g2.source !== grid.source) return false;
  const src = (x) => JSON.stringify((x?.sources || []).find((s) => s?.id === grid.source) || null);
  const shape = (g) => JSON.stringify({ columns: g.columns || [], key: g.key || null, rows_path: g.rows_path || null });
  const mode = (sc) => (sc?.mode === 'append' ? 'append' : 'refresh');
  return src(spec) === src(spec2) && shape(grid) === shape(g2) && mode(schedule) === mode(schedule2);
}

export async function runBuild({ db, build, fetchImpl, now, read }) {
  const store = (rows, outcome, note, added, version = build.version) =>
    db.rpc('silo_build_store_run_v2', { p_build: build.id, p_version: version, p_rows: rows, p_outcome: outcome, p_note: note, p_added: added });
  if (!build.owner_live) {
    await store(null, 'skipped', 'Its owner is no longer a member of this workspace.', 0);
    return 'skipped';
  }
  const spec = build.spec || {};
  const grid = (spec.blocks || []).find((b) => b?.type === 'grid' && b.source);
  if (!grid) {
    // Charts and tables re-read live whenever the build is opened.
    await store(null, 'ok', 'Up to date.', 0);
    return 'ok';
  }
  const source = (spec.sources || []).find((s) => s?.id === grid.source);
  if (!source) { await store(null, 'failed', 'Its source is missing.', 0); return 'failed'; }
  let actionsOn = false;
  try { actionsOn = check(await db.rpc('silo_actions_enabled', { p_company: build.company_entity_id })) === true; } catch { actionsOn = false; }
  let fresh;
  try {
    fresh = await freshRows({ db, build, grid, source, fetchImpl, now, actionsOn, ...(read ? { read } : {}) });
  } catch (error) {
    // The core's own refusals name what was wrong with the answer; anything
    // else (a database or network error) stays generic.
    const note = error instanceof Refusal || error?.silo_build_core ? error.message : 'The source could not be read.';
    await store(null, 'failed', String(note).slice(0, 300), 0);
    return 'failed';
  }
  const mode = build.schedule?.mode === 'append' ? 'append' : 'refresh';
  let current = { rows: build.rows, version: build.version };
  for (let attempt = 0; attempt < 2; attempt++) {
    const merged = mergeRows(current.rows, fresh, grid.columns, mode);
    const note = mode === 'append' ? (merged.added ? `Added ${merged.added} new.` : 'Nothing new.') : `Refreshed ${fresh.length} rows.`;
    const stored = check(await store(merged.rows, 'ok', note, merged.added, current.version));
    if (stored === true) return 'ok';
    // The owner saved meanwhile: read the build again and merge into that.
    const again = check(await db.from('silo_builds').select('rows,version,spec,schedule').eq('id', build.id).maybeSingle());
    if (!again) return 'failed';
    // Merge into the new save only when what was read still means the same
    // thing: the same source, the same grid columns and key, the same mode.
    // Otherwise this read is stale; the next run reads the build as it is now.
    if (!sameRead(spec, build.schedule, again.spec, again.schedule, grid)) {
      await store(null, 'skipped', 'The build changed while it ran; it will read again next time.', 0);
      return 'skipped';
    }
    current = { rows: again.rows, version: again.version };
  }
  await store(null, 'partial', 'The build kept changing while it ran; it will try again next time.', 0);
  return 'partial';
}

export function createBuildRunHandler({ env, createDb, fetchImpl = fetch, now = () => new Date(), clock = Date.now }) {
  return async (req) => {
    if (req.method !== 'POST') return json({ error_code: 'method_not_allowed' }, 405);
    const secret = env('SILO_CRON_KEY');
    if (!secret) return json({ error_code: 'scheduler_not_configured' }, 503);
    if (!sameSecret(req.headers.get('x-silo-cron-key'), secret)) return json({ error_code: 'scheduler_key_rejected' }, 401);
    const db = createDb();
    const deadline = clock() + RUN_BUDGET_MS;
    const outcomes = [];
    try {
      while (deadline - clock() > ROOM_MS && outcomes.length < 20) {
        const due = check(await db.rpc('silo_build_claim_v2', { p_limit: 3 })) || [];
        if (!due.length) break;
        for (const build of due) {
          try { outcomes.push(await runBuild({ db, build, fetchImpl, now })); }
          catch { outcomes.push('failed'); }
        }
      }
    } catch {
      return json({ error_code: 'run_failed', outcomes }, 503);
    }
    return json({ ok: true, ran: outcomes.length, outcomes });
  };
}
