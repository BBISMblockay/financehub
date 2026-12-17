// affiliate-mail.mjs -- the one implementation of how Affiliate Studio sends a
// TRANSACTIONAL email to an affiliate and records what happened.
//
// Shipped as a verbatim copy in BOTH affiliate edge functions
// (affiliate-portal, affiliate-invite) because a cross-directory import would
// show both as permanently drifted in deployment-drift-check.
// scripts/tests/affiliate-edge.test.mjs pins the two copies byte for byte:
// edit affiliate-portal/affiliate-mail.mjs and re-copy it.
//
// Never used for prospect outreach ('signup_invite' is the onboarding invite
// to someone a manager added or who applied -- affiliate-invite INVITE_SOURCES). The `kind` vocabulary below matches the
// CHECK on affiliate_notifications, which has no outreach value; an unknown
// kind is refused before anything is sent.

export const NOTIFICATION_KINDS = new Set([
  'signup_confirmation', 'portal_link', 'codes_and_links', 'payout_status', 'link_renewal',
  'signup_invite', 'seed_code', 'earnings', 'code_status', 'payout_details_request',
]);

const encoder = new TextEncoder();

/** Hex SHA-256, the only form a link token is ever stored in. */
export async function sha256hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(value)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 32 random bytes, base64url. The raw token exists only in the link. */
export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function formatMoney(cents, currency) {
  const code = String(currency || 'USD').toUpperCase();
  const zero = ['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'].includes(code);
  const major = Number(cents || 0) / (zero ? 1 : 100);
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(major); }
  catch { return `${major.toFixed(zero ? 0 : 2)} ${code}`; }
}

/**
 * Who the mail is from and where a reply goes. From is the tenant's name on
 * SILO's authenticated sending address (resolve_notification_sender); Reply-To
 * is the program's DESIGNATED EMPLOYEE when one is set, because that is the
 * person the affiliate is working with -- falling back to the tenant's
 * general-ops contact, and never to a SILO mailbox.
 */
export async function resolveAffiliateSender(service, { companyId, programId, fallbackFrom }) {
  let from = fallbackFrom;
  let replyTo = null;
  try {
    const { data } = await service.rpc('resolve_notification_sender', {
      p_company_entity_id: companyId, p_purpose: 'general_ops', p_actor_email: null,
    });
    const row = Array.isArray(data) ? data[0] : data;
    // Affiliates see the brand, not SILO (Blake 2026-11-17): "Brand - SILO
    // <x@...>" is sent as "Brand <x@...>". A company's own sender is kept.
    if (row?.from_header) from = String(row.from_header).replace(/^\s*(.+?)\s+-\s+SILO\s*</, '$1 <');
    if (row?.reply_to) replyTo = row.reply_to;
  } catch { /* the message matters more than the header */ }
  let rep = null;
  if (programId) {
    try {
      const { data: prog } = await service.from('affiliate_programs')
        .select('owner_user_id').eq('id', programId).eq('company_entity_id', companyId).maybeSingle();
      if (prog?.owner_user_id) {
        const { data: owner } = await service.from('profiles').select('email, name').eq('id', prog.owner_user_id).maybeSingle();
        if (owner?.email) { replyTo = owner.email; rep = { email: owner.email, name: owner.name || null }; }
      }
    } catch { /* no rep named: the email still goes */ }
  }
  // The brand's logo from Settings -> Company, the same one the rep portal
  // shows (Blake 2026-11-18). Only a company-logos bucket address is used.
  let logoUrl = null;
  try {
    const { data } = await service.from('company_settings').select('logo_url').eq('company_entity_id', companyId).maybeSingle();
    if (typeof data?.logo_url === 'string' && LOGO_RE.test(data.logo_url)) logoUrl = data.logo_url;
  } catch { /* no logo: the brand name stands alone */ }
  return { from, replyTo, rep, logoUrl };
}

export const LOGO_RE = /^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/company-logos\/[0-9a-f-]{36}\/logo-[0-9]{10,16}\.(png|jpg|jpeg|webp)$/;

