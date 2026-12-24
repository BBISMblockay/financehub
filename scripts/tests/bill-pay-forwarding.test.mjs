import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { resolveBillPayDestination, sameAsReviewed } from '../../supabase/functions/payment-request-forward-melio/destination.mjs';

test('each tenant sends to its own configured provider and inbox', () => {
  assert.deepEqual(resolveBillPayDestination({ bill_pay_provider: 'bill', bill_pay_forward_email: 'ap@bill.com' }),
    { provider: 'bill', email: 'ap@bill.com' });
  assert.deepEqual(resolveBillPayDestination({ bill_pay_provider: 'melio', bill_pay_forward_email: 'inbox@melio.com' }),
    { provider: 'melio', email: 'inbox@melio.com' });
});

test('an unconfigured or half-configured company resolves to nothing, for every company alike', () => {
  // The legacy per-company Melio fallback is gone (2026-11-13), so there is no
  // company and no argument that can produce a destination the company's own
  // settings do not name. Extra arguments are ignored rather than honoured --
  // a caller still passing the old entity key and secret gets null.
  assert.equal(resolveBillPayDestination(null), null);
  assert.equal(resolveBillPayDestination(null, 'baseballism', 'old@melio.com'), null);
  assert.equal(resolveBillPayDestination({}), null);
  assert.equal(resolveBillPayDestination({ bill_pay_provider: 'bill', bill_pay_forward_email: null }), null);
  assert.equal(resolveBillPayDestination({ bill_pay_provider: null, bill_pay_forward_email: 'ap@bill.com' }), null);
  // A blank-but-present email is not an inbox.
  assert.equal(resolveBillPayDestination({ bill_pay_provider: 'melio', bill_pay_forward_email: '   ' }), null);
  // And an unknown provider cannot smuggle one through.
  assert.equal(resolveBillPayDestination({ bill_pay_provider: 'other', bill_pay_forward_email: 'ap@x.com' }), null);
});

test('the function no longer reads the entities table or the legacy secret', async () => {
  const source = await readFile(new URL('../../supabase/functions/payment-request-forward-melio/index.ts', import.meta.url), 'utf8');
  // Code, not prose: the comment that records the removal names entity_key.
  const code = source.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /MELIO_FORWARD_EMAIL/);
  assert.doesNotMatch(code, /entity_key/);
  assert.doesNotMatch(code, /from\('entities'\)/);
  // One argument now: the company's own settings.
  assert.match(code, /resolveBillPayDestination\(settings\)/);
});

test('function reads the request as the caller before privileged attachment access', async () => {
  const source = await readFile(new URL('../../supabase/functions/payment-request-forward-melio/index.ts', import.meta.url), 'utf8');
  assert.match(source, /callerClient\s*\.from\('payment_requests'\)/);
  assert.doesNotMatch(source, /db\s*\.from\('payment_requests'\)\s*\.select\('\*'\)/);
});

