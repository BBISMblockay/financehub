-- ── Beacon canvas tables carry the company stamp (20261218230000) ──
-- Beacon's four tables carry the company stamp trigger every company-scoped
-- table takes, and stay closed to anon. Catalog reads only: a plain reference
-- to one of these tables would resolve at PLAN time and abort the whole file
-- in the window between a merge and its apply.
with t(name) as (values
  ('public.beacon_private_trackers'),
  ('public.beacon_review_schedules'),
  ('public.beacon_review_runs'),
  ('public.beacon_catalog_po_requests'))
select case
  when to_regprocedure('public.stamp_company_entity_id()') is null
    then 'MISSING public.stamp_company_entity_id() -- the stamp trigger function itself is gone'
  when exists (select 1 from t where to_regclass(t.name) is null)
    then 'MISSING a Beacon canvas table'
  when exists (
    select 1 from t
    where not exists (
      select 1 from pg_trigger g
      where g.tgrelid = to_regclass(t.name)
        and not g.tgisinternal
        and g.tgfoid = to_regprocedure('public.stamp_company_entity_id()')
        and g.tgtype & 2 = 2   -- BEFORE
        and g.tgtype & 4 = 4   -- INSERT
        and g.tgtype & 1 = 1   -- FOR EACH ROW
        and g.tgenabled <> 'D'))
    then 'MISSING the company insert stamp on a Beacon canvas table -- run attach_stamp_company_entity_id_triggers()'
  when exists (
    select 1 from t
    where not (select c.relrowsecurity from pg_class c where c.oid = to_regclass(t.name)))
    then 'CRITICAL a Beacon canvas table has RLS off'
  when exists (
    select 1 from t
    cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE')) p(priv)
    where has_table_privilege('anon', t.name, p.priv))
    then 'CRITICAL a Beacon canvas table is reachable by anon'
  when exists (
    select 1 from t
    where (select a.attnotnull from pg_attribute a
            where a.attrelid = to_regclass(t.name) and a.attname = 'company_entity_id') is not true)
    then 'CRITICAL a Beacon canvas table allows a company-less row'
  else 'OK Beacon canvas tables stamp their company, keep RLS on and refuse anon'
end as beacon_tables_company_stamp;
