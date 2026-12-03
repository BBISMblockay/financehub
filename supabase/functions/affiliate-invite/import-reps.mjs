// Bringing a brand's EXISTING reps into SILO, with the discount codes those
// reps are already using (Blake 2026-12-02: "migration into silo affiliate
// for current reps etc ... with their codes that may already be working").
//
// This file is the DECISION, with no IO: the handler reads the brand's
// affiliates, prospects, codes and Shopify discounts, hands them here, and
// gets back one row per line of the list saying exactly what would happen and
// why. The same function builds the dry-run preview and the commit, so what a
// person approves is what runs -- a preview computed by different code from
// the write is a preview of nothing.
//
// THE RULES IT ENFORCES
//
// 1. A live code is never recreated, renamed, re-dated or re-rated. SILO
//    stores Shopify's discount id and drives the code by that id alone. A
//    discount SILO cannot drive safely (not a basic code discount, or one
//    carrying a batch of codes) is imported as TRACKED: orders on it still
//    credit the rep, and SILO says plainly that pausing it is the brand's job.
// 2. Commission starts on the import day, and there is no way to backdate
//    it: an earlier start would pay a rep again for orders the brand has
//    already settled (Blake 2026-12-02: "all prior commissions to be paid out
//    prior to migration, then payments can calculate going forward. past
//    history or orders is fine to show"). The history IS shown -- see
//    affiliate_code_order_history() -- it just never earns.
// 3. One code, one owner, ever. A code already earning for somebody else over
//    an overlapping window is refused in the preview -- the database refuses
//    it too (affiliate_codes_guard), but a person must see it before they
//    press, not after.
// 4. Nobody is imported twice. A row matching an existing affiliate of that
//    program LINKS to them (and may add their code); a row matching a
//    prospect reuses that prospect rather than making a second one.
// 5. Nothing is written for a row that cannot be done. There is no half-row.

export const IMPORT_MAX = 50;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLATFORMS = new Set(['instagram', 'tiktok', 'youtube', 'twitch', 'x', 'pinterest', 'blog', 'web', 'other']);

const str = (v, max = 200) => (v === null || v === undefined ? '' : String(v).trim().slice(0, max));
export const foldCode = (v) => str(v, 60).toUpperCase();
const lowerEmail = (v) => str(v, 254).toLowerCase();

/**
 * One line of the pasted or uploaded list, cleaned. `error` set means the row
 * is unusable on its face and no lookup is spent on it.
 */
export function normalizeRow(raw, i) {
  const email = lowerEmail(raw?.email);
  const row = {
    i,
    email,
    name: str(raw?.name, 120),
    code: foldCode(raw?.code),
    handle: str(raw?.handle, 80).replace(/^@+/, ''),
    profile_url: str(raw?.profile_url, 500),
    platform: PLATFORMS.has(str(raw?.platform, 20).toLowerCase()) ? str(raw?.platform, 20).toLowerCase() : null,
    note: str(raw?.note, 500),
    commission_percent: null,
    error: null,
  };
  if (!row.email) row.error = 'no email address';
  else if (!EMAIL_RE.test(row.email)) row.error = `${row.email} is not an email address`;
  // A rep with no name is their address: the portal and every email need
  // something to greet, and an empty display_name is refused by the table.
  if (!row.name) row.name = row.handle || row.email.split('@')[0] || row.email;
  if (row.profile_url && !/^https?:\/\/\S+$/i.test(row.profile_url)) {
    // Not fatal: the profile is decoration, the email is the person.
    row.profile_url = '';
  }
  const pct = raw?.commission_percent;
  if (pct !== null && pct !== undefined && String(pct).trim() !== '') {
    const n = Number(String(pct).replace(/%/g, '').trim());
    if (!Number.isFinite(n) || n < 0 || n > 100) row.error = row.error || `${pct} is not a commission percent`;
    else row.commission_percent = Math.round(n * 1000) / 1000;
  }
  return row;
}

export function normalizeRows(rows) {
  return (Array.isArray(rows) ? rows : []).slice(0, IMPORT_MAX).map(normalizeRow);
}

/** Every code worth asking Shopify about, de-duplicated. */
export function codesToLookUp(rows) {
  return [...new Set(rows.filter((r) => !r.error && r.code).map((r) => r.code))];
}

/** The addresses to look the brand's own records up by. */
export function emailsToMatch(rows) {
  return [...new Set(rows.filter((r) => r.email).map((r) => r.email))];
}

const sameEmail = (a, b) => lowerEmail(a) === lowerEmail(b) && lowerEmail(a) !== '';