/**
 * Fills the two marks renderMail leaves: the brand's logo beside its name at
 * the top, and the sign-off naming the program's rep (Blake 2026-11-18:
 * "reply to the rep of program's email", "use the logo on the sign off").
 * With neither, the marks are simply removed.
 */
export function brandMail({ html, text }, { brand = '', rep = null, logoUrl = null } = {}) {
  const font = MAIL_FONT;
  const logo = logoUrl ? `<td style="padding-right:10px"><img src="${escapeHtml(logoUrl)}" alt="" height="36" style="display:block;height:36px;width:auto;border:0;border-radius:6px"></td>` : '';
  let signoff = '';
  if (rep?.email) {
    const who = rep.name ? escapeHtml(rep.name) : 'Your contact';
    const mark = logoUrl
      ? `<td style="width:48px;vertical-align:middle;padding-right:12px"><img src="${escapeHtml(logoUrl)}" alt="" width="48" style="display:block;width:48px;height:auto;max-height:48px;border:0;border-radius:8px"></td>`
      : `<td style="vertical-align:middle;padding-right:12px"><div style="width:40px;height:40px;border-radius:20px;background:#14181d;color:#fff;font:700 15px/40px ${font};text-align:center">${escapeHtml(String(rep.name || brand || rep.email).trim().charAt(0).toUpperCase())}</div></td>`;
    signoff = `<tr><td style="border-top:1px solid #e6e9ec;padding:18px 32px"><table role="presentation" cellpadding="0" cellspacing="0"><tr>${mark}
<td style="vertical-align:middle;font-family:${font}"><div style="font:700 14px/1.3 ${font};color:#14181d">Questions? ${who}</div>
<div style="font:400 13px/1.4 ${font}"><a href="mailto:${escapeHtml(rep.email)}" style="color:#14181d">${escapeHtml(rep.email)}</a> <span style="color:#7b8691">&middot; ${escapeHtml(brand)}</span></div></td></tr></table></td></tr>`;
  }
  return {
    html: String(html).replace('<!--silo:logo-->', logo).replace('<!--silo:signoff-->', signoff),
    text: rep?.email ? `${text}\n\nQuestions? ${rep.name ? `${rep.name}, ` : ''}${rep.email}` : text,
  };
}

/**
 * Send one transactional email and record the outcome. Never throws for a
 * delivery problem: the caller's action (accepting terms, minting a link) has
 * already succeeded, and the record says whether the mail did.
 *
 * Checks the suppression list first -- an affiliate who complained or asked
 * to stop is not mailed even transactionally -- and records a skip.
 */
