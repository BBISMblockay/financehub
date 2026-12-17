// affiliate-invite -- staff actions that mint affiliate links and send
// affiliates their TRANSACTIONAL mail.
//
// What this function will not do is the point of it:
//   * It never cold-emails a creator SILO FOUND. `signup_link` returns a URL
//     for a person to paste into outreach they send themselves (the export
//     batch carries it). Recruitment mail to someone who never asked is not
//     transactional, and sending it through SILO's provider would put SILO's
//     sending domain behind it. The one invite SILO does mail (`email: true`)
//     goes only to someone a manager added by hand or who applied
//     (INVITE_SOURCES): onboarding, not prospecting (Blake 2026-11-17).
//   * It never takes the company from the request. The company is the
//     caller's own active company, read through their JWT.
//   * It never decides authority itself. The FIRST thing it does is ask the
//     database, as the caller, whether they may manage affiliate programs --
//     a caller-token PostgREST call whose error aborts, which is also what
//     makes the two-step-login and third-party-token hooks apply here
//     (supabase/functions/CLAUDE.md). Only after that does it use the
//     service role, and only to write what the caller was just allowed to.
//
// Actions:
//   signup_link { prospect_id, contact_email?, email? } -> creates the affiliate (invited) if needed,
//                                                   returns a 14-day signup URL; email=true also
//                                                   MAILS it, for INVITE_SOURCES only
//   portal_link { affiliate_id, email? }          -> 90-day portal link. email=true MAILS it to the
//                                                   address on file and returns no URL (see mintMailed);
//                                                   otherwise it returns the URL for the caller to send
//   notify      { affiliate_id, kind: 'codes_and_links' | 'payout_status', payout_id? }
//   create_shopify_codes { code_ids? | code_id } -> SILO makes the waiting (pending) codes in the
//                                                   brand's Shopify itself (shopify-codes.mjs), then mails
//                                                   "your code is live". A staff session: its own company.
//                                                   No session: one code_id only (the portal, right after
//                                                   signup). Service key, no id: every company (nightly).
//   set_shopify_codes_active { code_ids, active } -> pauses (false) or resumes (true) LIVE codes in the
//                                                   brand's Shopify, for a paused or resumed affiliate.
//                                                   The code stays 'active' in SILO either way.
//   apply_code_schedules { after? }             -> applies the affiliates.pause_on / resume_on days that
//                                                   have come due in each company's own timezone, and
//                                                   switches their codes with them. Service key only
//                                                   (the two-hourly run); every company in one walk.
//                                                   Its first page also mails each rep whose code
//                                                   paused, came back or ended since the last run
//                                                   (status_notices; affiliate_claim_status_notices).
//   deliver_code_notices { code_id? }           -> mails "your code is live" for each notice the database
//                                                   owes; no session needed with a code_id, service key without
//   list_shopify_codes { program_id, after?, q? } -> the store's EXISTING discount codes, read only, with
//                                                   whom SILO already holds each for (rep import picker)
//   import_reps { program_id, rows, mode }      -> reps a brand already runs, with the codes those reps
//                                                   already use. mode 'preview' writes nothing; 'commit'
//                                                   creates the prospect, the affiliate and the code, and
//                                                   ADOPTS the live Shopify discount by its id -- never
//                                                   creating, renaming, re-dating or re-rating it. Commission
//                                                   starts on the import day; nothing is backdated
import { sha256hex, randomToken, sendAffiliateMail, renderMail, escapeHtml, formatMoney, affiliateLink, storeLinkFor, pickLinkCode, loadMailCopy, applyMailCopy, renderCopySample, sendTestMail, COPY_DEFAULTS } from './affiliate-mail.mjs';
import { ensureShopifyAccessToken } from './shopify-auth-lib.mjs';
import { pickConnection, pickStores, canMakeCodes, makeCode, endCode, pauseCode, resumeCode, codeWindow, setCodeWindow, storeMatches, productIdForPath, lookupCode, listCodes, SILO_TITLE } from './shopify-codes.mjs';
import { IMPORT_MAX, normalizeRows, codesToLookUp, emailsToMatch, buildPlan, codeInsert, affiliateInsert, prospectInsert, nextFreeCode } from './import-reps.mjs';

// Mail that was not sent ON PURPOSE (see affiliate-mail.mjs): never retried.
const DELIBERATE_SKIPS = new Set(['no address on file', 'address is on the suppression list']);
// A paid-payout email claim older than this was abandoned and may be taken again.
const PAID_CLAIM_STALE_MS = 15 * 60 * 1000;
// Pages of 25 pending codes the nightly sweep walks (createShopifyCodes).
export const SWEEP_PAGES = 8;
// Affiliates per page of the scheduled pause/resume walk (applyCodeSchedules).
export const SCHEDULE_PAGE = 200;

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};
export const SIGNUP_LINK_DAYS = 14;
export const PORTAL_LINK_DAYS = 90;
// How far back the nightly earnings notice looks (a missed night is still covered).
export const EARNINGS_LOOKBACK_H = 72;
// Prospects SILO may email an onboarding invite: added by a manager, applied
// themselves, or brought in on the brand's own list of reps it ALREADY works
// with ('imported', 20261203030000). Never 'serp' / 'ai_research' /
// 'csv_import' -- a creator a search found has not asked to hear from this
// brand, and that is the distinction, not whether a file was involved.
export const INVITE_SOURCES = new Set(['manual', 'applied', 'imported']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A date (YYYY-MM-DD) as the company's own calendar day; UTC when the zone
// is missing or unknown.
export function localDay(at, tz) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at); }
  catch { return at.toISOString().slice(0, 10); }
}
// Constant-time string compare (no early exit on the first differing byte).
export function safeEqual(a, b) {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: corsHeaders });

