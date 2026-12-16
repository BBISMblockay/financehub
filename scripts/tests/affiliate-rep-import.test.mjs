/* Importing reps a brand ALREADY runs, with the codes those reps already use
 * (Blake 2026-12-02). Covers the three pieces, with no network and no
 * database: the pasted-list parsing in v2/affiliates/studio-core.js, the
 * decision in supabase/functions/affiliate-invite/import-reps.mjs, and the
 * wired import_reps action of affiliate-invite.
 *
 *   node scripts/tests/affiliate-rep-import.test.mjs
 * REP_IMPORT_MUTATION=<name> applies one deliberate break (see muts) and must
 * make this suite fail.
 */
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = new URL('../../', import.meta.url);
const DIR = new URL('supabase/functions/affiliate-invite/', ROOT);
const MUT = process.env.REP_IMPORT_MUTATION || '';
const muts = {
  // A discount SILO cannot drive (free shipping, buy-X-get-Y, an app's, or
  // one carrying a batch of codes) is adopted by id anyway -- so a later
  // Pause would write a basic discount's window to it and fail, leaving the
  // code live while SILO says it is off.
  impadoptany: ['import-reps.mjs', 'if (found.basic && !found.many_codes) {', 'if (true) {'],
  // A code already earning for somebody else is taken over, paying two
  // people for the same orders.
  impstealcode: ['import-reps.mjs', '    if (theirs) {', '    if (false) {'],
  // The same address twice on one list is imported twice: two records, two
  // signup links, one person.
  impdupe: ['import-reps.mjs', '    if (dupe !== undefined) {', '    if (false) {'],
  // A rep the brand ENDED is quietly reopened by an import.
  impterm: ['import-reps.mjs', "if (aff && aff.status === 'terminated') {", 'if (false) {'],
  // A rep the brand PAUSED is handed a live code, which no later Pause
  // switches off, because pausing acts on the codes it can see as active.
  imppaused: ['import-reps.mjs', "if (aff && aff.status === 'paused') {", 'if (false) {'],
  // Somebody on the do-not-contact list is imported anyway.
  // Somebody the brand's own prospect row marks do-not-contact is imported
  // anyway. (Repaired 2026-12-03: the line it used to break now also asks the
  // database, so the old pattern had stopped matching and the guard was
  // untested. impsupdb breaks the database half; this one breaks the row.)
  impsuppressed: ['import-reps.mjs', "if ((pro && pro.status === 'suppressed') || noContact.has(r.email)) {", 'if (noContact.has(r.email)) {'],
  // Commission is backdated from the request, paying a rep again for orders
  // the brand settled before it moved to SILO.
  impbackdate: ['handler.mjs', '        const startsOn = localDay(now(), tz);', '        const startsOn = String(body.starts_on || localDay(now(), tz));'],
  // A timezone that could not be read stands in as UTC, so "today" can be
  // the wrong day for a Pacific brand.
  imptzguess: ['handler.mjs', "        if (!tz) return reply({ error: 'Could not read your company timezone. Try again.' }, 503);", '        if (false) return reply({}, 503);'],
  // The dry run writes.
  imppreviewwrites: ['handler.mjs', "        if (mode === 'preview') return reply({ mode, starts_on: startsOn, store, rows: plan });", "        if (false) return reply({ mode, starts_on: startsOn, store, rows: plan });"],
  // A list longer than the cap is silently cut instead of refused.
  impmaxcut: ['handler.mjs', '        if (body.rows.length > IMPORT_MAX) return reply({ error: `At most ${IMPORT_MAX} reps at a time.` }, 400);\n', ''],
  // Codes are read across every company, so a code live in another tenant
  // reads as free.
  impanyco: ['handler.mjs', "            .eq('company_entity_id', company).in('status', ['active', 'pending']).in('code', wantCodes);", "            .in('status', ['active', 'pending']).in('code', wantCodes);"],
  // Somebody the DATABASE says must not be contacted (an address, or a whole
  // suppressed domain with no prospect row) is imported anyway.
  impsupdb: ['import-reps.mjs', "if ((pro && pro.status === 'suppressed') || noContact.has(r.email)) {", "if (pro && pro.status === 'suppressed') {"],
  // The instant bound is set only on an adopted code, so a tracked-only or
  // not-yet-in-the-store code pays that morning's orders again.
  impearnsadoptonly: ['import-reps.mjs', '    earns_from: now,', "    ...(row.code_plan === 'adopt' ? { earns_from: now } : {}),"],
  // The brand's own discount window is not kept, so a pause and resume
  // rewrites their dates from SILO's import day and no end.
  impnowindow: ['import-reps.mjs', '      adopted_starts_at: row.discount.starts_at || null,\n', ''],
  // A row that fails after its prospect landed reports that nothing was
  // written, so the half-written person is never looked for.
  imppartialquiet: ['handler.mjs', "              wrote: partial || 'nothing',", "              wrote: 'nothing',"],
  // A code that is not in the store is adopted with whatever id came back.
  impnostore: ['import-reps.mjs', '    if (!found) {', '    if (false) {'],
  // A rep imported with no code is left without one, so the brand has a rep
  // in SILO who cannot sell anything (Blake 2026-12-03).
  impnocodenone: ['import-reps.mjs', '      if (!canMake) {', '      if (true) {'],
  // A code SILO has to MAKE is written active instead of pending, so nothing
  // ever makes it in Shopify and the rep's code does not exist at checkout.
  impcreateactive: ['import-reps.mjs', "      status: 'pending',\n      source: 'manual',", "      status: 'active',\n      source: 'manual',"],
  // The import writes the pending code and never makes it, so the rep waits
  // on the two-hourly run with no word either way.
  impnomint: ['handler.mjs', "        const toMake = done.filter((r) => r.code_wrote === 'create' && r.code_id).map((r) => r.code_id);", '        const toMake = [];'],
  // Only the first page of 25 codes is made, so a bigger batch leaves the
  // rest pending while the rows say nothing is wrong.
  impmintfirstpage: ['handler.mjs', '        for (let i = 0; i < toMake.length; i += 25) {', '        for (let i = 0; i < Math.min(toMake.length, 25); i += 25) {'],
  // A code is queued with no percent off to give, which Shopify refuses, so
  // the rep waits on a code that can never be made.
  impcreatenopct: ['import-reps.mjs', '  const canMake = canCreate && pct > 0 && pct <= 100;', '  const canMake = canCreate;'],
  // A code SILO picked itself is recorded as a person's choice, so the make
  // path will not rename it when the store says the text is taken.
  // The picker trusts Shopify's title search alone, so a code another app
  // made says "No code like that" while it is live in the store.
  impnoexact: ['handler.mjs', "        if (typed && !body.after && !page.codes.some(", "        if (false && !page.codes.some("],
  impsilocodeowner: ['import-reps.mjs', "      created_by: row.code_from === 'silo' ? null : actor,", '      created_by: actor,'],
};
if (MUT && !muts[MUT]) throw new Error(`unknown mutation ${MUT}`);

