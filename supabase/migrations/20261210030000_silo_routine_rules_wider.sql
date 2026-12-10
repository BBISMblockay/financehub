-- ---------------------------------------------------------------------------
-- More rules, and only the ones that can tell the truth (20261210030000)
-- ---------------------------------------------------------------------------
-- RE-ISSUED. This file first merged as 20261209233000, and another branch's
-- 20261209233000_mcp_catalog_key_header.sql merged minutes earlier and took
-- that version, so the applier logged
--   skip ... (version 20261209233000 already recorded)
-- and NOTHING in here reached production, with a GREEN auto-apply run. Same
-- class as #1619. The version below is new, and the header is rewritten so
-- git records this as an ADDED file -- a pure rename is R, and the applier
-- only ever considers --diff-filter=A, so a rename would be skipped twice.
-- Body unchanged from the reviewed one.
-- ---------------------------------------------------------------------------
-- Blake, 2026-12-09: the shipped list "doesn't tell us much of the flows. and
-- seems light compared to all available capabilities silo has", and the list
-- should also cover what Ask SILO does not have yet. Measured live before
-- writing this: 82 company-scoped tables carry a status, stage or state
-- column, and 7 of them have any action card.
--
-- Two rules bound what can be added TODAY, and both are honesty rules rather
-- than plumbing:
--
--   1. A card writes ONE DECLARED COLUMN. So a queue whose next step is an
--      RPC is not a capability yet, it is the Run kind we have not built.
--   2. A batch card writes ONE VALUE to every record it covers, so a rule may
--      only exist where the next state is unambiguous for a whole queue, and
--      the value must be TRUE of the records once written. "Mark these sent"
--      when nothing was sent is a lie a routine would tell every morning.
--
-- What those two rules REJECTED, with what each would need, so the next person
-- does not re-derive it:
--
--   redo_returns (30,500 rows here) and shopify_draft_orders (3,992) are
--     MIRRORS. redo-sync-core.mjs upserts on (company_entity_id,
--     redo_return_id) and shopify-sync-core.mjs upserts order facts, both with
--     the vendor's own fields, so a status SILO wrote is overwritten at the
--     next sync. Either the action goes to the vendor or these stay flags in a
--     brief. A card that silently reverts overnight is worse than no card.
--   card_transactions uncoded (6,054) is not a one-column write at all:
--     apply_card_coding, accept_card_coding_suggestions,
--     set_card_transaction_splits, stage_card_transaction_reclass and
--     silo_ledger_sync_card_transaction are the real path. Run kind.
--   incoming_shipment_drafts pending (78): state = 'rejected' alone leaves
--     rejected_at, rejected_by and reject_reason null, and no trigger stamps
--     them, so a one-column card would write a half-rejection. Needs a reject
--     RPC, then the Run kind.
--   affiliate_prospects (341): its RLS is
--     `can_manage_affiliate_program(program_id)`, which judges the CURRENT
--     session and cannot answer about a named person, so the clock cannot ask
--     it. A person-parameterised copy would be a second authority rule, which
--     is the one thing silo_action_authority_ok exists to prevent.
--   launch_channel_items (123) and launch_tasks: no next state that is true of
--     a whole queue. An item still 'planned' the day before go-live is late,
--     and 'drafting' would assert work that has not started.
--   journal_adjustments approved -> posted is a POSTING, through
--     quickbooks_journal_postings. Never a status write.
--
-- So this migration adds the two capabilities and three rules that pass both
-- tests, and nothing else. Idempotent, and data only: no new table, no new
-- function, no new authority.

