-- Curate the click-to-connect directory for a DTC brand, and let a vendor be
-- LISTED without being connectable yet.
--
-- Blake, the first hour it was live: "our directory doesn't seem very dtc
-- friendly yet. How do we curate a bit more and allow more tools", then "Or
-- not allow but list". So two changes, both data except for one new route
-- value:
--
--   1. a third sign_in_route, 'not_available', for a vendor a DTC brand
--      expects to see and that has no hosted MCP server yet. The tile is
--      listed, says so, and cannot be pressed. Listing one is not a promise
--      and not a roadmap -- it answers "is my stack here?" truthfully, which
--      an absent tile does not;
--   2. the groups re-ordered so what a brand runs on comes first and
--      developer tools come last, seven verified DTC vendors added, Redo
--      marked as natively covered, and Typeform retired.
--
-- Every vendor added here had its own metadata read first, from this
-- container, through the same discover() the sign-in uses. What each one
-- answered is in its verified_note.
--
-- Deliberately NOT added: Triple Whale and Northbeam. Both are attribution
-- tools, and SILO's own attribution is the answer to that question --
-- Blake: "Don't highlight triple whale as we have silo attribution". A tile
-- for either would offer a second, unreconciled source of a number SILO
-- already reports, which is the one thing the native-first rule exists to
-- prevent.

-- A vendor with no server has no server URL to hold, and a marketing site in
-- that column would be a lie the page could act on.
alter table public.silo_mcp_catalog
  alter column server_url drop not null;

alter table public.silo_mcp_catalog
  drop constraint if exists silo_mcp_catalog_route_check;
alter table public.silo_mcp_catalog
  add constraint silo_mcp_catalog_route_check
  check (sign_in_route in ('discover', 'own_client', 'not_available'));

-- The two halves of that: a connectable row must carry a URL, and a row with
-- no URL must be the one route that does not use one. Without both halves a
-- null URL could reach the sign-in as a server address.
alter table public.silo_mcp_catalog
  drop constraint if exists silo_mcp_catalog_url_present;
alter table public.silo_mcp_catalog
  add constraint silo_mcp_catalog_url_present
  check ((sign_in_route = 'not_available') = (server_url is null));

comment on column public.silo_mcp_catalog.sign_in_route is
  'What the connect screen asks for: ''discover'' (nothing -- SILO identifies itself with its client document, or registers dynamically), ''own_client'' (the customer registers an app in their own account and supplies its client id), or ''not_available'' (listed so a brand can see its stack is known, with no hosted MCP server to sign in to; the tile cannot be pressed and carries no server URL). The flow re-reads the server''s live metadata regardless; this never decides what is trusted.';

-- ── Typeform is not a server ────────────────────────────────────────────────
--
-- mcp.typeform.com answers 302 to their marketing site, for every path
-- including the metadata documents: wildcard DNS, not an MCP server. It was
-- seeded on a 200 that was a redirect. Retired rather than deleted, so the
-- row remains as the record of a vendor checked and found wanting.
update public.silo_mcp_catalog
   set active = false,
       verified_note = 'No hosted server: mcp.typeform.com answers 302 to typeform.com for every path, metadata documents included. Wildcard DNS, re-probed 2026-12-05.',
       verified_at = '2026-12-05',
       updated_at = now()
 where slug = 'typeform';

-- ── Groups, in the order a brand reads them ─────────────────────────────────
--
-- Sort carries the group as well as the row, because the page groups by
-- category in the order the rows arrive. Marketing and shipping first,
-- developer tools last.
update public.silo_mcp_catalog set category = 'Marketing and messaging', sort = 12, updated_at = now() where slug = 'resend';
update public.silo_mcp_catalog set category = 'Marketing and messaging', sort = 13, updated_at = now() where slug = 'mailchimp';
update public.silo_mcp_catalog set category = 'Marketing and messaging', sort = 14, updated_at = now() where slug = 'brevo';
update public.silo_mcp_catalog set category = 'Marketing and messaging', sort = 15, updated_at = now() where slug = 'customerio';
update public.silo_mcp_catalog set category = 'Marketing and messaging', sort = 16, updated_at = now() where slug = 'loops';
update public.silo_mcp_catalog set category = 'Marketing and messaging', sort = 17, updated_at = now() where slug = 'twilio';
update public.silo_mcp_catalog set category = 'Marketing and messaging', sort = 18, updated_at = now() where slug = 'gmail';