async function load(file) {
  const m = muts[MUT];
  if (!m) return import(new URL(file, DIR));
  const tmp = await mkdtemp(join(tmpdir(), 'repimp-'));
  await cp(fileURLToPath(DIR), tmp, { recursive: true });
  const target = join(tmp, m[0]);
  const src = await readFile(target, 'utf8');
  assert.ok(src.includes(m[1]), `mutation ${MUT}: pattern not found`);
  await writeFile(target, src.split(m[1]).join(m[2]));
  return import(pathToFileURL(join(tmp, file)).href);
}
const I = await load('import-reps.mjs');
const H = await load('handler.mjs');
const CORE = await import(new URL('v2/affiliates/studio-core.js', ROOT));

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e); process.exit(1); }
};

const CO = '11111111-1111-1111-1111-111111111111';
const PROG = '22222222-2222-2222-2222-222222222222';
const NOW = new Date('2026-12-03T04:00:00Z'); // 2026-12-02 in Pacific
const TODAY_PT = '2026-12-02';

// ── The pasted list ────────────────────────────────────────────────────────
await test('a pasted list: CSV with a header, a spreadsheet paste, positions, an address in a sentence', () => {
  const h = CORE.parseRepImport('name,email,code,commission_percent\nPat Trails,pat@x.com,PAT10,12.5');
  assert.equal(h.header, true);
  assert.deepEqual(h.rows, [{ name: 'Pat Trails', email: 'pat@x.com', code: 'PAT10', commission_percent: '12.5' }]);
  // Tabs, as a spreadsheet pastes them.
  assert.deepEqual(CORE.parseRepImport('Pat\tpat@x.com\tPAT10').rows, [{ name: 'Pat', email: 'pat@x.com', code: 'PAT10' }]);
  // No header: name, email, code, commission, in that order.
  assert.deepEqual(CORE.parseRepImport('Pat,pat@x.com,PAT10,10').rows,
    [{ name: 'Pat', email: 'pat@x.com', code: 'PAT10', commission_percent: '10' }]);
  // A quoted comma inside a name stays one cell.
  assert.deepEqual(CORE.parseRepImport('"Trails, Pat",pat@x.com,PAT10').rows,
    [{ name: 'Trails, Pat', email: 'pat@x.com', code: 'PAT10' }]);
  // The one field that matters, found wherever it is.
  assert.deepEqual(CORE.parseRepImport('Pat Trails <pat@x.com>').rows, [{ email: 'pat@x.com', name: 'Pat Trails' }]);
  // Columns SILO does not know are ignored, never guessed at.
  const odd = CORE.parseRepImport('rep,e-mail,discount code,instagram followers\nPat,pat@x.com,PAT10,900');
  assert.deepEqual(odd.rows, [{ name: 'Pat', email: 'pat@x.com', code: 'PAT10' }]);
  assert.deepEqual(CORE.parseRepImport('').rows, []);
  assert.throws(() => CORE.parseRepImport('"unclosed,pat@x.com'), /unclosed quote/);
});

await test('one row, cleaned: the code folded, a bad percent refused, a missing name filled', () => {
  const r = I.normalizeRow({ name: '', email: ' Pat@X.COM ', code: ' pat10 ', handle: '@pattrails', commission_percent: '12.5%' }, 0);
  assert.equal(r.email, 'pat@x.com');
  assert.equal(r.code, 'PAT10', 'folded, because Shopify matches a code without case');
  assert.equal(r.handle, 'pattrails');
  assert.equal(r.commission_percent, 12.5);
  assert.equal(r.name, 'pattrails', 'their handle stands in, never an empty name');
  assert.equal(I.normalizeRow({ email: 'nope' }, 0).error, 'nope is not an email address');
  assert.equal(I.normalizeRow({ name: 'Pat' }, 0).error, 'no email address');
  assert.match(I.normalizeRow({ email: 'a@b.co', commission_percent: '400' }, 0).error, /not a commission percent/);
  assert.equal(I.normalizeRow({ email: 'a@b.co', profile_url: 'javascript:alert(1)' }, 0).profile_url, '', 'only an http(s) profile is kept');
  assert.equal(I.normalizeRows(new Array(200).fill({ email: 'a@b.co' })).length, I.IMPORT_MAX);
});

// ── The decision ───────────────────────────────────────────────────────────
const basic = (over = {}) => ({ shopify_discount_id: 'gid://shopify/DiscountCodeNode/9', kind: 'DiscountCodeBasic', basic: true, many_codes: false, title: 'Pat', shopify_status: 'ACTIVE', discount_percent: 10, starts_at: '2026-06-01T07:00:00Z', ends_at: '2026-12-25T07:59:59Z', ...over });
const plan1 = (raw, ctx = {}) => I.buildPlan({ rows: I.normalizeRows([raw]), startsOn: TODAY_PT, ...ctx })[0];

