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
//     A list of recent mail is read by exact stretches of time from where the
//     last run stopped (silo-build-window.mjs), so what one run has no room
//     for, the next ones read;
//   * the rows are merged (refresh keeps the person's own columns; append
//     adds only rows never seen, and drops none to make room) and stored
//     only if the build is still the version that was read, so an edit saved meanwhile always wins;
//   * rows new to a grid with something to fill are then read in full and
//     filled (silo-build-fill.mjs), at most FILL_LIMIT a run, only in blank
//     cells. That never holds the rows back: without it they are stored as
//     they came and wait for the next run.
//   * a grid that looks for replies has the owner's own mailbox searched for
//     an answer about each row (silo-reply-match.mjs), which goes only in its
//     reply columns. A mailbox that cannot be searched never holds rows back.
// Nothing here writes a business record or sends anything.
// Bundles _shared/silo-build-core.mjs and silo-build-fill.mjs: a merge that changes only the shared
// file deploys nothing, so a change there touches this folder too (last:
// 2027-01-01, a mailbox read on from where the last run stopped).
import { mergeRows, rowsFromSource, appResultRows, readPages, nextPage, heldWords, PAGES_MAX, requireRowArray, looseRows, needsFill, applyFill, sortedIndexes } from '../_shared/silo-build-core.mjs';
import { stretchOf, readOn, beginning } from '../_shared/silo-build-window.mjs';
import { fillRows, fillWords, writeBrief } from '../_shared/silo-build-fill.mjs';
import { briefRows, briefOf, briefState, heldChecks, settled } from '../_shared/silo-build-brief.mjs';
import { lookForReplies, applyReplies, repliesWords, readState } from '../_shared/silo-reply-match.mjs';
import { readVisibleConnection, Refusal } from '../silo-action-run/handler.mjs';

export const RUN_BUDGET_MS = 100000;
export const ROOM_MS = 30000;
// How long one build may take to read and fill its new rows.
export const FILL_MS = 45000;
// And to read on in its list of mail.
export const READ_MS = 40000;
// And to look for its replies.
export const REPLIES_MS = 25000;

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
export async function freshRows({ db, build, grid, source, fetchImpl, now, actionsOn, read = readVisibleConnection, deadline = Infinity, clock = Date.now }) {
  if (source.kind === 'sql') {
    const rows = check(await db.rpc('silo_build_read_as_owner', { p_build: build.id, p_sql: source.sql }));
    return rowsFromSource(requireRowArray(rows), { columns: grid.columns, key: grid.key || null, source: source.id });
  }
  if (source.kind === 'app') {
    if (!actionsOn) throw new Refusal('Connected apps are not switched on for this workspace.', 403);
    const visible = check(await db.rpc('silo_build_owner_connections', { p_build: build.id })) || [];
    const allowEmpty = build.schedule?.mode === 'append';
    // Bound to one connection, it is read or it is not: never another of its name.
    const call = async (args) => {
      const got = await read({
        rows: visible, label: source.connection, connectionId: source.connection_id, toolName: source.tool, args,
        admin: db, fetchImpl, now, userId: build.created_by,
      });
      if (!got.ok) throw new Refusal(got.error || 'The connected app did not answer.', 502);
      return got;
    };
    const listed = (got, loose = false) => appResultRows(got, grid.rows_path || source.rows_path || null, grid, { allowEmpty, loose });
    const stretch = stretchOf(source, grid, build.schedule?.mode, PAGES_MAX);
    if (stretch) {
      const held = await db.from('silo_build_reading').select('place').eq('build_id', build.id).maybeSingle();
      if (held.error) throw new Refusal('Where the last run stopped could not be read.', 502);
      const short = new Set(), unread = new Set();
      let saved = held.data?.place;
      if (!saved) {
        // Where it begins is kept before the first read: first runs that fail lose no day.
        saved = beginning(stretch, Math.floor(clock() / 1000));
        check(await db.from('silo_build_reading').insert({ build_id: build.id, company_entity_id: build.company_entity_id, place: saved }));
      }
      const until = Math.min(deadline - ROOM_MS, clock() + READ_MS);
      const on = await readOn({ stretch, saved, now: Math.floor(clock() / 1000), room: () => clock() < until,
        readPage: async (args) => {
          const got = await call(args), page = looseRows(listed(got, true), { columns: grid.columns, key: grid.key, source: source.id });
          page.short.forEach((k) => short.add(k)); page.unread.forEach((k) => unread.add(k));
          return { rows: page.rows, next: nextPage(got) };
        } });
      return Object.assign(on.rows, { place: on.place, trouble: on.trouble, short, unread });
    }
    const all = await readPages(source, call, (got) => listed(got));
    const rows = rowsFromSource(all.rows, { columns: grid.columns, key: grid.key || null, source: source.id });
    if (all.more) rows.more = true;
    return rows;
  }
  throw new Refusal('This build names a source SILO cannot read.', 400);
}

