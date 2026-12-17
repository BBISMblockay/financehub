-- Which code an affiliate's links use, and pausing ONE code.
--
-- Why (Elias via Blake, 2026-12-17): a migrated rep asked for a different
-- code, an admin added the new one beside the old one, and the rep's portal
-- went on handing out the OLD code. Two things were missing.
--
-- 1. LINKS HAD NO OWNER. Every link builder took "the affiliate's code" as
--    whichever active in-window row came first, and the portal feed ordered
--    them `starts_on desc` -- the LATEST START, not the newest code. A
--    replacement entered with an earlier start date (a code the store had
--    been running for a week, adopted into SILO today) therefore lost to the
--    code it replaced, and nothing on the screen said which one links used.
--    `is_link_code` names the one the links use; with none named, the rule
--    falls back to the most recently ADDED live code, which is what a person
--    adding a replacement means.
--
-- 2. A SINGLE CODE COULD NOT BE PAUSED. Pause was per affiliate: it switched
--    every code of theirs off in Shopify. `paused_at` is this code paused on
--    its own -- it stops being offered in the portal and it is never the link
--    code, while `shopify_paused_at` goes on recording what the STORE says,
--    whichever kind of pause turned it off. Keeping the two apart is what
--    stops a later "Resume affiliate" from quietly switching a code back on
--    that somebody deliberately paused.
--
-- Retiring is unchanged and still the way to end a code for good.
-- Additive and nullable: every existing row reads as "not the named link
-- code, not paused", which is exactly today's behaviour apart from the
-- ordering fix.
--
-- Idempotent.

-- 1. The two columns.
alter table public.affiliate_codes add column if not exists is_link_code boolean not null default false;
alter table public.affiliate_codes add column if not exists paused_at timestamptz;

comment on column public.affiliate_codes.is_link_code is
  'This is the code the affiliate''s links apply. At most one per affiliate (affiliate_codes_link_code_idx); with none set, link builders take the most recently added live code. 20261217223500.';
comment on column public.affiliate_codes.paused_at is
  'When a person paused THIS code on its own: it is not offered in the portal and never the link code, and it stays out of a resume of the whole affiliate. Null = not paused on its own. Distinct from shopify_paused_at, which records what the store says. 20261217223500.';

-- 2. At most one named link code per affiliate, enforced by the database
-- rather than by whichever screen wrote last.
create unique index if not exists affiliate_codes_link_code_idx
  on public.affiliate_codes (company_entity_id, affiliate_id)
  where is_link_code;

-- 3. Naming one clears the others, so a person switches the link code with
-- one press instead of two writes that can half-fail. BEFORE, so the unique
-- index above never sees two. The inner update writes false, which takes the
-- `if` below and stops there: no recursion.
create or replace function public.affiliate_codes_one_link_code()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.is_link_code then
    -- One press at a time per affiliate. Without it two presses on two codes
    -- of one rep each hold their own row and then reach for the other's, and
    -- one dies with "deadlock detected" instead of simply losing the race.
    perform pg_advisory_xact_lock(hashtextextended(new.affiliate_id::text, 0));
    update public.affiliate_codes
       set is_link_code = false
     where company_entity_id = new.company_entity_id
       and affiliate_id = new.affiliate_id
       and id <> new.id
       and is_link_code;
  end if;
  return new;
end;
$$;

drop trigger if exists affiliate_codes_one_link_code_trg on public.affiliate_codes;
create trigger affiliate_codes_one_link_code_trg
  before insert or update of is_link_code on public.affiliate_codes
  for each row execute function public.affiliate_codes_one_link_code();

-- 4. The portal feed picks by the new rule. Rewritten from its LIVE
-- definition -- some portal functions were last changed by hand-applied SQL,
-- so the file on disk is not necessarily what is running -- changing exactly
-- two fragments and refusing to guess if either is not there exactly once.
-- `create or replace` keeps the grants (service_role only).
do $$
declare
  def text;
  old_order constant text := 'order by c.starts_on desc, c.code';
  new_order constant text := 'order by c.is_link_code desc, c.created_at desc, c.code';
  old_live  constant text := 'and c.status = ''active''';
  new_live  constant text := 'and c.status = ''active'' and c.paused_at is null';
  n int;
begin
  -- By SIGNATURE, not by name: with two overloads a name match takes one row
  -- silently, and this would report success having rewritten the other one.
  def := pg_get_functiondef(to_regprocedure('public.affiliate_portal_feed(text)'));
  if def is null then
    raise exception 'link code: affiliate_portal_feed is missing';
  end if;
  if position(new_order in def) > 0 and position(new_live in def) > 0 then
    return;   -- already on the new rule
  end if;
  n := (length(def) - length(replace(def, old_order, ''))) / length(old_order);
  if n <> 1 then
    raise exception 'link code: expected one "%" in affiliate_portal_feed, found %', old_order, n;
  end if;
  n := (length(def) - length(replace(def, old_live, ''))) / length(old_live);
  if n <> 1 then
    raise exception 'link code: expected one "%" in affiliate_portal_feed, found %', old_live, n;
  end if;
  execute replace(replace(def, old_order, new_order), old_live, new_live);
end $$;

-- 5. The rep's own statement says which of their codes is paused, so a code
-- that stopped working at checkout is explained on the page instead of just
-- going quiet. Same rewrite-from-live rule.
do $$
declare
  def text;
  old_f constant text := '''status'', c.status) order by c.starts_on desc';
  new_f constant text := '''status'', c.status, ''paused_at'', c.paused_at, ''is_link_code'', c.is_link_code) order by c.starts_on desc';
  n int;
begin
  def := pg_get_functiondef(to_regprocedure('public.affiliate_portal_statement(text)'));
  if def is null then
    raise exception 'link code: affiliate_portal_statement is missing';
  end if;
  if position(new_f in def) > 0 then
    return;   -- already carries the pause
  end if;
  n := (length(def) - length(replace(def, old_f, ''))) / length(old_f);
  if n <> 1 then
    raise exception 'link code: expected one "%" in affiliate_portal_statement, found %', old_f, n;
  end if;
  execute replace(def, old_f, new_f);
end $$;