-- ---------------------------------------------------------------------------
-- 1. Two more capabilities, both SILO's own single-column vocabularies
-- ---------------------------------------------------------------------------
-- Both use the existing `work_record_edit` authority, whose gate already
-- demands a working member of this workspace and a row that belongs to it, and
-- both tables carry an UPDATE policy of `company_entity_id = active_company_id()`
-- (read live), so an approved card can actually write -- the apply is INVOKER
-- and reports the row count, so a card nobody may write settles failed.
insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, needs_connection, proof_kind, active, record_write)
values
  -- Two values the table HAS are deliberately not offered:
  --   'live', because ad_ideas_live_names_ads CHECKs that it requires
  --     live_ad_ids, so a card offering it could only ever fail -- the fault
  --     class verify_v2_schema.d/silo_routine_rules.sql reports on; and
  --   'approved', because the database test "no card can approve money" fails
  --     any declared card that offers an approval, and that guard is never
  --     widened for convenience (CLAUDE.md). Approving an ad idea stays a
  --     press on its own page; a routine only ever needs to retire a stale one.
  ('set_ad_idea_status', 'ad idea', 'work_record_edit', 'ad_ideas', false, 'none', true,
   jsonb_build_object(
     'ask', 'Move it to',
     'column', 'status',
     'find_by', 'title',
     'names', jsonb_build_array('ad idea', 'idea', 'ad'),
     'options', jsonb_build_array(
       jsonb_build_object('value', 'idea',          'label', 'Idea'),
       jsonb_build_object('value', 'testing',       'label', 'Testing'),
       jsonb_build_object('value', 'in_production', 'label', 'In production'),
       jsonb_build_object('value', 'retired',       'label', 'Retired')))),

  -- launch_calendar has no CHECK on status; these three are the values the
  -- page itself writes, which is what makes the declaration the vocabulary.
  ('set_launch_status', 'launch', 'work_record_edit', 'launch_calendar', false, 'none', true,
   jsonb_build_object(
     'ask', 'Move it to',
     'column', 'status',
     'find_by', 'title',
     'names', jsonb_build_array('launch', 'drop'),
     'options', jsonb_build_array(
       jsonb_build_object('value', 'planned',       'label', 'Planned'),
       jsonb_build_object('value', 'assets_needed', 'label', 'Assets needed'),
       jsonb_build_object('value', 'ready',         'label', 'Ready'))))
on conflict (capability) do update
   set noun = excluded.noun,
       authority = excluded.authority,
       target_table = excluded.target_table,
       needs_connection = excluded.needs_connection,
       proof_kind = excluded.proof_kind,
       record_write = excluded.record_write;

-- ---------------------------------------------------------------------------
-- 2. Three more rules
-- ---------------------------------------------------------------------------
-- Each one's `becomes` is true of the records once written, which is the test
-- in the header. Each date read uses the WORKSPACE's day, never the database's:
-- the clock session is UTC, so current_date would fire a day early for every
-- workspace behind it.
insert into public.silo_routine_finders
  (finder_key, capability, sentence, becomes, param_label, param_default, param_min, param_max, query)
values
  -- Nobody picked it up in three months. Retiring it is housekeeping, and it
  -- is reversible by the same card.
  ('ad_ideas_stale_idea', 'set_ad_idea_status',
   'every ad idea still just an idea more than N days after it was written', 'retired',
   'days as an idea', 90, 14, 365,
   'select a.id, left(coalesce(nullif(btrim(a.title), ''''), ''ad idea''), 200) as label
      from public.ad_ideas a
     where a.company_entity_id = $1
       and a.status = ''idea''
       and a.created_at < (now() - make_interval(days => $2))
     order by a.created_at'),

  -- Still only 'planned' with the date in sight means nobody has said what it
  -- needs. 'assets_needed' is true of it, and it is what a person does.
  ('launches_planned_near_date', 'set_launch_status',
   'every launch still only planned with N days to go', 'assets_needed',
   'days before the launch date', 14, 1, 120,
   'select l.id, left(coalesce(nullif(btrim(l.title), ''''), l.product_title, ''launch''), 200) as label
      from public.launch_calendar l
     where l.company_entity_id = $1
       and l.status = ''planned''
       and l.launch_date is not null
       and l.launch_date <= ((now() at time zone public.silo_company_timezone($1))::date + make_interval(days => $2))
     order by l.launch_date'),

  -- The ETA must be PAST. Review cycle 1 of this PR caught the first version
  -- reading "with N days to go", which would have offered 'Delayed' for a
  -- container whose arrival is a week away and which may be sailing tomorrow:
  -- neither the ETA nor the Booked status says anything is late until the day
  -- it was due to arrive has gone by. A container still only BOOKED after that
  -- day never left, which is unambiguous -- and it is a different record from
  -- the shipped bookings_in_transit_past_eta, which covers the ones moving.
  ('bookings_booked_past_eta', 'set_booking_status',
   'every container still only booked N days after the day it was due to arrive', 'Delayed',
   'days past its ETA', 3, 0, 120,
   'select b.id, left(coalesce(nullif(btrim(b.booking_ref), ''''), ''booking''), 200) as label
      from public.shipment_bookings b
     where b.company_entity_id = $1
       and b.status = ''Booked''
       and b.eta is not null
       and b.eta < ((now() at time zone public.silo_company_timezone($1))::date - make_interval(days => $2))
     order by b.eta')
on conflict (finder_key) do update
   set capability = excluded.capability,
       sentence = excluded.sentence,
       becomes = excluded.becomes,
       param_label = excluded.param_label,
       param_default = excluded.param_default,
       param_min = excluded.param_min,
       param_max = excluded.param_max,
       query = excluded.query,
       active = true;