await test('a live basic code is adopted as it is, and commission starts on the import day', () => {
  const r = plan1({ name: 'Pat', email: 'pat@x.com', code: 'pat10' }, { lookups: { PAT10: basic() } });
  assert.equal(r.plan, 'add');
  assert.equal(r.code_plan, 'adopt');
  assert.equal(r.starts_on, TODAY_PT);
  const ins = I.codeInsert(r, { company: CO, programId: PROG, affiliateId: 'aff1', actor: 'staff', now: '2026-12-03T04:00:00.000Z' });
  assert.equal(ins.shopify_discount_id, 'gid://shopify/DiscountCodeNode/9', 'driven by the store\'s own id');
  assert.equal(ins.adopted_at, '2026-12-03T04:00:00.000Z');
  assert.equal(ins.starts_on, TODAY_PT);
  assert.equal(ins.ends_on, null);
  assert.equal(ins.status, 'active');
  assert.equal(ins.discount_percent, 10, 'what the store actually gives, read from Shopify');
  assert.equal(ins.code, 'PAT10');
  // The brand's OWN window, kept so a pause and resume restores it instead
  // of SILO's commission dates, which would re-date their discount and erase
  // the expiry they set.
  assert.equal(ins.earns_from, '2026-12-03T04:00:00.000Z', 'the instant, because starts_on is only a day');
  assert.equal(ins.adopted_starts_at, '2026-06-01T07:00:00Z');
  assert.equal(ins.adopted_ends_at, '2026-12-25T07:59:59Z');
});

await test('a discount SILO cannot drive is tracked, never adopted by id', () => {
  for (const found of [basic({ basic: false, kind: 'DiscountCodeFreeShipping', discount_percent: null }),
    basic({ basic: false, kind: 'DiscountCodeBxgy' }),
    basic({ basic: false, kind: 'DiscountCodeApp' }),
    basic({ many_codes: true })]) {
    const r = plan1({ email: 'pat@x.com', code: 'PAT10' }, { lookups: { PAT10: found } });
    assert.equal(r.code_plan, 'tracked', `${found.kind} ${found.many_codes ? '(batch)' : ''}`);
    assert.match(r.reason, /cannot pause it for you/);
    const ins = I.codeInsert(r, { company: CO, programId: PROG, affiliateId: 'a', actor: null, now: '2026-12-03T04:00:00.000Z' });
    assert.equal(ins.shopify_discount_id, undefined, 'no id stored, so SILO never writes to it');
    assert.equal(ins.adopted_at, undefined);
    // Tracked only, but still imported: the instant bound applies, or the
    // morning's orders on a free-shipping code would be paid again.
    assert.equal(ins.earns_from, '2026-12-03T04:00:00.000Z');
    assert.match(ins.note, /Tracked only/);
  }
});

await test('a code the store does not have: the rep still comes in, and nothing is adopted', () => {
  const r = plan1({ email: 'pat@x.com', code: 'PAT10' }, { lookups: { PAT10: null } });
  assert.equal(r.plan, 'add');
  assert.equal(r.code_plan, 'none');
  assert.match(r.reason, /not in this Shopify store yet/);
  const ins = I.codeInsert(r, { company: CO, programId: PROG, affiliateId: 'a', actor: null, now: '2026-12-03T04:00:00.000Z' });
  assert.equal(ins.shopify_discount_id, undefined);
  assert.equal(ins.starts_on, TODAY_PT, 'and it still has the day it starts earning');
  // A code the store does not hold can still have orders against its text
  // (a discount the brand deleted), so the instant bound applies here too.
  assert.equal(ins.earns_from, '2026-12-03T04:00:00.000Z');
});

