-- Wrong and blank numbers on SILO's built-in dashboards.
--
-- Found by running every tile of the five boards on live data (2026-12-23):
--
--   1. Open Purchase Orders never returned the two arrival columns its tiles
--      list (20261028220000 taught the view about them, not this report).
--   2. Overdue Purchase Orders counted days from the UTC date, a day too many
--      every evening in the Americas. Both now write what the shipments say in
--      words (Not shipped), not as a code (not_shipped).
--   3. The Weeks of cover tiles read a total that is blank while any product
--      type with stock has no sales. The report already returns cover over the
--      types that sell.
--   4. Two inventory tables list a units-sold column their query does not have.
--   5. Sales by Channel named a channel by its Shopify app number when no one
--      had mapped it.
--   6. Email & SMS Performance divided opens, clicks and orders by the few
--      deliveries that fell inside the window, for a message sent before it.
--
-- Report SQL that a tie-out embeds is edited in the check too, and the check's
-- fingerprint follows, so the nightly run keeps testing the deployed text.
-- Re-runnable: every step is a no-op the second time.

-- 1. ---------------------------------------------------------------------------
update public.silo_chat_saved_reports set
  queries_run = array[$q$select po_name,
       factory_name,
       status,
       order_date,
       expected_arrival_date,
       current_eta,
       upper(left(arrival_state, 1)) || replace(substr(arrival_state, 2), '_', ' ') as arrival_state,
       total_units,
       total_estimated_cost
  from v_po_header_summary
 where coalesce(status, '') not in ('Received', 'Closed', 'Cancelled')
 order by effective_arrival_date nulls last, po_name$q$],
  columns_metadata = coalesce(columns_metadata, '{}'::jsonb) || '{
    "po_name":{"label":"PO","semantic":"category","source":"authored"},
    "factory_name":{"label":"Factory","semantic":"category","source":"authored"},
    "status":{"label":"Status","semantic":"category","source":"authored"},
    "order_date":{"label":"Ordered","semantic":"date","source":"authored"},
    "expected_arrival_date":{"label":"Planned","semantic":"date","source":"authored"},
    "current_eta":{"label":"Current ETA","semantic":"date","source":"authored"},
    "arrival_state":{"label":"Shipments Say","semantic":"category","source":"authored"},
    "total_units":{"label":"Units","semantic":"count","source":"authored"},
    "total_estimated_cost":{"label":"Estimated Cost","semantic":"currency","source":"authored"}}'::jsonb
where id = '5110de50-0000-4000-a000-000000000004'
  and source = 'system' and company_entity_id is null;

-- 2, 5, 6. --------------------------------------------------------------------
do $mig$
declare
  e record;
  r record;
  old_sql text;
  new_sql text;
  old_mark text;
  new_mark text;
