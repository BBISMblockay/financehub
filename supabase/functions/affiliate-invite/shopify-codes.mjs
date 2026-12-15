// SILO makes an affiliate's discount code in the brand's Shopify itself
// (Blake 2026-11-17: "We ask a lot of user to use silo"). Before this, a
// person's own AI did it over MCP (codes:create, 20261110160000); that route
// stays, and a code SILO cannot make here simply waits for it, as before.
//
// Pure apart from fetch: the handler passes the connection and token in.
//
// What it makes is exactly what silo_api_codes_to_create tells an AI to make:
// a discount CODE (not automatic), the exact code text, percent_off off the
// whole order, all products, all customers, starting at the start of
// starts_on and ending at the end of ends_on in the company's timezone, no
// minimum, no usage limit. A discount SILO already made with this exact code
// (titled "Affiliate: ...") is adopted, never duplicated -- that is what makes
// a retry safe. A DIFFERENT discount that happens to use the text (a store
// promo, someone else's code) is never adopted: crediting matches orders by
// code text, so adopting it would pay this affiliate for every order that
// used the promo. That is refused as 'taken'.
//
// Fail soft, by name, never by guessing:
//   needs_scope  the store has not granted write_discounts (reconnect)
//   no_store     the program has no single Shopify store SILO can tell
//   taken        the store already has another discount with this code
//   failed       Shopify said no, or did not answer
// In every one of those the code stays 'pending'.

export const CODE_SCOPE = 'write_discounts';
export const DEFAULT_API_VERSION = '2025-01';

/**
 * The one Shopify connection a program's codes go in, or null.
 * The program's own pick (shop_domains, exactly one), else the store address
 * when it is a connected myshopify domain, else the company's only active
 * store. Several and no pick means the brand says which: never a guess.
 */
export function pickConnection(program, connections) {
  const live = (connections || []).filter((c) => c && c.is_active !== false);
  const byDomain = (d) => live.find((c) => String(c.shop_domain || '').toLowerCase() === String(d || '').toLowerCase()) || null;
  const picked = Array.isArray(program?.shop_domains) ? program.shop_domains.filter(Boolean) : [];
  if (picked.length === 1) return byDomain(picked[0]);
  if (picked.length > 1) return null;
  try {
    const host = new URL(String(program?.store_url || '')).host;
    if (host.endsWith('.myshopify.com')) { const c = byDomain(host); if (c) return c; }
  } catch { /* no usable store address */ }
  return live.length === 1 ? live[0] : null;
}

/**
 * EVERY Shopify store a program's codes belong in (Blake 2026-12-03: "if
 * program has multiple stores, it will work accordingly").
 *
 * A brand's online store and its retail stores are separate Shopify stores
 * with separate discounts, and an affiliate's code has to work in all of
 * them -- orders from every ticked store already credit them. So this is a
 * list, not a pick:
 *   * the program's own ticked stores (shop_domains), with the store its
 *     LINKS open first, because that is the one a single-id reader means;
 *   * else, nothing ticked, the one store `pickConnection` infers -- which is
 *     exactly what every program did before this existed.
 *
 * `explicit` says the brand ticked the stores itself, which is what lets in a
 * retail store the program's links never open (see storeMatches).
 * `missing` is a ticked store with no live connection: named, never silently
 * dropped, because the brand believes the code is being made there.
 */
export function pickStores(program, connections) {
  const live = (connections || []).filter((c) => c && c.is_active !== false);
  const byDomain = (d) => live.find((c) => String(c.shop_domain || '').toLowerCase() === String(d || '').toLowerCase()) || null;
  const picked = [...new Set((Array.isArray(program?.shop_domains) ? program.shop_domains : [])
    .filter(Boolean).map((d) => String(d).toLowerCase()))];
  if (!picked.length) {
    const one = pickConnection(program, connections);
    return { stores: one ? [one] : [], missing: [], explicit: false };
  }
  let linkHost = null;
  try { linkHost = bareHost(new URL(String(program?.store_url || '')).host); } catch { /* no address */ }
  // The link store first. Compared bare, so www.brand.myshopify.com and
  // brand.myshopify.com are one store.
  const order = [...picked].sort((a, b) => Number(bareHost(b) === linkHost) - Number(bareHost(a) === linkHost));
  const stores = []; const missing = [];
  for (const d of order) {
    const c = byDomain(d);
    if (c) stores.push(c); else missing.push(d);
  }
  return { stores, missing, explicit: true };
}

