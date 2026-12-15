// The two Affiliate Studio edge functions, executed in Node with a fake
// Supabase and a fake Resend:
//   supabase/functions/affiliate-portal/handler.mjs  (public, token-authorized)
//   supabase/functions/affiliate-invite/handler.mjs  (staff, JWT)
//
// Properties:
//   * the raw link token never reaches the database -- only its SHA-256;
//   * an unknown or expired link is a 404 before any write;
//   * the portal response exposes no internal ids;
//   * acceptance survives a missing mail key, and the mail goes to the address
//     ON FILE, never one in the request;
//   * renewal and email sign-in answer identically whether or not anything was sent;
//   * the staff function asks the database, AS THE CALLER, before any
//     service-role call, and takes the company from the caller, never the body;
//   * a signup link for a creator a search found is RETURNED, never emailed;
//     only someone added by hand or who applied is emailed the invite;
//   * a draft payout is never announced;
//   * the mail module ships byte-identical in both functions.
//
// Mutations (CI runs each and requires a failure):
//   AFFILIATE_EDGE_MUTATION=rawtoken      the portal hands the raw token to the database
//   AFFILIATE_EDGE_MUTATION=bodyaddress   renewal mails an address taken from the request
//   AFFILIATE_EDGE_MUTATION=signinleak    email sign-in answers differently when the address is an affiliate's
//   AFFILIATE_EDGE_MUTATION=switchany     a brand switch mints for the requested id instead of asking the database
//   AFFILIATE_EDGE_MUTATION=mailedmint    a portal link handed to its requester is bound as though it had been mailed
//   AFFILIATE_EDGE_MUTATION=gateorder     the staff function reads with the service role before the gate
//   AFFILIATE_EDGE_MUTATION=bodycompany   the staff function takes the company from the body
//   AFFILIATE_EDGE_MUTATION=anyprogram    the staff function acts on a program the caller was not given
//   AFFILIATE_EDGE_MUTATION=scopefailopen a scope check that errors is treated as permission
//   AFFILIATE_EDGE_MUTATION=prospectmail  a creator a search found is emailed the invite
//   AFFILIATE_EDGE_MUTATION=invitekind    the invite is recorded under another kind
//   AFFILIATE_EDGE_MUTATION=draftnews     a draft payout is announced
//   AFFILIATE_EDGE_MUTATION=byprospectonly a follow-up to a known email tries a second record
//   AFFILIATE_EDGE_MUTATION=anylogo       the portal hands the page any stored logo address
//   AFFILIATE_EDGE_MUTATION=nocodelink    an affiliate link does not carry the affiliate's code
//   AFFILIATE_EDGE_MUTATION=offsitelink   an affiliate link may open a page on another site
//   AFFILIATE_EDGE_MUTATION=oldplatform   an acceptance of an older platform terms version is recorded
//   AFFILIATE_EDGE_MUTATION=anyhostlink   a link to another site is sent through the store with the code
//   AFFILIATE_EDGE_MUTATION=pendingcode   a code still waiting for Shopify is shown to the affiliate
//   AFFILIATE_EDGE_MUTATION=plainmaillink the codes email sends plain links that do not apply the code
//   AFFILIATE_EDGE_MUTATION=linkquery     a store page's own query (variant, search) is dropped from the link
//   AFFILIATE_EDGE_MUTATION=utcday        the codes email picks today's code by the UTC date
//   AFFILIATE_EDGE_MUTATION=noticesweep   anyone (no service key) may sweep every company's live-code notices
//   AFFILIATE_EDGE_MUTATION=noticepaused  a paused rep is mailed that their code is live
//   AFFILIATE_EDGE_MUTATION=probeopen     any key that reaches the probe may sweep, whatever Auth answers
//   AFFILIATE_EDGE_MUTATION=probethrow    a probe that fails lets the sweep through
//   AFFILIATE_EDGE_MUTATION=kickreplay    a replayed code mark kicks the notice again
//   AFFILIATE_EDGE_MUTATION=kickgrant     the kick forwards the connection's own token
//   AFFILIATE_EDGE_MUTATION=handbackmailed a mailed portal link is also returned to the manager
//   AFFILIATE_EDGE_MUTATION=unboundmail   the emailed portal link is minted unbound
//   AFFILIATE_EDGE_MUTATION=noseedable    the feed stops saying which products can be asked for at the seeding price
//   AFFILIATE_EDGE_MUTATION=launchpush    a launch card carries its product list again
//   AFFILIATE_EDGE_MUTATION=photobodyid   a photo is saved on the affiliate the request names, not the link's
//   AFFILIATE_EDGE_MUTATION=photosignup   a signup link (not yet joined) may set a photo
//   AFFILIATE_EDGE_MUTATION=photonotjpeg  any bytes are stored as the rep's photo
//   AFFILIATE_EDGE_MUTATION=photohidden   a removed photo comes back as the one found for the rep
//   AFFILIATE_EDGE_MUTATION=photoshared   every upload overwrites one object, so a racing Remove deletes the new photo
//   AFFILIATE_EDGE_MUTATION=contentpath   the upload is signed for a path the request names, not the database's
//   AFFILIATE_EDGE_MUTATION=contentsignup a signup link (not yet joined) may share content
//   AFFILIATE_EDGE_MUTATION=offersignup   a signup link (not yet joined) may answer an offer
//   AFFILIATE_EDGE_MUTATION=previewwrite  a View-as-rep preview link may change the rep's portal
//   AFFILIATE_EDGE_MUTATION=previewread   a View-as-rep preview link cannot read the rep's portal
//   AFFILIATE_EDGE_MUTATION=nostatusmail  the two-hourly run never sends the code paused / back on / ended email
//   AFFILIATE_EDGE_MUTATION=statusanyone  the status emails go out on a staff or stranger's call
//   AFFILIATE_EDGE_MUTATION=statusnocode  a rep who never had a code is told their code is paused
//   AFFILIATE_EDGE_MUTATION=statusstale   a rep who moved again since the claim is mailed where they briefly were
//   AFFILIATE_EDGE_MUTATION=statusrejoin  a rep who was never told they were paused is told their code is back on
//   AFFILIATE_EDGE_MUTATION=statusnoback  a pause undone before its email leaves the rep marked as told
//   AFFILIATE_EDGE_MUTATION=endedportal   an ended rep is mailed a fresh portal link
//   AFFILIATE_EDGE_MUTATION=copyignored   a company's saved words are never read
//   AFFILIATE_EDGE_MUTATION=copyunescaped a company's words reach the email as markup
//   AFFILIATE_EDGE_MUTATION=copyoffsends  an email turned off in Settings is sent anyway
//   AFFILIATE_EDGE_MUTATION=copyotherprogram another program's words are used
//   AFFILIATE_EDGE_MUTATION=copytestanyone a test email goes to an address in the request
//   AFFILIATE_EDGE_MUTATION=copytestlogged a test email is logged as an affiliate email
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MUT = process.env.AFFILIATE_EDGE_MUTATION || '';
const ROOT = new URL('../../', import.meta.url);

async function load(fn, file) {
  const dir = new URL(`supabase/functions/${fn}/`, ROOT);
  const muts = {
    rawtoken: ['affiliate-portal', "const { data: rows, error: rErr } = await service.rpc('affiliate_portal_resolve', { p_token_hash: hash });", "const { data: rows, error: rErr } = await service.rpc('affiliate_portal_resolve', { p_token_hash: token });"],
    bodyaddress: ['affiliate-portal', "        kind, to: subject.contact_email, subject: `${brand}: your affiliate portal link`, html, text,", "        kind, to: globalThis.__bodyEmail || subject.contact_email, subject: `${brand}: your affiliate portal link`, html, text,"],
    mailedmint: ['affiliate-portal', "  async function mintPortalLink(subject, { mailed = false } = {}) {", "  async function mintPortalLink(subject, { mailed = true } = {}) {"],
    switchany: ['affiliate-portal', "      const { error } = await service.rpc('affiliate_portal_switch_token', {", "      const { error } = await service.rpc('affiliate_issue_access_token', { p_purpose: 'portal', p_company_entity_id: t.company_entity_id, p_program_id: t.program_id, p_affiliate_id: wanted, p_prospect_id: null, p_created_by: null,"],
    seedsignup: ['affiliate-portal', "    if (action === 'seed_request') {\n      if (t.purpose !== 'portal' || !t.affiliate_id) return reply({ error: 'Finish signing up first.' }, 400);", "    if (action === 'seed_request') {"],
    seedtitle: ['affiliate-portal', "        p_token_hash: hash, p_feed_item_id: rawItem, p_title: rawItem ? null : title, p_note: note || null,", "        p_token_hash: hash, p_feed_item_id: rawItem, p_title: title || null, p_note: note || null,"],
    signinleak: ['affiliate-portal', "      for (const subject of (Array.isArray(data) ? data : []).slice(0, 10)) {", "      if (Array.isArray(data) && data.length) return reply({ status: 'sent' });\n      for (const subject of (Array.isArray(data) ? data : []).slice(0, 10)) {"],
    byprospectonly: ['affiliate-invite', "        if (!aff) {\n          const like", "        if (false) {\n          const like"],
    gateorder: ['affiliate-invite', "    const caller = userClientFor(authHeader);\n", "    await service.from('affiliates').select('id');\n    const caller = userClientFor(authHeader);\n"],
    bodycompany: ['affiliate-invite', "    const { data: company, error: gateErr } = await caller.rpc('affiliate_managed_company');", "    let { data: company, error: gateErr } = await caller.rpc('affiliate_managed_company');\n    const peek = await req.clone().json().catch(() => ({})); if (peek.company_entity_id) company = peek.company_entity_id;"],
    // The company is no longer the whole answer: a grant may name ONE program
    // (20261121210000), and a service-role write hides the staff caller from
    // the database trigger.
    anyprogram: ['affiliate-invite', "      if (!programId) return true;", '      return true;\n      // eslint-disable-next-line no-unreachable\n      if (!programId) return true;'],
    scopefailopen: ['affiliate-invite', "      if (error) return error.code === '42883' || /could not find the function|does not exist/i.test(String(error.message || ''));", '      if (error) return true;'],
    prospectmail: ['affiliate-invite', "        if (!INVITE_SOURCES.has(p.source)) {", "        if (false) {"],
    paidtwice: ['affiliate-invite', "      if (!Array.isArray(claim) || !claim.length) return { email: 'already_sent', reason: null };", ''],
    paidnoretry: ['affiliate-invite', "        .update(done ? { paid_notice_done_at: new Date().toISOString() } : { paid_notice_claimed_at: null })", "        .update(done ? { paid_notice_done_at: new Date().toISOString() } : { paid_notice_done_at: new Date().toISOString() })"],
    paidretryall: ['affiliate-invite', "      const done = mail.status === 'sent' || DELIBERATE_SKIPS.has(mail.reason);", "      const done = mail.status === 'sent';"],
    paidstuck: ['affiliate-invite', "        .or(`paid_notice_claimed_at.is.null,paid_notice_claimed_at.lt.${stale}`)", "        .is('paid_notice_claimed_at', null)"],
    // The nightly "you were paid" sweep (audit 2026-12-04): never run, so an
    // automatic payout tells nobody until someone opens Studio; mailing a
    // payout of any age; and mailing an affiliate who has been ended.
    nopaidsweep: ['affiliate-invite', "          try { paid = await deliverPaidNotices(); } catch (e) { console.error('[affiliate-invite] paid notices', e?.message); }\n", ''],
    paidsweepold: ['affiliate-invite', ".eq('status', 'marked_paid').is('paid_notice_done_at', null).gt('marked_paid_at', since)", ".eq('status', 'marked_paid').is('paid_notice_done_at', null)"],
    paidsweepended: ['affiliate-invite', "        if (!a || !['active', 'paused'].includes(a.status)) {\n          await service.from('affiliate_payouts')", "        if (!a) {\n          await service.from('affiliate_payouts')"],
    // Review of #1509: the sweep reads the same oldest fifty every night, so
    // fifty emails that keep failing starve the fifty-first until it is too
    // old to send; and the place in line is never written.
    paidsweepsameorder: ['affiliate-invite', "      .order('paid_notice_tried_at', { ascending: true, nullsFirst: true })\n", ''],
    paidsweepnostamp: ['affiliate-invite', "    if (ids.length) {\n      const { error: triedErr }", "    if (false) {\n      const { error: triedErr }"],
    paidlogignored: ['affiliate-invite', "      if (Array.isArray(prior) && prior.length) {", "      if (false) {"],
    invitekind: ['affiliate-invite', "          kind: 'signup_invite', to: email,", "          kind: 'portal_link', to: email,"],
    nocodelink: ['affiliate-portal', "return `${store}/discount/${encodeURIComponent(code)}?redirect=${encodeURIComponent(`${p}?${q}${h}`)}`;", "return `${store}${p}?${q}`;", 'affiliate-mail.mjs'],
    linkquery: ['affiliate-portal', "  return affiliateLink(store, code, u.pathname || '/', u.search, u.hash);", "  return affiliateLink(store, code, u.pathname || '/');", 'affiliate-mail.mjs'],
    utcday: ['affiliate-invite', "    const today = localDay(now(), tz);", "    const today = now().toISOString().slice(0, 10);"],
    noticesweep: ['affiliate-invite', "      if (!codeId && !isService) return reply({ error: 'Unauthorized' }, 401);\n", ''],
    probeopen: ['affiliate-invite', "(await isServiceToken(authHeader.replace(/^Bearer\\s+/, ''))) === true;", "(await isServiceToken(authHeader.replace(/^Bearer\\s+/, ''))) !== undefined;"],
    probethrow: ['affiliate-invite', "        catch { isService = false; }\n", "        catch { isService = true; }\n"],
    noticepaused: ['affiliate-invite', "        if (!a || a.status !== 'active') {", '        if (!a) {'],
    kickreplay: ['mcp', "      if (r.data && r.data.replayed === false) await kickCodeNotice(code);", '      if (r.data) await kickCodeNotice(code);'],
    kickgrant: ['mcp', "        headers: { apikey: anonKey, Authorization: 'Bearer ' + anonKey, 'Content-Type': 'application/json' },", "        headers: { apikey: anonKey, Authorization: authorization, 'Content-Type': 'application/json' },"],
    offsitelink: ['affiliate-portal', "const p = PATH_RE.test(String(path || '')) && !String(path).startsWith('//') ? path : '/';", "const p = path || '/';", 'affiliate-mail.mjs'],
    anyhostlink: ['affiliate-portal', "  if (u.protocol !== 'https:' || bare(u.hostname) !== bare(new URL(store).hostname)) return null;", "  if (u.protocol !== 'https:') return null;", 'affiliate-mail.mjs'],
    pendingcode: ['affiliate-portal', "data.codes = data.codes.filter((c) => c?.status !== 'pending');", 'data.codes = data.codes;'],
    plainmaillink: ['affiliate-invite', "        let u = current ? storeLinkFor(store, current.code, l.destination_url) : null;", '        let u = null;'],
    oldplatform: ['affiliate-portal', "if (platformVersion !== null && platformVersion !== PLATFORM_TERMS_VERSION) {", 'if (false) {'],
    anylogo: ['affiliate-portal', "return typeof u === 'string' && LOGO_RE.test(u) ? u : null;", "return typeof u === 'string' ? u : null;"],
    draftnews: ['affiliate-invite', "          const words = { approved:", "          const words = { draft: 'is drafted', approved:"],
    handbackmailed: ['affiliate-invite', "            if (mail?.status === 'sent') return reply({ portal_url: null, expires_at: sent.expires_at, email: 'sent', reason: null });", "            if (mail?.status === 'sent') return reply({ portal_url: sent.url, expires_at: sent.expires_at, email: 'sent', reason: null });"],
    photobodyid: ['affiliate-portal', "        .eq('id', t.affiliate_id).eq('company_entity_id', t.company_entity_id).select('id');", "        .eq('id', body.affiliate_id || t.affiliate_id).eq('company_entity_id', t.company_entity_id).select('id');"],
    photosignup: ['affiliate-portal', "      if (t.purpose !== 'portal' || !t.affiliate_id) return reply({ error: 'Finish signing up first.' }, 400);\n      const path", "      if (!t.affiliate_id) return reply({ error: 'Finish signing up first.' }, 400);\n      const path"],
    photonotjpeg: ['affiliate-portal', "if (!bytes || !isJpeg(bytes))", 'if (!bytes)'],
    photoshared: ['affiliate-portal', "const path = `${folder}-${now().getTime()}-${makeToken().slice(0, 8)}.jpg`;", "const path = `${folder}-a.jpg`;"],
    contentpath: ['affiliate-portal', "const path = String(data?.path || '');", "const path = String(body?.path || data?.path || '');"],
    offersignup: ['affiliate-portal', "    if (action === 'content_answer') {\n      if (t.purpose !== 'portal' || !t.affiliate_id) return", "    if (action === 'content_answer') {\n      if (!t.affiliate_id) return"],
    contentsignup: ['affiliate-portal', "    if (action === 'content_start') {\n      if (t.purpose !== 'portal' || !t.affiliate_id) return", "    if (action === 'content_start') {\n      if (!t.affiliate_id) return"],
    photohidden: ['affiliate-portal', "if (error || !a || a.photo_hidden === true) return", 'if (error || !a) return'],
    previewwrite: ['affiliate-portal', "    if (preview && !PREVIEW_READS.has(action)) return reply({ error: 'This is a read-only preview.', code: 'read_only' }, 403);\n", ''],
    previewread: ['affiliate-portal', "    const portalLink = t.purpose === 'portal' || preview;", "    const portalLink = t.purpose === 'portal';"],
    nostatusmail: ['affiliate-invite', "          try { status_notices = await deliverStatusNotices(); } catch (e) { console.error('[affiliate-invite] status notices', e?.message); }\n", ''],
    statusanyone: ['affiliate-invite', "      if (!isService) return reply({ error: 'Unauthorized' }, 401);\n      try {\n        const out = await applyCodeSchedules", "      try {\n        const out = await applyCodeSchedules"],
    statusnocode: ['affiliate-invite', "      if (!what || n.has_code !== true) {", "      if (!what) {"],
    statusstale: ['affiliate-invite', "        if (!a || a.status !== n.now_state) {", "        if (!a) {"],
    statusrejoin: ['affiliate-invite', "        : n.now_state === 'active' && n.was === 'paused' ? 'resumed' : null;", "        : n.now_state === 'active' ? 'resumed' : null;"],
    statusnoback: ['affiliate-invite', "          if (a) {\n            const back = service.from('affiliates').update({ status_notice_state: n.was ?? null })", "          if (false) {\n            const back = service.from('affiliates').update({ status_notice_state: n.was ?? null })"],
    endedportal: ['affiliate-invite', "        if (what !== 'ended' && a.contact_email) {", "        if (a.contact_email) {"],
    // 20261207200000: an application on a program that approves its own.
    noautoapprove: ['affiliate-portal', "      let autoApproved = false;\n      if (data?.prospect_id) {", "      let autoApproved = false;\n      if (false) {"],
    autoapprovesaid: ['affiliate-portal', "            autoApproved = mail?.status === 'sent';", '            autoApproved = true;'],
    autoapprovehard: ['affiliate-portal', "        } catch (err) { console.error('[affiliate-portal] auto approve', err?.message); }", '        } catch (err) { throw err; }'],
    autoapproveany: ['affiliate-portal', "          if (auto?.approved === true && auto?.signup_token) {", '          if (auto?.signup_token) {'],
    nopayoutask: ['affiliate-invite', "          try { payout_detail_asks = await deliverPayoutDetailAsks(); } catch (e) { console.error('[affiliate-invite] payout detail asks', e?.message); }\n", ''],
    payoutaskkind: ['affiliate-invite', "          kind: 'payout_details_request', to: r.contact_email,", "          kind: 'portal_link', to: r.contact_email,"],
    unboundmail: ['affiliate-invite', "            const sent = await mintMailed({ company, program: a.program_id, affiliateId: a.id, mailedTo: a.contact_email, days: PORTAL_LINK_DAYS });", "            const sent = await mint({ company, program: a.program_id, purpose: 'portal', affiliateId: a.id, days: PORTAL_LINK_DAYS, createdBy: actor });"],
    noseedable: ['affiliate-portal', '          seedable: Boolean(i.product_path),\n', ''],
    // The launch card hands its products back to the renderer.
    // 20261215210000: a company's own words.
    copyignored: ['affiliate-invite', "    if (error || !Array.isArray(data) || !data.length) return null;", "    return null;", 'affiliate-mail.mjs'],
    copyunescaped: ['affiliate-invite', ".map((x) => escapeHtml(fillCopy(x, vars))) : base.paragraphs,", ".map((x) => fillCopy(x, vars)) : base.paragraphs,", 'affiliate-mail.mjs'],
    copyoffsends: ['affiliate-invite', "  if (off) return record('skipped', { reason: 'turned off in Settings' });\n", '', 'affiliate-mail.mjs'],
    copyotherprogram: ['affiliate-invite', "    const pr = programId ? data.find((r) => r.program_id === programId) || null : null;", "    const pr = data.find((r) => r.program_id) || null;", 'affiliate-mail.mjs'],
    copytestanyone: ['affiliate-invite', "to: who?.user?.email || null,", "to: body.to || who?.user?.email || null,"],
    copytestlogged: ['affiliate-invite', "        const sent = await sendTestMail({ service, resendKey, fetchImpl }, { companyId: company, programId, to: who?.user?.email || null,\n          subject: out.subject, html: out.html, text: out.text });", "        const sent = await sendAffiliateMail({ service, resendKey, fetchImpl }, { companyId: company, programId, kind: 'earnings', to: who?.user?.email || null,\n          subject: out.subject, html: out.html, text: out.text });"],
    launchpush: ['affiliate-portal', "...(i.kind === 'launch' ? { claimed: i.claimed === true } : {}),", "...(i.kind === 'launch' ? { claimed: i.claimed === true, push: i.push } : {}),"],
  };
  const m = muts[MUT];
  if (!MUT || !m || m[0] !== fn) return import(new URL(file, dir));
  const tmp = await mkdtemp(join(tmpdir(), `${fn}-`));
  await cp(dir, tmp, { recursive: true });
  const path = join(tmp, m[3] || file);
  let code = await readFile(path, 'utf8');
  // A handler mutation must not trip its pattern check when a test loads
  // another file of the same function (affiliate-mail.mjs) on its own.
  if (!m[3] && file !== 'handler.mjs' && !code.includes(m[1])) return import(new URL(file, dir));
  assert.ok(code.includes(m[1]), `mutation ${MUT}: pattern not found`);
  await writeFile(path, code.split(m[1]).join(m[2]));
  return import(pathToFileURL(join(tmp, file)).href);
}
if (MUT && !['seedsignup', 'seedtitle', 'byprospectonly', 'rawtoken', 'bodyaddress', 'gateorder', 'bodycompany', 'prospectmail', 'invitekind', 'paidtwice', 'paidnoretry', 'paidretryall', 'paidstuck', 'paidlogignored', 'nopaidsweep', 'paidsweepold', 'paidsweepended', 'draftnews', 'anylogo', 'nocodelink', 'offsitelink', 'oldplatform', 'anyhostlink', 'pendingcode', 'plainmaillink', 'linkquery', 'utcday', 'signinleak', 'switchany', 'mailedmint', 'handbackmailed', 'unboundmail', 'noticesweep', 'noticepaused', 'probeopen', 'probethrow', 'kickreplay', 'kickgrant', 'photobodyid', 'photosignup', 'photonotjpeg', 'photohidden', 'photoshared', 'contentpath', 'contentsignup', 'offersignup', 'anyprogram', 'scopefailopen', 'previewwrite', 'previewread', 'nostatusmail', 'statusanyone', 'statusnocode', 'statusstale', 'statusrejoin', 'statusnoback', 'endedportal', 'noautoapprove', 'autoapprovesaid', 'autoapprovehard', 'autoapproveany', 'nopayoutask', 'payoutaskkind', 'noseedable', 'launchpush', 'copyignored', 'copyunescaped', 'copyoffsends', 'copyotherprogram', 'copytestanyone', 'copytestlogged'].includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const { createPortalHandler, affiliateLink, PLATFORM_TERMS_VERSION } = await load('affiliate-portal', 'handler.mjs');
const { createInviteHandler } = await load('affiliate-invite', 'handler.mjs');
const { sha256hex, renderMail: renderMailP, brandMail: brandMailP, sendAffiliateMail: sendAffiliateMailP } = await import(new URL('supabase/functions/affiliate-portal/affiliate-mail.mjs', ROOT));

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e); process.exit(1); }
}

