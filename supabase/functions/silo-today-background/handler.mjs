// SILO's background look at a changed fact, for Today.
//
// WHO IT RUNS AS. The scheduler's shared key starts a run (no person is signed
// in), and the service-role client below only claims events, lists the
// declared tools and stores what was found. It never reads business data
// itself: every read is silo_delegate_read(), which checks the person's grant
// is still live and runs the ONE declared SELECT as that person, in that
// workspace, under row-level security. The model never writes SQL. It picks a
// tool key from the person's grant, and then states what it found through
// `prepare`, which the database checks again (a move survives only if it names
// a real SILO capability for this record that the person may use today).
//
// WHAT IT NEVER DOES. No write to any business record, no connector call, no
// stored session, no fallback to the runner's own reads.

import { createCreditMeter, estimateInputTokens, usageFromResponse, addUsage } from '../silo-chat/ai-credit-lib.mjs';
import { retryDecision } from '../silo-chat/provider-lib.mjs';
import { DEFAULT_CHAT_MODEL, modelRequestControls, steerForcedTool } from '../silo-chat/model-request-lib.mjs';
import { runChecks, lookAtFinding, plainWords } from './findings.mjs';

// The model Ask SILO answers on. The TODAY_BACKGROUND_MODEL secret overrides it.
export const MODEL_DEFAULT = DEFAULT_CHAT_MODEL;
export const MAX_READS = 4;
export const MAX_TURNS = 6;
export const MAX_OUTPUT = 1200;
/** The scheduler gives this call 120 s (silo_cron_jobs.timeout_ms). Answer
 *  inside it; start a new look only with room for one to finish. */
export const RUN_BUDGET_MS = 100000;
export const LOOK_ROOM_MS = 45000;
export const ROWS_KEPT = 20;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function sameSecret(a, b) {
  const x = String(a ?? ''), y = String(b ?? '');
  if (!x || !y || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/** The two tools the model has: read (one declared tool by key) and prepare. */
export function toolsFor(tools, caps) {
  const move = {
    type: 'object',
    properties: {
      capability: { type: 'string', enum: caps.map((c) => c.capability) },
      value: { type: 'string', description: 'The value the move sets, taken from the rows.' },
      title: { type: 'string', description: 'The move in a few words, e.g. "Mark K-1 In Production".' },
    },
    required: ['capability', 'title'],
  };
  return [
    {
      name: 'read',
      description: 'Run one of the listed reads for this record. Each returns the rows the person can see.\n'
        + tools.map((t) => `- ${t.tool_key}: ${t.description}`).join('\n'),
      input_schema: { type: 'object', properties: { tool: { type: 'string', enum: tools.map((t) => t.tool_key) } }, required: ['tool'] },
    },
    {
      name: 'prepare',
      description: 'Finish: what the person should know when they open Today.',
      input_schema: {
        type: 'object',
        properties: {
          headline: { type: 'string', description: 'One plain sentence: the fact that needs the person, with the names and numbers from the rows.' },
          answer: { type: 'string', description: 'At most two sentences: why, and what it touches, from the rows.' },
          quiet: { type: 'boolean', description: 'True when nothing here needs anyone.' },
          ...(caps.length ? { move } : {}),
        },
        required: ['headline', 'quiet'],
      },
    },
  ];
}

export function promptFor(row, caps) {
  const lines = [
    `A ${row.label.toLowerCase()} changed in this business's records while the person was away (its ${row.watched.join(', ').replace(/_/g, ' ')}).`,
    `Find what matters with at most ${MAX_READS} reads, then call prepare.`,
    'Use only facts in the rows. Name records and numbers exactly as the rows give them. No advice beyond the evidence.',
  ];
  if (caps.length) lines.push(`Offer a move only if the rows show it is the next step. The moves SILO can carry out here: ${caps.map((c) => `${c.capability} (${c.noun})`).join(', ')}.`);
  else lines.push('SILO has no move for this record: do not offer one.');
  return lines.join('\n');
}

function clipRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return { rows: list.slice(0, ROWS_KEPT), count: list.length };
}

async function callModel({ fetchImpl, apiKey, model, body, deadline, now }) {
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, ...body }),
      signal: AbortSignal.timeout(Math.max(5000, Math.min(60000, deadline - now()))),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    if (res.ok && parsed) return parsed;
    const d = retryDecision({ status: res.status, retryAfter: res.headers.get('retry-after'), errorCode: parsed?.error?.type || null, attempt, now: now(), capAt: deadline });
    if (!d.retry) throw new Error(`provider_http_${res.status}`);
    await new Promise((r) => setTimeout(r, d.waitMs));
  }
}

