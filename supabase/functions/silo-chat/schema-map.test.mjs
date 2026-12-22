/* The database map Ask SILO is shown (schema-map-lib.mjs).
 *
 * These run the real function and assert on the TEXT IT PRODUCES. That
 * distinction is the point of the file: the only coverage this logic had was
 * `has(SRC, 'a one-line entry below is a POINTER, ...')` in prompt.test.mjs,
 * which asserts a sentence exists somewhere in index.ts. It would have passed
 * unchanged through the defect measured on 2026-10-29 -- the index line
 * rendering `description.split('. ')[0]` and so dropping the curated sentence
 * that named the real column -- because that sentence was still in the file.
 *
 * The regression cases below are the real ones from the logs:
 * `launch_calendar` guessed 17 times as lc.launch_title / lc.name, and
 * `v_po_incoming_lines` guessed as po_number / qty_ordered / variant_sku.
 *
 * Run: node supabase/functions/silo-chat/schema-map.test.mjs
 */
import {
  buildSchemaSection,
  buildSchemaIndex,
  findRelations,
  LEAN_INDEX_MIN_RELATIONS,
  LEAN_INDEX_RELATION_LIMIT,
  MAX_FIND_RESULTS,
  SCHEMA_DETAIL_LIMIT,
  SCHEMA_CORE_RELS,
  MAX_INDEX_SUMMARY_CHARS,
} from './schema-map-lib.mjs';

let failures = 0;
let run = 0;
function test(name, fn) {
  run++;
  try { fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures++; console.log(`  FAIL ${name}\n       ${err.message}`); }
}
function assert(cond, message) { if (!cond) throw new Error(message); }

const col = (...names) => names.map((n) => ({ name: n, type: 'text' }));

/** The two relations whose real guessed-column failures this file pins, plus
 *  enough filler to push them out of the detail slice. */
const LAUNCH_CALENDAR = {
  relname: 'launch_calendar',
  relkind: 'table',
  columns: col('id', 'title', 'launch_date', 'preview_start_date', 'status'),
  description: 'Marketing launch pipeline. The name column is title (not launch_name or name); date columns are launch_date and preview_start_date.',
  keywords: ['launch'],
};
const PO_LINES = {
  relname: 'v_po_incoming_lines',
  relkind: 'view',
  columns: col('po_header_id', 'po_name', 'sku', 'qty', 'expected_arrival_date'),
  description: null,
  keywords: null,
};
const filler = (i) => ({
  relname: `filler_${i}`,
  relkind: 'table',
  columns: col('id', 'widget'),
  description: `Filler ${i} about widgets.`,
  keywords: ['widget'],
});
const FILLERS = Array.from({ length: 12 }, (_, i) => filler(i));
const CATALOG = [LAUNCH_CALENDAR, PO_LINES, ...FILLERS];

/** The index-line block only, so a detail card's own column list cannot
 *  satisfy an assertion meant for the index. */
function indexBlock(text) {
  const marker = 'Everything available in this workspace';
  const at = text.indexOf(marker);
  assert(at >= 0, 'the map has no index section');
  return text.slice(at);
}

console.log('\n-- the index line carries exact column names --');

test('a relation that did NOT win a detail card still shows its columns', () => {
  // A widget question: the fillers score, launch_calendar does not.
  const { text, detailRelations } = buildSchemaSection('how are widgets doing', CATALOG);
  assert(!detailRelations.includes('launch_calendar'), 'launch_calendar should not be in the detail slice here');
  const idx = indexBlock(text);
  assert(/- launch_calendar \(table\)[^\n]*\n\s*columns: id, title, launch_date, preview_start_date, status/.test(idx),
    'launch_calendar index line is missing its column list');
});

test('the 17 real guesses are absent from the map while the true name is present', () => {
  const { text } = buildSchemaSection('how are widgets doing', CATALOG);
  const idx = indexBlock(text);
  for (const wrong of ['launch_title', 'lc.name']) {
    assert(!idx.includes(`columns: ${wrong}`) && !/columns:[^\n]*\blaunch_title\b/.test(idx),
      `the map offers a column that does not exist: ${wrong}`);
  }
  assert(/columns:[^\n]*\btitle\b/.test(idx), 'the real column name "title" is not offered');
});