const CO = '3f000000-0000-4000-8000-000000000001';
const PROG = '3f000000-0000-4000-8000-000000000002';
const AFF = '3f000000-0000-4000-8000-000000000003';
const PROSPECT = '3f000000-0000-4000-8000-000000000004';
const PAYOUT = '3f000000-0000-4000-8000-000000000005';
const TOKEN = 'T'.repeat(43);
const AFF2 = '3f000000-0000-4000-8000-000000000004';

// ── Fakes ─────────────────────────────────────────────────────────────────
function fakeService({ rpc = {}, tables = {} } = {}) {
  const log = [];
  const svc = {
    log,
    rpc: async (name, args) => {
      log.push({ kind: 'rpc', name, args });
      const h = rpc[name];
      if (typeof h === 'function') return h(args);
      return h ?? { data: null, error: null };
    },
    from: (table) => {
      const filters = {};
      let op = 'select'; let payload = null;
      const b = {
        select() { return b; }, limit(n) { filters.__limit = n; return b; }, order(k, o) { (filters.__order ||= []).push([k, o || {}]); return b; }, gt(k, v) { filters[`${k}__gt`] = v; return b; }, is(k, v) { filters[k] = { is: v }; return b; }, or(x) { filters.__or = x; return b; }, eq(k, v) { filters[k] = v; return b; }, ilike(k, v) { filters[k] = { ilike: v }; return b; }, in(k, v) { filters[`${k}__in`] = v; return b; },
        insert(p) { op = 'insert'; payload = p; return b; }, upsert(p) { op = 'upsert'; payload = p; return b; }, update(p) { op = 'update'; payload = p; return b; },
        maybeSingle() { return b; }, single() { return b; },
        then(res) {
          log.push({ kind: 'table', table, op, filters: { ...filters }, payload });
          const t = tables[table];
          const data = typeof t === 'function' ? t({ op, filters, payload }) : (op === 'select' ? t ?? null : (op === 'insert' ? { id: `${table}-new`, status: 'invited' } : null));
          res(data?.__error ? { data: null, error: data.__error } : { data, error: null });
        },
      };
      return b;
    },
    auth: { getUser: async () => ({ data: { user: { id: 'staff-user' } }, error: null }) },
    uploads: [], removed: [],
    storage: { from: (bucket) => ({
      upload: async (path, bytes, opts) => { svc.uploads.push({ bucket, path, bytes, opts }); return { error: null }; },
      remove: async (paths) => { svc.removed.push(...paths.map((p) => `${bucket}/${p}`)); return { error: null }; },
      getPublicUrl: (path) => ({ data: { publicUrl: `https://ref.supabase.co/storage/v1/object/public/${bucket}/${path}` } }),
      createSignedUploadUrl: async (path) => { svc.signed.push({ bucket, path }); return { data: { signedUrl: `https://ref.supabase.co/storage/v1/object/upload/sign/${bucket}/${path}?token=t` }, error: null }; },
    }) },
    signed: [],
  };
  return svc;
}
function fakeResend() {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, body: JSON.parse(init.body), headers: init.headers }); return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 }); };
  return { sent, fetchImpl };
}
const post = (body, headers = {}) => new Request('https://fn.test', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

const resolvedRow = (over = {}) => ({
  token_id: 'tok', purpose: 'signup', company_entity_id: CO, company_title: 'Brand A', program_id: PROG,
  program_name: 'Creators', program_status: 'active', terms_markdown: 'Be nice.', terms_version: 2,
  commission_kind: 'percent_of_net', commission_percent: 10, commission_fixed_cents: null, currency: 'USD',
  affiliate_id: AFF, prospect_id: null, affiliate_status: 'invited', affiliate_display_name: 'Pat',
  affiliate_contact_email: 'pat@onfile.invalid', terms_version_accepted: null, terms_accepted_at: null,
  expires_at: '2026-12-01T00:00:00Z', ...over,
});
const noSuppression = { affiliate_outreach_can_contact: { data: true, error: null } };

// ── affiliate-portal ──────────────────────────────────────────────────────
await test('portal: bad method, oversize body and malformed tokens are refused before the database', async () => {
  const svc = fakeService();
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' });
  assert.equal((await h(new Request('https://fn.test', { method: 'GET' }))).status, 405);
  assert.equal((await h(post({ action: 'resolve', token: 'x'.repeat(20000) }))).status, 413);
  assert.equal((await h(post({ action: 'resolve', token: 'short' }))).status, 400);
  assert.equal(svc.log.length, 0);
});

await test('portal: the database only ever sees the token\'s hash', async () => {
  const svc = fakeService({ rpc: { affiliate_portal_resolve: { data: [resolvedRow()], error: null } } });
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' });
  const res = await h(post({ action: 'resolve', token: TOKEN }));
  assert.equal(res.status, 200);
  const hash = await sha256hex(TOKEN);
  assert.ok(svc.log.some((c) => c.args?.p_token_hash === hash));
  assert.ok(!JSON.stringify(svc.log).includes(TOKEN), 'the raw token reached the database');
});

await test('portal: a View-as-rep preview reads the rep\'s portal and changes nothing', async () => {
  const svc = fakeService({ rpc: {
    affiliate_portal_resolve: { data: [resolvedRow({ purpose: 'preview', affiliate_status: 'active', terms_accepted_at: '2026-11-01T00:00:00Z' })], error: null },
    affiliate_portal_statement: { data: { currency: 'USD', totals: { earned_cents: 500 }, codes: [], links: [] }, error: null },
    affiliate_portal_seeds: { data: { offer: { enabled: false }, claims: [] }, error: null },
    affiliate_portal_content: { data: { items: [] }, error: null },
    affiliate_portal_orders: { data: { orders: [], total: 0 }, error: null },
  } });
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' });
  const r = await (await h(post({ action: 'resolve', token: TOKEN }))).json();
  assert.equal(r.preview, true, 'the page is told it is a preview');
  for (const action of ['statement', 'seeds', 'content', 'orders']) {
    const res = await h(post({ action, token: TOKEN }));
    assert.equal(res.status, 200, `${action} reads for a preview`);
  }
  assert.ok(svc.log.some((c) => c.name === 'affiliate_portal_statement'), 'the statement is the rep\'s own');
  assert.deepEqual((await (await h(post({ action: 'brands', token: TOKEN }))).json()).brands, [], 'a preview never lists the rep\'s other brands');
  const before = svc.log.length;
  for (const body of [{ action: 'photo', remove: true }, { action: 'payout_email', email: 'x@y.invalid' }, { action: 'claim', item_id: AFF2 },
    { action: 'seed_request', item_id: AFF2 }, { action: 'content_start', kind: 'link', link_url: 'https://x.invalid/p' }, { action: 'content_finish', id: AFF2 },
    { action: 'content_answer', id: AFF2, accept: true, offer_cents: 100 },
    { action: 'switch', affiliate_id: AFF2 }, { action: 'accept', signed_name: 'Pat', terms_version: 2 }]) {
    const res = await h(post({ ...body, token: TOKEN }));
    assert.equal(res.status, 403, `${body.action} is refused for a preview`);
    assert.equal((await res.json()).code, 'read_only');
  }
  const after = svc.log.slice(before).filter((c) => !(c.kind === 'rpc' && ['affiliate_portal_resolve', 'affiliate_portal_touch_token'].includes(c.name)));
  assert.deepEqual(after, [], 'nothing past the link check runs for a refused change');
});

await test('portal: an unknown or expired link is a 404 and nothing is written', async () => {
  const svc = fakeService({ rpc: { affiliate_portal_resolve: { data: [], error: null } } });
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' });
  const res = await h(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2 }));
  assert.equal(res.status, 404);
  assert.ok(!svc.log.some((c) => c.name === 'affiliate_portal_accept_terms' || c.op === 'insert'));
});

await test('portal: resolve carries the company logo, only when it is one in the logo bucket', async () => {
  const good = `https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/company-logos/${CO}/logo-1762758000000.png`;
  const mk = (logo) => fakeService({ rpc: { affiliate_portal_resolve: { data: [resolvedRow()], error: null } },
    tables: { company_settings: logo === undefined ? null : { logo_url: logo } } });
  const resolve = async (svc) => (await (await createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' })(post({ action: 'resolve', token: TOKEN }))).json());
  const svc = mk(good);
  assert.equal((await resolve(svc)).brand_logo, good);
  assert.ok(svc.log.some((c) => c.table === 'company_settings' && c.filters.company_entity_id === CO), 'read for the link\'s own company');
  assert.equal((await resolve(mk(undefined))).brand_logo, null, 'no logo: the page shows the initial');
  assert.equal((await resolve(mk('https://evil.test/pixel.png'))).brand_logo, null, 'an address outside the logo bucket is never handed to the page');
});

await test('portal: the feed gives each shared item a link on the brand\'s store that applies the affiliate\'s code', async () => {
  const svc = fakeService({ rpc: {
    affiliate_portal_resolve: { data: [resolvedRow({ purpose: 'portal' })], error: null },
    affiliate_portal_statement: { data: { currency: 'USD', totals: {},
      codes: [{ code: 'PAT 10', status: 'active' }, { code: 'WAITING', status: 'pending' }],
      links: [{ destination_url: 'https://www.shop.brand.test/collections/caps', status: 'active' },
        { destination_url: 'https://blog.test/review', status: 'active' }] }, error: null },
    affiliate_portal_feed: { data: { store_url: 'https://shop.brand.test', codes: ['PAT 10'], items: [
      { kind: 'product', title: 'Hat', product_path: '/products/hat', image_url: 'https://cdn.test/h.png' },
      { kind: 'ad', title: 'Spring', note: 'Say spring', product_path: '//evil.test/x', image_url: 'javascript:x' },
      { kind: 'launch', title: 'Drop', event_on: '2026-11-20', product_path: null,
        push: [{ id: AFF2, title: 'Drop tee', product_path: '/products/drop-tee' }] }] }, error: null },
  } });
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' });
  const out = await (await h(post({ action: 'statement', token: TOKEN }))).json();
  // A launch carries NO product list (Blake, 2026-12-11): its attached
  // products are a plan, so the rep had names they could neither open nor ask
  // for. Everything actionable is a shared product in the feed. The payload
  // must not carry them either, or a renderer puts the list straight back.
  const drop = out.feed.items.find((i) => i.title === 'Drop');
  assert.ok(!('push' in drop), 'a launch hands over no product list');
  assert.equal(drop.claimed, false, 'a launch still says whether the rep is on it');
  const hat = out.feed.items.find((i) => i.title === 'Hat');
  // Whether the seeding price may be offered at all: a seed code is restricted
  // to ONE product, so a row with no store path is refused by the database and
  // the portal must not draw a button that can only come back as an error.
  assert.equal(hat.seedable, true, 'a shared product with a store path can be asked for');
  assert.equal(out.feed.items.find((i) => i.title === 'Drop').seedable, false, 'a launch card is not a product');
  const u = new URL(hat.link);
  assert.equal(u.origin, 'https://shop.brand.test');
  assert.equal(u.pathname, '/discount/PAT%2010', 'the code is applied at checkout');
  const r = new URL(u.searchParams.get('redirect'), 'https://shop.brand.test');
  assert.equal(r.pathname, '/products/hat');
  assert.equal(r.searchParams.get('utm_source'), 'affiliate');
  assert.equal(r.searchParams.get('utm_campaign'), 'PAT 10');
  const ad = out.feed.items.find((i) => i.title === 'Spring');
  assert.equal(new URL(ad.link).searchParams.get('redirect').split('?')[0], '/', 'a path that leaves the store becomes the home page');
  assert.equal(ad.image_url, null, 'only https images');
  assert.equal(out.feed.items.find((i) => i.title === 'Drop').link, null, 'nothing to link: no link');
  assert.ok(out.feed.store_link.startsWith('https://shop.brand.test/discount/PAT%2010?redirect=%2F%3F'));
  assert.deepEqual(out.statement.codes.map((c) => c.code), ['PAT 10'], 'a code waiting for Shopify is not shown');
  const [caps, blog] = out.statement.links;
  assert.equal(new URL(caps.link).pathname, '/discount/PAT%2010', 'a link to a store page applies the code');
  assert.equal(new URL(new URL(caps.link).searchParams.get('redirect'), 'https://x.test').pathname, '/collections/caps');
  assert.equal(blog.link, null, 'a page on another site is never sent through the store');
  assert.ok(!('store' in out.feed), 'the feed answer carries links, not internals');
  assert.equal(affiliateLink('https://shop.brand.test', null, '/x'), null, 'no code yet: no link');
  assert.equal(affiliateLink('http://shop.brand.test', 'A', '/x'), null, 'only an https store');
  const noFeed = fakeService({ rpc: { affiliate_portal_resolve: { data: [resolvedRow({ purpose: 'portal' })], error: null },
    affiliate_portal_statement: { data: {}, error: null }, affiliate_portal_feed: { data: null, error: { message: 'missing', code: '42883' } } } });
  const o2 = await (await createPortalHandler({ service: noFeed, siteUrl: 'https://app.test', resendKey: '' })(post({ action: 'statement', token: TOKEN }))).json();
  assert.equal(o2.feed, null, 'before the migration, the statement still works with no feed');
});

await test('portal: resolve exposes no internal ids', async () => {
  const svc = fakeService({ rpc: { affiliate_portal_resolve: { data: [resolvedRow()], error: null } } });
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' });
  const body = await (await h(post({ action: 'resolve', token: TOKEN }))).json();
  const text = JSON.stringify(body);
  for (const id of [CO, PROG, AFF, 'tok']) assert.ok(!text.includes(id), `${id} leaked`);
  assert.equal(body.program.terms_version, 2);
  assert.equal(body.brand, 'Brand A');
});

await test('portal: acceptance mails the address on file and mints a portal link', async () => {
  const mail = fakeResend();
  const svc = fakeService({ rpc: { ...noSuppression,
    affiliate_portal_resolve: { data: [resolvedRow()], error: null },
    affiliate_portal_accept_terms: { data: { status: 'active', terms_version: 2 }, error: null },
    affiliate_issue_access_token: { data: 'new-token-id', error: null },
    resolve_notification_sender: { data: [{ from_header: 'Brand A - SILO <notifications@get-silo.com>', reply_to: 'ops@brand.invalid' }], error: null } } });
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl, makeToken: () => 'P'.repeat(43) });
  const res = await h(post({ action: 'accept', token: TOKEN, signed_name: 'Pat Q', terms_version: 2, email: 'attacker@evil.invalid' }, { 'x-forwarded-for': '203.0.113.9' }));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.status, 'active');
  assert.match(body.portal_url, /^https:\/\/app\.test\/v2\/affiliates\/portal\.html\?t=P+$/);
  assert.equal(body.confirmation_email, 'sent');
  assert.deepEqual(mail.sent[0].body.to, ['pat@onfile.invalid']);
  assert.equal(mail.sent[0].body.from, 'Brand A <notifications@get-silo.com>', 'affiliates see the brand, not SILO');
  const acc = svc.log.find((c) => c.name === 'affiliate_portal_accept_terms').args;
  assert.equal(acc.p_terms_version, 2);
  assert.equal(acc.p_acceptance.ip, '203.0.113.9');
  assert.equal(acc.p_acceptance.terms_sha256, await sha256hex('Be nice.'));
  const issued = svc.log.find((c) => c.name === 'affiliate_issue_access_token').args;
  assert.equal(issued.p_purpose, 'portal');
  assert.equal(issued.p_token_hash, await sha256hex('P'.repeat(43)));
  const recorded = svc.log.find((c) => c.table === 'affiliate_notifications');
  assert.equal(recorded.payload.status, 'sent');
  assert.equal(recorded.payload.kind, 'signup_confirmation');
});

