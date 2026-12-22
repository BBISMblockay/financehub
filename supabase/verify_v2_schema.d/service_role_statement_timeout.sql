-- ── The sync's role carries its own query budget (20261222014500) ──
-- service_role inherits PostgREST's 8s session timeout when it has no setting
-- of its own, which is a browser's budget for a server's job. Checked here
-- because nothing else would notice: the sync would simply start failing again
-- the next time the disk is slow.
--
-- The VALUE is checked, not just the key. A role reset to statement_timeout=8s
-- carries a setting of its own and would have passed a presence test while
-- being the exact fault this migration exists to fix (cycle 1 of #1913). The
-- bound is read as an interval rather than compared to the literal '60s', so a
-- later deliberate change to 90s or 120s is not a false red; what must never
-- return is a budget at or under the browser's.
with cfg as (
  select (regexp_match(array_to_string(s.setconfig, ','),
            'statement_timeout=([^,]+)'))[1] as v
    from pg_db_role_setting s
    join pg_roles r on r.oid = s.setrole
   where r.rolname = 'service_role'
)
select 'service role statement timeout' as check_name,
  case
    when (select v from cfg) is null
      then 'MISSING — run 20261222014500; the sync writes under authenticator''s 8s and fails whenever the disk is slow'
    when (select v from cfg) ~ '^[0-9]+$'
      then case when (select v::bigint from cfg) = 0
             then 'CRITICAL — service_role has NO timeout at all; one runaway sync statement can hold the instance'
           when (select v::bigint from cfg) <= 8000
             then 'CRITICAL — service_role is back on a browser''s budget (' || (select v from cfg)
                  || 'ms); the sales_by_day rebuild fails whenever the disk is slow'
           else 'ok' end
    when (select v::interval from cfg) = interval '0'
      then 'CRITICAL — service_role has NO timeout at all; one runaway sync statement can hold the instance'
    when (select v::interval from cfg) <= interval '8 seconds'
      then 'CRITICAL — service_role is back on a browser''s budget (' || (select v from cfg)
           || '); the sales_by_day rebuild fails whenever the disk is slow'
    else 'ok'
  end as status,
  (select v from cfg) as detail;
