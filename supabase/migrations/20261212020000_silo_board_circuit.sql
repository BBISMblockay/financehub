-- v4 PR 4: Today stops being a list and becomes the LOOP, with the break in it.
--
-- Blake, 2026-12-11, three times in an hour: "still too list", "its like a
-- task list versus filling the loop or closing a gap", "you still in list
-- mode". He is right. The page numbered its findings, and a numbered column
-- reads as work to get through. What the business actually is, is a loop --
-- the launch record hands to stock, stock to the promo, the promo to what is
-- owed, what is owed to the bank, the bank to what can be priced, and that
-- back to the record -- and the only thing worth seeing is WHERE IT BREAKS.
--
-- So this migration adds ONE new block kind, `link`, whose rows are the
-- hand-offs between the blocks the board already runs. The page draws the same
-- evidence blocks as nodes on a ring and draws each link's state ON THE WIRE
-- between them. Nothing about the drawing decides anything: every wire's state
-- comes from this declared query, measured on the reader's own rows, and a
-- node is only ever as bad as the worst wire touching it.
--
--   link  from_key, to_key, state   (mark extra)
--         state is one of 'flow', 'weak', 'break'; anything else is drawn as
--         an ordinary hand-off rather than invented into a fault.
--
-- Nothing is removed: the numbered evidence is still what a phone draws, still
-- what is drawn when no link block ships, and still the only thing any older
-- copy of the page knows how to draw.
--
-- GENERIC BY CONSTRUCTION. Every measurement below is the workspace's own:
-- whichever launch is nearest, its own stock snapshot, its own requests, its
-- own connected accounts, its own catalogue. No company, entity_key or id
-- appears anywhere.

-- The kind list, in every file that re-adds it. The composed rebuild replays
-- every migration in version order in ONE transaction, so an earlier file's
-- ADD CONSTRAINT runs again while this file's `link` row already exists; a
-- constraint re-added without it would fail the whole rebuild. Same class as
-- the cascade drops and the follow-up kind before it.
alter table public.silo_board_blocks drop constraint if exists silo_board_blocks_kind_check;
alter table public.silo_board_blocks
  add constraint silo_board_blocks_kind_check
  check (kind in ('lead', 'queue', 'numbers', 'bars', 'quiet',
                  --   decision  headline, tradeoff
                  --   evidence  claim                     (detail extra)
                  --   moved     label, value              (note extra)
                  --   followup  label, open_href
                  --   link      from_key, to_key, state   (mark extra)
                  'decision', 'evidence', 'moved', 'followup', 'link',
                  -- coverage: 20261212080000. Listed here because the rebuild
                  -- replays this file after that one's rows exist.
                  'coverage', 'match'));

-- A link strip has no heading: the ring is the heading.
alter table public.silo_board_blocks drop constraint if exists silo_board_blocks_title_len;
alter table public.silo_board_blocks
  add constraint silo_board_blocks_title_len
  check (kind in ('quiet', 'decision', 'followup', 'link')
         or (title is not null and length(btrim(title)) between 2 and 80));

-- The hand-offs. FOUR rows, each naming the two blocks it runs between and the
-- state measured right now.
--
-- LAUNCH-SCOPED ONLY, and that is the rule, not an accident. Blake,
-- 2026-12-12: "Keep workspace-wide AP and cash warnings out of the launch
-- verdict unless they actually affect it." Money owed across the workspace and
-- a bank feed that cannot state cash are both true and both worth reading --
-- they are still evidence blocks on this page -- but neither is a hand-off IN
-- this launch, so neither is on the ring. A check no hand-off names is not
-- drawn as a node at all.
--
-- The stock mark says what was MEASURED: a product that is not in the snapshot
-- is a product whose stock could not be VERIFIED, which is not the same claim
-- as "it cannot sell". `mark` is the words drawn on the wire, and is kept
-- short enough to sit on it -- the page truncates anything longer rather than
-- letting a sentence run across the ring.
--
-- No apostrophe appears in any sentence built here: this text is a SQL string
-- literal inside a string literal, where an apostrophe must be doubled.
insert into public.silo_board_blocks
  (block_key, company_entity_id, job_key, suite, slot, kind, title, subtitle, query)
values

('job.launch.links', null, 'job.launch', null, 15, 'link', null,
 'measured on your own rows each time the page looks',
$q$
with n as (
select * from public.silo_next_launch_v where company_entity_id = {{company}}),
p as (
select distinct lower(btrim(r.product_title)) as title
from public.launch_stock_readiness_v r
join n on n.launch_id = r.launch_id and n.company_entity_id = r.company_entity_id
where nullif(btrim(r.product_title), '') is not null),
t as (
select i.variant_sku,
max(i.product_title) filter (where i.product_title ~* '\y(free|gift|giveaway)\y') as free_title,
max(i.product_title) filter (where i.product_title !~* '\y(free|gift|giveaway)\y') as sold_title,
sum(i.total_available_quantity) as units
from public.inventory_on_hand_current_v i
where i.company_entity_id = {{company}}
and nullif(btrim(i.variant_sku), '') is not null
group by i.variant_sku),
g as (select count(*) as pairs from t
where free_title is not null and sold_title is not null and units > 0
and lower(btrim(sold_title)) in (select title from p)),
m as (
select count(*) as total, count(*) filter (where coalesce(unit_cost, 0) > 0) as priced
from public.products_master pm where pm.company_entity_id = {{company}}
and lower(btrim(pm.product_title)) in (select title from p))

select 'job.launch.ev.record' as from_key, 'job.launch.ev.stock' as to_key,
case when (select count(*) from n) = 0 then 'break'
when (select max(products) from n) = 0 then 'break' else 'flow' end as state,
case when (select count(*) from n) = 0 then 'no launch in the window'
when (select max(products) from n) = 0 then 'nothing linked to measure' else null end as mark
union all
select 'job.launch.ev.stock', 'job.launch.ev.giveaway',
case when coalesce((select max(blocked) from n), 0) > 0 then 'break' else 'flow' end,
case when coalesce((select max(missing) from n), 0) > 0
then (select max(missing) || ' of ' || max(products) || ' not matched to stock' from n)
when coalesce((select max(blocked) from n), 0) > 0
then (select max(blocked) || ' of ' || max(products) || ' show no units' from n) else null end
union all
select 'job.launch.ev.giveaway', 'job.launch.ev.cost',
case when (select pairs from g) > 0 then 'weak' else 'flow' end,
case when (select pairs from g) > 0
then (select pairs || ' of its products share a pool with a giveaway' from g)
else null end
union all
select 'job.launch.ev.cost', 'job.launch.ev.record',
case when (select total from m) = 0 then 'weak'
when (select priced from m) < (select total from m) then 'weak' else 'flow' end,
case when (select total from m) = 0 then 'its products are not in the catalogue'
when (select priced from m) < (select total from m)
then (select 'cost on ' || to_char(priced, 'FM999,999,999') || ' of '
|| to_char(total, 'FM999,999,999') || ' of its products' from m) else null end
$q$)

on conflict (block_key) do update
  set job_key = excluded.job_key,
      suite = excluded.suite,
      slot = excluded.slot,
      kind = excluded.kind,
      title = excluded.title,
      subtitle = excluded.subtitle,
      query = excluded.query,
      active = true;

comment on constraint silo_board_blocks_kind_check on public.silo_board_blocks is
  'The kinds v2/today-board.js can draw. link (from_key, to_key, state, mark) added 20261212020000.';