const bareHost = (h) => String(h || '').toLowerCase().replace(/^www\./, '');

/**
 * Do the program's affiliate links open THIS store? Links go to the
 * program's store address; a code made in another store would not apply
 * there. No address yet, or a store Shopify did not describe: no objection.
 */
export function storeMatches(program, conn) {
  if (!program?.store_url || !conn?.shop_hosts?.length) return true;
  let host;
  try { host = bareHost(new URL(program.store_url).host); } catch { return true; }
  return conn.shop_hosts.includes(host);
}

/** The UTC instant a calendar day starts in a timezone (YYYY-MM-DD in, ISO out). */
export function dayStartIso(day, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) throw new Error(`Not a date: ${day}`);
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const offset = (at) => {
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(new Date(at)).map((p) => [p.type, p.value]));
      return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - at;
    } catch { return 0; }
  };
  // Twice, so a day that starts just after a clock change lands right.
  let at = guess - offset(guess);
  at = guess - offset(at);
  return new Date(at).toISOString();
}

/** The day after a YYYY-MM-DD day. */
export function nextDay(day) {
  const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * The window a code should carry in Shopify right now: its own days, narrowed
 * or shifted by a blackout the brand scheduled.
 *
 * This is what makes a scheduled pause EXACT (Blake 2026-12-03: "what if the
 * code wasn't working when scheduled for that day"). A discount is live or not
 * BY ITS DATES -- Shopify has no separate switch -- so a pause day still to
 * come is written into the store as an end date the second before it, and
 * Shopify stops the code at midnight itself, with no run involved and nothing
 * able to be late. Once the blackout has begun the same trick brings it back:
 * the start moves to the resume day, so the code sits SCHEDULED in the store
 * and returns by itself.
 *
 * A discount has ONE window, so those two forms cannot both be written at
 * once -- which is why the two-hourly run still exists. All it does is move a
 * code from the first form to the second, and it has the whole blackout to do
 * it in rather than a midnight to hit.
 *
 * `sched` is the affiliate's own pause_on / resume_on plus `today` in the
 * company's zone. WITHOUT `today` nothing is shifted: the days as stored are
 * the window, which is what a brand-new code gets.
 */
export function codeWindow(code, tz, sched = {}) {
  const today = sched.today ? String(sched.today) : null;
  const secondBefore = (day) => new Date(Date.parse(dayStartIso(day, tz)) - 1000).toISOString();
  // An ADOPTED code (rep import) is the one case where SILO's own dates are
  // NOT the brand's: its `starts_on` is the IMPORT day, not the day their
  // discount began, and its `ends_on` is null because SILO added no end of
  // its own. Writing those back on a resume would re-date their discount and
  // erase an expiry they set on purpose, so the instants Shopify reported at
  // adoption are the base window instead. An `ends_on` SILO has since been
  // given still wins -- that is SILO scheduling the end, which the brand
  // asked for -- and a blackout still shifts whatever base comes out here.
  const instant = (at) => new Date(at).toISOString();
  const startsAt = code.adopted_starts_at ? instant(code.adopted_starts_at) : dayStartIso(code.starts_on, tz);
  // The last second of ends_on, so Shopify shows that day as the last one.
  const endsAt = code.ends_on ? secondBefore(nextDay(code.ends_on))
    : (code.adopted_ends_at ? instant(code.adopted_ends_at) : null);
  const pauseOn = sched.pause_on ? String(sched.pause_on) : null;
  const resumeOn = sched.resume_on ? String(sched.resume_on) : null;
  if (!today) return { startsAt, endsAt };
  // Live now, with a pause day to come: it ends the second before that day.
  // Its own end day stands if it comes first -- a blackout cannot extend a
  // code past the day the brand gave it.
  if (pauseOn && pauseOn > today) {
    const stop = secondBefore(pauseOn);
    return { startsAt, endsAt: endsAt && endsAt < stop ? endsAt : stop };
  }
  // In the blackout already, with a resume day to come: it starts that day.
  // Its own start stands if it is later -- a code that has not begun yet.
  if (resumeOn && resumeOn > today) {
    const back = dayStartIso(resumeOn, tz);
    return { startsAt: startsAt > back ? startsAt : back, endsAt };
  }
  return { startsAt, endsAt };
}

/**
 * The Shopify input for one code (DiscountCodeBasicInput). A seed code
 * (code.product_id set) is that product only, used once, by one customer:
 * Blake 2026-11-17, a one-use code emailed only to the affiliate stands in
 * for a customer lock.
 */
export function discountInput(code, tz, sched = {}) {
  const pct = Number(code.discount_percent);
  if (!(pct > 0 && pct <= 100)) throw new Error('This code has no percent off to give.');
  const text = String(code.code || '').trim();
  if (!text) throw new Error('This code has no text.');
  return {
    title: `${SILO_TITLE}${String(code.affiliate || text).slice(0, 200)}`,
    code: text,
    ...codeWindow(code, tz, sched),
    customerSelection: { all: true },
    customerGets: {
      value: { percentage: Math.round(pct * 100) / 10000 },
      items: code.product_id ? { products: { productsToAdd: [code.product_id] } } : { all: true },
    },
    appliesOncePerCustomer: Boolean(code.product_id),
    ...(code.product_id ? { usageLimit: 1 } : {}),
  };
}

// products(query:) rather than productByHandle, which newer API versions drop.
const PRODUCT_Q = 'query SiloProduct($q: String!) { products(first: 1, query: $q) { nodes { id handle } } }';
/** A product's id from its store path (/products/<handle>), or null. */
export async function productIdForPath(conn, path, fetchImpl = fetch) {
  const m = /^\/products\/([A-Za-z0-9_.~%-]+)/.exec(String(path || ''));
  if (!m) return null;
  let handle; try { handle = decodeURIComponent(m[1]); } catch { return null; }
  if (!/^[A-Za-z0-9_.~-]+$/.test(handle)) return null;
  const data = await adminGraphql({ shop: conn.shop_domain, token: conn.access_token, apiVersion: conn.api_version, query: PRODUCT_Q, variables: { q: `handle:'${handle}'` }, fetchImpl });
  const hit = (data?.products?.nodes || []).find((n) => n?.handle === handle);
  return hit?.id || null;
}

const SCOPES_Q = 'query SiloScopes { currentAppInstallation { accessScopes { handle } } shop { myshopifyDomain primaryDomain { host } } }';
export const SILO_TITLE = 'Affiliate: ';
const FIND_Q = `query SiloFindCode($code: String!) { codeDiscountNodeByCode(code: $code) { id codeDiscount { __typename
  ... on DiscountCodeBasic { title } ... on DiscountCodeBxgy { title } ... on DiscountCodeFreeShipping { title } ... on DiscountCodeApp { title } } } }`;
const CREATE_M = `mutation SiloCreateCode($basicCodeDiscount: DiscountCodeBasicInput!) {
  discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
    codeDiscountNode { id }
    userErrors { field code message }
  }
}`;

const END_M = `mutation SiloEndCode($id: ID!) {
  discountCodeDeactivate(id: $id) {
    codeDiscountNode { id }
    userErrors { field code message }
  }
}`;

const ACTIVATE_M = `mutation SiloActivateCode($id: ID!) {
  discountCodeActivate(id: $id) {
    codeDiscountNode { id }
    userErrors { field code message }
  }
}`;

// Restoring the window after a resume. Shopify's activate/deactivate pair is
// DATE manipulation, not a flag: deactivating moves endsAt to now, and
// activating an expired discount clears endsAt altogether. Left there, a
// paused code would come back with no end date at all -- so the window SILO
// holds is written back in the same breath (see resumeCode).
const WINDOW_M = `mutation SiloCodeWindow($id: ID!, $basicCodeDiscount: DiscountCodeBasicInput!) {
  discountCodeBasicUpdate(id: $id, basicCodeDiscount: $basicCodeDiscount) {
    codeDiscountNode { id }
    userErrors { field code message }
  }
}`;

export class ShopifyCodeError extends Error {
  constructor(message, kind = 'failed') { super(message); this.kind = kind; }
}

/** One Admin GraphQL call. Throws ShopifyCodeError with a short reason. */
export async function adminGraphql({ shop, token, apiVersion, query, variables, fetchImpl = fetch }) {
  let res;
  try {
    res = await fetchImpl(`https://${shop}/admin/api/${apiVersion || DEFAULT_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables: variables || {} }),
    });
  } catch (e) { throw new ShopifyCodeError(`Shopify did not answer (${e?.message || 'network'})`); }
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (res.status === 401 || res.status === 403) {
    throw new ShopifyCodeError('Shopify refused SILO\'s access to this store. Reconnect it in Integrations.', 'needs_scope');
  }
  if (!res.ok) throw new ShopifyCodeError(`Shopify answered ${res.status}`);
  const errs = json?.errors;
  if (errs) {
    const msg = Array.isArray(errs) ? errs.map((e) => e?.message).filter(Boolean).join('; ') : String(errs);
    if (/access denied|scope|not approved/i.test(msg)) throw new ShopifyCodeError('This store has not let SILO make discounts. Reconnect it in Integrations.', 'needs_scope');
    throw new ShopifyCodeError(`Shopify: ${msg.slice(0, 200)}`);
  }
  return json?.data ?? {};
}

/** Does this token carry write_discounts? Asked of Shopify, not of a stored list. */
export async function canMakeCodes(conn, fetchImpl = fetch) {
  const data = await adminGraphql({ shop: conn.shop_domain, token: conn.access_token, apiVersion: conn.api_version, query: SCOPES_Q, fetchImpl });
  const handles = (data?.currentAppInstallation?.accessScopes || []).map((s) => s?.handle);
  // Which addresses this store answers to, for storeMatches below.
  conn.shop_hosts = [data?.shop?.myshopifyDomain, data?.shop?.primaryDomain?.host].filter(Boolean).map(bareHost);
  return handles.includes(CODE_SCOPE);
}

/**
 * Make (or adopt) one code in Shopify. Returns { id, adopted }.
 * The lookup runs first so a code SILO already made is adopted, and runs
 * again after a TAKEN refusal, for the race where it appeared in between.
 * Any other discount with the same text throws 'taken'.
 */
export async function makeCode(conn, code, tz, fetchImpl = fetch, sched = {}) {
  const call = (query, variables) => adminGraphql({ shop: conn.shop_domain, token: conn.access_token, apiVersion: conn.api_version, query, variables, fetchImpl });
  const text = String(code.code).trim();
  const find = async () => {
    const node = (await call(FIND_Q, { code: text }))?.codeDiscountNodeByCode;
    if (!node?.id) return null;
    const d = node.codeDiscount || {};
    if (d.__typename === 'DiscountCodeBasic' && String(d.title || '').startsWith(SILO_TITLE)) return node.id;
    throw new ShopifyCodeError(`${text} is already a different discount in this Shopify store`, 'taken');
  };
  const existing = await find();
  if (existing) return { id: existing, adopted: true };
  const data = await call(CREATE_M, { basicCodeDiscount: discountInput(code, tz, sched) });
  const out = data?.discountCodeBasicCreate;
  const errs = out?.userErrors || [];
  if (out?.codeDiscountNode?.id && !errs.length) return { id: out.codeDiscountNode.id, adopted: false };
  if (errs.some((e) => e?.code === 'TAKEN' || /taken|already/i.test(String(e?.message)))) {
    const again = await find();
    if (again) return { id: again, adopted: true };
  }
  throw new ShopifyCodeError(`Shopify refused the code: ${errs.map((e) => e?.message).filter(Boolean).join('; ').slice(0, 200) || 'no reason given'}`);
}

/** The discount id SILO stored, or a refusal. Nothing else is ever touched. */
function discountId(id) {
  if (!/^gid:\/\/shopify\/DiscountCodeNode\/[0-9]{1,20}$/.test(String(id || ''))) {
    throw new ShopifyCodeError('SILO does not know this discount in Shopify', 'unknown');
  }
  return String(id);
}
// Shopify's own words for "there was nothing to do here". Deactivating a
// discount that is already off, or activating one that is already on, is the
// outcome asked for, not a failure -- a code paused and then ended, or two
// presses of Resume, must not report a problem that is not one.
const NO_OP_ERROR = /already|not active|is inactive|currently active/i;
const GONE_ERROR = /not.?found|does not exist/i;
const errText = (errs) => (errs || []).map((e) => `${e?.code || ''} ${e?.message || ''}`).join('; ');

/**
 * Turn a code off in Shopify when SILO ends it (audit 2026-11-18: ending an
 * affiliate in SILO left their discount working at checkout). Only a discount
 * SILO knows by id is touched, and it is DEACTIVATED, never deleted, so the
 * merchant keeps its history. A discount Shopify no longer has counts as off.
 * Returns 'ended' or 'gone'; throws ShopifyCodeError otherwise.
 */
export async function endCode(conn, id, fetchImpl = fetch) {
  return (await deactivate(conn, id, fetchImpl)) === 'gone' ? 'gone' : 'ended';
}

/**
 * Pausing an affiliate turns their codes off at checkout too (Blake
 * 2026-12-02). Exactly the same deactivation as ending one -- the difference
 * is only that SILO keeps the code 'active' and can put it back.
 * Returns 'paused' or 'gone'.
 */
export async function pauseCode(conn, id, fetchImpl = fetch) {
  return (await deactivate(conn, id, fetchImpl)) === 'gone' ? 'gone' : 'paused';
}

async function deactivate(conn, id, fetchImpl) {
  const data = await adminGraphql({ shop: conn.shop_domain, token: conn.access_token, apiVersion: conn.api_version, query: END_M, variables: { id: discountId(id) }, fetchImpl });
  const out = data?.discountCodeDeactivate;
  const errs = out?.userErrors || [];
  if (out?.codeDiscountNode?.id && !errs.length) return 'off';
  const text = errText(errs);
  if (GONE_ERROR.test(text)) return 'gone';
  if (NO_OP_ERROR.test(text)) return 'off';
  throw new ShopifyCodeError(`Shopify did not turn the code off: ${errs.map((e) => e?.message).filter(Boolean).join('; ').slice(0, 200) || 'no reason given'}`);
}

/**
 * Put a paused code back on in Shopify. TWO calls on purpose: activating is
 * all Shopify offers, and on a discount it deactivated it clears endsAt --
 * so the window SILO holds is written straight back, and the code resumes
 * with the same start and end day it was given. SILO is the record of that
 * window, so this restores it rather than trusting whatever the pause left.
 * `code` is the affiliate_codes row (code, starts_on, ends_on, ...), and
 * `sched` the affiliate's pause_on / resume_on with today's date: a resume
 * RESPECTS a blackout still to come, rather than writing over it (codeWindow).
 * Returns 'resumed' or 'gone'.
 */
export async function resumeCode(conn, id, code, tz, fetchImpl = fetch, sched = {}) {
  const gid = discountId(id);
  const call = (query, variables) => adminGraphql({ shop: conn.shop_domain, token: conn.access_token, apiVersion: conn.api_version, query, variables, fetchImpl });
  const act = (await call(ACTIVATE_M, { id: gid }))?.discountCodeActivate;
  const actErrs = act?.userErrors || [];
  if (!act?.codeDiscountNode?.id && actErrs.length) {
    const text = errText(actErrs);
    if (GONE_ERROR.test(text)) return 'gone';
    if (!NO_OP_ERROR.test(text)) throw new ShopifyCodeError(`Shopify did not turn the code back on: ${actErrs.map((e) => e?.message).filter(Boolean).join('; ').slice(0, 200) || 'no reason given'}`);
  }
  // The window, from SILO, the same instants discountInput gives a new code:
  // the start of starts_on and the last second of ends_on, in the company's
  // timezone, less any blackout the brand has scheduled. Shopify then decides
  // from the dates whether the code is live, scheduled or over -- a code
  // resumed after its end day stays over.
  const window = codeWindow(code, tz, sched);
  let updErrs;
  try {
    const upd = (await call(WINDOW_M, { id: gid, basicCodeDiscount: window }))?.discountCodeBasicUpdate;
    updErrs = upd?.userErrors || [];
    if (upd?.codeDiscountNode?.id && !updErrs.length) return 'resumed';
    if (GONE_ERROR.test(errText(updErrs))) return 'gone';
  } catch (e) { updErrs = [{ message: e?.message }]; }
  // The code is ON and its dates are whatever activating left -- which, on a
  // discount Shopify had deactivated, is NO END DATE AT ALL. Half a resume is
  // worse than none, so it goes back off: SILO says paused, and the store
  // agrees. If even that is refused the discount really is on with no end, and
  // the error says so, because the row must not be left reading as paused.
  const why = updErrs.map((e) => e?.message).filter(Boolean).join('; ').slice(0, 200) || 'no reason given';
  try { await deactivate(conn, gid, fetchImpl); }
  catch { throw new ShopifyCodeError(`Shopify would not restore the code's dates (${why}) and would not turn it off again: it is ON in Shopify with no end date. Press Resume again.`, 'left_on'); }
  throw new ShopifyCodeError(`Shopify would not restore the code's dates (${why}), so it was turned off again. Press Resume again.`);
}

// ───────────────────────────────────────────────────────────────────────────
// ADOPTING A CODE THAT IS ALREADY WORKING (rep import, Blake 2026-12-02)
//
// A brand moving its reps into SILO already has their codes live in Shopify,
// earning money today. Everything below is READ ONLY: it looks a code up and
// reports what the store says about it. Nothing here creates, renames,
// re-dates or re-rates anything -- that is the whole point of adoption, and
// it is why `makeCode` is not reused: `makeCode` deliberately REFUSES a
// discount it did not make (it would be a store promo, and crediting matches
// by code text), while an import is a person stating "this one is my rep's".
//
// What SILO does with the answer is store `shopify_discount_id`, which is the
// only handle every Shopify write in this file accepts (`discountId()`). So
// an adopted code pauses, resumes, re-schedules and ends by id, with no
// dependence on its text or on the "Affiliate: " title SILO puts on its own.
//
// Two shapes SILO treats differently, honestly:
//   * DiscountCodeBasic -- adoptable in full. Pause, resume and end all work,
//     and the window SILO holds can be written back after a pause.
//   * anything else (Bxgy, free shipping, an app's discount) -- the id is
//     reported with `basic: false`. The caller must NOT store it: SILO's
//     resume writes a basic window (discountCodeBasicUpdate), which would
//     fail on those, and a code SILO half-controls is worse than one it
//     admits it cannot switch. Those import as tracked-only.
// ───────────────────────────────────────────────────────────────────────────

// Two codes asked for, never a count: `codesCount` is only in newer API
// versions and a store's connection pins its own (conn.api_version), so a
// field that does not exist there would fail the whole lookup. Two is all
// the question needs -- one code means a discount made for one rep, more
// than one means a bulk batch, which is never adopted for a single person.
const CODES_FRAGMENT = 'codes(first: 2) { nodes { code } }';

const GETS_FRAGMENT = `customerGets { value { __typename
  ... on DiscountPercentage { percentage }
  ... on DiscountAmount { amount { amount currencyCode } } } }`;

const ADOPT_Q = `query SiloAdoptCode($code: String!) {
  codeDiscountNodeByCode(code: $code) {
    id
    codeDiscount { __typename
      ... on DiscountCodeBasic { title status startsAt endsAt ${CODES_FRAGMENT} ${GETS_FRAGMENT} }
      ... on DiscountCodeBxgy { title status startsAt endsAt }
      ... on DiscountCodeFreeShipping { title status startsAt endsAt }
      ... on DiscountCodeApp { title status startsAt endsAt }
    }
  }
}`;

const LIST_Q = `query SiloListCodes($after: String, $q: String) {
  codeDiscountNodes(first: 50, after: $after, query: $q, sortKey: CREATED_AT, reverse: true) {
    pageInfo { hasNextPage endCursor }
    nodes { id
      codeDiscount { __typename
        ... on DiscountCodeBasic { title status startsAt endsAt ${CODES_FRAGMENT} ${GETS_FRAGMENT} }
        ... on DiscountCodeBxgy { title status ${CODES_FRAGMENT} }
        ... on DiscountCodeFreeShipping { title status ${CODES_FRAGMENT} }
        ... on DiscountCodeApp { title status ${CODES_FRAGMENT} }
      }
    }
  }
}`;

/** The percent off a basic discount gives, or null when it is not a percentage. */
function percentOf(d) {
  const v = d?.customerGets?.value;
  if (v?.__typename !== 'DiscountPercentage') return null;
  const pct = Number(v.percentage) * 100;
  // Stored as numeric(5,2) with a > 0 check, so only a real percentage passes.
  return pct > 0 && pct <= 100 ? Math.round(pct * 100) / 100 : null;
}

/** One discount, described for a person to confirm. Never a write. */
function describe(node) {
  const d = node?.codeDiscount || {};
  const basic = d.__typename === 'DiscountCodeBasic';
  return {
    shopify_discount_id: node?.id || null,
    kind: d.__typename || 'unknown',
    basic,
    title: d.title ?? null,
    shopify_status: d.status ?? null,
    starts_at: d.startsAt ?? null,
    ends_at: d.endsAt ?? null,
    discount_percent: basic ? percentOf(d) : null,
    // A discount can carry MANY codes (a bulk batch). Adopting one of those
    // for a single rep would hand them every code in the batch, so "more than
    // one" travels with the answer and the caller refuses it.
    many_codes: (d?.codes?.nodes || []).length > 1,
    code: d?.codes?.nodes?.[0]?.code ?? null,
  };
}

/**
 * What the store says about one code, or null when it has no such code.
 * READ ONLY. `basic: false` means SILO can see it but must not drive it.
 */
export async function lookupCode(conn, code, fetchImpl = fetch) {
  const text = String(code || '').trim();
  if (!text) return null;
  const data = await adminGraphql({ shop: conn.shop_domain, token: conn.access_token, apiVersion: conn.api_version, query: ADOPT_Q, variables: { code: text }, fetchImpl });
  const node = data?.codeDiscountNodeByCode;
  if (!node?.id) return null;
  // The code asked for, not the discount's first code: a two-code discount
  // answers this lookup for either of them, and the row is about this one.
  return { ...describe(node), code: text };
}

/**
 * What a person typed, as Shopify's discount search wants it. Shopify's
 * default search matches WHOLE terms, so "TYLER" never found TYLERGANUS10 --
 * which is how an import's code column came up empty for codes the store
 * plainly has. A trailing `*` makes it a prefix search. Only the characters a
 * code is made of are kept, so nothing typed becomes a filter of its own
 * (`status:`, a quote, a connective). Empty means "the newest codes".
 */
export function codeSearchTerm(q) {
  const t = String(q || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100);
  return t ? `${t}*` : null;
}

/**
 * One page of the store's existing discount codes, newest first, for the
 * "match from Shopify" picker. READ ONLY. `q` is Shopify's own search string
 * (a title or code fragment) or null for everything.
 */
export async function listCodes(conn, { after = null, q = null } = {}, fetchImpl = fetch) {
  const data = await adminGraphql({ shop: conn.shop_domain, token: conn.access_token, apiVersion: conn.api_version,
    query: LIST_Q, variables: { after: after || null, q: codeSearchTerm(q) }, fetchImpl });
  const page = data?.codeDiscountNodes || {};
  return {
    codes: (page.nodes || []).map(describe).filter((c) => c.code),
    next: page.pageInfo?.hasNextPage ? page.pageInfo.endCursor || null : null,
  };
}

/**
 * Write a code's window in Shopify and nothing else -- how a scheduled pause
 * or resume is ARMED, days ahead of the day it falls on. The dates are the
 * switch (codeWindow), so after this Shopify turns the code off, or back on,
 * at midnight by itself.
 *
 * Deliberately only one call: it never activates or deactivates, so a refusal
 * leaves the code exactly where it was and the two-hourly run still catches
 * the day the old way. Arming can only be better than not arming.
 * Returns 'armed' or 'gone'.
 */
export async function setCodeWindow(conn, id, window, fetchImpl = fetch) {
  const data = await adminGraphql({ shop: conn.shop_domain, token: conn.access_token, apiVersion: conn.api_version, query: WINDOW_M, variables: { id: discountId(id), basicCodeDiscount: window }, fetchImpl });
  const out = data?.discountCodeBasicUpdate;
  const errs = out?.userErrors || [];
  if (out?.codeDiscountNode?.id && !errs.length) return 'armed';
  if (GONE_ERROR.test(errText(errs))) return 'gone';
  throw new ShopifyCodeError(`Shopify would not set the code's dates: ${errs.map((e) => e?.message).filter(Boolean).join('; ').slice(0, 200) || 'no reason given'}`);

}
