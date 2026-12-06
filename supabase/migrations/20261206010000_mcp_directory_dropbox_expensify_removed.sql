-- Two more vendors will not let SILO sign in, measured by attempting it.
--
-- Blake, after the logos went live and he pressed around the directory:
-- "Logos look better still some alla nkt letting us in". So every pressable
-- row was put through the REAL sign-in path again -- mcp-oauth-lib's own
-- discover() and resolveClient(), the same code a press runs -- and then the
-- authorize URL each one produced was followed to see what the person would
-- actually land on. 23 of the 25 reach a login or a consent screen, one of
-- which greets SILO by name. Two refuse, and each said so in its own words:
--
--   Dropbox     POST /oauth2/register -> 403
--               {"error":"registration_not_supported","error_description":
--                "Dynamic client registration is not supported. Only
--                pre-registered MCP trusted partners are allowed."}
--               Served by Dropbox's own envoy with a Dropbox trace id, and
--               re-checked with curl: a verdict, not a blocked probe. It was
--               one of the five left UNCLASSIFIED on 2026-12-05 because the
--               probe itself was being blocked; now it has answered.
--
--   Expensify   POST /oauth/register -> 200, ECHOING SILO's redirect back,
--               then GET /oauth/authorize for that very client -> 400
--               {"error":"invalid_request","error_description":
--                "redirect_uri host is not permitted"}
--               The Canva shape exactly: registering is not permission, and
--               only the authorize endpoint's answer counts. Also previously
--               unclassified.
--
-- Both need SILO approved as a partner at the vendor -- the developer-
-- application path this project does not take -- so a tile for either can
-- only ever open a refusal. Blake's rule for that case is REMOVE, not dim
-- ("Remove incompatibility ones", 2026-12-05): active = false takes the row
-- out of silo_mcp_catalog_v, which is all the page reads, and a dimmed row
-- still reads as a vendor SILO supports.
--
-- The rows stay on file as the record of what was measured, each keeping its
-- address in prose for the day the vendor allows a hosted redirect -- the
-- two-way CHECK means a row that is not pressable can hold no server_url.

update public.silo_mcp_catalog
   set active = false,
       verified_note = case slug
         when 'dropbox' then
           'Measured 2026-12-06 through the real sign-in path: registration at '
           || 'https://www.dropbox.com/oauth2/register answers 403 '
           || '"Dynamic client registration is not supported. Only pre-registered MCP '
           || 'trusted partners are allowed." Confirmed with curl against Dropbox''s own '
           || 'host, so it is a verdict and not a blocked probe. No CIMD. Server was '
           || 'https://mcp.dropbox.com/mcp. Needs SILO approved as a Dropbox partner.'
         when 'expensify' then
           'Measured 2026-12-06 through the real sign-in path: registration at '
           || 'https://www.expensify.com/oauth/register answers 200 and ECHOES SILO''s '
           || 'redirect back, then https://www.expensify.com/oauth/authorize answers 400 '
           || '"redirect_uri host is not permitted" for the client it had just issued -- '
           || 'the Canva shape. Server was https://mcp.expensify.com/mcp. Needs SILO '
           || 'approved as an Expensify partner.'
         else verified_note end,
       verified_at = now(),
       updated_at = now()
 where slug in ('dropbox', 'expensify')
   and active;

-- A row that is not pressable holds no address a sign-in could reach: the
-- start function reads the server URL from the catalog, so leaving one there
-- is leaving a host SILO would go and talk to.
update public.silo_mcp_catalog
   set server_url = null,
       sign_in_route = 'not_available',
       updated_at = now()
 where slug in ('dropbox', 'expensify')
   and sign_in_route <> 'not_available';