update public.silo_mcp_catalog set category = 'Customers and support', sort = 41, updated_at = now() where slug = 'gorgias';
update public.silo_mcp_catalog set category = 'Customers and support', sort = 42, updated_at = now() where slug = 'intercom';
update public.silo_mcp_catalog set category = 'Customers and support', sort = 43, updated_at = now() where slug = 'close';

update public.silo_mcp_catalog set category = 'Money and books', sort = 50, updated_at = now() where slug = 'ramp';
update public.silo_mcp_catalog set category = 'Money and books', sort = 51, updated_at = now() where slug = 'expensify';
update public.silo_mcp_catalog set category = 'Money and books', sort = 52, updated_at = now() where slug = 'paypal';
update public.silo_mcp_catalog set category = 'Money and books', sort = 53, updated_at = now() where slug = 'square';
update public.silo_mcp_catalog set category = 'Money and books', sort = 54, updated_at = now() where slug = 'plaid';

update public.silo_mcp_catalog set category = 'Work and files', sort = 60, updated_at = now() where slug = 'notion';
update public.silo_mcp_catalog set category = 'Work and files', sort = 61, updated_at = now() where slug = 'clickup';
update public.silo_mcp_catalog set category = 'Work and files', sort = 62, updated_at = now() where slug = 'atlassian';
update public.silo_mcp_catalog set category = 'Work and files', sort = 63, updated_at = now() where slug = 'dropbox';
update public.silo_mcp_catalog set category = 'Work and files', sort = 64, updated_at = now() where slug = 'canva';
update public.silo_mcp_catalog set category = 'Work and files', sort = 65, updated_at = now() where slug = 'figma';

update public.silo_mcp_catalog set category = 'Site and data', sort = 70, updated_at = now() where slug = 'webflow';
update public.silo_mcp_catalog set category = 'Site and data', sort = 71, updated_at = now() where slug = 'amplitude';

-- Last, not gone: a brand's developer may well want these, and nobody looking
-- for Postscript should have to scroll past them to find it.
update public.silo_mcp_catalog set category = 'Developer tools', sort = 80, updated_at = now() where slug = 'linear';
update public.silo_mcp_catalog set category = 'Developer tools', sort = 81, updated_at = now() where slug = 'shortcut';
update public.silo_mcp_catalog set category = 'Developer tools', sort = 82, updated_at = now() where slug = 'sentry';
update public.silo_mcp_catalog set category = 'Developer tools', sort = 83, updated_at = now() where slug = 'vercel';
update public.silo_mcp_catalog set category = 'Developer tools', sort = 84, updated_at = now() where slug = 'netlify';

update public.silo_mcp_catalog set category = 'Anything else', sort = 90, updated_at = now() where slug = 'zapier';

-- ── The DTC rows ────────────────────────────────────────────────────────────
--
-- Idempotent on slug, so re-applying this file is a no-op rather than a
-- duplicate-key failure.
insert into public.silo_mcp_catalog
  (slug, name, category, server_url, sign_in_route, mark_hex, native_provider, verified_note, verified_at, sort)