// Today's batch forward passes `once` (20261215060000, review of #1721): two
// people pressing the same day must not email the bill-pay inbox twice, and a
// failure after the send must never make the bill look unsent.
test('a `once` forward claims the bill before it sends, and marks it sent before logging', async () => {
  const s = await readFile(new URL('../../supabase/functions/payment-request-forward-melio/index.ts', import.meta.url), 'utf8');
  const at = (needle) => { const i = s.indexOf(needle); assert.ok(i >= 0, `missing: ${needle}`); return i; };
  const claim = at("db.rpc('payment_request_claim_forward', {");
  const send = at('const emailSent = await sendEmail(');
  const sent = at(".update({ state: 'sent', sent_at: now })");
  const log = at("db.from('payment_request_activity').insert(");
  assert.ok(at('if (once === true) {') < claim, 'the claim is only for `once`');
  assert.ok(claim < send, 'claimed BEFORE the email goes out');
  assert.ok(at("const sender = await resolveSender(") < claim, 'everything that can fail without sending runs before the claim');
  assert.ok(send < sent && sent < log, 'marked sent before the activity log, whose failure must not read as unsent');
  assert.match(s, /if \(claim !== 'claimed'\) \{[\s\S]{0,500}status: 409/, 'anything but a fresh claim (closed, forwarded, taken) is refused, not sent');
  assert.match(s, /if \(!emailSent\) \{[\s\S]{0,400}\.delete\(\)\s*\.eq\('payment_request_id', payment_request_id\)\.eq\('state', 'sending'\)/,
    'a send the provider refused releases the claim');
});

// The function itself, run whole: its own source, with the database, the file
// store and the mail provider stood in for. No email can leave this test.
const FN = new URL('../../supabase/functions/payment-request-forward-melio/index.ts', import.meta.url);
const BILL = 'bbbbbbbb-0000-4000-8000-000000000001', OTHER = 'bbbbbbbb-0000-4000-8000-000000000002', CO = 'co-1';
const INVOICE = `${BILL}/1-invoice.pdf`;
async function forward(over = {}) {
  const w = { settings: { bill_pay_provider: 'bill', bill_pay_forward_email: 'intake@bill-pay.invalid' }, allowed: true, mailOk: true, once: true,
    files: [{ payment_request_id: BILL, file_name: 'invoice.pdf', file_path: INVOICE }, { payment_request_id: OTHER, file_name: 'other.pdf', file_path: `${OTHER}/2-other.pdf` }],
    store: { [INVOICE]: Buffer.from('this bill'), [`${OTHER}/2-other.pdf`]: Buffer.from('another bill') }, claims: {}, activity: [], mail: [], ...over };
  const pr = { id: BILL, company_entity_id: CO, vendor_name: 'Northline', invoice_number: 'INV-1', amount_due: 125, requester_email: 'requester@example.invalid' };
  const client = () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) },
    rpc: async (name, a) => name === 'current_user_can_manage_payment_requests' ? { data: w.allowed }
      : name === 'resolve_notification_sender' ? { data: [{ from_header: 'Acme <notifications@silo.invalid>', reply_to: 'ap@acme.invalid' }] }
      : { data: w.claims[a.p_id] ? 'taken' : (w.claims[a.p_id] = 'sending', 'claimed') },
    storage: { from: () => ({ download: async (p) => (w.store[p] ? { data: new Blob([w.store[p]]) } : { data: null, error: { message: 'missing' } }) }) },
    from: (table) => {
      const f = {}; let op = 'select', val;
      const answer = async () => {
        if (table === 'payment_requests') return { data: f.id === BILL ? pr : null };
        if (table === 'company_settings') return { data: w.settings };
        if (table === 'payment_request_files') return { data: w.files.filter((x) => x.payment_request_id === f.payment_request_id) };
        if (table === 'payment_request_activity') w.activity.push(val);
        if (table === 'payment_request_forward_claims') { if (op === 'delete') delete w.claims[BILL]; else w.claims[BILL] = val.state; }
        return {};
      };
      const q = { select: () => q, not: () => q, eq: (k, v) => { f[k] = v; return q; }, single: answer, maybeSingle: answer, then: (a, b) => answer().then(a, b) };
      for (const k of ['insert', 'update', 'delete']) q[k] = (v) => { op = k; val = v; return q; };
      return q;
    } });
  const js = stripTypeScriptTypes((await readFile(FN, 'utf8')).replace(/^import .*$/gm, ''));
  let handler;
  const deno = { env: { get: (k) => (k === 'SILO_MAIL_FROM' ? undefined : 'x') }, serve: (h) => { handler = h; } };
  const send = async (_url, init) => { w.mail.push(JSON.parse(init.body)); return { ok: w.mailOk, status: w.mailOk ? 200 : 422, text: async () => 'refused' }; };
  new Function('createClient', 'resolveBillPayDestination', 'sameAsReviewed', 'Deno', 'fetch', 'console', js)(client, resolveBillPayDestination, sameAsReviewed, deno, send, { error() {} });
  const res = await handler(new Request('http://x', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ payment_request_id: BILL, once: w.once, expected: w.expected }) }));
  return { ...w, status: res.status, body: await res.json() };
}

test('the email goes to the company inbox with this bill and no other', async () => {
  const r = await forward();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.mail.map((m) => [m.to, m.from, m.reply_to, m.subject]),
    [[['intake@bill-pay.invalid'], 'Acme <notifications@silo.invalid>', 'requester@example.invalid', 'Northline — Invoice INV-1 — $125.00']]);
  assert.deepEqual(r.mail[0].attachments.map((a) => [a.filename, Buffer.from(a.content, 'base64').toString()]), [['invoice.pdf', 'this bill']]);
  assert.equal(r.body.message, 'Sent to BILL (intake@bill-pay.invalid) with invoice.pdf');
  assert.equal(r.claims[BILL], 'sent');
});

