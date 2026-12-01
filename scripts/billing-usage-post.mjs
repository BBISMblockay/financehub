// Usage billed monthly on the card, nightly (20261130043000).
//
// For every workspace that switched it on in Workspace Settings → Billing, add
// the days of metered AI usage it has not been billed for to its open Stripe
// invoice, so they ride the next monthly charge. The billing-usage-post edge
// function does the work -- it holds the Stripe secret, and the database
// decides every figure.
//
// This script decides nothing about money. It reads the list of workspaces
// from the database and calls the function once for each, so one workspace's
// failure neither stops nor reorders another's.
//
// Exit 1 when a workspace could not be billed, because that means usage is
// going unbilled and the next night has more to catch up on. A workspace with
// nothing due, or one switched off since the list was read, is not a failure.
import { pathToFileURL } from 'node:url';

export async function postUsage({ db, log = console.log, warn = console.error } = {}) {
  const { data: companies, error } = await db.rpc('billing_usage_companies');
  if (error) throw new Error(`Could not read the workspaces to bill: ${error.message}`);

  const rows = (companies || []).map((r) => (typeof r === 'string' ? r : r?.billing_usage_companies))
    .filter(Boolean);
  if (!rows.length) { log('No workspace has usage billing switched on.'); return { billed: 0, failed: 0 }; }

  let billed = 0, failed = 0;
  for (const company of rows) {
    const { data, error: callErr } = await db.functions.invoke('billing-usage-post', {
      body: { company },
    });
    // A function that answered at all has already said what it did; a thrown
    // error means it never ran, and both leave the days unwritten.
    if (callErr || data?.ok === false) {
      failed += 1;
      warn(`${company}: ${callErr?.message || JSON.stringify(data?.posted ?? data)}`);
      continue;
    }
    const lines = Array.isArray(data?.posted) ? data.posted : [];
    const charged = lines.filter((l) => l.status === 'posted');
    const held = lines.filter((l) => l.status === 'held');
    billed += charged.length;
    log(`${company}: ${charged.length} day(s) added to the invoice`
      + `${charged.length ? ` (${charged.reduce((s, l) => s + Number(l.cents || 0), 0)} cents)` : ''}`
      + `${held.length ? `, ${held.length} held at the monthly ceiling` : ''}`
      + `${data?.skipped ? `, skipped: ${data.skipped}` : ''}`);
  }
  return { billed, failed };
}

async function main() {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.');
    process.exit(1);
  }
  const { createClient } = await import('@supabase/supabase-js');
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { billed, failed } = await postUsage({ db });
  console.log(`Done: ${billed} day(s) billed, ${failed} workspace(s) failed.`);
  if (failed) process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((e) => { console.error(e?.message || e); process.exit(1); });
}
