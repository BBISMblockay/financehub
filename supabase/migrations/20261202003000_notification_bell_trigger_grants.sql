-- Notification bell: revoke EXECUTE on the four trigger functions.
--
-- 20261201230000 created tg_notify_payment_request / _launch_task /
-- _comp_request / _on_deck as SECURITY DEFINER -- deliberately, so a bell row
-- is written with the writer's privileges and never fails the business write
-- behind it -- and did not revoke EXECUTE. Supabase's default privileges on
-- `public` then granted EXECUTE on all four to `anon` AND `authenticated`,
-- which is exactly the default the "Definer functions reachable by anon"
-- check in verify_v2_schema.sql exists to catch. It went red on `main` the
-- same evening (run 46771473772).
--
-- What was actually exposed: calling a trigger function outside a trigger
-- raises "trigger functions can only be called as triggers" before any body
-- runs, so no caller could reach silo_notify() through them. The grant is
-- still wrong, and the allowlist in that check is for functions that must stay
-- callable; these must not, so the fix is the revoke rather than four more
-- allowlist entries.
--
-- Safe for the live triggers: Postgres checks EXECUTE on a trigger function
-- when CREATE TRIGGER runs, not each time the trigger fires, and the four
-- zz_notify_* triggers already exist. `create or replace function` keeps
-- existing grants, so re-running 20261201230000 after this does NOT put them
-- back.

revoke execute on function public.tg_notify_payment_request() from public, anon, authenticated;
revoke execute on function public.tg_notify_launch_task()     from public, anon, authenticated;
revoke execute on function public.tg_notify_comp_request()    from public, anon, authenticated;
revoke execute on function public.tg_notify_on_deck()         from public, anon, authenticated;