/**
 * What the import would do, row by row.
 *
 * ctx:
 *   affiliates  the program's affiliates          [{ id, contact_email, status, display_name }]
 *   prospects   the program's prospects by email  [{ id, contact_email, status, source, affiliate_id }]
 *   suppressed  addresses this company may not contact (affiliate_outreach_can_contact,
 *               which covers a suppressed DOMAIN as well as an address)
 *   codes       the COMPANY's live/pending codes  [{ id, code, affiliate_id, status, starts_on, ends_on }]
 *   lookups     Shopify's answer per code         { CODE: { shopify_discount_id, basic, many_codes, ... } | null | { error } }
 *   startsOn    the day commission starts (YYYY-MM-DD)
 *
 * Each returned row carries:
 *   plan        'add' | 'link' | 'skip'   what happens to the PERSON
 *   code_plan   'adopt' | 'tracked' | 'already' | 'none' | null
 *   reason      one line, in a brand's words, for every outcome
 */
export function buildPlan({ rows, affiliates = [], prospects = [], codes = [], lookups = {}, suppressed = [], startsOn }) {
  const noContact = new Set((suppressed || []).map((e) => lowerEmail(e)).filter(Boolean));
  const seenEmail = new Map();
  const seenCode = new Map();
  return rows.map((r) => {
    // starts_on is on EVERY row from the start: a code written without one
    // is refused by the table (NOT NULL since 20261110084000), and the row
    // that would have hit that is the one carrying no Shopify discount.
    const out = { ...r, plan: 'skip', code_plan: null, reason: null, affiliate_id: null, prospect_id: null, discount: null, starts_on: startsOn };
    if (r.error) { out.reason = r.error; return out; }

    // Twice on the same list: the first line wins, so a second signup link
    // never goes to one person and two reps never claim one code.
    const dupe = seenEmail.get(r.email);
    if (dupe !== undefined) { out.reason = `same address as row ${dupe + 1}`; return out; }
    seenEmail.set(r.email, r.i);
    if (r.code) {
      const dupeCode = seenCode.get(r.code);
      if (dupeCode !== undefined) { out.reason = `${r.code} is also on row ${dupeCode + 1}`; return out; }
      seenCode.set(r.code, r.i);
    }

    // The PERSON. An affiliate of this program already is linked to, never
    // added again; one the brand ended is left alone, because reopening
    // somebody's partnership is a decision, not an import.
    const aff = affiliates.find((a) => sameEmail(a.contact_email, r.email));
    const pro = prospects.find((p) => sameEmail(p.contact_email, r.email));
    if (aff && aff.status === 'terminated') {
      out.reason = 'ended in SILO; reopen them first';
      return out;
    }
    // Do-not-contact is an explicit decision somebody took in SILO, about a
    // person or a whole domain. Importing them as a rep would contradict it,
    // and the import is not the place to reverse it -- so the row says so and
    // changes nothing. `suppressed` comes from the database's own check, so a
    // domain-level entry with no prospect row still bites.
    if ((pro && pro.status === 'suppressed') || noContact.has(r.email)) {
      out.reason = 'on the do-not-contact list';
      return out;
    }
    // A rep the brand has paused earns nothing and their codes are off in
    // Shopify. Handing them a new code here would put a live code on a
    // paused person, which no later Pause would switch off.
    if (aff && aff.status === 'paused') {
      out.affiliate_id = aff.id;
      out.existing_status = 'paused';
      out.reason = 'paused in SILO; resume them first';
      return out;
    }
    if (aff) {
      out.plan = 'link';
      out.affiliate_id = aff.id;
      out.prospect_id = pro?.id || null;
      out.existing_status = aff.status;
    } else {
      out.plan = 'add';
      out.prospect_id = pro?.id || null;
    }

    // The CODE. Checked after the person, because a code problem must not
    // decide whether somebody is imported: the rep comes in either way and
    // the code is said to be the thing that did not.
    if (!r.code) {
      out.code_plan = 'none';
      out.reason = out.plan === 'link' ? 'already in SILO; nothing to change' : 'imported with no code';
      if (out.plan === 'link') out.plan = 'skip';
      return out;
    }

    const held = codes.filter((c) => c.code === r.code && ['active', 'pending'].includes(c.status));
    const mine = held.find((c) => out.affiliate_id && c.affiliate_id === out.affiliate_id);
    const theirs = held.find((c) => !out.affiliate_id || c.affiliate_id !== out.affiliate_id);
    if (mine) {
      out.code_plan = 'already';
      out.reason = `${r.code} is already theirs in SILO`;
      if (out.plan === 'link') out.plan = 'skip';
      return out;
    }
    if (theirs) {
      out.code_plan = null;
      out.plan = 'skip';
      out.reason = `${r.code} already earns for somebody else in SILO`;
      return out;
    }

    const found = lookups[r.code];
    if (found?.error) {
      out.plan = 'skip';
      out.reason = `could not check ${r.code} in Shopify: ${found.error}`;
      return out;
    }
    if (!found) {
      // Recorded anyway: a brand that is about to make the code, or made it
      // in a store SILO is not connected to, still wants the rep in SILO,
      // and an order carrying that code will credit them when one arrives.
      out.code_plan = 'none';
      out.reason = `${r.code} is not in this Shopify store yet; SILO will credit orders that use it`;
      return out;
    }
    out.discount = found;
    if (found.basic && !found.many_codes) {
      out.code_plan = 'adopt';
      out.reason = `${r.code} adopted as it is${found.discount_percent ? ` (${found.discount_percent}% off)` : ''}`;
    } else {
      // Known and visible, but not something SILO can switch on and off: its
      // resume writes a basic discount's window, and a batch discount would
      // hand this rep every code in the batch.
      out.code_plan = 'tracked';
      out.reason = found.many_codes
        ? `${r.code} is one of several codes on one Shopify discount, so SILO tracks it but cannot pause it for you`
        : `${r.code} is a ${shopifyKind(found.kind)} in Shopify, so SILO tracks it but cannot pause it for you`;
    }
    return out;
  });
}