/** Why a read failed, in words for the person. */
const said = (error) => String(error instanceof Refusal || error?.silo_build_core ? error.message : 'The source could not be read.').slice(0, 200);

function sameRead(spec, schedule, spec2, schedule2, grid) {
  const g2 = (spec2?.blocks || []).find((b) => b?.type === 'grid' && b.source);
  if (!g2 || g2.source !== grid.source) return false;
  const src = (x) => JSON.stringify((x?.sources || []).find((s) => s?.id === grid.source) || null);
  const shape = (g) => JSON.stringify({ columns: g.columns || [], key: g.key || null, rows_path: g.rows_path || null, detail: g.detail || null, replies: g.replies || null });
  const why = (x) => x?.words?.purpose?.t || '';
  const mode = (sc) => (sc?.mode === 'append' ? 'append' : 'refresh');
  return src(spec) === src(spec2) && why(spec) === why(spec2) && shape(grid) === shape(g2) && mode(schedule) === mode(schedule2);
}

/** The second read and the filled columns, for the rows waiting for them. */
async function fillFor({ db, build, grid, source, rows, fetchImpl, now, actionsOn, read = readVisibleConnection, ai, deadline, clock }) {
  const detail = source.kind === 'app' && actionsOn ? grid.detail || null : null;
  let visible = null;
  return await fillRows({
    rows, columns: grid.columns, purpose: build.spec?.words?.purpose?.t, detail, deadline, clock,
    read: async (toolName, args) => {
      visible ||= Promise.resolve(db.rpc('silo_build_owner_connections', { p_build: build.id })).then(check);
      return read({ rows: (await visible) || [], label: source.connection, connectionId: source.connection_id, toolName, args, admin: db, fetchImpl, now, userId: build.created_by });
    },
    ai: { ...ai, db, fetchImpl, companyId: build.company_entity_id, userId: build.created_by, sourceRef: build.id },
  });
}

/** The answers in the owner's mailbox about these rows. */
async function repliesFor({ db, build, grid, rows, fetchImpl, now, actionsOn, read = readVisibleConnection, deadline, clock }) {
  let visible = null;
  return await lookForReplies({
    rows, replies: grid.replies, room: () => clock() < deadline, at: clock(),
    read: async (toolName, args) => {
      if (!actionsOn) throw new Refusal('Connected apps are not switched on for this workspace.', 403);
      visible ||= Promise.resolve(db.rpc('silo_build_owner_connections', { p_build: build.id })).then(check);
      return read({ rows: (await visible) || [], label: grid.replies.connection, connectionId: grid.replies.connection_id, toolName, args, admin: db, fetchImpl, now, userId: build.created_by });
    },
  });
}

/** Its briefs, written again where the rows they were written from changed. The
 *  rows are stored already: a brief that fails leaves the old one, which the
 *  canvas shows as out of date. */
