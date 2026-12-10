// The settlement line always posts (20261210204500_card_batch_settlement_line_always.sql),
// executed against the real finance and card-coding migrations in PostgreSQL.
//
// The case: Baseballism's operating bank account is swept, so its coded months
// netted to exactly $0.00. The approval builder appended the settlement line
// only when the net was non-zero, so three monthly entries -- September,
// October and November 2026, 573, 569 and 602 lines, $8.2M of coded movement in
// November alone -- reached QuickBooks with no line on the bank account they
// came from. The entry is then invisible in that account's register and on the
// balance sheet: it reads as a missing entry, not as a flat month.
//
// What is proven:
//   1. A batch whose coded lines net to zero still carries the settlement line,
//      on the source's settlement account, Amount 0, posted as a Credit.
//   2. A batch that does not net to zero is unchanged: one settlement line for
//      the net, on the same account, in the direction that balances the entry.
//   3. The entry balances either way, and the settlement line is the LAST line.
//   4. The settlement account's entity checks -- a vendor on a payable, a
//      customer on a receivable -- now run on a zero-net batch too, where
//      before they were skipped along with the line they guard.
//   5. The line carries the source's default location, like every other line.
//
// Mutation hooks -- each must make this suite FAIL:
//   CARD_SETTLEMENT_MUTATION=only-when-nonzero   (the old `if v_net <> 0` guard back)
//   CARD_SETTLEMENT_MUTATION=zero-skips-entity   (entity checks skipped at a zero net)
//   CARD_SETTLEMENT_MUTATION=settle-wrong-side   (direction taken from the first line)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const MUTATIONS = {
  // The defect itself: a zero net posts no settlement line.
  'only-when-nonzero': [
    ["  if v_balancing_type = 'Accounts Payable' then", "  if v_net <> 0 then\n  if v_balancing_type = 'Accounts Payable' then"],
    ['  )));\n\n  v_snapshot :=', '  )));\n  end if;\n\n  v_snapshot :='],
  ],
  // Keep the line, drop the checks it depends on when nothing is settling.
  'zero-skips-entity': [
    ["  if v_balancing_type = 'Accounts Payable' then", "  if v_net <> 0 and v_balancing_type = 'Accounts Payable' then"],
    ["  elsif v_balancing_type = 'Accounts Receivable' then", "  elsif v_net <> 0 and v_balancing_type = 'Accounts Receivable' then"],
  ],
  // Settle in the direction of the coded lines instead of against them.
  'settle-wrong-side': [["case when v_net >= 0 then 'Credit' else 'Debit' end,\n      'AccountRef', jsonb_build_object('value', v_source.credit_qbo_account_id)",
    "case when v_net >= 0 then 'Debit' else 'Credit' end,\n      'AccountRef', jsonb_build_object('value', v_source.credit_qbo_account_id)"]],
};
const mutation = process.env.CARD_SETTLEMENT_MUTATION || '';
assert.ok(!mutation || MUTATIONS[mutation], 'Unknown mutation');

const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../../', import.meta.url);
const dependencies = [
  '20260826070000_quickbooks_integration.sql', '20260826090000_quickbooks_locations.sql', '20260827210000_quickbooks_reports.sql',
  '20260831180000_card_coding.sql', '20260831190000_card_name_and_holder.sql', '20260831200000_qbo_entities_and_line_entity.sql',
  '20260831210000_apply_card_coding_rpc.sql', '20260831220000_void_card_posting.sql', '20260831230000_rule_hits_and_conflicts.sql',
  '20260901000000_journal_adjustments.sql', '20260901010000_void_journal_adjustment.sql',
  '20260901020000_posted_status_not_client_writable.sql', '20260912000000_finance_v1_posting_controls.sql',
  '20260912052930_plaid_bank_feed.sql', '20260912203725_bank_feed_workspace_history.sql', '20260912231606_accounting_foundation.sql',
  '20260913022606_qbo_historical_ledger.sql', '20260915100000_card_transaction_splits.sql', '20260915220000_plaid_removed_from_status.sql',
  '20260923120000_card_coding_suggestions.sql', '20260923130000_card_coding_background_preparation.sql',
  '20260923140000_card_coding_evidence_and_rules.sql',
];
// The On Deck queue needs the preview table, which lives in a feature this
// suite does not otherwise touch, so it gets the same minimal stand-in
// card-posting-start-database.test.mjs uses.
const afterwards = [
  '20261004120000_on_deck_coding_review.sql',
  '20261005120000_silo_daily_ledger.sql', '20261007180000_card_import_entity_kind_on_approve.sql',
  '20261013180000_card_transaction_reclass.sql', '20261015020000_card_posting_start.sql',
];

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];
let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
async function as(user, fn, role = 'authenticated') {
  await db.exec('set role ' + role);
  await q("select set_config('request.jwt.claim.sub',$1,false)", [user || '']);
  try { return await fn(); } finally { await db.exec('reset role'); }
}
async function refused(fn, re, why) {
  try { await fn(); } catch (e) { assert.match(e.message, re, why); passed += 1; console.log(`ok ${passed} - refused: ${why}`); return e; }
  assert.fail(`${why}: nothing was refused`);
}