function shopifyKind(kind) {
  return ({
    DiscountCodeBasic: 'basic discount',
    DiscountCodeBxgy: 'buy-X-get-Y discount',
    DiscountCodeFreeShipping: 'free shipping discount',
    DiscountCodeApp: 'discount from another app',
  })[kind] || 'discount SILO does not drive';
}

/** The affiliate_codes row an approved plan writes. Pure, so the test can read it. */
export function codeInsert(row, { company, programId, affiliateId, actor, now }) {
  const adopt = row.code_plan === 'adopt';
  return {
    company_entity_id: company,
    program_id: programId,
    affiliate_id: affiliateId,
    code: row.code,
    starts_on: row.starts_on,
    // starts_on is a DAY; this is the instant. A brand settles prior
    // commissions by hand before migrating, so an order from earlier the
    // same day must not be attributed. Set on EVERY imported code, adopted
    // or only tracked, because a code text can carry orders either way.
    earns_from: now,
    ends_on: null,
    status: 'active',
    // 'shopify_discount_code' is what both are: a code the brand's store
    // holds, not one SILO asked for. The difference is whether SILO can drive
    // it, and that is `shopify_discount_id` plus `adopted_at`.
    source: 'shopify_discount_code',
    ...(adopt ? {
      shopify_discount_id: row.discount.shopify_discount_id,
      adopted_at: now,
      // The brand's OWN window, kept verbatim so a later pause and resume
      // restores it instead of SILO's commission dates (which start at the
      // import day and have no end). Never used to decide commission.
      adopted_starts_at: row.discount.starts_at || null,
      adopted_ends_at: row.discount.ends_at || null,
      // What the store actually gives the shopper, read from Shopify, not
      // assumed. It is display and the window restore after a pause; the
      // rep's commission is the program's rate or their own override.
      ...(row.discount.discount_percent ? { discount_percent: row.discount.discount_percent } : {}),
    } : {}),
    note: row.code_plan === 'tracked'
      ? `Imported ${now.slice(0, 10)}. Tracked only: ${row.reason}`
      : `Imported ${now.slice(0, 10)}.`,
    created_by: actor,
  };
}

/** The affiliates row an approved plan writes. */
export function affiliateInsert(row, { company, programId, actor, now, prospectId }) {
  return {
    company_entity_id: company,
    program_id: programId,
    display_name: row.name,
    contact_email: row.email,
    platform: row.platform,
    handle: row.handle || null,
    profile_url: row.profile_url || null,
    status: 'invited',
    imported_at: now,
    from_prospect_id: prospectId || null,
    ...(row.commission_percent !== null ? { commission_kind: 'percent_of_net', commission_percent: row.commission_percent } : {}),
    note: row.note || null,
    created_by: actor,
  };
}

/** The prospect row an imported rep gets, so every later step is the existing one. */
export function prospectInsert(row, { company, programId, actor }) {
  return {
    company_entity_id: company,
    program_id: programId,
    display_name: row.name,
    platform: row.platform || 'web',
    handle: row.handle || null,
    profile_url: row.profile_url || null,
    contact_email: row.email,
    source: 'imported',
    status: 'invited',
    evidence: { imported: true },
    created_by: actor,
  };
}
