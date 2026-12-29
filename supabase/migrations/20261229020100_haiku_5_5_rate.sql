-- Claude Haiku 5.5 fills tracker cells (BUILD_FILL_MODEL). Production already
-- carries this row, added by hand; a rebuilt database did not. List price for
-- prompts up to 100K tokens, 2026-12: $0.10 / $0.50 per MTok, cache read
-- $0.01, 5-minute write $0.125, 1-hour write $0.20, web search $10 per
-- thousand. Rows are immutable, so this only inserts, and only once.
insert into public.ai_provider_rates
  (model, input_micros_per_token, output_micros_per_token, cache_read_micros_per_token,
   cache_write_5m_micros_per_token, cache_write_1h_micros_per_token, web_search_micros_per_request, note)
select 'claude-haiku-5-5', 0.10, 0.50, 0.01, 0.125, 0.20, 10000, 'list price 2026-12'
where not exists (select 1 from public.ai_provider_rates where model = 'claude-haiku-5-5');
