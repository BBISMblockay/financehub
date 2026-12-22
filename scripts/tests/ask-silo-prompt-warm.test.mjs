// The Ask SILO prompt keep-alive: supabase/functions/silo-chat-prompt-warm.
//
// WHAT IS WORTH TESTING HERE. This function exists to turn a 33c cache write
// into a 1.7c cache read, and every way it can go wrong costs money quietly:
//
//   - it sends a prefix that is not what questions send -> it writes an entry
//     nobody reads, reports success, and the next question still costs 41c;
//   - it sends the request block too -> same thing, a different useless entry;
//   - it runs without the scheduler's key -> anyone on the internet can spend
//     SILO's model budget by curling it in a loop;
//   - it warms every candidate it is handed with no ceiling -> one bad
//     candidate list is a bill.
//
// So the assertions below are about the request's exact shape, the refusals,
// and what gets recorded -- not about "it returned 200".
//
// Run: node --test scripts/tests/ask-silo-prompt-warm.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  buildWarmPrefix, createPromptWarmHandler, MAX_WORKSPACES_PER_RUN, MIN_CALL_MS,
  RUN_BUDGET_MS, WARM_TIMEOUT_MS,
} from '../../supabase/functions/silo-chat-prompt-warm/handler.mjs';
import { prefixBlockHashes, promptPrefixSha256 } from '../../supabase/functions/silo-chat/prompt-cache-lib.mjs';
import { normalizeReports } from '../../supabase/functions/silo-chat/silo-reports-lib.mjs';
import { DEFAULT_CHAT_MODEL } from '../../supabase/functions/silo-chat/model-request-lib.mjs';

const CO = '11111111-1111-1111-1111-111111111111';
const CO2 = '22222222-2222-2222-2222-222222222222';
const KEY = 'cron-key-under-test';

const CATALOG = Array.from({ length: 20 }, (_, i) => ({
  relname: `rel_${String(i).padStart(2, '0')}`,
  relkind: 'table',
  columns: [{ name: 'id', type: 'uuid' }, { name: 'day_date', type: 'date' }],
  description: `What rel ${i} holds. More detail after the first sentence.`,
  keywords: ['sales'],
}));
const RELATION_USE = CATALOG.slice(0, 14).map((r) => ({ relname: r.relname }));
const REPORTS = [{
  id: 'aaaaaaaa-0000-4000-8000-000000000001',
  title: 'Daily Sales',
  description: 'Net sales by day. Second sentence.',
  parameters: [],
  queries_run: ['select 1'],
}];
const NOTES = [{ note: 'MLB is the biggest line', category: 'general', created_by_name: 'Blake', effective_until: null, is_expired: false }];

/** A supabase-js stand-in: records what was asked, answers from fixtures. */
function makeDb({ tables = {}, rpc = {}, insertFails = false } = {}) {
  const state = { selects: [], inserts: [], rpcCalls: [] };
  const builder = (table) => {
    const call = { table, filters: [], orders: [], limit: null };
    state.selects.push(call);
    const chain = {
      select(cols) { call.columns = cols; return chain; },
      eq(col, val) { call.filters.push([col, val]); return chain; },
      is(col, val) { call.filters.push([col, val]); return chain; },
      order(col, opts) { call.orders.push([col, opts?.ascending !== false]); return chain; },
      limit(n) { call.limit = n; return chain; },
      insert(row) { state.inserts.push({ table, row }); return Promise.resolve({ error: insertFails ? { message: 'denied' } : null }); },
      then(resolve) { return Promise.resolve({ data: tables[table] ?? [], error: null }).then(resolve); },
    };
    return chain;
  };
  return {
    state,
    client: {
      from: builder,
      rpc(name) {
        state.rpcCalls.push(name);
        return Promise.resolve(rpc[name] ?? { data: [], error: null });
      },
    },
  };
}