export async function sendAffiliateMail(deps, msg) {
  const { service, resendKey, fetchImpl = fetch, fallbackFrom = 'SILO <notifications@get-silo.com>' } = deps;
  const { companyId, programId = null, affiliateId = null, kind, to, subject, html, text, triggeredBy = null, payoutId = null, idempotencyKey = null, off = false } = msg;
  if (!NOTIFICATION_KINDS.has(kind)) throw new Error(`unknown affiliate notification kind ${kind}`);

  const record = async (status, extra = {}) => {
    const { error } = await service.from('affiliate_notifications').insert({
      company_entity_id: companyId, program_id: programId, affiliate_id: affiliateId,
      kind, to_email: to || '(none)', subject, status, triggered_by: triggeredBy,
      // The paid payout a notice announces (20261117030000), so it is sent once.
      ...(payoutId ? { payout_id: payoutId } : {}), ...extra,
    });
    if (error) console.error('[affiliate-mail] could not record delivery result', error.message);
    return { status, ...extra };
  };

  // Turned off in Studio (Settings > Emails): recorded, never sent.
  if (off) return record('skipped', { reason: 'turned off in Settings' });
  if (!to || !String(to).includes('@')) return record('skipped', { reason: 'no address on file' });

  const { data: allowed, error: supErr } = await service.rpc('affiliate_outreach_can_contact', {
    p_company_entity_id: companyId, p_program_id: programId, p_email: to, p_handle: null, p_profile_url: null,
  });
  if (supErr) return record('skipped', { reason: `suppression check failed: ${supErr.message}` });
  if (allowed !== true) return record('skipped', { reason: 'address is on the suppression list' });

  if (!resendKey) return record('skipped', { reason: 'RESEND_API_KEY not set' });

  const sender = await resolveAffiliateSender(service, { companyId, programId, fallbackFrom });
  const branded = brandMail({ html, text }, { brand: String(sender.from).replace(/\s*<.*$/, '').replace(/^"|"$/g, ''), rep: sender.rep, logoUrl: sender.logoUrl });
  try {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${resendKey}`,
        // The same message asked for twice (a retry after an unknown outcome) is sent once.
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
      body: JSON.stringify({ from: sender.from, to: [to], subject, html: branded.html, text: branded.text,
        ...(sender.replyTo ? { reply_to: sender.replyTo } : {}) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return record('failed', { reason: `resend ${res.status}: ${String(body?.message || '').slice(0, 200)}` });
    return record('sent', { provider_message_id: body?.id ?? null });
  } catch (err) {
    return record('failed', { reason: String(err?.message || err).slice(0, 200) });
  }
}

// ── Copy a company writes itself (20261215210000) ─────────────────────────
// Every email above is SILO's words until a company rewrites one in Studio
// (Settings > Emails). A rewrite is DATA, one row per kind per company (all
// programs) or per program, and only the words change: the link, the code
// card, the numbers and the footer stay SILO's, so nobody can ship an invite
// with no link. A copy kind is finer than a notification kind: code_status is
// three emails, and the "finish signing up" reminder is logged as an invite.
// Each kind's defaults are SILO's current words with {tags}, used for the
// editor and the test send; the live senders keep their own wording until a
// company saves one.
export const COPY_DEFAULTS = {
  signup_invite: { name: 'Invite', required: true, tags: ['name', 'brand', 'program'], eyebrow: "You're invited",
    subject: "{brand}: you're invited to our affiliate program", heading: 'Join the {brand} affiliate program',
    body: 'Hi {name}, {brand} has invited you to join {program}. Open the link to read the terms and sign up. You get your own code and a portal for your sales and payouts.',
    cta: 'Join now', footer: 'This link is personal to you and works for 14 days. Not expecting this? You can ignore it.' },
  signup_reminder: { name: 'Finish signing up', required: true, tags: ['name', 'brand', 'program'], eyebrow: 'Finish signing up',
    subject: '{brand}: finish signing up', heading: 'Join the {brand} affiliate program',
    body: 'Hi {name}, you have not finished signing up yet. Open the link to read the terms and sign, and your portal opens straight after.',
    cta: 'Finish signing up', footer: 'This link is personal to you and works for 14 days.' },
  application_approved: { name: 'Application approved', required: true, tags: ['name', 'brand', 'program'], eyebrow: "You're in",
    subject: '{brand}: finish signing up', heading: 'Join the {brand} affiliate program',
    body: 'Hi {name}, thanks for applying to {brand}. Open the link to read the terms and sign up, and your own code and portal follow straight away.',
    cta: 'Finish signing up', footer: 'This link is personal to you and works for 14 days.' },
  signup_confirmation: { name: 'Welcome', required: true, tags: ['name', 'brand', 'program', 'terms_version'], eyebrow: 'Welcome',
    subject: '{brand}: welcome to the affiliate program', heading: "You're in: {program}",
    body: 'Hi {name}, thanks for joining the {brand} affiliate program. You accepted version {terms_version} of the program terms.\nYour portal shows your codes, links, earnings and payouts. Keep this email: the link below is personal to you.',
    cta: 'Open my affiliate portal', footer: 'This link works for 30 days; the portal can send you a fresh one after that.' },
  codes_and_links: { name: 'Your code is live', tags: ['name', 'brand', 'program', 'code', 'discount'], eyebrow: 'You are in', code: true,
    subject: '{brand}: your code {code} is live', heading: 'Your code is live',
    body: 'Hi {name}, your {brand} code is live. Share it, or your link, and you earn on every sale that uses it.\nYour portal has a ready link for every product and post you can share.',
    cta: 'Shop with my code', footer: 'A sale counts when the customer uses your code at checkout.' },
  payout_details_request: { name: 'PayPal email ask', tags: ['name', 'brand', 'program'], eyebrow: 'One thing left',
    subject: '{brand}: where should we send your earnings?', heading: 'Where should we send your earnings?',
    body: 'Hi {name}, you are all set on {brand} — your code and links are live.\nWe do not have a PayPal email for you yet, so anything you earn waits until we do. Add it in your portal and it is done.',
    cta: 'Add my payout email' },
  portal_link: { name: 'Portal link', required: true, tags: ['name', 'brand', 'program'], eyebrow: '',
    subject: '{brand}: your affiliate portal', heading: 'Your affiliate portal',
    body: 'Hi {name}, here is your link to the {brand} affiliate portal: your codes, links, earnings and payouts.',
    cta: 'Open my portal', footer: 'This link is personal to you and works for 30 days.' },
  earnings: { name: 'You earned', tags: ['name', 'brand', 'program', 'amount', 'orders'], eyebrow: 'Earnings',
    subject: '{brand}: you earned {amount}', heading: 'You earned {amount}',
    body: "Hi {name}, you earned {amount} on {orders} orders with {brand}.\nIt is paid to your PayPal after {brand}'s refund window.",
    cta: 'See my earnings' },
  payout_status: { name: 'Payout paid', required: true, tags: ['name', 'brand', 'program', 'amount'], eyebrow: 'Payout',
    subject: '{brand}: payout paid', heading: 'You were paid {amount}',
    body: 'Hi {name}, your {brand} affiliate payout of {amount} has been paid.' },
  code_paused: { name: 'Code paused', tags: ['name', 'brand', 'program', 'back_on'], eyebrow: 'Your code',
    subject: '{brand}: your code is paused', heading: 'Your code is paused',
    body: 'Hi {name}, your {brand} affiliate code is paused {back_on}.\nWe will email you when it is back on.', cta: 'Open my portal' },
  code_resumed: { name: 'Code back on', tags: ['name', 'brand', 'program'], eyebrow: 'Your code',
    subject: '{brand}: your code is back on', heading: 'Your code is back on',
    body: 'Hi {name}, your {brand} affiliate code is back on.\nShare it, or your link, the same as before.', cta: 'Open my portal' },
  code_ended: { name: 'Code ended', tags: ['name', 'brand', 'program'], eyebrow: 'Your code',
    subject: '{brand}: your code has ended', heading: 'Your code has ended',
    body: 'Hi {name}, your {brand} affiliate code has ended.\nAnything you already earned is still yours.' },
  seed_code: { name: 'Product code', tags: ['name', 'brand', 'program', 'product', 'code', 'discount', 'multiple', 'days'], eyebrow: 'Product request approved', code: true,
    subject: '{brand}: your code for {product}', heading: '{product}',
    body: 'Hi {name}, your {brand} request for {product} is approved.\nSell {multiple}× what you pay within {days} days and {brand} pays it back.',
    cta: 'Get it now', footer: 'Please do not share this code.' },
};
export const COPY_KINDS = Object.keys(COPY_DEFAULTS);

// The words in a {tag} are the CALLER's values, so a rewrite can only say
// what that email already knows. A tag the email does not know reads as
// nothing rather than as "{tag}" in a rep's inbox.
export function fillCopy(s, vars = {}) {
  return String(s ?? '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] === null || vars[k] === undefined ? '' : String(vars[k])));
}

// The saved rewrite for this email, the program's over the company's, field
// by field; null when there is none or it cannot be read. A failed read sends
// SILO's words: the email matters more than its wording.
export async function loadMailCopy(service, { companyId, programId = null, kind }) {
  if (!COPY_DEFAULTS[kind] || !companyId) return null;
  try {
    const { data, error } = await service.from('affiliate_email_templates')
      .select('program_id, subject, heading, body, cta_label, enabled')
      .eq('company_entity_id', companyId).eq('kind', kind);
    if (error || !Array.isArray(data) || !data.length) return null;
    const co = data.find((r) => !r.program_id) || null;
    const pr = programId ? data.find((r) => r.program_id === programId) || null : null;
    if (!co && !pr) return null;
    const pick = (k) => [pr, co].map((r) => r?.[k]).find((v) => typeof v === 'string' && v.trim()) || null;
    const enabled = (pr || co).enabled !== false || COPY_DEFAULTS[kind].required === true;
    return { subject: pick('subject'), heading: pick('heading'), body: pick('body'), cta_label: pick('cta_label'), enabled };
  } catch { return null; }
}

// Laid over what the sender built: the company's words where it wrote some,
// SILO's everywhere else. Paragraphs are escaped here (a rewrite is text,
// never markup); `off` tells sendAffiliateMail to record a skip.
export function applyMailCopy(copy, base, vars = {}) {
  const ctas = base.ctas ? [...base.ctas] : (base.cta ? [base.cta] : null);
  if (!copy) return { off: false, subject: base.subject, heading: base.heading, paragraphs: base.paragraphs, ctas };
  if (ctas?.length && copy.cta_label) ctas[0] = { ...ctas[0], label: fillCopy(copy.cta_label, vars).slice(0, 60) };
  return {
    off: copy.enabled === false,
    subject: copy.subject ? fillCopy(copy.subject, vars).replace(/\s+/g, ' ').trim().slice(0, 200) : base.subject,
    heading: copy.heading ? fillCopy(copy.heading, vars).slice(0, 200) : base.heading,
    paragraphs: copy.body ? String(copy.body).split(/\n+/).map((x) => x.trim()).filter(Boolean).map((x) => escapeHtml(fillCopy(x, vars))) : base.paragraphs,
    ctas,
  };
}

// One email as the editor sees it: SILO's defaults, then the saved rewrite,
// then the draft on screen, with sample values in the tags.
export const COPY_SAMPLE = { name: 'Jordan', program: 'Creator program', code: 'JORDAN10', discount: '10% off', amount: '$48.20', orders: '3',
  terms_version: '2', back_on: 'until January 5', product: 'Dugout Hoodie', multiple: '3', days: '30' };
export function renderCopySample(kind, { brand, program = null, draft = null } = {}) {
  const d = COPY_DEFAULTS[kind];
  if (!d) return null;
  const vars = { ...COPY_SAMPLE, brand, ...(program ? { program } : {}) };
  const base = { subject: fillCopy(d.subject, vars), heading: fillCopy(d.heading, vars),
    paragraphs: d.body.split('\n').map((x) => escapeHtml(fillCopy(x, vars))), cta: d.cta ? { url: 'https://example.com/', label: d.cta } : null };
  const c = applyMailCopy(draft, base, vars);
  const { html, text } = renderMail({ brand, eyebrow: d.eyebrow || '', heading: c.heading, paragraphs: c.paragraphs, ctas: c.ctas,
    code: d.code ? vars.code : null, codeNote: d.code ? `${vars.discount} for your audience` : '', footer: d.footer ? escapeHtml(d.footer) : '' });
  return { subject: c.subject, html, text };
}

// A test of a rewrite, to the manager's OWN address and nobody else's: the
// same sender, logo and sign-off a rep would get, no suppression check (it is
// their own mailbox) and nothing written to the affiliate email log.
export async function sendTestMail(deps, { companyId, programId = null, to, subject, html, text }) {
  const { service, resendKey, fetchImpl = fetch, fallbackFrom = 'SILO <notifications@get-silo.com>' } = deps;
  if (!to || !String(to).includes('@')) return { status: 'skipped', reason: 'no address on your login' };
  if (!resendKey) return { status: 'skipped', reason: 'RESEND_API_KEY not set' };
  const sender = await resolveAffiliateSender(service, { companyId, programId, fallbackFrom });
  const branded = brandMail({ html, text }, { brand: String(sender.from).replace(/\s*<.*$/, '').replace(/^"|"$/g, ''), rep: sender.rep, logoUrl: sender.logoUrl });
  try {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${resendKey}` },
      body: JSON.stringify({ from: sender.from, to: [to], subject: `[Test] ${subject}`, html: branded.html, text: branded.text }),
    });
    if (!res.ok) return { status: 'failed', reason: `resend ${res.status}` };
    return { status: 'sent' };
  } catch (err) { return { status: 'failed', reason: String(err?.message || err).slice(0, 200) }; }
}

