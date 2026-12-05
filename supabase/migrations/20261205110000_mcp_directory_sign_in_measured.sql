-- The directory lists only vendors SILO can actually sign in to.
--
-- Advertising a sign-in mechanism is not the same as accepting SILO. Every
-- vendor in the catalog was re-probed on 2026-12-05 with the redirect the
-- client document now carries, by attempting the real thing: the authorize
-- request for the client-document rung, and a registration for the other.
-- Eight answered that SILO's redirect is not on an allowlist they keep, in
-- their own words:
--
--   ShipStation  "Redirect URI ... does not match allowed patterns"
--   Shippo       "Redirect URI domain 'get-silo.com' is not permitted"
--   Intercom     "not in the allowlist, reach out to Intercom"
--   Square       "Invalid redirect URI ... domain not in allowlist"
--   Richpanel    "Only approved platform redirect uris are allowed"
--   Omnisend     "invalid_client_metadata: unknown application: SILO"
--   Brevo        "must be a loopback address (http://127.0.0.1, ...)"
--   Figma        403, no OAuth error at all: registration is closed
--
-- Each needs SILO approved as a partner at that vendor, which is the
-- developer-application path this project does not take. A tile that opens a
-- refusal the person cannot act on is worse than a row that says there is no
-- sign-in yet, so they move to the listed-only route alongside the vendors
-- that host no server. They are LISTED, not removed: the demand is the
-- evidence for ever asking.
--
-- The addresses are kept here rather than in the row, because the two-way
-- CHECK means a listed-only row holds none. If one of these vendors ever
-- allows get-silo.com, restoring the tile is this url plus 'discover':
--   shipstation  https://mcp.shipstation.com/mcp
--   shippo       https://mcp.shippo.com/mcp
--   intercom     https://mcp.intercom.com/mcp
--   square       https://mcp.squareup.com/sse
--   richpanel    https://mcp.richpanel.com/mcp
--   omnisend     https://mcp.omnisend.com/mcp
--   brevo        https://mcp.brevo.com/mcp
--   figma        https://mcp.figma.com/mcp
--
-- Canva is NOT here. It refuses the redirect for the client document and
-- accepts the same redirect for a registration, so it is a working tile once
-- the start function stops taking an advertised rung on faith; that fix is in
-- mcp-oauth-lib.mjs, not in data.

update public.silo_mcp_catalog
   set sign_in_route = 'not_available',
       server_url = null,
       verified_note = case slug
         when 'shipstation' then 'Keeps an allowlist of redirect addresses: "Redirect URI does not match allowed patterns" at both the client document and registration. Needs SILO approved at ShipStation. Probed 2026-12-05.'
         when 'shippo'      then 'Registration refuses the redirect: "Redirect URI domain ''get-silo.com'' is not permitted". Needs SILO approved at Shippo. Probed 2026-12-05.'
         when 'intercom'    then 'Registration refuses the redirect: "not in the allowlist, reach out to Intercom". Needs SILO approved at Intercom. Probed 2026-12-05.'
         when 'square'      then 'Registration refuses the redirect: "domain not in allowlist". Needs SILO approved at Square. Probed 2026-12-05.'
         when 'richpanel'   then 'Registration refuses the redirect: "Only approved platform redirect uris are allowed". Needs SILO approved at Richpanel. Probed 2026-12-05.'
         when 'omnisend'    then 'Registration refuses an unknown application: "invalid_client_metadata: unknown application: SILO". Needs SILO approved at Omnisend. Probed 2026-12-05.'
         when 'brevo'       then 'Registration accepts only a loopback redirect (http://127.0.0.1), so a hosted application has no route at all. Probed 2026-12-05.'
         when 'figma'       then 'Registration answers 403 with no OAuth error: it is closed. Needs SILO approved at Figma. Probed 2026-12-05.'
         else verified_note
       end,
       verified_at = '2026-12-05',
       updated_at = now()
 where slug in ('shipstation','shippo','intercom','square','richpanel','omnisend','brevo','figma');

-- Canva's row records what was measured, so the next person probing it does
-- not read the advertised mechanism and stop there.
update public.silo_mcp_catalog
   set verified_note = 'Advertises the client document and then refuses its redirect ("Invalid redirect URI."); the SAME redirect registers fine. SILO verifies the rung before sending anyone. Probed 2026-12-05.',
       verified_at = '2026-12-05',
       updated_at = now()
 where slug = 'canva';