const TABLES = {
  silo_chat_notes_v: NOTES,
  silo_chat_schema_catalog: CATALOG,
  silo_chat_relation_use: RELATION_USE,
  silo_chat_saved_reports: REPORTS,
};

const PREFIX = buildWarmPrefix({
  notes: NOTES,
  catalogRows: CATALOG,
  workspaceRelations: RELATION_USE.map((r) => r.relname),
  // Normalized, exactly as readPromptInputs hands them over.
  siloReports: normalizeReports(REPORTS),
});
const SHA = await promptPrefixSha256(PREFIX);

const candidate = (company = CO, shas = [SHA]) => ({
  company_entity_id: company,
  last_question_at: new Date().toISOString(),
  last_touch_at: new Date().toISOString(),
  recent_prefix_shas: shas,
});

/** A provider that answers like a max_tokens: 0 prefill. */
function makeProvider({ read = 41599, written = 0, status = 200, throws = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (throws) throw new Error('network down');
    if (status !== 200) return { ok: false, status, text: async () => 'nope' };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        content: [],
        stop_reason: 'max_tokens',
        usage: { input_tokens: 4, cache_read_input_tokens: read, cache_creation_input_tokens: written },
      }),
    };
  };
  return { calls, fetchImpl };
}

const env = (extra = {}) => (name) => ({ SILO_CRON_KEY: KEY, ANTHROPIC_API_KEY: 'sk-test', ...extra })[name] ?? '';
const post = (headers = { 'x-silo-cron-key': KEY }) => new Request('https://x/warm', { method: 'POST', headers });

const run = async ({
  candidates = [candidate()], provider = makeProvider(), envOverrides = {}, req = post(),
  now = () => 1000, ...limits
} = {}) => {
  const db = makeDb({ tables: TABLES, rpc: { silo_chat_prompt_warm_candidates: { data: candidates, error: null } } });
  const handler = createPromptWarmHandler({
    env: env(envOverrides), createDb: () => db.client, fetchImpl: provider.fetchImpl, now, ...limits,
  });
  const res = await handler(req);
  return { res, body: await res.json(), db, provider };
};

test('the scheduler key is the only way in', async () => {
  const noHeader = await run({ req: post({}) });
  assert.equal(noHeader.res.status, 401);
  assert.equal(noHeader.provider.calls.length, 0, 'and nothing is spent');

  const wrong = await run({ req: post({ 'x-silo-cron-key': 'guess' }) });
  assert.equal(wrong.res.status, 401);

  // An unset secret must refuse everyone rather than admit everyone -- the
  // failure mode that turns a scheduled job into an open billing endpoint.
  const unset = await run({ envOverrides: { SILO_CRON_KEY: '' }, req: post({ 'x-silo-cron-key': '' }) });
  assert.equal(unset.res.status, 401);
  assert.equal(unset.provider.calls.length, 0);
});

test('a GET is refused', async () => {
  const db = makeDb();
  const handler = createPromptWarmHandler({ env: env(), createDb: () => db.client, fetchImpl: async () => { throw new Error('no'); } });
  const res = await handler(new Request('https://x/warm', { method: 'GET' }));
  assert.equal(res.status, 405);
});

test('with no candidates nothing is sent and nothing is recorded', async () => {
  const { res, body, provider, db } = await run({ candidates: [] });
  assert.equal(res.status, 200);
  assert.equal(body.candidates, 0);
  assert.equal(provider.calls.length, 0);
  assert.equal(db.state.inserts.length, 0);
});