await test('a rep with no code is imported WITH one: SILO makes it, pending, and never backdates it', () => {
  // Blake 2026-12-03: "some imported may not have code still allow entry
  // there .. but do what you need for code and link to be live in shopify if
  // they already have a code or if imported and need code".
  const r = plan1({ name: 'Pat Trails', email: 'pat@x.com' }, { canCreate: true, discountPercent: 10 });
  assert.equal(r.plan, 'add');
  assert.equal(r.code_plan, 'create');
  assert.equal(r.code_from, 'silo');
  assert.equal(r.code, '', 'the TEXT is the database\'s suggestion, filled in by the handler');
  assert.equal(r.discount_percent, 10, 'the program\'s own shopper discount');
  const ins = I.codeInsert({ ...r, code: 'PATTRAILS10' }, { company: CO, programId: PROG, affiliateId: 'a', actor: 'staff', now: '2026-12-03T04:00:00.000Z' });
  assert.equal(ins.status, 'pending', 'so the one path that makes every SILO code makes this one');
  assert.equal(ins.shopify_discount_id, undefined, 'nothing is adopted: this code does not exist yet');
  assert.equal(ins.source, 'manual');
  assert.equal(ins.discount_percent, 10);
  assert.equal(ins.starts_on, TODAY_PT);
  assert.equal(ins.earns_from, '2026-12-03T04:00:00.000Z', 'a brand-new code still earns from the import instant');
  assert.equal(ins.created_by, null, 'SILO picked the text, so the make path may rename it if the store says it is taken');
  // No store SILO may write to: the rep comes in anyway, and the row says
  // plainly that there is no code rather than inventing one.
  const noStore = plan1({ name: 'Pat Trails', email: 'pat@x.com' }, { canCreate: false });
  assert.equal(noStore.plan, 'add');
  assert.equal(noStore.code_plan, 'none');
  assert.equal(noStore.code, '');
  assert.match(noStore.reason, /connect Shopify/);
  // A store SILO can write to but no program discount: Shopify refuses a
  // basic discount with no percent, so no code is queued that could never be
  // made, and the row names the setting that is missing.
  const noPct = plan1({ name: 'Pat Trails', email: 'pat@x.com' }, { canCreate: true, discountPercent: null });
  assert.equal(noPct.plan, 'add');
  assert.equal(noPct.code_plan, 'none');
  assert.match(noPct.reason, /set this program's discount in Setup/);
  assert.equal(plan1({ email: 'pat@x.com', code: 'PAT10' }, { canCreate: true, discountPercent: 0, lookups: { PAT10: null } }).code_plan, 'none');
});

await test('a code the brand types that the store does not have is MADE, under their own text', () => {
  const r = plan1({ email: 'pat@x.com', code: 'pat10' }, { canCreate: true, discountPercent: 15, lookups: { PAT10: null } });
  assert.equal(r.code_plan, 'create');
  assert.equal(r.code_from, 'brand');
  assert.equal(r.code, 'PAT10');
  const ins = I.codeInsert(r, { company: CO, programId: PROG, affiliateId: 'a', actor: 'staff', now: '2026-12-03T04:00:00.000Z' });
  assert.equal(ins.status, 'pending');
  assert.equal(ins.code, 'PAT10');
  assert.equal(ins.created_by, 'staff', 'the brand chose this text, so it is never renamed under them');
  assert.equal(ins.discount_percent, 15);
});

await test('two blank rows of one list never get the same code text', () => {
  assert.equal(I.nextFreeCode('PAT10', []), 'PAT10');
  assert.equal(I.nextFreeCode('PAT10', ['PAT10']), 'PAT10B');
  assert.equal(I.nextFreeCode('pat10', ['PAT10', 'PAT10B']), 'PAT10C');
  assert.equal(I.nextFreeCode('', []), 'PARTNER');
});

await test('a code Shopify could not be asked about is skipped, not guessed at', () => {
  const r = plan1({ email: 'pat@x.com', code: 'PAT10' }, { lookups: { PAT10: { error: 'reconnect Shopify in Integrations' } } });
  assert.equal(r.plan, 'skip');
  assert.equal(r.code_plan, null);
  assert.match(r.reason, /could not check PAT10/);
});

await test('one code, one owner: a code earning for somebody else is refused before anyone presses', () => {
  const codes = [{ id: 'c1', code: 'PAT10', affiliate_id: 'other', status: 'active', starts_on: '2026-01-01', ends_on: null }];
  const r = plan1({ email: 'pat@x.com', code: 'PAT10' }, { codes, lookups: { PAT10: basic() } });
  assert.equal(r.plan, 'skip');
  assert.match(r.reason, /already earns for somebody else/);
  // A code waiting to be made counts too: it has reserved that text.
  const pend = [{ id: 'c2', code: 'PAT10', affiliate_id: 'other', status: 'pending', starts_on: '2026-01-01', ends_on: null }];
  assert.equal(plan1({ email: 'pat@x.com', code: 'PAT10' }, { codes: pend, lookups: { PAT10: basic() } }).plan, 'skip');
  // Retired is history and reserves nothing.
  const old = [{ id: 'c3', code: 'PAT10', affiliate_id: 'other', status: 'retired', starts_on: '2026-01-01', ends_on: null }];
  assert.equal(plan1({ email: 'pat@x.com', code: 'PAT10' }, { codes: old, lookups: { PAT10: basic() } }).code_plan, 'adopt');
});

await test('nobody is imported twice: an existing rep is linked, their own code is left alone', () => {
  const affiliates = [{ id: 'aff1', contact_email: 'Pat@X.com', status: 'active', display_name: 'Pat' }];
  const link = plan1({ email: 'pat@x.com', code: 'PAT10' }, { affiliates, lookups: { PAT10: basic() } });
  assert.equal(link.plan, 'link', 'matched without case');
  assert.equal(link.affiliate_id, 'aff1');
  assert.equal(link.code_plan, 'adopt');
  const codes = [{ id: 'c1', code: 'PAT10', affiliate_id: 'aff1', status: 'active', starts_on: '2026-01-01', ends_on: null }];
  const already = I.buildPlan({ rows: I.normalizeRows([{ email: 'pat@x.com', code: 'PAT10' }]), affiliates, codes, lookups: { PAT10: basic() }, startsOn: TODAY_PT })[0];
  assert.equal(already.plan, 'skip');
  assert.equal(already.code_plan, 'already');
  // An existing rep with no code on the list is nothing to do.
  const nothing = I.buildPlan({ rows: I.normalizeRows([{ email: 'pat@x.com' }]), affiliates, startsOn: TODAY_PT })[0];
  assert.equal(nothing.plan, 'skip');
  assert.match(nothing.reason, /already in SILO/);
});

await test('ended, paused and do-not-contact are left exactly as they are', () => {
  const ended = plan1({ email: 'pat@x.com', code: 'PAT10' }, { affiliates: [{ id: 'a', contact_email: 'pat@x.com', status: 'terminated' }], lookups: { PAT10: basic() } });
  assert.equal(ended.plan, 'skip');
  assert.match(ended.reason, /reopen them first/);
  const paused = plan1({ email: 'pat@x.com', code: 'PAT10' }, { affiliates: [{ id: 'a', contact_email: 'pat@x.com', status: 'paused' }], lookups: { PAT10: basic() } });
  assert.equal(paused.plan, 'skip');
  assert.equal(paused.code_plan, null, 'a paused rep is given no live code');
  assert.match(paused.reason, /resume them first/);
  const dnc = plan1({ email: 'pat@x.com', code: 'PAT10' }, { prospects: [{ id: 'p', contact_email: 'pat@x.com', status: 'suppressed', source: 'manual' }], lookups: { PAT10: basic() } });
  assert.equal(dnc.plan, 'skip');
  assert.match(dnc.reason, /do-not-contact/);
});

await test('one list, one line each: a repeated address or code keeps the first line only', () => {
  const rows = I.normalizeRows([
    { email: 'pat@x.com', code: 'PAT10' },
    { email: 'PAT@x.com', code: 'OTHER' },
    { email: 'jo@x.com', code: 'pat10' },
  ]);
  const plan = I.buildPlan({ rows, lookups: { PAT10: basic(), OTHER: basic(), PAT10B: null }, startsOn: TODAY_PT });
  assert.equal(plan[0].plan, 'add');
  assert.equal(plan[1].plan, 'skip');
  assert.match(plan[1].reason, /same address as row 1/);
  assert.equal(plan[2].plan, 'skip');
  assert.match(plan[2].reason, /also on row 1/);
});

await test('an imported rep becomes an ordinary prospect, so every later step is the path that exists', () => {
  const r = plan1({ name: 'Pat', email: 'pat@x.com', code: 'PAT10', commission_percent: '12' }, { lookups: { PAT10: basic() } });
  const pro = I.prospectInsert(r, { company: CO, programId: PROG, actor: 'staff' });
  assert.equal(pro.source, 'imported');
  assert.equal(pro.status, 'invited');
  assert.equal(pro.contact_email, 'pat@x.com');
  assert.ok(H.INVITE_SOURCES.has('imported'), 'and SILO may email their onboarding invite');
  const aff = I.affiliateInsert(r, { company: CO, programId: PROG, actor: 'staff', now: '2026-12-03T04:00:00.000Z', prospectId: 'p1' });
  assert.equal(aff.status, 'invited', 'they still accept the terms themselves');
  assert.equal(aff.imported_at, '2026-12-03T04:00:00.000Z');
  assert.equal(aff.from_prospect_id, 'p1');
  assert.equal(aff.commission_kind, 'percent_of_net');
  assert.equal(aff.commission_percent, 12);
  const noRate = I.affiliateInsert(I.normalizeRow({ email: 'a@b.co' }, 0), { company: CO, programId: PROG, actor: null, now: 'x', prospectId: null });
  assert.equal(noRate.commission_kind, undefined, 'no override means the program\'s own rate');
});

// ── The wired action ───────────────────────────────────────────────────────
function fakeShopify({ codes = { PAT10: { kind: 'DiscountCodeBasic', title: 'Affiliate: Pat', percentage: 0.1 } }, scopes = ['read_orders', 'write_discounts'], unlisted = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const op = /SiloScopes/.test(body.query) ? 'scopes' : /SiloAdoptCode/.test(body.query) ? 'adopt'
      : /SiloListCodes/.test(body.query) ? 'list' : /SiloCreateCode/.test(body.query) ? 'create'
      : /SiloEndCode/.test(body.query) ? 'end' : /SiloActivateCode/.test(body.query) ? 'activate'
      : /SiloCodeWindow/.test(body.query) ? 'window' : 'other';
    calls.push({ op, vars: body.variables });
    if (op === 'scopes') {
      return Response.json({ data: { currentAppInstallation: { accessScopes: scopes.map((h) => ({ handle: h })) },
        shop: { myshopifyDomain: 'brand.myshopify.com', primaryDomain: { host: 'brand.myshopify.com' } } } });
    }
    if (op === 'adopt') {
      const c = codes[body.variables.code];
      if (!c) return Response.json({ data: { codeDiscountNodeByCode: null } });
      return Response.json({ data: { codeDiscountNodeByCode: { id: c.id || 'gid://shopify/DiscountCodeNode/9',
        codeDiscount: { __typename: c.kind, title: c.title, status: 'ACTIVE', startsAt: '2026-01-01T00:00:00Z', endsAt: null,
          codes: { nodes: (c.many ? [{ code: body.variables.code }, { code: 'OTHER' }] : [{ code: body.variables.code }]) },
          ...(c.percentage ? { customerGets: { value: { __typename: 'DiscountPercentage', percentage: c.percentage } } } : {}) } } } });
    }
    if (op === 'create') {
      return Response.json({ data: { discountCodeBasicCreate: { codeDiscountNode: { id: 'gid://shopify/DiscountCodeNode/77' }, userErrors: [] } } });
    }
    if (op === 'list') {
      return Response.json({ data: { codeDiscountNodes: { pageInfo: { hasNextPage: false, endCursor: null },
        nodes: Object.entries(codes).filter(([code]) => !unlisted.includes(code)).map(([code, c]) => ({ id: c.id || 'gid://shopify/DiscountCodeNode/9',
          codeDiscount: { __typename: c.kind, title: c.title, status: 'ACTIVE', codes: { nodes: [{ code }] },
            ...(c.percentage ? { customerGets: { value: { __typename: 'DiscountPercentage', percentage: c.percentage } } } : {}) } })) } } });
    }
    return Response.json({ data: {} });
  };
  return { calls, fetchImpl };
}

const CONN = { id: 'conn1', company_entity_id: CO, shop_domain: 'brand.myshopify.com', is_active: true, access_token: 'shpat_x', api_version: '2025-01' };

function fakeService({ affiliates = [], prospects = [], codes = [], tzError = false, codeInsertError = null, affiliateInsertError = null, conns = [CONN], noContact = [], suggest = 'PATTRAILS10', discountPercent = 10 } = {}) {
  const log = [];
  const rows = { affiliates, affiliate_prospects: prospects, affiliate_codes: codes };
  let n = 0;
  return {
    log,
    rpc: async (name, args) => {
      log.push({ kind: 'rpc', name, args });
      if (name === 'silo_company_timezone') return tzError ? { data: null, error: { message: 'no zone' } } : { data: 'America/Los_Angeles', error: null };
      // The database answers whether this company may contact an address --
      // including by its domain, which no row of its own need exist for.
      if (name === 'affiliate_outreach_can_contact') return { data: !noContact.includes(String(args?.p_email || '')), error: null };
      // The database names a code the same way it does for a rep who joins
      // by themselves (affiliate_suggest_code).
      if (name === 'affiliate_suggest_code') return { data: suggest, error: null };
      return { data: null, error: null };
    },
    from: (table) => {
      const f = {}; let op = 'select'; let payload = null;
      const b = {
        select() { return b; }, order() { return b; }, limit(n) { b.lim = n; return b; },
        eq(k, v) { f[k] = v; return b; },
        in(k, v) { f[k] = { in: v }; return b; },
        is(k, v) { f[`${k}__is`] = v; return b; },
        ilike(k, v) { f[`${k}__ilike`] = v; return b; },
        insert(p) { op = 'insert'; payload = p; return b; },
        update(p) { op = 'update'; payload = p; return b; },
        maybeSingle() { b.one = true; return b; },
        single() { b.one = true; return b; },
        then(res) {
          log.push({ table, op, f: { ...f }, payload });
          if (op === 'insert') {
            if (table === 'affiliate_codes' && codeInsertError) { res({ data: null, error: { message: codeInsertError } }); return; }
            if (table === 'affiliates' && affiliateInsertError) { res({ data: null, error: { message: affiliateInsertError } }); return; }
            n += 1;
            const id = `${table}-${n}`;
            (rows[table] ||= []).push({ id, ...payload });
            res({ data: { id, status: payload.status }, error: null });
            return;
          }
          // PostgREST hands back the rows an update matched when the caller
          // asked for them, and createShopifyCodes reads that to tell "no
          // longer waiting" from "activated".
          if (op === 'update') { res({ data: [{ id: f.id || `${table}-updated` }], error: null }); return; }
          if (table === 'shopify_connections') { res({ data: conns, error: null }); return; }
          if (table === 'affiliate_programs') { res({ data: { id: PROG, store_url: 'https://brand.myshopify.com', shop_domains: ['brand.myshopify.com'], default_discount_percent: discountPercent }, error: null }); return; }
          const list = (rows[table] || []).filter((r) => (!f.company_entity_id || r.company_entity_id === f.company_entity_id)
            && (!f.program_id || r.program_id === f.program_id)
            && (!f.status || (f.status.in ? f.status.in.includes(r.status) : r.status === f.status))
            && (!f.contact_email?.in || f.contact_email.in.includes(String(r.contact_email || '').toLowerCase()))
            // Asked for particular ids (createShopifyCodes pages by id), only
            // those come back -- and never more than the page it asked for.
            && (!f.id?.in || f.id.in.includes(r.id))
            && (!f.id || typeof f.id !== 'string' || r.id === f.id)
            && (!f.code?.in || f.code.in.includes(r.code)));
          const page = b.lim ? list.slice(0, b.lim) : list;
          res({ data: b.one ? (page[0] || null) : page, error: null });
        },
      };
      return b;
    },
    auth: { getUser: async () => ({ data: { user: { id: 'staff-user' } }, error: null }) },
  };
}
const staff = (scope = true) => () => ({
  rpc: async (name) => (name === 'can_manage_affiliate_program' ? { data: scope, error: null } : { data: CO, error: null }),
});
const post = (body) => new Request('https://fn.test', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer staff.jwt' }, body: JSON.stringify(body) });
const mk = (svc, shop, extra = {}) => H.createInviteHandler({ service: svc, userClientFor: staff(extra.scope ?? true), siteUrl: 'https://app.test',
  resendKey: '', serviceKey: 'svc-key', fetchImpl: shop.fetchImpl, isServiceToken: async () => false, now: () => NOW, env: {} });

const PASTE = [{ name: 'Pat Trails', email: 'pat@x.com', code: 'PAT10' }];

await test('preview writes NOTHING, and says what each row would do', async () => {
  const svc = fakeService(); const shop = fakeShopify();
  const res = await mk(svc, shop)(post({ action: 'import_reps', mode: 'preview', program_id: PROG, rows: PASTE }));
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.mode, 'preview');
  assert.equal(out.starts_on, TODAY_PT, 'the company\'s own day, not UTC\'s');
  assert.deepEqual(out.rows.map((r) => [r.plan, r.code_plan]), [['add', 'adopt']]);
  assert.equal(out.store.can_pause, true);
  assert.ok(!svc.log.some((x) => x.op === 'insert' || x.op === 'update'), 'a dry run writes nothing');
  assert.ok(!shop.calls.some((c) => ['create', 'end', 'activate', 'window'].includes(c.op)), 'and asks Shopify for nothing but a look');
});

await test('a row that fails after its prospect landed says so, and never reports "nothing"', async () => {
  // The prospect goes in first, so every later step is the existing path. If
  // the rep insert then fails, saying nothing was written would send an
  // operator looking for a person SILO has half of -- and importing them
  // again. The row names what landed instead.
  const svc = fakeService({ affiliateInsertError: 'the database went away' });
  const out = await (await mk(svc, fakeShopify())(post({ action: 'import_reps', mode: 'commit', program_id: PROG, rows: PASTE }))).json();
  assert.deepEqual(out.rows.map((r) => r.plan), ['failed']);
  assert.equal(out.rows[0].wrote, 'rep list entry');
  assert.ok(out.rows[0].prospect_id, 'and names it, so it can be found');
  assert.match(out.rows[0].reason, /importing them again reuses it/);
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_codes' && x.op === 'insert'),
    'and no code is taken over for a rep who is not there');
});

