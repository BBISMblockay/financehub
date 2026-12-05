-- Record WHICH redirect a stored OAuth client was registered with.
--
-- Found in review of #1543. Signing in again to a connection reuses the
-- client id SILO registered for it, while the issuer is unchanged -- which is
-- right, because re-registering at every sign-in piles up clients at the
-- vendor. But a dynamically registered client is registered WITH A REDIRECT,
-- and #1542 changed SILO's redirect from the function's own URL to a page on
-- get-silo.com (four vendors refuse a redirect that is not on the client id's
-- host). A client registered before that change is registered with the old
-- redirect, so reusing its id now presents one the authorization server never
-- accepted: it rejects the request BEFORE the person reaches a login, and the
-- connection cannot be signed in to again at all.
--
-- The fix needs one fact the row did not carry: the redirect that registration
-- was made with. With it, reuse is conditional on an exact match and a client
-- registered against any other redirect is simply registered again -- which
-- also means the NEXT time SILO's redirect moves, nothing has to be reasoned
-- about by hand.
--
-- Deliberately NOT in the browser's column grant. 20261205073000 revokes and
-- re-grants a named list of columns, and this is not in it, so no browser role
-- can read it: it is an implementation detail of the registration, and the
-- page has no use for it.

alter table public.silo_mcp_connections
  add column if not exists oauth_redirect_uri text;

comment on column public.silo_mcp_connections.oauth_redirect_uri is
  'The redirect_uri the stored oauth_client_id was registered with. A sign-in reuses that client id only while this matches the redirect SILO asks for today -- a dynamically registered client is bound to its redirect, so reusing one registered against an older redirect is rejected by the authorization server before the person reaches a login. Null means the registration predates this column: treated as "not the current redirect", so the client is registered again. 20261205100000.';
