-- STAYS LAST. 20260922170000 trims the report catalog: later migrations upsert
-- catalog rows, so this cleanup is only correct after all of them have run.
-- It was the last `\i` line in apply_all_post_merge.sql from the day it was
-- written until 2026-12-07; the all-nines version keeps it last by filename
-- order instead of by anyone remembering the rule.
--
-- Nothing may be added to post_merge.d/ with a version at or above this one.
\ir ../migrations/20260922170000_record_report_catalog_cleanup.sql
