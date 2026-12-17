-- 20261217223500: which code an affiliate's links use (is_link_code, else the
-- most recently added live code) and pausing ONE code (paused_at). Rewrites
-- affiliate_portal_feed and affiliate_portal_statement from their LIVE
-- definitions, so it is re-runnable and refuses to guess if either has moved.
\ir ../migrations/20261217223500_affiliate_code_link_and_pause.sql
