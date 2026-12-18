-- ── Which code the links use, and a code paused on its own (20261217223500) ──
-- The two columns, the one-link-code-per-affiliate index, the trigger that
-- keeps it to one, and the portal feed actually picking by the new rule --
-- the last is the whole point: the columns alone would change nothing.
-- Reads catalogs only.
select
  case
    when to_regclass('public.affiliate_codes') is null
      then 'MISSING: affiliate_codes'
    when not exists (select 1 from pg_attribute
                      where attrelid = to_regclass('public.affiliate_codes')
                        and attname in ('is_link_code', 'paused_at') and not attisdropped
                      group by attrelid having count(*) = 2)
      then 'MISSING: affiliate_codes.is_link_code / paused_at (20261217223500 not applied)'
    when not exists (select 1 from pg_index i
                      where i.indrelid = to_regclass('public.affiliate_codes')
                        and i.indisunique and i.indpred is not null
                        and i.indexrelid::regclass::text like '%affiliate_codes_link_code_idx%')
      then 'BROKEN: no unique index on the named link code -- two codes could claim one rep''s links'
    when not exists (select 1 from pg_trigger
                      where tgrelid = to_regclass('public.affiliate_codes')
                        and tgname = 'affiliate_codes_one_link_code_trg' and not tgisinternal)
      then 'BROKEN: affiliate_codes_one_link_code_trg is missing -- naming a link code would not clear the last one'
    when to_regprocedure('public.affiliate_portal_feed(text)') is null
      then 'MISSING: affiliate_portal_feed'
    when position('order by c.is_link_code desc, c.created_at desc, c.code'
                  in pg_get_functiondef(to_regprocedure('public.affiliate_portal_feed(text)'))) = 0
      then 'BROKEN: the portal feed still picks a code by its start date, so a replacement code loses to the one it replaced'
    when position('c.paused_at is null'
                  in pg_get_functiondef(to_regprocedure('public.affiliate_portal_feed(text)'))) = 0
      then 'BROKEN: the portal feed still offers a code paused on its own'
    else 'ok'
  end as affiliate_code_link_and_pause;
