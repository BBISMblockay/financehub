-- Today: follow-ups as data, and a provenance line inside each open dock.
--
-- WHY. Blake, 2026-12-11, on the page shipped by 20261211200000: "mock up from
-- artifact looks more sound than our current today page. we need it to look
-- more aligned to artifact and have the agentic-ness". Most of that gap is
-- layout and motion, which is v2/today-board.css and v2/today-board.js. Two
-- pieces of it are DATA and belong here:
--
--   1. The follow-up strip at the foot of the mockup. In the mockup those are
--      questions; a question that only navigates is a promise this page cannot
--      keep, because there is no model on it. So a follow-up is a COUNT this
--      workspace can read right now plus the page that owns the work, and
--      pressing it goes there. One block, one row per chip.
--
--   2. The line under an opened query that says where the rows come from and
--      what they are not. It is the `.src` line of the mockup dock. It lives
--      in silo_board_blocks.subtitle, which the page already reads, so no new
--      column is needed.
--
-- Nothing here is company-specific: every sentence is built from the reader's
-- own rows, and every block carries company_entity_id null so that every
-- workspace gets the same question answered from its own data.

-- A chip has no heading of its own -- the strip is the heading -- so the title
-- requirement exempts it, exactly as it does the decision and the quiet line.
--   followup  label, open_href
alter table public.silo_board_blocks drop constraint if exists silo_board_blocks_kind_check;
alter table public.silo_board_blocks
  add constraint silo_board_blocks_kind_check
  check (kind in ('lead', 'queue', 'numbers', 'bars', 'quiet',
                  --   decision  headline, tradeoff
                  --   evidence  claim                     (detail extra)
                  --   moved     label, value              (note extra)
                  --   followup  label, open_href
                  'decision', 'evidence', 'moved', 'followup', 'link',
                  -- coverage: 20261212080000. Listed here because the rebuild
                  -- replays this file after that one's rows exist.
                  'coverage', 'match'));

alter table public.silo_board_blocks drop constraint if exists silo_board_blocks_title_len;
alter table public.silo_board_blocks
  add constraint silo_board_blocks_title_len
  check (kind in ('quiet', 'decision', 'followup', 'link')
         or (title is not null and length(btrim(title)) between 2 and 80));

-- The follow-up strip. Four rows, ordered, each a live count and the page that
-- owns it. `ord` is returned so the order is the query's, not the planner's.
--
-- No apostrophe appears in any sentence this query builds: the text is a SQL
-- string literal inside a string literal, where an apostrophe has to be
-- doubled, and leaving that to a reviewer is how a block that passes the shape
-- CHECK still fails when somebody opens the board.
insert into public.silo_board_blocks
  (block_key, company_entity_id, job_key, suite, slot, kind, title, subtitle, query)
values

('job.launch.followup', null, 'job.launch', null, 95, 'followup', null, null,
$q$
select 1 as ord,
       (select count(*) from public.launch_calendar c
         where c.company_entity_id = {{company}} and c.archived_at is null
           and c.launch_date between (select public.silo_business_today()) - 7 and (select public.silo_business_today()) + 21
           and not exists (select 1 from public.launch_product_readiness r
                            where r.launch_id = c.id and r.company_entity_id = c.company_entity_id))
       || ' launches in the window with nothing linked' as label,
       '/v2/launch-calendar.html' as open_href
union all
select 2,
       (select count(*) from public.payment_requests
         where company_entity_id = {{company}}
           and coalesce(workflow_status, '') not in ('paid', 'rejected', 'cancelled')
           and due_date < (select public.silo_business_today()))
       || ' requests past their due date',
       '/v2/request_manager.html'
union all
select 3,
       (with t as (
          select i.variant_sku, i.product_title, sum(i.total_available_quantity) as units,
                 (i.product_title ~* '\y(free|gift|giveaway)\y') as is_free
            from public.inventory_on_hand_current_v i
           where i.company_entity_id = {{company}}
             and nullif(btrim(i.variant_sku), '') is not null
           group by i.variant_sku, i.product_title)
        select count(*) from (
          select t.variant_sku from t group by t.variant_sku
           having count(*) filter (where t.is_free) > 0
              and count(*) filter (where not t.is_free) > 0
              and max(t.units) > 0) g)
       || ' giveaway listings sharing a SKU with something you sell',
       '/v2/inventory.html'
union all
select 4,
       (select count(*) from public.products_master
         where company_entity_id = {{company}} and coalesce(unit_cost, 0) = 0)
       || ' products with no unit cost',
       '/v2/product-margin.html'
 order by ord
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

-- The provenance line under each opened query: what those rows are, and what
-- they are NOT, which is the half a reader cannot get from the rows. It lives
-- in subtitle, whose CHECK caps it at 80 characters -- short enough that it can
-- never become the how-it-works copy the UI rule forbids.
update public.silo_board_blocks set subtitle = 'A launch with nothing linked is a container nobody finished.'
 where block_key = 'job.launch.ev.record';
update public.silo_board_blocks set subtitle = 'Counted across every location the snapshot holds, not the web store alone.'
 where block_key = 'job.launch.ev.stock';
update public.silo_board_blocks set subtitle = 'Two listings on one SKU draw from one pool, not two.'
 where block_key = 'job.launch.ev.giveaway';
update public.silo_board_blocks set subtitle = 'Dates are this company''s own day, not the database session''s.'
 where block_key = 'job.launch.ev.ap';
update public.silo_board_blocks set subtitle = 'Pending is reported beside cash, never subtracted from it.'
 where block_key = 'job.launch.ev.cash';
update public.silo_board_blocks set subtitle = 'A number SILO cannot stand behind is not quoted here.'
 where block_key = 'job.launch.ev.cost';

select public.attach_stamp_company_entity_id_triggers();
