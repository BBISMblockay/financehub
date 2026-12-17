// scripts/affiliate-code-schedules.mjs -- Affiliate Studio: apply the pause
// and resume DAYS a brand scheduled (affiliates.pause_on / resume_on,
// 20261203000000). Blake 2026-12-02: "will need scheduled, can't be 'day of'
// type shit".
//
// All the thinking is in the affiliate-invite edge function
// (apply_code_schedules), which knows each company's timezone and holds the
// one Shopify write path. This walks its pages and reports what moved.
//
// Every two hours, and it does not need to be punctual: the days are written
// into each Shopify discount's own window as the brand saves them, so the
// store switches the code at midnight itself (codeWindow). This catches the
// SILO rows up and moves a code from its armed pause to its armed resume,
// with the whole blackout to do it in. Nothing here is per-company
// configurable and nothing is charged: it is bookkeeping a brand asked for.

const SUPABASE_URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !KEY) throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');

// Pages of 200 affiliates. A run that needs more than this has 10,000
// affiliates with a date set, which is not a quiet backlog -- it says so and
// the next run carries on, rather than looping until the job times out.
const MAX_PAGES = 50;

async function main() {
  const tally = {};
  const trouble = [];
  let after = null;
  let pages = 0;
  for (; pages < MAX_PAGES; pages += 1) {
    const res = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/functions/v1/affiliate-invite`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, apikey: KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'apply_code_schedules', ...(after ? { after } : {}) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`apply_code_schedules ${res.status}: ${body?.error || ''}`);
    for (const r of body.results || []) {
      const key = r.status === 'moved' ? `moved_${r.moved}` : r.status;
      tally[key] = (tally[key] || 0) + 1;
      // A code the store would not switch is the one thing worth a line of
      // its own: SILO is already right, and Studio shows the retry.
      for (const c of r.codes || []) {
        tally[`code_${c.status}`] = (tally[`code_${c.status}`] || 0) + 1;
        // 'held_paused' is a code somebody paused on its own, deliberately
        // left off by a resume day (20261217223500): counted, never owed.
        if (!['paused', 'resumed', 'manual', 'held_paused'].includes(c.status)) trouble.push(`${r.affiliate || r.affiliate_id} ${c.code}: ${c.reason || c.status}`);
      }
      if (r.status === 'failed') trouble.push(`${r.affiliate || r.affiliate_id}: ${r.reason || 'failed'}`);
    }
    // The first page also mails each rep whose code paused, came back or
    // ended since the last run (status_notices).
    for (const n of body.status_notices || []) tally[`mail_${n.email}`] = (tally[`mail_${n.email}`] || 0) + 1;
    if (!body.next) break;
    after = body.next;
  }
  for (const line of trouble) console.log(`[affiliate-code-schedules] owed ${line}`);
  console.log(`[affiliate-code-schedules] ${JSON.stringify(tally)}${pages >= MAX_PAGES ? ' (stopped at the page limit; the next run carries on)' : ''}`);
  // A store that would not take a switch is not a failed RUN: the dates were
  // applied, the reason is on the code, and the retry is a person's press.
}

main().catch((err) => { console.error('[affiliate-code-schedules] fatal', err); process.exit(1); });
