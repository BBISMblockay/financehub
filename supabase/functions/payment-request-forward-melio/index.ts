// payment-request-forward-melio — existing endpoint name retained for callers.
// Emails a submitted invoice to the active company's Melio or BILL inbox.
// Auth: caller must pass
// current_user_can_manage_payment_requests() (same gate as
// payment-request-notify). Idempotent to call repeatedly — each call
// re-sends and logs a fresh forwarded_to_bill_pay activity row.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { resolveBillPayDestination, sameAsReviewed } from './destination.mjs';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const RESEND_KEY = Deno.env.get('RESEND_API_KEY') || '';
// The sender address is configuration, not a constant. A second tenant's
// invite, review or payment email arriving from a Baseballism address reads
// as either a mistake or a leak of who else uses SILO. SILO_MAIL_FROM is an
// edge-function secret; the literal stays as the fallback so nothing changes
// for Baseballism until that secret is set.
// The sender identity is PER TENANT and resolved at send time, not
// configured: a single env string cannot carry one company's name for one
// email and another's for the next. resolve_notification_sender() is the one
// definition of both halves (20260920170000) -- it returns the From header
// built from the company's own title, and the Reply-To for this KIND of
// notification, falling back to the tenant's general contact, then the person
// who triggered it, then an owner-admin, and NEVER to a SILO address.
//
// Deliberately NOT a module-level mutable: a Deno isolate serves concurrent
// requests, so a shared `sender` would put one tenant's name and reply address
// on another tenant's email. It is passed explicitly instead.
const FROM_FALLBACK = Deno.env.get('SILO_MAIL_FROM') || 'SILO <noreply@silo-baseballism.com>';

type Sender = { from: string; replyTo: string | null };

async function resolveSender(
  companyId: string | null | undefined,
  purpose: string,
  actorEmail?: string | null,
): Promise<Sender> {
  const fallback: Sender = { from: FROM_FALLBACK, replyTo: actorEmail ?? null };
  if (!companyId) return fallback;
  try {
    const { data, error } = await db.rpc('resolve_notification_sender', {
      p_company_entity_id: companyId,
      p_purpose: purpose,
      p_actor_email: actorEmail ?? null,
    });
    const row = Array.isArray(data) ? data[0] : data;
    // A resolution failure must not stop the notification: the message
    // matters more than the header. Falling back still never names SILO as
    // the reply address -- it just carries no Reply-To at all.
    if (error || !row?.from_header) return fallback;
    return { from: row.from_header as string, replyTo: (row.reply_to as string | null) ?? null };
  } catch {
    return fallback;
  }
}

const db = createClient(SUPABASE_URL, SERVICE_KEY);

const BUCKET = 'payment-request-files';
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

type EmailAttachment = { filename: string; content: string };

function money(n: number | null): string {
  if (n == null) return '$0.00';
  return `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatDate(d: string | null): string {
  if (!d) return '—';
  return new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

function isExternalFileLocation(value: string | null): boolean {
  const text = (value || '').trim();
  if (!text) return false;
  return /^https?:\/\//i.test(text) || /^(www\.)?jotform\.com\//i.test(text);
}

function normalizeExternalUrl(value: string | null): string | null {
  const text = (value || '').trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (/^(www\.)?jotform\.com\//i.test(text)) return `https://${text.replace(/^\/\//, '')}`;
  return text;
}

async function sendEmail(sender: Sender, to: string, subject: string, html: string, attachments?: EmailAttachment[], replyTo?: string | null): Promise<boolean> {
  if (!RESEND_KEY) return false;
  const body: Record<string, unknown> = { from: sender.from, to: [to], subject, html };
  if (sender.replyTo) body.reply_to = sender.replyTo;
  if (attachments?.length) body.attachments = attachments;
  if (replyTo) body.reply_to = replyTo;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RESEND_KEY}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) console.error('[payment-request-forward-melio] resend error', res.status, await res.text());
  return res.ok;
}

