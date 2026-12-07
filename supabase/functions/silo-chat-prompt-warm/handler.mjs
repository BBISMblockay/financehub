// Ask SILO's prompt keep-alive.
//
// WHAT IT DOES. For each workspace whose cached prompt is about to expire while
// someone is still using Ask SILO, it sends the provider ONE max_tokens: 0
// request carrying exactly the cached prefix a real question carries. The
// provider reads the entry back -- which refreshes its timer at no extra cost,
// per Anthropic's caching documentation -- and the next question pays the read
// price (~1.7c) instead of the write price (~33c). Measured on production
// 2026-12-06: a cold question cost ~41c and a warm one ~7.5c.
//
// THE ONE THING THAT MAKES IT HONEST. This function builds the prefix from its
// own reads, so it could differ from what questions actually send: a stale
// deploy of the shared tool definitions, a view that returns nothing without a
// signed-in caller, a workspace whose relation list has just changed. Any of
// those would make it write an entry no question ever reads -- the keep-alive
// would report success, the next question would still cost 41c, and nothing
// would say so. So every answered question records the SHA-256 of its own
// prefix (silo-chat/prompt-cache-lib.mjs), and this function sends nothing
// unless its own fingerprint is one of the last few a real question used. A
// mismatch is recorded and costs nothing.
//
// NO CALLER, SO NO CALLER'S AUTHORITY. The authority for a run is the
// scheduler's shared key, and every tenant boundary is an explicit company id
// that came from the database's own candidate list. The service role is used
// for exactly that reason: there is no signed-in person to judge. Nothing here
// reads a question, an answer or a row of business data -- only the prompt's
// own inputs -- and nothing here writes outside silo_chat_prompt_warm_runs.

import { buildSystemBlocks } from '../silo-chat/prompt-lib.mjs';
import {
  buildSchemaIndex, LEAN_INDEX_MIN_RELATIONS, LEAN_INDEX_RELATION_LIMIT,
} from '../silo-chat/schema-map-lib.mjs';
import { buildReportsSection, normalizeReports } from '../silo-chat/silo-reports-lib.mjs';
import { TOOLS } from '../silo-chat/tools-lib.mjs';
import { promptPrefixSha256, WARM_PLACEHOLDER, warmSystemBlocks } from '../silo-chat/prompt-cache-lib.mjs';

/** Most workspaces warmed in one tick. The window admits about one workspace
 *  per hour per workspace, so this is a cost ceiling against a surprise (a
 *  backlog after an outage, a tenant count that grew), not a normal limit. */
export const MAX_WORKSPACES_PER_RUN = 10;

/** The model call is one prefill with no output. Short on purpose: a keep-alive
 *  that hangs must cost one tick, never the worker, and the scheduler's own
 *  HTTP timeout is 25s. */
export const WARM_TIMEOUT_MS = 20000;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

/** The prompt inputs for one workspace, read with the service role and an
 *  EXPLICIT company id on every company-scoped read. Deliberately the same
 *  selects, in the same order, with the same limits as silo-chat's answer path
 *  -- the fingerprint check is what proves they still agree. */
async function readPromptInputs(db, companyId) {
  const [notesRes, catalogRes, relationUseRes, reportsRes] = await Promise.all([
    db.from('silo_chat_notes_v')
      .select('note, category, created_by_name, effective_until, is_expired')
      .eq('company_entity_id', companyId)
      .order('created_at', { ascending: true })
      .limit(200),
    db.from('silo_chat_schema_catalog')
      .select('relname, relkind, columns, description, keywords')
      .eq('is_hidden', false)
      .order('relname'),
    db.from('silo_chat_relation_use')
      .select('relname')
      .eq('company_entity_id', companyId)
      .order('uses', { ascending: false })
      .order('relname')
      .limit(LEAN_INDEX_RELATION_LIMIT),
    db.from('silo_chat_saved_reports')
      .select('id, title, description, parameters, queries_run')
      .eq('source', 'system')
      .is('company_entity_id', null)
      .is('archived_at', null)
      .order('title'),
  ]);
  return {
    notes: notesRes.data ?? [],
    catalogRows: catalogRes.data ?? [],
    workspaceRelations: (relationUseRes.data ?? []).map((r) => r.relname).filter(Boolean),
    siloReports: normalizeReports(reportsRes.data),
  };
}

/** The cached prefix for one workspace: the tool list and the two hour-long
 *  system blocks, built from the same functions the answer path uses.
 *
 *  Concept tools and connected-system tools are deliberately absent. Both are
 *  per-request authorizations, so a workspace has more than one possible
 *  prefix; this warms the ordinary one, which is what nearly every question
 *  uses. A question that carried the other shape simply will not match, and
 *  the run is recorded as a mismatch rather than warming the wrong entry. */
