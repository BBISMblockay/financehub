-- The person who raised a payment request hears in the bell that it was
-- approved. One more event in tg_notify_payment_request(); everything else in
-- the function is as 20261201230000 wrote it.
--
-- Off until a workspace has entities.meta.bill_approved_notice = 'on'.
-- It says approved and nothing about payment: approved, sent and paid are
-- three different facts.

create or replace function public.tg_notify_payment_request()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_label text;
begin
  begin
    v_label := coalesce(nullif(btrim(new.vendor_name_manual), ''),
                        nullif(btrim(new.vendor_name), ''), 'Unknown vendor')
               || coalesce(' · $' || to_char(new.amount_due, 'FM999,999,990.00'), '');

    if tg_op = 'INSERT' then
      -- A backfill or legacy import is not news; only a request raised in
      -- SILO is. Without this an import of N rows posts N notifications.
      if new.imported_at is not null or new.legacy_request_id is not null then
        return null;
      end if;
      -- A request can arrive WITH an assignee (the mail intake and the
      -- importers both set one). Telling the department it is unclaimed
      -- would be wrong, and the assignee would hear nothing at all, since
      -- the targeted event only ever fired on a later UPDATE.
      if new.assigned_to is not null then
        perform public.silo_notify(
          new.company_entity_id, 'payment_request.assigned',
          v_label || ' was assigned to you',
          '/v2/request_manager.html?request=' || new.id,
          'payment_requests', new.id, new.assigned_to, 'info', new.created_by,
          new.updated_at::text);
      else
        perform public.silo_notify(
          new.company_entity_id, 'payment_request.new',
          v_label || ' needs review',
          '/v2/request_manager.html?request=' || new.id,
          'payment_requests', new.id, null, 'info', new.created_by,
          new.updated_at::text);
      end if;

    elsif new.assigned_to is distinct from old.assigned_to and new.assigned_to is not null then
      perform public.silo_notify(
        new.company_entity_id, 'payment_request.assigned',
        v_label || ' was assigned to you',
        '/v2/request_manager.html?request=' || new.id,
        'payment_requests', new.id, new.assigned_to, 'info', auth.uid(),
        new.updated_at::text);

    elsif new.workflow_status is distinct from old.workflow_status
      and new.workflow_status = 'needs_info' then
      perform public.silo_notify(
        new.company_entity_id, 'payment_request.needs_info',
        v_label || ' needs more information from you',
        '/v2/request_manager.html?request=' || new.id,
        'payment_requests', new.id, new.created_by, 'warn', auth.uid(),
        new.updated_at::text);
    end if;

    -- Approved: tell the person who raised it. Its own test, because one save
    -- can assign a request and approve it. Never from paid: reopening a paid
    -- request lands it in 'approved' and nobody approved anything. Nobody to
    -- tell (a request raised by no one here) is silence, not a department.
    if tg_op = 'UPDATE'
      and new.workflow_status = 'approved'
      and coalesce(old.workflow_status, 'new') not in ('approved', 'paid')
      and new.created_by is not null
      and exists (select 1 from public.entities e
                   where e.id = new.company_entity_id
                     and e.meta ->> 'bill_approved_notice' = 'on') then
      perform public.silo_notify(
        new.company_entity_id, 'payment_request.approved',
        v_label || ' was approved',
        '/v2/request_manager.html?request=' || new.id,
        'payment_requests', new.id, new.created_by, 'info', auth.uid(),
        new.updated_at::text);
    end if;
  exception when others then
    null;   -- a notification must never block a payment request
  end;
  return null;
end;
$$;

revoke all on function public.tg_notify_payment_request() from public, anon, authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261229160000', 'bill_approved_notice')
on conflict (version) do nothing;
