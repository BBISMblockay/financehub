// The database map Ask SILO is shown: which relations get a full card, and
// what the rest look like.
//
// Extracted from index.ts on 2026-10-29 for the same reason as budget-lib.mjs
// and evidence-scope.mjs -- it is a pure function whose OUTPUT TEXT is the
// thing that decides whether the model guesses a column name, and the only
// test it had read index.ts as a string (`has(SRC, ...)` in prompt.test.mjs).
// A source-text assertion cannot tell "the column list is rendered" from "the
// column list is rendered for the wrong set of relations", which is precisely
// the class of mistake this file has already shipped once.
//
// WHY THE INDEX LINE CARRIES COLUMN NAMES (measured 2026-10-29).
//
// 282 of 2,752 logged statements failed with "column ... does not exist", and
// 172 of 529 answered questions -- a THIRD of them -- contained at least one.
// The reflex reading is that the curated descriptions are thin, and 215 of 322
// relations do carry no keywords at all. But the logs say otherwise.
//
// `launch_calendar` was guessed 17 times (lc.launch_title, lc.name,
// lc.description). Its catalog description, written in
// 20260821210000_silo_chat_schema_catalog.sql, opens:
//
//   "Marketing launch pipeline. The name column is title (not launch_name or
//    name); date columns are launch_date and preview_start_date -- ..."
//
// The answer was already written down, in the exact words needed, and the
// model never saw it: in all 17 of those requests `launch_calendar` was an
// index line rather than a full card (0 had the card; 1 fetched it mid-flight
// with describe_relations). And the index line was built from
// `description.split('. ')[0]` -- "Marketing launch pipeline." -- which drops
// the sentence that exists to prevent this.
//
// So this was never a content gap. The renderer was throwing the guidance away
// one sentence after it started. Adding more descriptions would have been
// written into the same hole.
//
// The fix is to put the column NAMES on every index line, which cures the
// failure directly rather than by advice: a model that can see `title` does
// not reach for `launch_title`. Measured cost on the live catalog: the index
// grows from ~21,000 to ~99,000 characters, about +19.5k tokens on a system
// prompt that was ~25k. That is a real price and it is paid on every question.
// It is worth it because the thing it replaces is also expensive -- a guessed
// column costs a whole extra round, at a full prompt read plus ~5s of latency,
// on a third of all questions -- and because the prompt is cached, so the
// growth is charged at cache-read rates after the first call of a request.
//
// Types are deliberately NOT included: names are what the failures are about,
// and types would roughly double the added bytes again. describe_relations
// remains the only way to get types, curated meaning and measured date
// coverage, and the preamble below is worded to keep that true -- the risk of
// handing over names is that the model stops asking for the rest, so the index
// says what a name list does and does not settle.

/** Full column cards for at most this many relations, chosen by how well they
 *  match the question's own words. */
export const SCHEMA_DETAIL_LIMIT = 8;

/** Topped up when keyword matching finds fewer than the limit -- a generic
 *  business question ("how are we doing?") still deserves detail on the
 *  workhorse tables. */
export const SCHEMA_CORE_RELS = [
  'sales_by_day_verification_v',
  'inventory_workboard_v',
  'products_master',
  'shopify_orders_v',
];

/** Longest first-sentence summary kept on an index line. */
export const MAX_INDEX_SUMMARY_CHARS = 140;

/** WHAT THE INDEX CARRIES, AND WHY IT IS NOT EVERYTHING (measured 2026-12-06).
 *
 *  The index above renders EVERY non-hidden relation: 421 of them on
 *  production, 135,621 characters, and the bulk of an 83,511-token cached
 *  prefix. It is written at the 1-hour cache rate the first time a workspace
 *  asks in an hour, which is most of what made that question cost ~90c.
 *
 *  Replayed over the 644 logged questions that ran SQL (6 workspaces, 7,606
 *  relation uses): only 162 distinct relations have EVER been queried. The
 *  eight ranked cards alone would have covered every relation a question used
 *  in 31% of them -- so the cards are not a substitute for the index, which is
 *  why this file renders both. But the cards PLUS the relations that same
 *  workspace had used BEFORE that question covered 76% at 40 relations and
 *  82% at 60, counting only prior questions.
 *
 *  So when a workspace has a history of its own, the index is built from that
 *  history instead of from the whole catalog, and `findRelations` (the
 *  find_relations tool) is how the model reaches the rest. A workspace with
 *  too little history keeps the complete index: a thin index plus a model that
 *  does not know what it is missing is how a question gets answered from the
 *  wrong table, and no cost saving is worth that.
 */
