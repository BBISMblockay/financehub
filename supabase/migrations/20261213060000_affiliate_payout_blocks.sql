-- 20261213060000 -- Sources that never earn an affiliate commission.
--
-- Blake 2026-12-13: "we want to track affiliate codes leaked on coupon sites
-- and not payout affiliates for that activity like a ban list for payouts from
-- attribution journey", and "doesn't count as generated revenue calc for
-- affiliate either".
--
-- WHAT THIS IS. A workspace keeps a list of SOURCES -- a sales channel, a
-- referring host, a journey source, a utm source, or a marker in the landing
-- page -- whose orders are recorded and shown but never pay a rep and never
-- count toward what that rep generated. Every rule is DATA
-- (affiliate_payout_blocks), per workspace and optionally per program, so
-- nothing about one company's channels or one coupon site appears in code.
-- Every rule ships OFF (`active` defaults to false; Blake: "make list
-- configurable I'll need to talk to team which matters"), and
-- silo_coupon_source_catalog is the starter list a person can copy in.
--
-- WHY A NEW BASIS AND NOT A NEW FLAG. `affiliate_attributions.basis` is
-- already the one word that decides whether an order pays: accrual, the
-- per-rep performance view and the Overview totals all read the earning
-- bases and nothing else. So a blocked order becomes basis `blocked_source`
-- with commissionable_cents = 0 -- the shape `order_cancelled` has -- and all
-- three stop counting it at once. Zero, not NULL, is load-bearing: accrual
-- SKIPS a row whose base is unknown (it cannot guess), so a NULL would leave
-- a commission already accrued payable for ever. Zero makes the delta
-- negative and the reversal is appended the same night.
--
-- MONEY ALREADY COMMITTED IS NEVER CLAWED BACK (Blake's answer 3). A matched
-- order whose commission is already claimed by an APPROVED, exported or paid
-- payout keeps its earning basis and its money, and carries blocked_rule_id so
-- Studio can say "Approved before this rule". A DRAFT payout is a proposal
-- nobody has signed, so it blocks like any other order. Only credit nobody has
-- approved reverses.
--
-- LAST CLICK DECIDES (Blake's answer 1). A rule reads the journey's LAST
-- visit unless it says `touch = 'any'`: a rep whose shopper merely passed a
-- coupon site mid-journey keeps the credit.
--
-- A SEPARATE PASS, NOT A THIRD PASS INSIDE THE RESOLVER.
-- affiliate_resolve_attributions is 400 lines of money logic with six
-- definitions behind it; restating it here to add a pass would undo any later
-- patch of it (20261210190000 patches its text for exactly that reason). This
-- is its own function, called by the nightly run between resolve and accrual,
-- and it is re-derived from the current rules on every run -- so turning a
-- rule off restores the credit of any order the sweep still reads.

-- ── 1. The rules ────────────────────────────────────────────────────────────

create table if not exists public.affiliate_payout_blocks (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  -- NULL = every program in the workspace, which is how a coupon site is
  -- normally banned; a program id narrows it to one program's reps.
  program_id        uuid references public.affiliate_programs(id) on delete cascade,
  kind              text not null check (kind in
                      ('channel','referrer_host','journey_source','utm_source','landing_param')),
  pattern           text not null check (btrim(pattern) <> ''),
  match_mode        text not null default 'exact'
                      check (match_mode in ('exact','suffix','contains')),
  -- Which visit of the journey the rule may read. `channel` ignores it: a
  -- sales channel is a property of the order, not of a visit.
  touch             text not null default 'last' check (touch in ('last','any')),
  -- NULL = every order the nightly sweep reads. A date limits the rule to
  -- orders placed on or after it, which is how a workspace adds a rule
  -- without reversing unpaid commission already accrued behind it.
  effective_from    date,
  -- Ships OFF. A rule a person has not switched on changes no money.
  active            boolean not null default false,
  -- What a person calls it, so the row reads "Shop App" and not a number.
  label             text,
  note              text,
  created_at        timestamptz not null default now(),
  created_by        uuid references public.profiles(id),
  updated_at        timestamptz not null default now(),
  changed_by        uuid references public.profiles(id)
);

-- One rule per pattern per scope. A NULL program_id is a value here, not an
-- absence, so it is folded to the nil uuid -- otherwise two workspace-wide
-- rules for the same host would both be allowed (NULLs never conflict).
create unique index if not exists affiliate_payout_blocks_identity
  on public.affiliate_payout_blocks (
    company_entity_id,
    coalesce(program_id, '00000000-0000-0000-0000-000000000000'::uuid),
    kind,
    lower(btrim(pattern)));

create index if not exists affiliate_payout_blocks_company_active
  on public.affiliate_payout_blocks (company_entity_id, active);

alter table public.affiliate_payout_blocks enable row level security;

revoke all on public.affiliate_payout_blocks from anon;
grant select, insert, update, delete on public.affiliate_payout_blocks to authenticated;
grant all on public.affiliate_payout_blocks to service_role;

drop policy if exists affiliate_payout_blocks_select on public.affiliate_payout_blocks;
create policy affiliate_payout_blocks_select on public.affiliate_payout_blocks
  for select to authenticated
  using (company_entity_id = public.active_company_id());

-- Who may change what gets paid: the same gate that owns a program's money
-- settings. is_admin_user() would be nearly everyone.
drop policy if exists affiliate_payout_blocks_write on public.affiliate_payout_blocks;
create policy affiliate_payout_blocks_write on public.affiliate_payout_blocks
  for all to authenticated
  using (company_entity_id = public.active_company_id() and public.can_manage_affiliate_programs())
  with check (company_entity_id = public.active_company_id() and public.can_manage_affiliate_programs());

comment on table public.affiliate_payout_blocks is
  'Sources whose orders never pay an affiliate commission and never count toward a rep''s generated revenue: a sales channel, a referring host, a journey source, a utm source, or a marker in the landing page. One row per rule, per workspace and optionally per program -- company facts live here, never in code. active defaults to FALSE: a rule changes no money until somebody switches it on. touch = last reads the journey''s last visit only, which is what keeps a rep whose shopper merely passed a coupon site mid-journey from losing the credit.';
comment on column public.affiliate_payout_blocks.effective_from is
  'Orders placed on or after this day are judged by the rule; NULL means every order the nightly sweep reads (45 days). Adding a rule with a date is how a workspace stops future leakage without reversing unpaid commission already accrued.';

-- ── 2. SILO's starter list ──────────────────────────────────────────────────
--
-- Not company data and not a branch in code: a catalogue of sources a person
-- can COPY into their own rules, where they then own them. It carries no
-- company id and nothing reads it automatically -- "Use SILO's list" inserts
-- the rows, switched off, and the workspace edits or deletes them like any
-- other rule.

create table if not exists public.silo_coupon_source_catalog (
  slug       text primary key,
  label      text not null,
  kind       text not null check (kind in
               ('channel','referrer_host','journey_source','utm_source','landing_param')),
  pattern    text not null check (btrim(pattern) <> ''),
  match_mode text not null default 'suffix' check (match_mode in ('exact','suffix','contains')),
  note       text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.silo_coupon_source_catalog enable row level security;
revoke all on public.silo_coupon_source_catalog from anon;
grant select on public.silo_coupon_source_catalog to authenticated;
grant all on public.silo_coupon_source_catalog to service_role;

drop policy if exists silo_coupon_source_catalog_read on public.silo_coupon_source_catalog;
create policy silo_coupon_source_catalog_read on public.silo_coupon_source_catalog
  for select to authenticated using (true);

comment on table public.silo_coupon_source_catalog is
  'SILO''s starter list of coupon, cashback and browser-extension sources, offered for a workspace to copy into affiliate_payout_blocks. Readable by every signed-in user and carries no company id; nothing in SILO applies it on its own.';

insert into public.silo_coupon_source_catalog (slug, label, kind, pattern, match_mode, note) values
  ('capitaloneshopping', 'Capital One Shopping', 'referrer_host', 'capitaloneshopping.com', 'suffix', 'Cashback browser extension'),
  ('honey',              'Honey',                'referrer_host', 'joinhoney.com',          'suffix', 'PayPal''s coupon extension'),
  ('honey-alt',          'Honey (honey.com)',    'referrer_host', 'honey.com',              'suffix', null),
  ('rakuten',            'Rakuten',              'referrer_host', 'rakuten.com',            'suffix', 'Cashback'),
  ('retailmenot',        'RetailMeNot',          'referrer_host', 'retailmenot.com',        'suffix', null),
  ('slickdeals',         'Slickdeals',           'referrer_host', 'slickdeals.net',         'suffix', null),
  ('simplycodes',        'SimplyCodes',          'referrer_host', 'simplycodes.com',        'suffix', null),
  ('couponfollow',       'CouponFollow',         'referrer_host', 'couponfollow.com',       'suffix', null),
  ('cently',             'Cently',               'referrer_host', 'cently.com',             'suffix', 'Coupon extension'),
  ('coupert',            'Coupert',              'referrer_host', 'coupert.com',            'suffix', 'Coupon extension'),
  ('dealspotr',          'Dealspotr',            'referrer_host', 'dealspotr.com',          'suffix', null),
  ('knoji',              'Knoji',                'referrer_host', 'knoji.com',              'suffix', null),
  ('wethrift',           'Wethrift',             'referrer_host', 'wethrift.com',           'suffix', null),
  ('worthepenny',        'WorthEPenny',          'referrer_host', 'worthepenny.com',        'suffix', null),
  ('couponbirds',        'CouponBirds',          'referrer_host', 'couponbirds.com',        'suffix', null),
  ('dontpayfull',        'DontPayFull',          'referrer_host', 'dontpayfull.com',        'suffix', null),
  ('couponcabin',        'CouponCabin',          'referrer_host', 'couponcabin.com',        'suffix', null),
  ('groupon',            'Groupon Coupons',      'referrer_host', 'groupon.com',            'suffix', null),
  ('offers-com',         'Offers.com',           'referrer_host', 'offers.com',             'suffix', null),
  ('bradsdeals',         'Brad''s Deals',        'referrer_host', 'bradsdeals.com',         'suffix', null),
  ('promocodes-com',     'PromoCodes.com',       'referrer_host', 'promocodes.com',         'suffix', null),
  ('couponxoo',          'CouponXoo',            'referrer_host', 'couponxoo.com',          'suffix', null),
  ('coupons-com',        'Coupons.com',          'referrer_host', 'coupons.com',            'suffix', null),
  ('savings-com',        'Savings.com',          'referrer_host', 'savings.com',            'suffix', null),
  ('shopathome',         'ShopAtHome',           'referrer_host', 'shopathome.com',         'suffix', null),
  ('topcashback',        'TopCashback',          'referrer_host', 'topcashback.com',        'suffix', null),
  ('befrugal',           'BeFrugal',             'referrer_host', 'befrugal.com',           'suffix', null),
  ('swagbucks',          'Swagbucks',            'referrer_host', 'swagbucks.com',          'suffix', null),
  ('ibotta',             'Ibotta',               'referrer_host', 'ibotta.com',             'suffix', null),
  ('dealnews',           'DealNews',             'referrer_host', 'dealnews.com',           'suffix', null),
  ('hotukdeals',         'hotukdeals',           'referrer_host', 'hotukdeals.com',         'suffix', null),
  ('ozbargain',          'OzBargain',            'referrer_host', 'ozbargain.com.au',       'suffix', null),
  ('rokt',               'Rokt offers',          'referrer_host', 'rokt.com',               'suffix', 'Checkout offer network'),
  ('rokt-api',           'Rokt offers (api)',    'referrer_host', 'rokt-api.com',           'suffix', null),
  ('crystalcoupon',      'CrystalCoupon',        'referrer_host', 'crystalcoupon.com',      'suffix', null),
  ('coupon-word',        'Any host with "coupon"', 'referrer_host', 'coupon',               'contains', 'Catches coupon sites nobody has listed yet'),
  ('promo-word',         'Any host with "promo"',  'referrer_host', 'promo',                'contains', null),
  ('deal-word',          'Any host with "deal"',   'referrer_host', 'deal',                 'contains', 'Also matches ordinary brand names -- check before switching on'),
  ('autoapply-discount', 'Auto-applied discount link', 'landing_param', 'discount=',        'contains', 'A link that applies a code for the shopper')
on conflict (slug) do nothing;

-- ── 3. The verdict on the attribution ───────────────────────────────────────

alter table public.affiliate_attributions
  add column if not exists blocked_rule_id uuid references public.affiliate_payout_blocks(id) on delete set null;
alter table public.affiliate_attributions
  add column if not exists blocked_value text;
alter table public.affiliate_attributions
  add column if not exists blocked_prior_basis text;
alter table public.affiliate_attributions
  add column if not exists blocked_at timestamptz;

comment on column public.affiliate_attributions.blocked_rule_id is
  'The payout block rule that matched this order. With basis blocked_source the order pays nothing; with an EARNING basis it means the rule matched an order whose commission is already in an APPROVED, exported or paid payout, which is never clawed back -- Studio shows it as "Approved before this rule". A draft payout is not money and does not earn this flag.';
comment on column public.affiliate_attributions.blocked_prior_basis is
  'The basis this order had before a rule blocked it, so switching the rule off restores exactly what it was rather than a guess.';

alter table public.affiliate_attributions drop constraint if exists affiliate_attributions_basis_check;
alter table public.affiliate_attributions add constraint affiliate_attributions_basis_check
  check (basis in (
    'single_affiliate_code','first_affiliate_code',
    'ambiguous_multiple_affiliate_codes','multiple_codes_refused',
    'code_outside_window','currency_mismatch','refunds_not_measured',
    'order_cancelled','affiliate_link_visit','ambiguous_multiple_affiliate_links',
    'affiliate_own_order','blocked_source'));

alter table public.affiliate_attributions drop constraint if exists affiliate_attributions_basis_shape;
alter table public.affiliate_attributions add constraint affiliate_attributions_basis_shape
  check (
    case basis
      when 'single_affiliate_code' then affiliate_id is not null
      when 'first_affiliate_code'  then affiliate_id is not null
      when 'affiliate_link_visit'  then affiliate_id is not null and credit_source = 'link_visit'
      when 'currency_mismatch'     then affiliate_id is not null and commissionable_cents is null
      when 'refunds_not_measured'  then affiliate_id is not null and commissionable_cents is null
      when 'order_cancelled'       then affiliate_id is not null and commissionable_cents = 0
      -- The rep is named -- a blocked order still belongs to whoever's code or
      -- link brought it, and the reason is shown with their name on it -- and
      -- the base is ZERO, not unknown, so accrual reverses what it accrued
      -- instead of skipping the row as unguessable.
      when 'blocked_source'        then affiliate_id is not null and commissionable_cents = 0
                                          and blocked_rule_id is not null
      when 'ambiguous_multiple_affiliate_codes' then affiliate_id is null and commissionable_cents is null
      when 'multiple_codes_refused'             then affiliate_id is null and commissionable_cents is null
      when 'code_outside_window'                then affiliate_id is null and commissionable_cents is null
      when 'ambiguous_multiple_affiliate_links' then affiliate_id is null and commissionable_cents is null
                                                     and credit_source = 'link_visit'
      when 'affiliate_own_order'   then affiliate_id is not null and commissionable_cents is null
                                          and credit_source = 'link_visit'
      else false
    end
  );

-- A blocked_source row must always name the rule that blocked it (the shape
-- check above), so the foreign key's ON DELETE SET NULL would break that shape
-- and a rule that has blocked anything could never be deleted at all -- the
-- CHECK would reject the transaction and Setup's Remove press would simply
-- fail (review cycle 1, P2). Deleting a rule says it never applied, so the
-- credit goes back here, BEFORE the key sees the rows, exactly as switching
-- the rule off would. The positive delta is appended by the next accrual; the
-- Studio press runs one straight away.
--
-- DEFINER because it must leave no half-released row behind whatever the
-- deleter's own reach is, and it is scoped to this rule's own company.
--
-- The RELEASE AND ITS ACCRUAL ARE ONE ACT (review cycle 2, P1). A delete is
-- not bounded by a date range the way switching the rule off is, so an order
-- blocked months ago would get its earning basis back here while the caller's
-- 45-day accrual never reached it: the rep's revenue would count it again and
-- the reversal would sit in the ledger for ever, unpaid. So this accrues the
-- exact dates it released, per program, before it returns -- the caller's own
-- accrual afterwards is then only a no-op over the recent window.
create or replace function public.affiliate_payout_block_release_on_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_ranges jsonb; r jsonb;
begin
  with released as (
    update public.affiliate_attributions a
       set basis                = coalesce(a.blocked_prior_basis,
                                    case when a.credit_source = 'link_visit' then 'affiliate_link_visit'
                                         when a.codes_on_order = 1 then 'single_affiliate_code'
                                         else 'first_affiliate_code' end),
           commissionable_cents = case
             when a.gross_subtotal_cents is null or a.refunded_subtotal_cents is null then 0::bigint
             else greatest(a.gross_subtotal_cents - a.refunded_subtotal_cents, 0) end,
           blocked_prior_basis  = null,
           blocked_rule_id      = null,
           blocked_value        = null,
           blocked_at           = null,
           updated_at           = now()
     where a.company_entity_id = old.company_entity_id
       and a.blocked_rule_id = old.id
       and a.basis = 'blocked_source'
    returning a.program_id, a.order_day
  )
  select coalesce(jsonb_agg(jsonb_build_object('p', program_id, 'f', f, 't', t)), '[]'::jsonb)
    into v_ranges
    from (select program_id, min(order_day) as f, max(order_day) as t
            from released where program_id is not null and order_day is not null
           group by program_id) g;

  -- A rule can be company-wide, so the orders it held may belong to several
  -- programs; each gets its own accrual over its own dates.
  for r in select e from jsonb_array_elements(v_ranges) e loop
    perform public.affiliate_accrue_commissions(
      (r->>'p')::uuid, (r->>'f')::date, (r->>'t')::date);
  end loop;

  -- An "approved before this rule" flag loses its reason too: the key would
  -- null the id and leave the value and the timestamp claiming a rule that is
  -- gone.
  update public.affiliate_attributions a
     set blocked_rule_id = null,
         blocked_value   = null,
         blocked_at      = null,
         updated_at      = now()
   where a.company_entity_id = old.company_entity_id
     and a.blocked_rule_id = old.id
     and a.basis <> 'blocked_source';

  return old;
end;
$$;

comment on function public.affiliate_payout_block_release_on_delete() is
  'Before a payout block rule is deleted, gives every order it blocked its basis and its commissionable base back, and clears the reason from the orders it only flagged. Without it the basis shape check (blocked_source must name a rule) would make a rule that has blocked anything undeletable.';

revoke execute on function public.affiliate_payout_block_release_on_delete() from public, anon, authenticated;

drop trigger if exists affiliate_payout_blocks_release_before_delete on public.affiliate_payout_blocks;
create trigger affiliate_payout_blocks_release_before_delete
  before delete on public.affiliate_payout_blocks
  for each row execute function public.affiliate_payout_block_release_on_delete();

-- ── 4. The pass ─────────────────────────────────────────────────────────────

create or replace function public.affiliate_apply_payout_blocks(
  p_program uuid,
  p_from date,
  p_to date
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prog      public.affiliate_programs;
  v_company   uuid;
  v_run       uuid := gen_random_uuid();
  v_rules     integer := 0;
  v_blocked   integer := 0;
  v_released  integer := 0;
  v_paid      integer := 0;
  v_unflagged integer := 0;
begin
  if p_program is null or p_from is null or p_to is null then
    raise exception 'affiliate_apply_payout_blocks: program and date range are required';
  end if;
  if p_to < p_from then
    raise exception 'affiliate_apply_payout_blocks: p_to is before p_from';
  end if;
  if (p_to - p_from) > 400 then
    raise exception 'affiliate_apply_payout_blocks: range is % days; apply at most 400 at a time',
      (p_to - p_from);
  end if;

  select * into v_prog from public.affiliate_programs where id = p_program;
  if not found then
    raise exception 'affiliate_apply_payout_blocks: no such program';
  end if;
  v_company := v_prog.company_entity_id;

  -- A DEFINER function that takes an id re-checks the caller itself. The
  -- nightly run calls it with the service role; everybody else is held to
  -- their own active company and the program-money gate.
  if coalesce(auth.role()::text, '') <> 'service_role'
     and (v_company is distinct from public.active_company_id()
          or not public.can_manage_affiliate_programs()) then
    raise exception 'affiliate_apply_payout_blocks: not permitted for this company'
      using errcode = '42501';
  end if;

  -- The same lock accrual, payout build and approval take: this pass moves the
  -- base an accrual reads, so the two must not interleave.
  perform public.affiliate_lock_program_money(p_program);

  select count(*) into v_rules
    from public.affiliate_payout_blocks r
   where r.company_entity_id = v_company
     and r.active
     and (r.program_id is null or r.program_id = p_program);

  -- ONE STATEMENT. The match set is derived once and the four updates hang off
  -- it as data-modifying CTEs: they share one snapshot, and their conditions
  -- are disjoint by construction (matched-and-paid, matched-and-unpaid,
  -- blocked-and-unmatched, flagged-and-unmatched), so no row is written twice
  -- and the order the planner runs them in cannot matter. A temporary table
  -- would do the same job and bring a cached plan over a dropped relation with
  -- it on the second call in a session.
  with cand as (
    select a.id, a.basis, a.order_day, a.shop_domain, a.order_id,
           lower(btrim(coalesce(o.source_name, ''))) as source_name,
           lower(btrim(coalesce(m.display_name, ''))) as channel_name,
           ao.evidence
      from public.affiliate_attributions a
      join public.shopify_orders o
        on o.company_entity_id = a.company_entity_id
       and o.shop_domain = a.shop_domain
       and o.order_id = a.order_id
      left join public.shopify_channel_map m
        on m.company_entity_id = a.company_entity_id
       and m.source_name = o.source_name
      left join public.shopify_connections sc
        on sc.company_entity_id = a.company_entity_id
       and lower(sc.shop_domain) = lower(a.shop_domain)
      left join public.shopify_attribution_orders ao
        on ao.connection_id = sc.id
       and ao.order_id = a.order_id
     where a.company_entity_id = v_company
       and a.program_id = p_program
       and a.order_day between p_from and p_to
       and a.affiliate_id is not null
       -- Only an order that pays, or one this pass itself stopped paying. A
       -- cancelled, refused or held order has no money to take away.
       and a.basis in ('single_affiliate_code','first_affiliate_code',
                       'affiliate_link_visit','blocked_source')
  ),
  -- Every visit Shopify recorded, deduplicated: firstVisit and lastVisit are
  -- also in `moments`, and the same visit counted twice would make "the last
  -- visit" ambiguous.
  visits as (
    select distinct on (c.id, j.x->>'id')
           c.id, c.order_day,
           (j.x->>'occurredAt')::timestamptz as visit_at,
           j.x->>'id' as visit_id,
           lower(btrim(coalesce(j.x->>'referrerUrl', ''))) as referrer,
           lower(btrim(coalesce(j.x->>'source', '')))      as src,
           lower(btrim(coalesce(j.x->>'landingPage', ''))) as landing,
           lower(btrim(coalesce(j.x->'utmParameters'->>'source', ''))) as utm_src
      from cand c
      cross join lateral (
        select jsonb_array_elements(
                 coalesce(c.evidence->'order'->'customerJourneySummary'->'moments'->'nodes',
                          '[]'::jsonb)) as x
        union all select c.evidence->'order'->'customerJourneySummary'->'firstVisit'
        union all select c.evidence->'order'->'customerJourneySummary'->'lastVisit'
      ) j(x)
     where j.x is not null
       and coalesce(j.x->>'__typename', 'CustomerVisit') = 'CustomerVisit'
       and (j.x->>'occurredAt') is not null
  ),
  ranked as (
    select v.*,
           row_number() over (partition by v.id order by v.visit_at desc, v.visit_id desc) = 1 as is_last
      from visits v
  ),
  -- What a rule can be compared against, one row per fact. A host is taken
  -- from a URL; Shopify's `source` is sometimes a name ("Instagram") and
  -- sometimes a URL ("https://capitaloneshopping.com/"), so it offers both.
  facts as (
    select c.id, c.order_day, 'channel'::text as kind, x.v, true as is_last
      from cand c
      cross join lateral (values (c.source_name), (c.channel_name)) x(v)
     where nullif(x.v, '') is not null
    union all
    select r.id, r.order_day, 'referrer_host',
           split_part(regexp_replace(r.referrer, '^[a-z0-9+.-]+://', ''), '/', 1), r.is_last
      from ranked r where nullif(r.referrer, '') is not null
    union all
    select r.id, r.order_day, 'journey_source', r.src, r.is_last
      from ranked r where nullif(r.src, '') is not null
    union all
    select r.id, r.order_day, 'journey_source',
           split_part(regexp_replace(r.src, '^[a-z0-9+.-]+://', ''), '/', 1), r.is_last
      from ranked r where r.src like '%://%'
    union all
    select r.id, r.order_day, 'utm_source', r.utm_src, r.is_last
      from ranked r where nullif(r.utm_src, '') is not null
    union all
    select r.id, r.order_day, 'landing_param', r.landing, r.is_last
      from ranked r where nullif(r.landing, '') is not null
  ),
  hits as (
    select f.id, r.id as rule_id, f.v,
           row_number() over (
             partition by f.id
             order by case r.kind when 'channel' then 0 else 1 end, r.created_at, r.id) as rn
      from facts f
      join public.affiliate_payout_blocks r
        on r.company_entity_id = v_company
       and r.active
       and (r.program_id is null or r.program_id = p_program)
       and r.kind = f.kind
       -- Last click decides unless the rule asks for any touch. A channel is
       -- a property of the order, so its one fact is always "last".
       and (r.touch = 'any' or f.is_last)
       and (r.effective_from is null or f.order_day >= r.effective_from)
       and case r.match_mode
             when 'exact'    then f.v = lower(btrim(r.pattern))
             -- A host suffix covers the subdomains of the same site
             -- (l.instagram.com for instagram.com) and nothing else: a plain
             -- LIKE '%pattern' would also match "notcoupon.com" for
             -- "coupon.com".
             when 'suffix'   then f.v = lower(btrim(r.pattern))
                               or f.v like ('%.' || lower(btrim(r.pattern)))
             when 'contains' then position(lower(btrim(r.pattern)) in f.v) > 0
           end
  ),
  -- One matching rule per order -- the one a person is shown as the reason.
  -- Ordered above so the answer is stable rather than whichever row the
  -- planner reached first.
  matched as (
    select h.id as attribution_id, h.rule_id, left(h.v, 200) as matched_value
      from hits h where h.rn = 1
  ),
  -- An order whose commission a person with money authority has already
  -- APPROVED keeps its basis and its money: committed money is never taken
  -- back out of a rep's next payout (Blake 2026-12-13). It carries the rule
  -- so Studio can say so, and it is counted here rather than hidden.
  --
  -- A DRAFT payout is not money (review cycle 1, P1). It is a proposal nobody
  -- has signed, so a draft-held order blocks like any other, the reversal is
  -- appended, and affiliate_approve_payout then refuses that stale draft --
  -- "void it and build again" -- exactly as it already does for a refund that
  -- lands after a draft was built. Voiding frees its items for the rebuild.
  settled as (
    select x.attribution_id, x.rule_id, x.matched_value
      from matched x
     where exists (
       select 1
         from public.affiliate_commission_ledger l
         join public.affiliate_payout_items pi on pi.ledger_entry_id = l.id
         join public.affiliate_payouts po on po.id = pi.payout_id
          and po.status in ('approved', 'exported', 'marked_paid')
        where l.company_entity_id = v_company
          and l.attribution_id = x.attribution_id)
  ),
  flagged as (
    update public.affiliate_attributions a
       set blocked_rule_id = s.rule_id,
           blocked_value   = s.matched_value,
           blocked_at      = coalesce(a.blocked_at, now()),
           updated_at      = now()
      from settled s
     where a.id = s.attribution_id
       and a.basis <> 'blocked_source'
       and (a.blocked_rule_id is distinct from s.rule_id
            or a.blocked_value is distinct from s.matched_value)
    returning 1
  ),
  -- Everything else that matched stops paying: base zero, the rep still named,
  -- the previous basis kept so switching the rule off restores exactly what it
  -- was. The negative delta is appended by the accrual that follows.
  blocked as (
    update public.affiliate_attributions a
       set basis                = 'blocked_source',
           blocked_prior_basis  = coalesce(a.blocked_prior_basis, a.basis),
           blocked_rule_id      = x.rule_id,
           blocked_value        = x.matched_value,
           blocked_at           = coalesce(a.blocked_at, now()),
           commissionable_cents = 0,
           run_id               = v_run,
           updated_at           = now()
      from matched x
     where a.id = x.attribution_id
       and a.basis <> 'blocked_source'
       and not exists (select 1 from settled s where s.attribution_id = a.id)
    returning 1
  ),
  -- A rule switched off, deleted or re-dated gives the credit back, to the
  -- basis the order actually had. The base is recomputed from the stored
  -- subtotal and refunds -- an earning basis always has both -- and the next
  -- accrual appends the positive delta, subject to the program's and the
  -- rep's own rules as usual.
  released as (
    update public.affiliate_attributions a
       set basis                = coalesce(a.blocked_prior_basis,
                                    case when a.credit_source = 'link_visit' then 'affiliate_link_visit'
                                         when a.codes_on_order = 1 then 'single_affiliate_code'
                                         else 'first_affiliate_code' end),
           commissionable_cents = case
             when a.gross_subtotal_cents is null or a.refunded_subtotal_cents is null then 0::bigint
             else greatest(a.gross_subtotal_cents - a.refunded_subtotal_cents, 0) end,
           blocked_prior_basis  = null,
           blocked_rule_id      = null,
           blocked_value        = null,
           blocked_at           = null,
           run_id               = v_run,
           updated_at           = now()
     where a.company_entity_id = v_company
       and a.program_id = p_program
       and a.order_day between p_from and p_to
       and a.basis = 'blocked_source'
       and not exists (select 1 from matched x where x.attribution_id = a.id)
    returning 1
  ),
  -- And an "approved before this rule" flag whose rule is gone stops claiming one.
  cleared as (
    update public.affiliate_attributions a
       set blocked_rule_id = null,
           blocked_value   = null,
           blocked_at      = null,
           updated_at      = now()
     where a.company_entity_id = v_company
       and a.program_id = p_program
       and a.order_day between p_from and p_to
       and a.basis <> 'blocked_source'
       and a.blocked_rule_id is not null
       and not exists (select 1 from matched x where x.attribution_id = a.id)
    returning 1
  )
  select (select count(*) from blocked), (select count(*) from released),
         (select count(*) from flagged), (select count(*) from cleared)
    into v_blocked, v_released, v_paid, v_unflagged;

  return jsonb_build_object(
    'run_id', v_run,
    'program_id', p_program,
    'from', p_from, 'to', p_to,
    'rules_active', v_rules,
    'orders_blocked', v_blocked,
    'orders_released', v_released,
    'orders_paid_before_rule', v_paid,
    'flags_cleared', v_unflagged
  );
end;
$$;

comment on function public.affiliate_apply_payout_blocks(uuid, date, date) is
  'Apply a workspace''s payout block rules to one program''s attributed orders in a date range. A matched order becomes basis blocked_source with a base of zero, so accrual reverses what it accrued and the per-rep performance views stop counting it; a matched order whose commission is already in an approved, exported or paid payout keeps both and is only flagged -- a DRAFT payout is a proposal, not money, and blocks like any other order. Re-derived from the current rules on every call, so switching a rule off restores the credit of any order still in range. Called by the nightly commissions run between resolve and accrual.';
revoke execute on function public.affiliate_apply_payout_blocks(uuid, date, date) from public, anon;
grant execute on function public.affiliate_apply_payout_blocks(uuid, date, date) to authenticated, service_role;

-- ── 5. What a person chooses from ───────────────────────────────────────────
--
-- The sources actually seen on attributed orders, with what they are worth,
-- so nobody has to know a domain to ban it. SECURITY INVOKER: every table it
-- reads has RLS, so the view answers for the caller's own workspace.

create or replace view public.affiliate_payout_block_candidates_v
  with (security_invoker = true) as
with cand as (
  select a.company_entity_id, a.program_id, a.id, a.affiliate_id, a.order_day,
         a.basis, a.blocked_rule_id,
         coalesce(a.commissionable_cents, 0) as base_cents,
         lower(btrim(coalesce(o.source_name, ''))) as source_name,
         lower(btrim(coalesce(m.display_name, ''))) as channel_name,
         ao.evidence
    from public.affiliate_attributions a
    join public.shopify_orders o
      on o.company_entity_id = a.company_entity_id
     and o.shop_domain = a.shop_domain
     and o.order_id = a.order_id
    left join public.shopify_channel_map m
      on m.company_entity_id = a.company_entity_id
     and m.source_name = o.source_name
    left join public.shopify_connections sc
      on sc.company_entity_id = a.company_entity_id
     and lower(sc.shop_domain) = lower(a.shop_domain)
    left join public.shopify_attribution_orders ao
      on ao.connection_id = sc.id
     and ao.order_id = a.order_id
   where a.affiliate_id is not null
     and a.basis in ('single_affiliate_code','first_affiliate_code',
                     'affiliate_link_visit','blocked_source')
),
last_visit as (
  select distinct on (c.id)
         c.id, c.company_entity_id, c.program_id, c.order_day, c.base_cents, c.basis,
         lower(btrim(coalesce(j.x->>'referrerUrl', ''))) as referrer,
         lower(btrim(coalesce(j.x->>'source', '')))      as src,
         lower(btrim(coalesce(j.x->'utmParameters'->>'source', ''))) as utm_src
    from cand c
    cross join lateral (
      select jsonb_array_elements(
               coalesce(c.evidence->'order'->'customerJourneySummary'->'moments'->'nodes',
                        '[]'::jsonb)) as x
      union all select c.evidence->'order'->'customerJourneySummary'->'firstVisit'
      union all select c.evidence->'order'->'customerJourneySummary'->'lastVisit'
    ) j(x)
   where j.x is not null
     and coalesce(j.x->>'__typename', 'CustomerVisit') = 'CustomerVisit'
     and (j.x->>'occurredAt') is not null
   order by c.id, (j.x->>'occurredAt')::timestamptz desc, j.x->>'id' desc
),
facts as (
  select c.company_entity_id, c.program_id, c.id, c.order_day, c.base_cents, c.basis,
         'channel'::text as kind,
         coalesce(nullif(c.channel_name, ''), c.source_name) as value
    from cand c
   where nullif(coalesce(nullif(c.channel_name, ''), c.source_name), '') is not null
  union all
  select l.company_entity_id, l.program_id, l.id, l.order_day, l.base_cents, l.basis,
         'referrer_host',
         split_part(regexp_replace(l.referrer, '^[a-z0-9+.-]+://', ''), '/', 1)
    from last_visit l where nullif(l.referrer, '') is not null
  union all
  select l.company_entity_id, l.program_id, l.id, l.order_day, l.base_cents, l.basis,
         'journey_source', l.src
    from last_visit l where nullif(l.src, '') is not null
  union all
  select l.company_entity_id, l.program_id, l.id, l.order_day, l.base_cents, l.basis,
         'utm_source', l.utm_src
    from last_visit l where nullif(l.utm_src, '') is not null
)
select
  f.company_entity_id,
  f.program_id,
  f.kind,
  f.value,
  count(distinct f.id)                                              as orders,
  count(distinct f.id) filter (where f.basis = 'blocked_source')    as orders_blocked,
  min(f.order_day)                                                  as first_order_day,
  max(f.order_day)                                                  as last_order_day,
  sum(f.base_cents) filter (where f.basis <> 'blocked_source')      as base_cents,
  exists (
    select 1 from public.affiliate_payout_blocks r
     where r.company_entity_id = f.company_entity_id
       and (r.program_id is null or r.program_id = f.program_id)
       and r.kind = f.kind
       and r.active
       and case r.match_mode
             when 'exact'    then f.value = lower(btrim(r.pattern))
             when 'suffix'   then f.value = lower(btrim(r.pattern))
                               or f.value like ('%.' || lower(btrim(r.pattern)))
             when 'contains' then position(lower(btrim(r.pattern)) in f.value) > 0
           end)                                                     as blocked
from facts f
group by 1,2,3,4;

comment on view public.affiliate_payout_block_candidates_v is
  'Every channel, referring host, journey source and utm source seen on this workspace''s attributed affiliate orders, with how many orders and how much commissionable base sit behind it and whether a payout block rule already covers it. The journey facts read the order''s LAST visit, which is what the rules judge by default. Built so a person can ban a source without knowing its domain.';
revoke all on public.affiliate_payout_block_candidates_v from anon;
grant select on public.affiliate_payout_block_candidates_v to authenticated, service_role;

-- What each rule has actually held back, per rule, so the page states a
-- measured number rather than a count of whatever happened to be loaded.
-- `commission_reversed_cents` is the money taken back: a blocked order's
-- ledger nets to zero, and the magnitude of its reversing deltas is what the
-- rule cost the rep.
create or replace view public.affiliate_payout_block_effect_v
  with (security_invoker = true) as
select
  a.company_entity_id,
  a.blocked_rule_id                                                      as rule_id,
  count(*) filter (where a.basis = 'blocked_source')                      as orders_held,
  count(*) filter (where a.basis <> 'blocked_source')                     as orders_paid_before_rule,
  count(distinct a.affiliate_id)                                          as affiliates,
  coalesce(sum(a.gross_subtotal_cents - coalesce(a.refunded_subtotal_cents, 0))
             filter (where a.basis = 'blocked_source'), 0)                as revenue_not_credited_cents,
  coalesce(-sum(l.reversed), 0)                                           as commission_reversed_cents,
  min(a.order_day)                                                        as first_order_day,
  max(a.order_day)                                                        as last_order_day
from public.affiliate_attributions a
left join lateral (
  select sum(e.amount_cents) as reversed
    from public.affiliate_commission_ledger e
   where e.company_entity_id = a.company_entity_id
     and e.attribution_id = a.id
     and e.kind = 'refund_adjustment'
) l on true
where a.blocked_rule_id is not null
group by 1, 2;

comment on view public.affiliate_payout_block_effect_v is
  'Per payout block rule: the orders it holds, the orders it matched whose commission was already approved for payout (never clawed back), the merchandise revenue no longer credited to a rep, and the commission the reversal took back.';
revoke all on public.affiliate_payout_block_effect_v from anon;
grant select on public.affiliate_payout_block_effect_v to authenticated, service_role;

select public.attach_stamp_company_entity_id_triggers();