// Submitted documents (the source invoice) live outside the
// {requestId}/confirmation/ prefix — the inverse of
// fetchConfirmationAttachments() in payment-request-notify. Legacy rows
// with no payment_request_files entries fall back to the single
// file_path/file_url columns on payment_requests itself (matches
// filesForRequest() in v2/request_manager.html). External links
// (Jotform-era imports) can't be downloaded server-side, so those are
// surfaced as a link in the email body instead of an attachment.
async function fetchSubmittedAttachments(paymentRequestId: string, pr: Record<string, unknown>): Promise<{ attachments: EmailAttachment[]; externalLinks: string[]; unattached: string[]; documents: string[] }> {
  const { data: files } = await db
    .from('payment_request_files')
    .select('file_name, file_path, file_url')
    .eq('payment_request_id', paymentRequestId)
    .not('file_path', 'like', '%/confirmation/%');

  const candidates = (files?.length ? files : (pr.file_path || pr.file_url ? [{ file_name: pr.file_name, file_path: pr.file_path, file_url: pr.file_url }] : [])) as
    { file_name: string | null; file_path: string | null; file_url: string | null }[];

  const attachments: EmailAttachment[] = [];
  const externalLinks: string[] = [];
  // A submitted file that cannot go with the bill, and why. The caller refuses
  // the whole forward: a bill must never leave with part of its paperwork.
  const unattached: string[] = [];

  for (const file of candidates) {
    const externalUrl = normalizeExternalUrl(file.file_url) && isExternalFileLocation(file.file_url)
      ? normalizeExternalUrl(file.file_url)
      : (isExternalFileLocation(file.file_path) ? normalizeExternalUrl(file.file_path) : null);

    if (externalUrl) {
      externalLinks.push(externalUrl);
      continue;
    }
    if (!file.file_path) continue;
    const name = file.file_name || 'The document';
    // Only this request's own objects. The bucket is shared by every tenant and
    // the service role ignores storage RLS, so a stored path outside
    // {requestId}/ must never be downloaded and mailed out.
    if (!file.file_path.startsWith(`${String(pr.id)}/`) || file.file_path.includes('..')) {
      unattached.push(`${name} could not be read`);
      continue;
    }

    const { data: blob, error: dlErr } = await db.storage.from(BUCKET).download(file.file_path);
    if (dlErr || !blob) {
      console.error('[payment-request-forward-melio] failed to download submitted file', file.file_path, dlErr);
      unattached.push(`${name} could not be read`);
      continue;
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      console.error('[payment-request-forward-melio] submitted file too large to attach', file.file_path, bytes.byteLength);
      unattached.push(`${name} is over 8 MB`);
      continue;
    }
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
    attachments.push({ filename: file.file_name || 'invoice-document', content: btoa(binary) });
  }

  return { attachments, externalLinks, unattached, 
    // Both places a document can be: an imported one is sent as its link, not its path.
    documents: candidates.map((f) => `${f.file_path || ''} | ${f.file_url || ''}`) };
}

// Stored, person-typed values (vendor, invoice #, PO #, links) go into the email HTML, so
// they are escaped.
function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (m) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] as string));
}

// A link is only ever http(s); anything else renders as text.
function safeHref(u: string): string | null {
  try { const p = new URL(u).protocol; return p === 'https:' || p === 'http:' ? esc(u) : null; } catch { return null; }
}