const co = randomUUID(), finance = randomUUID(), conn = randomUUID();
const bank = randomUUID(), payable = randomUUID();
let rowNo = 0;

async function newBatch(source, { start = '2026-11-01', end = '2026-11-30' } = {}) {
  const id = randomUUID();
  await q(`insert into card_import_batches(id,company_entity_id,source_id,label,entry_date,period_start,period_end,status,origin,qbo_connection_id)
           values($1,$2,$3,'2026-11 feed',$4,$5,$4,'draft','plaid',$6)`, [id, co, source, end, start, conn]);
  return id;
}
async function newTxn(batch, amount, account, treatment) {
  const id = randomUUID();
  // A receivable line needs a customer, like any other coded line on one.
  const entity = account === 'ar' ? 'c1' : null;
  await q(`insert into card_transactions(id,company_entity_id,batch_id,row_no,txn_date,description,merchant,clean_merchant,amount,currency,status,qbo_account_id,qbo_account_name,coding_source,accounting_treatment,entity_qbo_id,entity_type)
           values($1,$2,$3,$4,'2026-11-12','ACH','ACH','ACH',$5,'USD','coded',$6,$6,'manual',$7,$8::text,$9::text)`,
    [id, co, batch, ++rowNo, amount, account, treatment, entity, entity ? 'Customer' : null]);
  return id;
}
const approve = (batch) => as(finance, () => q('select approve_card_import_batch($1)', [batch]));
const linesOf = async (batch) => {
  const snap = (await one('select approval_snapshot s from card_import_batches where id=$1', [batch])).s;
  return snap.payload.Line.map((l) => ({
    account: l.JournalEntryLineDetail.AccountRef.value,
    type: l.JournalEntryLineDetail.PostingType,
    amount: Number(l.Amount),
    location: l.JournalEntryLineDetail.DepartmentRef && l.JournalEntryLineDetail.DepartmentRef.value,
    entity: l.JournalEntryLineDetail.Entity && l.JournalEntryLineDetail.Entity.EntityRef.value,
  }));
};
const netOf = (lines) => Math.round(lines.reduce((n, l) => n + (l.type === 'Debit' ? l.amount : -l.amount), 0) * 100) / 100;