test('a bill never leaves with part of its paperwork, and says which file is the trouble', async () => {
  const two = (name, path) => [{ payment_request_id: BILL, file_name: 'invoice.pdf', file_path: INVOICE }, { payment_request_id: BILL, file_name: name, file_path: path }];
  const page2 = `${BILL}/page2.pdf`, ok = Buffer.from('this bill');
  for (const [files, store, words] of [
    [two('page2.pdf', page2), { [INVOICE]: ok }, 'Not forwarded: page2.pdf could not be read. Replace the file on this request, then forward it.'],
    [two('page2.pdf', page2), { [INVOICE]: ok, [page2]: Buffer.alloc(8 * 1024 * 1024 + 1) }, 'Not forwarded: page2.pdf is over 8 MB. Replace the file on this request, then forward it.'],
    [two('theirs.pdf', `${OTHER}/2-other.pdf`), { [INVOICE]: ok, [`${OTHER}/2-other.pdf`]: Buffer.from('another bill') }, 'Not forwarded: theirs.pdf could not be read. Replace the file on this request, then forward it.'],
  ]) for (const once of [true, false]) {
    const r = await forward({ files, store, once });
    assert.deepEqual([r.status, r.body.error, r.mail.length, r.claims, r.activity.length], [400, words, 0, {}, 0]);
  }
});

test('no inbox, no document, no permission: nothing is sent and the person is told why', async () => {
  for (const [over, status, words] of [
    [{ settings: { bill_pay_provider: null, bill_pay_forward_email: null } }, 400, /Set the bill pay provider and inbox email/],
    [{ files: [] }, 400, /^No submitted document/],
    [{ allowed: false }, 403, /^Not authorized/],
    [{ claims: { [BILL]: 'sent' } }, 409, /^Already forwarded/],
  ]) {
    const r = await forward(over);
    assert.equal(r.status, status); assert.match(r.body.error, words); assert.equal(r.mail.length, 0);
  }
  const refused = await forward({ mailOk: false });
  assert.deepEqual([refused.status, refused.claims, refused.activity.length], [502, {}, 0], 'refused by the mail provider: it can be sent again');
});

test('a reviewed forward sends what was reviewed, or nothing', async () => {
  const saw = { to: 'intake@bill-pay.invalid', files: [`${INVOICE} | `] };
  assert.equal((await forward({ expected: saw })).status, 200);
  const late = { files: [{ payment_request_id: BILL, file_name: 'invoice.pdf', file_path: `${BILL}/2-invoice.pdf` }], store: { [`${BILL}/2-invoice.pdf`]: Buffer.from('replaced') } };
  for (const over of [
    { expected: saw, settings: { bill_pay_provider: 'bill', bill_pay_forward_email: 'someone-else@bill-pay.invalid' } },
    { expected: saw, ...late },                       // the same name, another document
    { expected: { ...saw, files: [] } }, { expected: { to: saw.to } }, { expected: {} }, { expected: null },
  ]) {
    const r = await forward(over);
    assert.deepEqual([r.status, r.mail.length, r.claims], [409, 0, {}], JSON.stringify(over.expected));
    assert.match(r.body.error, /changed since you opened this/);
  }
  const linked = (url) => ({ files: [{ payment_request_id: BILL, file_name: 'old.pdf', file_path: 'https://old.invalid/1', file_url: url }], expected: { to: saw.to, files: ['https://old.invalid/1 | https://old.invalid/1'] } });
  assert.equal((await forward(linked('https://old.invalid/1'))).status, 200);
  assert.deepEqual([(await forward(linked('https://old.invalid/2'))).status, (await forward(linked('https://old.invalid/2'))).mail.length], [409, 0], 'only the link of an imported one moved');
  const two = [{ payment_request_id: BILL, file_name: 'b.pdf', file_path: `${BILL}/b.pdf` }, { payment_request_id: BILL, file_name: 'a.pdf', file_path: `${BILL}/a.pdf` }];
  const both = Object.fromEntries(two.map((f) => [f.file_path, Buffer.from(f.file_name)]));
  assert.equal((await forward({ files: two, store: both, expected: { to: saw.to, files: [`${BILL}/a.pdf | `, `${BILL}/b.pdf | `] } })).status, 200, 'their order is not a change');
});
