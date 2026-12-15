// Affiliate Studio's one People list (v2/affiliates/studio-next-core.js): which
// stage a person is at, that a person who joined is shown once, what touched
// them last, and what the row's one button does.
//
// Mutations (CI runs each and requires a failure):
//   PEOPLE_LINE_MUTATION=twice      a prospect who joined is listed twice
//   PEOPLE_LINE_MUTATION=inviteearn an invited affiliate reads as joined
//   PEOPLE_LINE_MUTATION=nosales    an active affiliate with sales reads as joined
//   PEOPLE_LINE_MUTATION=sentopen   a sent message still reads as reaching out
//   PEOPLE_LINE_MUTATION=oldlast    last touch takes the oldest stamp
//   PEOPLE_LINE_MUTATION=dmmarks    a DM's first press marks it sent
//   PEOPLE_LINE_MUTATION=applypitch an applicant is pitched instead of invited
//   PEOPLE_LINE_MUTATION=exportsend an exported message offers Send again
//   PEOPLE_LINE_MUTATION=mintedsend a message whose link was minted offers Send again
//   PEOPLE_LINE_MUTATION=samekey    one person in two programs gets one key twice
//   PEOPLE_LINE_MUTATION=aidouble   a message an AI app will send offers Copy too
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MUT = process.env.PEOPLE_LINE_MUTATION || '';
const MUTS = {
  twice: ['    if (prospect) shown.add(prospect.id);', ''],
  inviteearn: ["    return 'waiting'; // invited / pending_terms", "    return 'joined'; // invited / pending_terms"],
  nosales: ["Number(perf?.attributed_orders || 0) > 0 ? 'earning' : 'joined';", "'joined';"],
  sentopen: ["    if (draft.state === 'sent') return 'waiting';", "    if (draft.state === 'sent') return 'reaching';"],
  oldlast: ['  for (const x of c) if (!best || ms(x[0]) > ms(best[0])) best = x;', '  for (const x of c) if (!best || ms(x[0]) < ms(best[0])) best = x;'],
  dmmarks: ["      return dmCopied ? { act: 'dm-sent', label: 'I sent it' } : { act: 'dm-open', label: 'Copy and open', leaves: true };", "      return { act: 'dm-sent', label: 'I sent it' };"],
  exportsend: ["      if (!draft || draft.state !== 'approved') return null;", "      if (!draft) return null;"],
  mintedsend: ['      if (email && draft.token_id) return null;\n', ''],
  aidouble: ['      if (email && !mailbox && aiSends) return null;\n', ''],
  samekey: ['key: prospect && prospect.program_id === a.program_id ? prospect.id : a.id', 'key: prospect ? prospect.id : a.id'],
  applypitch: ["row.prospect?.source === 'applied' && row.email ?", "false ?"],
  nulllast: ['    if (x == null || y == null) return x == null && y == null ? i - j : (x == null ? 1 : -1);\n', ''],
};
const src = new URL('../../v2/affiliates/studio-next-core.js', import.meta.url);
let modUrl = src.href;
if (MUT) {
  const [from, to] = MUTS[MUT] || [];
  if (from === undefined) { console.error(`unknown mutation ${MUT}`); process.exit(3); }
  const text = await readFile(src, 'utf8');
  if (!text.includes(from)) { console.error(`mutation ${MUT}: pattern not found`); process.exit(3); }
  const dir = await mkdtemp(join(tmpdir(), 'people-line-'));
  const file = join(dir, 'studio-core.js');
  await writeFile(file, text.replace(from, to));
  modUrl = pathToFileURL(file).href;
}
const { peopleLine, personStage, lastTouch, nextStep, stageCounts, sortRowsBy } = await import(modUrl);

let n = 0;
const test = (name, fn) => { fn(); n += 1; console.log(`ok - ${name}`); };