// The model can suggest only a draft for this claimed record. No identity,
// target, status, approval, tool arguments, or consent arrives from the model.
// silo_bg_prepare derives the target from the event and checks live permission
// again under the grant's user and workspace. The action runner is not called.
function scopedMove(move, caps) {
  if (!move || typeof move.capability !== 'string'
      || !caps.some((cap) => cap.capability === move.capability)
      || typeof move.title !== 'string' || !move.title.trim()) return null;
  return {
    capability: move.capability,
    title: move.title.trim().slice(0, 160),
    ...(typeof move.value === 'string' ? { value: move.value.slice(0, 120) } : {}),
  };
}

/** One look at one changed fact for one person. Returns an outcome word. */
export async function investigate({ db, row, apiKey, model, effort, fetchImpl, deadline, now, requestId }) {
  const check = (r) => { if (r.error) throw new Error(r.error.message || 'db_error'); return r.data; };
  const tools = (check(await db.rpc('silo_delegate_tools_for', { p_company: row.company_entity_id })) || [])
    .filter((t) => t.record_kind === row.record_kind && (row.tools || []).includes(t.tool_key));
  if (!tools.length) { check(await db.rpc('silo_bg_release', { p_event: row.event_id, p_error: 'no_tools' })); return 'no_tools'; }
  const caps = check(await db.from('silo_action_capabilities').select('capability, noun')
    .eq('active', true).eq('target_table', row.table_name)) || [];
  const defs = toolsFor(tools, caps);
  const system = promptFor(row, caps);
  const messages = [{ role: 'user', content: 'Look into it.' }];
  const credit = createCreditMeter({ db, requestId, companyId: row.company_entity_id, userId: row.user_id,
    feature: 'silo_proactive', model, sourceRef: row.event_id });
  const opened = await credit.open({ estInput: estimateInputTokens({ system, messages, tools: defs }), maxOutput: MAX_OUTPUT, calls: MAX_TURNS });
  if (!opened.ok) {
    check(await db.rpc('silo_bg_release', { p_event: row.event_id, p_error: 'credit' }));
    return opened.reason === 'insufficient_credit' ? 'credit_exhausted' : 'credit_unavailable';
  }
  const usage = [];
  const evidence = [];
  let reads = 0;
  let outcome = 'failed';
  try {
    for (let turn = 0; turn < MAX_TURNS; turn += 1) {
      const force = reads >= MAX_READS || turn === MAX_TURNS - 1;
      const body = await callModel({ fetchImpl, apiKey, model, deadline, now, body: {
        max_tokens: MAX_OUTPUT, system,
        messages: steerForcedTool(messages, { model, forceTool: force ? 'prepare' : undefined }),
        tools: force ? defs.filter((t) => t.name === 'prepare') : defs,
        ...modelRequestControls({ model, effort, forceTool: force ? 'prepare' : undefined }),
      } });
      usage.push(usageFromResponse(body.usage));
      const uses = (body.content || []).filter((c) => c.type === 'tool_use');
      messages.push({ role: 'assistant', content: body.content?.length ? body.content : [{ type: 'text', text: '(nothing)' }] });
      const fin = uses.find((u) => u.name === 'prepare');
      if (fin) {
        const p = { ...fin.input };
        // Leaked tool markup is not a finding: nothing is stored from it.
        p.headline = plainWords(p.headline, 300);
        if (!p.headline) throw new Error('unusable answer');
        p.answer = plainWords(p.answer, 2000);
        const res = check(await db.rpc('silo_bg_prepare', {
          p_grant: row.grant_id, p_event: row.event_id,
          p_headline: p.headline, p_answer: p.answer,
          p_evidence: evidence, p_action: p.quiet ? null : scopedMove(p.move, caps), p_quiet: !!p.quiet,
        }));
        outcome = res;
        break;
      }
      const results = [];
      for (const u of uses) {
        if (u.name !== 'read' || reads >= MAX_READS) {
          results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'Not available. Call prepare.' });
          continue;
        }
        reads += 1;
        const t = tools.find((x) => x.tool_key === u.input?.tool);
        if (!t) {
          results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'That read is not covered by this grant.' });
          continue;
        }
        const r = await db.rpc('silo_delegate_read', { p_grant: row.grant_id, p_event: row.event_id, p_tool: String(u.input?.tool || '') });
        if (r.error) {
          // A stopped grant ends the look: nothing more is read or stored.
          if (/stopped/i.test(r.error.message || '')) { outcome = 'stopped'; throw Object.assign(new Error('stopped'), { stopped: true }); }
          results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'That read failed.' });
          continue;
        }
        const kept = clipRows(r.data);
        evidence.push({ tool: t.tool_key, label: t.label, ...kept });
        results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(kept) });
      }
      messages.push({ role: 'user', content: results.length ? results : [{ type: 'text', text: 'Call prepare now.' }] });
      const more = await credit.step({ usage: addUsage(usage), estInput: estimateInputTokens({ system, messages, tools: defs }), maxOutput: MAX_OUTPUT });
      if (!more.ok) reads = MAX_READS;
    }
  } catch (e) {
    if (!e?.stopped) outcome = 'failed';
  }
  if (outcome === 'failed') await db.rpc('silo_bg_release', { p_event: row.event_id, p_error: 'failed' });
  await credit.settle({ usage: addUsage(usage), outcome: outcome === 'prepared' ? 'succeeded' : 'failed', error: outcome === 'prepared' ? null : outcome });
  return outcome;
}