test('a matching fingerprint sends exactly the cached prefix, and nothing else', async () => {
  const { body, provider, db } = await run();
  assert.equal(provider.calls.length, 1, 'one request per workspace');
  const sent = provider.calls[0].body;

  assert.equal(sent.max_tokens, 0, 'prefill only: no output tokens are billed');
  assert.ok(!('tool_choice' in sent), 'forcing a tool is refused with max_tokens 0');
  assert.equal(sent.messages.length, 1, 'one placeholder message');
  assert.equal(sent.messages[0].role, 'user');

  // THE POINT OF THE WHOLE FUNCTION: the blocks are the hour-long ones, in
  // order, and the five-minute request block is NOT among them. Sending it
  // would cache a different prefix -- one no question ever reads.
  assert.equal(sent.system.length, 2, 'core and workspace, and only those');
  assert.ok(sent.system.every((b) => b.cache_control?.ttl === '1h'), 'both are the hour-long blocks');
  assert.ok(sent.system[0].text.startsWith('You are the SILO data assistant'), 'the core comes first');
  assert.ok(sent.system[1].text.includes('rel_00'), 'then the workspace map');
  assert.ok(!JSON.stringify(sent.system).includes("Today's date is"), 'the per-question block is absent');

  assert.ok(sent.tools.some((t) => t.name === 'run_sql'), 'the tools ride in the same cached prefix');
  assert.ok(sent.tools.some((t) => t.name === 'run_silo_report'), 'including the report tool, since this workspace has reports');

  assert.equal(provider.calls[0].init.headers['x-api-key'], 'sk-test');
  const recorded = db.state.inserts.find((i) => i.table === 'silo_chat_prompt_warm_runs');
  assert.ok(recorded, 'the run is recorded');
  assert.equal(recorded.row.outcome, 'warmed');
  assert.equal(recorded.row.company_entity_id, CO);
  assert.equal(Number(recorded.row.cache_read_tokens), 41599, 'and what it read, so the saving is auditable');
  assert.equal(Number(recorded.row.cache_write_tokens), 0);
  assert.equal(recorded.row.prefix_sha256, SHA);
  assert.equal(body.warmed, 1);
});

test('the same model as the answer path, from the same env var', async () => {
  const { provider } = await run({ envOverrides: { CHAT_MODEL: 'claude-sonnet-5-5' } });
  assert.equal(provider.calls[0].body.model, 'claude-sonnet-5-5',
    'a cache entry belongs to one model: warming on another writes one no question can read');
  const dflt = await run();
  assert.equal(dflt.provider.calls[0].body.model, DEFAULT_CHAT_MODEL, 'and the default is the answer path\'s own');
  const answers = readFileSync(new URL('../../supabase/functions/silo-chat/index.ts', import.meta.url), 'utf8');
  assert.match(answers, /const MODEL = Deno\.env\.get\('CHAT_MODEL'\) \|\| DEFAULT_CHAT_MODEL;/);
});

test('a prefix that does not match what questions send spends nothing', async () => {
  const { body, provider, db } = await run({ candidates: [candidate(CO, ['some-other-hash'])] });
  assert.equal(provider.calls.length, 0, 'the model is never called');
  const row = db.state.inserts[0].row;
  assert.equal(row.outcome, 'prefix_mismatch');
  assert.equal(row.prefix_sha256, SHA, 'and what we built is recorded, so the drift is diagnosable');
  assert.equal(body.warmed, 0);
});

test('a workspace with no recorded fingerprints spends nothing', async () => {
  const { provider, db } = await run({ candidates: [candidate(CO, null)] });
  assert.equal(provider.calls.length, 0);
  assert.equal(db.state.inserts[0].row.outcome, 'prefix_mismatch');
});

test('a write instead of a read is recorded under its own name', async () => {
  const { db } = await run({ provider: makeProvider({ read: 0, written: 41599 }) });
  const row = db.state.inserts[0].row;
  assert.equal(row.outcome, 'warmed_cold',
    'the entry had expired, so this keep-alive paid the write it exists to avoid');
  assert.equal(Number(row.cache_write_tokens), 41599);
});

test('a provider failure is recorded, not thrown', async () => {
  const refused = await run({ provider: makeProvider({ status: 500 }) });
  assert.equal(refused.res.status, 200, 'one workspace failing does not fail the tick');
  assert.equal(refused.db.state.inserts[0].row.outcome, 'provider_error');

  const down = await run({ provider: makeProvider({ throws: true }) });
  assert.equal(down.db.state.inserts[0].row.outcome, 'provider_error');
});

