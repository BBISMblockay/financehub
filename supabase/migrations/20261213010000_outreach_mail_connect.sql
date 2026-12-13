-- Affiliate Studio shows the person's own mailbox and connects one in place
-- (Blake 2026-12-13: "allow them to setup in aff studio or show that they are
-- connected").
--
-- 1. A sign-in may now return to Affiliate Studio, so Connect there brings the
--    person back to the screen they pressed it on.
-- 2. What a directory vendor can do for SILO's own features is DATA on its
--    catalog row (`offers`), so Studio offers whichever vendors send email
--    without naming one in code. Gmail is the first; tagging another is an
--    update of this column.

alter table public.silo_mcp_oauth_states
  drop constraint if exists silo_mcp_oauth_states_return_page;
alter table public.silo_mcp_oauth_states
  add constraint silo_mcp_oauth_states_return_page
  check (return_page in ('silo-chat', 'integrations', 'affiliates'));

alter table public.silo_mcp_catalog
  add column if not exists offers text[] not null default '{}';

alter table public.silo_mcp_catalog
  drop constraint if exists silo_mcp_catalog_offers_known;
alter table public.silo_mcp_catalog
  add constraint silo_mcp_catalog_offers_known
  check (offers <@ array['send_email']::text[]);

comment on column public.silo_mcp_catalog.offers is
  'What this vendor can do for SILO''s own features, as data: send_email = Affiliate Studio may offer it as the mailbox outreach is sent from. 20261213010000.';

update public.silo_mcp_catalog
   set offers = array['send_email']
 where slug = 'gmail'
   and not ('send_email' = any (offers));