export const LEAN_INDEX_RELATION_LIMIT = 60;

/** Below this many distinct relations in a workspace's own record, the index
 *  stays complete. Chosen from the replay: the smallest workspace that was
 *  well served by its own history had used 10, and 12 keeps a brand-new
 *  workspace on the full map through its first several questions. */
export const LEAN_INDEX_MIN_RELATIONS = 12;

/** Most one-line entries returned by one find_relations call. */
export const MAX_FIND_RESULTS = 12;

const columnNames = (r) =>
  (r.columns || []).map((c) => String((c && c.name) || '')).filter(Boolean);

/**
 * Rank the catalog against the question and render the map.
 *
 * @param {string} question
 * @param {Array<{relname: string, relkind: string, columns?: {name: string, type: string}[],
 *                description?: string|null, keywords?: string[]|null}>} rows
 * @returns {{ text: string, detailRelations: string[] }}
 */
export function buildSchemaSection(question, rows, indexOpts = {}) {
  if (!rows || !rows.length) {
    // Catalog unavailable (fetch failed / table empty) -- degrade to
    // discovery guidance rather than breaking chat.
    //
    // It is carried as `cardsText`, which is the PER-REQUEST half, and not as
    // `indexText`: this is a transient fact about one request, and the index
    // block is cached for the whole workspace for an hour, which would keep
    // "the map is unavailable" alive long after the catalog came back.
    // Returned in BOTH shapes because the split (2026-12-06) made callers read
    // the halves, and a caller reading only those got neither the map nor this
    // fallback during a catalog failure -- so the model was left to guess
    // column names, the one thing this text exists to prevent (review, #1557).
    const unavailable = '\n\nSchema map unavailable for this request -- discover table and column names via information_schema before querying; never guess a column name.';
    return {
      cardsText: unavailable,
      indexText: '',
      text: unavailable,
      detailRelations: [],
    };
  }
  // Rank on the PERSON'S OWN WORDS. Callers append page context ("What the
  // person sees on SILO's Today page ...", "About: ...") to the question, and
  // that context is often ten times longer than the ask: on 2026-12-22 "make
  // me a cash board" carried a Today summary about launches and margin, and
  // every one of the eight cards went to launch and sales relations while the
  // bank balances view -- the one relation the word "cash" was keyed to --
  // got none. The appended text is only a tie-break now: it is scored when
  // the person's words match nothing at all ("yes, do that").
  const full = String(question || '').toLowerCase();
  const own = full.split(/\n\n(?:what the person sees on silo's today page|about:)/, 1)[0];
  const rank = (q) => {
  const tokens = [...new Set(q.match(/[a-z0-9_]{4,}/g) || [])];
  return rows.map((r) => {
    const name = r.relname.toLowerCase();
    const desc = (r.description || '').toLowerCase();
    const kws = (r.keywords || []).map((k) => k.toLowerCase());
    // A name matches on its WORDS, not anywhere inside it: "board" is not
    // "dashboard", "workboard" or "onboarding". A plural or stem still
    // matches ("order" / "orders", "launches" / "launch").
    const parts = name.split('_').filter((p) => p.length >= 4);
    const nameHit = (t) => parts.some((p) => p === t || p.startsWith(t) || t.startsWith(p));
    // A curated keyword that IS the word the person used is as strong a
    // signal as the name: someone wrote it down for exactly that word.
    const kwExact = (t) => kws.some((k) => k === t || k.split(/\s+/).includes(t));
    let score = 0;
    for (const t of tokens) {
      if (nameHit(t)) score += 5;
      // ... and the more of a relation's keywords are about that word, the
      // more the relation is: four "cash" keywords outrank one (capped, so a
      // long keyword list cannot buy its way to the top).
      if (kwExact(t)) score += 5 + Math.min(3, kws.filter((k) => k.includes(t)).length - 1);
      else if (kws.some((k) => k.includes(t) || t.includes(k))) score += 3;
      else if (desc.includes(t)) score += 1;
    }
    if (q.includes(name)) score += 10;
    return { r, score };
  });
  };
  let scored = rank(own);
  if (own !== full && !scored.some((s) => s.score > 0)) scored = rank(full);
  const detail = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, SCHEMA_DETAIL_LIMIT)
    .map((s) => s.r);
  for (const core of SCHEMA_CORE_RELS) {
    if (detail.length >= SCHEMA_DETAIL_LIMIT) break;
    const row = rows.find((r) => r.relname === core);
    if (row && !detail.includes(row)) detail.push(row);
  }
  const detailNames = new Set(detail.map((r) => r.relname));

  const card = (r) =>
    `### ${r.relname} (${r.relkind})\nColumns: ${(r.columns || []).map((c) => `${c.name} (${c.type})`).join(', ')}${
      r.description ? `\n${r.description}` : ''
    }`;

  const CARDS_HEADER = `\n\nDatabase map (auto-generated from the live schema -- the table/view names and column names below are EXACT; trust them over memory, and never guess a column that isn't listed):

Most relevant to this question, with full columns:

`;
  return {
    // The two halves are built separately because they have DIFFERENT
    // LIFETIMES, and that is worth real money. The index is the same text for
    // every question in a workspace -- it changes only when the schema does --
    // while the cards change with every question. Sent as one string they were
    // re-cached together on every request: ~70,000 tokens written per typed
    // question, of which the index was about two thirds (measured on
    // production 2026-12-06: 485 relations, 8,110 columns, 147,033 characters).
    // Kept here as one `text` as well, so anything that wants the whole map
    // still gets exactly what it got before.
    cardsText: CARDS_HEADER + detail.map(card).join('\n\n'),
    indexText: buildSchemaIndex(rows, indexOpts),
    text: CARDS_HEADER + detail.map(card).join('\n\n') + '\n\n' + buildSchemaIndex(rows, indexOpts),
    detailRelations: detail.map((r) => r.relname),
  };
}

/** EVERY relation, with its exact column names: the company-static half of the
 *  map, byte-identical for every question until the schema itself changes,
 *  which is what lets it be cached and READ rather than rewritten per request.
 *
 *  It deliberately includes the relations that also get a full card this
 *  request. Excluding them -- which is what the single-string version did --
 *  made this text depend on the question, and a text that changes with the
 *  question cannot be cached across questions. Eight duplicated index lines
 *  cost a few hundred characters; the dependency cost about 40,000 tokens a
 *  question.
 *
 *  @param {Array<{relname: string, relkind: string, columns?: {name: string, type: string}[],
 *                 description?: string|null}>} rows
 *  @returns {string} */
export function buildSchemaIndex(rows, { include } = {}) {
  if (!rows || !rows.length) return '';
  // `include` narrows the index to the relations a workspace's own questions
  // have used (see LEAN_INDEX_RELATION_LIMIT). A name in `include` that is not
  // in the catalog is simply absent -- the catalog, not this list, decides what
  // exists -- and an `include` that matches nothing falls back to the complete
  // index rather than sending a map with no tables in it.
  const asked = include ? (include instanceof Set ? include : new Set(include)) : null;
  const wanted = asked && asked.size ? asked : null;
  const shown = wanted ? rows.filter((r) => wanted.has(r.relname)) : rows;
  const partial = Boolean(wanted) && shown.length > 0 && shown.length < rows.length;
  const list = partial ? shown : rows;
  const indexLine = (r) => {
    const firstSentence = ((r.description || '').split('. ')[0] || '').trim();
    const short = firstSentence.length > MAX_INDEX_SUMMARY_CHARS
      ? `${firstSentence.slice(0, MAX_INDEX_SUMMARY_CHARS - 3)}...`
      : firstSentence;
    const cols = columnNames(r);
    return `- ${r.relname} (${r.relkind})${short ? ` -- ${short}` : ''}\n    columns: ${
      cols.length ? cols.join(', ') : '(none recorded)'
    }`;
  };
  const completeHeader = `Everything available in this workspace's database, each with its EXACT column names. Use these names verbatim -- if a name you expected is not in the list, it does not exist, and the right move is to read the list rather than try a variant. What a name list does NOT give you is the column's type, its curated business meaning, or how far back it actually goes, and those are what decide whether a figure means what it looks like. So before you draw a conclusion from one of these, or join it to something else, call describe_relations for its full card:`;
  // The partial header has one job the complete one never needed: stop the
  // model treating "not in this list" as "does not exist". That inference is
  // correct for the complete index and WRONG here, and it is the only way a
  // shorter index can produce a worse answer rather than a cheaper one.
  const partialHeader = `The relations this workspace's own questions actually use, each with its EXACT column names. Use these names verbatim. THIS LIST IS NOT THE WHOLE DATABASE -- it is what has been queried here before, and the database has many more tables and views. So a name missing from this list means only that nobody here has asked for it yet, NEVER that it does not exist: when the question needs something this list does not cover, call find_relations with the words of the question (it searches every relation's name, keywords, description and columns) and then describe_relations for what it returns. Do not guess a table name and do not conclude that SILO holds no such data because it is absent here. What a name list does NOT give you is the column's type, its curated business meaning, or how far back it actually goes, and those are what decide whether a figure means what it looks like. So before you draw a conclusion from one of these, or join it to something else, call describe_relations for its full card:`;
  return `${partial ? partialHeader : completeHeader}
${list.map(indexLine).join('\n')}`;
}

/** Search the WHOLE catalog for relations matching a question's words, for the
 *  find_relations tool. This is the other half of a partial index: the index
 *  says what this workspace works with, and this reaches everything else
 *  without touching the cached prefix (the match arrives as a tool result).
 *
 *  Scoring is deliberately broader than the card ranker's -- it also matches
 *  COLUMN names, because the thing a question names ("refunds", "landed cost")
 *  is often a column rather than a table.
 *
 *  @param {Array<object>} rows the full catalog
 *  @param {string[]|string} terms words from the question
 *  @param {number} limit
 *  @returns {{ relname: string, relkind: string, summary: string, columns: string[] }[]} */
export function findRelations(rows, terms, limit = MAX_FIND_RESULTS) {
  const list = Array.isArray(rows) ? rows : [];
  const words = (Array.isArray(terms) ? terms : String(terms || '').split(/[^A-Za-z0-9_]+/))
    .map((t) => String(t || '').trim().toLowerCase())
    .filter((t) => t.length >= 3);
  if (!list.length || !words.length) return [];
  const scored = list.map((r) => {
    const name = String(r.relname || '').toLowerCase();
    const desc = String(r.description || '').toLowerCase();
    const kws = (r.keywords || []).map((k) => String(k || '').toLowerCase());
    const cols = columnNames(r).map((c) => c.toLowerCase());
    let score = 0;
    for (const t of words) {
      if (name.includes(t)) score += 5;
      if (kws.some((k) => k.includes(t) || t.includes(k))) score += 3;
      if (desc.includes(t)) score += 1;
      if (cols.some((c) => c.includes(t))) score += 2;
    }
    return { r, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.r.relname.localeCompare(b.r.relname))
    .slice(0, Math.max(1, limit))
    .map(({ r }) => {
      const firstSentence = ((r.description || '').split('. ')[0] || '').trim();
      return {
        relname: r.relname,
        relkind: r.relkind,
        summary: firstSentence.length > MAX_INDEX_SUMMARY_CHARS
          ? `${firstSentence.slice(0, MAX_INDEX_SUMMARY_CHARS - 3)}...`
          : firstSentence,
        columns: columnNames(r),
      };
    });
}