async function briefsFor({ db, build, version, grid, rows, fetchImpl, ai, deadline, clock }) {
  const over = { over: (r) => settled(r, grid.columns) }, spec = build.spec || {};
  const owed = (spec.blocks || []).filter((b) => b?.type === 'brief' && ['due', 'old'].includes(briefState(b, rows, grid.columns, over)));
  if (!owed.length || deadline - clock() < ROOM_MS) return;
  if (check(await db.rpc('silo_company_switch', { p_company: build.company_entity_id, p_key: 'build_briefs' })) !== true) return;
  const wrote = new Map();
  for (const b of owed) {
    // Chosen from the rows as held, as `briefState` does: of two repeats, the first held stays.
    const about = briefRows(b, rows, grid.columns, over), mine = sortedIndexes(about, grid.columns, grid.sort, over.over).map((i) => about[i]);
    const { lines, stopped } = await writeBrief({ rows: mine, columns: grid.columns, title: b.title, purpose: spec.words?.purpose?.t, deadline, clock,
      ai: { ...ai, db, fetchImpl, companyId: build.company_entity_id, userId: build.created_by, sourceRef: build.id } });
    if (lines.length || stopped === 'empty') wrote.set(b.id, { lines, of: briefOf(mine, grid.columns, grid.detail) });
  }
  // Only over the very version just stored: an edit made meanwhile stands.
  if (wrote.size) check(await db.from('silo_builds').update({ spec: { ...spec, blocks: spec.blocks.map((b) => (wrote.has(b?.id) ? { ...b, ...wrote.get(b.id) } : b)) } }).eq('id', build.id).eq('version', version));
}

export async function runBuild({ db, build, fetchImpl, now, read, ai = {}, deadline = Infinity, clock = Date.now }) {
  // Where it got to goes in with the rows, in one save, or not at all.
  const store = (rows, outcome, note, added, version = build.version, place = null) => {
    const run = { p_build: build.id, p_version: version, p_rows: rows, p_outcome: outcome, p_note: note, p_added: added };
    return place ? db.rpc('silo_build_store_run_v3', { ...run, p_place: place }) : db.rpc('silo_build_store_run_v2', run);
  };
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
    fresh = await freshRows({ db, build, grid, source, fetchImpl, now, actionsOn, deadline, clock, ...(read ? { read } : {}) });
  } catch (error) {
    // The core's own refusals name what was wrong with the answer; anything
    // else (a database or network error) stays generic.
    await store(null, 'failed', said(error), 0);
    return 'failed';
  }
  const mode = build.schedule?.mode === 'append' ? 'append' : 'refresh';
  let current = { rows: build.rows, version: build.version };
  // Found once and laid over whatever the rows are when they are stored.
  let fill = null, looked = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const merged = mergeRows(current.rows, fresh, grid.columns, mode, grid.detail || null);
    let words = '';
    if (needsFill(grid.columns, grid.detail)) {
      try { fill ||= await fillFor({ db, build, grid, source, rows: merged.rows, fetchImpl, now, actionsOn, read, ai, deadline: Math.min(deadline - ROOM_MS / 2, clock() + FILL_MS), clock }); }
      catch { fill = { patches: {}, stopped: 'off' }; }
      merged.rows = applyFill(merged.rows, grid.columns, fill.patches).rows;
      words = fillWords(fill, merged.rows.filter((r) => r._due).length);
    }
    let answers = '';
    if (grid.replies) {
      looked ||= await repliesFor({ db, build, grid, rows: merged.rows, fetchImpl, now, actionsOn, read, deadline: Math.min(deadline - ROOM_MS / 2, clock() + REPLIES_MS), clock });
      const laid = applyReplies(merged.rows, grid.replies, looked);
      merged.rows = laid.rows;
      answers = repliesWords({ ...looked, fresh: laid.fresh }, grid.replies.connection);
    }
    merged.rows = heldChecks(merged.rows, grid);
    const held = new Set(merged.rows.map((r) => String(r._key))), place = fresh.place ? fresh.place((k) => held.has(String(k))) : null;
    const rest = merged.held ? heldWords(merged.held) : fresh.trouble ? `Stopped early: ${said(fresh.trouble)} The next run goes on from there.` : place?.left.length ? 'More matched; the next run reads on.' : '';
    // Said by the run that puts them in; their rows say it after that.
    const had = new Set(current.rows.map((r) => String(r._key))), news = (set) => [...(set || [])].filter((k) => held.has(k) && !had.has(k)).length;
    const unread = news(fresh.unread), short = news(fresh.short);
    const flaws = [unread ? `${unread} could not be read, marked in its row.` : '', short ? `${short} came with something missing, left blank.` : ''].filter(Boolean).join(' ');
    const note = [mode === 'append' ? (merged.added ? `Added ${merged.added} new.` : 'Nothing new.') : `Refreshed ${fresh.length} rows.`, fresh.more ? `More than ${fresh.length} matched, not all were read.` : '', rest, flaws, answers, words].filter(Boolean).join(' ');
    const outcome = looked?.unread || fresh.more || rest || flaws ? 'partial' : 'ok';
    const stored = check(await store(merged.rows, outcome, note, merged.added, current.version, place));
    if (stored === true) {
      // Stored as the next version, unless nothing in it changed.
      if ((spec.blocks || []).some((b) => b?.type === 'brief')) try {
        const held = check(await db.from('silo_builds').select('version,spec').eq('id', build.id).maybeSingle());
        if (held && [current.version, current.version + 1].includes(held.version)) await briefsFor({ db, build: { ...build, spec: held.spec }, version: held.version, grid, rows: merged.rows, fetchImpl, ai, deadline, clock });
      } catch { /* the old brief stays, and says so */ }
      return outcome;
    }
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
    // Read and searched again since this began: the newer reading stands.
    if (grid.replies && readState(again.rows, grid.columns, grid.replies) !== readState(build.rows, grid.columns, grid.replies)) {
      await store(null, 'skipped', 'It was refreshed while this ran; the newer one was kept.', 0);
      return 'skipped';
    }
    current = { rows: again.rows, version: again.version };
  }
  await store(null, 'partial', 'The build kept changing while it ran; it will try again next time.', 0);
  return 'partial';
}