await test('portal: the agreement PDF is linked on the sign-up page and its hash is recorded with the signature (20261119010000)', async () => {
  const SHA = 'a'.repeat(64);
  const file = { terms_file_path: `${PROG}/${SHA}.pdf`, terms_file_name: 'Agreement.pdf', terms_file_sha256: SHA };
  const mk = (programs, signed = { data: { signedUrl: 'https://ref.supabase.co/storage/v1/object/sign/affiliate-terms/x?token=t' }, error: null }) => {
    const svc = fakeService({ rpc: { ...noSuppression,
      affiliate_portal_resolve: { data: [resolvedRow()], error: null },
      affiliate_portal_accept_terms: { data: { status: 'active', terms_version: 2 }, error: null },
      affiliate_issue_access_token: { data: 'new-token-id', error: null } },
      tables: { affiliate_programs: programs } });
    const base = svc.storage.from;
    svc.storage.from = (bucket) => ({ ...base(bucket), createSignedUrl: async (path, ttl) => { svc.signed.push({ bucket, path, ttl }); return signed; } });
    return [svc, createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '', makeToken: () => 'P'.repeat(43) })];
  };
  let [svc, h] = mk(file);
  let body = await (await h(post({ action: 'resolve', token: TOKEN }))).json();
  assert.deepEqual(body.program.terms_file, { name: 'Agreement.pdf', url: 'https://ref.supabase.co/storage/v1/object/sign/affiliate-terms/x?token=t' });
  assert.deepEqual(svc.signed[0], { bucket: 'affiliate-terms', path: `${PROG}/${SHA}.pdf`, ttl: 3600 }, 'a short-lived link to that program\'s own file');
  await h(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2 }));
  assert.equal(svc.log.find((c) => c.name === 'affiliate_portal_accept_terms').args.p_acceptance.terms_file_sha256, SHA, 'the signature names the file it was made against');
  // No file: nothing linked, and the record says so (null).
  [svc, h] = mk({ terms_file_path: null, terms_file_name: null, terms_file_sha256: null });
  body = await (await h(post({ action: 'resolve', token: TOKEN }))).json();
  assert.equal(body.program.terms_file, null);
  await h(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2 }));
  assert.equal(svc.log.find((c) => c.name === 'affiliate_portal_accept_terms').args.p_acceptance.terms_file_sha256, null);
  // A link that could not be made: the page gets no url (and will not take a signature).
  [svc, h] = mk(file, { data: null, error: { message: 'boom' } });
  body = await (await h(post({ action: 'resolve', token: TOKEN }))).json();
  assert.deepEqual(body.program.terms_file, { name: 'Agreement.pdf', url: null });
  // Before the migration (no columns): no file, signing still works.
  [svc, h] = mk({ __error: { code: '42703', message: 'column does not exist' } });
  body = await (await h(post({ action: 'resolve', token: TOKEN }))).json();
  assert.equal(body.program.terms_file, null);
  assert.equal((await h(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2 }))).status, 200);
  // A stored path that is not this program's own file is never signed, and
  // no signature is taken against it (review on #1326).
  for (const bad of [{ ...file, terms_file_path: `other-program/${SHA}.pdf` }, { ...file, terms_file_sha256: null }]) {
    [svc, h] = mk(bad);
    body = await (await h(post({ action: 'resolve', token: TOKEN }))).json();
    assert.deepEqual(body.program.terms_file, { name: null, url: null });
    assert.equal(svc.signed.length, 0, 'nothing was signed');
    assert.equal((await h(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2 }))).status, 503);
  }
  // Any other read error: no signature is recorded without knowing the file.
  [svc, h] = mk({ __error: { code: '57014', message: 'timeout' } });
  assert.equal((await h(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2 }))).status, 503);
  assert.ok(!svc.log.some((c) => c.name === 'affiliate_portal_accept_terms'), 'and nothing was accepted');
});

await test('portal: the PayPal email given at signup is saved for that affiliate; a bad one refuses before anything is saved', async () => {
  const mk = () => fakeService({ rpc: { ...noSuppression,
    affiliate_portal_resolve: { data: [resolvedRow()], error: null },
    affiliate_portal_accept_terms: { data: { status: 'active', terms_version: 2 }, error: null },
    affiliate_issue_access_token: { data: 'id', error: null } } });
  let svc = mk();
  let body = await (await createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' })(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2, payout_email: ' Pat@Pay.Invalid ' }))).json();
  assert.equal(body.payout_email_saved, true);
  const up = svc.log.find((c) => c.table === 'affiliate_payout_accounts');
  assert.equal(up.payload.payout_email, 'pat@pay.invalid');
  assert.equal(up.payload.provider, 'paypal');
  assert.ok(up.payload.affiliate_id && up.payload.company_entity_id, 'the token\'s own affiliate and company, never the body\'s');
  svc = mk();
  const res = await createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' })(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2, payout_email: 'not-an-email' }));
  assert.equal(res.status, 400);
  assert.ok(!svc.log.some((c) => c.name === 'affiliate_portal_accept_terms'), 'not accepted with a bad address');
});

await test('portal: no mail key still activates, and the skip is recorded', async () => {
  const svc = fakeService({ rpc: { ...noSuppression,
    affiliate_portal_resolve: { data: [resolvedRow()], error: null },
    affiliate_portal_accept_terms: { data: { status: 'active', terms_version: 2 }, error: null },
    affiliate_issue_access_token: { data: 'id', error: null } } });
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' });
  const body = await (await h(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2 }))).json();
  assert.equal(body.status, 'active');
  assert.equal(body.confirmation_email, 'skipped');
  assert.match(svc.log.find((c) => c.table === 'affiliate_notifications').payload.reason, /RESEND_API_KEY/);
});

await test('portal: the platform terms version is recorded, an older one is refused, and the page and function agree on it', async () => {
  const mk = () => fakeService({ rpc: { ...noSuppression,
    affiliate_portal_resolve: { data: [resolvedRow()], error: null },
    affiliate_portal_accept_terms: { data: { status: 'active', terms_version: 2 }, error: null },
    affiliate_issue_access_token: { data: 'id', error: null } } });
  const ok = mk();
  await createPortalHandler({ service: ok, siteUrl: 'https://app.test', resendKey: '' })(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2, platform_terms_version: PLATFORM_TERMS_VERSION }));
  assert.equal(ok.log.find((c) => c.name === 'affiliate_portal_accept_terms').args.p_acceptance.platform_terms_version, PLATFORM_TERMS_VERSION);
  const old = mk();
  const res = await createPortalHandler({ service: old, siteUrl: 'https://app.test', resendKey: '' })(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 2, platform_terms_version: PLATFORM_TERMS_VERSION - 1 }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'terms_changed');
  assert.ok(!old.log.some((c) => c.name === 'affiliate_portal_accept_terms'), 'nothing is accepted');
  const page = await readFile(new URL('legal/affiliate-terms.html', ROOT), 'utf8');
  assert.equal(Number(/name="silo-affiliate-platform-terms-version" content="(\d+)"/.exec(page)?.[1]), PLATFORM_TERMS_VERSION, 'the terms page carries the version the function records');
  const join = await readFile(new URL('v2/affiliates/join.html', ROOT), 'utf8');
  assert.equal(Number(/const PLATFORM_TERMS_VERSION = (\d+);/.exec(join)?.[1]), PLATFORM_TERMS_VERSION, 'the join page sends the same version');
});

await test('portal: changed terms are a 409 the page can act on', async () => {
  const svc = fakeService({ rpc: {
    affiliate_portal_resolve: { data: [resolvedRow()], error: null },
    affiliate_portal_accept_terms: { data: null, error: { code: '40001', message: 'affiliate_portal_accept_terms: these terms have been updated (version 1 is now 2). Reload and read them again.' } } } });
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' });
  const res = await h(post({ action: 'accept', token: TOKEN, signed_name: 'Pat', terms_version: 1 }));
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.code, 'terms_changed');
  assert.ok(!body.error.startsWith('affiliate_portal'), 'internal function names are stripped');
});

await test('portal: a portal link cannot accept, and a signup link cannot read a statement', async () => {
  const svc = fakeService({ rpc: { affiliate_portal_resolve: { data: [resolvedRow({ purpose: 'portal' })], error: null } } });
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' });
  assert.equal((await h(post({ action: 'accept', token: TOKEN, signed_name: 'P', terms_version: 2 }))).status, 400);
  const svc2 = fakeService({ rpc: { affiliate_portal_resolve: { data: [resolvedRow()], error: null } } });
  const h2 = createPortalHandler({ service: svc2, siteUrl: 'https://app.test', resendKey: '' });
  assert.equal((await h2(post({ action: 'statement', token: TOKEN }))).status, 400);
});

await test('portal: renewal answers the same either way, and mails only the address on file', async () => {
  const mail = fakeResend();
  const none = fakeService({ rpc: { affiliate_portal_renew_subject: { data: [], error: null } } });
  const known = fakeService({ rpc: { ...noSuppression,
    affiliate_portal_renew_subject: { data: [{ company_entity_id: CO, program_id: PROG, affiliate_id: AFF, contact_email: 'pat@onfile.invalid', display_name: 'Pat', affiliate_status: 'active' }], error: null },
    affiliate_portal_issue_mailed_token: { data: 'id', error: null },
    affiliate_issue_access_token: { data: 'id', error: null } }, tables: { entities: { title: 'Brand A' } } });
  globalThis.__bodyEmail = 'attacker@evil.invalid';
  const a = await (await createPortalHandler({ service: none, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl })(post({ action: 'renew', token: TOKEN, email: 'attacker@evil.invalid' }))).json();
  const b = await (await createPortalHandler({ service: known, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl })(post({ action: 'renew', token: TOKEN, email: 'attacker@evil.invalid' }))).json();
  assert.deepEqual(a, b);
  assert.equal(mail.sent.length, 1);
  assert.deepEqual(mail.sent[0].body.to, ['pat@onfile.invalid']);
  delete globalThis.__bodyEmail;
});

await test('portal: the brand menu lists only this address\'s records, and a switch mints a token for one of them', async () => {
  const sibling = (id, co, title, current) => ({ affiliate_id: id, company_entity_id: co, program_id: PROG,
    company_title: title, program_name: 'Creators', display_name: 'Pat', is_current: current });
  const rows = [sibling(AFF, CO, 'Brand A', true), sibling(AFF2, 'co-2', 'Brand B', false)];
  const svc = (over = {}) => fakeService({ rpc: {
    affiliate_portal_resolve: { data: [resolvedRow({ purpose: 'portal' })], error: null },
    affiliate_portal_touch_token: { data: null, error: null },
    affiliate_portal_brands: { data: rows, error: null },
    affiliate_portal_switch_token: { data: 'new-id', error: null },
    ...over } });
  const mk = (service) => createPortalHandler({ service, siteUrl: 'https://app.test', resendKey: 're_x' });

  const menu = await (await mk(svc())(post({ action: 'brands', token: TOKEN }))).json();
  assert.deepEqual(menu.brands.map((b) => [b.brand, b.is_current]), [['Brand A', true], ['Brand B', false]]);
  // Names for a menu: no company id, program id or address reaches the page.
  assert.deepEqual(Object.keys(menu.brands[0]).sort(), ['affiliate_id', 'brand', 'brand_logo', 'is_current', 'program']);
  assert.equal(JSON.stringify(menu).includes('@'), false);

  // A SIGNUP link cannot switch: there is no session to switch out of, and it
  // is refused here before the database is asked at all.
  const signup = fakeService({ rpc: { affiliate_portal_resolve: { data: [resolvedRow()], error: null },
    affiliate_portal_touch_token: { data: null, error: null } } });
  assert.deepEqual(await (await mk(signup)(post({ action: 'brands', token: TOKEN }))).json(), { brands: [] });

  const mail = fakeResend();
  const ok = svc();
  const got = await (await mk(ok)(post({ action: 'switch', token: TOKEN, affiliate_id: AFF2 }))).json();
  assert.match(got.token, /^[A-Za-z0-9_-]{32,128}$/);
  assert.notEqual(got.token, TOKEN);
  // A switch is a session, not a letter: nothing is mailed.
  assert.equal(mail.sent.length, 0);
  // The database decides which record may be moved to, and sees only hashes.
  const sw = ok.log.find((l) => l.name === 'affiliate_portal_switch_token').args;
  assert.equal(sw.p_affiliate_id, AFF2);
  assert.equal(sw.p_token_hash.length, 64);
  assert.equal(sw.p_new_token_hash.length, 64);
  assert.equal(sw.p_new_token_hash, await sha256hex(got.token), 'the database is given the hash, never the token');
  assert.equal(ok.log.some((l) => l.name === 'affiliate_issue_access_token'), false, 'the switch mints through the bound path only');

  assert.equal((await mk(svc())(post({ action: 'switch', token: TOKEN, affiliate_id: 'not-a-uuid' }))).status, 400);

  // Every refusal the database can raise -- not a sibling, the rep's own
  // record, a token that was never mailed, one whose affiliate's address has
  // since been changed -- comes back identically, so the menu stays the only
  // way to learn what exists on an address.
  const refused = svc({ affiliate_portal_switch_token: { data: null, error: { code: '42501', message: 'affiliate_portal_switch_token: that brand is not on this account' } } });
  const no = await mk(refused)(post({ action: 'switch', token: TOKEN, affiliate_id: AFF2 }));
  assert.equal(no.status, 403);
  assert.equal((await no.json()).error, 'that brand is not on this account');

  // A portal token the database does not treat as mailbox proof -- a staff
  // link (affiliate-invite portal_link) or the one signup acceptance returns,
  // both held by their requester -- gets no siblings back either.
  const staff = svc({ affiliate_portal_brands: { data: [], error: null } });
  assert.deepEqual(await (await mk(staff)(post({ action: 'brands', token: TOKEN }))).json(), { brands: [] });
});

await test('portal: only the links that go to the address on file are bound to it', async () => {
  const mail = fakeResend();
  const svc = fakeService({ rpc: { ...noSuppression,
    affiliate_portal_signin_subjects: { data: [{ company_entity_id: CO, program_id: PROG, affiliate_id: AFF, contact_email: 'pat@onfile.invalid', display_name: 'Pat', needs_signup: false }], error: null },
    affiliate_portal_issue_mailed_token: { data: 'id', error: null },
    affiliate_portal_issue_mailed_token: { data: 'id', error: null },
    affiliate_issue_access_token: { data: 'id', error: null } },
    tables: { entities: { title: 'Brand A' } } });
  await createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl })(post({ action: 'signin', email: 'pat@onfile.invalid' }));
  // Sign-in mails the link and returns nothing, so it is mailbox proof.
  const minted = svc.log.filter((l) => l.name === 'affiliate_portal_issue_mailed_token');
  assert.equal(minted.length, 1);
  assert.equal(svc.log.filter((l) => l.name === 'affiliate_issue_access_token').length, 0);
  // Bound to the address the mail actually goes to, which is the one ON FILE.
  assert.equal(minted[0].args.p_mailed_to, 'pat@onfile.invalid');

  // Signup acceptance hands the portal URL back to whoever finished the
  // signup link -- a manager can hold one -- so it is NOT.
  const acc = fakeService({ rpc: { ...noSuppression,
    affiliate_portal_resolve: { data: [resolvedRow({ purpose: 'signup', affiliate_status: 'pending_terms' })], error: null },
    affiliate_portal_touch_token: { data: null, error: null },
    affiliate_portal_accept_terms: { data: { status: 'active', terms_version: 2 }, error: null },
    affiliate_portal_issue_mailed_token: { data: 'id', error: null },
    affiliate_issue_access_token: { data: 'id', error: null } },
    tables: { entities: { title: 'Brand A' } } });
  const r = await (await createPortalHandler({ service: acc, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: fakeResend().fetchImpl })(
    post({ action: 'accept', token: TOKEN, signed_name: 'Pat Coach', terms_version: 2, platform_terms_version: 1 }))).json();
  assert.ok(r.portal_url, 'acceptance still returns the portal link');
  assert.equal(acc.log.filter((l) => l.name === 'affiliate_portal_issue_mailed_token').length, 0);
  assert.equal(acc.log.filter((l) => l.name === 'affiliate_issue_access_token').length, 1);
});