test('every company-scoped read carries its company id', async () => {
  const { db } = await run();
  const scoped = ['silo_chat_notes_v', 'silo_chat_relation_use'];
  for (const table of scoped) {
    const call = db.state.selects.find((s) => s.table === table);
    assert.ok(call, `${table} is read`);
    assert.ok(call.filters.some(([col, val]) => col === 'company_entity_id' && val === CO),
      `${table} is filtered to the company the database named -- the service role bypasses RLS, so this filter IS the tenant boundary`);
  }
  const catalog = db.state.selects.find((s) => s.table === 'silo_chat_schema_catalog');
  assert.ok(catalog.filters.some(([col, val]) => col === 'is_hidden' && val === false),
    'and a hidden relation never reaches a prompt');
});

test('no more workspaces per tick than the ceiling', async () => {
  const many = Array.from({ length: MAX_WORKSPACES_PER_RUN + 4 }, (_, i) => candidate(i ? CO2 : CO));
  const { provider } = await run({ candidates: many });
  assert.equal(provider.calls.length, MAX_WORKSPACES_PER_RUN,
    'a surprise candidate list cannot become a surprise bill');
});

test('a missing model key refuses before reading anything', async () => {
  const { res, provider } = await run({ envOverrides: { ANTHROPIC_API_KEY: '' } });
  assert.equal(res.status, 500);
  assert.equal(provider.calls.length, 0);
});

test('the fingerprint covers the tools as well as the blocks', async () => {
  // The provider renders tools -> system -> messages, so a changed tool
  // description moves the cached prefix. If the hash ignored the tools, the
  // keep-alive would happily warm an entry the questions no longer use.
  const withFewerTools = {
    tools: PREFIX.tools.filter((t) => t.name !== 'web_search'),
    blocks: PREFIX.blocks,
  };
  assert.notEqual(await promptPrefixSha256(withFewerTools), SHA);
});

// ── the caller's clock, which is the one that matters (review, #1569) ───────
// `silo_cron_http` sets CURLOPT_TIMEOUT_MS to 25,000 and reads a timeout as
// status 0: an error on the job's own row and no result read back. The first
// version of this function warmed candidates one after another at up to 20s
// each, so two slow providers could outlast the caller -- the warming itself
// would still finish, but the tick would be recorded as FAILED, which is the
// signal that is supposed to mean something is wrong.

/** A provider that takes `ms` to answer, and says how many calls were ever in
 *  flight at once. */
