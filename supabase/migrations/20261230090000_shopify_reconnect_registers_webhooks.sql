-- 20261230090000: a reinstalled Shopify store goes live again at once.
--
-- Shopify removes a store's order webhooks when the app is uninstalled. SILO
-- registers them when shopify_live_state.webhooks_registered_at is empty or a
-- week old, so the stamp from before the uninstall kept a reinstalled store
-- without them for up to a week, while Integrations still said "Live".
--
-- Reconnecting now clears the stamp, and the next sync registers them again (a
-- no-op for any that survived). It is part of the write that reconnects the
-- store, so a refused import queue cannot undo it.

alter table public.shopify_live_state add column if not exists webhooks_dropped_at timestamptz;
comment on column public.shopify_live_state.webhooks_dropped_at is
  'When the store was last reconnected. A webhook registration that began before this says nothing about the subscriptions there are now. 20261230090000.';

create or replace function public.shopify_forget_order_webhooks()
returns trigger
language plpgsql security definer set search_path to 'public'
as $function$
begin
  insert into public.shopify_live_state as s (connection_id, company_entity_id, webhooks_dropped_at)
  values (new.id, new.company_entity_id, clock_timestamp())
  on conflict (connection_id) do update
    set webhooks_registered_at = null, webhooks_dropped_at = excluded.webhooks_dropped_at;
  return null;
end;
$function$;
revoke all on function public.shopify_forget_order_webhooks() from public, anon, authenticated;

-- A reconnect: a closed store opens again, or a connect stores a new token with
-- the scopes it came with (the install claim and the OAuth callback both do).
-- An hourly token renewal changes the token alone and a Re-test the scope check
-- alone, so neither counts.
drop trigger if exists shopify_connections_forget_webhooks on public.shopify_connections;
create trigger shopify_connections_forget_webhooks
  after update on public.shopify_connections
  for each row
  when ((old.is_active is not true and new.is_active is true)
     or (old.access_token is distinct from new.access_token
         and old.scopes_checked_at is distinct from new.scopes_checked_at))
  execute function public.shopify_forget_order_webhooks();

-- A sync that was already registering when the store reconnected writes its
-- stamp afterwards. The stamp is the time that registration began.
create or replace function public.shopify_refuse_stale_webhook_stamp()
returns trigger
language plpgsql set search_path to 'public'
as $function$
begin
  new.webhooks_registered_at := null;
  return new;
end;
$function$;
revoke all on function public.shopify_refuse_stale_webhook_stamp() from public, anon, authenticated;

drop trigger if exists shopify_live_state_stale_stamp on public.shopify_live_state;
create trigger shopify_live_state_stale_stamp
  before insert or update on public.shopify_live_state
  for each row
  when (new.webhooks_registered_at <= new.webhooks_dropped_at)
  execute function public.shopify_refuse_stale_webhook_stamp();

-- Stores already reconnected on a stamp from before.
update public.shopify_live_state s set webhooks_registered_at = null, webhooks_dropped_at = c.reopened_at
  from public.shopify_connections c
 where c.id = s.connection_id and c.reopened_at >= s.webhooks_registered_at;
