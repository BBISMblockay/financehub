/* Share, the Message queue and Overview show every program together.
 *
 *   node v2/tests/browser/affiliate-all-programs.test.js
 *   ALL_PROGRAMS_MUTATION=<name> ...   breaks one guard; the run must fail
 *
 * Blake 2026-12-28: managers "want to see all shared, not have to toggle by
 * program and possibly miss". Rows from two programs sit on one page, so
 * every press has to land on the row's own program.
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const JS = '/affiliates/studio.js';
const HTML = '/affiliates/index.html';
const CSS = '/v2/beacon.css';
const MUTATIONS = {
  // The tabs go back to one program at a time.
  onescope: [JS, "'overview', 'share', 'comms']);", "'overview']);"],
  // A post is priced from the program last worked in, not its own.
  postprice: [JS, "const p = progOf(x) || prog(); const bonus = Number(p.content_bonus_cents || 0);", "const p = S.programs[0]; const bonus = Number(p.content_bonus_cents || 0);"],
  // The offer is made in another program's currency.
  offercur: [JS, "const cur = (progOf(x) || prog()).currency || 'USD';\n    const cents", "const cur = S.programs[0].currency || 'USD';\n    const cents"],
  // Ticks across programs are quoted at one program's price.
  bulkprice: [JS, "new Set(buys.map((m) => `${m.bonus} ${m.cur}`)).size === 1", 'true'],
  posttag: [JS, "${progTag(x.program_id) ? `<div class=\"af-ctile-prog\">", "${false ? `<div class=\"af-ctile-prog\">"],
  // Share posts only to the first ticked program.
  shareone: [JS, 'await addToFeed(pgs.map((pg) =>', 'await addToFeed(pgs.slice(0, 1).map((pg) =>'],
  // Unticking a program does nothing.
  tickignored: [JS, "to: free.filter((p) => want.has(p.id)).map((p) => p.id).join(',')", "to: free.map((p) => p.id).join(',')"],
  noprogok: [JS, "    if (!pgs.length) throw new Error('Tick at least one program.');\n", ''],
  // The same thing in two programs is two rows again.
  sharedtwice: [JS, "    const k = shareKey(f.kind, f.source_id);\n", "    const k = f.id;\n"],
  // Stopping it in one program stops it everywhere.
  stopall: [JS, 'await stopSharing([row.id]);', "await stopSharing(sharedRowsOf(f.kind, f.source_id).map((x) => x.id));"],
  copynolaunch: [JS, "...(f.kind !== 'launch' ? [] :", '...(true ? [] :'],
  // A product page of another store is offered.
  otherstore: [JS, '  return !a || !b || a === b;', '  return true;'],
  whomixed: [JS, '(x) => x.program_id === it.program_id && x.status', '(x) => x.status'],
  whoall: [JS, "items.filter((it) => boxes.some((x) => x.dataset.item === it && x.checked !== x.defaultChecked))", 'items'],
  // The save goes to the row the dialog was opened from, not the one ticked.
  whoanchor: [JS, 'x.checked !== x.defaultChecked)) : items;', 'x.checked !== x.defaultChecked)) : [id];'],
  // Stop sharing under a narrowed header stops it in the other programs too.
  stoplens: [JS, 'const mine = has.filter(inLens);', 'const mine = has;'],
  dmlink: [JS, 'function dmText(x) {\n  const p = progOf(x) || prog();', 'function dmText(x) {\n  const p = S.programs[0];'],
  queuetag: [JS, "    ...progCol,\n    // A DM has", '    // A DM has'],
  exportmixed: [JS, 'const pgs = [...new Set(picks.map((x) => x.program_id))];', 'const pgs = [S.programId];'],
  tplwrong: [JS, "{ id: pg });\n    // Saved is saved", "{ id: S.programs[0].id });\n    // Saved is saved"],
  homeposts: [JS, '  if (posts.length) need.push(', '  if (false) need.push('],
  homecodes: [JS, "  if (make.length) need.push(", '  if (false) need.push('],
  // A bulk press reaches the programs narrowed away.
  lensbulk: [JS, "filter((x) => x.state === 'approved' && inLens(x)).map", "filter((x) => x.state === 'approved').map"],
  // Settings' picker narrows the header, and every other tab with it.
  picknarrows: [JS, "if (S.lens !== ALL_LENS) syncLens(id); await setProgram(id);", 'syncLens(id); await setProgram(id);'],
  // The program chips cover the name on a phone.
  phoneover: [HTML, ' .af-srow-act:has(.af-chip-tog) { flex: 1 0 100%; flex-wrap: wrap; justify-content: flex-start; }', ''],
  // Sizes (Blake 2026-12-28: "new display is bad sizings").
  tagbig: [HTML, '.af-progtag { display: inline-block; max-width: 100%;', '.af-progtag { font: inherit;'],
  tabscroll: [CSS, '  overflow-y: hidden;\n  scrollbar-width: thin;\n}\n.bcn-tab {', '  scrollbar-width: thin;\n}\n.bcn-tab {'],
  framescroll: [JS, 'aria-hidden="true" scrolling="no"', 'aria-hidden="true"'],
  numsgap: [JS, 'const anyNums = shareCap(list).some((x) => postNumbers(x));', 'const anyNums = true;'],
  whowraps: [HTML, '    .af-srow-act:has(> .af-chips-tog) { flex-wrap: nowrap; }\n', ''],
  phonecol: [HTML, 'repeat(auto-fill, minmax(140px, 1fr)); } }', 'repeat(auto-fill, minmax(168px, 1fr)); } }'],
  // A slower company-wide read lands on Settings, which is one program's.
  loadgen: [JS, '  if (gen !== loadGen) return;\n  S.d = d;\n  // A research run', '  S.d = d;\n  // A research run'],
  // Only the newest page of posts is read.
  contentcap: [JS, "(p ? narrow(by(t)).order(order, { ascending: false }).limit(n) : loadEvery(t, order, narrow));", 'narrow(by(t)).order(order, { ascending: false }).limit(n);'],
  // Posts past the first sixty never get their picture.
  latefiles: [JS, ' ensureContentUrls(d, shareCap(list));', ''],
  storewrong: [JS, "S.d.stores || []).includes(store)) throw new Error('Pick one of your connected stores.');\n    await updateRows('affiliate_programs', { store_url: `https://${store}`, changed_by: me.id }, { id: S.programId });", "S.d.stores || []).includes(store)) throw new Error('Pick one of your connected stores.');\n    await updateRows('affiliate_programs', { store_url: `https://${store}`, changed_by: me.id }, { id: S.programs[0].id });"],
};
const M = process.env.ALL_PROGRAMS_MUTATION;
if (M && !MUTATIONS[M]) { console.error(`unknown mutation ${M}`); process.exit(2); }
let mutated = false;
const transform = (url, body) => {
  const at = url.split('?')[0];
  if (!M) {
    for (const [name, [f, from]] of Object.entries(MUTATIONS)) if (at.endsWith(f) && !body.includes(from)) { console.error(`MUTATION ${name} IS STALE: its text is not in ${f}`); process.exit(3); }
    return body;
  }
  const [file, from, to] = MUTATIONS[M];
  if (!at.endsWith(file)) return body;
  if (!body.includes(from)) { console.error(`MUTATION ${M} IS STALE: its text is not in ${file}`); process.exit(3); }
  mutated = true;
  return body.replace(from, () => to);
};

const CO = 'test-company';
const A = '11111111-1111-4111-8111-111111111111';
const B = '55555555-5555-4555-8555-555555555555';
const OLD = '66666666-6666-4666-8666-666666666666';
const now = new Date().toISOString();
const day = (n) => new Date(Date.now() - n * 86400000).toISOString();
const base = { company_entity_id: CO, commission_kind: 'percent_of_net', commission_percent: 10, created_at: now, seeding_enabled: true, seed_discount_percent: 50, seed_multiple: 3 };
const post = (id, program_id, affiliate_id, n, x = {}) => ({ id, company_entity_id: CO, program_id, affiliate_id, kind: 'file', storage_path: `${id}.jpg`, file_type: 'image/jpeg', state: 'submitted', submitted_at: day(n), ...x });
const feed = (id, program_id, kind, source_id, title, n, x = {}) => ({ id, company_entity_id: CO, program_id, kind, source_id, title, shared_at: day(n), parent_source_id: null, ...x });
const draft = (id, program_id, prospect_id, x) => ({ id, company_entity_id: CO, program_id, prospect_id, state: 'approved', created_at: day(1), updated_at: now, ...x });
const person = (id, program_id, display_name, x = {}) => ({ id, company_entity_id: CO, program_id, display_name, platform: 'instagram', handle: `@${id}`, contact_email: null, status: 'approved', source: 'manual', collected_at: now, evidence: {}, ...x });
const tables = {
  affiliate_programs: [
    { ...base, id: A, name: 'Alpha', slug: 'alpha', status: 'active', currency: 'USD', content_bonus_cents: 2500, intake_mode: 'invite_only', shop_domains: ['one.myshopify.com'], outreach_subject: 'Alpha hello', outreach_body: 'Alpha pitch' },
    { ...base, id: B, name: 'Beta', slug: 'beta', status: 'active', currency: 'EUR', content_bonus_cents: 1000, intake_mode: 'open', shop_domains: ['one.myshopify.com', 'two.myshopify.com'], outreach_subject: 'Beta hello', outreach_body: 'Beta pitch' },
    { ...base, id: OLD, name: 'Retired', slug: 'retired', status: 'closed', currency: 'USD' }],
  shopify_connections: [{ company_entity_id: CO, shop_domain: 'one.myshopify.com', is_active: true }, { company_entity_id: CO, shop_domain: 'two.myshopify.com', is_active: true }],
  affiliates: [
    { id: 'aa', company_entity_id: CO, program_id: A, display_name: 'Ann Alpha', contact_email: 'ann@creator.invalid', status: 'active', created_at: now },
    { id: 'bb', company_entity_id: CO, program_id: B, display_name: 'Bo Beta', contact_email: 'bo@creator.invalid', status: 'active', created_at: now },
    { id: 'oo', company_entity_id: CO, program_id: OLD, display_name: 'Ola Old', contact_email: 'ola@creator.invalid', status: 'active', created_at: now }],
  affiliate_content_submissions: [post('c1', A, 'aa', 1), post('c2', B, 'bb', 2), post('c3', B, 'bb', 3)],
  affiliate_feed_items: [
    feed('f1', A, 'launch', 'L1', 'Spring Drop', 1), feed('f1k', A, 'product', 'launch:L1:Cap', 'Cap', 1, { parent_source_id: 'L1' }),
    feed('f2', A, 'ad', 'AD1', 'Mud season', 2, { note: 'Grip that holds.' }), feed('f3', B, 'ad', 'AD1', 'Mud season', 2),
    feed('f4', A, 'product', 'trail-hat', 'Trail Hat', 3, { product_path: '/products/trail-hat' }),
    feed('f5', OLD, 'ad', 'AD9', 'Old ad', 4)],
  affiliate_feed_audience: [],
  affiliate_seed_claims: [
    { id: 's1', company_entity_id: CO, program_id: A, affiliate_id: 'aa', product_title: 'Hat', state: 'approved', requested_at: now },
    { id: 's2', company_entity_id: CO, program_id: B, affiliate_id: 'bb', product_title: 'Cap', state: 'approved', requested_at: now },
    { id: 's3', company_entity_id: CO, program_id: B, affiliate_id: 'bb', product_title: 'Tee', state: 'requested', requested_at: now }],
  affiliate_prospects: [person('p1', A, 'Dee Emm'), person('p2', B, 'Dana Dee'), person('p3', A, 'Em Ail', { contact_email: 'em@creator.invalid' }), person('p4', B, 'Mel Mail', { contact_email: 'mel@creator.invalid' })],
  affiliate_outreach_drafts: [
    draft('d1', A, 'p1', { channel: 'dm', recipient_handle: '@p1', body: 'Hi {signup_link}' }),
    draft('d2', B, 'p2', { channel: 'dm', recipient_handle: '@p2', body: 'Hi {signup_link}' }),
    draft('d3', A, 'p3', { channel: 'email', recipient_email: 'em@creator.invalid', subject: 'One', body: 'Hi' }),
    draft('d4', B, 'p4', { channel: 'email', recipient_email: 'mel@creator.invalid', subject: 'Two', body: 'Hi' })],
  launch_calendar: [{ id: 'L2', company_entity_id: CO, title: 'Fall Drop', launch_date: '2099-03-01', landing_page_url: 'https://brand.invalid/collections/fall', status: 'scheduled' }],
  launch_product_readiness: [{ company_entity_id: CO, launch_id: 'L2', product_title: 'Fleece' }],
};
const rpc = { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true, affiliate_content_offer: () => ({ ok: true }), affiliate_feed_set_audience: (a) => ({ named: (a.p_affiliates || []).length }) };
const ready = () => { const el = document.getElementById('homeBody'); return !!el && el.innerHTML.trim().length > 0 && !el.querySelector('.af-skel-wrap'); };

(async () => {
  const suite = await startSuite({ transform, scrollbars: true });
  const R = createReporter('affiliate-all-programs');
  let failed = null;
  const errors = [];
  const open = async (t = tables) => { const p = await suite.open('/v2/affiliates/index.html', t, { ready, rpc }); p.on('pageerror', (e) => errors.push(e.message)); await p.evaluate(() => document.getElementById('afDialog')?.close()); return p; };
  const text = (p, s) => p.$eval(s, (n) => n.textContent.replace(/\s+/g, ' '));
  const share = async (p, k) => { await p.click('#tabs [data-tab="share"]'); const at = `#shareBody [data-act="share-tab"][data-k="${k}"]`; await p.waitForSelector(at, { timeout: 5000 }); await p.click(at); await p.waitForSelector(`${at}[aria-selected="true"]`, { timeout: 5000 }); };
  const wrote = (p, table, op) => p.evaluate(([t, o]) => window.__QUERIES__.filter((q) => q.table === t && q._op === o).map((q) => ({ rows: [].concat(q.rows || []), patch: q.patch, args: q.args, f: Object.fromEntries((q.filters || []).map((x) => [x.col, x.val ?? x.vals])) })), [table, op]);
  const row = (t) => `#shareBody .af-srow:has(strong:text-is("${t}"))`;
  try {
    // ── Overview ──
    const p = await open();
    R.has(await text(p, '#needPosts'), '3 posts from affiliates', 'Overview says how many posts wait, across programs');
    R.has(await text(p, '#needPosts'), 'Alpha 1, Beta 2', 'and in which programs');
    R.has(await text(p, '#needAsks'), '1 product request', 'Overview lists product requests');
    R.has(await text(p, '#needCodes'), '2 product codes to make', 'and product codes to make');
    if (process.env.ALL_PROGRAMS_SHOT) { await p.setViewportSize({ width: 1280, height: 900 }); await p.screenshot({ path: `${process.env.ALL_PROGRAMS_SHOT}/home.png` }); }
    await p.click('#homeBody [data-act="share-open"]');

    // ── Posts ──
    await p.waitForFunction(() => document.querySelectorAll('#shareBody .af-ctile').length === 3, null, { timeout: 5000 });
    R.ok('Open lands on every program\'s waiting posts, with no program picker', await p.evaluate(() => document.getElementById('progPick').hidden));
    const tile = (id) => `#shareBody .af-ctile:has([data-id="${id}"])`;
    R.has(await text(p, `${tile('c1')} .af-ctile-prog`), 'Alpha', 'a post says its program');
    R.has(await text(p, tile('c1')), 'Buy $25.00', 'and is priced by it');
    R.has(await text(p, `${tile('c2')} .af-ctile-prog`), 'Beta', 'the other post says its own');
    R.has(await text(p, tile('c2')), 'Buy €10.00', 'and has its own price, in its own currency');
    await p.click('#shareBody .af-q-pick[data-id="c2"]'); await p.click('#shareBody .af-q-pick[data-id="c3"]');
    R.has(await text(p, '#shareBody .af-q-bar'), 'Buy €10.00 each', 'ticks in one program are bought at its price');
    await p.click('#shareBody .af-q-pick[data-id="c1"]');
    const bar = await text(p, '#shareBody .af-q-bar');
    R.ok('ticks across programs say what they add up to', bar.includes('Buy 3 for') && bar.includes('$25') && bar.includes('€20') && !bar.includes('each'));
    if (process.env.ALL_PROGRAMS_SHOT) await p.screenshot({ path: `${process.env.ALL_PROGRAMS_SHOT}/posts.png` });
    await p.click(`${tile('c2')} [data-act="content-offer-open"]`);
    await p.fill('#offerAmt', '40');
    await p.click('#afDialogBody [data-act="content-offer"]');
    await p.waitForFunction(() => /Offer of/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    R.has(await text(p, '#status'), '€40', 'an offer is in the post\'s own currency');
    await p.evaluate(() => document.getElementById('afDialog')?.close());

    // ── Shared: one row a thing, a chip a program ──
    await share(p, 'shared');
    R.eq(await p.$$eval('#shareBody .af-srow strong', (n) => n.map((x) => x.textContent)), ['Spring Drop', 'Mud season', 'Trail Hat'], 'each shared thing is one row, and a closed program\'s are left out');
    const chips = (t) => p.$$eval(`${row(t)} [data-act="feed-toggle"]`, (n) => n.map((x) => x.textContent.trim()));
    R.eq(await chips('Mud season'), ['✓ Alpha', '✓ Beta'], 'its chips say which programs have it');
    R.eq(await chips('Spring Drop'), ['✓ Alpha', '+ Beta'], 'and which do not');
    if (process.env.ALL_PROGRAMS_SHOT) await p.screenshot({ path: `${process.env.ALL_PROGRAMS_SHOT}/shared.png` });
    await p.click(`${row('Mud season')} [data-act="feed-toggle"][data-to="${B}"]`);
    await p.waitForFunction(() => /no longer shared with Beta/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    R.eq((await wrote(p, 'affiliate_feed_items', 'delete')).map((q) => q.f.id), [['f3']], 'pressing a program that has it stops it there only');
    await p.click(`${row('Spring Drop')} [data-act="feed-toggle"][data-to="${B}"]`);
    await p.waitForFunction(() => /Spring Drop shared with Beta/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    R.eq((await wrote(p, 'affiliate_feed_items', 'upsert')).pop().rows.map((x) => [x.program_id, x.source_id, x.parent_source_id || null]),
      [[B, 'L1', null], [B, 'launch:L1:Cap', 'L1']], 'pressing one that does not shares the same thing there, with the launch\'s products');
    // Each program's own people decide who sees it.
    await p.click(`${row('Mud season')} [data-act="feed-who"]`);
    await p.waitForSelector('#afDialogBody .af-who', { timeout: 5000 });
    R.eq(await p.$$eval('#afDialogBody .af-who', (n) => n.map((x) => [x.dataset.item, x.value])), [['f2', 'aa'], ['f3', 'bb']], 'Who sees it lists each program\'s own people');
    await p.check('#afDialogBody .af-who[value="bb"]');
    await p.click('#afDialogBody [data-act="feed-who-save"]');
    await p.waitForFunction(() => /Beta: 1 creator/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    R.eq(await p.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_feed_set_audience').map((q) => [q.args.p_item, q.args.p_scope])), [['f3', ['bb']]], 'and saves only the program that was changed');

    // ── Launches: every program ticked ──
    await share(p, 'launches');
    const ticks = () => p.$$eval(`${row('Fall Drop')} [data-act="share-tick"]`, (n) => n.map((x) => [x.textContent.trim(), x.getAttribute('aria-pressed')]));
    R.eq(await ticks(), [['✓ Alpha', 'true'], ['✓ Beta', 'true']], 'a new share starts with every open program ticked');
    if (process.env.ALL_PROGRAMS_SHOT) await p.screenshot({ path: `${process.env.ALL_PROGRAMS_SHOT}/launches.png` });
    await p.setViewportSize({ width: 390, height: 844 });
    await share(p, 'shared');
    if (process.env.ALL_PROGRAMS_SHOT) await p.screenshot({ path: `${process.env.ALL_PROGRAMS_SHOT}/phone.png` });
    R.ok('on a phone the programs sit under the name, not over it', await p.evaluate(() => [...document.querySelectorAll('#shareBody .af-srow')].every((r) => r.querySelector('.af-srow-act').getBoundingClientRect().top >= r.querySelector('.af-srow-txt').getBoundingClientRect().bottom && r.scrollWidth <= r.clientWidth + 1)));
    await p.setViewportSize({ width: 1280, height: 900 });
    await share(p, 'launches');
    for (const x of [A, B]) await p.click(`${row('Fall Drop')} [data-act="share-tick"][data-to="${x}"]`);
    const n0 = (await wrote(p, 'affiliate_feed_items', 'upsert')).length;
    await p.click(`${row('Fall Drop')} [data-act="feed-add"]`);
    await p.waitForTimeout(300);
    R.has(await text(p, '#status'), 'Tick at least one program', 'with none ticked it says so');
    R.eq((await wrote(p, 'affiliate_feed_items', 'upsert')).length, n0, 'and shares nothing');
    await p.click(`${row('Fall Drop')} [data-act="share-tick"][data-to="${B}"]`);
    await p.click(`${row('Fall Drop')} [data-act="feed-add"]`);
    await p.waitForFunction(() => /Fall Drop shared with Beta/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    R.eq((await wrote(p, 'affiliate_feed_items', 'upsert')).slice(n0).flatMap((q) => q.rows.map((x) => [x.program_id, x.source_id])), [[B, 'L2'], [B, 'launch:L2:Fleece']], 'only the ticked program gets it, with its products');
    await p.click(`${row('Fall Drop')} [data-act="feed-add"]`);
    await p.waitForFunction(() => /Fall Drop shared with Alpha, Beta/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    R.ok('one press shares to both', (await wrote(p, 'affiliate_feed_items', 'upsert')).some((q) => q.rows.length === 2 && q.rows[0].program_id === A && q.rows[1].program_id === B && q.rows[1].source_id === 'L2'));

    // ── Message queue ──
    await p.click('#tabs [data-tab="comms"]');
    await p.click('#outreachBody [data-act="comms-more"]');
    await p.click('#afDialogBody [data-act="comms-tab"][data-k="queue"]');
    await p.waitForFunction(() => document.querySelectorAll('#outreachBody .af-q-pick').length === 4, null, { timeout: 5000 });
    const rows = await p.$$eval('#outreachBody tbody tr', (n) => n.map((x) => x.textContent.replace(/\s+/g, ' ')));
    const of = (w) => rows.find((x) => x.includes(w)) || '';
    R.ok('every program\'s messages are in one queue, each with its program', of('Dee Emm').includes('Alpha') && of('Dana Dee').includes('Beta'));
    R.ok('a DM carries its own program\'s link', of('Dee Emm').includes('reply with your email') && of('Dana Dee').includes('p=beta'));
    if (process.env.ALL_PROGRAMS_SHOT) await p.screenshot({ path: `${process.env.ALL_PROGRAMS_SHOT}/queue.png` });
    await p.click('#outreachBody [data-act="q-all"]');
    await p.evaluate(() => { window.__FIXTURE_UPDATE_RETURNS__ = (t, patch, f) => (t === 'affiliate_outreach_drafts' ? [{ id: f.find((x) => x.col === 'id')?.val }] : undefined); });
    await p.click('#outreachBody [data-act="q-msg-export"]'); await p.click('#outreachBody [data-act="q-msg-export"]');
    await p.waitForFunction(() => /Exported|Nothing/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    R.eq((await wrote(p, 'affiliate_outreach_batches', 'insert')).map((q) => q.rows[0].program_id).sort(), [A, B], 'an export of both programs makes a batch for each');
    // The template belongs to the program named on it.
    await p.click('#outreachBody [data-act="comms-more"]');
    await p.click('#afDialogBody [data-act="comms-tab"][data-k="template"]');
    await p.click(`#outreachBody [data-act="tpl-prog"][data-k="${B}"]`);
    R.eq(await p.inputValue('#tplSubject'), 'Beta hello', 'the template view shows the program picked');
    await p.fill('#tplSubject', 'Beta again');
    await p.click('#outreachBody [data-act="tpl-save"]');
    await p.waitForFunction(() => /Template saved/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    const saved = (await wrote(p, 'affiliate_programs', 'update')).find((q) => q.patch?.outreach_subject);
    R.eq([saved?.patch.outreach_subject, saved?.f.id], ['Beta again', B], 'and saves to it');
    // Current affiliates: closed programs' people are not in the list.
    await p.click('#outreachBody [data-act="comms-tab"][data-k="affiliates"]');
    const people = await text(p, '#outreachBody');
    R.ok('Affiliates lists the open programs\' people', people.includes('Ann Alpha') && people.includes('Bo Beta') && !people.includes('Ola Old'));
    await p.close();

    // ── The switcher narrows, and a bulk press stays inside it ──
    const n = await open();
    await n.evaluate(() => { window.__CALLS__ = []; const f = window.fetch; window.fetch = (u, o) => { if (/affiliate-invite/.test(String(u))) window.__CALLS__.push(JSON.parse(o?.body || '{}')); return f(u, o); }; });
    await n.selectOption('#programSel', B);
    R.has(await text(n, '#needPosts'), '2 posts', 'Overview narrows with the header');
    await n.click('#homeBody [data-act="seed-make"]');
    await n.waitForTimeout(400);
    const asked = await n.evaluate(() => [...window.__CALLS__, ...(window.__EDGE_CALLS__ || []).map((c) => c.body)].find((c) => c?.seed_ids)?.seed_ids);
    R.eq(asked, ['s2'], 'Make in Shopify makes only the codes shown');
    await share(n, 'launches');
    R.eq(await n.$$eval(`${row('Fall Drop')} [data-act="share-tick"]`, (x) => x.map((y) => y.getAttribute('aria-pressed'))), ['false', 'true'], 'a new share starts on the program the header names');
    await n.selectOption('#programSel', '*');

    // ── Settings keeps its own picker, without narrowing the rest ──
    await n.click('#tabs [data-tab="program"]');
    await n.waitForSelector(`#progPick [data-act="pick-prog"][data-id="${B}"]`, { timeout: 5000 });
    await n.click(`#progPick [data-act="pick-prog"][data-id="${B}"]`);
    await n.waitForFunction(() => document.getElementById('pName')?.value === 'Beta', null, { timeout: 5000 });
    R.eq(await n.inputValue('#programSel'), '*', 'picking a program in Settings leaves the header on All programs');
    R.has(await text(n, '#programBody'), 'Pick one to turn on affiliate links', 'where links open is set in Settings');
    if (process.env.ALL_PROGRAMS_SHOT) { await n.setViewportSize({ width: 1280, height: 1100 }); await n.screenshot({ path: `${process.env.ALL_PROGRAMS_SHOT}/settings.png` }); }
    await n.click('#programBody [data-act="store-pick"][data-shop="two.myshopify.com"]');
    await n.waitForFunction(() => /links open two/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    const st = (await wrote(n, 'affiliate_programs', 'update')).find((q) => q.patch?.store_url);
    R.eq([st?.patch.store_url, st?.f.id], ['https://two.myshopify.com', B], 'and is saved to that program');
    await n.close();

    // ── Two tab changes in a row: the read that lands last is not the newest ──
    // The badges are drawn from each program's health row.
    const race = await open({ ...tables, affiliate_program_health_v: [A, B, OLD].map((program_id) => ({ company_entity_id: CO, program_id })) });
    // Settings counts the one program it shows, so the badge says which read
    // is on the page. (#pName is no signal: it is drawn before Settings opens.)
    const waiting = () => race.evaluate(() => document.querySelector('#tabs [data-tab="share"] .af-tab-count')?.textContent || '0');
    const onlyAlpha = () => race.waitForFunction(() => document.querySelector('#tabs [data-tab="share"] .af-tab-count')?.textContent === '1', null, { timeout: 5000 });
    R.eq(await waiting(), '3', 'the Share badge counts every program');
    await race.click('#tabs [data-tab="program"]');
    await onlyAlpha();
    await race.evaluate(() => {
      const held = new Promise((r) => { window.__RELEASE__ = r; });
      window.__HELD__ = 0;
      window.__HOLD_READ__ = (q) => { if (q.table !== 'affiliate_content_submissions' || (q.filters || []).some((x) => x.col === 'program_id')) return null; window.__HELD__ += 1; return held; };
    });
    await race.click('#tabs [data-tab="people"]');
    await race.waitForFunction(() => window.__HELD__ > 0, null, { timeout: 5000 });
    await race.click('#tabs [data-tab="program"]');
    // Settings has finished when its grey rows are gone, not after a while.
    await race.waitForFunction(() => { const b = document.getElementById('programBody'); return !document.querySelector('[data-panel="program"]').hidden && b.children.length > 0 && !b.querySelector('.af-skel-wrap'); }, null, { timeout: 10000 });
    R.eq(await waiting(), '1', 'Settings shows its own program while the People read is still out');
    // The late press redraws the open tab when its load ends, whether or not
    // the load was kept, so that redraw is the moment to look.
    await race.evaluate(() => {
      window.__REDRAWN__ = false;
      new MutationObserver(() => { window.__REDRAWN__ = true; }).observe(document.getElementById('programBody'), { childList: true });
      window.__HOLD_READ__ = null; window.__RELEASE__();
    });
    await race.waitForFunction(() => window.__REDRAWN__, null, { timeout: 10000 });
    R.eq(await waiting(), '1', 'and the slower People read never lands on it');
    await race.close();

    // ── Real program names, on a wide window and a phone ──
    const names = ['Northfield Rookie Creator', 'Northfield Ambassador Program and Friends', 'Northfield All-Star Creator', 'Northfield MVP Creator'];
    const ids = [A, B, 'pc', 'pd'];
    await suite.context.route('https://www.instagram.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<body style="margin:0;height:1200px;background:#0a7"></body>' }));
    const big = await open({ ...tables, affiliate_programs: names.map((name, i) => ({ ...tables.affiliate_programs[0], id: ids[i], slug: `s${i}`, name })),
      affiliate_content_submissions: [...Array(12)].map((_, i) => post(`z${i}`, ids[i % 4], 'aa', i, i % 2 ? { kind: 'link', storage_path: null, link_url: 'https://www.instagram.com/p/DhHRaloRJFb/' } : {})) });
    for (const [w, h] of [[2280, 933], [1280, 900], [390, 844]]) {
      await big.setViewportSize({ width: w, height: h });
      await share(big, 'content');
      await big.waitForSelector('#shareBody .af-ctile');
      const m = await big.evaluate(() => {
        const tags = [...document.querySelectorAll('#shareBody .af-ctile .af-progtag')];
        const tops = [...document.querySelectorAll('#shareBody .af-ctile')].map((t) => t.getBoundingClientRect().top);
        return { inside: tags.length > 0 && tags.every((t) => t.getBoundingClientRect().right <= t.closest('.af-ctile').getBoundingClientRect().right + 1),
          small: tags.every((t) => parseFloat(getComputedStyle(t).fontSize) <= 12),
          tabs: [...document.querySelectorAll('.bcn-tabs')].filter((t) => t.offsetParent).every((t) => t.offsetWidth === t.clientWidth),
          nums: document.querySelectorAll('#shareBody .af-ctile-nums').length, perRow: tops.filter((t) => Math.abs(t - tops[0]) < 2).length };
      });
      R.ok(`${w}px: a long program name stays in its own tile, at the size of a label`, m.inside && m.small);
      R.ok(`${w}px: no scrollbar beside the tabs`, m.tabs);
      R.eq(m.nums, 0, 'no empty line where no post has numbers');
      R.ok(`${w}px: at least two posts to a row`, m.perRow >= 2);
      await share(big, 'shared');
      R.ok(`${w}px: nothing in Shared runs out of its row`, await big.evaluate(() => [...document.querySelectorAll('#shareBody .af-srow')].every((r) => r.scrollWidth <= r.clientWidth + 1)));
      if (w > 700) R.ok(`${w}px: Who sees it sits beside the programs`, await big.evaluate(() => [...document.querySelectorAll('#shareBody .af-srow-act')].every((a) => a.querySelector(':scope > .bcn-btn').getBoundingClientRect().top < a.querySelector('.af-chips-tog').getBoundingClientRect().bottom)));
    }
    await share(big, 'content');
    await big.waitForTimeout(400);
    const frames = big.frames().filter((f) => /instagram/.test(f.url()));
    R.ok('a post taller than its frame draws no scrollbar in the tile', frames.length > 0 && (await Promise.all(frames.map((f) => f.evaluate(() => document.documentElement.clientWidth === innerWidth)))).every(Boolean));
    await big.close();

    // ── Nothing falls off the end ──
    const many = await open({ ...tables, affiliate_content_submissions: [
      ...[...Array(230)].map((_, i) => post(`m${String(i).padStart(3, '0')}`, A, 'aa', 1, { submitted_at: new Date(Date.now() - i * 1000).toISOString() })), post('last', B, 'bb', 40)] });
    await share(many, 'content');
    R.has(await text(many, '#shareBody'), 'New 231', 'every waiting post is counted, past the first two hundred');
    await many.click('#shareBody [data-act="share-all"]');
    await many.waitForFunction(() => document.querySelector('#shareBody .af-ctile-media[data-id="last"] img'), null, { timeout: 5000 }).catch(() => {});
    R.ok('and the oldest still gets its picture', await many.evaluate(() => !!document.querySelector('#shareBody .af-ctile-media[data-id="last"] img')));
    await many.close();

    // ── Only one program has anybody to name ──
    const lone = await open({ ...tables, affiliates: [...tables.affiliates.filter((x) => x.program_id !== A), { ...tables.affiliates[1], id: 'b2', display_name: 'Bea Beta', contact_email: 'bea@creator.invalid' }] });
    await share(lone, 'shared');
    await lone.click(`${row('Mud season')} [data-act="feed-who"]`);
    await lone.check('#afDialogBody .af-who[value="b2"]');
    await lone.click('#afDialogBody [data-act="feed-who-save"]');
    await lone.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_feed_set_audience'), null, { timeout: 5000 });
    R.eq(await lone.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_feed_set_audience').map((q) => [q.args.p_item, q.args.p_affiliates, [...q.args.p_scope].sort()])), [['f3', ['b2'], ['b2', 'bb']]], 'who sees it is saved to the program of the person ticked');
    await lone.close();

    // ── Stop sharing from the source list stays inside the header's program ──
    const stop = await open({ ...tables, launch_calendar: [...tables.launch_calendar, { ...tables.launch_calendar[0], id: 'L3', title: 'Winter Drop' }, { ...tables.launch_calendar[0], id: 'L4', title: 'Beta Drop' }],
      affiliate_feed_items: [feed('w1', A, 'launch', 'L3', 'Winter Drop', 1), feed('w2', B, 'launch', 'L3', 'Winter Drop', 1), feed('w3', A, 'launch', 'L4', 'Beta Drop', 1), feed('w4', B, 'launch', 'L4', 'Beta Drop', 1)] });
    await stop.selectOption('#programSel', A);
    await share(stop, 'launches');
    await stop.click(`${row('Winter Drop')} [data-act="feed-remove"]`);
    await stop.waitForFunction(() => /No longer shared/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    R.eq((await wrote(stop, 'affiliate_feed_items', 'delete'))[0].f.id, ['w1'], 'Stop sharing leaves the program the header hides alone');
    await stop.selectOption('#programSel', '*');
    await share(stop, 'launches');
    R.eq(await stop.getAttribute(`${row('Beta Drop')} [data-act="feed-remove"]`, 'data-id'), 'w3,w4', 'on All programs it stops both');
    await stop.close();

    // ── A product page belongs to a store ──
    const two = await open({ ...tables, affiliate_programs: tables.affiliate_programs.map((x) => (x.id === B ? { ...x, shop_domains: ['two.myshopify.com'] } : x)) });
    await share(two, 'shared');
    R.eq(await two.$$eval(`${row('Trail Hat')} [data-act="feed-toggle"]`, (x) => x.map((y) => y.textContent.trim())), ['✓ Alpha'], 'a product is not offered to a program on another store');
    R.eq(await two.$$eval(`${row('Spring Drop')} [data-act="feed-toggle"]`, (x) => x.length), 2, 'a launch still is');
    await two.close();
    R.eq(errors, [], 'no page errors');
  } catch (e) { failed = e; }
  await suite.close();
  if (failed) { console.error(failed.message || failed); process.exit(1); }
  if (M && !mutated) { console.error(`MUTATION ${M} was never served`); process.exit(3); }
  if (R.summary().fail) process.exitCode = 1;
})();
