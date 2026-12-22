-- ── Claude Sonnet 5.6 rate (20261222183000) ──
-- Without it, Ask SILO on CHAT_MODEL=claude-sonnet-5-6 cannot price a request.
select
  case
    when not exists (select 1 from public.ai_provider_rates where model = 'claude-sonnet-5-6')
      then 'MISSING: ai_provider_rates claude-sonnet-5-6 (20261222183000 not applied)'
    else 'ok'
  end as sonnet_5_6_rate;