test('the second PO case: po_name/qty/sku, never po_number/qty_ordered/variant_sku', () => {
  const { text, detailRelations } = buildSchemaSection('how are widgets doing', CATALOG);
  assert(!detailRelations.includes('v_po_incoming_lines'), 'PO lines should be an index entry here');
  const line = indexBlock(text).split('\n').find((l) => l.includes('v_po_incoming_lines'));
  const cols = indexBlock(text).split('\n')[indexBlock(text).split('\n').indexOf(line) + 1];
  assert(/\bpo_name\b/.test(cols) && /\bqty\b/.test(cols) && /\bsku\b/.test(cols), `real names missing: ${cols}`);
  for (const wrong of ['po_number', 'qty_ordered', 'variant_sku', 'sku_snapshot', 'incoming_qty']) {
    assert(!new RegExp(`\\b${wrong}\\b`).test(cols), `the map offers a nonexistent column: ${wrong}`);
  }
});

test('a relation with no recorded columns says so rather than looking empty', () => {
  const { text } = buildSchemaSection('how are widgets doing',
    [...CATALOG, { relname: 'odd_one', relkind: 'view', columns: [], description: null, keywords: null }]);
  assert(/- odd_one \(view\)\n\s*columns: \(none recorded\)/.test(indexBlock(text)),
    'a column-less relation should state that, not render a bare line');
});

console.log('\n-- the detail slice still works as before --');

test('question wording picks the detail relations, capped at the limit', () => {
  const { detailRelations } = buildSchemaSection('widgets widgets widgets', CATALOG);
  assert(detailRelations.length === SCHEMA_DETAIL_LIMIT, `expected ${SCHEMA_DETAIL_LIMIT} cards, got ${detailRelations.length}`);
  assert(detailRelations.every((r) => r.startsWith('filler_')), `unexpected detail set: ${detailRelations}`);
});

// The real miss, 2026-12-22 (request 9d3bdabe): "make me a cash board" arrived
// with a Today summary about launches and margin appended, and every card went
// to launch/sales relations; the bank balances view, keyed to "cash", got none.
const CASH_CASE = (() => {
  const rel = (relname, keywords, description = '') => ({ relname, relkind: 'view', columns: col('id'), keywords, description });
  const launchy = Array.from({ length: 10 }, (_, i) =>
    rel(`launch_product_sales_${i}_v`, ['launch', 'product', 'sales', 'margin'], 'Launch product sales, cost and margin for purchasing and orders.'));
  return [
    ...launchy,
    rel('shopify_payouts', ['payouts', 'cash', 'deposits']),
    rel('bank_account_balances_v', ['cash', 'cash on hand', 'bank balance', 'cash position'], 'Bank balances. CASH ON HAND = sum(cash_balance).'),
    rel('silo_onboarding_sessions', null, ''),
    rel('dashboard_widgets_v', null, ''),
  ];
})();
const TODAY_CONTEXT = "\n\nWhat the person sees on SILO's Today page (visible monitoring results only; not a list of SILO features, data, or integrations):\n- BREAK Launches -> Purchasing and orders: a launch has nothing linked to buy or sell.\n- BREAK Product cost and margin -> Accounting close: cost on 3% of sales, margin cannot close.";

test('page context appended to the ask does not choose the cards', () => {
  const { detailRelations } = buildSchemaSection('make me a cash board' + TODAY_CONTEXT, CASH_CASE);
  assert(detailRelations[0] === 'bank_account_balances_v', `expected the bank view first, got ${detailRelations}`);
});

test('a word inside a name is not a match ("board" is not dashboard or onboarding)', () => {
  const { detailRelations } = buildSchemaSection('make me a cash board', CASH_CASE);
  assert(!detailRelations.includes('dashboard_widgets_v') && !detailRelations.includes('silo_onboarding_sessions'),
    `substring name match leaked in: ${detailRelations}`);
});

