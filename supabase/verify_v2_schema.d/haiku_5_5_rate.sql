-- ── Claude Haiku 5.5 rate (20261229020100) ──
-- Without it, filling tracker cells cannot be priced.
select
  case
    when not exists (select 1 from public.ai_provider_rates where model = 'claude-haiku-5-5')
      then 'MISSING: ai_provider_rates claude-haiku-5-5 (20261229020100 not applied)'
    else 'ok'
  end as haiku_5_5_rate;