await test('commit: the prospect, the rep and the code, with the store\'s own discount id -- and no Shopify write at all', async () => {
  const svc = fakeService(); const shop = fakeShopify();
  const out = await (await mk(svc, shop)(post({ action: 'import_reps', mode: 'commit', program_id: PROG, rows: PASTE }))).json();
  assert.deepEqual(out.rows.map((r) => [r.plan, r.wrote]), [['add', 'rep and code']]);
  const ins = svc.log.filter((x) => x.op === 'insert');
  assert.deepEqual(ins.map((x) => x.table), ['affiliate_prospects', 'affiliates', 'affiliate_codes']);
  const pro = ins[0].payload; const aff = ins[1].payload; const code = ins[2].payload;
  assert.equal(pro.source, 'imported');
  assert.equal(aff.company_entity_id, CO, 'the caller\'s company, from the database');
  assert.equal(aff.status, 'invited');
  assert.equal(aff.imported_at, NOW.toISOString());
  assert.equal(code.shopify_discount_id, 'gid://shopify/DiscountCodeNode/9');
  assert.equal(code.adopted_at, NOW.toISOString());
  assert.equal(code.earns_from, NOW.toISOString(), 'no order from earlier today can earn on it');
  assert.equal(code.starts_on, TODAY_PT);
  assert.equal(code.discount_percent, 10);
  assert.equal(code.status, 'active');
  assert.ok(!shop.calls.some((c) => ['create', 'end', 'activate', 'window'].includes(c.op)),
    'a live code is never recreated, renamed, re-dated or re-rated');
  // The prospect is pointed at the rep, so the invite button finds them.
  assert.ok(svc.log.some((x) => x.table === 'affiliate_prospects' && x.op === 'update' && x.payload.affiliate_id));
});