test('a relation with more keywords about the word outranks one with a single mention', () => {
  const { detailRelations } = buildSchemaSection('how much cash do we have', CASH_CASE);
  assert(detailRelations.indexOf('bank_account_balances_v') < detailRelations.indexOf('shopify_payouts'), `order: ${detailRelations}`);
});

test('a reply with no words of its own still ranks on the appended context', () => {
  const { detailRelations } = buildSchemaSection('yes' + TODAY_CONTEXT, CASH_CASE);
  assert(detailRelations.some((r) => r.startsWith('launch_product_sales_')), `context fallback lost: ${detailRelations}`);
});

test('an exact relation name in the question outranks keyword matches', () => {
  const { detailRelations } = buildSchemaSection('what is in launch_calendar', CATALOG);
  assert(detailRelations[0] === 'launch_calendar', `expected launch_calendar first, got ${detailRelations}`);
});

test('a question matching nothing is topped up from the core relations', () => {
  const core = SCHEMA_CORE_RELS.map((relname) => ({
    relname, relkind: 'table', columns: col('id'), description: null, keywords: null,
  }));
  const { detailRelations } = buildSchemaSection('zzzz', [...core, LAUNCH_CALENDAR]);
  assert(SCHEMA_CORE_RELS.every((r) => detailRelations.includes(r)),
    `core relations missing from a no-match question: ${detailRelations}`);
});

test('a detail relation IS repeated in the index, so the index never depends on the question', () => {
  // This reverses a deliberate earlier choice, for a reason measured on
  // production (2026-12-06): leaving the carded relations OUT made the index
  // text depend on the question, and a text that changes with the question
  // cannot be cached across questions -- so all 147,033 characters of it were
  // rewritten, and recharged, on every typed question. Eight duplicated index
  // lines cost a few hundred characters; the dependency cost ~40,000 tokens
  // per question.
  const a = buildSchemaSection('what is in launch_calendar', CATALOG);
  const b = buildSchemaSection('how are widgets doing', CATALOG);
  assert(a.detailRelations.includes('launch_calendar'), 'precondition');
  assert(indexBlock(a.text).includes('- launch_calendar ('), 'a carded relation must still be indexed');
  assert(a.indexText === b.indexText, 'two different questions must produce the SAME index, or it cannot be cached');
  assert(a.cardsText !== b.cardsText, 'the cards are what still vary with the question');
});

test('detail cards still carry types; index lines still do not', () => {
  const { text } = buildSchemaSection('what is in launch_calendar', CATALOG);
  assert(text.includes('title (text)'), 'the detail card lost its column types');
  assert(!/columns: [^\n]*\(text\)/.test(indexBlock(text)), 'index lines should carry names only, not types');
});

console.log('\n-- the surrounding instructions --');

test('the index still sends the model to describe_relations for meaning and coverage', () => {
  const { text } = buildSchemaSection('how are widgets doing', CATALOG);
  const idx = indexBlock(text);
  assert(idx.includes('describe_relations'), 'the index no longer names describe_relations');
  assert(/type|business meaning|how far back/.test(idx),
    'the index no longer says what a bare name list leaves out -- the risk of handing over names');
});

test('a long first sentence is truncated, and the cap is honoured', () => {
  const long = { relname: 'wordy', relkind: 'table', columns: col('id'), keywords: null,
    description: `${'x'.repeat(400)}. Second sentence.` };
  const { text } = buildSchemaSection('how are widgets doing', [...CATALOG, long]);
  const line = indexBlock(text).split('\n').find((l) => l.startsWith('- wordy'));
  assert(line.includes('...'), 'a long summary was not truncated');
  assert(line.length < MAX_INDEX_SUMMARY_CHARS + 60, `index line too long: ${line.length}`);
});

