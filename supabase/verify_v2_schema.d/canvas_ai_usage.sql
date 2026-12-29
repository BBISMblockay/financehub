-- ── SILO canvas and proactive usage lines (20261228230000) ──
-- Without the two values, every canvas question and every investigation is
-- refused at its credit hold.
select 'Canvas AI usage' as check_name,
  case
    when not exists (select 1 from pg_constraint where conrelid = to_regclass('public.ai_credit_reservations')
                      and conname = 'ai_credit_reservations_feature_check'
                      and pg_get_constraintdef(oid) like '%silo_canvas%' and pg_get_constraintdef(oid) like '%silo_proactive%')
      or to_regprocedure('public.ai_credit_usage_feature(text, text)') is null
      then 'MISSING — run 20261228230000_canvas_ai_usage.sql'
    when not exists (select 1 from pg_constraint where conrelid = to_regclass('public.ai_credit_reservations')
                      and conname = 'ai_credit_reservations_feature_check'
                      and pg_get_constraintdef(oid) like '%on_deck%')
      then 'BROKEN — the feature check refuses On Deck''s past charges'
    when has_function_privilege('anon', 'public.silo_background_usage()', 'execute')
      or has_function_privilege('authenticated', 'public.ai_credit_usage_feature(text, text)', 'execute')
      then 'CRITICAL — a usage function is open to a role that must not call it'
    else 'ok'
  end as status;