values
  -- Marketing and messaging
  ('postscript',  'Postscript',  'Marketing and messaging', 'https://mcp.postscript.io/mcp',   'discover',      '1C1B1F', null, 'DCR; AS auth.postscript.io; PKCE S256. Probed 2026-12-05.', '2026-12-05', 10),
  ('omnisend',    'Omnisend',    'Marketing and messaging', 'https://mcp.omnisend.com/mcp',    'discover',      '1B1B3A', null, 'DCR; AS app.omnisend.com. Probed 2026-12-05.', '2026-12-05', 11),
  ('attentive',   'Attentive',   'Marketing and messaging', null,                              'not_available', 'FF6B35', null, 'No hosted server: mcp.attentive.com does not resolve. Re-checked 2026-12-05.', '2026-12-05', 19),

  -- Shipping and returns
  ('shipstation', 'ShipStation', 'Shipping and returns',    'https://mcp.shipstation.com/mcp', 'discover',      '2E5C8A', null, 'Client document AND DCR; AS mcp.shipstation.com. Probed 2026-12-05.', '2026-12-05', 20),
  ('shippo',      'Shippo',      'Shipping and returns',    'https://mcp.shippo.com/mcp',      'discover',      '17B890', null, 'DCR; AS goshippo.com. The documented mcp.goshippo.com host does not resolve; mcp.shippo.com is the live one. Probed 2026-12-05.', '2026-12-05', 21),
  ('aftership',   'AfterShip',   'Shipping and returns',    'https://mcp.aftership.com/mcp',   'discover',      '1A1A1A', null, 'DCR; AS accounts.aftership.com (Keycloak realm business). No "none" auth method, so registration must return a client secret -- SILO stores it. Probed 2026-12-05.', '2026-12-05', 22),
  ('shipbob',     'ShipBob',     'Shipping and returns',    null,                              'not_available', 'E8572A', null, 'No hosted server found 2026-12-05.', '2026-12-05', 28),
  ('loopreturns', 'Loop Returns','Shipping and returns',    null,                              'not_available', '1B4D3E', null, 'No hosted server: the MCP hostname serves their marketing site (wildcard DNS). Checked 2026-12-05.', '2026-12-05', 29),

  -- Subscriptions and loyalty
  ('skio',        'Skio',        'Subscriptions and loyalty','https://mcp.skio.com/mcp',       'discover',      '111111', null, 'DCR; AS mcp.skio.com. Probed 2026-12-05.', '2026-12-05', 30),
  ('recharge',    'Recharge',    'Subscriptions and loyalty', null,                            'not_available', '4B2E83', null, 'No hosted server found 2026-12-05.', '2026-12-05', 36),
  ('smile',       'Smile.io',    'Subscriptions and loyalty', null,                            'not_available', 'F4B95F', null, 'No hosted server found 2026-12-05.', '2026-12-05', 37),
  ('yotpo',       'Yotpo',       'Subscriptions and loyalty', null,                            'not_available', '2A2A2A', null, 'No hosted server found 2026-12-05.', '2026-12-05', 38),
  ('rebuy',       'Rebuy',       'Subscriptions and loyalty', null,                            'not_available', '0A0A0A', null, 'No hosted server found 2026-12-05.', '2026-12-05', 39),

  -- Customers and support
  ('richpanel',   'Richpanel',   'Customers and support',   'https://mcp.richpanel.com/mcp',   'discover',      '1F6FEB', null, 'DCR; AS mcp.richpanel.com. Probed 2026-12-05.', '2026-12-05', 40),

  -- Money and books
  ('stripe',      'Stripe',      'Money and books',         null,                              'not_available', '635BFF', null, 'Hosted server exists but offers neither a client document nor open registration, so SILO cannot sign in without registering a developer application -- which is out by the standing rule. Checked 2026-12-05.', '2026-12-05', 55),

  -- Natively covered: NOT a tile. Reached from its own integration row, for
  -- the actions the native sync does not cover.
  ('redo',        'Redo',        'Returns',                 'https://mcp.getredo.com/mcp',     'discover',      '111111', 'redo', 'DCR; AS mcp.getredo.com. SILO syncs Redo natively, so this is actions-only and never a directory tile. Probed 2026-12-05.', '2026-12-05', 72)
on conflict (slug) do nothing;