await test('commit: a rep with no code ends up with one that is LIVE in Shopify', async () => {
  const svc = fakeService(); const shop = fakeShopify();
  const out = await (await mk(svc, shop)(post({ action: 'import_reps', mode: 'commit', program_id: PROG,
    rows: [{ name: 'Pat Trails', email: 'pat@x.com' }] }))).json();
  // The text comes from the database, so an imported rep's code is named
  // exactly like one who joined by themselves.
  assert.ok(svc.log.some((x) => x.kind === 'rpc' && x.name === 'affiliate_suggest_code'));
  const code = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'insert')?.payload;
  assert.equal(code.code, 'PATTRAILS10');
  assert.equal(code.status, 'pending', 'written pending, then made by the one path that makes every code');
  assert.equal(code.earns_from, NOW.toISOString());
  assert.equal(code.shopify_discount_id, undefined);
  // And MADE, in the same request: the point of importing a rep with no code
  // is that they end up with one that works.
  assert.ok(shop.calls.some((c) => c.op === 'create'), 'the code is created in Shopify');
  assert.deepEqual(out.rows.map((r) => [r.plan, r.wrote, r.code_plan, r.code_live]), [['add', 'rep and code', 'create', 'live']]);
  assert.equal(out.rows[0].code, 'PATTRAILS10');
});