await test('portal: email sign-in answers the same either way, mails each record on file, needs no token', async () => {
  const mail = fakeResend();
  const subj = (id, co) => ({ company_entity_id: co, program_id: PROG, affiliate_id: id, contact_email: 'Pat@OnFile.invalid', display_name: 'Pat', needs_signup: false });
  const none = fakeService({ rpc: { affiliate_portal_signin_subjects: { data: [], error: null } } });
  const known = fakeService({ rpc: { ...noSuppression,
    affiliate_portal_signin_subjects: (args) => ({ data: args.p_email === 'pat@onfile.invalid' ? [subj(AFF, CO), subj('aff-2', 'co-2')] : [], error: null }),
    affiliate_issue_access_token: { data: 'id', error: null } }, tables: { entities: { title: 'Brand A' } } });
  const a = await (await createPortalHandler({ service: none, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl })(post({ action: 'signin', email: 'pat@onfile.invalid' }))).json();
  const b = await (await createPortalHandler({ service: known, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl })(post({ action: 'signin', email: '  PAT@onfile.invalid ' }))).json();
  assert.deepEqual(a, b, 'a known address gets the same answer as an unknown one');
  assert.equal(mail.sent.length, 2, 'one link per affiliate record on file');
  assert.ok(mail.sent.every((m) => m.body.to[0] === 'Pat@OnFile.invalid'));
  assert.ok(mail.sent.every((m) => /portal\.html\?t=/.test(m.body.html)), 'the mail carries a portal link');
  // Sign-in mints through the mailed path, so each link is mailbox proof and
  // may later switch brands (20261110190000).
  const issued = known.log.filter((e) => e.name === 'affiliate_portal_issue_mailed_token');
  assert.equal(issued.length, 2);
  assert.ok(issued.every((e) => e.args.p_token_hash.length === 64 && e.args.p_affiliate_id));
  assert.ok(issued.every((e) => e.args.p_mailed_to === 'Pat@OnFile.invalid'), 'bound to the address the mail went to');
  assert.equal(known.log.filter((e) => e.name === 'affiliate_issue_access_token').length, 0);
  // A lookup error is the same answer too, and a missing address is refused before any lookup.
  const broken = fakeService({ rpc: { affiliate_portal_signin_subjects: { data: null, error: { message: 'boom' } } } });
  assert.deepEqual(await (await createPortalHandler({ service: broken, siteUrl: 'https://app.test', resendKey: '' })(post({ action: 'signin', email: 'x@y.invalid' }))).json(), a);
  const empty = fakeService();
  assert.equal((await createPortalHandler({ service: empty, siteUrl: 'https://app.test', resendKey: '' })(post({ action: 'signin', email: 'nope' }))).status, 400);
  assert.equal(empty.log.length, 0);
});

await test('portal: a rep who was invited but never signed gets their signup link back, not a portal link', async () => {
  // 20261201180000. They have no portal until the terms are accepted, so a
  // portal link would be a dead end -- and before this they got nothing at
  // all, however many times they typed their address.
  const mail = fakeResend();
  const svc = fakeService({ rpc: { ...noSuppression,
    affiliate_portal_signin_subjects: { data: [
      { company_entity_id: CO, program_id: PROG, affiliate_id: AFF, contact_email: 'New@OnFile.invalid', display_name: 'Newt', needs_signup: true },
      { company_entity_id: 'co-2', program_id: PROG, affiliate_id: 'aff-2', contact_email: 'New@OnFile.invalid', display_name: 'Newt', needs_signup: false },
    ], error: null },
    affiliate_portal_issue_mailed_token: { data: 'id', error: null },
    affiliate_issue_access_token: { data: 'id', error: null } },
    tables: { entities: { title: 'Brand A' } } });
  const r = await (await createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl })(
    post({ action: 'signin', email: 'new@onfile.invalid' }))).json();
  assert.equal(r.status, 'sent_if_eligible', 'the same answer as every other address');
  assert.equal(mail.sent.length, 2, 'one mail per record on file');
  const signup = mail.sent.find((m) => /join\.html\?t=/.test(m.body.html));
  assert.ok(signup, 'the unsigned record is mailed a signup link');
  assert.ok(!/portal\.html\?t=/.test(signup.body.html), 'and nothing that looks like a portal session');
  assert.equal(signup.body.to[0], 'New@OnFile.invalid', 'to the address on file');
  assert.ok(mail.sent.some((m) => /portal\.html\?t=/.test(m.body.html)), 'the signed record still gets its portal link');
  // A signup token is not mailbox proof, so it is minted through the ordinary
  // path, not the bound one. The signed record's link still is bound.
  const plain = svc.log.filter((l) => l.name === 'affiliate_issue_access_token');
  assert.equal(plain.length, 1);
  assert.equal(plain[0].args.p_purpose, 'signup');
  assert.equal(plain[0].args.p_affiliate_id, AFF);
  assert.equal(svc.log.filter((l) => l.name === 'affiliate_portal_issue_mailed_token').length, 1);
  // The mail is recorded as an invite, which the database counts toward the
  // same ten-minute cooldown.
  assert.ok(svc.log.some((l) => l.table === 'affiliate_notifications' && l.op === 'insert' && l.payload?.kind === 'signup_invite'),
    'recorded as an invite, which the database counts toward the same ten-minute cooldown');
});

// 20261120030000: a product the COMPANY shared comes back from the database
// already approved, and its code is made straight away instead of waiting for
// the nightly sweep. A product the affiliate named themselves still waits.
await test('portal: a shared product that came back approved has its code made at once', async () => {
  const svc = fakeService({ rpc: {
    affiliate_portal_resolve: { data: [resolvedRow({ purpose: 'portal', affiliate_status: 'active' })], error: null },
    affiliate_portal_seed_request: { data: { id: 'c9', state: 'approved', replayed: false }, error: null },
  } });
  const made = [];
  const run = (body) => createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '',
    makeSeedCode: async (id) => { made.push(id); } })(post({ token: TOKEN, ...body }));
  const out = await (await run({ action: 'seed_request', item_id: AFF2 })).json();
  assert.deepEqual(out, { requested: true, approved: true, state: 'approved', replayed: false, id: 'c9' });
  assert.deepEqual(made, ['c9'], 'the code is asked for by claim id');

  // A request that still waits asks for no code.
  const waiting = fakeService({ rpc: {
    affiliate_portal_resolve: { data: [resolvedRow({ purpose: 'portal', affiliate_status: 'active' })], error: null },
    affiliate_portal_seed_request: { data: { id: 'c10', state: 'requested', replayed: false }, error: null },
  } });
  const made2 = [];
  const out2 = await (await createPortalHandler({ service: waiting, siteUrl: 'https://app.test', resendKey: '',
    makeSeedCode: async (id) => { made2.push(id); } })(post({ token: TOKEN, action: 'seed_request', title: 'Gray hoodie' }))).json();
  assert.equal(out2.approved, false);
  assert.deepEqual(made2, [], 'nothing is made for a request still waiting on a person');

  // A code call that fails leaves the claim approved: the sweep makes it.
  const boom = fakeService({ rpc: {
    affiliate_portal_resolve: { data: [resolvedRow({ purpose: 'portal', affiliate_status: 'active' })], error: null },
    affiliate_portal_seed_request: { data: { id: 'c11', state: 'approved', replayed: false }, error: null },
  } });
  const r = await createPortalHandler({ service: boom, siteUrl: 'https://app.test', resendKey: '',
    makeSeedCode: async () => { throw new Error('shopify is down'); } })(post({ token: TOKEN, action: 'seed_request', item_id: AFF2 }));
  assert.equal(r.status, 200, 'the affiliate is still told they have it');
  assert.equal((await r.json()).approved, true);
});

await test('portal: product seeding goes through the token only; a signup link and a bad item are refused before the database', async () => {
  const mk = (purpose) => fakeService({ rpc: {
    affiliate_portal_resolve: { data: [resolvedRow({ purpose, affiliate_status: 'active' })], error: null },
    affiliate_portal_seeds: { data: { offer: { enabled: true, percent: 50, multiple: 3 }, claims: [] }, error: null },
    affiliate_portal_seed_request: { data: { id: 'c1', state: 'requested', replayed: false }, error: null },
  } });
  const run = (svc, body) => createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' })(post({ token: TOKEN, ...body }));
  const signup = mk('signup');
  assert.equal((await run(signup, { action: 'seed_request', title: 'Cap' })).status, 400);
  assert.equal((await run(signup, { action: 'seeds' })).status, 400);
  assert.equal(signup.log.filter((e) => /seed/.test(e.name || '')).length, 0, 'a signup link reaches no seeding function');
  const svc = mk('portal');
  assert.equal((await run(svc, { action: 'seed_request', item_id: 'nope' })).status, 400);
  assert.equal((await run(svc, { action: 'seed_request' })).status, 400, 'a request must name something');
  assert.equal(svc.log.filter((e) => e.name === 'affiliate_portal_seed_request').length, 0);
  const shared = await (await run(svc, { action: 'seed_request', item_id: AFF2, title: 'ignored' })).json();
  assert.deepEqual(shared, { requested: true, approved: false, state: 'requested', replayed: false, id: 'c1' });
  const privateAsk = await run(svc, { action: 'seed_request', title: '  Gray hoodie  ', note: 'size L' });
  assert.equal(privateAsk.status, 200);
  const calls = svc.log.filter((e) => e.name === 'affiliate_portal_seed_request');
  assert.deepEqual(calls.map((c) => [c.args.p_feed_item_id, c.args.p_title, c.args.p_note]), [[AFF2, null, null], [null, 'Gray hoodie', 'size L']],
    'a shared item is asked for by its id alone; another product by its name');
  assert.ok(calls.every((c) => c.args.p_token_hash.length === 64), 'the database sees only the hash');
  const seeds = await (await run(svc, { action: 'seeds' })).json();
  assert.equal(seeds.offer.percent, 50);
  const refused = fakeService({ rpc: {
    affiliate_portal_resolve: { data: [resolvedRow({ purpose: 'portal', affiliate_status: 'active' })], error: null },
    affiliate_portal_seed_request: { data: null, error: { code: '22023', message: 'affiliate_portal_seed_request: seeding is off for this program' } },
  } });
  const r = await run(refused, { action: 'seed_request', title: 'Cap' });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'seeding is off for this program');
});

await test('portal: the application honeypot writes nothing; a bad company id is refused', async () => {
  const svc = fakeService();
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '' });
  assert.equal((await (await h(post({ action: 'apply', website: 'http://spam', company_id: CO, program: 'creators', email: 'a@b.c', name: 'x' }))).json()).status, 'received');
  assert.equal(svc.log.length, 0);
  assert.equal((await h(post({ action: 'apply', company_id: 'not-a-uuid', program: 'x' }))).status, 400);
});

await test('portal: a program that approves its own applications mails the signup link, and the application never depends on it', async () => {
  // What the database answers for affiliate_portal_auto_approve. The DECISION
  // is entirely the database's: this function may only mail what it is given,
  // because only it knows which host the link must point at.
  const approved = {
    approved: true, affiliate_id: AFF, program_id: PROG, program_name: 'Creators',
    brand: 'Brand A', display_name: 'Pat <b>', email: 'pat@applied.invalid',
    signup_token: 'f'.repeat(64), expires_at: '2026-12-21T00:00:00Z',
  };
  const mk = (auto) => fakeService({ rpc: { ...noSuppression,
    affiliate_portal_apply: { data: { prospect_id: 'pr-1', status: 'received' }, error: null },
    affiliate_portal_auto_approve: auto,
  } });

  const svc = mk({ data: approved, error: null });
  const mail = fakeResend();
  const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl });
  const body = await (await h(post({ action: 'apply', company_id: CO, program: 'creators', email: 'pat@applied.invalid', name: 'Pat' }))).json();
  assert.deepEqual(body, { status: 'received', auto_approved: true }, 'the page is told the link is already away');
  assert.equal(mail.sent.length, 1);
  const sent = mail.sent[0].body;
  assert.deepEqual(sent.to, ['pat@applied.invalid'], 'to the address the database handed back, never one from the request');
  assert.match(sent.html, /join\.html\?t=f{64}/, 'the signup link is built on this deployment\u2019s own host');
  assert.match(sent.html, /app\.test/);
  assert.match(sent.html, /Hi Pat &lt;b&gt;/, 'the name is escaped');
  assert.equal(sent.subject, 'Brand A: finish signing up');
  const logged = svc.log.filter((l) => l.kind === 'table' && l.table === 'affiliate_notifications' && l.op === 'insert');
  assert.deepEqual(logged.map((l) => [l.payload.kind, l.payload.affiliate_id]), [['signup_invite', AFF]]);
  // It asks about the prospect the apply call returned, nothing from the body.
  const asked = svc.log.filter((l) => l.kind === 'rpc' && l.name === 'affiliate_portal_auto_approve');
  assert.deepEqual(asked.map((l) => l.args), [{ p_company_entity_id: CO, p_prospect_id: 'pr-1' }]);

  // A database that refuses (not automatic, a search found them, already
  // decided) mails nothing and the application still lands.
  // The third fixture is the one that matters: a refusal that still carries a
  // token. 'approved' is the answer; a token beside it is not permission.
  for (const refusal of [{ approved: false, reason: 'not_automatic' }, { approved: false, reason: 'not_an_application' },
    { ...approved, approved: false, reason: 'already_decided' }]) {
    const s2 = mk({ data: refusal, error: null });
    const m2 = fakeResend();
    const h2 = createPortalHandler({ service: s2, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: m2.fetchImpl });
    const r2 = await (await h2(post({ action: 'apply', company_id: CO, program: 'creators', email: 'x@y.z', name: 'X' }))).json();
    assert.deepEqual(r2, { status: 'received', auto_approved: false }, `${refusal.reason}: it waits for a person`);
    assert.equal(m2.sent.length, 0);
  }

  // The approval itself failing never costs the applicant their application.
  const s3 = mk({ data: null, error: { message: 'boom' } });
  const h3 = createPortalHandler({ service: s3, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: fakeResend().fetchImpl });
  const r3 = await h3(post({ action: 'apply', company_id: CO, program: 'creators', email: 'x@y.z', name: 'X' }));
  assert.equal(r3.status, 200);
  assert.deepEqual(await r3.json(), { status: 'received', auto_approved: false });

  // No mail key: approved, but the page must not promise an email that no
  // provider sent -- the applicant then reads the usual "we'll email you".
  const s4 = mk({ data: approved, error: null });
  const h4 = createPortalHandler({ service: s4, siteUrl: 'https://app.test', resendKey: '' });
  assert.deepEqual(await (await h4(post({ action: 'apply', company_id: CO, program: 'creators', email: 'pat@applied.invalid', name: 'Pat' }))).json(),
    { status: 'received', auto_approved: false });
});

await test('invite: the two-hourly run asks for missing payout details once, with a bound portal link', async () => {
  const R = (n) => `3f000000-0000-4000-8000-0000000000e${n}`;
  let handed = 0;
  const due = [
    { affiliate_id: R(1), company_entity_id: CO, program_id: PROG, display_name: 'Pat <b>', contact_email: 'pat@onfile.invalid', program_name: 'Creators', brand: 'Brand A' },
  ];
  const svc = fakeService({
    rpc: { ...noSuppression,
      affiliate_claim_status_notices: { data: [], error: null },
      affiliate_claim_payout_detail_asks: () => { handed += 1; return { data: handed === 1 ? due : [], error: null }; },
      affiliate_portal_issue_mailed_token: { data: null, error: null },
      silo_company_timezone: { data: 'America/Los_Angeles', error: null },
    },
    tables: { affiliates: ({ filters }) => (filters.__or ? [] : null), entities: { title: 'Brand A' } },
  });
  const mail = fakeResend();
  const h = createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', serviceKey: 'svc-key', fetchImpl: mail.fetchImpl });

  // A staff session cannot run the sweep, so it claims nobody.
  assert.equal((await h(post({ action: 'apply_code_schedules' }, { Authorization: 'Bearer staff.jwt' }))).status, 401);
  assert.equal(handed, 0);

  const out = await (await h(post({ action: 'apply_code_schedules' }, { Authorization: 'Bearer svc-key' }))).json();
  assert.deepEqual(out.payout_detail_asks, [{ affiliate_id: R(1), email: 'sent', reason: null }]);
  assert.equal(mail.sent.length, 1);
  const m = mail.sent[0].body;
  assert.deepEqual(m.to, ['pat@onfile.invalid']);
  assert.equal(m.subject, 'Brand A: where should we send your earnings?');
  assert.match(m.html, /Hi Pat &lt;b&gt;/);
  assert.match(m.html, /portal\.html\?t=/, 'it points back at their portal');
  const bound = svc.log.filter((l) => l.kind === 'rpc' && l.name === 'affiliate_portal_issue_mailed_token');
  assert.deepEqual(bound.map((l) => l.args.p_mailed_to), ['pat@onfile.invalid'], 'the portal link is bound to the address on file');
  const logged = svc.log.filter((l) => l.kind === 'table' && l.table === 'affiliate_notifications' && l.op === 'insert');
  assert.deepEqual(logged.map((l) => [l.payload.kind, l.payload.affiliate_id]), [['payout_details_request', R(1)]]);

  // The database claimed them, so the next run asks nobody again.
  const next = await (await h(post({ action: 'apply_code_schedules' }, { Authorization: 'Bearer svc-key' }))).json();
  assert.deepEqual(next.payout_detail_asks, []);
  assert.equal(mail.sent.length, 1);
});