export function createBuildRunHandler({ env, createDb, fetchImpl = fetch, now = () => new Date(), clock = Date.now, newId = () => crypto.randomUUID() }) {
  return async (req) => {
    if (req.method !== 'POST') return json({ error_code: 'method_not_allowed' }, 405);
    const secret = env('SILO_CRON_KEY');
    if (!secret) return json({ error_code: 'scheduler_not_configured' }, 503);
    if (!sameSecret(req.headers.get('x-silo-cron-key'), secret)) return json({ error_code: 'scheduler_key_rejected' }, 401);
    const db = createDb();
    const deadline = clock() + RUN_BUDGET_MS;
    const ai = { apiKey: env('ANTHROPIC_API_KEY'), model: env('BUILD_FILL_MODEL'), newId };
    const outcomes = [];
    try {
      while (deadline - clock() > ROOM_MS && outcomes.length < 20) {
        const due = check(await db.rpc('silo_build_claim_v2', { p_limit: 3 })) || [];
        if (!due.length) break;
        for (const build of due) {
          try { outcomes.push(await runBuild({ db, build, fetchImpl, now, ai, deadline, clock })); }
          catch {
            outcomes.push('failed');
            // Nothing of it was kept, its place included: said, and read again next time.
            try { await db.rpc('silo_build_store_run_v2', { p_build: build.id, p_version: build.version, p_rows: null, p_outcome: 'failed', p_note: 'What was read could not be saved. The next run reads it again.', p_added: 0 }); } catch { /* the next run is all that is left */ }
          }
        }
      }
    } catch {
      return json({ error_code: 'run_failed', outcomes }, 503);
    }
    return json({ ok: true, ran: outcomes.length, outcomes });
  };
}