/** A minimal, brand-neutral layout. The tenant's name comes from data. */
export const MAIL_FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const MAIL_MONO = "'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";

// Email-safe (tables, inline styles), so it holds up in Gmail, Outlook and
// Apple Mail. Redesigned 2026-11-18 (Blake: "enhance our design for
// transactional emails"): optional eyebrow, product photo, a code card with a
// terms line, a stats row and pill buttons. The logo and the rep's sign-off
// are filled in at send time by brandMail.
export function renderMail({ brand, heading, eyebrow = '', paragraphs = [], image = null, cta = null, ctas = null,
  code = null, codeNote = '', stats = null, footer = '' }) {
  const font = MAIL_FONT, mono = MAIL_MONO;
  const ink = '#14181d', ink2 = '#4a545e', ink3 = '#7b8691', line = '#e6e9ec';
  // Buttons, never a long address in the text (Blake 2026-11-17). The first is
  // the main one; any others sit beside it, outlined.
  const buttons = (ctas || (cta ? [cta] : [])).filter((b) => b && b.url && b.label);
  const btn = (b, i) => `<a href="${escapeHtml(b.url)}" style="display:inline-block;margin:0 8px 8px 0;padding:13px 22px;border-radius:999px;font:700 15px/1 ${font};text-decoration:none;${i === 0
    ? `background:${ink};color:#fff;border:1px solid ${ink}` : `background:#fff;color:${ink};border:1px solid #cfd5db`}">${escapeHtml(b.label)}</a>`;
  const img = image && /^https:\/\//.test(String(image.url || ''))
    ? `<tr><td align="center" style="background:#f7f8f9;padding:24px 24px 8px"><img src="${escapeHtml(image.url)}" alt="${escapeHtml(image.alt || '')}" width="260" style="display:inline-block;width:260px;max-width:100%;height:auto;border:0"></td></tr>` : '';
  const statRow = Array.isArray(stats) && stats.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 6px;border:1px solid ${line};border-radius:12px"><tr>${stats.map((x, i) => `<td style="padding:16px 18px;${i ? `border-left:1px solid ${line};` : ''}"><div style="font:600 11px/1 ${font};text-transform:uppercase;letter-spacing:.08em;color:${ink3}">${escapeHtml(x.label)}</div><div style="font:700 22px/1.2 ${mono};color:${ink};margin-top:8px">${escapeHtml(x.value)}</div></td>`).join('')}</tr></table>` : '';
  const codeCard = code
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0 6px"><tr><td align="center" style="background:#f7f8f9;border:2px dashed ${ink};border-radius:14px;padding:20px 12px">
<div style="font:600 11px/1 ${font};text-transform:uppercase;letter-spacing:.12em;color:${ink3};margin-bottom:10px">Your code</div>
<div style="font:700 28px/1.1 ${mono};letter-spacing:.08em;color:${ink};word-break:break-all">${escapeHtml(code)}</div>
${codeNote ? `<div style="font:500 13px/1.4 ${font};color:${ink2};margin-top:10px">${escapeHtml(codeNote)}</div>` : ''}</td></tr></table>` : '';
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"></head>
<body style="margin:0;padding:0;background:#f2f3f5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f3f5"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="padding:0 4px 18px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><!--silo:logo--><td style="font:800 18px/1 ${font};color:${ink};letter-spacing:-.01em">${escapeHtml(brand)}</td></tr></table></td></tr>
<tr><td style="background:#fff;border:1px solid ${line};border-top:5px solid ${ink};border-radius:16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
${img}
<tr><td style="padding:28px 32px 30px;font-family:${font};color:${ink}">
${eyebrow ? `<div style="font:700 11px/1 ${mono};letter-spacing:.12em;text-transform:uppercase;color:${ink};margin:0 0 12px">${escapeHtml(eyebrow)}</div>` : ''}
<h1 style="font:800 26px/1.2 ${font};letter-spacing:-.02em;margin:0 0 14px;color:${ink}">${escapeHtml(heading)}</h1>
${paragraphs.map((p) => `<p style="font:400 15px/1.6 ${font};color:${ink2};margin:0 0 12px">${p}</p>`).join('\n')}
${statRow}${codeCard}
${buttons.length ? `<p style="margin:22px 0 0">${buttons.map(btn).join('')}</p>` : ''}
</td></tr>
<!--silo:signoff-->
</table></td></tr>
<tr><td style="padding:18px 8px 0;font:400 12px/1.5 ${font};color:${ink3};text-align:center">${footer}</td></tr>
</table></td></tr></table></body></html>`;
  const strip = (s) => String(s).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const text = [heading, '', ...paragraphs.map(strip), ...(code ? ['', `Code: ${code}`, ...(codeNote ? [codeNote] : [])] : []),
    ...(Array.isArray(stats) ? stats.map((x) => `${x.label}: ${x.value}`) : []),
    ...buttons.flatMap((b) => ['', `${b.label}: ${b.url}`]), ...(footer ? ['', strip(footer)] : [])].join('\n');
  return { html, text };
}

