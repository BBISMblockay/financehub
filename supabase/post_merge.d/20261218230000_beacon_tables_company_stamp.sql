-- 20261218230000: attaches the company stamp trigger to the four Beacon
-- tables created without it. Idempotent -- re-running it on a correct
-- database does nothing and proves it.
\ir ../migrations/20261218230000_beacon_tables_company_stamp.sql