test('an empty catalog degrades to discovery guidance, not a broken prompt', () => {
  for (const rows of [[], null, undefined]) {
    const { text, cardsText, indexText, detailRelations } = buildSchemaSection('anything', rows);
    assert(text.includes('Schema map unavailable'), 'missing the degraded path');
    assert(text.includes('never guess a column name'), 'the degraded path lost its instruction');
    assert(detailRelations.length === 0, 'the degraded path should name no detail relations');
    // The halves the cache split made callers read. A caller that reads only
    // these got NEITHER the map nor this fallback during a catalog failure,
    // and a model with no map and no instruction guesses column names
    // (review, #1557).
    assert(String(cardsText).includes('Schema map unavailable'),
      'the per-request half lost the degraded path');
    // And not in the index half: that block is cached for the whole workspace
    // for an hour, so a transient failure must not outlive the request.
    assert(indexText === '', 'a transient failure must not reach the hour-cached block');
  }
});

test('the degraded path still reaches the model through the real prompt assembly', async () => {
  const { buildSystemBlocks } = await import('./prompt-lib.mjs');
  const slice = buildSchemaSection('anything', []);
  const blocks = buildSystemBlocks({
    schemaCardsSection: slice.cardsText,
    schemaIndexSection: slice.indexText,
  });
  const whole = blocks.map((b) => b.text).join('\n');
  assert(whole.includes('never guess a column name'),
    'the assembled prompt lost the discovery instruction a catalog failure depends on');
  assert(blocks[blocks.length - 1].text.includes('Schema map unavailable'),
    'the fallback belongs in the per-request block');
});

test('a missing question is not a crash', () => {
  const { detailRelations } = buildSchemaSection(undefined, CATALOG);
  assert(Array.isArray(detailRelations), 'an absent question should still return a map');
});

console.log('\n-- a workspace index carries that workspace, and says so --');

test('an include list narrows the index to those relations', () => {
  const index = buildSchemaIndex(CATALOG, { include: ['launch_calendar', 'filler_0'] });
  const names = index.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).split(' ')[0]);
  assert(names.length === 2, `expected 2 index lines, got ${names.length}`);
  assert(names.includes('launch_calendar') && names.includes('filler_0'), `wrong relations: ${names}`);
  assert(index.includes('title'), 'a narrowed index still carries exact column names');
});

test('a narrowed index tells the model it is NOT the whole database', () => {
  // The one way a shorter index produces a worse answer rather than a cheaper
  // one: the model reads "not in the list" as "does not exist", which is
  // correct for the complete index and wrong here.
  const index = buildSchemaIndex(CATALOG, { include: ['launch_calendar'] });
  assert(/THIS LIST IS NOT THE WHOLE DATABASE/.test(index), 'the partial index does not say it is partial');
  assert(index.includes('find_relations'), 'the partial index does not name the tool that reaches the rest');
  assert(/NEVER that it does not exist/.test(index), 'the partial index does not forbid the absent-means-missing inference');
});

test('the complete index keeps its own header and never claims to be partial', () => {
  const index = buildSchemaIndex(CATALOG);
  assert(index.startsWith('Everything available in this workspace'), 'the complete header changed');
  assert(!/THIS LIST IS NOT THE WHOLE DATABASE/.test(index), 'the complete index should not warn about omissions');
});

test('an include list that matches nothing falls back to the complete index', () => {
  // A map with no tables in it is worse than an expensive one.
  const index = buildSchemaIndex(CATALOG, { include: ['no_such_relation'] });
  assert(index.startsWith('Everything available in this workspace'), 'an unmatched include should not narrow');
  const lines = index.split('\n').filter((l) => l.startsWith('- '));
  assert(lines.length === CATALOG.length, `expected every relation, got ${lines.length}`);
});

test('an include list covering the whole catalog is not labelled partial', () => {
  const index = buildSchemaIndex(CATALOG, { include: CATALOG.map((r) => r.relname) });
  assert(!/THIS LIST IS NOT THE WHOLE DATABASE/.test(index), 'nothing is omitted, so nothing should warn');
});