await test('commit: every code a batch writes is made, not just the first page of 25', async () => {
  // createShopifyCodes takes 25 at a time, so a batch of 30 reps with no code
  // needs two pages. A code left pending with nothing making it would read as
  // "being made" until the two-hourly run.
  const svc = fakeService(); const shop = fakeShopify();
  const rows = Array.from({ length: 30 }, (_, i) => ({ name: `Rep ${i}`, email: `rep${i}@x.com` }));
  const out = await (await mk(svc, shop)(post({ action: 'import_reps', mode: 'commit', program_id: PROG, rows }))).json();
  assert.equal(out.rows.length, 30);
  assert.equal(out.rows.filter((r) => r.code_live === 'live').length, 30, 'all of them live, across both pages');
  assert.equal(shop.calls.filter((c) => c.op === 'create').length, 30);
});

await test('commit: a code SILO cannot make leaves the rep imported, and says it is not live', async () => {
  const svc = fakeService();
  // No write scope: storeForRead says so, so the plan never promises a code.
  const shop = fakeShopify({ scopes: ['read_orders'] });
  const out = await (await mk(svc, shop)(post({ action: 'import_reps', mode: 'commit', program_id: PROG,
    rows: [{ name: 'Pat Trails', email: 'pat@x.com' }] }))).json();
  assert.deepEqual(out.rows.map((r) => [r.plan, r.code_plan]), [['add', 'none']]);
  assert.match(out.rows[0].reason, /connect Shopify/);
  assert.ok(!shop.calls.some((c) => c.op === 'create'), 'and nothing is attempted in the store');
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_codes' && x.op === 'insert'), 'no code row that could never work');
});

await test('commit: a code that cannot be written leaves the REP imported and says which part failed', async () => {
  const svc = fakeService({ codeInsertError: 'affiliate_codes: PAT10 is already assigned to another affiliate over an overlapping date range' });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop)(post({ action: 'import_reps', mode: 'commit', program_id: PROG, rows: PASTE }))).json();
  assert.equal(out.rows[0].wrote, 'rep');
  assert.equal(out.rows[0].code_wrote, 'failed');
  assert.match(out.rows[0].reason, /was not taken over/);
  assert.ok(svc.log.some((x) => x.table === 'affiliates' && x.op === 'insert'));
});

await test('a backdated start is impossible, whatever the request says', async () => {
  const svc = fakeService(); const shop = fakeShopify();
  const out = await (await mk(svc, shop)(post({ action: 'import_reps', mode: 'commit', program_id: PROG, rows: PASTE, starts_on: '2020-01-01' }))).json();
  assert.equal(out.starts_on, TODAY_PT);
  assert.equal(svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'insert').payload.starts_on, TODAY_PT,
    'commission begins at the import, because everything before it was settled another way');
});

await test('a timezone that cannot be read stops the import rather than guessing the day', async () => {
  const svc = fakeService({ tzError: true }); const shop = fakeShopify();
  const res = await mk(svc, shop)(post({ action: 'import_reps', mode: 'commit', program_id: PROG, rows: PASTE }));
  assert.equal(res.status, 503);
  assert.ok(!svc.log.some((x) => x.op === 'insert'));
});