const P = 'prog-1';
const prospect = (id, extra = {}) => ({ id, program_id: P, status: 'new', display_name: id, collected_at: '2026-12-01T00:00:00Z', ...extra });
const draft = (pid, state, extra = {}) => ({ id: `d-${pid}`, prospect_id: pid, program_id: P, state, channel: 'email', recipient_email: `${pid}@x.test`, created_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:00:00Z', ...extra });

test('a found creator, one being reached, one waiting, one who replied', () => {
  assert.equal(personStage({ prospect: prospect('a') }), 'found');
  assert.equal(personStage({ prospect: prospect('b'), draft: draft('b', 'approved') }), 'reaching');
  assert.equal(personStage({ prospect: prospect('c'), draft: draft('c', 'sent') }), 'waiting');
  assert.equal(personStage({ prospect: prospect('d'), draft: draft('d', 'replied') }), 'replied');
  assert.equal(personStage({ prospect: prospect('e', { status: 'rejected' }) }), 'closed');
});

test('an invite out is waiting on them; joined becomes earning with a sale', () => {
  assert.equal(personStage({ affiliate: { status: 'invited' } }), 'waiting');
  assert.equal(personStage({ affiliate: { status: 'active' }, perf: { attributed_orders: 0 } }), 'joined');
  assert.equal(personStage({ affiliate: { status: 'active' }, perf: { attributed_orders: 3 } }), 'earning');
  assert.equal(personStage({ affiliate: { status: 'terminated' } }), 'closed');
});

test('a prospect who joined is listed once, as the membership', () => {
  const d = {
    prospects: [prospect('p1', { status: 'signed_up' }), prospect('p2')],
    affiliates: [{ id: 'a1', program_id: P, status: 'active', display_name: 'Dee', from_prospect_id: 'p1', created_at: '2026-12-05T00:00:00Z' }],
    drafts: [], performance: [{ affiliate_id: 'a1', attributed_orders: 2, gross_subtotal_cents: 5000, refunded_subtotal_cents: 1000 }],
    balances: [{ affiliate_id: 'a1', earned_cents: 480, unclaimed_cents: 300, currency: 'USD' }],
    codes: [{ affiliate_id: 'a1', code: 'DEE10', status: 'active' }],
  };
  const rows = peopleLine(d);
  assert.equal(rows.length, 2);
  const dee = rows.find((r) => r.affiliate?.id === 'a1');
  assert.equal(dee.key, dee.prospect ? dee.prospect.id : 'a1', 'a person who joined keeps their key');
  // The same person in a second program (the membership copies from_prospect_id): two rows, two keys.
  const two = peopleLine({ ...d, affiliates: [...d.affiliates, { ...dee.affiliate, id: 'a1-b', program_id: 'other' }] });
  const keys = two.map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length, 'every row has its own key');
  assert.equal(dee.stage, 'earning');
  assert.equal(dee.code, 'DEE10');
  assert.equal(dee.salesCents, 4000);
  assert.equal(dee.owedCents, 300);
  assert.deepEqual(stageCounts(rows), { found: 1, reaching: 0, waiting: 0, replied: 0, joined: 0, earning: 1 });
});

test('last touch is the newest stamp, named', () => {
  const t = lastTouch({ prospect: prospect('x'), draft: draft('x', 'sent', { sent_marked_at: '2026-12-10T00:00:00Z' }) });
  assert.equal(t.what, 'Emailed');
  assert.equal(t.at, '2026-12-10T00:00:00Z');
});

test('the row button: email sends, a DM copies first and is marked by a second press', () => {
  const email = { stage: 'reaching', draft: draft('m', 'approved') };
  assert.equal(nextStep(email, { mailbox: true }).act, 'send');
  assert.equal(nextStep(email, { mailbox: false }).act, 'copy-send');
  const dm = { stage: 'reaching', draft: draft('n', 'approved', { channel: 'dm', recipient_email: null }) };
  assert.equal(nextStep(dm).act, 'dm-open');
  assert.equal(nextStep(dm).leaves, true);
  assert.equal(nextStep(dm, { dmCopied: true }).act, 'dm-sent');
  // Never a second send: an exported, minted, unqueued or AI-claimed message is the queue's.
  assert.equal(nextStep({ stage: 'reaching', draft: draft('e', 'exported') }, { mailbox: true }), null);
  assert.equal(nextStep({ stage: 'reaching', draft: draft('t', 'approved', { token_id: 'tok' }) }, { mailbox: true }), null);
  assert.equal(nextStep({ stage: 'reaching', draft: draft('q', 'draft') }, { mailbox: true }), null);
  assert.equal(nextStep(email, { mailbox: false, aiSends: true }), null);
  assert.equal(nextStep(email, { mailbox: true, aiSends: true }).act, 'send');
  assert.equal(nextStep({ stage: 'waiting' }), null);
  assert.equal(nextStep({ stage: 'found' }).act, 'reach');
  // An applicant is invited, not pitched; one with no email is reached.
  assert.equal(nextStep({ stage: 'found', email: 'a@b.co', prospect: { source: 'applied' } }).act, 'invite');
  assert.equal(nextStep({ stage: 'found', email: null, prospect: { source: 'applied' } }).act, 'reach');
});

test('a column sort puts unknown values last in BOTH directions, ties in the list order', () => {
  const rows = [{ k: 'a', at: '2026-12-02' }, { k: 'never', at: null }, { k: 'b', at: '2026-12-01' }, { k: 'c', at: '2026-12-02' }];
  const key = (r) => r.at;
  assert.deepEqual(sortRowsBy(rows, key, -1).map((r) => r.k), ['a', 'c', 'b', 'never']);
  assert.deepEqual(sortRowsBy(rows, key, 1).map((r) => r.k), ['b', 'a', 'c', 'never']);
});

console.log(`${n} passed`);
