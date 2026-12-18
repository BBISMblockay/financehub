-- Return the company from the same caller snapshot that authorized invoicing.
-- The existing STABLE permission helper reads profiles/roles in this statement's
-- snapshot. Existing callers of the boolean permission helper are unchanged.
create or replace function public.stripe_invoice_authorized_company()
returns uuid
language sql stable security definer set search_path = ''
as $$
  select p.active_company_id
  from public.profiles p
  where p.id = auth.uid()
    and p.is_active = true
    and public.can_manage_client_invoices();
$$;

revoke all on function public.stripe_invoice_authorized_company() from public, anon;
grant execute on function public.stripe_invoice_authorized_company() to authenticated;