export function buildWarmPrefix({ notes, catalogRows, workspaceRelations, siloReports }) {
  const indexInclude = workspaceRelations.length >= LEAN_INDEX_MIN_RELATIONS
    ? new Set(workspaceRelations)
    : null;
  const blocks = buildSystemBlocks({
    notes,
    schemaIndexSection: buildSchemaIndex(catalogRows, { include: indexInclude }),
    reportsSection: buildReportsSection(siloReports),
  });
  const tools = siloReports.length ? TOOLS : TOOLS.filter((t) => t.name !== 'run_silo_report');
  return { tools, blocks: warmSystemBlocks(blocks) };
}

/** POST, scheduler key, then one keep-alive per candidate workspace. */
export function createPromptWarmHandler({ env, createDb, fetchImpl = fetch, now = () => Date.now() }) {
  return async function handler(req) {
    if (req.method !== 'POST') return json({ error_code: 'method_not_allowed' }, 405);

    // The scheduler's key is the only authority here, and an unset secret must
    // refuse rather than admit everyone.
    const expected = env('SILO_CRON_KEY');
    const given = req.headers.get('x-silo-cron-key') || '';
    if (!expected || given !== expected) return json({ error_code: 'cron_key_invalid' }, 401);

    const apiKey = env('ANTHROPIC_API_KEY');
    // The SAME env var and the same default as silo-chat (index.ts: CHAT_MODEL),
    // because a cache entry belongs to one model: warming on a different model
    // writes an entry the questions can never read.
    const model = env('CHAT_MODEL') || 'claude-sonnet-5';
    if (!apiKey) return json({ error_code: 'model_api_key_missing' }, 500);

    const db = createDb();
    const { data: candidates, error } = await db.rpc('silo_chat_prompt_warm_candidates');
    if (error) return json({ error_code: 'candidates_unreadable', detail: error.message }, 500);

    const runs = [];
    for (const candidate of (candidates ?? []).slice(0, MAX_WORKSPACES_PER_RUN)) {
      const companyId = candidate.company_entity_id;
      const startedAt = now();
      const record = async (outcome, extra = {}) => {
        const row = {
          company_entity_id: companyId,
          outcome,
          elapsed_ms: Math.max(0, now() - startedAt),
          ...extra,
        };
        await db.from('silo_chat_prompt_warm_runs').insert(row);
        runs.push({ company_entity_id: companyId, outcome });
      };

      let prefix;
      try {
        prefix = buildWarmPrefix(await readPromptInputs(db, companyId));
      } catch (err) {
        await record('no_prefix', { detail: { stage: 'read', message: String(err?.message || err) } });
        continue;
      }
      if (!prefix.blocks.length) {
        await record('no_prefix', { detail: { stage: 'build', reason: 'no cached blocks' } });
        continue;
      }

      const sha = await promptPrefixSha256(prefix);
      const known = Array.isArray(candidate.recent_prefix_shas) ? candidate.recent_prefix_shas : [];
      if (!known.includes(sha)) {
        // The whole point of the fingerprint: this costs nothing, and it is the
        // only way a prefix that has drifted out of agreement with the answer
        // path becomes visible instead of just expensive.
        await record('prefix_mismatch', { prefix_sha256: sha, detail: { known_count: known.length } });
        continue;
      }

      let res;
      try {
        res = await fetchImpl('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          signal: AbortSignal.timeout(WARM_TIMEOUT_MS),
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          // max_tokens 0 runs prefill and returns immediately: the cache entry
          // is touched, no output tokens are billed, and the response carries
          // the usage that tells us whether it was read or written. No
          // tool_choice -- forcing one is refused with max_tokens 0.
          body: JSON.stringify({
            model,
            max_tokens: 0,
            system: prefix.blocks,
            tools: prefix.tools,
            messages: [{ role: 'user', content: WARM_PLACEHOLDER }],
          }),
        });
      } catch (err) {
        await record('provider_error', { prefix_sha256: sha, detail: { message: String(err?.message || err) } });
        continue;
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        await record('provider_error', { prefix_sha256: sha, detail: { status: res.status, body: body.slice(0, 300) } });
        continue;
      }

      const payload = await res.json().catch(() => ({}));
      const usage = payload?.usage ?? {};
      const read = Number(usage.cache_read_input_tokens ?? 0);
      const written = Number(usage.cache_creation_input_tokens ?? 0);
      // Written rather than read means the entry had already expired, so this
      // keep-alive paid the full write itself. It still leaves the workspace
      // warm, but a run of these means the window above is in the wrong place
      // -- which is why it is recorded under its own name.
      await record(written > read ? 'warmed_cold' : 'warmed', {
        prefix_sha256: sha,
        cache_read_tokens: read,
        cache_write_tokens: written,
        detail: { input_tokens: Number(usage.input_tokens ?? 0) },
      });
    }

    return json({
      ok: true,
      candidates: (candidates ?? []).length,
      warmed: runs.filter((r) => r.outcome === 'warmed').length,
      runs,
    });
  };
}