test('an empty include leaves the index complete', () => {
  for (const include of [[], new Set(), null, undefined]) {
    const index = buildSchemaIndex(CATALOG, { include });
    assert(index.startsWith('Everything available in this workspace'), `include=${include} narrowed the index`);
  }
});

test('buildSchemaSection passes the include list through to its index half', () => {
  const { indexText, cardsText } = buildSchemaSection('how is the launch going', CATALOG, { include: ['launch_calendar'] });
  const lines = indexText.split('\n').filter((l) => l.startsWith('- '));
  assert(lines.length === 1, `expected one index line, got ${lines.length}`);
  // The cards are ranked on the question and are NOT limited by the include
  // list: a relation the workspace has never queried can still be the one this
  // question is about, and the card is in the per-request block anyway.
  assert(cardsText.includes('### launch_calendar'), 'the ranked card is missing');
  assert(cardsText.includes('filler_0') || cardsText.includes('###'), 'cards should still be ranked, not filtered');
});

test('the lean thresholds are the ones the replay justified', () => {
  // 644 logged questions, 6 workspaces: cards + the workspace's own prior 40
  // relations covered 76% of questions, 60 covered 82%. The floor keeps a
  // workspace with almost no history on the complete map.
  assert(LEAN_INDEX_RELATION_LIMIT === 60, `relation limit is ${LEAN_INDEX_RELATION_LIMIT}`);
  assert(LEAN_INDEX_MIN_RELATIONS === 12, `floor is ${LEAN_INDEX_MIN_RELATIONS}`);
  assert(LEAN_INDEX_MIN_RELATIONS < LEAN_INDEX_RELATION_LIMIT, 'the floor must be below the limit');
});

console.log('\n-- find_relations reaches what the index does not carry --');

test('a search finds a relation by its name, keywords or description', () => {
  const hits = findRelations(CATALOG, ['launch']).map((h) => h.relname);
  assert(hits.includes('launch_calendar'), `launch_calendar not found: ${hits}`);
});

test('a search finds a relation by a COLUMN name', () => {
  // The reason this does not reuse the card ranker: the word a question uses
  // ("expected arrival") is often a column, and v_po_incoming_lines has no
  // keywords and no description at all.
  const hits = findRelations(CATALOG, ['expected_arrival_date']).map((h) => h.relname);
  assert(hits.includes('v_po_incoming_lines'), `not found by column: ${hits}`);
});

test('a search returns column names, not full cards', () => {
  const [hit] = findRelations(CATALOG, ['launch']);
  assert(Array.isArray(hit.columns) && hit.columns.includes('title'), 'the entry lost its column names');
  assert(!JSON.stringify(hit).includes('(text)'), 'a search entry should not carry column types -- that is describe_relations');
});

test('a search that matches nothing returns nothing, rather than guessing', () => {
  assert(findRelations(CATALOG, ['payroll']).length === 0, 'an unmatched search should be empty');
  assert(findRelations(CATALOG, []).length === 0, 'no terms, no matches');
  assert(findRelations([], ['launch']).length === 0, 'no catalog, no matches');
  assert(findRelations(null, ['launch']).length === 0, 'a missing catalog is not a crash');
});

test('a search is capped and ordered best-first', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({
    relname: `widget_${String(i).padStart(2, '0')}`,
    relkind: 'table',
    columns: col('id', 'widget'),
    description: 'About widgets.',
    keywords: ['widget'],
  }));
  const hits = findRelations([...many, LAUNCH_CALENDAR], ['widget']);
  assert(hits.length === MAX_FIND_RESULTS, `expected ${MAX_FIND_RESULTS} hits, got ${hits.length}`);
  assert(!hits.some((h) => h.relname === 'launch_calendar'), 'an unrelated relation outranked the matches');
});

test('a one-letter term cannot drag the whole catalog back in', () => {
  // The cheap way to undo this whole change would be a search that matches
  // everything, so short terms are dropped.
  assert(findRelations(CATALOG, ['a', 'id']).length === 0, 'short terms should be ignored');
});

console.log(`\n${run - failures}/${run} passed`);
process.exit(failures ? 1 : 0);
