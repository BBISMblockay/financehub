-- 20261208020000: expiry gets a writer, so a dead card stops blocking the
-- same ask forever.
\ir ../migrations/20261208020000_silo_action_expire_overdue.sql
