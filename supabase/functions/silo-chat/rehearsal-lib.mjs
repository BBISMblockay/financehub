// A question asked again only to measure it (the scenario bank's --replay).
//
// It must change nothing, whoever is asking and whatever the question says, so
// the guard sits under the handler rather than in each tool: the request's
// database client can only read, and its calls to SILO's own functions are
// refused. A write tool added later is covered without being listed here.

const REFUSED = 'This question is being asked again as a test, so nothing was changed.';

// What a request keeps about itself: its log row, the answer it hands back,
// and the progress line a waiting page reads.
const OWN_RECORD = new Set(['silo_chat_audit_log', 'silo_chat_responses', 'silo_chat_progress']);

// Read-only database functions. Anything not named here is refused.
const READS = new Set(['silo_actions_enabled', 'silo_operation_catalog', 'silo_business_timezone', 'chat_run_readonly_query']);

const WRITES = new Set(['insert', 'update', 'upsert', 'delete']);

/** A refused query: awaitable, and chainable like the builder it stands for. */
function refused() {
  const settled = Promise.resolve({ data: null, error: { message: REFUSED } });
  const chain = new Proxy(function () {}, {
    get: (_t, key) => (key === 'then' || key === 'catch' || key === 'finally') ? settled[key].bind(settled) : () => chain,
  });
  return chain;
}

/** The same client, unable to change anything but the request's own record.
 *  @template T @param {T} client @returns {T} */
export function readOnlyClient(client) {
  return new Proxy(/** @type {any} */ (client), {
    get(target, key) {
      if (key === 'from') {
        return (/** @type {string} */ table) => {
          const query = target.from(table);
          if (OWN_RECORD.has(table)) return query;
          return new Proxy(query, {
            get(q, k) {
              if (WRITES.has(String(k))) return refused;
              return typeof q[k] === 'function' ? q[k].bind(q) : q[k];
            },
          });
        };
      }
      if (key === 'rpc') {
        return (/** @type {string} */ name, /** @type {any[]} */ ...rest) => READS.has(name) ? target.rpc(name, ...rest) : refused();
      }
      // Storage, functions and the rest are not something a question reads.
      if (key === 'storage' || key === 'functions' || key === 'schema') return undefined;
      return typeof target[key] === 'function' ? target[key].bind(target) : target[key];
    },
  });
}

/** fetch, with every call to SILO's own functions refused.
 *  @param {string} supabaseUrl
 *  @param {string[]} [refusals] each refused call, by function name: an answer that
 *  was refused something it read when it was asked for real cannot be compared
 *  @returns {typeof globalThis.fetch} */
export function readOnlyFetch(supabaseUrl, refusals = []) {
  return async (input, init) => {
    const url = String(/** @type {any} */ (input)?.url ?? input);
    const method = String(init?.method || /** @type {any} */ (input)?.method || 'GET').toUpperCase();
    if (method !== 'GET' || url.startsWith(supabaseUrl)) {
      refusals.push(url.startsWith(supabaseUrl) ? String(new URL(url).pathname.split('/').pop()) : 'outside');
      return new Response(JSON.stringify({ ok: false, error: REFUSED }), { status: 409, headers: { 'Content-Type': 'application/json' } });
    }
    return await globalThis.fetch(input, init);
  };
}
