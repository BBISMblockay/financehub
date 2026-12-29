/* A fake Supabase that actually stores rows and APPLIES FILTERS.
 *
 * The first version of this returned { error: null } from every update
 * regardless of its .eq()/.is()/.lt() chain. That was enough to prove a
 * sweep had been CALLED and nothing more -- so "both tables swept" passed
 * while saying nothing about which rows were touched, which is the only
 * part that matters. A sweep that marks the wrong rows missing and a sweep
 * that marks the right ones are indistinguishable to a fake that ignores
 * predicates (caught in review of PR #634).
 *
 * Supports the surface runCollectionsSync uses:
 *   from(t).insert(row).select(cols).single()
 *   from(t).upsert(rows, { onConflict })      -- merges on the conflict key
 *   from(t).update(patch).eq().is().lt().neq() -- filtered, awaited
 *   from(t).delete().eq().not(col,'in',list).select()  -- filtered, returns rows
 *   from(t).select().eq().not(col,'is',null)   -- rows whose col is set
 *   from(t).select().eq().in().gt()            -- filtered read, awaited
 *   from(t).select().eq().maybeSingle()        -- one row or null
 *
 * Filters are evaluated against stored rows, so a test can assert on the
 * table's resulting CONTENT rather than on call shapes.
 */

let autoId = 0;

/**
 * `beforeWrite(table, { op, existing, incoming, rowsOf })` -- optional hook
 * standing in for a database BEFORE trigger. Return false to drop the write.
 * Applied to upsert() only (the path the sync cores use); direct insert()
 * stays raw so fixtures can seed any row. A test that models a real trigger
 * here must say which migration it mirrors -- the fake proves the caller's
 * behaviour GIVEN the rule; the database suite proves the rule.
 */
