-- 20261207200000: joining a program without a person in the middle. ONE
-- switch (affiliate_programs.auto_approve_applications, off by default):
-- affiliate_portal_auto_approve approves one application and returns a raw
-- 14-day signup token once for affiliate-portal to mail, refusing anything a
-- search found, anything already decided, a suppressed contact and any email
-- already holding a record in that program. Plus
-- affiliate_claim_payout_detail_asks, which claims (payout_ask_at) the active
-- reps on a PayPal-paying program who joined over three days ago with no
-- payout email, so the two-hourly run asks each of them exactly once.
\ir ../migrations/20261207200000_affiliate_join_automation.sql