export function createInviteHandler({ service, userClientFor, siteUrl, resendKey, serviceKey = '', isServiceToken = null, fetchImpl = fetch, now = () => new Date(), makeToken = randomToken, env = {} }) {
  const base = siteUrl.replace(/\/$/, '');

  async function mint({ company, program, purpose, affiliateId, prospectId, days, createdBy }) {
    const raw = makeToken();
    const expires = new Date(now().getTime() + days * 86400000).toISOString();
    const { data, error } = await service.rpc('affiliate_issue_access_token', {
      p_company_entity_id: company, p_program_id: program, p_purpose: purpose,
      p_token_hash: await sha256hex(raw), p_expires_at: expires,
      p_affiliate_id: affiliateId ?? null, p_prospect_id: prospectId ?? null, p_created_by: createdBy,
    });
    if (error) throw new Error(error.message);
    const page = purpose === 'signup' ? 'join' : 'portal';
    return { token_id: data, url: `${base}/v2/affiliates/${page}.html?t=${encodeURIComponent(raw)}`, expires_at: expires };
  }

  // A portal link that will go ONLY to the rep's own address, bound to it by
  // the database (20261110190000) so the portal treats it as mailbox proof
  // and lets that rep move between the brands the same address reps. The
  // caller never sees the raw value -- a link a manager holds is not proof of
  // anything, and that is what `mint` above is for. `mailedTo` is the address
  // this is about to be sent to; the database refuses if it is no longer the
  // affiliate's, so an edit racing the mint aborts it.
  async function mintMailed({ company, program, affiliateId, mailedTo, days }) {
    const raw = makeToken();
    const expires = new Date(now().getTime() + days * 86400000).toISOString();
    const { error } = await service.rpc('affiliate_portal_issue_mailed_token', {
      p_company_entity_id: company, p_program_id: program, p_affiliate_id: affiliateId,
      p_token_hash: await sha256hex(raw), p_expires_at: expires, p_mailed_to: mailedTo,
    });
    if (error) throw new Error(error.message);
    return { url: `${base}/v2/affiliates/portal.html?t=${encodeURIComponent(raw)}`, expires_at: expires };
  }


  // A program's name for a {program} tag in a company's own words. Read only
  // when one is wanted; a failed read is an empty tag, never a failed email.
  async function programName(company, programId) {
    if (!programId) return '';
    try {
      const { data } = await service.from('affiliate_programs').select('name').eq('id', programId).eq('company_entity_id', company).maybeSingle();
      return String(data?.name || '');
    } catch { return ''; }
  }

  // The rep's current codes and links, mailed. Used by the Studio button and
  // by the automatic "your code is live" notice. Returns null when the rep
  // has nothing live to send.
  async function sendCodesAndLinks({ company, a, brand, actor, live = null }) {
    const { data: codes } = await service.from('affiliate_codes').select('code, starts_on, ends_on, status, discount_percent, paused_at, is_link_code, created_at')
      .eq('company_entity_id', company).eq('affiliate_id', a.id).eq('status', 'active');
    const { data: links } = await service.from('affiliate_links').select('destination_url, utm_source, utm_medium, utm_campaign, starts_on, ends_on')
      .eq('company_entity_id', company).eq('affiliate_id', a.id).eq('status', 'active');
    if (!codes?.length && !links?.length) return null;
    const dates = (s, e) => `${s}${e ? ` to ${e}` : ' onward'}`;
    // Links apply the affiliate's code (20261110160000): the store the
    // brand named, or its only Shopify store -- never a guess among several.
    const { data: store } = await service.rpc('affiliate_program_store_url', { p_company: company, p_program: a.program_id });
    // The company's own calendar day, as the portal feed and the Shopify
    // instructions use, not UTC's.
    const { data: tz } = await service.rpc('silo_company_timezone', { p_company_entity_id: company });
    const today = localDay(now(), tz);
    // The same rule the portal feed and Studio use (20261217223500): the code
    // the brand NAMED, else the most recently added live one. Never the latest
    // START date -- a code adopted today can have started last week, which is
    // how a replacement used to lose to the code it replaced.
    const current = pickLinkCode(codes || [], today);
    const shopLink = current ? affiliateLink(store, current.code, '/') : null;
    // Never a code paused on its own: it is off at checkout, so naming it
    // would send the rep out with a code that does not work (20261217223500).
    const shown = live || current?.code || (codes || []).find((c) => !c.paused_at)?.code || null;
    const paras = live
      ? [`Hi ${escapeHtml(a.display_name)}, your ${escapeHtml(brand)} code is live. Share it, or your link, and you earn on every sale that uses it.`]
      : [`Hi ${escapeHtml(a.display_name)}, here is your ${escapeHtml(brand)} code.`];
    // Only codes that still work: one that ended is not 'also yours'.
    const others = (codes || []).filter((c) => c.code !== shown && !c.paused_at && (!c.ends_on || c.ends_on >= today));
    if (others.length) paras.push(`Also yours: ${others.map((c) => `<strong>${escapeHtml(c.code)}</strong> (${escapeHtml(dates(c.starts_on, c.ends_on))})`).join(', ')}.`);
    const own = (codes || []).find((c) => c.code === shown);
    if (own?.ends_on) paras.push(`Works ${escapeHtml(dates(own.starts_on, own.ends_on))}.`);
    paras.push('Your portal has a ready link for every product and post you can share.');
    // Buttons, not addresses (Blake 2026-11-17). The portal link goes only to
    // the rep's own address, so it is a mailed (bound) one.
    let portal = null;
    try { if (a.contact_email) portal = await mintMailed({ company, program: a.program_id, affiliateId: a.id, mailedTo: a.contact_email, days: PORTAL_LINK_DAYS }); }
    catch (e) { console.error('[affiliate-invite] portal link for code mail', e?.message); }
    const ctas = [
      ...(shopLink ? [{ url: shopLink, label: 'Shop with my code' }] : []),
      ...(portal ? [{ url: portal.url, label: 'Open my portal' }] : []),
    ];
    // A link the brand added by hand with no store behind it still has to reach them.
    const loose = (links || []).filter((l) => !(current && storeLinkFor(store, current.code, l.destination_url)));
    for (const l of loose.slice(0, 3)) {
      const x = new URL(l.destination_url);
      for (const [k, v] of [['utm_source', l.utm_source], ['utm_medium', l.utm_medium], ['utm_campaign', l.utm_campaign]]) if (v) x.searchParams.set(k, v);
      ctas.push({ url: x.toString(), label: x.hostname.replace(/^www\./, '') });
    }
    const c = applyMailCopy(await loadMailCopy(service, { companyId: company, programId: a.program_id, kind: 'codes_and_links' }), {
      subject: live ? `${brand}: your code ${live} is live` : `${brand}: your affiliate codes and links`,
      heading: live ? 'Your code is live' : 'Your code', paragraphs: paras, ctas,
    }, { name: a.display_name, brand, program: await programName(company, a.program_id), code: shown,
      discount: own?.discount_percent ? `${Number(own.discount_percent)}% off` : '' });
    const { html, text } = renderMail({ brand, eyebrow: live ? 'You are in' : 'Your code', heading: c.heading, paragraphs: c.paragraphs, code: shown, ctas: c.ctas,
      codeNote: own?.discount_percent ? `${Number(own.discount_percent)}% off for your audience` : '',
      footer: 'A sale counts when the customer uses your code at checkout.' });
    return sendAffiliateMail({ service, resendKey, fetchImpl }, { companyId: company, programId: a.program_id, affiliateId: a.id,
      kind: 'codes_and_links', to: a.contact_email, off: c.off,
      subject: c.subject, html, text, triggeredBy: actor });
  }

  // Internal: mails each rep whose code just went live (the AI marked it
  // created in Shopify). Called with the service key only -- by the mcp
  // function right after the mark, and by the nightly run as a sweep. Each
  // notice is claimed once in the database, so a repeat call sends nothing.
  async function deliverCodeNotices(body) {
    const codeId = body?.code_id && UUID_RE.test(String(body.code_id)) ? String(body.code_id) : null;
    const { data: due, error } = await service.rpc('affiliate_claim_code_notices', { p_code: codeId, p_limit: 50 });
    if (error) throw new Error(error.message);
    const results = [];
    for (const n of due || []) {
      try {
        const { data: a } = await service.from('affiliates').select('id, program_id, display_name, contact_email, status')
          .eq('id', n.affiliate_id).eq('company_entity_id', n.company_entity_id).maybeSingle();
        if (!a || a.status !== 'active') { results.push({ code_id: n.code_id, email: 'skipped' }); continue; }
        const { data: co } = await service.from('entities').select('title').eq('id', n.company_entity_id).maybeSingle();
        const mail = await sendCodesAndLinks({ company: n.company_entity_id, a, brand: co?.title || 'Affiliate program', actor: null, live: n.code });
        results.push({ code_id: n.code_id, email: mail?.status ?? 'skipped' });
      } catch (err) {
        console.error('[affiliate-invite] code notice', n.code_id, err?.message);
        results.push({ code_id: n.code_id, email: 'failed' });
      }
    }
    return results;
  }

  // SILO makes waiting codes in Shopify (Blake 2026-11-17). Only codes a
  // person or the signup trigger already queued as 'pending'; each result is
  // named (created / adopted / needs_scope / no_store / failed / skipped) and
  // anything but created/adopted leaves the code pending for the next try or
  // for the brand's own AI (codes:create), exactly as before.
  // The Shopify store a program's codes are made in, ready to write, or why not.
  const newStoreCaches = () => ({ conns: new Map(), ready: new Map(), tzs: new Map(), progs: new Map() });
  // The company's stores and the program's pick, loaded once per request.
  async function fillStoreCaches(co, programId, caches) {
    const { conns, tzs, progs } = caches;
    if (!conns.has(co)) {
      const { data } = await service.from('shopify_connections')
        // refresh_token and oauth_app are what ensureShopifyAccessToken needs
        // to renew a one-hour OAuth token: without them it treats the
        // connection as non-expiring and sends a token the store refuses
        // (review of #1509, where the older-code lookup asks every store).
        .select('id, company_entity_id, shop_domain, is_active, access_token, api_version, auth_method, token_expires_at, refresh_token, refresh_token_expires_at, oauth_app')
        .eq('company_entity_id', co);
      conns.set(co, data || []);
      // Only a zone that was actually read is cached. A failure must NOT be
      // remembered as UTC: the guards that refuse to act on a guessed zone
      // (companyTz) all run after this, and a cached 'UTC' defeated them --
      // a Pacific company's resumed code would get dates eight hours out.
      const { data: tz } = await service.rpc('silo_company_timezone', { p_company_entity_id: co });
      if (tz) tzs.set(co, tz);
    }
    if (!progs.has(programId)) {
      const { data } = await service.from('affiliate_programs').select('id, store_url, shop_domains, default_discount_percent')
        .eq('id', programId).eq('company_entity_id', co).maybeSingle();
      progs.set(programId, data);
    }
  }
  /**
   * ONE store, ready to write, or why not. The scope answer is cached per
   * connection, so a sweep over many codes asks each store once.
   *
   * `several` means this program sells through more than one store. With one
   * store the links MUST open it, or an affiliate's link applies no code, and
   * that guard is unchanged. With several, only one of them can be the link
   * store -- a retail store's own Shopify never matches the program's web
   * address -- so the guard would refuse exactly the stores this exists for.
   */
  async function readyStore(conn, program, caches, several) {
    const { ready } = caches;
    if (!ready.has(conn.id)) {
      let ok = false;
      try {
        await ensureShopifyAccessToken(service, conn, { fetchImpl, env });
        ok = Boolean(conn.access_token) && await canMakeCodes(conn, fetchImpl);
        // A store's own Dev Dashboard app: a token minted before the
        // owner allowed discounts lacks it for up to a day. Mint once more.
        if (!ok && conn.auth_method === 'client_credentials') {
          conn.token_expires_at = null;
          await ensureShopifyAccessToken(service, conn, { fetchImpl, env });
          ok = await canMakeCodes(conn, fetchImpl);
        }
      }
      catch (e) { console.error('[affiliate-invite] shopify scope check', conn.shop_domain, e?.message); ok = e?.kind === 'needs_scope' ? false : null; }
      ready.set(conn.id, ok);
    }
    const r = ready.get(conn.id);
    if (r === false) {
      return { status: 'needs_scope', reason: conn.auth_method === 'client_credentials'
        ? `allow write_discounts on your Shopify app for ${conn.shop_domain} in the Dev Dashboard, then release it`
        : `reconnect ${conn.shop_domain} in Integrations so SILO can make codes` };
    }
    if (r !== true) return { status: 'failed', reason: `Shopify did not answer for ${conn.shop_domain}. Try again.` };
    if (!several && !storeMatches(program, conn)) {
      return { status: 'no_store', reason: `the program's store address is not ${conn.shop_domain}; fix it in Setup` };
    }
    return { conn };
  }

  /**
   * EVERY store a program's codes belong in, ready to write (Blake
   * 2026-12-03). `stores` are the ones that answered; `problems` are the
   * ticked stores that could not be used, each named, so a partial run says
   * which store is owed work instead of reporting the whole code as failed.
   * A top-level `status` only when NO store can be written to at all, which
   * is the single-store answer this used to give.
   */
  async function storesFor(co, programId, caches) {
    const { progs, conns } = caches;
    await fillStoreCaches(co, programId, caches);
    const program = progs.get(programId);
    const { stores: wanted, missing, explicit } = pickStores(program, conns.get(co));
    const problems = missing.map((d) => ({ shop_domain: d, status: 'no_store',
      reason: `${d} is ticked for this program but is not connected to SILO; connect it in Integrations` }));
    if (!wanted.length) {
      return { stores: [], problems, explicit,
        status: 'no_store',
        reason: problems.length
          ? `${problems.map((p) => p.shop_domain).join(', ')} ${problems.length === 1 ? 'is' : 'are'} ticked for this program but not connected to SILO`
          : 'Pick the program\'s Shopify store in Setup.' };
    }
    const stores = [];
    const several = wanted.length > 1;
    for (const conn of wanted) {
      const r = await readyStore(conn, program, caches, several);
      if (r.status) problems.push({ shop_domain: conn.shop_domain, status: r.status, reason: r.reason });
      else stores.push(conn);
    }
    if (!stores.length) return { stores, problems, explicit, status: problems[0].status, reason: problems[0].reason };
    return { stores, problems, explicit };
  }

  /**
   * The ONE store for a code that can only live in one: a product-seeding
   * code is usable once in total, and the same code made in two stores can be
   * used twice. It is the store the program's links open, which pickStores
   * puts first.
   */
  async function storeFor(co, programId, caches) {
    const st = await storesFor(co, programId, caches);
    if (st.status) return { status: st.status, reason: st.reason };
    return { conn: st.stores[0] };
  }

  /**
   * Every per-store record of one code (20261204010000), by store domain.
   * THROWS on a read failure rather than answering "no stores": acting on an
   * empty answer would make a second discount in a store that already has one
   * and pause nothing in the stores SILO cannot see.
   */
  async function codeShops(co, codeId) {
    const { data, error } = await service.from('affiliate_code_shops')
      .select('id, code_id, shop_domain, shopify_discount_id, brand_discount_id, shopify_paused_at, shopify_pause_error, shopify_ended_at, shopify_end_error')
      .eq('company_entity_id', co).eq('code_id', codeId);
    if (error) throw new Error(error.message);
    const by = new Map();
    for (const r of data || []) by.set(String(r.shop_domain || '').toLowerCase(), r);
    return by;
  }

  /**
   * What one store's record of a code says now. Best effort: the discount in
   * the store is the fact, and a record that could not be written is read
   * again on the next run rather than failing the action the brand asked for.
   */
  async function saveCodeShop(co, codeId, shop, patch) {
    try {
      const { error } = await service.from('affiliate_code_shops')
        .upsert({ company_entity_id: co, code_id: codeId, shop_domain: String(shop).toLowerCase(), ...patch },
          { onConflict: 'code_id,shop_domain' });
      if (error) throw new Error(error.message);
    } catch (e) { console.error('[affiliate-invite] code store record', codeId, shop, e?.message); }
  }

  /**
   * The discount this code has in THIS store: what the store's own record
   * says, and nothing else. The code's top-level id is NEVER handed to a
   * store on the strength of the program having one store today (review of
   * #1509): a program that sold through two stores and had one unticked
   * looks exactly like a one-store program, and the id may be the other
   * store's. healLegacyShops() asks the stores and writes the record first.
   */
  function shopDiscountId(c, shops, conn) {
    const row = shops.get(String(conn.shop_domain || '').toLowerCase());
    return row ? row.shopify_discount_id || null : null;
  }

  /**
   * A code made BEFORE per-store records that still has none (audit
   * 2026-12-04). 20261204050000 gave older codes their record only where the
   * program had ONE store; the rest were left with none -- and every path
   * below reads the record, so Pause and End switched nothing and said "SILO
   * has not made this code", with the discount live.
   *
   * The store is asked instead of guessed: the code's own discount id is
   * looked for, by the code's text, in the stores the program sells through
   * and then in EVERY other store this company has connected -- the one it
   * was made in may since have been unticked, and then it is the dropped
   * store offDropped() switches off. The store that answers with THAT id is
   * the one it was made in, and the record is written then, so this runs
   * once per code. A store that answers with a different discount is left
   * alone.
   *
   * Returns null when there is nothing to settle or it was settled, and
   * otherwise why not: `unknown` when a store could not be asked (so the
   * owner may be that one, and nothing is acted on or made), `absent` when
   * every store answered and none holds it.
   */
  async function healLegacyShops(co, c, st, shops, caches) {
    if (shops.size || !c.shopify_discount_id || !c.code) return null;
    const lower = (d) => String(d || '').toLowerCase();
    const ticked = new Set(st.stores.map((x) => lower(x.shop_domain)));
    const others = (caches.conns.get(co) || []).filter((x) => x.shop_domain && x.is_active !== false && !ticked.has(lower(x.shop_domain)));
    const silent = [];
    for (const conn of [...st.stores, ...others]) {
      const shop = lower(conn.shop_domain);
      try {
        // A ticked store's token was refreshed by storesFor; another store's
        // has not been looked at in this request.
        if (!ticked.has(shop)) await ensureShopifyAccessToken(service, conn, { fetchImpl, env });
        if (!conn.access_token) throw new Error('no access');
        const found = await lookupCode(conn, c.code, fetchImpl);
        if (!found || found.shopify_discount_id !== c.shopify_discount_id) continue;
        const paused = c.shopify_paused_at || null;
        await saveCodeShop(co, c.id, shop, { shopify_discount_id: c.shopify_discount_id, ...(paused ? { shopify_paused_at: paused } : {}) });
        shops.set(shop, { code_id: c.id, shop_domain: shop, shopify_discount_id: c.shopify_discount_id,
          shopify_paused_at: paused, shopify_pause_error: null, shopify_ended_at: null, shopify_end_error: null });
        return null;
      } catch (e) {
        console.error('[affiliate-invite] finding an older code\'s store', c.id, conn.shop_domain, e?.message);
        silent.push(conn.shop_domain);
      }
    }
    // A ticked store that is not connected or not ready was never asked.
    for (const p of st.problems) silent.push(p.shop_domain);
    if (silent.length) {
      return { status: 'unknown', stores: silent,
        reason: `SILO could not check which store this older code was made in (${silent.join(', ')} did not answer), so nothing was changed. Try again.` };
    }
    return { status: 'absent' };
  }

  /**
   * The stores a code is still LIVE in that its program no longer sells
   * through (Blake's review of #1504): unticking a store in Setup used to
   * leave its discount switched on, because every path walks the ticked
   * stores and an unticked one is in none of them. The record is what finds
   * them -- SILO made the discount, so SILO owns turning it off.
   *
   * Only when the program names its stores: with `shop_domains` empty the
   * pick falls back to a single connection, and nothing there says the other
   * stores were ever meant to be dropped.
   */
  function droppedStores(st, shops, caches, co) {
    if (!st.explicit) return [];
    const keep = new Set(st.stores.map((c) => String(c.shop_domain || '').toLowerCase()));
    for (const p of st.problems) keep.add(String(p.shop_domain || '').toLowerCase());
    const out = [];
    for (const [shop, row] of shops) {
      if (keep.has(shop) || !row.shopify_discount_id || row.shopify_ended_at) continue;
      const conn = (caches.conns.get(co) || []).find((c) => String(c.shop_domain || '').toLowerCase() === shop);
      out.push(conn ? { conn, id: row.shopify_discount_id, shop }
        : { conn: null, id: row.shopify_discount_id, shop });
    }
    return out;
  }

  /**
   * Switch off every discount of this code in a store the program has
   * dropped, and record it. The result joins the per-store list the caller
   * aggregates, as 'removed' when the store agreed -- which counts as done,
   * because the code is off there -- and 'failed' when it did not, which
   * makes the whole action partial and keeps the reason for the retry.
   *
   * A store nobody can reach any more (the connection itself deleted) is
   * reported, not hidden: its discount is still live and only a person can
   * turn it off now.
   */
  async function offDropped(co, c, st, shops, caches) {
    const per = [];
    for (const d of droppedStores(st, shops, caches, co)) {
      if (!d.conn) {
        const reason = `${d.shop} is no longer ticked for this program and is not connected to SILO, so its discount is still live there. Turn it off in Shopify yourself.`;
        await saveCodeShop(co, c.id, d.shop, { shopify_end_error: reason.slice(0, 240) });
        per.push({ shop: d.shop, status: 'failed', reason });
        continue;
      }
      const r = await readyStore(d.conn, caches.progs.get(c.program_id), caches, true);
      if (r.status) {
        await saveCodeShop(co, c.id, d.shop, { shopify_end_error: String(r.reason || r.status).slice(0, 240) });
        per.push({ shop: d.shop, status: 'failed', reason: r.reason });
        continue;
      }
      try {
        const out = await endCode(d.conn, d.id, fetchImpl);
        await saveCodeShop(co, c.id, d.shop, { shopify_ended_at: now().toISOString(), shopify_end_error: null,
          shopify_paused_at: out === 'gone' ? null : now().toISOString() });
        per.push({ shop: d.shop, status: 'removed' });
      } catch (e) {
        const reason = String(e?.message || 'failed').slice(0, 240);
        await saveCodeShop(co, c.id, d.shop, { shopify_end_error: reason });
        per.push({ shop: d.shop, status: 'failed', reason });
      }
    }
    return per;
  }

  /**
   * The program's Shopify store for READING (the rep import). Unlike
   * storeFor, write_discounts is NOT required: adopting a rep's existing code
   * is a lookup plus the discount id SILO stores, and a brand migrating its
   * reps today should not be stopped because pausing from SILO is not
   * granted yet. Whether it IS granted comes back as `canWrite`, so the
   * preview can say which codes SILO will be able to switch off later
   * instead of implying it can switch all of them.
   */
  async function storeForRead(co, programId, caches) {
    const { ready, progs, conns } = caches;
    await fillStoreCaches(co, programId, caches);
    // The store the program's LINKS open, which pickStores puts first: a rep
    // being imported is matched against ONE store's discount list, and that is
    // the store whose codes their links will apply (the per-store fill then
    // adopts the same code in the brand's other stores, codeStoreWork).
    const conn = pickStores(progs.get(programId), conns.get(co)).stores[0] || null;
    if (!conn) return { status: 'no_store', reason: 'Pick the program\'s Shopify store in Setup.' };
    try { await ensureShopifyAccessToken(service, conn, { fetchImpl, env }); }
    catch (e) {
      console.error('[affiliate-invite] import token', conn.shop_domain, e?.message);
      return { status: e?.kind === 'needs_scope' ? 'needs_scope' : 'failed', reason: 'reconnect Shopify in Integrations' };
    }
    if (!conn.access_token) return { status: 'needs_scope', reason: 'reconnect Shopify in Integrations' };
    // Cached with the write-scope answer storeFor keeps, which is the same
    // question; a failure to ask is not cached as "no".
    let can = ready.get(conn.id);
    if (can === undefined) {
      try { can = await canMakeCodes(conn, fetchImpl); }
      catch (e) { can = e?.kind === 'needs_scope' ? false : null; }
      if (can !== null) ready.set(conn.id, can);
    }
    return { conn, canWrite: can === true, shop_domain: conn.shop_domain };
  }

  /**
   * The company's own timezone, cached with the stores -- or null when it
   * could not be read. NEVER a guess: UTC stood in for an America/Los_Angeles
   * company would make a Dec 20 pause fire at 16:00 on Dec 19 there, and the
   * date is cleared as it fires, so nothing would put it back (review cycle 1
   * of #1481). A failure is not cached either, so the next run asks again.
   */
  async function companyTz(co, caches) {
    if (!caches.tzs.has(co)) {
      const { data, error } = await service.rpc('silo_company_timezone', { p_company_entity_id: co });
      if (error || !data) return null;
      caches.tzs.set(co, data);
    }
    return caches.tzs.get(co);
  }

  /**
   * Turn a retired code off in EVERY store it is in (audit 2026-11-18,
   * stores 2026-12-03). Only discounts SILO knows by id, and each is
   * DEACTIVATED, never deleted, so the merchant keeps its history. Reported
   * ended only when every store agreed: a code still live in the retail
   * store is never recorded as off. Never throws.
   */
  async function endEverywhere(co, c, caches) {
    try {
      const st = await storesFor(co, c.program_id, caches);
      if (st.status) return { status: st.status, reason: st.reason };
      const shops = await codeShops(co, c.id);
      const legacy = await healLegacyShops(co, c, st, shops, caches);
      if (legacy?.status === 'unknown') return { status: 'failed', reason: legacy.reason };
      const per = [];
      for (const conn of st.stores) {
        const id = shopDiscountId(c, shops, conn);
        if (!id) { per.push({ shop: conn.shop_domain, status: 'not_made' }); continue; }
        try {
          const r = await endCode(conn, id, fetchImpl);
          await saveCodeShop(co, c.id, conn.shop_domain, { shopify_discount_id: id, shopify_ended_at: now().toISOString(), shopify_end_error: null });
          per.push({ shop: conn.shop_domain, status: r });
        } catch (e) {
          const reason = String(e?.message || 'failed').slice(0, 240);
          await saveCodeShop(co, c.id, conn.shop_domain, { shopify_discount_id: id, shopify_end_error: reason });
          per.push({ shop: conn.shop_domain, status: 'failed', reason });
        }
      }
      per.push(...await offDropped(co, c, st, shops, caches));
      for (const p of st.problems) per.push({ shop: p.shop_domain, status: p.status, reason: p.reason });
      const acted = per.filter((p) => p.status !== 'not_made');
      if (!acted.length) return { status: 'manual', reason: 'SILO did not make this code in this program\'s stores. Turn it off in Shopify yourself.', stores: per };
      const bad = acted.filter((p) => !['ended', 'gone', 'removed'].includes(p.status));
      const ok = acted.filter((p) => !bad.includes(p));
      if (!bad.length) return { status: 'ended', reason: null, stores: per };
      if (bad.length === acted.length && per.length === acted.length && bad.length === 1) return { status: bad[0].status, reason: bad[0].reason, stores: per };
      return { status: 'partial', stores: per,
        reason: `off in ${ok.length ? ok.map((p) => p.shop).join(', ') : 'no store'}; still on in ${bad.map((p) => `${p.shop} (${p.reason || p.status})`).join('; ')}` };
    } catch (e) { return { status: 'failed', reason: String(e?.message || 'failed').slice(0, 240) }; }
  }

  /**
   * Turn one code off or back on in ONE store, and record what that store
   * says. The store is the fact; the row follows it.
   * Never throws: the reason comes back to be stored.
   */
  async function oneStoreActive(co, c, on, conn, id, tz, sched) {
    const shop = conn.shop_domain;
    try {
      if (!on) {
        // DEACTIVATE FIRST, always. Turning a code off is the one thing here
        // that must not depend on a belief about Shopify: deactivate is the
        // call #1480 proved switches a code off at checkout, so the pause is
        // never riding on a window write behaving the way this reads.
        const off = await pauseCode(conn, id, fetchImpl);
        // THEN arm the resume day, if one is still ahead: the window gives the
        // code a future START, so Shopify brings it back at midnight on that
        // day by itself and the day cannot be late either (codeWindow). This
        // half is allowed to fail -- the code is already off, and the run on
        // the resume day puts it back the old way, which is where this
        // started. So it is never reported as anything but the pause.
        //
        // Only the RESUME day goes in: the pause is happening right now, so a
        // pause day still to come is moot -- passed through, codeWindow would
        // put the code's end date in the FUTURE, which on an already
        // deactivated discount would turn it back on.
        // NOT for a code paused on its own (20261217223500): the rep's resume
        // day says nothing about it, and a future START in Shopify would make
        // that day switch the code back on at checkout while SILO still holds
        // it paused and skips it in every resume path.
        const ahead = off === 'paused' && !c.paused_at && tz && sched.resume_on && String(sched.resume_on) > localDay(now(), tz);
        if (ahead) {
          try { await setCodeWindow(conn, id, codeWindow(c, tz, { resume_on: sched.resume_on, today: localDay(now(), tz) }), fetchImpl); }
          catch (e) { console.error('[affiliate-invite] arming the resume day', c.id, shop, e?.message); }
        }
        await saveCodeShop(co, c.id, shop, { shopify_discount_id: id, ...(off === 'paused'
          ? { shopify_paused_at: now().toISOString(), shopify_pause_error: null }
          : { shopify_pause_error: off }) });
        return { shop, status: off, reason: null, leftOn: false };
      }
      // Resuming RESPECTS a blackout still to come: the window it writes back
      // ends at that pause day, so a resume never wipes out a later schedule.
      // Only the PAUSE day goes in, for the mirror of the reason above: the
      // resume is happening now, and a resume day still on the row would have
      // become the code's start, leaving it off after an explicit Resume.
      const back = await resumeCode(conn, id, c, tz, fetchImpl, { pause_on: sched.pause_on, today: localDay(now(), tz) });
      await saveCodeShop(co, c.id, shop, { shopify_discount_id: id, ...(back === 'resumed'
        ? { shopify_paused_at: null, shopify_pause_error: null }
        : { shopify_pause_error: back }) });
      return { shop, status: back, reason: null, leftOn: false };
    } catch (e) {
      // 'left_on' is the half-done resume: the discount is ON in Shopify with
      // no end date, so the record must NOT be left reading as paused.
      const leftOn = e?.kind === 'left_on';
      const reason = String(e?.message || 'failed').slice(0, 240);
      await saveCodeShop(co, c.id, shop, { shopify_discount_id: id, shopify_pause_error: reason, ...(leftOn ? { shopify_paused_at: null } : {}) });
      return { shop, status: 'failed', reason, leftOn };
    }
  }

  /**
   * Turn ONE live code off or back on IN EVERY STORE the program sells
   * through (Blake 2026-12-03). The whole Shopify side of a pause, in one
   * place, because two callers need exactly this: a person pressing Pause
   * (set_shopify_codes_active) and a date coming due (applyCodeSchedules).
   *
   * The code is reported paused (or resumed) only when EVERY store it is in
   * agreed -- a code still live in the retail store is not paused -- and a
   * store that refused keeps its own reason on its own row, so the next press
   * retries that store alone. Never throws: the reason comes back to be stored.
   */
  async function setCodeActive(co, c, on, caches, sched = {}) {
    try {
      const st = await storesFor(co, c.program_id, caches);
      if (st.status) return { status: st.status, reason: st.reason, leftOn: false };
      // Both ways round the code's window is calendar days in the company's
      // zone: without that zone the dates would be wrong by hours, so it says
      // so and keeps the retry rather than writing a guess. A pause can still
      // fall back to the plain deactivate, which needs no dates at all.
      const tz = await companyTz(co, caches);
      if (on && !tz) return { status: 'failed', reason: 'This company\'s timezone could not be read, so the code\'s dates were not restored. Press Resume again.', leftOn: false };
      const shops = await codeShops(co, c.id);
      const legacy = await healLegacyShops(co, c, st, shops, caches);
      if (legacy?.status === 'unknown') return { status: 'failed', reason: legacy.reason, leftOn: false };
      const per = [];
      for (const conn of st.stores) {
        const id = shopDiscountId(c, shops, conn);
        // Not in this store yet: there is nothing to switch there. The
        // coverage line says so, and the sweep makes it.
        if (!id) { per.push({ shop: conn.shop_domain, status: 'not_made', reason: `SILO has not made this code in ${conn.shop_domain} yet` }); continue; }
        per.push(await oneStoreActive(co, c, on, conn, id, tz, sched));
      }
      // A store the program has dropped is switched off whichever way this
      // press went: it is not a store the code belongs in any more.
      per.push(...await offDropped(co, c, st, shops, caches));
      for (const p of st.problems) per.push({ shop: p.shop_domain, status: p.status, reason: p.reason });
      return aggregateActive(per, on);
    } catch (e) {
      return { status: 'failed', reason: String(e?.message || 'failed').slice(0, 240), leftOn: false };
    }
  }

  /**
   * What the CODE is left saying after each of its stores answered. 'partial'
   * is its own outcome on purpose: the brand is told the code is off in one
   * store and still live in another, rather than being shown a flat success
   * or a flat failure, and the error stays on the row so the retry is offered.
   */
  function aggregateActive(per, on) {
    const want = on ? 'resumed' : 'paused';
    const acted = per.filter((p) => p.status !== 'not_made');
    const leftOn = per.some((p) => p.leftOn);
    const name = (p) => `${p.shop}${p.reason ? ` (${p.reason})` : p.status === want ? '' : ` (${p.status})`}`;
    if (!acted.length) {
      return { status: 'manual', reason: `SILO has not made this code in ${per.length === 1 ? 'this program\'s store' : 'any of this program\'s stores'} yet. Make it in Shopify first.`, leftOn, stores: per };
    }
    const bad = acted.filter((p) => p.status !== want && p.status !== 'gone' && p.status !== 'removed');
    if (!bad.length) {
      // Every store agreed. 'gone' everywhere means the discounts are not
      // there at all: off either way, and said rather than hidden.
      return { status: acted.every((p) => ['gone', 'removed'].includes(p.status)) && acted.some((p) => p.status === 'gone') ? 'gone' : want,
        reason: null, leftOn: false, stores: per };
    }
    if (bad.length === acted.length && per.length === acted.length && bad.length === 1) {
      // One store, one answer: exactly what this returned before stores.
      return { status: bad[0].status, reason: bad[0].reason, leftOn, stores: per };
    }
    const ok = acted.filter((p) => !bad.includes(p));
    return { status: 'partial', leftOn, stores: per,
      reason: `${on ? 'back on' : 'off'} in ${ok.length ? ok.map((p) => p.shop).join(', ') : 'no store'}; not in ${bad.concat(per.filter((p) => p.status === 'not_made')).map(name).join('; ')}` };
  }

  /**
   * What the code row is left saying about Shopify. A success clears the last
   * error; a failure keeps whichever side Shopify is really on, so a pause
   * that did not land is never recorded as paused.
   */
  async function storeCodeActive(co, id, patch) {
    await service.from('affiliate_codes').update(patch)
      .eq('id', id).eq('company_entity_id', co).eq('status', 'active');
  }

  /** What to write on a code after one pause or resume attempt. */
  function codeActivePatch(on, r) {
    const done = r.status === (on ? 'resumed' : 'paused');
    if (done) return { shopify_paused_at: on ? null : now().toISOString(), shopify_pause_error: null };
    return { ...(r.leftOn ? { shopify_paused_at: null } : {}), shopify_pause_error: r.reason || r.status };
  }

  /**
   * The pause_on / resume_on of each of these affiliates, by id.
   *
   * THROWS if the read fails, rather than answering "nobody has a schedule"
   * (review cycle 1 of #1483). An empty answer is indistinguishable from a
   * real one, and the caller acts on it: a transient failure here would have
   * let a Resume write the code's own end date back and erase a pause day
   * already armed in the store, while reporting 'resumed'. Nothing reaches
   * Shopify unless the schedule behind the decision was actually read.
   */
  async function schedFor(co, ids) {
    const by = new Map();
    if (!ids.length) return by;
    const { data, error } = await service.from('affiliates')
      .select('id, pause_on, resume_on').eq('company_entity_id', co).in('id', ids);
    if (error) throw new Error(error.message);
    for (const a of data || []) by.set(a.id, { pause_on: a.pause_on, resume_on: a.resume_on });
    return by;
  }

  /**
   * Put ONE code's dates in the store where its schedule says they belong,
   * switching nothing by hand (Blake 2026-12-03: "what if the code wasn't
   * working when scheduled for that day"). Called the moment a schedule is
   * saved, moved or cancelled, so a pause day falls at midnight exactly
   * instead of waiting for a run -- see codeWindow for why dates can do that.
   *
   * It is the SHOPIFY STATE that decides which of the two to write, never the
   * affiliate's status, because the store is what checkout reads:
   *   off with a resume still ahead  -> the window, so it returns by itself
   *   off with nothing ahead         -> off it stays (a cancelled return)
   *   on                             -> the window, ending at any pause day
   * Never throws: the reason comes back to be stored.
   */
  async function alignCode(co, c, sched, caches) {
    try {
      const st = await storesFor(co, c.program_id, caches);
      if (st.status) return { status: st.status, reason: st.reason };
      const tz = await companyTz(co, caches);
      if (!tz) return { status: 'failed', reason: 'This company\'s timezone could not be read, so the dates were not set in Shopify. Save the schedule again.' };
      const today = localDay(now(), tz);
      const ahead = Boolean(sched.resume_on) && String(sched.resume_on) > today;
      const shops = await codeShops(co, c.id);
      const legacy = await healLegacyShops(co, c, st, shops, caches);
      if (legacy?.status === 'unknown') return { status: 'failed', reason: legacy.reason };
      const per = [];
      for (const conn of st.stores) {
        const id = shopDiscountId(c, shops, conn);
        if (!id) { per.push({ shop: conn.shop_domain, status: 'not_made' }); continue; }
        // Whether this STORE's discount is off decides which form to write,
        // never the affiliate's status: the store is what checkout reads.
        const row = shops.get(String(conn.shop_domain || '').toLowerCase());
        const off = row ? Boolean(row.shopify_paused_at) : Boolean(c.shopify_paused_at);
        try {
          if (off && !ahead) per.push({ shop: conn.shop_domain, status: await pauseCode(conn, id, fetchImpl) });
          else per.push({ shop: conn.shop_domain, status: await setCodeWindow(conn, id, codeWindow(c, tz, { ...sched, today }), fetchImpl) });
        } catch (e) { per.push({ shop: conn.shop_domain, status: 'failed', reason: String(e?.message || 'failed').slice(0, 240) }); }
      }
      per.push(...await offDropped(co, c, st, shops, caches));
      for (const p of st.problems) per.push({ shop: p.shop_domain, status: p.status, reason: p.reason });
      const acted = per.filter((p) => p.status !== 'not_made');
      if (!acted.length) return { status: 'manual', reason: 'SILO has not made this code in Shopify yet.', stores: per };
      const bad = acted.filter((p) => !['armed', 'paused', 'gone', 'removed'].includes(p.status));
      // What the CODE is left saying is what its own stores say: a dropped
      // store being off is not an answer about the dates.
      if (!bad.length) return { status: (acted.find((p) => p.status !== 'removed') || acted[0]).status, reason: null, stores: per };
      if (bad.length === acted.length) return { status: bad[0].status, reason: bad[0].reason, stores: per };
      return { status: 'partial', stores: per,
        reason: `the dates were not set in ${bad.map((p) => `${p.shop}${p.reason ? ` (${p.reason})` : ''}`).join('; ')}` };
    } catch (e) {
      return { status: 'failed', reason: String(e?.message || 'failed').slice(0, 240) };
    }
  }

  /**
   * Scheduled pauses and resumes (20261203000000. Blake 2026-12-02: "will
   * need scheduled, can't be 'day of' type shit"). A brand sets the days in
   * Studio; this applies the ones that have come due in the company's OWN
   * timezone, so a date never fires early wherever the brand is, and a date
   * already past still fires -- a missed run is caught up, never skipped.
   *
   * The affiliate's row is saved FIRST and the store told after, exactly as a
   * person pressing Pause does: a store that will not answer leaves SILO
   * right and the reason on the code, where Studio offers the retry.
   *
   * Only the two dates decide anything, and each is cleared once applied, so
   * a row cannot re-fire. A status a person changed in between wins: the
   * update is conditional on the status that was read, and an unchanged row
   * is read again on the next run.
   */
  async function applyCodeSchedules({ after = null } = {}) {
    let q = service.from('affiliates')
      .select('id, company_entity_id, program_id, display_name, status, pause_on, resume_on')
      .in('status', ['active', 'paused'])
      .or('pause_on.not.is.null,resume_on.not.is.null')
      .order('id', { ascending: true })
      .limit(SCHEDULE_PAGE);
    if (after && UUID_RE.test(String(after))) q = q.gt('id', String(after));
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    const caches = newStoreCaches();
    const results = [];
    for (const a of rows || []) {
      const tz = await companyTz(a.company_entity_id, caches);
      // No timezone, no decision: left exactly as it is for the next run.
      if (!tz) { results.push({ affiliate_id: a.id, affiliate: a.display_name, moved: 'nothing', codes: [], status: 'no_timezone', reason: 'this company\'s timezone could not be read, so its day is unknown' }); continue; }
      const today = localDay(now(), tz);
      const pauseDue = Boolean(a.pause_on) && String(a.pause_on) <= today;
      const resumeDue = Boolean(a.resume_on) && String(a.resume_on) <= today;
      const clear = {};
      if (pauseDue) clear.pause_on = null;
      if (resumeDue) clear.resume_on = null;
      if (!Object.keys(clear).length) continue;
      // Where the affiliate goes, if anywhere. A whole window in the past
      // (both dates due, still active) is NOT switched off and on again for
      // nothing; a date that matches the status it is already in just clears.
      const to = a.status === 'active' && pauseDue && !resumeDue ? 'paused'
        : a.status === 'paused' && resumeDue ? 'active' : null;
      const out = { affiliate_id: a.id, affiliate: a.display_name, moved: to || 'nothing', codes: [] };
      const on = to === 'active';
      // The CODES ARE READ FIRST, before the date is consumed. Clearing the
      // date and then failing to read them would leave the affiliate paused in
      // SILO with the discount live in Shopify, and no run would ever come
      // back to it -- the date it would have come back for is gone (review
      // cycle 1 of #1481). A read that fails changes nothing at all.
      let codes = [];
      if (to) {
        const { data, error: cErr } = await service.from('affiliate_codes')
          .select('id, company_entity_id, program_id, code, status, starts_on, ends_on, adopted_starts_at, adopted_ends_at, discount_percent, shopify_discount_id, shopify_paused_at, shopify_pause_error, shopify_ended_at, paused_at')
          .eq('company_entity_id', a.company_entity_id).eq('affiliate_id', a.id).eq('status', 'active');
        if (cErr) { results.push({ ...out, moved: 'nothing', status: 'codes_unread', reason: String(cErr.message || '').slice(0, 240) }); continue; }
        codes = data || [];
      }
      // Conditional on everything this decision was made from: the status AND
      // both dates as they were read. A manager who moves or cancels a date in
      // between leaves the status alone, so guarding on status only would have
      // fired the old date and overwritten their new one (review cycle 1).
      let upd = service.from('affiliates')
        .update({ ...clear, ...(to ? { status: to } : {}) })
        .eq('id', a.id).eq('company_entity_id', a.company_entity_id).eq('status', a.status);
      upd = a.pause_on ? upd.eq('pause_on', a.pause_on) : upd.is('pause_on', null);
      upd = a.resume_on ? upd.eq('resume_on', a.resume_on) : upd.is('resume_on', null);
      const { data: moved, error: uErr } = await upd.select('id');
      if (uErr) { results.push({ ...out, status: 'failed', reason: String(uErr.message || '').slice(0, 240) }); continue; }
      // Zero rows is a status or a date someone changed between the read and
      // the write (an UPDATE that matches nothing does not error). Left alone,
      // read again on the next run.
      if (!moved?.length) { results.push({ ...out, status: 'changed_meanwhile' }); continue; }
      if (!to) { results.push({ ...out, status: 'cleared' }); continue; }
      for (const c of codes) {
        // A code SILO did not make, or already turned off for good, is the
        // brand's own to switch; a code already where it is wanted, with no
        // error outstanding, is left alone rather than sent to Shopify again.
        if (!c.shopify_discount_id || c.shopify_ended_at) { out.codes.push({ code: c.code, status: 'manual' }); continue; }
        // A code somebody paused ON ITS OWN is not switched back on by the
        // person's resume day: that day says nothing about this code
        // (20261217223500). A pause still takes it off with the rest.
        if (on && c.paused_at) { out.codes.push({ code: c.code, status: 'held_paused' }); continue; }
        if (on !== Boolean(c.shopify_paused_at) && !c.shopify_pause_error) { out.codes.push({ code: c.code, status: on ? 'resumed' : 'paused' }); continue; }
        // The date NOT consumed by this move goes with it: pausing arms the
        // resume day in the same write, so the day it comes back is exact too.
        const r = await setCodeActive(a.company_entity_id, c, on, caches, { pause_on: pauseDue ? null : a.pause_on, resume_on: resumeDue ? null : a.resume_on });
        await storeCodeActive(a.company_entity_id, c.id, codeActivePatch(on, r));
        out.codes.push({ code: c.code, status: r.status, reason: r.reason });
      }
      results.push({ ...out, status: 'moved' });
    }
    // Pages of SCHEDULE_PAGE affiliates: a full page means there may be more.
    const next = (rows || []).length === SCHEDULE_PAGE ? rows[rows.length - 1].id : null;
    return { results, next };
  }

  // Earnings notices (Blake 2026-11-17): once a night, each active affiliate
  // credited since their last notice gets one short email with the total and
  // a portal button. Looks back at most EARNINGS_LOOKBACK_H, so a first run
  // never mails a backlog. Service key only (the nightly run).
  async function deliverEarningsNotices() {
    const since = new Date(now().getTime() - EARNINGS_LOOKBACK_H * 3600 * 1000).toISOString();
    const { data: rows, error } = await service.from('affiliate_commission_ledger')
      .select('company_entity_id, program_id, affiliate_id, amount_cents, currency, created_at, order_id')
      .eq('kind', 'accrual').gt('created_at', since).order('created_at').limit(2000);
    if (error) throw new Error(error.message);
    const by = new Map();
    for (const r of rows || []) {
      const k = `${r.company_entity_id}|${r.affiliate_id}|${r.currency}`;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(r);
    }
    const results = [];
    for (const list of [...by.values()].slice(0, 200)) {
      const f = list[0];
      try {
        const { data: last } = await service.from('affiliate_notifications').select('created_at')
          .eq('company_entity_id', f.company_entity_id).eq('affiliate_id', f.affiliate_id).eq('kind', 'earnings').eq('status', 'sent')
          .order('created_at', { ascending: false }).limit(1);
        const after = last?.[0]?.created_at || null;
        const fresh = list.filter((r) => !after || r.created_at > after);
        const cents = fresh.reduce((t, r) => t + Number(r.amount_cents || 0), 0);
        if (!fresh.length || cents <= 0) continue;
        const { data: a } = await service.from('affiliates').select('id, program_id, display_name, contact_email, status')
          .eq('id', f.affiliate_id).eq('company_entity_id', f.company_entity_id).maybeSingle();
        if (!a || a.status !== 'active') continue;
        const { data: co } = await service.from('entities').select('title').eq('id', f.company_entity_id).maybeSingle();
        const brand = co?.title || 'Affiliate program';
        const orders = new Set(fresh.map((r) => r.order_id).filter(Boolean)).size || fresh.length;
        const amount = formatMoney(cents, f.currency);
        let portal = null;
        try { if (a.contact_email) portal = await mintMailed({ company: f.company_entity_id, program: a.program_id, affiliateId: a.id, mailedTo: a.contact_email, days: PORTAL_LINK_DAYS }); }
        catch (e) { console.error('[affiliate-invite] portal link for earnings mail', e?.message); }
        const c = applyMailCopy(await loadMailCopy(service, { companyId: f.company_entity_id, programId: a.program_id, kind: 'earnings' }), {
          subject: `${brand}: you earned ${amount}`, heading: `You earned ${amount}`,
          paragraphs: [`Hi ${escapeHtml(a.display_name)}, you earned <strong>${escapeHtml(amount)}</strong> on ${orders} ${orders === 1 ? 'order' : 'orders'} with ${escapeHtml(brand)}.`,
            `It is paid to your PayPal after ${escapeHtml(brand)}'s refund window.`],
          ctas: portal ? [{ url: portal.url, label: 'See my earnings' }] : [],
        }, { name: a.display_name, brand, program: await programName(f.company_entity_id, a.program_id), amount, orders: String(orders) });
        const { html, text } = renderMail({ brand, eyebrow: 'Earnings', heading: c.heading,
          stats: [{ label: 'Orders', value: String(orders) }, { label: 'Earned', value: amount }],
          paragraphs: c.paragraphs, ctas: c.ctas });
        const mail = await sendAffiliateMail({ service, resendKey, fetchImpl }, { companyId: f.company_entity_id, programId: a.program_id, affiliateId: a.id,
          kind: 'earnings', to: a.contact_email, subject: c.subject, html, text, triggeredBy: null, off: c.off });
        results.push({ affiliate_id: a.id, email: mail?.status ?? 'skipped', cents });
      } catch (e) {
        console.error('[affiliate-invite] earnings notice', f.affiliate_id, e?.message);
        results.push({ affiliate_id: f.affiliate_id, email: 'failed' });
      }
    }
    return results;
  }

  // Product seeding codes, made by SILO like every other code (Blake
  // 2026-11-17: "All codes in studio should follow that path"). An approved
  // claim already holds its text and terms; this makes it in Shopify as that
  // one product, one use, then mails the code to that affiliate only. Anything
  // short of made leaves the claim approved, so the next run (or the brand's
  // own AI, codes:create) can still make it.
  /**
   * Tell one affiliate about one payout: approved, sent for payment, or paid.
   * The whole of `notify payout_status`, in one place, because two callers
   * need exactly this -- a person in Studio, and the nightly run that sends
   * the "you were paid" email nobody was there to trigger (deliverPaidNotices).
   * Returns { email, reason } or { error, http }. Never sends a paid notice
   * twice: see the claim below.
   */
  async function announcePayout({ company, a, brand, po, actor = null }) {
    // Only states that are TRUE are announced. "Approved" means a person
    // signed off the amount; "paid" means a person recorded the payment
    // with a reference. A draft is not news to send anyone.
    const words = { approved: 'has been approved and is being prepared', exported: 'has been approved and sent for payment', marked_paid: 'has been paid' };
    if (!words[po.status]) return { error: `A ${po.status} payout is not announced to the affiliate.`, http: 409 };
    // A paid payout is announced ONCE, however many paths or tabs ask
    // (Record as paid, a PayPal send, the Studio's catch-up on load).
    // Two marks on the payout (20261117040000):
    //   paid_notice_done_at    -- terminal: sent, or skipped on purpose.
    //   paid_notice_claimed_at -- a send in flight. One conditional
    //     update takes it, so of two concurrent asks only one sends. A
    //     claim older than PAID_CLAIM_STALE_MS was abandoned (a crash, a
    //     release that failed) and may be taken again; the provider's
    //     idempotency key keeps a retry of an unknown outcome to one email.
    // Unreadable state fails closed -- no claim, no email.
    const paid = po.status === 'marked_paid';
    if (paid) {
      const stale = new Date(Date.now() - PAID_CLAIM_STALE_MS).toISOString();
      const { data: claim, error: claimErr } = await service.from('affiliate_payouts')
        .update({ paid_notice_claimed_at: new Date().toISOString() })
        .eq('id', po.id).eq('company_entity_id', company).eq('status', 'marked_paid').is('paid_notice_done_at', null)
        .or(`paid_notice_claimed_at.is.null,paid_notice_claimed_at.lt.${stale}`)
        .select('id');
      if (claimErr) return { email: 'not_sent', reason: 'could not reserve the payout email; it is tried again later' };
      if (!Array.isArray(claim) || !claim.length) return { email: 'already_sent', reason: null };
      // A send whose done mark was lost is still on the log: finish it, send nothing.
      const { data: prior, error: priorErr } = await service.from('affiliate_notifications').select('id')
        .eq('company_entity_id', company).eq('payout_id', po.id).eq('kind', 'payout_status').eq('status', 'sent').limit(1);
      if (priorErr) return { email: 'not_sent', reason: 'could not read the email log; it is tried again later' };
      if (Array.isArray(prior) && prior.length) {
        await service.from('affiliate_payouts').update({ paid_notice_done_at: new Date().toISOString() }).eq('id', po.id).eq('company_entity_id', company);
        return { email: 'already_sent', reason: null };
      }
    }
    const amount = formatMoney(po.amount_cents, po.currency);
    const paras = [`Hi ${escapeHtml(a.display_name)}, your ${escapeHtml(brand)} affiliate payout of <strong>${escapeHtml(amount)}</strong> ${words[po.status]}.`];
    if (po.status === 'marked_paid' && po.external_reference) paras.push(`Payment reference: ${escapeHtml(po.external_reference)}`);
    // Only the paid notice is the company's to word; "approved" and "sent for
    // payment" stay SILO's, so a rewrite that says "paid" is never sent early.
    const c = applyMailCopy(paid ? await loadMailCopy(service, { companyId: company, programId: a.program_id, kind: 'payout_status' }) : null, {
      subject: `${brand}: payout ${paid ? 'paid' : 'update'}`, heading: paid ? `You were paid ${amount}` : 'Payout update', paragraphs: paras,
    }, { name: a.display_name, brand, program: await programName(company, a.program_id), amount });
    // The payment reference is a fact of the payout, kept under any rewrite.
    const shown = c.paragraphs === paras || !(paid && po.external_reference) ? c.paragraphs : [...c.paragraphs, `Payment reference: ${escapeHtml(po.external_reference)}`];
    const { html, text } = renderMail({ brand, eyebrow: 'Payout', heading: c.heading, paragraphs: shown });
    const mail = await sendAffiliateMail({ service, resendKey, fetchImpl }, { companyId: company, programId: a.program_id, affiliateId: a.id,
      kind: 'payout_status', to: a.contact_email, subject: c.subject, html, text, triggeredBy: actor,
      ...(paid ? { payoutId: po.id, idempotencyKey: `silo-payout-paid-${po.id}` } : {}) });
    // A send that did not go out for a reason SILO can fix (the
    // do-not-contact check or the mail provider failed) gives the
    // reservation back, so a later load retries. A deliberate skip
    // keeps it: there is no address, or the person asked not to hear.
    // Sent, or skipped on purpose (no address, asked not to hear): done.
    // Anything else gives the claim back so a later load retries; if
    // either write fails, the claim goes stale and is taken again.
    if (paid) {
      const done = mail.status === 'sent' || DELIBERATE_SKIPS.has(mail.reason);
      const { error: markErr } = await service.from('affiliate_payouts')
        .update(done ? { paid_notice_done_at: new Date().toISOString() } : { paid_notice_claimed_at: null })
        .eq('id', po.id).eq('company_entity_id', company);
      if (markErr) console.error('[affiliate-invite] could not record the payout email outcome', markErr.message);
    }
    return { email: mail.status, reason: mail.reason ?? null };
  }

  // Paid payouts looked at per nightly run, and how far back. The window is
  // Studio's own (PAID_NOTICE_DAYS): an old payout is never announced late.
  // The ones not tried yet, or tried longest ago, come first.
  const PAID_NOTICE_BATCH = 50;
  const PAID_NOTICE_DAYS = 14;

  /**
   * "You were paid", without anybody opening Studio (audit 2026-12-04).
   *
   * The email used to be sent only by the Studio page catching up when a
   * manager loaded it, so a payout the Friday run paid -- which is the whole
   * point of that run -- told nobody until someone happened to look. This is
   * the same catch-up, run nightly with the service key across every company.
   * It announces through announcePayout(), so the claim in the database still
   * makes it one email however many paths ask. Never throws for one payout.
   */
  async function deliverPaidNotices() {
    const since = new Date(now().getTime() - PAID_NOTICE_DAYS * 86400000).toISOString();
    const { data: rows, error } = await service.from('affiliate_payouts')
      .select('id, company_entity_id, affiliate_id, status, amount_cents, currency, marked_paid_at, external_reference')
      .eq('status', 'marked_paid').is('paid_notice_done_at', null).gt('marked_paid_at', since)
      .order('paid_notice_tried_at', { ascending: true, nullsFirst: true })
      .order('marked_paid_at', { ascending: true }).limit(PAID_NOTICE_BATCH);
    if (error) throw new Error(error.message);
    // Every payout this run looks at goes to the BACK of the line before it is
    // tried (review of #1509). Read oldest-first with no cursor, fifty whose
    // email keeps failing were the same fifty every night, and the fifty-first
    // was never read until it fell out of the window unannounced. A failure
    // to stamp is logged and the run goes on: the emails matter more.
    const ids = (rows || []).map((r) => r.id);
    if (ids.length) {
      const { error: triedErr } = await service.from('affiliate_payouts')
        .update({ paid_notice_tried_at: now().toISOString() }).in('id', ids);
      if (triedErr) console.error('[affiliate-invite] could not stamp the paid notices tried', triedErr.message);
    }
    const brands = new Map();
    const results = [];
    for (const po of rows || []) {
      const company = po.company_entity_id;
      try {
        const { data: a } = await service.from('affiliates')
          .select('id, program_id, display_name, contact_email, status')
          .eq('id', po.affiliate_id).eq('company_entity_id', company).maybeSingle();
        // The same people a manager can notify by hand: an ended affiliate is
        // not mailed.
        // Settled as skipped, so fifty of them cannot sit in front of the
        // payouts that can be announced.
        if (!a || !['active', 'paused'].includes(a.status)) {
          await service.from('affiliate_payouts').update({ paid_notice_done_at: now().toISOString() })
            .eq('id', po.id).eq('company_entity_id', company).eq('status', 'marked_paid').is('paid_notice_done_at', null);
          results.push({ payout_id: po.id, email: 'skipped', reason: a ? `affiliate is ${a.status}` : 'no affiliate' });
          continue;
        }
        if (!brands.has(company)) {
          const { data: co } = await service.from('entities').select('title').eq('id', company).maybeSingle();
          brands.set(company, co?.title || 'Affiliate program');
        }
        const out = await announcePayout({ company, a, brand: brands.get(company), po });
        results.push({ payout_id: po.id, email: out.email ?? 'not_sent', reason: out.reason ?? out.error ?? null });
      } catch (e) {
        console.error('[affiliate-invite] paid notice', po.id, e?.message);
        results.push({ payout_id: po.id, email: 'not_sent', reason: 'failed' });
      }
    }
    return results;
  }

  // "December 12, 2026" from a stored calendar day. A day has no timezone.
  const longDay = (d) => {
    const x = new Date(`${String(d).slice(0, 10)}T00:00:00Z`);
    return Number.isNaN(x.getTime()) ? null
      : x.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' });
  };

  /**
   * "Your code is paused / back on / has ended" (Blake 2026-12-04: the few
   * emails that matter, each pointing back at the portal).
   *
   * The audit found a rep was told nothing when their code stopped working,
   * by a person or by a scheduled day. The database knows what each rep was
   * last told (affiliates.status_notice_state) and hands over the ones whose
   * status has moved on, marking them told in the same statement
   * (affiliate_claim_status_notices), so two runs at once send one email.
   *
   * Sent from the two-hourly schedule run rather than at the press: a pause
   * undone a minute later tells the rep nothing, and a scheduled day needs no
   * second path. At most once, like "your code is live": a claim whose email
   * could not go is logged as failed and not tried again -- the portal already
   * shows the rep where they stand. Never throws for one rep.
   */
  async function deliverStatusNotices() {
    const { data: due, error } = await service.rpc('affiliate_claim_status_notices', { p_limit: 50 });
    if (error) throw new Error(error.message);
    const brands = new Map();
    const results = [];
    for (const n of due || []) {
      const company = n.company_entity_id;
      // What there is to say. Coming back is news only to someone who was told
      // they were paused; a rep who never had a code has no code to hear about.
      const what = n.now_state === 'paused' ? 'paused' : n.now_state === 'terminated' ? 'ended'
        : n.now_state === 'active' && n.was === 'paused' ? 'resumed' : null;
      if (!what || n.has_code !== true) { results.push({ affiliate_id: n.affiliate_id, email: 'skipped', reason: 'nothing to tell' }); continue; }
      try {
        const { data: a } = await service.from('affiliates')
          .select('id, program_id, display_name, contact_email, status, resume_on')
          .eq('id', n.affiliate_id).eq('company_entity_id', company).maybeSingle();
        // Moved again since the claim: they are not mailed where they briefly
        // were. The mark goes back to what they were last really told, so the
        // next run compares against that -- left as it is, a pause undone
        // before this email would be followed by "your code is back on" to
        // someone never told it was off.
        if (!a || a.status !== n.now_state) {
          if (a) {
            const back = service.from('affiliates').update({ status_notice_state: n.was ?? null })
              .eq('id', n.affiliate_id).eq('company_entity_id', company).eq('status_notice_state', n.now_state);
            const { error: backErr } = await back;
            if (backErr) console.error('[affiliate-invite] could not put a status notice back', backErr.message);
          }
          results.push({ affiliate_id: n.affiliate_id, email: 'skipped', reason: 'changed meanwhile' });
          continue;
        }
        if (!brands.has(company)) {
          const { data: co } = await service.from('entities').select('title').eq('id', company).maybeSingle();
          brands.set(company, co?.title || 'Affiliate program');
        }
        const brand = brands.get(company);
        const back = what === 'paused' && a.resume_on ? longDay(a.resume_on) : null;
        const copy = {
          paused: { heading: 'Your code is paused', subject: 'your code is paused',
            line: `your ${escapeHtml(brand)} affiliate code is paused${back ? ` until <strong>${escapeHtml(back)}</strong>` : ' for now'}.`,
            more: back ? 'It comes back on by itself that day.' : 'We will email you when it is back on.' },
          resumed: { heading: 'Your code is back on', subject: 'your code is back on',
            line: `your ${escapeHtml(brand)} affiliate code is back on.`, more: 'Share it, or your link, the same as before.' },
          ended: { heading: 'Your code has ended', subject: 'your code has ended',
            line: `your ${escapeHtml(brand)} affiliate code has ended.`, more: 'Anything you already earned is still yours.' },
        }[what];
        // The portal button goes only to the rep's own address (a mailed,
        // bound link). An ended rep gets no new way in.
        let portal = null;
        if (what !== 'ended' && a.contact_email) {
          try { portal = await mintMailed({ company, program: a.program_id, affiliateId: a.id, mailedTo: a.contact_email, days: PORTAL_LINK_DAYS }); }
          catch (e) { console.error('[affiliate-invite] portal link for status mail', e?.message); }
        }
        const c = applyMailCopy(await loadMailCopy(service, { companyId: company, programId: a.program_id, kind: `code_${what}` }), {
          subject: `${brand}: ${copy.subject}`, heading: copy.heading,
          paragraphs: [`Hi ${escapeHtml(a.display_name)}, ${copy.line}`, copy.more],
          ctas: portal ? [{ url: portal.url, label: 'Open my portal' }] : [],
        }, { name: a.display_name, brand, program: await programName(company, a.program_id), back_on: back ? `until ${back}` : 'for now' });
        const { html, text } = renderMail({ brand, eyebrow: 'Your code', heading: c.heading, paragraphs: c.paragraphs, ctas: c.ctas });
        const mail = await sendAffiliateMail({ service, resendKey, fetchImpl }, { companyId: company, programId: a.program_id, affiliateId: a.id,
          kind: 'code_status', to: a.contact_email, subject: c.subject, html, text, triggeredBy: null, off: c.off });
        results.push({ affiliate_id: a.id, what, email: mail?.status ?? 'skipped', reason: mail?.reason ?? null });
      } catch (e) {
        console.error('[affiliate-invite] status notice', n.affiliate_id, e?.message);
        results.push({ affiliate_id: n.affiliate_id, email: 'failed', reason: 'failed' });
      }
    }
    return results;
  }

  // A rep who joined without payout details is asked once, three days later,
  // and only where the program pays over the PayPal rail -- a program paying
  // by hand has nothing to collect (20261207200000). The database claims each
  // rep (payout_ask_at) INSIDE its own statement before this sends anything,
  // so a re-run, or a second worker, asks nobody twice. An ask that fails to
  // send is not retried: it is a mail nobody is waiting on, and asking twice
  // is worse than asking once.
  async function deliverPayoutDetailAsks() {
    const { data: due, error } = await service.rpc('affiliate_claim_payout_detail_asks', { p_limit: 50 });
    if (error) throw new Error(error.message);
    const results = [];
    for (const r of due || []) {
      try {
        let portal = null;
        try {
          portal = await mintMailed({ company: r.company_entity_id, program: r.program_id, affiliateId: r.affiliate_id, mailedTo: r.contact_email, days: PORTAL_LINK_DAYS });
        } catch (e) { console.error('[affiliate-invite] portal link for payout ask', e?.message); }
        const brand = String(r.brand || 'Affiliate program');
        const c = applyMailCopy(await loadMailCopy(service, { companyId: r.company_entity_id, programId: r.program_id, kind: 'payout_details_request' }), {
          subject: `${brand}: where should we send your earnings?`, heading: 'Where should we send your earnings?',
          paragraphs: [
            `Hi ${escapeHtml(String(r.display_name || 'there'))}, you are all set on ${escapeHtml(brand)} \u2014 your code and links are live.`,
            'We do not have a PayPal email for you yet, so anything you earn waits until we do. Add it in your portal and it is done.',
          ],
          ctas: portal ? [{ url: portal.url, label: 'Add my payout email' }] : [],
        }, { name: r.display_name || 'there', brand, program: await programName(r.company_entity_id, r.program_id) });
        const { html, text } = renderMail({ brand, eyebrow: 'One thing left', heading: c.heading, paragraphs: c.paragraphs, ctas: c.ctas });
        const mail = await sendAffiliateMail({ service, resendKey, fetchImpl }, {
          companyId: r.company_entity_id, programId: r.program_id, affiliateId: r.affiliate_id,
          kind: 'payout_details_request', to: r.contact_email,
          subject: c.subject, html, text, triggeredBy: null, off: c.off,
        });
        results.push({ affiliate_id: r.affiliate_id, email: mail?.status ?? 'skipped', reason: mail?.reason ?? null });
      } catch (e) {
        console.error('[affiliate-invite] payout detail ask', r.affiliate_id, e?.message);
        results.push({ affiliate_id: r.affiliate_id, email: 'failed', reason: 'failed' });
      }
    }
    return results;
  }

  async function createSeedCodes({ company = null, claimIds = null, actor = null }) {
    let q = service.from('affiliate_seed_claims')
      .select('id, company_entity_id, program_id, affiliate_id, product_title, product_path, code, discount_percent, multiple, goal_days, feed_item_id')
      .eq('state', 'approved').is('shopify_discount_id', null).not('code', 'is', null)
      .order('decided_at', { ascending: true }).limit(25);
    if (company) q = q.eq('company_entity_id', company);
    if (claimIds?.length) q = q.in('id', claimIds);
    const { data: claims, error } = await q;
    if (error) throw new Error(error.message);
    const results = [];
    const caches = newStoreCaches();
    for (const c of claims || []) {
      const co = c.company_entity_id;
      const out = { seed_id: c.id, code: c.code };
      try {
        const st = await storeFor(co, c.program_id, caches);
        if (st.status) { results.push({ ...out, status: st.status, reason: st.reason }); continue; }
        const { conn } = st;
        const productId = await productIdForPath(conn, c.product_path, fetchImpl);
        if (!productId) { results.push({ ...out, status: 'no_product', reason: `${c.product_title} is not a product in ${conn.shop_domain}` }); continue; }
        const tz = caches.tzs.get(co) || 'UTC';
        const { data: a } = await service.from('affiliates').select('id, program_id, display_name, contact_email, status')
          .eq('id', c.affiliate_id).eq('company_entity_id', co).maybeSingle();
        const made = await makeCode(conn, { code: c.code, starts_on: localDay(now(), tz), ends_on: null,
          discount_percent: c.discount_percent, product_id: productId, affiliate: a?.display_name }, tz, fetchImpl);
        const { data: upd, error: uErr } = await service.from('affiliate_seed_claims')
          .update({ state: 'code_ready', shopify_discount_id: made.id, code_created_at: now().toISOString(), code_created_via_app: 'SILO' })
          .eq('id', c.id).eq('company_entity_id', co).eq('state', 'approved').select('id');
        if (uErr) { results.push({ ...out, status: 'failed', reason: uErr.message.replace(/^[a-z_]+:\s*/, '') }); continue; }
        if (!upd?.length) { results.push({ ...out, status: 'skipped', reason: 'No longer waiting.' }); continue; }
        results.push({ ...out, status: made.adopted ? 'adopted' : 'created', shopify_discount_id: made.id, shop: conn.shop_domain });
        try { if (a?.status === 'active') await sendSeedCode({ company: co, a, claim: c, actor }); }
        catch (e) { console.error('[affiliate-invite] seed notice', c.id, e?.message); }
      } catch (e) {
        console.error('[affiliate-invite] seed code', c.id, e?.message);
        const kind = ['needs_scope', 'taken'].includes(e?.kind) ? e.kind : 'failed';
        results.push({ ...out, status: kind, reason: String(e?.message || 'failed').slice(0, 240) });
      }
    }
    return results;
  }

  async function sendSeedCode({ company, a, claim, actor }) {
    const { data: co } = await service.from('entities').select('title').eq('id', company).maybeSingle();
    const brand = co?.title || 'Affiliate program';
    const { data: store } = await service.rpc('affiliate_program_store_url', { p_company: company, p_program: a.program_id });
    const shop = affiliateLink(store, claim.code, claim.product_path || '/');
    const pct = Number(claim.discount_percent);
    const paras = [
      `Hi ${escapeHtml(a.display_name)}, your ${escapeHtml(brand)} request for <strong>${escapeHtml(claim.product_title)}</strong> is approved.`,
      `Sell ${escapeHtml(String(Number(claim.multiple)))}× what you pay within ${escapeHtml(String(claim.goal_days))} days and ${escapeHtml(brand)} pays it back.`,
    ];
    // The product's own photo, from the item the brand shared to the portal.
    let image = null;
    if (claim.feed_item_id) {
      try {
        const { data: item } = await service.from('affiliate_feed_items').select('image_url, title')
          .eq('id', claim.feed_item_id).eq('company_entity_id', company).maybeSingle();
        if (item?.image_url) image = { url: item.image_url, alt: item.title || claim.product_title };
      } catch { /* no photo: the email still goes */ }
    }
    const c = applyMailCopy(await loadMailCopy(service, { companyId: company, programId: a.program_id, kind: 'seed_code' }), {
      subject: `${brand}: your code for ${claim.product_title}`, heading: claim.product_title || 'Your product code', paragraphs: paras,
      ctas: shop ? [{ url: shop, label: 'Get it now' }] : [],
    }, { name: a.display_name, brand, program: await programName(company, a.program_id), product: claim.product_title, code: claim.code,
      discount: `${pct}% off`, multiple: String(Number(claim.multiple)), days: String(claim.goal_days) });
    const { html, text } = renderMail({ brand, eyebrow: 'Product request approved', heading: c.heading, image,
      paragraphs: c.paragraphs, code: claim.code, codeNote: `${pct}% off this product · one use · for you only`,
      ctas: c.ctas, footer: 'Please do not share this code.' });
    return sendAffiliateMail({ service, resendKey, fetchImpl }, { companyId: company, programId: a.program_id, affiliateId: a.id,
      kind: 'seed_code', to: a.contact_email, subject: c.subject, html, text, triggeredBy: actor, off: c.off });
  }

  /**
   * Make one code in EVERY store the program sells through (Blake
   * 2026-12-03), and record what each store said on its own row.
   *
   * A discount belongs to one store, so this is one makeCode a store -- each
   * adopting SILO's own discount if it is already there, which is what makes
   * a retry safe per store. A store that refuses does NOT stop the others:
   * the code goes live as soon as one store has it, because a rep whose code
   * works in the online store should not wait on a retail store whose token
   * needs reconnecting, and the refusal is on its row to be retried.
   *
   * Returns one entry per store, successes carrying `id`.
   */
  async function makeEverywhere(co, c, st, { tz, sched, affiliate }) {
    const stem = String(c.code);
    let renames = 0;
    let per = [];
    for (let i = 0; i < st.stores.length; i++) {
      const conn = st.stores[i];
      try {
        const made = await makeCode(conn, { ...c, affiliate }, tz, fetchImpl, sched);
        per.push({ shop: conn.shop_domain, status: made.adopted ? 'adopted' : 'created', id: made.id });
      } catch (e) {
        const kind = ['needs_scope', 'taken'].includes(e?.kind) ? e.kind : 'failed';
        // A code SILO picked by itself on joining (created_by null) has not
        // been shown to anyone yet: while NO store has it, take the next free
        // text and start the stores over. A code a person chose is theirs to
        // change -- and once a store HAS made it, the text is out there, so a
        // later store that refuses keeps its own reason instead.
        if (kind === 'taken' && !c.created_by && !per.some((x) => x.id) && renames < 3) {
          let renamed = false;
          while (!renamed && renames < 3) {
            const text = `${stem}${'BCD'[renames]}`;
            renames += 1;
            const { data: re, error: rErr } = await service.from('affiliate_codes').update({ code: text })
              .eq('id', c.id).eq('company_entity_id', co).eq('status', 'pending').select('id');
            if (!rErr && re?.length) { c.code = text; renamed = true; }
          }
          if (renamed) { per = []; i = -1; continue; }
        }
        per.push({ shop: conn.shop_domain, status: kind, reason: String(e?.message || 'failed').slice(0, 240) });
      }
    }
    // Every store's answer, kept: an id to pause and end by, or the reason
    // this store is still owed the code (which is the sweep's work queue).
    for (const pr of per) {
      await saveCodeShop(co, c.id, pr.shop, pr.id
        ? { shopify_discount_id: pr.id, shopify_created_at: now().toISOString(), shopify_created_via_app: 'SILO',
          shopify_create_error: null, shopify_ended_at: null, shopify_end_error: null }
        : { shopify_create_error: `${pr.reason || pr.status}`.slice(0, 240) });
    }
    for (const pb of st.problems) {
      await saveCodeShop(co, c.id, pb.shop_domain, { shopify_create_error: `${pb.reason || pb.status}`.slice(0, 240) });
      per.push({ shop: pb.shop_domain, status: pb.status, reason: pb.reason });
    }
    return per;
  }

  /** How a code's stores read as one outcome, and why. */
  function aggregateMade(per) {
    const ok = per.filter((p) => p.id);
    const bad = per.filter((p) => !p.id);
    if (!ok.length) return null;
    if (!bad.length) return { status: ok.every((p) => p.status === 'adopted') ? 'adopted' : 'created', reason: null };
    return { status: 'partial',
      reason: `live in ${ok.map((p) => p.shop).join(', ')}; not in ${bad.map((p) => `${p.shop} (${p.reason || p.status})`).join('; ')}` };
  }

  // Live codes looked at per run when filling in the stores they are missing
  // from (below). One read; only the pairs actually missing cost a Shopify call.
  // The WINDOW, not the whole list: which codes fall in it is
  // `stores_checked_at` (20261204060000), never-looked-at first and then
  // longest ago, so a company with more live codes than this has every one of
  // them reached over successive runs instead of the same newest 300 forever.
  const COVERAGE_CODES = 300;

  /**
   * The LIVE codes that are not in every store their program sells through,
   * made in the stores they are missing from (Blake 2026-12-03).
   *
   * Two things put a code in this state and neither can be fixed at the
   * moment it happens: a store that refused when the code was made (a token
   * to reconnect, Shopify down, a store promo already using the text), and a
   * store the brand TICKED AFTER the code was made -- the brand opens a new
   * retail store, and every rep's code has to appear in it.
   *
   * A code SILO ADOPTED from the brand (rep import) is looked up and adopted
   * in the other store, never created: their code is their own, and a store
   * that does not have it may not be meant to.
   *
   * Bounded by `max` Shopify-touching pairs a run, so the nightly sweep
   * cannot turn into an unbounded walk; the rest are picked up next run.
   */
  async function fillCodeStores({ company = null, codeIds = null, max = 25, caches }) {
    const results = [];
    let q = service.from('affiliate_codes')
      .select('id, company_entity_id, program_id, affiliate_id, code, status, starts_on, ends_on, adopted_at, adopted_starts_at, adopted_ends_at, discount_percent, created_by, source, shopify_discount_id, shopify_paused_at, shopify_ended_at, paused_at')
      .eq('status', 'active').is('shopify_ended_at', null)
      .order('stores_checked_at', { ascending: true, nullsFirst: true })
      .order('created_at', { ascending: false }).limit(COVERAGE_CODES);
    if (company) q = q.eq('company_entity_id', company);
    if (codeIds?.length) q = q.in('id', codeIds);
    const { data: codes, error } = await q;
    if (error) throw new Error(error.message);
    // Who is paused or ended, read once for the whole window: a code whose
    // rep is not earning must be OFF in every store, and a switch-off that
    // failed -- or a code the brand's AI made while the rep was paused --
    // left it live with nothing coming back for it (audit 2026-12-04). A
    // read that fails skips that check for this run; it never guesses.
    const repStatus = new Map();
    const repIds = [...new Set((codes || []).map((c) => c.affiliate_id).filter(Boolean))];
    for (let i = 0; i < repIds.length; i += 100) {
      const { data: reps, error: repErr } = await service.from('affiliates')
        .select('id, status, resume_on').in('id', repIds.slice(i, i + 100));
      if (repErr) { console.error('[affiliate-invite] rep status for the store sweep', repErr.message); break; }
      for (const r of reps || []) repStatus.set(r.id, r);
    }
    let spent = 0;
    // The codes this run FINISHED looking at, stamped at the end so the next
    // run starts on the ones it did not reach. A code the budget ran out on
    // is left unstamped on purpose: it is first in line next time.
    const examined = [];
    for (const c of codes || []) {
      if (spent >= max) break;
      const co = c.company_entity_id;
      let st; let shops;
      try {
        st = await storesFor(co, c.program_id, caches);
        if (st.status) { examined.push(c.id); continue; }
        shops = await codeShops(co, c.id);
      } catch (e) { console.error('[affiliate-invite] code stores', c.id, e?.message); continue; }
      // An older code with no record: find the store it was made in first,
      // or the fill below would try to make it there a second time.
      // A store that could not be asked may be the one that holds it: the
      // code is left for a later run with nothing made.
      const legacy = await healLegacyShops(co, c, st, shops, caches);
      if (legacy?.status === 'unknown') {
        results.push({ code_id: c.id, code: c.code, status: 'failed', reason: legacy.reason });
        // Stamped all the same: a store that never answers must not hold
        // this code at the front of every run, ahead of the rest.
        examined.push(c.id);
        continue;
      }
      // A store where SILO holds no discount of its own. One CONNECTED to the
      // brand's own discount (an import from another app) is looked at again
      // on every sweep: that discount can expire or be deleted (an app
      // uninstalled), and the store must then stop counting and get SILO's code.
      const missing = st.stores.filter((conn) => !shopDiscountId(c, shops, conn));
      // Still ON, or last switch-off refused, in a store while its rep is
      // paused or ended.
      const rep = repStatus.get(c.affiliate_id);
      // A code paused ON ITS OWN is owed the same sweep as a paused rep's
      // (20261217223500): SILO says it is off, so no store may have it live.
      const offNow = Boolean(c.paused_at) || (rep && ['paused', 'terminated'].includes(rep.status));
      const owedOff = offNow
        ? st.stores.filter((conn) => {
          const row = shops.get(String(conn.shop_domain || '').toLowerCase());
          return Boolean(row?.shopify_discount_id) && !row.shopify_ended_at && (!row.shopify_paused_at || Boolean(row.shopify_pause_error));
        })
        : [];
      if (owedOff.length) {
        spent += owedOff.length;
        const r = await setCodeActive(co, c, false, caches, { resume_on: rep?.resume_on });
        await storeCodeActive(co, c.id, codeActivePatch(false, r));
        results.push({ code_id: c.id, code: c.code, status: r.status, reason: r.reason, switched_off: true });
        // What the stores say now, for the fill below.
        try { shops = await codeShops(co, c.id); } catch (e) { console.error('[affiliate-invite] code stores', c.id, e?.message); continue; }
      }
      // A store the brand UNTICKED: its discount is switched off here, so a
      // sweep settles it even when nobody presses anything in Studio.
      const dropped = droppedStores(st, shops, caches, co);
      // A store ticked AGAIN after being dropped: its discount is off and
      // its record says so, so neither the make above nor the pause below
      // would touch it. It is switched back on, unless the rep is paused --
      // then only the record is corrected, because off is where it belongs.
      const back = st.stores.filter((conn) => {
        const row = shops.get(String(conn.shop_domain || '').toLowerCase());
        return Boolean(row?.shopify_discount_id && row.shopify_ended_at);
      });
      if (!missing.length && !dropped.length && !back.length) { examined.push(c.id); continue; }
      // A zone that could NOT be read is null here, never UTC: making the
      // code uses the same fallback the create path has always used, but the
      // arming that follows is guarded on the real answer, because UTC
      // standing in for a Pacific brand puts a blackout eight hours out.
      const tzRead = caches.tzs.get(co) || null;
      const tz = tzRead || 'UTC';
      const { data: a } = await service.from('affiliates').select('display_name, status, pause_on, resume_on').eq('id', c.affiliate_id).eq('company_entity_id', co).maybeSingle();
      const sched = { pause_on: a?.pause_on, resume_on: a?.resume_on, today: localDay(now(), tz) };
      if (dropped.length) {
        spent += dropped.length;
        for (const r of await offDropped(co, c, st, shops, caches)) {
          results.push({ code_id: c.id, code: c.code, shop: r.shop, status: r.status === 'removed' ? 'removed' : r.status, reason: r.reason });
        }
      }
      for (const conn of back) {
        if (spent >= max) break;
        spent += 1;
        const row = shops.get(String(conn.shop_domain || '').toLowerCase());
        const out = { code_id: c.id, code: c.code, shop: conn.shop_domain };
        // Off -- the rep paused or ended, or this code paused on its own
        // (20261217223500) -- is not brought back by a store being re-ticked.
        if (['paused', 'terminated'].includes(a?.status) || c.paused_at) {
          await saveCodeShop(co, c.id, conn.shop_domain, { shopify_ended_at: null, shopify_end_error: null, shopify_paused_at: now().toISOString() });
          results.push({ ...out, status: 'paused' });
          continue;
        }
        if (!tzRead) { results.push({ ...out, status: 'failed', reason: 'This company\'s timezone could not be read, so the code was left off in this store.' }); continue; }
        const r = await oneStoreActive(co, c, true, conn, row.shopify_discount_id, tzRead, sched);
        if (r.status === 'resumed' || r.status === 'gone') await saveCodeShop(co, c.id, conn.shop_domain, { shopify_ended_at: null, shopify_end_error: null });
        results.push({ ...out, status: r.status === 'resumed' ? 'back' : r.status, reason: r.reason });
      }
      const filled = [];
      for (const conn of missing) {
        if (spent >= max) break;
        spent += 1;
        const out = { code_id: c.id, code: c.code, shop: conn.shop_domain };
        const prevBrand = shops.get(String(conn.shop_domain || '').toLowerCase())?.brand_discount_id || null;
        // Anything but a live connection drops the old one, so the store
        // stops counting the moment the brand's discount is gone.
        const unlink = prevBrand ? { brand_discount_id: null } : {};
        try {
          let id = null; let how = null;
          // What this store already holds under the code's text. The brand's
          // own discount there (an imported code from another app) is
          // CONNECTED, not replaced: it counts as the code being in that
          // store, and SILO never switches it (Blake 2026-12-16: "fine to
          // create in all stores, but migrated if already live should connect
          // that"). A store without it gets SILO's own code.
          const found = await lookupCode(conn, c.code, fetchImpl);
          const silos = found?.basic && String(found.title || '').startsWith(SILO_TITLE);
          if (found && c.adopted_at && found.basic && !found.many_codes) { id = found.shopify_discount_id; how = 'adopted'; }
          // Only a code the brand brought in (an import): a code SILO made whose
          // text another discount holds in this store is a clash to settle,
          // never something to count as the rep's.
          else if (found && !silos && c.source === 'shopify_discount_code') {
            // Only a discount a shopper can use counts. Expired or scheduled is
            // there but not live: said so, never counted, and nothing is made
            // (Shopify refuses a second discount with the same text).
            if (found.shopify_status !== 'ACTIVE') {
              const reason = `${c.code} is in this store but not live (${String(found.shopify_status || 'unknown').toLowerCase()})`;
              await saveCodeShop(co, c.id, conn.shop_domain, { ...unlink, shopify_create_error: reason });
              results.push({ ...out, status: 'not_live', reason });
              continue;
            }
            if (prevBrand === found.shopify_discount_id) continue;
            await saveCodeShop(co, c.id, conn.shop_domain, { brand_discount_id: found.shopify_discount_id, shopify_create_error: null });
            results.push({ ...out, status: 'connected', brand_discount_id: found.shopify_discount_id });
            continue;
          } else {
            // A code SILO did not price (an import) gives what the program
            // gives; its own percent, where it has one, wins.
            const pct = Number(c.discount_percent) > 0 ? c.discount_percent : caches.progs.get(c.program_id)?.default_discount_percent;
            const made = await makeCode(conn, { ...c, discount_percent: pct, affiliate: a?.display_name }, tz, fetchImpl, sched);
            id = made.id; how = made.adopted ? 'adopted' : 'created';
          }
          await saveCodeShop(co, c.id, conn.shop_domain, { ...unlink, shopify_discount_id: id, shopify_created_at: now().toISOString(),
            shopify_created_via_app: 'SILO', shopify_create_error: null, shopify_ended_at: null, shopify_end_error: null });
          filled.push({ conn, id });
          results.push({ ...out, status: how, shopify_discount_id: id });
        } catch (e) {
          const kind = ['needs_scope', 'taken'].includes(e?.kind) ? e.kind : 'failed';
          const reason = String(e?.message || 'failed').slice(0, 240);
          await saveCodeShop(co, c.id, conn.shop_domain, { ...unlink, shopify_create_error: reason });
          results.push({ ...out, status: kind, reason });
        }
      }
      if (filled.length) {
        // A paused affiliate's new store copy goes straight off: a code made
        // into a store today must not be live at that store's checkout while
        // SILO says the rep is paused or ended -- or while the CODE itself is
        // paused on its own (20261217223500).
        if (['paused', 'terminated'].includes(a?.status) || c.paused_at) {
          for (const f of filled) {
            const r = await oneStoreActive(co, c, false, f.conn, f.id, tzRead, sched);
            if (r.status !== 'paused') console.error('[affiliate-invite] pause filled code', c.id, f.conn.shop_domain, r.reason || r.status);
          }
        } else if (a?.pause_on || a?.resume_on) {
          // A blackout already saved is written into the new store's window too.
          const r = await alignCode(co, c, { pause_on: a.pause_on, resume_on: a.resume_on }, caches);
          if (!['armed', 'paused', 'gone'].includes(r.status)) console.error('[affiliate-invite] arming a filled code', c.id, r.reason || r.status);
        }
      }
      if (spent < max) examined.push(c.id);
    }
    // Fail-soft: the stamp is only an order, so a write that does not land
    // costs a repeat look, never a missed store.
    if (examined.length) {
      const { error: stampErr } = await service.from('affiliate_codes')
        .update({ stores_checked_at: now().toISOString() }).in('id', examined);
      if (stampErr) console.error('[affiliate-invite] code stores cursor', stampErr.message);
    }
    return results;
  }

  // Retired codes looked at per nightly run (below).
  const RETIRED_SWEEP = 25;

  /**
   * Retired codes that are still ON in Shopify, switched off (audit
   * 2026-12-04). Retiring a code asks Shopify once, at the moment a person
   * presses it; a store that refused then, or a code retired by any path
   * that is not that button, stayed live at checkout with nothing coming
   * back for it. This is the same end the button runs (endEverywhere), for
   * every company, oldest-looked-at first so one code that keeps refusing
   * cannot sit in front of the rest. Only codes SILO knows by discount id.
   */
  async function endRetiredCodes({ caches }) {
    const { data: codes, error } = await service.from('affiliate_codes')
      .select('id, company_entity_id, program_id, code, status, shopify_discount_id, shopify_paused_at, shopify_ended_at')
      .eq('status', 'retired').not('shopify_discount_id', 'is', null).is('shopify_ended_at', null)
      .order('stores_checked_at', { ascending: true, nullsFirst: true })
      .order('created_at', { ascending: true }).limit(RETIRED_SWEEP);
    if (error) throw new Error(error.message);
    const results = [];
    for (const c of codes || []) {
      if (!c.shopify_discount_id || c.shopify_ended_at) continue;
      const co = c.company_entity_id;
      const r = await endEverywhere(co, c, caches);
      const ended = r.status === 'ended' || r.status === 'gone';
      await service.from('affiliate_codes')
        .update(ended ? { shopify_ended_at: now().toISOString(), shopify_end_error: null } : { shopify_end_error: r.reason || r.status })
        .eq('id', c.id).eq('company_entity_id', co).eq('status', 'retired');
      results.push({ code_id: c.id, code: c.code, status: ended ? 'ended' : r.status, reason: r.reason, retired: true });
    }
    if (codes?.length) {
      const { error: stampErr } = await service.from('affiliate_codes')
        .update({ stores_checked_at: now().toISOString() }).in('id', codes.map((c) => c.id));
      if (stampErr) console.error('[affiliate-invite] retired codes cursor', stampErr.message);
    }
    return results;
  }

  async function createShopifyCodes({ company = null, codeIds = null, actor = null, from = null }) {
    // Keyset pages of 25 by (created_at, id). A code SILO cannot make stays
    // pending, so re-reading the first page would let one company's waiting
    // codes hide every newer one; the sweep walks past them instead, up to
    // SWEEP_PAGES pages a run. A staff call or a single code is one page.
    const pages = !company && !codeIds?.length ? SWEEP_PAGES : 1;
    const codes = [];
    // The sweep resumes where the caller's last request stopped (next, below).
    let after = from && UUID_RE.test(String(from.id || '')) && !Number.isNaN(Date.parse(from.created_at || '')) ? { id: String(from.id), created_at: String(from.created_at) } : null;
    let more = false;
    for (let page = 0; page < pages; page++) {
      let q = service.from('affiliate_codes')
        .select('id, company_entity_id, program_id, affiliate_id, code, starts_on, ends_on, discount_percent, created_at, created_by')
        .eq('status', 'pending').order('created_at').order('id').limit(25);
      if (company) q = q.eq('company_entity_id', company);
      if (codeIds?.length) q = q.in('id', codeIds);
      if (after) q = q.or(`created_at.gt."${after.created_at}",and(created_at.eq."${after.created_at}",id.gt.${after.id})`);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      codes.push(...(data || []));
      if (!data || data.length < 25) { more = false; break; }
      after = data[data.length - 1];
      more = true;
    }
    const next = pages > 1 && more ? { created_at: after.created_at, id: after.id } : null;
    const results = [];
    const caches = newStoreCaches();
    for (const c of codes || []) {
      const co = c.company_entity_id;
      const out = { code_id: c.id, code: c.code };
      try {
        const st = await storesFor(co, c.program_id, caches);
        if (st.status) { results.push({ ...out, status: st.status, reason: st.reason }); continue; }
        const tzs = caches.tzs;
        const tzOf = (c2) => tzs.get(c2) || 'UTC';
        // The affiliate's SCHEDULE comes with their name: a code minted after
        // a blackout was already saved is made with that blackout in its
        // window, instead of being born live and waiting for the run to
        // notice (review cycle 1 of #1483).
        const { data: a } = await service.from('affiliates').select('display_name, status, pause_on, resume_on').eq('id', c.affiliate_id).eq('company_entity_id', co).maybeSingle();
        const schedOf = (c2) => ({ pause_on: a?.pause_on, resume_on: a?.resume_on, today: localDay(now(), tzOf(c2)) });
        const per = await makeEverywhere(co, c, st, { tz: tzOf(co), sched: schedOf(co), affiliate: a?.display_name });
        out.code = c.code;
        const made = aggregateMade(per);
        if (!made) {
          // No store has it. The first store's refusal is the code's, in the
          // same words a single-store program has always been given.
          const w = per[0] || { status: 'failed', reason: 'Shopify did not answer. Try again.' };
          const reason = w.status === 'taken'
            ? `${w.reason}; give this affiliate a different code, or Cancel it and add it as made by hand if it is theirs`
            : w.reason || w.status;
          results.push({ ...out, status: w.status, reason: String(reason).slice(0, 240), stores: per });
          continue;
        }
        const first = per.find((p) => p.id);
        // Conditional on still pending: a code cancelled (or made by the AI)
        // meanwhile is left as it is. Activating runs the overlap guard.
        // The code's own shopify_discount_id is the FIRST store's -- the store
        // its links open -- and every existing reader of that column means
        // "SILO made this code", which is still exactly true.
        const { data: upd, error: uErr } = await service.from('affiliate_codes')
          .update({ status: 'active', shopify_discount_id: first.id, shopify_created_at: now().toISOString(), shopify_created_via_app: 'SILO', changed_by: actor })
          .eq('id', c.id).eq('company_entity_id', co).eq('status', 'pending').select('id');
        if (uErr) { results.push({ ...out, status: 'failed', reason: uErr.message.replace(/^[a-z_]+:\s*/, '') }); continue; }
        if (!upd?.length) { results.push({ ...out, status: 'skipped', reason: 'No longer waiting.' }); continue; }
        results.push({ ...out, status: made.status, reason: made.reason, shopify_discount_id: first.id,
          shop: first.shop, stores: per, in_stores: per.filter((p) => p.id).length, of_stores: per.length });
        // A code that was still waiting when its affiliate was paused is
        // made and then turned straight off IN EVERY STORE, so pausing
        // someone means their code is off at checkout wherever it reaches
        // Shopify. The code row is right either way; a store that refuses
        // leaves the reason on it, which the row shows with the retry.
        if (a?.status === 'paused') {
          const r = await setCodeActive(co, { ...c, status: 'active', shopify_discount_id: first.id, shopify_paused_at: null, shopify_ended_at: null },
            false, caches, { pause_on: a.pause_on, resume_on: a.resume_on });
          await storeCodeActive(co, c.id, codeActivePatch(false, r));
          if (r.status !== 'paused') console.error('[affiliate-invite] pause new code', c.id, r.reason || r.status);
        }
        // The stores' windows are then made to AGREE with the schedule this
        // affiliate already has (review cycle 2 of #1483). Two paths need it
        // and neither is covered by making the code: a discount ADOPTED from
        // an earlier attempt keeps whatever window it was first made with,
        // and a code just deactivated for a paused affiliate has had its
        // future start replaced by an immediate expiry -- so a blackout saved
        // before the code existed would have been missing from both, and the
        // code usable through it until the run noticed. Best effort, like all
        // the arming: the run on the day is still behind it.
        if (a?.pause_on || a?.resume_on) {
          const r = await alignCode(co, { ...c, status: 'active', shopify_discount_id: first.id, shopify_ended_at: null,
            shopify_paused_at: a.status === 'paused' ? now().toISOString() : null }, { pause_on: a.pause_on, resume_on: a.resume_on }, caches);
          if (!['armed', 'paused', 'gone'].includes(r.status)) console.error('[affiliate-invite] arming a new code', c.id, r.reason || r.status);
        }
        try { await deliverCodeNotices({ code_id: c.id }); } catch (e) { console.error('[affiliate-invite] live notice', c.id, e?.message); }
      } catch (e) {
        console.error('[affiliate-invite] shopify code', c.id, e?.message);
        const kind = ['needs_scope', 'taken'].includes(e?.kind) ? e.kind : 'failed';
        const reason = kind === 'taken' ? `${String(e.message)}; give this affiliate a different code, or Cancel it and add it as made by hand if it is theirs` : String(e?.message || 'failed');
        results.push({ ...out, status: kind, reason: reason.slice(0, 240) });
      }
    }
    // Then the stores LIVE codes are still missing from: a store that refused
    // earlier, or one the brand ticked after the code was made. Same walk,
    // same records; bounded, and never blocking the codes above.
    try {
      const filled = await fillCodeStores({ company, codeIds, caches, max: pages > 1 ? 50 : 25 });
      if (filled.length) results.push(...filled.map((f) => ({ ...f, filled: true })));
    } catch (e) { console.error('[affiliate-invite] filling code stores', e?.message); }
    // And, on the all-company sweep's first request only, retired codes a
    // store never switched off.
    if (!company && !codeIds?.length && !from) {
      try { results.push(...await endRetiredCodes({ caches })); }
      catch (e) { console.error('[affiliate-invite] ending retired codes', e?.message); }
    }
    results.next = next;
    return results;
  }

  return async function handle(req) {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    if (req.method !== 'POST') return reply({ error: 'POST only' }, 405);
    const authHeader = req.headers.get('Authorization') || '';
    if (!/^Bearer\s+\S+/.test(authHeader)) return reply({ error: 'Unauthorized' }, 401);

    // deliver_code_notices sends only mail the database already owes (a code
    // went live) and claims each notice once, so it needs no staff session:
    //   * with a code_id, any caller the platform admits (the mcp function
    //     calls it right after the AI marks a code created, with the public
    //     key -- mcp holds no service key). The worst a stranger can do is
    //     make that one owed email go out a few seconds sooner, once.
    //   * without one (the sweep across every company), a service key only.
    //     The runtime's own key is compared in constant time first. Failing
    //     that, Auth itself is asked whether the presented key may act as the
    //     service role: the key this runtime injects and the one the nightly
    //     workflow holds are both genuine service keys but need not be the
    //     same string, and comparing bytes refused the sweep every night from
    //     its first run (2026-11-11 to 11-13: `deliver_code_notices 401`).
    //     Any doubt -- no probe, a probe error, anything but `true` -- refuses.
    let peek = null;
    try { peek = await req.clone().json(); } catch { /* handled below */ }
    // Without a staff session: one code by id (the portal, right after a
    // signup queued it -- the worst a stranger can do is make an owed code
    // appear in Shopify sooner), or every company with a service key.
    if (peek?.action === 'create_shopify_codes') {
      const codeId = UUID_RE.test(String(peek.code_id || '')) ? String(peek.code_id) : null;
      // One PRODUCT code by id, on the same terms as code_id above: the
      // portal asks right after a shared product was claimed, which the
      // database already approved (20261120030000). The claim decides what is
      // made; the id only brings it forward from tonight's sweep.
      const seedId = UUID_RE.test(String(peek.seed_id || '')) ? String(peek.seed_id) : null;
      if (seedId && !codeId) {
        try { return reply({ results: await createSeedCodes({ claimIds: [seedId] }) }); }
        catch (err) { console.error('[affiliate-invite] seed code by id', err?.message); return reply({ error: 'Could not make codes' }, 500); }
      }
      let sweep = false;
      if (!codeId) {
        sweep = Boolean(serviceKey) && safeEqual(authHeader, `Bearer ${serviceKey}`);
        if (!sweep && isServiceToken && !Array.isArray(peek.code_ids)) {
          try { sweep = (await isServiceToken(authHeader.replace(/^Bearer\s+/, ''))) === true; } catch { sweep = false; }
        }
      }
      if (codeId || sweep) {
        try {
          const results = await createShopifyCodes({ codeIds: codeId ? [codeId] : null, from: codeId ? null : peek.after });
          const next = results.next ?? null;
          // The sweep's first request also makes approved product codes.
          if (sweep && !peek.after) results.push(...await createSeedCodes({}));
          return reply({ results, next });
        }
        catch (err) { console.error('[affiliate-invite] shopify codes', err?.message); return reply({ error: 'Could not make codes' }, 500); }
      }
      // Otherwise a staff session, below: that person's own company.
    }
    // The two-hourly scheduled pause/resume run. Service key only: it acts for
    // every company, so there is no caller whose authority could stand in.
    if (peek?.action === 'apply_code_schedules') {
      let isService = Boolean(serviceKey) && safeEqual(authHeader, `Bearer ${serviceKey}`);
      if (!isService && isServiceToken) {
        try { isService = (await isServiceToken(authHeader.replace(/^Bearer\s+/, ''))) === true; }
        catch { isService = false; }
      }
      if (!isService) return reply({ error: 'Unauthorized' }, 401);
      try {
        const out = await applyCodeSchedules({ after: peek.after });
        // ...and tells each rep whose code just paused, came back or ended,
        // by a day above or by a person since the last run. Once per run (the
        // first page), after the days are applied so today's pause is in it.
        let status_notices = null;
        let payout_detail_asks = null;
        if (!peek.after) {
          try { status_notices = await deliverStatusNotices(); } catch (e) { console.error('[affiliate-invite] status notices', e?.message); }
          // ...and asks whoever joined without payout details, once.
          try { payout_detail_asks = await deliverPayoutDetailAsks(); } catch (e) { console.error('[affiliate-invite] payout detail asks', e?.message); }
        }
        return reply({ ...out, status_notices, payout_detail_asks });
      }
      catch (err) { console.error('[affiliate-invite] code schedules', err?.message); return reply({ error: 'Could not apply schedules' }, 500); }
    }
    if (peek?.action === 'deliver_code_notices') {
      const codeId = UUID_RE.test(String(peek.code_id || '')) ? String(peek.code_id) : null;
      let isService = Boolean(serviceKey) && safeEqual(authHeader, `Bearer ${serviceKey}`);
      if (!isService && !codeId && isServiceToken) {
        try { isService = (await isServiceToken(authHeader.replace(/^Bearer\s+/, ''))) === true; }
        catch { isService = false; }
      }
      if (!codeId && !isService) return reply({ error: 'Unauthorized' }, 401);
      try {
        const delivered = await deliverCodeNotices({ code_id: codeId });
        // The nightly run (service, no code) also sends the earnings notices.
        let earnings = null;
        // ...and the "you were paid" emails nobody was in Studio to trigger.
        let paid = null;
        if (isService && !codeId) {
          try { earnings = await deliverEarningsNotices(); } catch (e) { console.error('[affiliate-invite] earnings notices', e?.message); }
          try { paid = await deliverPaidNotices(); } catch (e) { console.error('[affiliate-invite] paid notices', e?.message); }
        }
        return reply({ delivered, earnings, paid });
      }
      catch (err) { console.error('[affiliate-invite] notices', err?.message); return reply({ error: 'Could not deliver notices' }, 500); }
    }

    // 1. Authority, answered by the database AS THE CALLER. An error here is a
    //    refused session (expired, password-only with 2FA enrolled, revoked
    //    integration token) and aborts before any service-role call.
    //    The permission AND the company come back from ONE statement: asked as
    //    two requests, a person who manages company A could switch to company
    //    B between them and have B's rows written under A's authorization.
    const caller = userClientFor(authHeader);
    const { data: company, error: gateErr } = await caller.rpc('affiliate_managed_company');
    if (gateErr) return reply({ error: 'Your session could not be verified. Sign in again.' }, 401);
    if (!company || !UUID_RE.test(String(company))) {
      return reply({ error: 'Managing affiliates needs Affiliate Studio access for your active company.' }, 403);
    }
    // Who, for the audit columns. Read only AFTER the caller-token gate above
    // has accepted the session.
    const jwt = authHeader.replace(/^Bearer\s+/i, '');
    const { data: who } = await service.auth.getUser(jwt);
    const actor = who?.user?.id ?? null;

    // 1b. WHICH programs. affiliate_managed_company() answers "manages at
    //     least one program of this company", and since 20261121210000 a
    //     grant may name ONE program -- so the company is no longer the whole
    //     answer for an action that takes a row id from the request. The
    //     database trigger cannot help here: it sees the service client, not
    //     the staff caller behind it. So every such action asks the caller's
    //     own session whether that program is theirs, before the service role
    //     reads or mints anything for it (review of #1350).
    const allowProgram = async (programId) => {
      if (!programId) return true;
      const { data, error } = await caller.rpc('can_manage_affiliate_program', { p_program: programId });
      // Before that migration is applied the function does not exist, and
      // nobody is scoped: the company gate above is then the whole answer,
      // exactly as it was. Any other error refuses.
      if (error) return error.code === '42883' || /could not find the function|does not exist/i.test(String(error.message || ''));
      return data === true;
    };
    const refuseProgram = () => reply({ error: 'That belongs to a program you were not given access to.' }, 403);

    let body;
    try { body = await req.json(); } catch { return reply({ error: 'Invalid JSON' }, 400); }
    const action = body?.action;

    try {
      if (action === 'create_shopify_codes') {
        const ids = Array.isArray(body.code_ids) ? body.code_ids.filter((x) => UUID_RE.test(String(x))).slice(0, 25) : null;
        const seedIds = Array.isArray(body.seed_ids) ? body.seed_ids.filter((x) => UUID_RE.test(String(x))).slice(0, 25) : null;
        // Asked by id, the ids decide which programs are touched, so they are
        // checked before Shopify is called for any of them. Asked for none,
        // the sweep reads only what this caller can already see.
        for (const [tbl, want] of [['affiliate_codes', ids], ['affiliate_seed_claims', seedIds]]) {
          if (!want?.length) continue;
          const { data: rows } = await service.from(tbl).select('program_id')
            .eq('company_entity_id', company).in('id', want);
          for (const r of rows || []) if (!await allowProgram(r.program_id)) return refuseProgram();
        }
        // Product codes only when asked by id (Studio, right after approving).
        if (seedIds?.length && !ids?.length) return reply({ results: await createSeedCodes({ company, claimIds: seedIds, actor }) });
        const results = await createShopifyCodes({ company, codeIds: ids?.length ? ids : null, actor });
        if (!ids?.length) results.push(...await createSeedCodes({ company, actor }));
        return reply({ results });
      }

      // Turn ended codes off in Shopify (audit 2026-11-18). Only codes this
      // company already retired in SILO, and only ones SILO knows by
      // Shopify id. Each outcome is stored on the code, so "off", "could not"
      // and "never tried" are three different records.
      if (action === 'end_shopify_codes') {
        // Every id asked for gets an outcome: more than 25 is refused, never
        // cut short (review on #1331), and an id that is not a retired code
        // of this company says so.
        const ids = Array.isArray(body.code_ids) ? [...new Set(body.code_ids.filter((x) => UUID_RE.test(String(x))))] : [];
        if (!ids.length) return reply({ error: 'code_ids are required' }, 400);
        if (ids.length > 25) return reply({ error: 'At most 25 codes at a time.' }, 400);
        const { data: codes, error: cErr } = await service.from('affiliate_codes')
          .select('id, company_entity_id, program_id, code, status, shopify_discount_id, shopify_ended_at')
          .eq('company_entity_id', company).eq('status', 'retired').in('id', ids);
        if (cErr) throw new Error(cErr.message);
        const caches = newStoreCaches();
        const results = [];
        for (const c of codes || []) {
          const out = { code_id: c.id, code: c.code };
          // Every id asked for gets an outcome, including this one: a code of
          // a program this caller was not given is left exactly as it is.
          if (!await allowProgram(c.program_id)) {
            results.push({ ...out, status: 'not_yours', reason: 'a program you were not given access to, so it was left as it is' });
            continue;
          }
          if (c.shopify_ended_at) { results.push({ ...out, status: 'ended' }); continue; }
          if (!c.shopify_discount_id) { results.push({ ...out, status: 'manual', reason: 'SILO did not make this code. Turn it off in Shopify yourself.' }); continue; }
          const r = await endEverywhere(company, c, caches);
          const status = r.status; const reason = r.reason;
          const done = status === 'ended' || status === 'gone';
          await service.from('affiliate_codes')
            .update(done ? { shopify_ended_at: now().toISOString(), shopify_end_error: null } : { shopify_end_error: reason || status })
            .eq('id', c.id).eq('company_entity_id', company).eq('status', 'retired');
          results.push({ ...out, status: done ? 'ended' : status, reason });
        }
        const seen = new Set((codes || []).map((c) => c.id));
        for (const id of ids) if (!seen.has(id)) results.push({ code_id: id, status: 'not_retired', reason: 'not a retired code of this company, so it was left as it is' });
        return reply({ results });
      }

      // Pause and resume a LIVE code in Shopify (Blake 2026-12-02: pausing an
      // affiliate has to switch their code off too). Unlike ending, the code
      // stays 'active' in SILO -- it is the affiliate who is paused, and the
      // same code comes back -- so the Shopify side is recorded on its own
      // two columns (20261202230000). Only codes of this company, only the
      // ones SILO made, and each id gets an outcome.
      if (action === 'set_shopify_codes_active') {
        if (typeof body.active !== 'boolean') return reply({ error: 'active must be true or false' }, 400);
        const on = body.active;
        const ids = Array.isArray(body.code_ids) ? [...new Set(body.code_ids.filter((x) => UUID_RE.test(String(x))))] : [];
        if (!ids.length) return reply({ error: 'code_ids are required' }, 400);
        if (ids.length > 25) return reply({ error: 'At most 25 codes at a time.' }, 400);
        const { data: codes, error: cErr } = await service.from('affiliate_codes')
          .select('id, company_entity_id, program_id, affiliate_id, code, status, starts_on, ends_on, adopted_starts_at, adopted_ends_at, discount_percent, shopify_discount_id, shopify_paused_at, shopify_pause_error, shopify_ended_at, paused_at')
          .eq('company_entity_id', company).eq('status', 'active').in('id', ids);
        if (cErr) throw new Error(cErr.message);
        // Their affiliates' scheduled days, so a press by hand works WITH the
        // schedule: a pause arms the resume day, and a resume keeps the window
        // ending at a pause day still to come instead of wiping it out.
        const scheds = await schedFor(company, [...new Set((codes || []).map((c) => c.affiliate_id).filter(Boolean))]);
        const caches = newStoreCaches();
        const results = [];
        for (const c of codes || []) {
          const out = { code_id: c.id, code: c.code };
          if (!await allowProgram(c.program_id)) {
            results.push({ ...out, status: 'not_yours', reason: 'a program you were not given access to, so it was left as it is' });
            continue;
          }
          if (!c.shopify_discount_id) {
            results.push({ ...out, status: 'manual', reason: `SILO did not make this code. Turn it ${on ? 'back on' : 'off'} in Shopify yourself.` });
            continue;
          }
          if (c.shopify_ended_at) {
            results.push({ ...out, status: 'ended', reason: 'already turned off in Shopify when it was retired' });
            continue;
          }
          // Already where it was asked to be: nothing is sent to Shopify. A
          // row carrying an error is NOT that -- the last try did not finish,
          // so the store is asked again rather than trusted.
          const pausedNow = Boolean(c.shopify_paused_at);
          if (on !== pausedNow && !c.shopify_pause_error) {
            results.push({ ...out, status: on ? 'resumed' : 'paused' });
            continue;
          }
          // 'gone' is a discount the store no longer has: off either way, and
          // nothing SILO can turn back on, so it is said rather than hidden. A
          // half-done resume that left the discount ON is recorded as not
          // paused, whatever it was before: the row has to agree with the
          // store, or the next Pause would see a paused row and tell Shopify
          // nothing, leaving the code live for good (codeActivePatch).
          const r = await setCodeActive(company, c, on, caches, scheds.get(c.affiliate_id) || {});
          await storeCodeActive(company, c.id, codeActivePatch(on, r));
          results.push({ ...out, status: r.status, reason: r.reason });
        }
        const seenActive = new Set((codes || []).map((c) => c.id));
        for (const id of ids) if (!seenActive.has(id)) results.push({ code_id: id, status: 'not_live', reason: 'not a live code of this company, so it was left as it is' });
        return reply({ results });
      }

      // ── Rep import (Blake 2026-12-02) ──────────────────────────────────
      // A brand moving onto SILO already has reps with codes that WORK. Two
      // actions serve that, and neither writes a thing to Shopify:
      //   list_shopify_codes  the store's existing discount codes, so a
      //                       person can tick which rep each belongs to
      //   import_reps         preview (mode 'preview') and then commit
      //
      // Adoption is by stored discount id. SILO never recreates, renames,
      // re-dates or re-rates a code it adopts: see import-reps.mjs for the
      // rules and shopify-codes.mjs for why an id is the only handle.
      if (action === 'list_shopify_codes') {
        const programId = UUID_RE.test(String(body.program_id || '')) ? String(body.program_id) : null;
        if (!programId) return reply({ error: 'program_id is required' }, 400);
        if (!await allowProgram(programId)) return refuseProgram();
        const caches = newStoreCaches();
        const st = await storeForRead(company, programId, caches);
        if (st.status) return reply({ status: st.status, reason: st.reason, codes: [], next: null });
        let page;
        try { page = await listCodes(st.conn, { after: body.after || null, q: body.q || null }, fetchImpl); }
        catch (e) {
          return reply({ status: e?.kind === 'needs_scope' ? 'needs_scope' : 'failed',
            reason: String(e?.message || 'Shopify did not answer').slice(0, 240), codes: [], next: null });
        }
        // Shopify's search reads discount TITLES, so a code another app made
        // (titled after the app, not the code) never comes up for its own text.
        // The exact code is asked for by itself and leads the list when found.
        const typed = String(body.q || '').trim();
        if (typed && !body.after && !page.codes.some((c) => String(c.code || '').toUpperCase() === typed.toUpperCase())) {
          try {
            const hit = await lookupCode(st.conn, typed.toUpperCase(), fetchImpl);
            if (hit) page.codes.unshift(hit);
          } catch { /* the search page still answers */ }
        }
        // Which of them SILO already holds, and for whom: a picker that
        // offers a code already earning for somebody is how two reps end up
        // claiming one code.
        const texts = [...new Set(page.codes.map((c) => String(c.code || '').toUpperCase()))];
        let held = [];
        if (texts.length) {
          const { data } = await service.from('affiliate_codes').select('code, affiliate_id, status')
            .eq('company_entity_id', company).in('status', ['active', 'pending']).in('code', texts);
          held = data || [];
        }
        const whoIds = [...new Set(held.map((h) => h.affiliate_id).filter(Boolean))];
        let who = {};
        if (whoIds.length) {
          const { data } = await service.from('affiliates').select('id, display_name')
            .eq('company_entity_id', company).in('id', whoIds);
          who = Object.fromEntries((data || []).map((a) => [a.id, a.display_name]));
        }
        const takenBy = Object.fromEntries(held.map((h) => [h.code, who[h.affiliate_id] || 'another affiliate']));
        return reply({
          status: 'ok',
          shop_domain: st.shop_domain,
          can_pause: st.canWrite,
          codes: page.codes.map((c) => ({ ...c, taken_by: takenBy[String(c.code || '').toUpperCase()] || null })),
          next: page.next,
        });
      }

      if (action === 'import_reps') {
        const mode = body.mode === 'commit' ? 'commit' : 'preview';
        const programId = UUID_RE.test(String(body.program_id || '')) ? String(body.program_id) : null;
        if (!programId) return reply({ error: 'program_id is required' }, 400);
        if (!await allowProgram(programId)) return refuseProgram();
        if (!Array.isArray(body.rows) || !body.rows.length) return reply({ error: 'No reps to import' }, 400);
        // Refused, never silently cut short: a list half imported with no
        // word about the rest is the worst outcome here.
        if (body.rows.length > IMPORT_MAX) return reply({ error: `At most ${IMPORT_MAX} reps at a time.` }, 400);
        const rows = normalizeRows(body.rows);

        const caches = newStoreCaches();
        // The company's own calendar day. Commission starts TODAY: Blake
        // 2026-12-02, "all prior commissions to be paid out prior to
        // migration, then payments can calculate going forward". There is
        // deliberately no way to backdate it from here -- an earlier start
        // would pay a rep again for orders the brand has already settled.
        const tz = await companyTz(company, caches);
        if (!tz) return reply({ error: 'Could not read your company timezone. Try again.' }, 503);
        const startsOn = localDay(now(), tz);

        // The brand's own records, by the addresses on the list.
        const emails = emailsToMatch(rows);
        let affiliates = []; let prospects = [];
        if (emails.length) {
          const { data: aff, error: aErr } = await service.from('affiliates')
            .select('id, contact_email, status, display_name')
            .eq('company_entity_id', company).eq('program_id', programId).in('contact_email', emails);
          if (aErr) throw new Error(aErr.message);
          affiliates = aff || [];
          const { data: pro, error: pErr } = await service.from('affiliate_prospects')
            .select('id, contact_email, status, source, affiliate_id')
            .eq('company_entity_id', company).eq('program_id', programId).in('contact_email', emails);
          if (pErr) throw new Error(pErr.message);
          prospects = pro || [];
        }
        // Codes already spoken for, ACROSS the company: one code has one
        // owner, and a code earning in another program is still earning.
        const wantCodes = codesToLookUp(rows);
        let codes = [];
        if (wantCodes.length) {
          const { data, error: cErr } = await service.from('affiliate_codes')
            .select('id, code, affiliate_id, status, starts_on, ends_on')
            .eq('company_entity_id', company).in('status', ['active', 'pending']).in('code', wantCodes);
          if (cErr) throw new Error(cErr.message);
          codes = data || [];
        }

        // What the store says about each code. Read only -- and read even
        // when no row carries a code, because a row WITHOUT one needs to know
        // whether SILO may make it (rule 6 in import-reps.mjs).
        const lookups = {};
        let store = { status: null, reason: null, can_pause: false, shop_domain: null };
        const st = await storeForRead(company, programId, caches);
        if (st.status) {
          store = { status: st.status, reason: st.reason, can_pause: false, shop_domain: null };
          // No store to ask: every code is "not checked", and the preview
          // says so rather than adopting an id SILO never saw.
          for (const c of wantCodes) lookups[c] = { error: st.reason || st.status };
        } else {
          store = { status: 'ok', reason: null, can_pause: st.canWrite, shop_domain: st.shop_domain };
          for (const c of wantCodes) {
            try { lookups[c] = await lookupCode(st.conn, c, fetchImpl); }
            catch (e) { lookups[c] = { error: String(e?.message || 'Shopify did not answer').slice(0, 200) }; }
          }
        }
        // Making a code needs WRITE access, which is the same question
        // storeForRead already answered for pausing.
        const canCreate = store.status === 'ok' && store.can_pause;
        const { data: prog } = await service.from('affiliate_programs')
          .select('default_discount_percent').eq('id', programId).eq('company_entity_id', company).maybeSingle();
        const discountPercent = Number(prog?.default_discount_percent) > 0 ? Number(prog.default_discount_percent) : null;

        // Who this company may not contact -- asked of the database, which
        // knows about a suppressed DOMAIN as well as an address, and about
        // entries that have no prospect row at all. In small batches because
        // fifty one-at-a-time round trips is most of a request's time budget;
        // a check that errors is treated as "no objection", because the
        // invite path asks again before anything is ever sent.
        const suppressed = [];
        for (let i = 0; i < emails.length; i += 10) {
          const slice = emails.slice(i, i + 10);
          const answers = await Promise.all(slice.map(async (email) => {
            try {
              const { data } = await service.rpc('affiliate_outreach_can_contact', {
                p_company_entity_id: company, p_program_id: programId, p_email: email, p_handle: null, p_profile_url: null,
              });
              return data === false ? email : null;
            } catch { return null; }
          }));
          for (const hit of answers) if (hit) suppressed.push(hit);
        }

        const plan = buildPlan({ rows, affiliates, prospects, codes, lookups, suppressed, startsOn, canCreate, discountPercent });

        // The text of a code SILO picks is the DATABASE's own suggestion
        // (affiliate_suggest_code, 20261117200000), so an imported rep's code
        // is named exactly like a rep who joined by themselves. Asked per row
        // because it reads the company's existing codes; de-duplicated
        // against the rows above, which are not in the table yet.
        const picked = [...codes.map((c) => c.code), ...plan.map((r) => r.code).filter(Boolean)];
        for (const r of plan) {
          if (r.code_plan !== 'create' || r.code_from !== 'silo' || r.code) continue;
          let base = null;
          try {
            const { data } = await service.rpc('affiliate_suggest_code', {
              p_company: company, p_name: r.handle || r.name, p_percent: discountPercent,
            });
            base = data ? String(data) : null;
          } catch (e) { console.error('[affiliate-invite] suggest code', r.email, e?.message); }
          if (!base) {
            // No suggestion: the rep still comes in, with no code, said
            // plainly -- never a code text invented here.
            r.code_plan = 'none'; r.code_from = null;
            r.reason = 'imported with no code; SILO could not pick one, so add it on their row afterwards';
            continue;
          }
          r.code = nextFreeCode(base, picked);
          picked.push(r.code);
          r.reason = `no code yet, so SILO makes ${r.code} in your store`;
        }
        if (mode === 'preview') return reply({ mode, starts_on: startsOn, store, rows: plan });

        // ── Commit. One row at a time, each reporting its own outcome: a
        // list of 50 must not fail as a unit, and a row that cannot be
        // written says which part did not.
        const done = [];
        for (const r of plan) {
          if (r.plan === 'skip') { done.push({ ...r, wrote: 'nothing' }); continue; }
          // Outside the try, so the catch can say what landed before the
          // failure: an operator told "nothing" would not look for the
          // prospect this left behind, and would import the person again.
          let prospectId = r.prospect_id;
          let partial = null;
          try {
            let affiliateId = r.affiliate_id;
            if (r.plan === 'add') {
              // The prospect first, so every step AFTER the import -- invite,
              // resend, suppression, the status line -- is the path that
              // already exists for a person added by hand.
              if (!prospectId) {
                const { data: ins, error: pErr } = await service.from('affiliate_prospects')
                  .insert(prospectInsert(r, { company, programId, actor })).select('id').single();
                if (pErr) {
                  // The database's own one-per-email guard
                  // (affiliate_prospects_imported_identity): somebody else
                  // imported the same list at the same moment. Reuse theirs.
                  if (!/duplicate|unique/i.test(pErr.message)) throw new Error(pErr.message);
                  const { data: again } = await service.from('affiliate_prospects').select('id')
                    .eq('company_entity_id', company).eq('program_id', programId).eq('source', 'imported')
                    .ilike('contact_email', r.email.replace(/[\\%_]/g, (c) => `\\${c}`)).maybeSingle();
                  prospectId = again?.id || null;
                } else { prospectId = ins.id; partial = 'rep list entry'; }
              } else {
                // A prospect that was already here keeps its own source and
                // history; only its state moves on.
                await service.from('affiliate_prospects')
                  .update({ status: 'invited', updated_at: now().toISOString(), changed_by: actor })
                  .eq('id', prospectId).eq('company_entity_id', company).in('status', ['new', 'qualified', 'approved']);
                partial = 'rep list entry';
              }
              const { data: aIns, error: aErr } = await service.from('affiliates')
                .insert(affiliateInsert(r, { company, programId, actor, now: now().toISOString(), prospectId })).select('id, status').single();
              if (aErr) {
                if (!/duplicate|unique/i.test(aErr.message)) throw new Error(aErr.message);
                // affiliates_identity: this person is already a rep of this
                // program (a race, or a second tab). Treat the row as a link.
                const { data: again } = await service.from('affiliates').select('id, status')
                  .eq('company_entity_id', company).eq('program_id', programId)
                  .ilike('contact_email', r.email.replace(/[\\%_]/g, (c) => `\\${c}`)).maybeSingle();
                if (!again?.id) throw new Error(aErr.message);
                affiliateId = again.id;
              } else affiliateId = aIns.id;
              if (prospectId) {
                await service.from('affiliate_prospects').update({ affiliate_id: affiliateId, updated_at: now().toISOString() })
                  .eq('id', prospectId).eq('company_entity_id', company);
              }
            }
            let wrote = r.plan === 'add' ? 'rep' : 'nothing';
            let codeId = null;
            if (r.code && ['adopt', 'tracked', 'none', 'create'].includes(r.code_plan)) {
              const { data: cIns, error: cErr } = await service.from('affiliate_codes')
                .insert(codeInsert(r, { company, programId, affiliateId, actor, now: now().toISOString() }))
                .select('id').single();
              if (cErr) {
                // The overlap guard, or a race on the same code. The REP is
                // in either way, and the row says the code is not.
                done.push({ ...r, affiliate_id: affiliateId, prospect_id: prospectId, wrote,
                  code_wrote: 'failed', reason: `${r.code} was not ${r.code_plan === 'create' ? 'added' : 'taken over'}: ${String(cErr.message).replace(/^affiliate_codes:\s*/, '').slice(0, 200)}` });
                continue;
              }
              codeId = cIns?.id || null;
              wrote = r.plan === 'add' ? 'rep and code' : 'code';
            }
            done.push({ ...r, affiliate_id: affiliateId, prospect_id: prospectId, wrote, code_id: codeId, code_wrote: r.code ? r.code_plan : null });
          } catch (e) {
            console.error('[affiliate-invite] import row', r.email, e?.message);
            done.push({ ...r, plan: 'failed', prospect_id: prospectId || r.prospect_id || null,
              wrote: partial || 'nothing',
              reason: `${String(e?.message || 'could not be imported').slice(0, 200)}${partial ? ` (their ${partial} is in SILO; importing them again reuses it)` : ''}` });
          }
        }
        // The codes SILO just wrote as pending are MADE in Shopify now, in
        // the same request, through the one path that makes every SILO code
        // (createShopifyCodes): the point of importing a rep with no code is
        // that they end up with one that works. It takes 25 at a time, so
        // EVERY code written by this request is walked, in pages -- a code
        // left pending because the loop stopped early would read as "being
        // made" with nothing making it until the two-hourly run. A rep whose
        // code cannot be made is still imported, and the row says why.
        const toMake = done.filter((r) => r.code_wrote === 'create' && r.code_id).map((r) => r.code_id);
        const madeById = {};
        let madeAll = true;
        for (let i = 0; i < toMake.length; i += 25) {
          try {
            const made = await createShopifyCodes({ company, codeIds: toMake.slice(i, i + 25), actor });
            // Only the answer for the code ITSELF: a 'filled' entry is one
            // store of another code catching up, not this row's outcome.
            for (const m of made || []) if (!m.filled) madeById[m.code_id] = m;
          } catch (e) {
            console.error('[affiliate-invite] import make codes', e?.message);
            madeAll = false;
          }
        }
        for (const r of done) {
          if (!r.code_id || r.code_wrote !== 'create') continue;
          const m = madeById[r.code_id];
          // No answer for this code: it is still pending, and the run that
          // makes pending codes will make it. Never reported as live.
          if (!m) { r.code_live = madeAll ? null : 'queued'; continue; }
          // 'partial' is LIVE: the code works in at least one store, and the
          // stores still owed it are named in the reason and retried.
          r.code_live = ['created', 'adopted', 'partial'].includes(m.status) ? 'live' : m.status;
          if (m.code && m.code !== r.code) r.code = m.code;
          if (r.code_live !== 'live') r.reason = `${r.code} is not live in Shopify yet: ${m.reason || m.status}`;
          else if (m.status === 'partial') r.reason = `${r.code} is ${m.reason}`;
        }
        return reply({ mode, starts_on: startsOn, store, rows: done });
      }

      // Write a scheduled pause or resume into the store NOW, the moment the
      // brand saves, moves or cancels it (Blake 2026-12-03: "what if the code
      // wasn't working when scheduled for that day"). Nothing is switched by
      // hand: only the code's dates are set, and Shopify does the rest at
      // midnight on the day, exactly (alignCode, codeWindow).
      //
      // Best-effort by design. A store that will not answer leaves the dates
      // SILO holds untouched and the two-hourly run applying them the old way,
      // so this can only make the day sharper, never break it.
      if (action === 'arm_shopify_code_schedules') {
        const ids = Array.isArray(body.affiliate_ids) ? [...new Set(body.affiliate_ids.filter((x) => UUID_RE.test(String(x))))] : [];
        if (!ids.length) return reply({ error: 'affiliate_ids are required' }, 400);
        if (ids.length > 25) return reply({ error: 'At most 25 affiliates at a time.' }, 400);
        const { data: affs, error: aErr } = await service.from('affiliates')
          .select('id, program_id, display_name, status, pause_on, resume_on')
          .eq('company_entity_id', company).in('id', ids);
        if (aErr) throw new Error(aErr.message);
        const caches = newStoreCaches();
        const results = [];
        for (const a of affs || []) {
          const out = { affiliate_id: a.id, affiliate: a.display_name, codes: [] };
          if (!await allowProgram(a.program_id)) {
            results.push({ ...out, status: 'not_yours', reason: 'a program you were not given access to, so it was left as it is' });
            continue;
          }
          // An ended affiliate's codes are already off for good: a date left
          // on that row is inert, and nothing should put dates back in a store.
          if (a.status === 'terminated') { results.push({ ...out, status: 'ended' }); continue; }
          const { data: codes, error: cErr } = await service.from('affiliate_codes')
            .select('id, company_entity_id, program_id, code, status, starts_on, ends_on, adopted_starts_at, adopted_ends_at, discount_percent, shopify_discount_id, shopify_paused_at, shopify_pause_error, shopify_ended_at, paused_at')
            .eq('company_entity_id', company).eq('affiliate_id', a.id).eq('status', 'active');
          if (cErr) { results.push({ ...out, status: 'codes_unread', reason: String(cErr.message || '').slice(0, 240) }); continue; }
          for (const c of codes || []) {
            if (!c.shopify_discount_id || c.shopify_ended_at) { out.codes.push({ code: c.code, status: 'manual' }); continue; }
            // A code paused on its own takes no dates: a window with a future
            // start is how an off code comes back by itself (20261217223500).
            if (c.paused_at) { out.codes.push({ code: c.code, status: 'held_paused' }); continue; }
            const r = await alignCode(company, c, { pause_on: a.pause_on, resume_on: a.resume_on }, caches);
            const ok = r.status === 'armed' || r.status === 'paused';
            await storeCodeActive(company, c.id, ok ? { shopify_pause_error: null } : { shopify_pause_error: r.reason || r.status });
            out.codes.push({ code: c.code, status: r.status, reason: r.reason });
          }
          results.push({ ...out, status: 'armed' });
        }
        const seenAff = new Set((affs || []).map((a) => a.id));
        for (const id of ids) if (!seenAff.has(id)) results.push({ affiliate_id: id, status: 'not_found', reason: 'not an affiliate of this company' });
        return reply({ results });

      }

      if (action === 'signup_link') {
        if (!UUID_RE.test(String(body.prospect_id || ''))) return reply({ error: 'prospect_id is required' }, 400);
        const { data: p } = await service.from('affiliate_prospects')
          .select('id, program_id, display_name, platform, handle, profile_url, contact_email, status, source')
          .eq('id', body.prospect_id).eq('company_entity_id', company).maybeSingle();
        if (!p) return reply({ error: 'No such prospect in this company' }, 404);
        if (!await allowProgram(p.program_id)) return refuseProgram();
        if (!['approved', 'invited'].includes(p.status)) {
          return reply({ error: `Approve this prospect first (it is ${p.status}).` }, 409);
        }
        const email = String(body.contact_email || p.contact_email || '').trim().toLowerCase();
        if (!email.includes('@')) return reply({ error: 'An email address is needed to create the affiliate record.' }, 400);

        const { data: ok } = await service.rpc('affiliate_outreach_can_contact', {
          p_company_entity_id: company, p_program_id: p.program_id, p_email: email, p_handle: p.handle, p_profile_url: p.profile_url,
        });
        if (ok !== true) return reply({ error: 'This contact is on the suppression list.' }, 409);

        let { data: aff } = await service.from('affiliates').select('id, status, terms_accepted_at')
          .eq('company_entity_id', company).eq('from_prospect_id', p.id).maybeSingle();
        // A follow-up written against another prospect row for the same
        // email reuses the program's record for that email (one per email per
        // program), as affiliate_outreach_mint_signup does (20261110120000).
        if (!aff) {
          const like = email.replace(/[\\%_]/g, (c) => `\\${c}`);
          ({ data: aff } = await service.from('affiliates').select('id, status, terms_accepted_at')
            .eq('company_entity_id', company).eq('program_id', p.program_id).ilike('contact_email', like).maybeSingle());
        }
        if (aff && (aff.status === 'active' || aff.status === 'paused')) {
          return reply({ error: 'This person is already an affiliate of this program. Send them a portal link instead.' }, 409);
        }
        if (aff && aff.status === 'terminated') {
          if (aff.terms_accepted_at) return reply({ error: 'This person was an affiliate of this program and was ended.' }, 409);
          // An invite someone ended is reopened by a new invite.
          const { error: rErr } = await service.from('affiliates').update({ status: 'invited', updated_at: now().toISOString(), changed_by: actor })
            .eq('id', aff.id).eq('company_entity_id', company);
          if (rErr) return reply({ error: rErr.message }, 500);
          aff = { ...aff, status: 'invited' };
        }
        if (!aff) {
          const { data: created, error: aErr } = await service.from('affiliates').insert({
            company_entity_id: company, program_id: p.program_id, display_name: p.display_name || p.handle || email,
            contact_email: email, platform: p.platform, handle: p.handle, profile_url: p.profile_url,
            status: 'invited', from_prospect_id: p.id, created_by: actor,
          }).select('id, status').single();
          if (aErr) return reply({ error: /duplicate|unique/i.test(aErr.message) ? 'An affiliate with this email already exists in this program.' : aErr.message }, 409);
          aff = created;
        }
        if (aff.status === 'active') return reply({ error: 'This person is already an active affiliate. Send them a portal link instead.' }, 409);

        const link = await mint({ company, program: p.program_id, purpose: 'signup', affiliateId: aff.id, days: SIGNUP_LINK_DAYS, createdBy: actor });
        await service.from('affiliate_prospects').update({ status: 'invited', affiliate_id: aff.id, updated_at: now().toISOString() })
          .eq('id', p.id).eq('company_entity_id', company);
        // The live outreach draft carries the link it offers, so revoking the
        // token is how a link in an unsent draft dies.
        await service.from('affiliate_outreach_drafts').update({ token_id: link.token_id })
          .eq('company_entity_id', company).eq('prospect_id', p.id).in('state', ['draft', 'approved', 'exported']);
        if (body.email !== true) return reply({ affiliate_id: aff.id, signup_url: link.url, expires_at: link.expires_at, emailed: false, email: 'not_requested', reason: null });
        if (!INVITE_SOURCES.has(p.source)) {
          return reply({ affiliate_id: aff.id, signup_url: link.url, expires_at: link.expires_at, emailed: false, email: 'not_sent', reason: 'found by a search, so send it yourself' });
        }
        const { data: co } = await service.from('entities').select('title').eq('id', company).maybeSingle();
        const { data: prog } = await service.from('affiliate_programs').select('name').eq('id', p.program_id).eq('company_entity_id', company).maybeSingle();
        const brand = co?.title || 'Affiliate program';
        const name = p.display_name || p.handle || 'there';
        const c = applyMailCopy(await loadMailCopy(service, { companyId: company, programId: p.program_id, kind: 'signup_invite' }), {
          subject: `${brand}: you're invited to our affiliate program`, heading: `Join the ${brand} affiliate program`,
          paragraphs: [`Hi ${escapeHtml(name)}, ${escapeHtml(brand)} has invited you to join ${escapeHtml(prog?.name || 'its affiliate program')}. Open the link to read the terms and sign up. You get your own code and a portal for your sales and payouts.`],
          cta: { url: link.url, label: 'Join now' },
        }, { name, brand, program: prog?.name || '' });
        const { html, text } = renderMail({ brand, eyebrow: "You're invited", heading: c.heading, paragraphs: c.paragraphs,
          ctas: c.ctas, footer: `This link is personal to you and works for ${SIGNUP_LINK_DAYS} days. Not expecting this? You can ignore it.` });
        const mail = await sendAffiliateMail({ service, resendKey, fetchImpl }, { companyId: company, programId: p.program_id, affiliateId: aff.id,
          kind: 'signup_invite', to: email, subject: c.subject, html, text, triggeredBy: actor });
        return reply({ affiliate_id: aff.id, signup_url: link.url, expires_at: link.expires_at, emailed: mail?.status === 'sent', email: mail?.status ?? 'not_sent', reason: mail?.reason ?? null });
      }

      // Settings > Emails: SILO's words for every email, and one rendered the
      // way a rep would get it -- defaults, then the draft on screen, with
      // sample values. send: true mails that render to the CALLER's own login
      // address, never to an address in the request.
      if (action === 'copy_defaults') {
        return reply({ kinds: Object.entries(COPY_DEFAULTS).map(([kind, d]) => ({ kind, name: d.name, required: d.required === true, tags: d.tags,
          subject: d.subject, heading: d.heading, body: d.body, cta: d.cta || null })) });
      }
      if (action === 'copy_preview') {
        const kind = String(body.kind || '');
        if (!COPY_DEFAULTS[kind]) return reply({ error: 'Unknown email.' }, 400);
        const programId = UUID_RE.test(String(body.program_id || '')) ? body.program_id : null;
        if (!await allowProgram(programId)) return refuseProgram();
        const d = body.draft && typeof body.draft === 'object' ? body.draft : {};
        const str = (v, n) => (typeof v === 'string' && v.trim() ? v.slice(0, n) : null);
        const draft = { subject: str(d.subject, 300), heading: str(d.heading, 300), body: str(d.body, 5000), cta_label: str(d.cta_label, 60), enabled: true };
        const { data: co } = await service.from('entities').select('title').eq('id', company).maybeSingle();
        const out = renderCopySample(kind, { brand: co?.title || 'Affiliate program', program: programId ? await programName(company, programId) : null, draft });
        if (body.send !== true) return reply({ subject: out.subject, html: out.html });
        const sent = await sendTestMail({ service, resendKey, fetchImpl }, { companyId: company, programId, to: who?.user?.email || null,
          subject: out.subject, html: out.html, text: out.text });
        return reply({ subject: out.subject, email: sent.status, to: sent.status === 'sent' ? who?.user?.email : null, reason: sent.reason ?? null });
      }

      if (action === 'portal_link' || action === 'notify') {
        if (!UUID_RE.test(String(body.affiliate_id || ''))) return reply({ error: 'affiliate_id is required' }, 400);
        const { data: a } = await service.from('affiliates')
          .select('id, program_id, display_name, contact_email, status')
          .eq('id', body.affiliate_id).eq('company_entity_id', company).maybeSingle();
        if (!a) return reply({ error: 'No such affiliate in this company' }, 404);
        // Before anything is minted or mailed: a portal token is that rep's
        // session, so a manager of another program must not be handed one.
        if (!await allowProgram(a.program_id)) return refuseProgram();
        if (!['active', 'paused'].includes(a.status)) return reply({ error: `This affiliate is ${a.status}.` }, 409);
        const { data: co } = await service.from('entities').select('title').eq('id', company).maybeSingle();
        const brand = co?.title || 'Affiliate program';

        if (action === 'portal_link') {
          // Mailing it and handing it back are different things, and a link
          // cannot be both: one that reaches the rep's inbox is bound to that
          // address and carries the brand menu, one the caller receives is
          // not. So email=true mints bound and returns no URL. If the mail
          // did NOT go out, the caller still needs something to send by hand:
          // mint an ordinary link, which revokes the bound one it replaces
          // (affiliate_issue_access_token keeps one live link per subject).
          if (body.email === true) {
            const sent = await mintMailed({ company, program: a.program_id, affiliateId: a.id, mailedTo: a.contact_email, days: PORTAL_LINK_DAYS });
            const c = applyMailCopy(await loadMailCopy(service, { companyId: company, programId: a.program_id, kind: 'portal_link' }), {
              subject: `${brand}: your affiliate portal`, heading: 'Your affiliate portal',
              paragraphs: [`Hi ${escapeHtml(a.display_name)}, here is your link to the ${escapeHtml(brand)} affiliate portal: your codes, links, earnings and payouts.`],
              cta: { url: sent.url, label: 'Open my portal' },
            }, { name: a.display_name, brand, program: await programName(company, a.program_id) });
            const { html, text } = renderMail({ brand, heading: c.heading, paragraphs: c.paragraphs,
              ctas: c.ctas, footer: `This link is personal to you and works for ${PORTAL_LINK_DAYS} days.` });
            // A manager pressed this, so it goes even when the automatic one
            // is turned off.
            const mail = await sendAffiliateMail({ service, resendKey, fetchImpl }, { companyId: company, programId: a.program_id, affiliateId: a.id,
              kind: 'portal_link', to: a.contact_email, subject: c.subject, html, text, triggeredBy: actor });
            if (mail?.status === 'sent') return reply({ portal_url: null, expires_at: sent.expires_at, email: 'sent', reason: null });
            const fallback = await mint({ company, program: a.program_id, purpose: 'portal', affiliateId: a.id, days: PORTAL_LINK_DAYS, createdBy: actor });
            return reply({ portal_url: fallback.url, expires_at: fallback.expires_at, email: mail?.status ?? 'not_sent', reason: mail?.reason ?? null });
          }
          const link = await mint({ company, program: a.program_id, purpose: 'portal', affiliateId: a.id, days: PORTAL_LINK_DAYS, createdBy: actor });
          return reply({ portal_url: link.url, expires_at: link.expires_at, email: 'not_requested', reason: null });
        }

        const kind = body.kind;
        if (kind === 'codes_and_links') {
          const mail = await sendCodesAndLinks({ company, a, brand, actor });
          if (!mail) return reply({ error: 'This affiliate has no active code or link to send.' }, 409);
          return reply({ email: mail.status, reason: mail.reason ?? null });
        }
        if (kind === 'payout_status') {
          if (!UUID_RE.test(String(body.payout_id || ''))) return reply({ error: 'payout_id is required' }, 400);
          const { data: po } = await service.from('affiliate_payouts').select('id, status, amount_cents, currency, marked_paid_at, external_reference')
            .eq('id', body.payout_id).eq('company_entity_id', company).eq('affiliate_id', a.id).maybeSingle();
          if (!po) return reply({ error: 'No such payout for this affiliate' }, 404);
          const out = await announcePayout({ company, a, brand, po, actor });
          if (out.error) return reply({ error: out.error }, out.http);
          return reply({ email: out.email, reason: out.reason ?? null });
        }
        return reply({ error: 'kind must be codes_and_links or payout_status' }, 400);
      }

      return reply({ error: `Unknown action ${action}` }, 400);
    } catch (err) {
      console.error('[affiliate-invite]', err?.message);
      return reply({ error: String(err?.message || 'Something went wrong').replace(/^[a-z_]+:\s*/, '') }, 500);
    }
  };
}