// ── Which code the links use ──────────────────────────────────────────────
// ONE rule, kept the same in v2/affiliates/studio-core.js (linkCodeRow) and in
// the portal feed (20261217223500), because the rep reading their link and the
// admin reading the screen must see the same code.
//
// Live: active, not paused on its own, inside its own dates on the company's
// calendar day. Among those the code the brand NAMED wins, else the most
// recently ADDED one. Never the latest start date.
export function pickLinkCode(codes, today) {
  const live = (codes || []).filter((c) => c && c.status === 'active' && !c.paused_at
    && String(c.starts_on || '') <= today && (!c.ends_on || String(c.ends_on) >= today));
  if (!live.length) return null;
  return live.slice().sort((a, b) => {
    const ax = a.is_link_code ? 0 : 1; const bx = b.is_link_code ? 0 : 1;
    if (ax !== bx) return ax - bx;
    const ay = String(a.created_at || ''); const by = String(b.created_at || '');
    if (ay !== by) return ay < by ? 1 : -1;   // newest added first
    return String(a.code || '') < String(b.code || '') ? -1 : 1;
  })[0];
}

// ── Affiliate links ───────────────────────────────────────────────────────
// The brand's own store, through Shopify's /discount/CODE address so the
// affiliate's code is applied at checkout, then on to the page. The UTMs ride
// inside the redirect so they reach the landing page. Commission still comes
// only from the code on the order, so a click on a link can never credit an
// order twice. (20261110150000; shared with affiliate-invite 20261110160000.)
export const STORE_RE = /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const PATH_RE = /^\/[A-Za-z0-9/_.~%-]*$/;
export function affiliateLink(store, code, path = '/', query = '', hash = '') {
  if (!STORE_RE.test(String(store || '')) || !code) return null;
  const p = PATH_RE.test(String(path || '')) && !String(path).startsWith('//') ? path : '/';
  // The page's own query (a variant, a search) is kept; the UTMs are merged in.
  const q = new URLSearchParams(String(query || ''));
  for (const [k, v] of [['utm_source', 'affiliate'], ['utm_medium', 'affiliate'], ['utm_campaign', String(code)]]) q.set(k, v);
  const h = /^#[A-Za-z0-9_.~%=&-]*$/.test(String(hash || '')) ? hash : '';
  return `${store}/discount/${encodeURIComponent(code)}?redirect=${encodeURIComponent(`${p}?${q}${h}`)}`;
}

// A page someone typed as a full address, turned into the affiliate's link
// when it is on the brand's own store (www. or not); null otherwise, so the
// caller keeps the plain address rather than sending it through the store.
export function storeLinkFor(store, code, url) {
  if (!STORE_RE.test(String(store || '')) || !code) return null;
  let u;
  try { u = new URL(String(url || '')); } catch { return null; }
  const bare = (h) => String(h).toLowerCase().replace(/^www\./, '');
  if (u.protocol !== 'https:' || bare(u.hostname) !== bare(new URL(store).hostname)) return null;
  return affiliateLink(store, code, u.pathname || '/', u.search, u.hash);
}