export function createFakeSupabase({ beforeWrite = null } = {}) {
  /** @type {Map<string, object[]>} */
  const tables = new Map();
  const calls = { inserts: [], upserts: [], updates: [], deletes: [], rpcs: [] };

  const rowsOf = (t) => {
    if (!tables.has(t)) tables.set(t, []);
    return tables.get(t);
  };

  /** PostgREST renders an `in` list as `("a","b")`. The retirement sweep in
   * runShopDomainsSync builds exactly that string, so the fake has to parse it
   * rather than accept it blindly -- otherwise a sweep that deletes the whole
   * allowlist and one that deletes only retired hosts look identical here, and
   * this table authorises outbound fetches. */
  const parseInList = (raw) => new Set(
    String(raw ?? '').replace(/^\(|\)$/g, '')
      .split(',')
      .map((s) => s.trim().replace(/^"|"$/g, ''))
      .filter(Boolean),
  );

  /** A column, or a PostgREST JSON path into one.
   *
   * `meta->>key` and `meta->a->>b` are real PostgREST filters and the
   * Integrations page depends on them: the pause note's UPDATE pins the
   * import's own fields so a concurrent window cannot be overwritten. A fake
   * that ignored the path would match every row and prove the opposite of
   * what the test asks. `->>` yields text, as Postgres does.
   */
  const readPath = (row, col) => {
    if (!col.includes('->')) return row[col];
    const [head, ...rest] = col.split('->');
    let v = row[head.trim()];
    for (const raw of rest) {
      const asText = raw.startsWith('>');
      const key = (asText ? raw.slice(1) : raw).trim().replace(/^'|'$/g, '');
      if (v === null || v === undefined || typeof v !== 'object') return undefined;
      v = v[key];
      if (asText) return v === null || v === undefined ? undefined
        : (typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    return v;
  };

  const matches = (row, filters) => filters.every((f) => {
    const v = readPath(row, f.col);
    if (f.op === 'eq') return v === f.val;
    if (f.op === 'neq') return v !== f.val;
    if (f.op === 'is') return f.val === null ? (v === null || v === undefined) : v === f.val;
    if (f.op === 'not_is_null') return v !== null && v !== undefined;
    if (f.op === 'lt') return v != null && v < f.val;
    if (f.op === 'gt') return v != null && v > f.val;
    if (f.op === 'gte') return v != null && v >= f.val;
    if (f.op === 'lte') return v != null && v <= f.val;
    if (f.op === 'in') return Array.isArray(f.val) && f.val.includes(v);
    if (f.op === 'not_in') return !parseInList(f.val).has(v);
    throw new Error(`fake-supabase: unsupported filter ${f.op}`);
  });

  function deleteBuilder(table) {
    const filters = [];
    let wantSelect = false;
    const run = () => {
      const all = rowsOf(table);
      const doomed = all.filter((r) => matches(r, filters));
      const survivors = all.filter((r) => !matches(r, filters));
      tables.set(table, survivors);
      calls.deletes.push({ table, filters, deleted: doomed.map((r) => ({ ...r })) });
      return { data: wantSelect ? doomed.map((r) => ({ ...r })) : null, error: null };
    };
    const builder = {
      eq(col, val) { filters.push({ op: 'eq', col, val }); return builder; },
      neq(col, val) { filters.push({ op: 'neq', col, val }); return builder; },
      is(col, val) { filters.push({ op: 'is', col, val }); return builder; },
      lt(col, val) { filters.push({ op: 'lt', col, val }); return builder; },
      gt(col, val) { filters.push({ op: 'gt', col, val }); return builder; },
      gte(col, val) { filters.push({ op: 'gte', col, val }); return builder; },
      lte(col, val) { filters.push({ op: 'lte', col, val }); return builder; },
      // supabase-js `.in(col, array)` -- a JS array, unlike the PostgREST
      // string form `.not(col, 'in', '(...)')` above.
      in(col, val) { filters.push({ op: 'in', col, val }); return builder; },
      not(col, op, val) {
        // `.not(col, 'is', null)` is how loadLocationMap asks for rows whose
        // shopify_location_id is set; it is a different filter from not-in and
        // silently accepting it as one would make an unfiltered read look
        // filtered.
        if (op === 'is' && val === null) { filters.push({ op: 'not_is_null', col }); return builder; }
        if (op !== 'in') throw new Error(`fake-supabase: unsupported not(${op})`);
        filters.push({ op: 'not_in', col, val });
        return builder;
      },
      select() { wantSelect = true; return builder; },
      then(resolve) { return resolve(run()); },
    };
    return builder;
  }

  function selectBuilder(table) {
    const filters = [];
    const orders = [];
    let range = null;
    let limit = null;
    // PostgREST ordering: ascending by default, nulls LAST when ascending
    // unless nullsFirst says otherwise. A caller that pages with .range()
    // depends on this being a real sort, not the insertion order.
    const compare = (a, b) => {
      for (const o of orders) {
        const av = a[o.col], bv = b[o.col];
        const an = av === null || av === undefined, bn = bv === null || bv === undefined;
        if (an || bn) {
          if (an && bn) continue;
          const nullsFirst = o.nullsFirst ?? !o.ascending;
          return (an ? -1 : 1) * (nullsFirst ? 1 : -1);
        }
        if (av === bv) continue;
        const c = av < bv ? -1 : 1;
        return o.ascending ? c : -c;
      }
      return 0;
    };
    const builder = {
      eq(col, val) { filters.push({ op: 'eq', col, val }); return builder; },
      in(col, val) { filters.push({ op: 'in', col, val }); return builder; },
      gt(col, val) { filters.push({ op: 'gt', col, val }); return builder; },
      lt(col, val) { filters.push({ op: 'lt', col, val }); return builder; },
      is(col, val) { filters.push({ op: 'is', col, val }); return builder; },
      // loadLocationMap reads `locations` with .not('shopify_location_id','is',null):
      // only rows whose Shopify id is actually set are legacy direct mappings.
      not(col, op, val) {
        if (op === 'is' && val === null) { filters.push({ op: 'not_is_null', col }); return builder; }
        if (op !== 'in') throw new Error(`fake-supabase: unsupported not(${op})`);
        filters.push({ op: 'not_in', col, val });
        return builder;
      },
      order(col, opts = {}) { orders.push({ col, ascending: opts.ascending ?? true, nullsFirst: opts.nullsFirst }); return builder; },
      range(from, to) { range = [from, to]; return builder; },
      limit(n) { limit = n; return builder; },
      // PostgREST: `single()` errors unless exactly one row matched;
      // `maybeSingle()` returns null for none. runWindowedHistory re-reads one
      // connection row per window with maybeSingle, and the difference matters
      // -- a missing row must read as "nothing stored", not as an exception.
      async single() {
        const { data } = await builder;
        if (data.length !== 1) return { data: null, error: { code: 'PGRST116', message: `expected 1 row, got ${data.length}` } };
        return { data: data[0], error: null };
      },
      async maybeSingle() {
        const { data } = await builder;
        if (data.length > 1) return { data: null, error: { code: 'PGRST116', message: `expected 0 or 1 row, got ${data.length}` } };
        return { data: data[0] ?? null, error: null };
      },
      then(resolve) {
        let rows = rowsOf(table).filter((r) => matches(r, filters)).map((r) => ({ ...r }));
        if (orders.length) rows = rows.sort(compare);
        if (range) rows = rows.slice(range[0], range[1] + 1);
        if (limit != null) rows = rows.slice(0, limit);
        return resolve({ data: rows, error: null });
      },
    };
    return builder;
  }

  function updateBuilder(table, patch) {
    const filters = [];
    let wantSelect = false;
    const run = () => {
      const affected = rowsOf(table).filter((r) => matches(r, filters));
      for (const r of affected) Object.assign(r, patch);
      calls.updates.push({ table, patch, filters, affected: affected.length });
      // A conditional UPDATE is only useful to the caller if it can see
      // whether it matched: zero rows back is how the page learns the state
      // moved under it. PostgREST returns the rows when asked.
      return {
        data: wantSelect ? affected.map((r) => ({ ...r })) : null,
        error: null,
        count: affected.length,
      };
    };
    const builder = {
      eq(col, val) { filters.push({ op: 'eq', col, val }); return builder; },
      neq(col, val) { filters.push({ op: 'neq', col, val }); return builder; },
      is(col, val) { filters.push({ op: 'is', col, val }); return builder; },
      lt(col, val) { filters.push({ op: 'lt', col, val }); return builder; },
      gte(col, val) { filters.push({ op: 'gte', col, val }); return builder; },
      select() { wantSelect = true; return builder; },
      then(resolve) { return resolve(run()); },
    };
    return builder;
  }

  /* RPCs, implemented against the same stored rows.
   *
   * A stub returning a canned answer would let a broken resume and a working
   * one both pass -- the whole question is which days the caller SKIPS and
   * which rows the sweep REMOVES, and neither is observable unless the fake
   * really computes them from the table. `missingRpcs` lets a test assert the
   * feature-detect path (migration not applied yet) instead of pretending it
   * cannot happen.
   */
  const missingRpcs = new Set();
  // 20261013220000's "are order facts keyed per company yet?" Defaults to
  // false: the fake behaves as production did before that migration, so the
  // tenant guard's protection is what tests see unless they opt in.
  let orderFactsPerCompany = false;
  const rpcHandlers = {
    shopify_order_facts_keyed_by_company() {
      return { data: orderFactsPerCompany, error: null };
    },
    shopify_landing_pages_covered_days({ p_company_entity_id, p_shop_domain, p_since, p_until }) {
      const days = new Set(rowsOf('shopify_landing_pages_daily')
        .filter((r) => r.company_entity_id === p_company_entity_id
          && r.shop_domain === p_shop_domain
          && r.day_date >= p_since && r.day_date <= p_until)
        .map((r) => r.day_date));
      return { data: [...days].sort(), error: null };
    },
    shopify_landing_pages_sweep_day({ p_company_entity_id, p_shop_domain, p_day, p_keep_paths }) {
      // Mirrors the function's own guard. An empty keep-list must never mean
      // "delete the whole day" -- that is a bad fetch, not a restatement.
      if (!p_keep_paths || p_keep_paths.length === 0) {
        return { data: null, error: { message: 'refusing to sweep with an empty keep-list' } };
      }
      const keep = new Set(p_keep_paths);
      const all = rowsOf('shopify_landing_pages_daily');
      const doomed = all.filter((r) => r.company_entity_id === p_company_entity_id
        && r.shop_domain === p_shop_domain
        && r.day_date === p_day
        && !keep.has(r.landing_page_path));
      tables.set('shopify_landing_pages_daily', all.filter((r) => !doomed.includes(r)));
      calls.rpcs.push({ fn: 'shopify_landing_pages_sweep_day', deleted: doomed.map((r) => ({ ...r })) });
      return { data: doomed.length, error: null };
    },
  };

  return {
    calls,
    tables,
    rows: (t) => rowsOf(t).map((r) => ({ ...r })),
    /** Make an RPC behave as though its migration has not been applied. */
    breakRpc(name) { missingRpcs.add(name); },
    /** Behave as though 20261013220000 (order facts per company) has applied. */
    setOrderFactsPerCompany(on) { orderFactsPerCompany = !!on; },
    async rpc(fn, args) {
      calls.rpcs.push({ fn, args });
      if (missingRpcs.has(fn)) {
        return { data: null, error: { code: '42883', message: `function public.${fn} does not exist` } };
      }
      const handler = rpcHandlers[fn];
      if (!handler) throw new Error(`fake-supabase: unstubbed rpc ${fn}`);
      return handler(args || {});
    },
    from(table) {
      return {
        insert(row) {
          const stored = { id: `row-${++autoId}`, ...row };
          rowsOf(table).push(stored);
          calls.inserts.push({ table, row: stored });
          return {
            select: () => ({ single: async () => ({ data: { ...stored }, error: null }) }),
          };
        },
        upsert(rows, opts) {
          const keys = String(opts?.onConflict || '').split(',').map((k) => k.trim()).filter(Boolean);
          if (!keys.length) throw new Error('fake-supabase: upsert without onConflict');
          for (const incoming of rows) {
            const existing = rowsOf(table).find((r) => keys.every((k) => r[k] === incoming[k]));
            const op = existing ? 'update' : 'insert';
            if (beforeWrite && beforeWrite(table, { op, existing, incoming, rowsOf }) === false) continue;
            if (existing) Object.assign(existing, incoming);
            else rowsOf(table).push({ id: `row-${++autoId}`, ...incoming });
          }
          calls.upserts.push({ table, rows, opts });
          return Promise.resolve({ error: null });
        },
        select() { return selectBuilder(table); },
        update(patch) { return updateBuilder(table, patch); },
        delete() { return deleteBuilder(table); },
      };
    },
  };
}