// ── affiliate-invite ──────────────────────────────────────────────────────
// The database answers "may manage" and "which company" together
// (affiliate_managed_company): a company id, NULL for a non-manager, or an
// error for a refused session.
// `scope` is the second question, asked only for an action that takes a row id
// from the request: may this caller manage THAT program (20261121210000)?
// 'absent' is the database before that migration, where the function does not
// exist and nobody is scoped.
function caller({ gate = { data: true, error: null }, company = CO, scope = true } = {}) {
  const calls = [];
  return { calls, client: { rpc: async (name, args) => {
    calls.push(name);
    if (name === 'can_manage_affiliate_program') {
      if (scope === 'absent') return { data: null, error: { code: '42883', message: 'Could not find the function public.can_manage_affiliate_program' } };
      // Anything else going wrong is not permission.
      if (scope === 'error') return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
      return { data: typeof scope === 'function' ? scope(args) : scope, error: null };
    }
    if (name !== 'affiliate_managed_company') return { data: null, error: { message: `unexpected rpc ${name}` } };
    return gate.error ? { data: null, error: gate.error } : { data: gate.data === true ? company : null, error: null };
  } } };
}
const authed = (body) => post(body, { Authorization: 'Bearer staff.jwt.value' });

await test('invite: no session is 401; a refused session aborts before any service-role call', async () => {
  const svc = fakeService();
  const c = caller({ gate: { data: null, error: { message: 'JWT expired' } } });
  const h = createInviteHandler({ service: svc, userClientFor: () => c.client, siteUrl: 'https://app.test', resendKey: '' });
  assert.equal((await h(post({ action: 'portal_link', affiliate_id: AFF }))).status, 401);
  assert.equal((await h(authed({ action: 'portal_link', affiliate_id: AFF }))).status, 401);
  assert.equal(svc.log.length, 0, 'the service role was used before the caller was verified');
});

await test('invite: a non-manager is 403 before any service-role call', async () => {
  const svc = fakeService();
  const c = caller({ gate: { data: false, error: null } });
  const h = createInviteHandler({ service: svc, userClientFor: () => c.client, siteUrl: 'https://app.test', resendKey: '' });
  assert.equal((await h(authed({ action: 'portal_link', affiliate_id: AFF }))).status, 403);
  assert.equal(svc.log.length, 0);
  assert.equal(c.calls[0], 'affiliate_managed_company', 'the gate is the first thing asked');
});

await test('invite: permission and company come from ONE caller request, so a company switch cannot split them', async () => {
  // Review cycle 1, P1: asked as two requests, a manager of A who is a plain
  // member of B could switch to B in between and write B's rows on A's word.
  const OTHER = '3f000000-0000-4000-8000-0000000000bb';
  const svc = fakeService({ tables: { affiliates: null } });
  const c = caller({ company: OTHER });
  const h = createInviteHandler({ service: svc, userClientFor: () => c.client, siteUrl: 'https://app.test', resendKey: '' });
  await h(authed({ action: 'portal_link', affiliate_id: AFF }));
  assert.equal(c.calls.filter((x) => x === 'affiliate_managed_company').length, 1,
    'exactly one caller-token request decides both');
  assert.equal(c.calls[0], 'affiliate_managed_company', 'and it is the first thing asked');
  const reads = svc.log.filter((l) => l.table === 'affiliates');
  assert.ok(reads.length && reads.every((r) => r.filters.company_entity_id === OTHER),
    'every service-role read uses the company the gate returned');
});

await test('invite: the company comes from the caller, never from the body', async () => {
  const svc = fakeService({ tables: { affiliates: null } });
  const c = caller();
  const h = createInviteHandler({ service: svc, userClientFor: () => c.client, siteUrl: 'https://app.test', resendKey: '' });
  await h(authed({ action: 'portal_link', affiliate_id: AFF, company_entity_id: '3f000000-0000-4000-8000-0000000000ff' }));
  const reads = svc.log.filter((l) => l.table === 'affiliates');
  assert.ok(reads.length && reads.every((r) => r.filters.company_entity_id === CO));
});

await test('invite: a manager given one program cannot mint another program\'s portal link', async () => {
  // Review cycle 2 of #1350. affiliate_managed_company() answers "manages at
  // least one program of this company", and since 20261121210000 a grant may
  // name ONE program. The database trigger cannot help here: it sees the
  // service client, not the staff caller behind it. A portal token IS that
  // rep's session, so this has to be refused before anything is minted.
  const mk = () => fakeService({
    rpc: { ...noSuppression, affiliate_issue_access_token: { data: 'tok-u', error: null },
      affiliate_portal_issue_mailed_token: { data: 'tok-b', error: null } },
    tables: { affiliates: { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@x.invalid', status: 'active' }, entities: { title: 'Brand' } },
  });
  const svc = mk();
  const c = caller({ scope: false });
  const res = await createInviteHandler({ service: svc, userClientFor: () => c.client, siteUrl: 'https://app.test', resendKey: '' })(
    authed({ action: 'portal_link', affiliate_id: AFF }));
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /not given access/);
  assert.ok(c.calls.includes('can_manage_affiliate_program'), 'the caller\'s own session was asked about the program');
  assert.ok(!svc.log.some((l) => /issue_access_token|issue_mailed_token/.test(String(l.name || ''))),
    'and nothing was minted for it');
  // The same manager, for a program they WERE given, still works.
  const ok = mk();
  const res2 = await createInviteHandler({ service: ok, userClientFor: () => caller({ scope: true }).client, siteUrl: 'https://app.test', resendKey: '' })(
    authed({ action: 'portal_link', affiliate_id: AFF }));
  assert.equal(res2.status, 200, JSON.stringify(await res2.json()));
  // And before the migration the function does not exist, nobody is scoped,
  // and the company gate is the whole answer, exactly as it was.
  const old = mk();
  const res3 = await createInviteHandler({ service: old, userClientFor: () => caller({ scope: 'absent' }).client, siteUrl: 'https://app.test', resendKey: '' })(
    authed({ action: 'portal_link', affiliate_id: AFF }));
  assert.equal(res3.status, 200, JSON.stringify(await res3.json()));
  // But the function being there and failing is not permission: only the one
  // error that means "not applied yet" may pass.
  const broke = mk();
  const res4 = await createInviteHandler({ service: broke, userClientFor: () => caller({ scope: 'error' }).client, siteUrl: 'https://app.test', resendKey: '' })(
    authed({ action: 'portal_link', affiliate_id: AFF }));
  assert.equal(res4.status, 403, 'a scope check that failed is refused, not waved through');
  assert.ok(!broke.log.some((l) => /issue_access_token|issue_mailed_token/.test(String(l.name || ''))));
});

await test('invite: a signup link for another program\'s prospect is refused', async () => {
  const svc = fakeService({
    rpc: { ...noSuppression, affiliate_issue_access_token: { data: 'tok-u', error: null } },
    tables: { affiliate_prospects: { id: PROSPECT, program_id: PROG, display_name: 'Sam', handle: '@sam', profile_url: 'https://y.test/@sam', contact_email: 'sam@x.invalid', status: 'approved', source: 'manual' } },
  });
  const res = await createInviteHandler({ service: svc, userClientFor: () => caller({ scope: false }).client, siteUrl: 'https://app.test', resendKey: '' })(
    authed({ action: 'signup_link', prospect_id: PROSPECT }));
  assert.equal(res.status, 403);
  assert.ok(!svc.log.some((l) => /issue_access_token/.test(String(l.name || ''))), 'no link was minted');
  assert.ok(!svc.log.some((l) => l.table === 'affiliates' && l.op === 'insert'), 'and nobody was added to the program');
});

await test('invite: a portal link that is emailed is bound to the rep and never handed back', async () => {
  // The brand menu treats a bound link as proof the rep's own mailbox got it,
  // so the Studio button must mint bound when it mails -- and must not also
  // return the raw value, or the manager who clicked holds mailbox proof.
  const mk = (resendKey, mail) => fakeService({
    rpc: { ...noSuppression, affiliate_issue_access_token: { data: 'tok-u', error: null },
      affiliate_portal_issue_mailed_token: { data: 'tok-b', error: null } },
    tables: { affiliates: { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@x.invalid', status: 'active' }, entities: { title: 'Brand' } },
  });

  const mail = fakeResend();
  const svc = mk();
  const res = await createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl, makeToken: () => 'B'.repeat(43) })(authed({ action: 'portal_link', affiliate_id: AFF, email: true }));
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.email, 'sent');
  assert.equal(body.portal_url, null, 'the raw link is not handed to the caller');
  assert.ok(!JSON.stringify(body).includes('B'.repeat(43)), 'the token appears nowhere in the answer');
  const bound = svc.log.find((l) => l.name === 'affiliate_portal_issue_mailed_token');
  assert.ok(bound, 'the mailed link is minted through the bound path');
  assert.equal(bound.args.p_mailed_to, 'pat@x.invalid', 'bound to the address on file, not one from the body');
  assert.equal(bound.args.p_affiliate_id, AFF);
  assert.ok(!svc.log.some((l) => l.name === 'affiliate_issue_access_token'), 'no second, unbound link is minted when the mail went');
  assert.equal(mail.sent.length, 1);
  assert.ok(mail.sent[0].body.html.includes('B'.repeat(43)), 'the token travels only in the email');

  // No mail provider: the mail is recorded as skipped, so the manager needs
  // something to send by hand -- an ordinary link, which opens one brand.
  const svc2 = mk();
  const res2 = await createInviteHandler({ service: svc2, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: '', makeToken: () => 'C'.repeat(43) })(authed({ action: 'portal_link', affiliate_id: AFF, email: true }));
  const body2 = await res2.json();
  assert.equal(body2.email, 'skipped');
  assert.match(body2.portal_url, /portal\.html\?t=C+$/, 'a fallback link is returned when nothing was sent');
  assert.ok(svc2.log.some((l) => l.name === 'affiliate_issue_access_token'), 'the fallback is an ordinary, unbound link');

  // Asked for without email: the caller gets a link, and nothing is bound.
  const svc3 = mk();
  const res3 = await createInviteHandler({ service: svc3, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: fakeResend().fetchImpl, makeToken: () => 'D'.repeat(43) })(authed({ action: 'portal_link', affiliate_id: AFF }));
  const body3 = await res3.json();
  assert.match(body3.portal_url, /portal\.html\?t=D+$/);
  assert.equal(body3.email, 'not_requested');
  assert.ok(!svc3.log.some((l) => l.name === 'affiliate_portal_issue_mailed_token'), 'a link for the manager is never bound to the rep');
});

await test('invite: a signup link is RETURNED for the person to send -- SILO emails no prospect', async () => {
  const mail = fakeResend();
  const svc = fakeService({ rpc: { ...noSuppression, affiliate_issue_access_token: { data: 'tok-1', error: null } },
    tables: {
      affiliate_prospects: ({ op }) => (op === 'select' ? { id: PROSPECT, program_id: PROG, display_name: 'Pat', platform: 'youtube', handle: '@pat', profile_url: 'https://youtube.com/@pat', contact_email: 'pat@x.invalid', status: 'approved' } : null),
      affiliates: ({ op }) => (op === 'select' ? null : { id: AFF, status: 'invited' }),
    } });
  const h = createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl, makeToken: () => 'S'.repeat(43) });
  // Asked to email it: a creator a search found is still not emailed.
  const res = await h(authed({ action: 'signup_link', prospect_id: PROSPECT, email: true }));
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.match(body.signup_url, /\/v2\/affiliates\/join\.html\?t=S+$/);
  assert.equal(body.emailed, false);
  assert.equal(body.email, 'not_sent');
  assert.equal(mail.sent.length, 0, 'a prospect must never be emailed by SILO');
  assert.ok(!svc.log.some((l) => l.table === 'affiliate_notifications'));
  const issued = svc.log.find((l) => l.name === 'affiliate_issue_access_token').args;
  assert.equal(issued.p_purpose, 'signup');
  assert.equal(issued.p_company_entity_id, CO);
});

await test('invite: someone added by hand or who applied is EMAILED the invite, recorded as signup_invite', async () => {
  for (const source of ['manual', 'applied']) {
    const mail = fakeResend();
    const svc = fakeService({ rpc: { ...noSuppression, affiliate_issue_access_token: { data: 'tok-1', error: null } },
      tables: {
        affiliate_prospects: ({ op }) => (op === 'select' ? { id: PROSPECT, program_id: PROG, display_name: 'Pat <b>', platform: 'youtube', handle: '@pat', profile_url: null, contact_email: 'pat@x.invalid', status: 'approved', source } : null),
        affiliates: ({ op }) => (op === 'select' ? null : { id: AFF, status: 'invited' }),
        entities: { title: 'Brand A' },
        affiliate_programs: { name: 'Creators' },
      } });
    const h = createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl, makeToken: () => 'S'.repeat(43) });
    const res = await h(authed({ action: 'signup_link', prospect_id: PROSPECT, email: true }));
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.emailed, true, source);
    assert.equal(mail.sent.length, 1, source);
    assert.deepEqual(mail.sent[0].body.to, ['pat@x.invalid']);
    assert.ok(mail.sent[0].body.html.includes('join.html?t=' + 'S'.repeat(43)), 'the email carries the signup link');
    assert.ok(!mail.sent[0].body.html.includes('Pat <b>'), 'the name is escaped');
    assert.match(mail.sent[0].body.subject, /^Brand A: /);
    const rec = svc.log.find((l) => l.table === 'affiliate_notifications' && l.op === 'insert');
    assert.equal(rec?.payload?.kind, 'signup_invite');
    assert.equal(rec?.payload?.status, 'sent');
    // Without email=true nothing is sent, as before.
    const mail2 = fakeResend();
    const h2 = createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail2.fetchImpl, makeToken: () => 'S'.repeat(43) });
    const b2 = await (await h2(authed({ action: 'signup_link', prospect_id: PROSPECT }))).json();
    assert.equal(b2.emailed, false);
    assert.equal(mail2.sent.length, 0);
  }
});

await test('invite: a follow-up to an email the program already has reuses that record, never a second one', async () => {
  // The prospect row is new; the program already holds a record for the email.
  const mk = (existing) => fakeService({ rpc: { ...noSuppression, affiliate_issue_access_token: { data: 'tok-2', error: null } },
    tables: {
      affiliate_prospects: ({ op }) => (op === 'select' ? { id: PROSPECT, program_id: PROG, display_name: 'Pat', platform: 'youtube', handle: '@pat2', profile_url: null, contact_email: 'Pat_1@x.invalid', status: 'approved' } : null),
      affiliates: ({ op, filters }) => (op === 'select' ? (filters.contact_email ? existing : null) : null),
    } });
  const run = async (svc) => {
    const res = await createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: '', makeToken: () => 'F'.repeat(43) })(authed({ action: 'signup_link', prospect_id: PROSPECT }));
    return { status: res.status, body: await res.json() };
  };
  const ended = mk({ id: AFF, status: 'terminated', terms_accepted_at: null });
  const r1 = await run(ended);
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.ok(!ended.log.some((l) => l.table === 'affiliates' && l.op === 'insert'), 'no second affiliate record is created');
  const reopen = ended.log.find((l) => l.table === 'affiliates' && l.op === 'update');
  assert.equal(reopen?.payload?.status, 'invited', 'an ended invite is reopened');
  assert.equal(ended.log.find((l) => l.name === 'affiliate_issue_access_token').args.p_affiliate_id, AFF, 'the link belongs to the existing record');
  const lookup = ended.log.find((l) => l.table === 'affiliates' && l.filters.contact_email);
  assert.deepEqual(lookup.filters.contact_email, { ilike: 'pat\\_1@x.invalid' }, 'matched case-insensitively, with _ taken literally');
  assert.equal(lookup.filters.program_id, PROG);
  assert.equal((await run(mk({ id: AFF, status: 'active', terms_accepted_at: '2026-11-01' }))).status, 409, 'an active affiliate gets no signup link');
  assert.equal((await run(mk({ id: AFF, status: 'terminated', terms_accepted_at: '2026-11-01' }))).status, 409, 'someone who joined and was ended is not reopened');
});

await test('invite: an unapproved prospect gets no link; a suppressed one gets none either', async () => {
  const mk = (status, allowed) => fakeService({ rpc: { affiliate_outreach_can_contact: { data: allowed, error: null } },
    tables: { affiliate_prospects: { id: PROSPECT, program_id: PROG, contact_email: 'p@x.invalid', status } } });
  const run = async (svc) => (await createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: '' })(authed({ action: 'signup_link', prospect_id: PROSPECT }))).status;
  assert.equal(await run(mk('new', true)), 409);
  assert.equal(await run(mk('approved', false)), 409);
});

await test('invite: a draft payout is not news; a paid one is announced with its reference', async () => {
  const mail = fakeResend();
  const mk = (status) => fakeService({ rpc: noSuppression, tables: {
    affiliates: { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@onfile.invalid', status: 'active' },
    entities: { title: 'Brand A' },
    affiliate_payouts: ({ op }) => (op === 'select' ? { id: PAYOUT, status, amount_cents: 150000, currency: 'USD', external_reference: 'ACH-9' } : [{ id: PAYOUT }]),
  } });
  const run = (svc) => createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl })(authed({ action: 'notify', affiliate_id: AFF, kind: 'payout_status', payout_id: PAYOUT }));
  assert.equal((await run(mk('draft'))).status, 409);
  assert.equal(mail.sent.length, 0);
  assert.equal((await run(mk('marked_paid'))).status, 200);
  assert.match(mail.sent[0].body.html, /\$1,500\.00/);
  assert.match(mail.sent[0].body.html, /ACH-9/);
});

