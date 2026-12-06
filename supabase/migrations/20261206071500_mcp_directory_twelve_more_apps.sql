-- Twelve more apps a brand can sign in to with one click, and Stripe becomes
-- one of them.
--
-- Blake: "Add capable connectors to library", then -- after seeing what the
-- sweep found -- only the ones a Shopify brand actually runs on. Twenty-three
-- vendors passed; the developer tools (MongoDB, Neon, Supabase, Grafana,
-- Honeycomb, LaunchDarkly, Retool, PostHog), the hiring ones (Greenhouse,
-- Workable, Culture Amp) and Mixpanel are deliberately NOT here. They work;
-- they are not what this directory is for.
--
-- HOW EACH ROW WAS MEASURED, and the only standard that counts: SILO's own
-- discover() + resolveClient() were run against the live server from this
-- container, and then the authorize URL they produced was FOLLOWED. A vendor
-- is in this migration only if a person pressing Sign in lands on that
-- vendor's own login or consent screen -- Cal.com's renders "Authorize SILO",
-- Neon's "Connect SILO to Neon". Resolving a client is not the same as being
-- let in: Canva, Expensify and Braze all register SILO happily and refuse the
-- address they just accepted (see 20261205120000 and 20261206010000).
--
-- STRIPE CHANGED ITS MIND. 20261205090000 listed it as 'not_available' with
-- "a server but no open registration". Re-probed 2026-12-06 it registers
-- dynamically and the authorize endpoint sends the person to the Stripe
-- dashboard login. So a listed-only row is not a verdict for all time either,
-- and this is the first row to come back the other way.
--
-- No new column, no new route, no page change: every one of these is a row,
-- and the directory and the sign-in read it exactly as they already do.

insert into public.silo_mcp_catalog
  (slug, name, category, server_url, sign_in_route, mark_hex, icon_file, native_provider, verified_note, verified_at, sort)
values
  -- Money and books
  ('mercury', 'Mercury', 'Money and books', 'https://mcp.mercury.com/mcp', 'discover', '5265FF', 'mercury.svg', null,
   'Client document; AS oauth2.mercury.com. Authorize followed 2026-12-06 to Mercury''s own sign-in.', '2026-12-06', 56),
  ('wise', 'Wise', 'Money and books', 'https://mcp.wise.com/mcp', 'discover', '9FE870', 'wise.svg', null,
   'Client document; AS mcp.wise.com. Authorize followed 2026-12-06 to the Wise login.', '2026-12-06', 57),
  ('mollie', 'Mollie', 'Money and books', 'https://mcp.mollie.com/mcp', 'discover', '000000', 'mollie.png', null,
   'Client document; AS mcp.mollie.com. Authorize followed 2026-12-06 to the Mollie dashboard login.', '2026-12-06', 58),
  ('avalara', 'Avalara', 'Money and books', 'https://mcp.avalara.com/avatax', 'discover', 'FF6A13', 'avalara.svg', null,
   'Registration; AS identity.avalara.com. Authorize followed 2026-12-06 to Avalara Identity.', '2026-12-06', 59),

  -- Customers and support
  ('attio', 'Attio', 'Customers and support', 'https://mcp.attio.com/mcp', 'discover', '1A1A1A', 'attio.png', null,
   'Registration; AS attio.com (OIDC). Authorize followed 2026-12-06 to the Attio sign-in.', '2026-12-06', 44),

  -- Site and data
  ('wix', 'Wix', 'Site and data', 'https://mcp.wix.com/mcp', 'discover', '0C6EFC', 'wix.svg', null,
   'Registration; AS mcp.wix.com. Authorize followed 2026-12-06 to the Wix account login.', '2026-12-06', 73),

  -- Work and files
  ('basecamp', 'Basecamp', 'Work and files', 'https://mcp.basecamp.com/mcp', 'discover', '1D2D35', 'basecamp.svg', null,
   'Client document; AS launchpad.37signals.com. Authorize followed 2026-12-06 to the Basecamp log-in.', '2026-12-06', 63),
  ('monday', 'monday.com', 'Work and files', 'https://mcp.monday.com/sse', 'discover', 'FF3D57', 'monday.png', null,
   'Client document; AS auth.monday.com. Authorize followed 2026-12-06 to monday''s own sign-in.', '2026-12-06', 64),
  ('airtable', 'Airtable', 'Work and files', 'https://mcp.airtable.com/mcp', 'discover', '18BFFF', 'airtable.svg', null,
   'Client document; AS airtable.com. Authorize followed 2026-12-06 to the Airtable login.', '2026-12-06', 65),
  ('miro', 'Miro', 'Work and files', 'https://mcp.miro.com/mcp', 'discover', '050038', 'miro.svg', null,
   'Registration; AS mcp.miro.com. Authorize followed 2026-12-06 to Miro''s own "Authorize Application" screen.', '2026-12-06', 66),
  ('calcom', 'Cal.com', 'Work and files', 'https://mcp.cal.com/mcp', 'discover', '292929', 'calcom.svg', null,
   'Client document; AS mcp.cal.com. Authorize followed 2026-12-06 to a consent screen reading "Authorize SILO".', '2026-12-06', 67)
on conflict (slug) do nothing;

-- ── Stripe comes back ───────────────────────────────────────────────────────
--
-- Updated rather than inserted, because the row already exists as the record
-- of a vendor checked and found closed. Keeping its slug keeps that history,
-- and a workspace that read the listed row sees it become pressable.
update public.silo_mcp_catalog
   set server_url = 'https://mcp.stripe.com',
       sign_in_route = 'discover',
       icon_file = 'stripe.svg',
       mark_hex = '635BFF',
       active = true,
       sort = 51,
       verified_note = 'Registration; AS access.stripe.com. Authorize followed 2026-12-06 to the Stripe dashboard login. Listed as not connectable on 2026-12-05 ("a server but no open registration") -- re-probed and it registers now.',
       verified_at = '2026-12-06',
       updated_at = now()
 where slug = 'stripe';