begin
  for e in
    select * from (values
      -- Overdue Purchase Orders
      ('c1000000-0000-4000-a000-000000000002'::uuid, array[
        array['current_date', '(select public.silo_business_today())'],
        array['       arrival_state,', $n$       upper(left(arrival_state, 1)) || replace(substr(arrival_state, 2), '_', ' ') as arrival_state,$n$]]),
      -- Sales by Channel
      ('c3000000-0000-4000-a000-000000000003'::uuid, array[
        array['select resolved_channel_name as channel',
              $n$select case when resolved_channel_name ~ '^[0-9]+$' then 'Other apps' else resolved_channel_name end as channel$n$]]),
      -- Email & SMS Performance. The mirror counts per day, not per send, so a
      -- campaign's rates are its own only when it was never sent before the
      -- window: an earlier send's late opens cannot be told apart. An automation
      -- sends every day and reads as a rate for the period, blank when most of
      -- its deliveries belong to earlier sends. No rate is ever above 100%.
      ('c3000000-0000-4000-a000-000000000008'::uuid, array[
        array[$o$select kind, coalesce(name, redo_id) as message, channel,$o$,
              $n$with first_sends as materialized (
  select redo_id as sent_id, channel as sent_channel, min(day_date) as first_sent
    from redo_marketing_daily_v where sends > 0 group by 1, 2
)
select kind, coalesce(name, redo_id) as message, channel,$n$],
        array[$o$  from redo_marketing_daily_v
 where day_date$o$,
              $n$  from redo_marketing_daily_v
  left join first_sends on sent_id = redo_id and sent_channel = channel
 where day_date$n$],
        array[$o$round(100 * sum(delivered)::numeric / nullif(sum(sends), 0), 1) as delivery_rate$o$,
              $n$case when (kind <> 'campaign' or min(first_sent) >= min(day_date)) and sum(delivered) <= sum(sends) then round(100 * sum(delivered)::numeric / nullif(sum(sends), 0), 1) end as delivery_rate$n$],
        array[$o$case when channel = 'EMAIL' then round($o$,
              $n$case when channel = 'EMAIL' and (kind <> 'campaign' or min(first_sent) >= min(day_date)) and sum(delivered) <= 2 * sum(sends) and sum(unique_opens) <= sum(delivered) then round($n$],
        array[$o$round(100 * sum(unique_clicks)::numeric / nullif(sum(delivered), 0), 1) as click_rate$o$,
              $n$case when (kind <> 'campaign' or min(first_sent) >= min(day_date)) and sum(delivered) <= 2 * sum(sends) and sum(unique_clicks) <= sum(delivered) then round(100 * sum(unique_clicks)::numeric / nullif(sum(delivered), 0), 1) end as click_rate$n$],
        array[$o$round(100 * sum(orders)::numeric / nullif(sum(delivered), 0), 2) as order_rate$o$,
              $n$case when (kind <> 'campaign' or min(first_sent) >= min(day_date)) and sum(delivered) <= 2 * sum(sends) and sum(orders) <= sum(delivered) then round(100 * sum(orders)::numeric / nullif(sum(delivered), 0), 2) end as order_rate$n$]])
    ) as v(report_id, edits)
  loop
    select * into r from public.silo_chat_saved_reports
     where id = e.report_id and source = 'system' and company_entity_id is null;
    if not found then
      raise exception 'built-in report % is missing', e.report_id;
    end if;
    old_sql := r.queries_run[1];
    new_sql := old_sql;
    for i in 1 .. array_length(e.edits, 1) loop
      if strpos(new_sql, e.edits[i][2]) > 0 then continue; end if;
      if strpos(new_sql, e.edits[i][1]) = 0 then
        raise exception '% no longer holds the text this edit replaces: %', r.title, e.edits[i][1];
      end if;
      new_sql := replace(new_sql, e.edits[i][1], e.edits[i][2]);
    end loop;
    continue when new_sql = old_sql;

    old_mark := md5(r.queries_run::text || r.parameters::text);
    update public.silo_chat_saved_reports
       set queries_run[1] = new_sql
     where id = r.id
     returning md5(queries_run::text || parameters::text) into new_mark;

    -- Only checks fingerprinted to the text just replaced: they embed it.
    if old_mark is not null then
      for i in 1 .. array_length(e.edits, 1) loop
        update public.silo_report_tieouts
           set check_sql = replace(check_sql, e.edits[i][1], e.edits[i][2])
         where report_id = r.id and strpos(check_sql, old_mark) > 0;
      end loop;
      update public.silo_report_tieouts
         set check_sql = replace(check_sql, old_mark, new_mark)
       where report_id = r.id and strpos(check_sql, old_mark) > 0;
    end if;
  end loop;
end
$mig$;

-- 3. ---------------------------------------------------------------------------
update public.dashboard_widgets w
   set title = 'Weeks of cover, types that sell',
       visual_config = jsonb_set(w.visual_config, '{y_field}', '"weeks_of_cover_measured"')
  from public.dashboards d
 where d.id = w.dashboard_id and d.source = 'system'
   and w.report_id = 'c1000000-0000-4000-a000-000000000001'
   and w.visual_type = 'kpi' and w.visual_config->>'y_field' = 'weeks_of_cover';

-- 4. ---------------------------------------------------------------------------
-- By product type (query 1) the measure is 12 complete months; by SKU (query 2)
-- it is 365 days.
update public.dashboard_widgets w
   set visual_config = jsonb_set(w.visual_config, '{columns}', (
         select jsonb_agg(case when c.name = x.wrong then to_jsonb(x.right_name) else to_jsonb(c.name) end order by c.ord)
           from jsonb_array_elements_text(w.visual_config->'columns') with ordinality c(name, ord)))
  from public.dashboards d,
       (values (1, 'units_365d', 'units_12m'), (2, 'sku_units_365d', 'units_365d')) as x(query_index, wrong, right_name)
 where d.id = w.dashboard_id and d.source = 'system'
   and w.report_id = 'c1000000-0000-4000-a000-000000000001'
   and w.query_index = x.query_index
   and w.visual_config->'columns' ? x.wrong;