function makeSlowProvider(ms, { hang = false } = {}) {
  const calls = [];
  let live = 0;
  let peak = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ body: JSON.parse(init.body) });
    live++;
    peak = Math.max(peak, live);
    try {
      if (hang) {
        // Never answers on its own: only the abort signal ends it, which is
        // what a real hung provider does to the run's budget.
        await new Promise((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      await new Promise((r) => setTimeout(r, ms));
      return {
        ok: true,
        status: 200,
        json: async () => ({ usage: { input_tokens: 4, cache_read_input_tokens: 41599, cache_creation_input_tokens: 0 } }),
      };
    } finally {
      live--;
    }
  };
  return { calls, fetchImpl, peak: () => peak };
}

test('a full tick of slow workspaces answers the scheduler well inside its 25s', async () => {
  const provider = makeSlowProvider(120);
  const many = Array.from({ length: MAX_WORKSPACES_PER_RUN }, () => candidate());
  const started = Date.now();
  const { db } = await run({ candidates: many, provider });
  const elapsed = Date.now() - started;
  assert.equal(provider.calls.length, MAX_WORKSPACES_PER_RUN, 'every candidate was warmed');
  assert.ok(provider.peak() > 1, `the calls ran one after another (peak in flight ${provider.peak()})`);
  // Sequentially this is 10 x 120ms; concurrently it is about one call.
  assert.ok(elapsed < 120 * MAX_WORKSPACES_PER_RUN / 2,
    `a full tick took ${elapsed}ms, which scales with the candidate count`);
  assert.equal(db.state.inserts.filter((i) => i.row.outcome === 'warmed').length, MAX_WORKSPACES_PER_RUN);
});

test('the per-call cap and the run budget both sit under the caller`s 25s', () => {
  // Read as numbers rather than taken on trust: these two are the whole
  // argument that the handler answers before silo_cron_http gives up.
  assert.ok(RUN_BUDGET_MS <= 20000, `the run budget is ${RUN_BUDGET_MS}ms`);
  assert.ok(WARM_TIMEOUT_MS < RUN_BUDGET_MS, 'one call could use the whole run');
});

test('a provider that never answers costs its own candidate, not the run', async () => {
  const provider = makeSlowProvider(0, { hang: true });
  // AbortSignal.timeout's timer is unref'd in Node, so without something
  // holding the loop open the test process drains before the abort fires. The
  // real runtime always has the open HTTP request holding it.
  const hold = setInterval(() => {}, 25);
  const started = Date.now();
  let res; let db;
  try {
    ({ res, db } = await run({
      candidates: [candidate(), candidate()], provider, budgetMs: 250, callTimeoutMs: 250, minCallMs: 10,
    }));
  } finally {
    clearInterval(hold);
  }
  const elapsed = Date.now() - started;
  assert.equal(res.status, 200, 'the scheduler still gets an answer');
  assert.ok(elapsed < 2000, `the run took ${elapsed}ms with a hung provider`);
  assert.equal(db.state.inserts.length, 2, 'both candidates are accounted for');
  for (const i of db.state.inserts) assert.equal(i.row.outcome, 'provider_error');
});

test('a candidate the budget cannot see through is deferred, never half-warmed', async () => {
  // A clock that has already eaten the budget by the time the candidate is
  // reached: no request is sent, the row says so, and the next tick (ten
  // minutes, inside a thirteen-minute window) has this workspace again.
  let t = 1000;
  const provider = makeProvider();
  const { db, body } = await run({
    provider, budgetMs: 100, minCallMs: MIN_CALL_MS, now: () => { t += 60; return t; },
  });
  assert.equal(provider.calls.length, 0, 'a request was billed that could not have finished');
  assert.equal(db.state.inserts[0].row.outcome, 'deferred');
  assert.equal(body.warmed, 0);
});

// ── a mismatch has to be diagnosable (production, 2026-12-07) ──────────────
// The first real window reported prefix_mismatch and the single hash could not
// say whether the tools, the core or the workspace block had moved, so the only
// diagnosis available was a guess. Each piece is now hashed on its own.

test('a mismatch records a hash per piece, naming where the two paths differ', async () => {
  const { db } = await run({ candidates: [candidate(CO, ['not-the-sha'])] });
  const row = db.state.inserts[0].row;
  assert.equal(row.outcome, 'prefix_mismatch');
  const parts = row.detail?.parts;
  assert.ok(parts, 'a mismatch with no per-piece hashes cannot be diagnosed');
  assert.deepEqual(Object.keys(parts).sort(), ['block_0', 'block_1', 'tools'],
    'the tool list and both hour-long blocks are each hashed');
  assert.deepEqual(parts, await prefixBlockHashes(PREFIX), 'the hashes are of what it built');
});

test('the notes read is sorted totally, not just by time', async () => {
  // created_at alone is not an order over these rows (Baseballism: 30 notes,
  // 23 distinct timestamps), so the tied ones arrive in whatever order the
  // plan gives -- which differed between this path and the answer path, and is
  // not guaranteed to repeat between two questions either. A cached block has
  // to be byte-identical to be cached at all.
  const { db } = await run();
  const notes = db.state.selects.find((s) => s.table === 'silo_chat_notes_v');
  assert.deepEqual(notes.orders, [['created_at', true], ['id', true]],
    'the notes order must be total, and the same one the answer path uses');
});