try {
  await db.exec(await readFile(new URL('./finance-db/bootstrap.sql', import.meta.url), 'utf8'));
  for (const name of dependencies) await db.exec(await readFile(new URL('supabase/migrations/' + name, root), 'utf8'));
  await db.exec(`create or replace function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
                 create or replace function public.silo_business_today() returns date language sql stable as $$ select date '2026-12-10' $$;`);
  await db.exec(`
    create table public.on_deck_proposals(id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, status text not null);
    alter table public.on_deck_proposals enable row level security;
    create function public.on_deck_can_review() returns boolean language sql stable security definer set search_path='' as $$
      select exists(select 1 from public.profiles p join public.entity_memberships m on m.user_id=p.id
        where p.id=auth.uid() and p.is_active and m.entity_id=public.active_company_id() and m.role in ('owner_admin','admin')) $$;
    create policy on_deck_read on public.on_deck_proposals for select to authenticated
      using (company_entity_id = public.active_company_id() and public.on_deck_can_review());
    grant select on public.on_deck_proposals to authenticated;`);
  for (const name of afterwards) await db.exec(await readFile(new URL('supabase/migrations/' + name, root), 'utf8'));

  let sql = (await readFile(new URL('supabase/migrations/20261210204500_card_batch_settlement_line_always.sql', root), 'utf8')).replace(/\r\n/g, '\n');
  for (const [from, to] of MUTATIONS[mutation] || []) {
    assert.ok(sql.includes(from), `Mutation ${mutation} is stale: its target text is gone`);
    sql = sql.replace(from, to);
  }

  await q("insert into entities(id,title) values($1,'A')", [co]);
  await q('insert into auth.users(id) values($1)', [finance]);
  await q("insert into profiles(id,name,role,department,active_company_id) values($1,'F','user','finance',$2)", [finance, co]);
  await q("insert into entity_memberships(entity_id,user_id,role) values($1,$2,'member')", [co, finance]);
  await q("insert into quickbooks_connections(id,company_entity_id,realm_id,access_token) values($1,$2,'r','x')", [conn, co]);
  for (const [id, type] of [['bank', 'Bank'], ['ar', 'Accounts Receivable'], ['rent', 'Expense'], ['ap', 'Accounts Payable']]) {
    await q('insert into quickbooks_accounts(company_entity_id,connection_id,qbo_account_id,name,account_type,is_active) values($1,$2,$3,$3,$4,true)', [co, conn, id, type]);
  }
  await q("insert into quickbooks_locations(company_entity_id,connection_id,qbo_location_id,name,is_active) values($1,$2,'hq','HQ',true)", [co, conn]);
  await q("insert into quickbooks_customers(company_entity_id,connection_id,qbo_customer_id,display_name,is_active) values($1,$2,'c1','Baseballism',true)", [co, conn]);
  await q(`insert into card_sources(id,company_entity_id,qbo_connection_id,source_key,display_name,source_type,credit_qbo_account_id,credit_qbo_account_name,default_qbo_location_id,is_active,posting_enabled)
           values($1,$2,$3,'bank','Operating','bank','bank','bank','hq',true,true),
                  ($4,$2,$3,'card','Card','card','ap','ap','hq',true,true)`, [bank, co, conn, payable]);

  await db.exec(sql);
  await db.exec(sql);   // idempotent

  // ── A swept month: every dollar in is a dollar out, so the coded lines net flat ──
  await test('a batch netting to zero still carries the settlement line, at $0', async () => {
    const b = await newBatch(bank);
    await newTxn(b, -5000, 'ar', 'deposit');      // money in, coded to the receivable
    await newTxn(b, 5000, 'rent', 'purchase');    // money out, coded to the expense
    await approve(b);
    const lines = await linesOf(b);
    assert.equal(lines.length, 3, 'two coded lines and the settlement line');
    assert.deepEqual(lines[2], { account: 'bank', type: 'Credit', amount: 0, location: 'hq', entity: undefined },
      'the settlement account is on the entry, stated as $0, and is the last line');
    assert.equal(netOf(lines), 0, 'the entry balances');
  });

  await test('a batch that does not net to zero settles the net, as it always did', async () => {
    const b = await newBatch(bank, { start: '2026-12-01', end: '2026-12-31' });
    await newTxn(b, 5000, 'rent', 'purchase');
    await newTxn(b, -1500, 'ar', 'deposit');
    await approve(b);
    const lines = await linesOf(b);
    assert.equal(lines.length, 3);
    assert.deepEqual(lines[2], { account: 'bank', type: 'Credit', amount: 3500, location: 'hq', entity: undefined },
      '$3,500 net out of the bank, credited to it');
    assert.equal(netOf(lines), 0, 'the entry balances');
  });

  await test('the settlement line carries its entity when the account needs one', async () => {
    await q("update card_sources set credit_vendor_qbo_id='c1', credit_vendor_name='Baseballism' where id=$1", [payable]);
    await q("update quickbooks_accounts set account_type='Accounts Receivable' where company_entity_id=$1 and qbo_account_id='ap'", [co]);
    const b = await newBatch(payable);
    await newTxn(b, 400, 'rent', 'purchase');
    await newTxn(b, -400, 'rent', 'purchase');
    await approve(b);
    const lines = await linesOf(b);
    assert.deepEqual(lines[2], { account: 'ap', type: 'Credit', amount: 0, location: 'hq', entity: 'c1' },
      'a receivable settlement line names the customer even at $0');
  });

  // The checks that used to ride inside the `v_net <> 0` branch: a zero-net
  // batch skipped them entirely, so an unusable settlement account passed
  // review and only failed at Intuit.
  await test('a zero-net batch is still refused when its settlement account has no entity', async () => {
    await q("update card_sources set credit_vendor_qbo_id=null, credit_vendor_name=null where id=$1", [payable]);
    const b = await newBatch(payable);
    await newTxn(b, 400, 'rent', 'purchase');
    await newTxn(b, -400, 'rent', 'purchase');
    await refused(() => approve(b), /balancing receivable account requires a valid customer/,
      'a zero-net batch settling to a receivable with no customer');
    assert.equal((await one('select status from card_import_batches where id=$1', [b])).status, 'draft',
      'and nothing was frozen');
  });

  console.log(`PASS card settlement line: a swept month still posts its settlement account at $0, a non-zero month settles the net unchanged, the entry balances either way, the line carries its location and entity, and the settlement account's entity checks run on a zero net too`);
} finally { await db.close(); }