export function createBackgroundHandler({ env, createDb, fetchImpl = fetch, now = Date.now, newId = () => crypto.randomUUID() }) {
  return async (req) => {
    if (req.method !== 'POST') return json({ error_code: 'method_not_allowed' }, 405);
    const secret = env('SILO_CRON_KEY');
    if (!secret) return json({ error_code: 'scheduler_not_configured' }, 503);
    if (!sameSecret(req.headers.get('x-silo-cron-key'), secret)) return json({ error_code: 'scheduler_key_rejected' }, 401);
    const apiKey = env('ANTHROPIC_API_KEY');
    const model = env('TODAY_BACKGROUND_MODEL') || MODEL_DEFAULT;
    const effort = env('CHAT_EFFORT');
    const db = createDb();
    const deadline = now() + RUN_BUDGET_MS;
    const outcomes = [];
    let checks = [];
    const findings = [];
    try {
      // The declared checks first: they cost no model call, and an item stands
      // on its own before anything looks into it.
      checks = await runChecks({ db, deadline, now, room: LOOK_ROOM_MS });
      while (apiKey && deadline - now() > LOOK_ROOM_MS && findings.length < 3) {
        const { data: f, error } = await db.rpc('silo_finding_claim', {});
        if (error || !f) break;
        findings.push(await lookAtFinding({ db, f, apiKey, model, effort, callModel, fetchImpl, deadline, now, requestId: newId() }));
      }
      while (deadline - now() > LOOK_ROOM_MS && outcomes.length < 6) {
        const { data, error } = await db.rpc('silo_bg_claim', { p_limit: 1 });
        if (error) return json({ error_code: 'claim_failed', outcomes, checks, findings }, 503);
        if (!data || !data.length) break;
        for (const row of data) {
          if (!apiKey) { await db.rpc('silo_bg_release', { p_event: row.event_id, p_error: 'no_key' }); outcomes.push('no_key'); continue; }
          outcomes.push(await investigate({ db, row, apiKey, model, effort, fetchImpl, deadline, now, requestId: newId() }));
        }
      }
    } catch {
      return json({ error_code: 'run_failed', outcomes, checks, findings }, 503);
    }
    return json({ ok: true, looked: outcomes.length, outcomes, checks, findings });
  };
}