await test('invite: a paid payout is announced once, even when two ask at the same moment; a fixable failure is retried, a deliberate skip is not, an abandoned claim recovers', async () => {
  const PO = { id: PAYOUT, status: 'marked_paid', amount_cents: 150000, currency: 'USD', external_reference: 'ACH-9' };
  const world = ({ allowed = true, failMarks = false, sentLog = false } = {}) => {
    const st = { claimed: null, done: null, allowed, failMarks, sentLog };
    const svc = fakeService({ rpc: { affiliate_outreach_can_contact: () => (st.allowed === 'error' ? { data: null, error: { message: 'timeout' } } : { data: st.allowed, error: null }) }, tables: {
      affiliates: { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@onfile.invalid', status: 'active' },
      entities: { title: 'Brand A' },
      affiliate_notifications: ({ op }) => (op === 'select' ? (st.sentLog ? [{ id: 'n1' }] : []) : null),
      affiliate_payouts: ({ op, filters, payload }) => {
        if (op === 'select') return PO;
        if (op === 'update' && filters.__or) {
          // One conditional update: not done, and unclaimed or claimed before the stale line.
          const staleLine = String(filters.__or).split('lt.')[1];
          const free = st.done === null && (st.claimed === null || st.claimed < staleLine);
          if (filters.id !== PAYOUT || filters.company_entity_id !== CO || filters.status !== 'marked_paid' || filters.paid_notice_done_at?.is !== null || !free) return [];
          st.claimed = payload.paid_notice_claimed_at; return [{ id: PAYOUT }];
        }
        if (op === 'update') {
          if (st.failMarks) return { __error: { message: 'network' } };
          if ('paid_notice_done_at' in payload) st.done = payload.paid_notice_done_at;
          if ('paid_notice_claimed_at' in payload) st.claimed = payload.paid_notice_claimed_at;
          return null;
        }
        return null;
      },
    } });
    return { svc, st };
  };
  const ask = (svc, mail) => createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl })(authed({ action: 'notify', affiliate_id: AFF, kind: 'payout_status', payout_id: PAYOUT })).then((r) => r.json());
  const mail = fakeResend();
  const w = world();
  const both = await Promise.all([ask(w.svc, mail), ask(w.svc, mail)]);
  assert.deepEqual(both.map((x) => x.email).sort(), ['already_sent', 'sent'], 'two at once: one sends, one is told it is done');
  assert.equal(mail.sent.length, 1, 'one email');
  assert.equal(mail.sent[0].headers?.['Idempotency-Key'], `silo-payout-paid-${PAYOUT}`, 'with a stable key for the provider');
  assert.ok(w.st.done, 'a sent email is marked done');
  assert.equal((await ask(w.svc, mail)).email, 'already_sent', 'a done email is never claimed again');
  const rec = w.svc.log.find((l) => l.table === 'affiliate_notifications' && l.op === 'insert');
  assert.equal(rec?.payload?.payout_id, PAYOUT, 'the notice records which payout it announced');
  // The do-not-contact check failed: retryable, so the claim is given back.
  const t = world({ allowed: 'error' });
  assert.equal((await ask(t.svc, fakeResend())).email, 'skipped');
  assert.equal(t.st.claimed, null, 'a check that failed is tried again later');
  assert.equal(t.st.done, null);
  // The person asked not to hear from the brand: done, never retried.
  const d = world({ allowed: false });
  assert.equal((await ask(d.svc, fakeResend())).email, 'skipped');
  assert.ok(d.st.done, 'a deliberate skip is final');
  // The check fails AND giving the claim back fails: the claim is stuck --
  // until it goes stale, when the next ask delivers exactly once.
  const r = world({ allowed: 'error', failMarks: true });
  const rmail = fakeResend();
  assert.equal((await ask(r.svc, rmail)).email, 'skipped');
  assert.ok(r.st.claimed, 'the release failed, so the claim is still held');
  r.st.allowed = true; r.st.failMarks = false;
  assert.equal((await ask(r.svc, rmail)).email, 'already_sent', 'a fresh claim is respected');
  r.st.claimed = new Date(Date.now() - 16 * 60 * 1000).toISOString();
  assert.equal((await ask(r.svc, rmail)).email, 'sent', 'an abandoned claim is taken again');
  assert.equal(rmail.sent.length, 1, 'and sends once');
  // A send whose done mark was lost is found on the log and not repeated.
  const l = world({ sentLog: true });
  const lmail = fakeResend();
  assert.equal((await ask(l.svc, lmail)).email, 'already_sent');
  assert.equal(lmail.sent.length, 0, 'the log says it went; nothing is sent again');
});

