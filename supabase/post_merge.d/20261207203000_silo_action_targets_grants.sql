-- 20261207203000: SILO's own record of what a card did belongs to the server.
-- 20261207180000 granted the browser the six columns a proposal fills in and
-- left Supabase's schema default standing, so `anon` and `authenticated` held
-- table-wide INSERT and UPDATE on the card tables, `was` and `becomes` with
-- them. RLS refused every one of those writes; this takes the grants away.
--
-- Moved out of apply_all_post_merge.sql while merging #1578 into the freeze:
-- the include is the same, in the same place in the order, one file along.
\ir ../migrations/20261207203000_silo_action_targets_grants.sql