await test('refusals: a program this manager was not given, no rows, and too many at once', async () => {
  const shop = fakeShopify();
  const scoped = H.createInviteHandler({ service: fakeService(), userClientFor: staff(false), siteUrl: 'https://app.test',
    resendKey: '', serviceKey: 'k', fetchImpl: shop.fetchImpl, isServiceToken: async () => false, now: () => NOW, env: {} });
  assert.equal((await scoped(post({ action: 'import_reps', program_id: PROG, rows: PASTE }))).status, 403);
  assert.equal(shop.calls.length, 0);
  const svc = fakeService();
  assert.equal((await mk(svc, shop)(post({ action: 'import_reps', program_id: PROG, rows: [] }))).status, 400);
  const many = new Array(I.IMPORT_MAX + 1).fill(0).map((_, i) => ({ email: `a${i}@b.co`, code: `C${i}` }));
  const res = await mk(svc, shop)(post({ action: 'import_reps', program_id: PROG, rows: many }));
  assert.equal(res.status, 400, 'refused outright, never silently cut short');
  assert.match((await res.json()).error, /At most/);
});

await test('a store SILO cannot read: no code is taken over, and the preview says why', async () => {
  const svc = fakeService({ conns: [] }); const shop = fakeShopify();
  const out = await (await mk(svc, shop)(post({ action: 'import_reps', mode: 'preview', program_id: PROG, rows: PASTE }))).json();
  assert.equal(out.store.status, 'no_store');
  assert.equal(out.rows[0].plan, 'skip');
  assert.equal(out.rows[0].code_plan, null);
});

await test('a code live in ANOTHER tenant is not free: codes are read for this company only', async () => {
  // The same text, held by another company. This company's read must not see
  // it -- and must not be written against it either.
  const svc = fakeService({ codes: [{ id: 'x', company_entity_id: 'other-co', code: 'PAT10', affiliate_id: 'theirs', status: 'active' }] });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop)(post({ action: 'import_reps', mode: 'preview', program_id: PROG, rows: PASTE }))).json();
  assert.equal(out.rows[0].code_plan, 'adopt', 'another tenant\'s code is none of this company\'s business');
  const read = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'select');
  assert.equal(read.f.company_entity_id, CO);
});

await test('a do-not-contact address is left alone, even with no prospect row of its own', async () => {
  const svc = fakeService({ noContact: ['pat@x.com'] }); const shop = fakeShopify();
  const out = await (await mk(svc, shop)(post({ action: 'import_reps', mode: 'commit', program_id: PROG, rows: PASTE }))).json();
  assert.equal(out.rows[0].plan, 'skip');
  assert.match(out.rows[0].reason, /do-not-contact/);
  assert.ok(!svc.log.some((x) => x.op === 'insert'), 'and nothing at all is written for them');
  const asked = svc.log.find((x) => x.name === 'affiliate_outreach_can_contact');
  assert.equal(asked.args.p_company_entity_id, CO, 'asked for the caller\'s own company');
});

await test('the store\'s existing codes, for picking: read only, and the ones already spoken for are named', async () => {
  const svc = fakeService({ codes: [{ id: 'c1', company_entity_id: CO, code: 'PAT10', affiliate_id: 'aff1', status: 'active' }],
    affiliates: [{ id: 'aff1', company_entity_id: CO, program_id: PROG, contact_email: 'pat@x.com', display_name: 'Pat', status: 'active' }] });
  const shop = fakeShopify({ codes: { PAT10: { kind: 'DiscountCodeBasic', title: 'Affiliate: Pat', percentage: 0.1 }, SALE: { kind: 'DiscountCodeBasic', title: 'Site sale', percentage: 0.2 } } });
  const out = await (await mk(svc, shop)(post({ action: 'list_shopify_codes', program_id: PROG }))).json();
  assert.equal(out.status, 'ok');
  assert.deepEqual(out.codes.map((c) => [c.code, c.taken_by]), [['PAT10', 'Pat'], ['SALE', null]]);
  assert.equal(out.codes[1].discount_percent, 20);
  assert.ok(!shop.calls.some((c) => ['create', 'end', 'activate', 'window'].includes(c.op)));
});

await test('a typed fragment is a prefix search, and nothing typed becomes a filter', async () => {
  const svc = fakeService(); const shop = fakeShopify();
  await (await mk(svc, shop)(post({ action: 'list_shopify_codes', program_id: PROG, q: 'tyler' }))).json();
  await (await mk(svc, shop)(post({ action: 'list_shopify_codes', program_id: PROG, q: 'status:"x' }))).json();
  await (await mk(svc, shop)(post({ action: 'list_shopify_codes', program_id: PROG }))).json();
  const qs = shop.calls.filter((c) => c.op === 'list').map((c) => c.vars.q);
  assert.deepEqual(qs, ['tyler*', 'statusx*', null], 'TYLER finds TYLERGANUS10; a colon or quote is dropped; nothing typed lists the newest');
});

await test('a code another app made comes up when its exact text is typed, though the title search misses it', async () => {
  const svc = fakeService();
  const shop = fakeShopify({ codes: { ALBY10: { kind: 'DiscountCodeApp', title: 'UpPromote 10% off' } }, unlisted: ['ALBY10'] });
  const out = await (await mk(svc, shop)(post({ action: 'list_shopify_codes', program_id: PROG, q: 'alby10' }))).json();
  assert.equal(out.status, 'ok');
  assert.deepEqual(out.codes.map((c) => [c.code, c.kind]), [['ALBY10', 'DiscountCodeApp']]);
  assert.ok(!shop.calls.some((c) => ['create', 'end', 'activate', 'window'].includes(c.op)), 'still read only');
});

console.log(`\naffiliate-rep-import: ${passed} passed`);