await test('nightly: fifty paid emails that keep failing do not stand in front of the fifty-first', async () => {
  const NOW = new Date('2026-12-05T14:00:00Z');
  const idOf = (i) => `3f000000-0000-4000-8000-${String(700000000000 + i)}`;
  // Sixty owed, oldest first. The provider refuses the oldest fifty, always.
  const payouts = Array.from({ length: 60 }, (_, i) => ({ id: idOf(i), company_entity_id: CO, affiliate_id: AFF, status: 'marked_paid', amount_cents: 4200, currency: 'USD',
    marked_paid_at: new Date(Date.parse('2026-12-01T00:00:00Z') + i * 60000).toISOString(), external_reference: `ITEM-${i}` }));
  const st = Object.fromEntries(payouts.map((x) => [x.id, { claimed: null, done: null, tried: null }]));
  const svc = fakeService({ rpc: { affiliate_outreach_can_contact: { data: true, error: null }, affiliate_claim_code_notices: { data: [], error: null } }, tables: {
    affiliates: { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@onfile.invalid', status: 'active' },
    entities: { title: 'Brand A' },
    affiliate_notifications: ({ op }) => (op === 'select' ? [] : null),
    affiliate_commission_ledger: [],
    affiliate_payouts: ({ op, filters, payload }) => {
      if (op === 'select') {
        // Filtered, ordered and cut as PostgREST would.
        const rows = payouts.filter((x) => x.status === filters.status && st[x.id].done === null
          && (!filters.marked_paid_at__gt || x.marked_paid_at > filters.marked_paid_at__gt));
        const key = (x, k) => (k === 'paid_notice_tried_at' ? st[x.id].tried : x[k]);
        rows.sort((a, b) => {
          for (const [k, o] of filters.__order || []) {
            const [va, vb] = [key(a, k), key(b, k)];
            if (va === vb) continue;
            if (va === null) return o.nullsFirst ? -1 : 1;
            if (vb === null) return o.nullsFirst ? 1 : -1;
            return (va < vb ? -1 : 1) * (o.ascending === false ? -1 : 1);
          }
          return 0;
        });
        return rows.slice(0, filters.__limit ?? rows.length);
      }
      if (filters.id__in) { for (const id of filters.id__in) st[id].tried = payload.paid_notice_tried_at; return null; }
      const s1 = st[filters.id];
      if (filters.__or) {
        if (!s1 || s1.done !== null || s1.claimed !== null) return [];
        s1.claimed = payload.paid_notice_claimed_at; return [{ id: filters.id }];
      }
      if ('paid_notice_done_at' in payload) s1.done = payload.paid_notice_done_at;
      if ('paid_notice_claimed_at' in payload) s1.claimed = payload.paid_notice_claimed_at;
      return null;
    },
  } });
  const stuck = new Set(payouts.slice(0, 50).map((x) => `silo-payout-paid-${x.id}`));
  const sent = [];
  const fetchImpl = async (url, init) => {
    const key = init.headers?.['Idempotency-Key'];
    if (stuck.has(key)) return new Response(JSON.stringify({ message: 'down' }), { status: 500 });
    sent.push(key);
    return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 });
  };
  let clock = NOW;
  const h = createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', serviceKey: 'svc-key', fetchImpl, now: () => clock });
  // Night one: the oldest fifty, none of which can be sent.
  let out = await (await h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer svc-key' }))).json();
  assert.equal(out.paid.length, 50);
  assert.equal(sent.length, 0);
  assert.ok(payouts.slice(0, 50).every((x) => st[x.id].done === null && st[x.id].claimed === null), 'a failed send stays owed and unclaimed');
  // Night two: the ten never looked at come first, and are sent.
  clock = new Date(NOW.getTime() + 86400000);
  out = await (await h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer svc-key' }))).json();
  assert.deepEqual(sent.slice().sort(), payouts.slice(50).map((x) => `silo-payout-paid-${x.id}`).sort(), 'payouts 51 to 60 are announced, once each');
  assert.ok(payouts.slice(50).every((x) => st[x.id].done), 'and settled');
  // Night three: only the stuck ones are left, still retried, nothing resent.
  clock = new Date(NOW.getTime() + 2 * 86400000);
  out = await (await h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer svc-key' }))).json();
  assert.equal(out.paid.length, 50);
  assert.equal(sent.length, 10);
});

await test('nightly: a paid payout nobody announced is emailed by the service run, once, and only a recent one to a current affiliate', async () => {
  const NOW = new Date('2026-12-05T14:00:00Z');
  const AFF_ENDED = '3f000000-0000-4000-8000-0000000000e1';
  const mkWorld = (payouts) => {
    const st = Object.fromEntries(payouts.map((x) => [x.id, { claimed: null, done: null }]));
    const svc = fakeService({ rpc: { affiliate_outreach_can_contact: { data: true, error: null }, affiliate_claim_code_notices: { data: [], error: null } }, tables: {
      affiliates: ({ filters }) => (filters.id === AFF_ENDED
        ? { id: AFF_ENDED, program_id: PROG, display_name: 'Gone', contact_email: 'gone@onfile.invalid', status: 'terminated' }
        : { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@onfile.invalid', status: 'active' }),
      entities: { title: 'Brand A' },
      affiliate_notifications: ({ op }) => (op === 'select' ? [] : null),
      affiliate_commission_ledger: [],
      affiliate_payouts: ({ op, filters, payload }) => {
        if (op === 'select') {
          // The sweep's own read, filtered as PostgREST would.
          return payouts.filter((x) => x.status === filters.status && st[x.id].done === null
            && (!filters.marked_paid_at__gt || x.marked_paid_at > filters.marked_paid_at__gt));
        }
        const s1 = st[filters.id];
        if (filters.__or) {
          if (!s1 || s1.done !== null || s1.claimed !== null) return [];
          s1.claimed = payload.paid_notice_claimed_at; return [{ id: filters.id }];
        }
        if ('paid_notice_done_at' in payload) s1.done = payload.paid_notice_done_at;
        if ('paid_notice_claimed_at' in payload) s1.claimed = payload.paid_notice_claimed_at;
        return null;
      },
    } });
    return { svc, st };
  };
  const po = (id, over = {}) => ({ id, company_entity_id: CO, affiliate_id: AFF, status: 'marked_paid', amount_cents: 4200, currency: 'USD',
    marked_paid_at: '2026-12-04T20:00:00Z', external_reference: 'ITEM-1', ...over });
  const RECENT = '3f000000-0000-4000-8000-0000000000a1';
  const OLD = '3f000000-0000-4000-8000-0000000000a2';
  const ENDED = '3f000000-0000-4000-8000-0000000000a3';
  const w = mkWorld([po(RECENT), po(OLD, { marked_paid_at: '2026-11-01T20:00:00Z' }), po(ENDED, { affiliate_id: AFF_ENDED })]);
  const mail = fakeResend();
  const h = createInviteHandler({ service: w.svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', serviceKey: 'svc-key', fetchImpl: mail.fetchImpl, now: () => NOW });
  let out = await (await h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer svc-key' }))).json();
  assert.deepEqual(out.paid.map((x) => [x.payout_id, x.email]), [[RECENT, 'sent'], [ENDED, 'skipped']], 'the recent one is sent; the ended affiliate is skipped; the old one is never read');
  assert.equal(mail.sent.length, 1, 'one email');
  assert.match(mail.sent[0].body.html, /You were paid \$42\.00/);
  assert.deepEqual(mail.sent[0].body.to, ['pat@onfile.invalid']);
  assert.equal(mail.sent[0].headers?.['Idempotency-Key'], `silo-payout-paid-${RECENT}`);
  assert.ok(w.st[RECENT].done && w.st[ENDED].done, 'both are settled, so neither is read again');
  assert.equal(w.st[OLD].done, null, 'a payout older than the window is left exactly as it is');
  // The next night: nothing is owed, nothing is sent.
  out = await (await h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer svc-key' }))).json();
  assert.deepEqual(out.paid, []);
  assert.equal(mail.sent.length, 1);
  // One code by id (no service key) never runs the sweep.
  const w2 = mkWorld([po(RECENT)]);
  const h2 = createInviteHandler({ service: w2.svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', serviceKey: 'svc-key', fetchImpl: mail.fetchImpl, now: () => NOW });
  out = await (await h2(post({ action: 'deliver_code_notices', code_id: '3f000000-0000-4000-8000-0000000000c1' }, { Authorization: 'Bearer anon.key' }))).json();
  assert.equal(out.paid, null, 'a stranger cannot make the paid emails go out');
  assert.equal(w2.st[RECENT].done, null);
});

await test('invite: the codes email shows the code and buttons that apply it, on the store the brand named', async () => {
  const mail = fakeResend();
  const svc = fakeService({ rpc: { ...noSuppression, affiliate_program_store_url: { data: 'https://shop.brand.test', error: null } }, tables: {
    affiliates: { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@onfile.invalid', status: 'active' },
    entities: { title: 'Brand A' },
    affiliate_codes: [{ code: 'PAT10', starts_on: '2026-01-01', ends_on: null, status: 'active' }],
    affiliate_links: [{ destination_url: 'https://www.shop.brand.test/products/hat', utm_source: 'affiliate', utm_medium: 'affiliate', utm_campaign: 'x', starts_on: '2026-01-01', ends_on: null }],
  } });
  const res = await createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl })(
    authed({ action: 'notify', affiliate_id: AFF, kind: 'codes_and_links' }));
  assert.equal(res.status, 200);
  const html = mail.sent[0].body.html;
  assert.ok(html.includes('href="https://shop.brand.test/discount/PAT10?redirect=%2F%3F'), 'a button to the store home with the code');
  assert.ok(/>Shop with my code<\/a>/.test(html), 'labelled, not the address');
  assert.ok(!/>https?:\/\//.test(html), 'no address is shown as text');
  assert.ok(/font:700 28px[^"]*letter-spacing:\.08em[^"]*">PAT10<\/div>/.test(html), 'the code itself, large');
  assert.ok(html.includes('Your portal has a ready link'), 'store pages live in the portal');
  assert.ok(svc.log.some((c) => c.name === 'affiliate_program_store_url' && c.args.p_company === CO && c.args.p_program === PROG));
});

await test('a store page keeps its own query and anchor inside the code link', async () => {
  const { storeLinkFor } = await load('affiliate-portal', 'affiliate-mail.mjs');
  const target = (u) => new URL(u).searchParams.get('redirect');
  const v = target(storeLinkFor('https://shop.brand.test', 'PAT10', 'https://shop.brand.test/products/hat?variant=123#reviews'));
  assert.ok(v.startsWith('/products/hat?variant=123&utm_source=affiliate'), v);
  assert.ok(v.endsWith('utm_campaign=PAT10#reviews'), v);
  const q = target(storeLinkFor('https://shop.brand.test', 'PAT10', 'https://shop.brand.test/search?q=caps&utm_campaign=old'));
  assert.equal(q, '/search?q=caps&utm_campaign=PAT10&utm_source=affiliate&utm_medium=affiliate');
});

await test('invite: the codes email picks the code in effect on the company\'s own day, not UTC\'s', async () => {
  // 18:00 in Los Angeles on Nov 10 is already Nov 11 in UTC.
  const at = new Date('2026-11-11T02:00:00Z');
  const send = async (codes) => {
    const mail = fakeResend();
    const svc = fakeService({ rpc: { ...noSuppression, affiliate_program_store_url: { data: 'https://shop.brand.test', error: null }, silo_company_timezone: { data: 'America/Los_Angeles', error: null } }, tables: {
      affiliates: { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@onfile.invalid', status: 'active' },
      entities: { title: 'Brand A' }, affiliate_codes: codes, affiliate_links: [],
    } });
    const res = await createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl, now: () => at })(
      authed({ action: 'notify', affiliate_id: AFF, kind: 'codes_and_links' }));
    assert.equal(res.status, 200);
    return mail.sent[0].body.html;
  };
  const ending = await send([{ code: 'ENDSTODAY', starts_on: '2026-11-01', ends_on: '2026-11-10', status: 'active' }]);
  assert.ok(ending.includes('/discount/ENDSTODAY?'), 'a code valid through the local today still gets its link');
  const starting = await send([{ code: 'TOMORROW', starts_on: '2026-11-11', ends_on: null, status: 'active' }]);
  assert.ok(!starting.includes('/discount/TOMORROW?'), 'a code that starts tomorrow, local time, is not linked yet');
});

await test('invite: code notices -- a sweep needs the service key; a code_id needs no session; neither touches the staff gate', async () => {
  const CODE = '3f000000-0000-4000-8000-000000000009';
  const notice = { code_id: CODE, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, code: 'PAT10' };
  const mk = () => {
    const mail = fakeResend();
    const svc = fakeService({ rpc: { ...noSuppression, affiliate_claim_code_notices: (a) => ({ data: a.p_code === CODE || a.p_code === null ? [notice] : [], error: null }),
      affiliate_program_store_url: { data: 'https://shop.brand.test', error: null } }, tables: {
      affiliates: { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@onfile.invalid', status: 'active' },
      entities: { title: 'Brand A' },
      affiliate_codes: [{ code: 'PAT10', starts_on: '2026-01-01', ends_on: null, status: 'active' }],
      affiliate_links: [],
    } });
    const c = caller({ gate: { data: null, error: { message: 'should not be asked' } } });
    const h = createInviteHandler({ service: svc, userClientFor: () => c.client, siteUrl: 'https://app.test', resendKey: 're_x', serviceKey: 'svc-key', fetchImpl: mail.fetchImpl });
    return { mail, svc, c, h };
  };
  // A sweep (no code_id) from anyone but the service key: refused, nothing claimed.
  let k = mk();
  let res = await k.h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer anon.key' }));
  assert.equal(res.status, 401);
  assert.ok(!k.svc.log.some((x) => x.name === 'affiliate_claim_code_notices'), 'a stranger cannot sweep every company');
  res = await k.h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer svc-keyX' }));
  assert.equal(res.status, 401, 'a near-miss key is refused');
  // The sweep with the service key claims and mails.
  k = mk();
  res = await k.h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer svc-key' }));
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).delivered, [{ code_id: CODE, email: 'sent' }]);
  assert.equal(k.mail.sent.length, 1);
  assert.equal(k.mail.sent[0].body.to?.[0] ?? k.mail.sent[0].body.to, 'pat@onfile.invalid', 'mailed to the address on file');
  assert.match(k.mail.sent[0].body.subject, /PAT10 is live/);
  assert.ok(k.mail.sent[0].body.html.includes('https://shop.brand.test/discount/PAT10'), 'the live email carries the code link');
  assert.equal(k.c.calls.length, 0, 'the staff gate is never consulted');
  // One code, no session (the mcp kick): claims only that code.
  k = mk();
  res = await k.h(post({ action: 'deliver_code_notices', code_id: CODE }, { Authorization: 'Bearer anon.key' }));
  assert.equal(res.status, 200);
  const claim = k.svc.log.find((x) => x.name === 'affiliate_claim_code_notices');
  assert.equal(claim.args.p_code, CODE, 'scoped to the one code');
  // A paused rep is not mailed.
  k = mk();
  k.svc.from = ((orig) => (t) => (t === 'affiliates' ? fakeService({ tables: { affiliates: { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@onfile.invalid', status: 'paused' } } }).from(t) : orig(t)))(k.svc.from);
  res = await k.h(post({ action: 'deliver_code_notices', code_id: CODE }, { Authorization: 'Bearer anon.key' }));
  assert.deepEqual((await res.json()).delivered, [{ code_id: CODE, email: 'skipped' }]);
  assert.equal(k.mail.sent.length, 0);
});

await test('invite: code notices -- a different but genuine service key may sweep; Auth decides, and any doubt refuses', async () => {
  // The nightly workflow's key and the runtime's injected key are both service
  // keys but not the same string; comparing bytes refused every sweep from the
  // first run. Auth answers instead, and only for a sweep that missed the fast path.
  const notice = { code_id: '3f000000-0000-4000-8000-000000000009', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, code: 'PAT10' };
  const mk = (probe) => {
    const mail = fakeResend();
    const asked = [];
    const svc = fakeService({ rpc: { ...noSuppression, affiliate_claim_code_notices: { data: [notice], error: null },
      affiliate_program_store_url: { data: 'https://shop.brand.test', error: null } }, tables: {
      affiliates: { id: AFF, program_id: PROG, display_name: 'Pat', contact_email: 'pat@onfile.invalid', status: 'active' },
      entities: { title: 'Brand A' },
      affiliate_codes: [{ code: 'PAT10', starts_on: '2026-01-01', ends_on: null, status: 'active' }],
      affiliate_links: [],
    } });
    const c = caller({ gate: { data: null, error: { message: 'should not be asked' } } });
    const h = createInviteHandler({ service: svc, userClientFor: () => c.client, siteUrl: 'https://app.test', resendKey: 're_x', serviceKey: 'svc-key',
      fetchImpl: mail.fetchImpl, isServiceToken: async (t) => { asked.push(t); return probe(t); } });
    return { mail, svc, h, asked };
  };
  const claimed = (k) => k.svc.log.some((x) => x.name === 'affiliate_claim_code_notices');

  let k = mk((t) => t === 'other-genuine-key');
  let res = await k.h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer other-genuine-key' }));
  assert.equal(res.status, 200, 'a genuine service key that is not byte-identical sweeps');
  assert.deepEqual(k.asked, ['other-genuine-key'], 'Auth is asked about exactly the presented key');
  assert.equal(k.mail.sent.length, 1);

  k = mk(() => false);
  res = await k.h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer anon.key' }));
  assert.equal(res.status, 401, 'a key Auth does not admit is refused');
  assert.ok(!claimed(k), 'and nothing is claimed');

  k = mk(() => { throw new Error('auth down'); });
  res = await k.h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer anon.key' }));
  assert.equal(res.status, 401, 'a probe that fails refuses');
  assert.ok(!claimed(k));

  k = mk(() => 'yes');
  res = await k.h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer anon.key' }));
  assert.equal(res.status, 401, 'only a literal true admits');

  // The fast path and the one-code kick never reach Auth.
  k = mk(() => true);
  res = await k.h(post({ action: 'deliver_code_notices' }, { Authorization: 'Bearer svc-key' }));
  assert.equal(res.status, 200);
  assert.equal(k.asked.length, 0, 'the runtime key matches without asking');
  k = mk(() => true);
  res = await k.h(post({ action: 'deliver_code_notices', code_id: notice.code_id }, { Authorization: 'Bearer anon.key' }));
  assert.equal(res.status, 200);
  assert.equal(k.asked.length, 0, 'a one-code kick is not a sweep and is never probed');
});

await test('mcp: marking a code created kicks the live notice once; a replay or refusal does not', async () => {
  const { createMcpHandler } = await load('mcp', 'handler.mjs');
  const CODE = '3f000000-0000-4000-8000-000000000009';
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const GRANT = `Bearer ${b64({ alg: 'ES256' })}.${b64({ sub: '11111111-1111-4111-8111-111111111111', role: 'silo_integration', client_id: 'app' })}.sig`;
  const run = async (markReply) => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null, auth: init?.headers?.Authorization });
      if (String(url).includes('/rpc/silo_api_mark_code_created')) return new Response(JSON.stringify(markReply.body), { status: markReply.status });
      if (String(url).includes('/functions/v1/affiliate-invite')) return new Response('{}', { status: 200 });
      if (String(url).includes('/rpc/silo_api_scopes')) return new Response(JSON.stringify(['codes:create']), { status: 200 });
      return new Response(JSON.stringify({}), { status: 200 });
    };
    const h = createMcpHandler({ env: { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon-k' }, fetchImpl });
    await h(new Request('https://db.test/functions/v1/mcp', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: GRANT, accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mark_affiliate_code_created', arguments: { code_id: CODE, shopify_discount_id: 'gid://shopify/DiscountCodeNode/123' } } }) }));
    return calls.filter((c) => c.url.includes('/functions/v1/affiliate-invite'));
  };
  const first = await run({ status: 200, body: { code_id: CODE, code: 'PAT10', status: 'active', replayed: false } });
  assert.equal(first.length, 1, 'a fresh mark kicks the notice');
  assert.deepEqual(first[0].body, { action: 'deliver_code_notices', code_id: CODE });
  assert.equal(first[0].auth, 'Bearer anon-k', 'the public key, never the grant token or a service key');
  assert.equal((await run({ status: 200, body: { code_id: CODE, status: 'active', replayed: true } })).length, 0, 'a replay sends nothing new');
  assert.equal((await run({ status: 400, body: { message: 'not pending' } })).length, 0, 'a refused mark sends nothing');
});

// ── the rep's own photo (20261111020000) ─────────────────────────────────
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
function photoSvc({ purpose = 'portal', affiliate = {}, prospect = null, failRead = false, failWrite = false } = {}) {
  const row = { photo_url: null, photo_hidden: false, from_prospect_id: PROSPECT, ...affiliate };
  return fakeService({
    rpc: { affiliate_portal_resolve: { data: [resolvedRow({ purpose })], error: null },
      affiliate_portal_statement: { data: { currency: 'USD', totals: {} }, error: null } },
    tables: {
      affiliates: ({ op, filters, payload }) => {
        if (op === 'update') {
          if (failWrite) return { __error: { code: '42703', message: 'column "photo_hidden" does not exist' } };
          if (filters.id !== AFF || filters.company_entity_id !== CO) return [];
          Object.assign(row, payload); return [{ id: AFF }];
        }
        return failRead ? { __error: { code: '42703', message: 'column "photo_url" does not exist' } } : { ...row };
      },
      affiliate_prospects: ({ filters }) => (filters.id === PROSPECT && filters.company_entity_id === CO ? prospect : null),
    },
  });
}
let tick = 0;
const portalCall = async (svc, body) => { const r = await createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: '', now: () => new Date(Date.UTC(2026, 10, 11) + (tick += 1000)) })(post({ token: TOKEN, ...body })); return { status: r.status, body: await r.json() }; };
const OWN = (name) => `https://ref.supabase.co/storage/v1/object/public/affiliate-feed-images/${CO}/affiliate-photos/${AFF}-${name}.jpg`;

await test('portal photo: a joined rep saves a JPEG on their OWN record, whatever the request names', async () => {
  const svc = photoSvc();
  const out = await portalCall(svc, { action: 'photo', image: JPEG, affiliate_id: AFF2, company_id: 'other' });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(svc.uploads.length, 1);
  assert.equal(svc.uploads[0].bucket, 'affiliate-feed-images');
  assert.match(svc.uploads[0].path, new RegExp(`^${CO}/affiliate-photos/${AFF}-\\d+-[A-Za-z0-9_-]{8}\\.jpg$`), 'a new object for each upload, in the link\'s own folder');
  assert.equal(svc.uploads[0].opts.upsert, false, 'never overwrites the photo being shown');
  const upd = svc.log.find((c) => c.table === 'affiliates' && c.op === 'update');
  assert.deepEqual([upd.filters.id, upd.filters.company_entity_id], [AFF, CO], 'the link decides whose photo it is');
  assert.equal(upd.payload.photo_hidden, false);
  assert.equal(upd.payload.photo_url, `https://ref.supabase.co/storage/v1/object/public/affiliate-feed-images/${svc.uploads[0].path}`);
  assert.deepEqual(svc.removed, [], 'nothing of the rep\'s to retire yet');
  assert.equal(out.body.photo_url, upd.payload.photo_url);
});

await test('portal photo: a signup link, a non-JPEG and an oversize photo are refused with nothing stored', async () => {
  const signup = photoSvc({ purpose: 'signup' });
  assert.equal((await portalCall(signup, { action: 'photo', image: JPEG })).status, 400);
  const png = photoSvc();
  assert.equal((await portalCall(png, { action: 'photo', image: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]).toString('base64') })).status, 400);
  assert.equal((await portalCall(png, { action: 'photo', image: 'not base64!' })).status, 400);
  const big = photoSvc();
  const bytes = Buffer.alloc(300_001, 7); bytes[0] = 0xff; bytes[1] = 0xd8; bytes[2] = 0xff;
  assert.equal((await portalCall(big, { action: 'photo', image: bytes.toString('base64') })).status, 413);
  for (const s of [signup, png, big]) {
    assert.equal(s.uploads.length, 0, 'nothing uploaded');
    assert.ok(!s.log.some((c) => c.table === 'affiliates' && c.op === 'update'), 'nothing written');
  }
  const other = fakeService();
  const r = await createPortalHandler({ service: other, siteUrl: 'https://app.test', resendKey: '' })(post({ action: 'resolve', token: TOKEN, pad: 'x'.repeat(20000) }));
  assert.equal(r.status, 413, 'only the photo action may send a large body');
  assert.equal(other.log.length, 0);
});

await test('portal photo: removing hides it (no found photo comes back) and deletes only the copy it replaced', async () => {
  const svc = photoSvc({ affiliate: { photo_url: OWN('old') } });
  const out = await portalCall(svc, { action: 'photo', remove: true });
  assert.equal(out.status, 200);
  const upd = svc.log.find((c) => c.table === 'affiliates' && c.op === 'update');
  assert.deepEqual([upd.payload.photo_url, upd.payload.photo_hidden], [null, true]);
  assert.deepEqual(svc.removed, [`affiliate-feed-images/${CO}/affiliate-photos/${AFF}-old.jpg`]);
  const found = photoSvc({ affiliate: { photo_url: 'https://ref.supabase.co/storage/v1/object/public/affiliate-feed-images/c/creator-photos/p.jpg' } });
  await portalCall(found, { action: 'photo', remove: true });
  assert.deepEqual(found.removed, [], 'a photo outside the rep\'s own folder is never deleted');
  const before = photoSvc({ failWrite: true });
  assert.equal((await portalCall(before, { action: 'photo', remove: true })).status, 503, 'before the migration: said, not hidden');
});

await test('portal photo: an older Remove racing a newer upload never deletes the photo now saved', async () => {
  // Remove reads the saved photo and is held after its update; an upload
  // then lands; the Remove finishes. The upload's photo must survive.
  const svc = photoSvc({ affiliate: { photo_url: OWN('a') } });
  const realRemove = svc.storage.from;
  let release; const held = new Promise((r) => { release = r; }); let first = true;
  svc.storage.from = (b) => { const o = realRemove(b); const rm = o.remove; o.remove = async (p) => { if (first) { first = false; await held; } return rm(p); }; return o; };
  const removing = portalCall(svc, { action: 'photo', remove: true });
  await new Promise((r) => setTimeout(r, 20));
  const up = await portalCall(svc, { action: 'photo', image: JPEG });
  release(); await removing;
  const newPath = svc.uploads[0].path;
  assert.equal(up.body.photo_url, `https://ref.supabase.co/storage/v1/object/public/affiliate-feed-images/${newPath}`);
  assert.ok(!svc.removed.includes(`affiliate-feed-images/${newPath}`), 'the photo the upload saved is still there');
  assert.ok(svc.removed.every((p) => p === `affiliate-feed-images/${CO}/affiliate-photos/${AFF}-a.jpg`), 'only the photo each request replaced is deleted');
});

await test('portal statement: the photo is the rep\'s own, else the one SILO found, never one they removed', async () => {
  const found = { evidence: { profile_image_url: 'https://ref.supabase.co/storage/v1/object/public/affiliate-feed-images/c/creator-photos/p.jpg?v=1', profile_image_stored: true } };
  const own = 'https://ref.supabase.co/storage/v1/object/public/affiliate-feed-images/c/affiliate-photos/a.jpg?v=2';
  const st = async (o) => (await portalCall(photoSvc(o), { action: 'statement' })).body;
  assert.deepEqual([(await st({ affiliate: { photo_url: own }, prospect: found })).photo_url, (await st({ affiliate: { photo_url: own } })).photo_own], [own, true]);
  assert.equal((await st({ prospect: found })).photo_url, found.evidence.profile_image_url, 'never touched: the found photo');
  assert.equal((await st({ prospect: found })).photo_own, false);
  assert.equal((await st({ affiliate: { photo_hidden: true }, prospect: found })).photo_url, null, 'removed stays removed');
  assert.equal((await st({ prospect: { evidence: { profile_image_url: 'https://cdn.instagram.test/x.jpg' } } })).photo_url, null, 'only a copy SILO keeps, not an expiring platform link');
  assert.equal((await st({ affiliate: { photo_url: 'http://plain.test/a.jpg' } })).photo_url, null, 'only https');
  assert.equal((await st({ failRead: true, prospect: found })).photo_url, null, 'before the migration: no photo, no error');
});

await test('the mail module ships byte-identical in both functions', async () => {
  const a = await readFile(new URL('supabase/functions/affiliate-portal/affiliate-mail.mjs', ROOT), 'utf8');
  const b = await readFile(new URL('supabase/functions/affiliate-invite/affiliate-mail.mjs', ROOT), 'utf8');
  assert.equal(b, a, 'edit affiliate-portal/affiliate-mail.mjs and re-copy it into affiliate-invite');
});

await test('the mail module refuses any kind outside the transactional set', async () => {
  const { sendAffiliateMail } = await import(new URL('supabase/functions/affiliate-portal/affiliate-mail.mjs', ROOT));
  await assert.rejects(sendAffiliateMail({ service: fakeService() }, { companyId: CO, kind: 'outreach', to: 'x@y.invalid' }), /unknown/);
});

// ── affiliate content (20261117050000) ──────────────────────────────────
const CID = '0b0b0b0b-0000-4000-8000-000000000001';
function contentSvc({ purpose = 'portal' } = {}) {
  return fakeService({
    rpc: {
      affiliate_portal_resolve: { data: [resolvedRow({ purpose })], error: null },
      affiliate_portal_content_start: (args) => (args.p_kind === 'link'
        ? { data: { id: CID, state: 'submitted' }, error: null }
        : { data: { id: CID, state: 'uploading', path: `${CID}/content.mp4` }, error: null }),
      affiliate_portal_content_finish: { data: { id: CID, state: 'submitted' }, error: null },
      affiliate_portal_content: { data: { bonus_cents: 2500, currency: 'USD', items: [] }, error: null },
      affiliate_portal_content_answer: (args) => ({ data: { id: args.p_id, offer_state: args.p_accept ? 'accepted' : 'declined', state: args.p_accept ? 'used' : 'submitted' }, error: null }),
    },
  });
}

await test('portal content: a file is signed for the path the database chose, never one the request names', async () => {
  const svc = contentSvc();
  const out = await portalCall(svc, { action: 'content_start', kind: 'file', file_type: 'video/mp4', file_bytes: 1234, path: `${CO}/evil.mp4`, caption: 'Reel' });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.deepEqual(svc.signed, [{ bucket: 'affiliate-content', path: `${CID}/content.mp4` }]);
  assert.match(out.body.upload_url, /\/upload\/sign\/affiliate-content\//);
  const call = svc.log.find((x) => x.name === 'affiliate_portal_content_start');
  assert.equal(call.args.p_kind, 'file'); assert.equal(call.args.p_file_bytes, 1234); assert.equal(call.args.p_link_url, null);
  assert.ok(call.args.p_token_hash && call.args.p_token_hash !== TOKEN, 'only the hash reaches the database');
});

await test('portal content: a link needs no upload; finish and list go to the database by token', async () => {
  const svc = contentSvc();
  const out = await portalCall(svc, { action: 'content_start', kind: 'link', link_url: 'https://www.tiktok.com/@x/video/1' });
  assert.equal(out.status, 200); assert.equal(out.body.state, 'submitted'); assert.equal(svc.signed.length, 0);
  assert.equal((await portalCall(svc, { action: 'content_start', kind: 'pdf' })).status, 400, 'an unknown kind is refused');
  assert.equal((await portalCall(svc, { action: 'content_finish', id: 'not-a-uuid' })).status, 400);
  const fin = await portalCall(svc, { action: 'content_finish', id: CID });
  assert.equal(fin.body.state, 'submitted');
  const list = await portalCall(svc, { action: 'content' });
  assert.equal(list.body.bonus_cents, 2500);
});

await test('portal content: an offer is answered by token, with a real yes or no only', async () => {
  const svc = contentSvc();
  const yes = await portalCall(svc, { action: 'content_answer', id: CID, accept: true, offer_cents: 35000, affiliate_id: AFF2 });
  assert.equal(yes.status, 200); assert.equal(yes.body.offer_state, 'accepted');
  const call = svc.log.find((x) => x.name === 'affiliate_portal_content_answer');
  assert.deepEqual(Object.keys(call.args).sort(), ['p_accept', 'p_id', 'p_offer_cents', 'p_token_hash'], 'nothing in the request names whose post it is');
  assert.equal(call.args.p_offer_cents, 35000, 'the price the affiliate saw goes to the database to compare');
  assert.equal((await portalCall(svc, { action: 'content_answer', id: CID, accept: true })).status, 400, 'no price shown, no answer');
  assert.equal(call.args.p_accept, true);
  assert.equal((await portalCall(svc, { action: 'content_answer', id: CID, accept: 'yes', offer_cents: 1 })).status, 400, 'a non-boolean answer is refused');
  assert.equal((await portalCall(svc, { action: 'content_answer', id: 'x', accept: false })).status, 400);
  const signup = contentSvc({ purpose: 'signup' });
  assert.equal((await portalCall(signup, { action: 'content_answer', id: CID, accept: true, offer_cents: 1 })).status, 400, 'a signup link cannot answer');
  assert.ok(!signup.log.some((x) => x.name === 'affiliate_portal_content_answer'));
});

await test('portal content: a signup link (not yet joined) cannot share content', async () => {
  const svc = contentSvc({ purpose: 'signup' });
  const out = await portalCall(svc, { action: 'content_start', kind: 'link', link_url: 'https://x.test/p' });
  assert.equal(out.status, 400);
  assert.ok(!svc.log.some((x) => x.name === 'affiliate_portal_content_start'), 'nothing reached the database');
});

await test('mail: the brand logo and the program rep sign off every affiliate email; neither is invented when missing', async () => {
  const LOGO = 'https://abc.supabase.co/storage/v1/object/public/company-logos/549324ed-6e36-45c9-bf7b-b9dbb253d6fc/logo-1794295341729.png';
  const base = renderMailP({ brand: 'Brand A', heading: 'Hi', paragraphs: ['x'], code: 'PAT10', codeNote: '10% off' });
  const on = brandMailP(base, { brand: 'Brand A', rep: { name: 'Robin', email: 'robin@brand.invalid' }, logoUrl: LOGO });
  assert.equal(on.html.split(LOGO).length - 1, 2, 'logo at the top and on the sign-off');
  assert.ok(on.html.includes('Questions? Robin') && on.html.includes('href="mailto:robin@brand.invalid"'), 'names the rep and their email');
  assert.ok(/Questions\? Robin, robin@brand\.invalid$/.test(on.text), 'plain text names the rep too');
  assert.ok(!on.html.includes('<!--silo:'), 'no mark is left behind');
  const off = brandMailP(base, { brand: 'Brand A' });
  assert.ok(!off.html.includes('<img') && !off.html.includes('Questions?') && !off.html.includes('<!--silo:'), 'no rep, no logo: nothing invented');
  // Through the real sender: the program owner is the rep, the logo comes from Settings; a foreign address is refused.
  for (const [logo, expect] of [[LOGO, true], ['https://evil.test/logo.png', false]]) {
    const mail = fakeResend();
    const svc = fakeService({ rpc: { ...noSuppression }, tables: { affiliate_programs: { owner_user_id: 'u1' }, profiles: { email: 'robin@brand.invalid', name: 'Robin' }, company_settings: { logo_url: logo } } });
    await sendAffiliateMailP({ service: svc, resendKey: 're_x', fetchImpl: mail.fetchImpl }, { companyId: CO, programId: PROG, kind: 'earnings', to: 'pat@onfile.invalid', subject: 's', ...base });
    assert.equal(mail.sent[0].body.reply_to, 'robin@brand.invalid', 'replies reach the rep');
    assert.ok(mail.sent[0].body.html.includes('Questions? Robin'));
    assert.equal(mail.sent[0].body.html.includes(logo), expect, expect ? 'Settings logo used' : 'an address outside company-logos is never shown');
  }
});

await test('portal: the public apply page learns the brand and offer only for an active, open program', async () => {
  const prog = { name: 'Creators', status: 'active', intake_mode: 'open', commission_kind: 'fixed_per_order', commission_percent: null, commission_fixed_cents: 500, currency: 'USD', default_discount_percent: 10, seeding_enabled: true, seed_discount_percent: 50 };
  const ask = async (p, extra = {}) => {
    const svc = fakeService({ tables: { affiliate_programs: p, entities: { title: 'Brand A' }, company_settings: null } });
    const h = createPortalHandler({ service: svc, siteUrl: 'https://app.test', resendKey: null, fetchImpl: fakeResend().fetchImpl });
    const res = await h(post({ action: 'program_info', company_id: CO, program: 'creators', ...extra }));
    return { status: res.status, body: await res.json() };
  };
  const open = await ask(prog);
  assert.equal(open.status, 200);
  assert.equal(open.body.open, true);
  assert.equal(open.body.brand, 'Brand A');
  assert.deepEqual(open.body.perks, ['$5.00 per order', '10% off code for your audience', '50% off products for you']);
  for (const p of [{ ...prog, intake_mode: 'invite_only' }, { ...prog, status: 'paused' }, null]) {
    const r = await ask(p);
    assert.deepEqual(r.body, { open: false }, 'closed, paused and missing look the same');
  }
  assert.deepEqual((await ask(prog, { company_id: 'nope' })).body, { open: false });
});

await test('invite: the two-hourly run tells a rep their code is paused, back on or ended -- once, and only what is true', async () => {
  const R = (n) => `3f000000-0000-4000-8000-0000000000d${n}`;
  // What the database handed over (affiliate_claim_status_notices), and
  // where each rep is by the time the email is written.
  const claims = [
    { affiliate_id: R(1), company_entity_id: CO, program_id: PROG, was: null, now_state: 'paused', has_code: true },
    { affiliate_id: R(2), company_entity_id: CO, program_id: PROG, was: 'paused', now_state: 'active', has_code: true },
    { affiliate_id: R(3), company_entity_id: CO, program_id: PROG, was: 'active', now_state: 'terminated', has_code: true },
    { affiliate_id: R(4), company_entity_id: CO, program_id: PROG, was: null, now_state: 'paused', has_code: false },
    { affiliate_id: R(5), company_entity_id: CO, program_id: PROG, was: null, now_state: 'paused', has_code: true },
    { affiliate_id: R(6), company_entity_id: CO, program_id: PROG, was: 'terminated', now_state: 'active', has_code: true },
    { affiliate_id: R(7), company_entity_id: CO, program_id: PROG, was: 'active', now_state: 'paused', has_code: true },
  ];
  const reps = {
    [R(1)]: { status: 'paused', resume_on: '2026-12-12', display_name: 'Pat <b>' },
    [R(2)]: { status: 'active', resume_on: null, display_name: 'Sam' },
    [R(3)]: { status: 'terminated', resume_on: null, display_name: 'Kim' },
    [R(4)]: { status: 'paused', resume_on: null, display_name: 'No Code' },
    [R(5)]: { status: 'active', resume_on: null, display_name: 'Flipped Back' },   // resumed since the claim
    [R(6)]: { status: 'active', resume_on: null, display_name: 'Rejoined' },
    [R(7)]: { status: 'paused', resume_on: null, display_name: 'Open Ended' },
  };
  let handed = 0;
  const svc = fakeService({
    rpc: { ...noSuppression,
      affiliate_claim_status_notices: () => { handed += 1; return { data: handed === 1 ? claims : [], error: null }; },
      affiliate_portal_issue_mailed_token: { data: null, error: null },
      affiliate_claim_payout_detail_asks: { data: [], error: null },
      silo_company_timezone: { data: 'America/Los_Angeles', error: null } },
    tables: {
      affiliates: ({ op, filters }) => {
        if (op !== 'select') return null;
        if (filters.__or) return [];   // the schedule walk: no days set
        const r = reps[filters.id];
        return r ? { id: filters.id, program_id: PROG, contact_email: `${filters.id.slice(-2)}@onfile.invalid`, ...r } : null;
      },
      entities: { title: 'Brand A' },
    },
  });
  const mail = fakeResend();
  const h = createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', serviceKey: 'svc-key', fetchImpl: mail.fetchImpl });
  // Not a staff session, not a stranger: every company in one walk needs the service key.
  const refused = await h(post({ action: 'apply_code_schedules' }, { Authorization: 'Bearer staff.jwt' }));
  assert.equal(refused.status, 401);
  assert.equal(mail.sent.length, 0);
  assert.equal(handed, 0, 'nothing was claimed for a caller who may not send');

  const out = await (await h(post({ action: 'apply_code_schedules' }, { Authorization: 'Bearer svc-key' }))).json();
  assert.deepEqual(out.status_notices.map((x) => [x.affiliate_id, x.what ?? null, x.email]), [
    [R(1), 'paused', 'sent'], [R(2), 'resumed', 'sent'], [R(3), 'ended', 'sent'],
    [R(4), null, 'skipped'], [R(5), null, 'skipped'], [R(6), null, 'skipped'], [R(7), 'paused', 'sent'],
  ]);
  assert.equal(mail.sent.length, 4);
  const [paused, resumed, ended, open] = mail.sent.map((m) => m.body);
  assert.equal(paused.subject, 'Brand A: your code is paused');
  assert.match(paused.html, /paused until <strong>December 12, 2026<\/strong>/);
  assert.match(paused.html, /Hi Pat &lt;b&gt;/, 'the name is escaped');
  assert.match(paused.html, /portal\.html\?t=/, 'it points back at the portal');
  assert.deepEqual(paused.to, ['d1@onfile.invalid']);
  assert.equal(resumed.subject, 'Brand A: your code is back on');
  assert.match(resumed.html, /portal\.html\?t=/);
  assert.equal(ended.subject, 'Brand A: your code has ended');
  assert.ok(!/portal\.html\?t=/.test(ended.html), 'an ended rep is not handed a new way in');
  assert.match(open.html, /paused for now/);
  assert.match(open.html, /We will email you when it is back on/);
  // Logged under its own kind, for the right rep.
  const logged = svc.log.filter((l) => l.kind === 'table' && l.table === 'affiliate_notifications' && l.op === 'insert').map((l) => [l.payload.kind, l.payload.affiliate_id, l.payload.status]);
  assert.deepEqual(logged, [['code_status', R(1), 'sent'], ['code_status', R(2), 'sent'], ['code_status', R(3), 'sent'], ['code_status', R(7), 'sent']]);
  // The portal links are mailed (bound) ones, for the three who get one.
  const minted = svc.log.filter((l) => l.kind === 'rpc' && l.name === 'affiliate_portal_issue_mailed_token').map((l) => l.args.p_affiliate_id);
  assert.deepEqual(minted, [R(1), R(2), R(7)]);

  // The rep who moved again is put back to what they were last really told,
  // so the next run does not announce "back on" to someone never told "paused".
  const putBack = svc.log.filter((l) => l.kind === 'table' && l.table === 'affiliates' && l.op === 'update');
  assert.deepEqual(putBack.map((l) => [l.filters.id, l.filters.status_notice_state, l.payload]), [[R(5), 'paused', { status_notice_state: null }]]);

  // A later page of the same run does not claim again; the next run finds nothing.
  const page2 = await (await h(post({ action: 'apply_code_schedules', after: R(1) }, { Authorization: 'Bearer svc-key' }))).json();
  assert.equal(page2.status_notices, null);
  const next = await (await h(post({ action: 'apply_code_schedules' }, { Authorization: 'Bearer svc-key' }))).json();
  assert.deepEqual(next.status_notices, []);
  assert.equal(mail.sent.length, 4);

  // A claim that cannot be read does not fail the schedule run.
  const broken = fakeService({ rpc: { affiliate_claim_status_notices: { data: null, error: { message: 'boom' } } }, tables: { affiliates: () => [] } });
  const hb = createInviteHandler({ service: broken, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', serviceKey: 'svc-key', fetchImpl: mail.fetchImpl });
  const res = await hb(post({ action: 'apply_code_schedules' }, { Authorization: 'Bearer svc-key' }));
  assert.equal(res.status, 200);
  // One claim failing does not stop the other: the status notices report null
  // (unreadable) while the payout asks still run and find nobody.
  assert.deepEqual(await res.json(), { results: [], next: null, status_notices: null, payout_detail_asks: [] });
});

// ── A company's own words (20261215210000) ────────────────────────────────
const P2 = '3f000000-0000-4000-8000-0000000000f2';
const inviteWith = (copyRows) => {
  const mail = fakeResend();
  const svc = fakeService({ rpc: { ...noSuppression, affiliate_issue_access_token: { data: 'tok-1', error: null } },
    tables: {
      affiliate_prospects: ({ op }) => (op === 'select' ? { id: PROSPECT, program_id: PROG, display_name: 'Pat <b>', platform: 'youtube', handle: '@pat', profile_url: null, contact_email: 'pat@x.invalid', status: 'approved', source: 'manual' } : null),
      affiliates: ({ op }) => (op === 'select' ? null : { id: AFF, status: 'invited' }),
      entities: { title: 'Brand A' },
      affiliate_programs: { name: 'Creators' },
      affiliate_email_templates: ({ filters }) => copyRows.filter((r) => filters.kind === r.kind),
    } });
  const h = createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl, makeToken: () => 'S'.repeat(43) });
  return { mail, svc, run: async () => (await h(authed({ action: 'signup_link', prospect_id: PROSPECT, email: true }))).json() };
};

await test('copy: the invite goes out in the company\'s words, with the program\'s over the company\'s, and SILO\'s link and footer kept', async () => {
  const t = inviteWith([
    { kind: 'signup_invite', program_id: null, subject: '{name}, rep {brand}?', heading: 'Company heading', body: 'Hey {name} <script>x</script>\n\nJoin {program}. {nope}', cta_label: 'Sign me up', enabled: false },
    { kind: 'signup_invite', program_id: P2, subject: 'Other program', heading: 'Other', body: 'Other', cta_label: 'Other', enabled: true },
    { kind: 'signup_invite', program_id: PROG, subject: null, heading: 'Program heading', body: null, cta_label: null, enabled: true },
  ]);
  const body = await t.run();
  assert.equal(body.emailed, true, 'an invite is never turned off, whatever a row says');
  const m = t.mail.sent[0].body;
  assert.equal(m.subject, 'Pat <b>, rep Brand A?', 'the company subject, its tags filled');
  assert.match(m.html, /Program heading/, 'the program\'s heading beats the company\'s');
  assert.ok(!m.html.includes('Company heading') && !m.html.includes('Other'), 'another program\'s words never leak in');
  assert.match(m.html, /Hey Pat &lt;b&gt; &lt;script&gt;x&lt;\/script&gt;/, 'their words are text, never markup');
  assert.match(m.html, /Join Creators\. </, 'the program tag is filled; an unknown tag reads as nothing');
  assert.match(m.html, />Sign me up</, 'their button label');
  assert.ok(m.html.includes('join.html?t=' + 'S'.repeat(43)), 'the button still carries the personal link');
  assert.match(m.html, /works for 14 days/, 'SILO\'s footer stays');
  assert.ok(t.svc.log.some((l) => l.table === 'affiliate_email_templates' && l.filters.company_entity_id === CO), 'read for the caller\'s company');
});

await test('copy: no saved words, or an unreadable table, sends SILO\'s', async () => {
  for (const rows of [[], { __error: { message: 'relation does not exist' } }]) {
    const t = inviteWith([]);
    if (!Array.isArray(rows)) t.svc.from = ((orig) => (tb) => (tb === 'affiliate_email_templates' ? { select() { return this; }, eq() { return this; }, then(r) { r({ data: null, error: rows.__error }); } } : orig(tb)))(t.svc.from);
    await t.run();
    assert.equal(t.mail.sent[0].body.subject, "Brand A: you're invited to our affiliate program");
  }
});

await test('copy: an email turned off is recorded as skipped and not sent', async () => {
  const due = [{ affiliate_id: AFF, company_entity_id: CO, program_id: PROG, display_name: 'Pat', contact_email: 'pat@onfile.invalid', brand: 'Brand A' }];
  let handed = 0;
  const svc = fakeService({
    rpc: { ...noSuppression,
      affiliate_claim_status_notices: { data: [], error: null },
      affiliate_claim_payout_detail_asks: () => { handed += 1; return { data: handed === 1 ? due : [], error: null }; },
      affiliate_portal_issue_mailed_token: { data: null, error: null },
    },
    tables: { affiliates: ({ filters }) => (filters.__or ? [] : null), entities: { title: 'Brand A' },
      affiliate_email_templates: [{ program_id: null, subject: null, heading: null, body: null, cta_label: null, enabled: false }] },
  });
  const mail = fakeResend();
  const h = createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', serviceKey: 'svc-key', fetchImpl: mail.fetchImpl });
  const out = await (await h(post({ action: 'apply_code_schedules' }, { Authorization: 'Bearer svc-key' }))).json();
  assert.equal(mail.sent.length, 0, 'nothing went to Resend');
  assert.equal(out.payout_detail_asks[0].email, 'skipped');
  const rec = svc.log.find((l) => l.table === 'affiliate_notifications' && l.op === 'insert');
  assert.equal(rec?.payload?.reason, 'turned off in Settings');
});

await test('copy: the editor\'s preview and test mail -- the caller\'s own address only, never logged as an affiliate email', async () => {
  const mail = fakeResend();
  const svc = fakeService({ rpc: noSuppression, tables: { entities: { title: 'Brand A' }, affiliate_programs: { name: 'Creators' } } });
  svc.auth.getUser = async () => ({ data: { user: { id: 'staff-user', email: 'me@brand.invalid' } }, error: null });
  const h = createInviteHandler({ service: svc, userClientFor: () => caller().client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl });
  const defs = await (await h(authed({ action: 'copy_defaults' }))).json();
  assert.ok(defs.kinds.some((k) => k.kind === 'signup_invite' && k.required && k.tags.includes('name')));
  assert.ok(defs.kinds.some((k) => k.kind === 'earnings' && !k.required));
  const pv = await (await h(authed({ action: 'copy_preview', kind: 'earnings', program_id: PROG, draft: { heading: 'Nice one {name}', body: 'Hi <i>{name}</i>' } }))).json();
  assert.match(pv.html, /Nice one Jordan/);
  assert.match(pv.html, /Hi &lt;i&gt;Jordan&lt;\/i&gt;/);
  assert.equal(mail.sent.length, 0, 'a preview sends nothing');
  const sent = await (await h(authed({ action: 'copy_preview', kind: 'earnings', program_id: PROG, send: true, to: 'someone@else.invalid', draft: {} }))).json();
  assert.equal(sent.email, 'sent');
  assert.deepEqual(mail.sent.map((x) => x.body.to), [['me@brand.invalid']], 'only to the caller\'s own login');
  assert.match(mail.sent[0].body.subject, /^\[Test\] Brand A: you earned/);
  assert.ok(!svc.log.some((l) => l.table === 'affiliate_notifications'), 'a test is not an affiliate email');
  assert.equal((await h(authed({ action: 'copy_preview', kind: 'nope' }))).status, 400);
  const scoped = createInviteHandler({ service: svc, userClientFor: () => caller({ scope: false }).client, siteUrl: 'https://app.test', resendKey: 're_x', fetchImpl: mail.fetchImpl });
  assert.equal((await scoped(authed({ action: 'copy_preview', kind: 'earnings', program_id: PROG }))).status, 403, 'another program\'s preview is refused');
});

console.log(`\naffiliate-edge: ${passed} passed`);
