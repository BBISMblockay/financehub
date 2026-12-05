-- Out of the directory: the vendors that will not let SILO sign in.
--
-- Blake, 2026-12-05, after pressing Canva and reaching a wall: "Remove
-- incompatibility ones". This supersedes the listed-only treatment
-- 20261205110000 gave eight of them -- a dimmed row still reads as a vendor
-- SILO supports, and these are not supported, they are incompatible.
-- `active = false` takes them out of `silo_mcp_catalog_v`, which is the only
-- thing the page reads, so they are gone from the directory while the rows
-- stay on file as the record of what was measured and why.
--
-- These are LISTED-ONLY ROWS BEING RETIRED, not working tiles: every one of
-- them was already unpressable before this migration. Nobody loses a sign-in.
--
-- WHAT WAS MEASURED, and how it differs from the sweep before it. Every
-- vendor was re-probed at the AUTHORIZATION ENDPOINT -- the thing whose
-- answer is the real answer -- for whichever client SILO would actually use,
-- a dynamically registered one included. That is what the earlier sweep got
-- wrong: it stopped at a 201 from the registration endpoint.
--
--   canva      registration returns 201 AND ECHOES SILO'S REDIRECT BACK, then
--              authorize answers 400 "Invalid redirect URI." for the client it
--              had just issued. Registered with a loopback redirect instead,
--              the same call goes through to Canva's consent screen -- so its
--              self-service sign-in is for MCP clients on a person's own
--              machine, not a hosted one. 20261205110000 kept it as a working
--              tile on the strength of that 201. It was wrong.
--   aftership  the same shape: registration 201, authorize 400.
--   shipstation  "Redirect URI ... does not match allowed patterns"
--   shippo       "Redirect URI domain 'get-silo.com' is not permitted"
--   intercom     "not in the allowlist, reach out to Intercom"
--   square       "Invalid redirect URI ... domain not in allowlist"
--   richpanel    "Only approved platform redirect uris are allowed"
--   omnisend     "invalid_client_metadata: unknown application: SILO"
--   brevo        "must be a loopback address (http://127.0.0.1, ...)"
--   figma        403 with no OAuth error: registration is closed
--
-- Each needs SILO approved as a partner at that vendor, which is the
-- developer-application path this project does not take. If one ever allows a
-- hosted redirect, bringing it back is `active = true`, `sign_in_route =
-- 'discover'` and its address, which the note below keeps.
--
-- The durable half of this is not data: mcp-oauth-start now asks the
-- authorization endpoint about the client it is about to use and refuses with
-- a sentence the person can act on, so a vendor that changes its mind in
-- either direction no longer depends on anyone re-probing by hand.

update public.silo_mcp_catalog
   set active = false,
       verified_note = case slug
         when 'canva'       then 'Registration returns 201 and echoes SILO''s redirect back; authorize then answers 400 "Invalid redirect URI." for that same client. A loopback redirect goes through, so its self-service sign-in is for MCP clients on a person''s own machine. Address was https://mcp.canva.com/mcp. Probed at the authorize endpoint 2026-12-05.'
         when 'aftership'   then 'Registration returns 201; authorize then answers 400. Address was https://mcp.aftership.com/mcp, AS accounts.aftership.com. Probed at the authorize endpoint 2026-12-05.'
         when 'shipstation' then 'Keeps an allowlist of redirect addresses: "Redirect URI does not match allowed patterns" at both the client document and registration. Address was https://mcp.shipstation.com/mcp. Probed 2026-12-05.'
         when 'shippo'      then 'Registration refuses the redirect: "Redirect URI domain ''get-silo.com'' is not permitted". Address was https://mcp.shippo.com/mcp. Probed 2026-12-05.'
         when 'intercom'    then 'Registration refuses the redirect: "not in the allowlist, reach out to Intercom". Address was https://mcp.intercom.com/mcp. Probed 2026-12-05.'
         when 'square'      then 'Registration refuses the redirect: "domain not in allowlist". Address was https://mcp.squareup.com/sse. Probed 2026-12-05.'
         when 'richpanel'   then 'Registration refuses the redirect: "Only approved platform redirect uris are allowed". Address was https://mcp.richpanel.com/mcp. Probed 2026-12-05.'
         when 'omnisend'    then 'Registration refuses an unknown application: "invalid_client_metadata: unknown application: SILO". Address was https://mcp.omnisend.com/mcp. Probed 2026-12-05.'
         when 'brevo'       then 'Registration accepts only a loopback redirect (http://127.0.0.1), so a hosted application has no route at all. Address was https://mcp.brevo.com/mcp. Probed 2026-12-05.'
         when 'figma'       then 'Registration answers 403 with no OAuth error: it is closed. Address was https://mcp.figma.com/mcp. Probed 2026-12-05.'
         else verified_note
       end,
       verified_at = '2026-12-05',
       updated_at = now()
 where slug in ('canva','aftership','shipstation','shippo','intercom',
                'square','richpanel','omnisend','brevo','figma');

-- Canva and AfterShip were still pressable tiles, so they must also stop
-- carrying an address a sign-in could reach. The two-way CHECK from
-- 20261205090000 ties the route and the address together, so both move at
-- once.
update public.silo_mcp_catalog
   set sign_in_route = 'not_available',
       server_url = null,
       updated_at = now()
 where slug in ('canva', 'aftership')
   and sign_in_route <> 'not_available';