function emailHtml(opts: {
  vendorName: string;
  amount: number | null;
  invoiceNumber: string | null;
  dueDate: string | null;
  poNumber: string | null;
  attachmentCount: number;
  externalLinks: string[];
}): string {
  const { amount, dueDate, attachmentCount, externalLinks } = opts;
  const vendorName = esc(opts.vendorName);
  const invoiceNumber = esc(opts.invoiceNumber);
  const poNumber = esc(opts.poNumber);
  return `
  <div style="font-family:-apple-system,Segoe UI,sans-serif;max-width:560px;margin:0 auto;padding:24px">
    <div style="background:#14181d;border-radius:12px;padding:28px;color:#fff">
      <div style="font-weight:800;font-size:18px;letter-spacing:-0.02em">SILO</div>
      <div style="margin-top:18px;font-size:16px;font-weight:700">Payment request forwarded for bill pay</div>
      <p style="color:#b8c0c9;font-size:14px;line-height:1.6">
        Forwarded from SILO Accounts Payable for <strong style="color:#fff">${vendorName}</strong>${invoiceNumber ? ` (invoice ${invoiceNumber})` : ''}.
        ${attachmentCount ? `${attachmentCount} document${attachmentCount > 1 ? 's are' : ' is'} attached.` : 'No downloadable attachment was found on this request.'}
      </p>
      <table style="width:100%;border-collapse:collapse;margin-top:12px">
        <tr>
          <td style="color:#7f8b96;font-size:12px;padding:6px 0;border-top:1px solid #2a2f36">Amount due</td>
          <td style="color:#fff;font-size:13px;padding:6px 0;border-top:1px solid #2a2f36;text-align:right;font-family:monospace">${money(amount)}</td>
        </tr>
        <tr>
          <td style="color:#7f8b96;font-size:12px;padding:6px 0;border-top:1px solid #2a2f36">Due date</td>
          <td style="color:#fff;font-size:13px;padding:6px 0;border-top:1px solid #2a2f36;text-align:right">${formatDate(dueDate)}</td>
        </tr>
        ${poNumber ? `
        <tr>
          <td style="color:#7f8b96;font-size:12px;padding:6px 0;border-top:1px solid #2a2f36">Internal PO #</td>
          <td style="color:#fff;font-size:13px;padding:6px 0;border-top:1px solid #2a2f36;text-align:right">${poNumber}</td>
        </tr>` : ''}
      </table>
      ${externalLinks.length ? `
      <p style="color:#7f8b96;font-size:12px;margin-top:16px">
        Legacy attachment${externalLinks.length > 1 ? 's' : ''} could not be attached automatically — open in SILO Request Manager instead:<br/>
        ${externalLinks.map(l => { const h = safeHref(l); return h ? `<a href="${h}" style="color:#8fb4ff">${esc(l)}</a>` : esc(l); }).join('<br/>')}
      </p>` : ''}
    </div>
    <p style="color:#9aa3ad;font-size:11px;text-align:center;margin-top:14px">Sent by SILO Accounts Payable.</p>
  </div>`;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const jwt = (req.headers.get('Authorization') || '').replace('Bearer ', '');
    const { data: userData, error: userErr } = await db.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: 'Not authenticated' }), { status: 401, headers: CORS });
    }

    // `once` (Today's batch forward): refuse a bill already forwarded, closed,
    // or being forwarded, and CLAIM it before sending so two people pressing
    // the same bill cannot email the inbox twice. Without it the function
    // behaves as before (Request Manager's deliberate re-send).
    // `expected` (a review that showed the inbox and files first): what the person
    // saw. Anything else now is refused, never sent.
    const { payment_request_id, once, expected } = await req.json();
    if (!payment_request_id) {
      return new Response(JSON.stringify({ error: 'payment_request_id required' }), { status: 400, headers: CORS });
    }

    // Scope the permission check to the caller's own session so
    // current_user_can_manage_payment_requests() resolves auth.uid()
    // and active_company_id() correctly.
    const callerClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    });
    const { data: canManage, error: permErr } = await callerClient.rpc('current_user_can_manage_payment_requests');
    if (permErr || !canManage) {
      return new Response(JSON.stringify({ error: 'Not authorized to forward payment requests' }), { status: 403, headers: CORS });
    }

    // The service key is needed for attachments and logging, but must never
    // select an arbitrary request ID after only a company-wide permission
    // check. The caller's RLS scopes this lookup to their active company.
    const { data: pr, error: prErr } = await callerClient
      .from('payment_requests')
      .select('*')
      .eq('id', payment_request_id)
      .single();
    if (prErr || !pr) {
      return new Response(JSON.stringify({ error: 'Payment request not found' }), { status: 404, headers: CORS });
    }

    const { data: settings, error: settingsErr } = await db.from('company_settings')
      .select('bill_pay_provider, bill_pay_forward_email')
      .eq('company_entity_id', pr.company_entity_id).maybeSingle();
    if (settingsErr && settingsErr.code !== '42703') throw settingsErr;
    // The company's own settings decide, with no per-company fallback: the
    // entities read that fed one (entity_key, for the legacy Melio secret) went
    // with it on 2026-11-13.
    const destination = resolveBillPayDestination(settings);
    if (!destination) {
      return new Response(JSON.stringify({ error: 'Set the bill pay provider and inbox email in Workspace Settings → Company.' }), { status: 400, headers: CORS });
    }
    const providerName = destination.provider === 'bill' ? 'BILL' : 'Melio';

    const vendorName = pr.vendor_name_manual || pr.vendor_name || 'Vendor';
    const { attachments, externalLinks, unattached, documents } = await fetchSubmittedAttachments(payment_request_id, pr);
    if (expected !== undefined && !sameAsReviewed(expected, destination.email, documents)) {
      return new Response(JSON.stringify({ error: 'Not forwarded: the inbox or the files changed since you opened this. Check them, then press again.' }), { status: 409, headers: CORS });
    }

    if (unattached.length) {
      return new Response(JSON.stringify({ error: `Not forwarded: ${unattached.join(', ')}. Replace the file on this request, then forward it.` }), { status: 400, headers: CORS });
    }
    if (!attachments.length && !externalLinks.length) {
      return new Response(JSON.stringify({ error: 'No submitted document on this request to forward' }), { status: 400, headers: CORS });
    }

    const sender = await resolveSender(pr.company_entity_id, 'finance_ap', null);
    // Everything that can fail without sending has run; claim last.
    let claimed = false;
    if (once === true) {
      // One guarded step against the LIVE row (locked): a bill closed or
      // forwarded since the read above is refused here, never sent.
      const { data: claim, error: claimErr } = await db.rpc('payment_request_claim_forward', {
        p_id: payment_request_id, p_company: pr.company_entity_id, p_by: userData.user.id,
      });
      if (claimErr) throw claimErr;
      if (claim !== 'claimed') {
        const why: Record<string, string> = {
          closed: 'Not forwarded: this request is closed',
          forwarded: 'Already forwarded',
          unapproved: 'Not forwarded: approve it for payment first',
          taken: 'Already forwarded, or being forwarded by someone else',
          missing: 'Payment request not found',
        };
        return new Response(JSON.stringify({ error: why[String(claim)] || 'Not forwarded' }), { status: 409, headers: CORS });
      }
      claimed = true;
    }

    const emailSent = await sendEmail(sender, 
      destination.email,
      `${vendorName}${pr.invoice_number ? ` — Invoice ${pr.invoice_number}` : ''} — ${money(pr.amount_due)}`,
      emailHtml({
        vendorName,
        amount: pr.amount_due,
        invoiceNumber: pr.invoice_number,
        dueDate: pr.due_date,
        poNumber: pr.internal_po_number,
        attachmentCount: attachments.length,
        externalLinks,
      }),
      attachments,
      pr.requester_email || null,
    );

    if (!emailSent) {
      // The provider refused the send outright: nothing went out, so the claim
      // is released and the bill can be forwarded again.
      if (claimed) {
        const { error: relErr } = await db.from('payment_request_forward_claims').delete()
          .eq('payment_request_id', payment_request_id).eq('state', 'sending');
        if (relErr) console.error('[payment-request-forward-melio] release claim', relErr);
      }
      return new Response(
        JSON.stringify({ error: RESEND_KEY ? 'Email send failed' : 'RESEND_API_KEY not configured' }),
        { status: 502, headers: CORS },
      );
    }

    const now = new Date().toISOString();
    // Sent: marked FIRST, so a failure in the logging below can never make the
    // bill look unsent and invite a second email.
    if (claimed) {
      const { error: sentErr } = await db.from('payment_request_forward_claims')
        .update({ state: 'sent', sent_at: now }).eq('payment_request_id', payment_request_id);
      if (sentErr) console.error('[payment-request-forward-melio] mark claim sent', sentErr);
    }
    // Preserve the historical Melio timestamp for existing reports and
    // clients. BILL sends are represented only by provider-neutral activity.
    if (destination.provider === 'melio') {
      const { error: legacyErr } = await db.from('payment_requests')
        .update({ melio_forwarded_at: now, melio_forwarded_by: userData.user.id })
        .eq('id', payment_request_id).eq('company_entity_id', pr.company_entity_id);
      if (legacyErr) console.error('[payment-request-forward-melio] legacy timestamp', legacyErr);
    }
    const { error: activityErr } = await db.from('payment_request_activity').insert({
      payment_request_id,
      activity_type: 'forwarded_to_bill_pay',
      message: `Forwarded to ${providerName} (${destination.email}) with ${attachments.length} attachment${attachments.length === 1 ? '' : 's'}${externalLinks.length ? ` and ${externalLinks.length} external link${externalLinks.length === 1 ? '' : 's'}` : ''}`,
      created_by: userData.user.id,
      company_entity_id: pr.company_entity_id,
    });
    if (activityErr) throw activityErr;

    return new Response(JSON.stringify({ ok: true, email_sent: true, sent_at: now, provider: providerName, attachment_count: attachments.length,
      message: `Sent to ${providerName} (${destination.email})${attachments.length ? ` with ${attachments.map((a) => a.filename).join(', ')}` : ''}` }), { headers: CORS });
  } catch (err) {
    console.error('[payment-request-forward-melio]', err);
    return new Response(JSON.stringify({ error: String((err as Error)?.message || err) }), { status: 500, headers: CORS });
  }
});
