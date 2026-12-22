-- Price Claude Sonnet 5.6 so Ask SILO can run on it (CHAT_MODEL) without
-- leaving metered workspaces unpriced. List price, 2026-12: $2 / $10 per
-- MTok, cache read $0.10, 5-minute write $2.50, 1-hour write $4.00, web
-- search $10 per thousand. Rows are immutable (trg_ai_rates_immutable), so
-- this only inserts, and only once.
insert into public.ai_provider_rates
  (model, input_micros_per_token, output_micros_per_token, cache_read_micros_per_token,
   cache_write_5m_micros_per_token, cache_write_1h_micros_per_token, web_search_micros_per_request, note)
select 'claude-sonnet-5-6', 2, 10, 0.10, 2.50, 4.00, 10000, 'list price 2026-12'
where not exists (select 1 from public.ai_provider_rates where model = 'claude-sonnet-5-6');
