-- Beacon launch-priority parity: expose the Launch Calendar's existing
-- bounded priority field through SILO's approved, caller-RLS record writer.
-- No advertising, publish, scheduling, notification, or approval authority.
insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, needs_connection, proof_kind, active, record_write)
values
  ('set_launch_priority', 'launch priority', 'work_record_edit', 'launch_calendar', false, 'none', true,
   jsonb_build_object(
     'ask', 'Set priority to',
     'column', 'priority',
     'find_by', 'title',
     -- These must not overlap set_launch_status ('launch', 'drop').
     'names', jsonb_build_array('launch priority', 'drop priority'),
     'options', jsonb_build_array(
       jsonb_build_object('value', 'low', 'label', 'Low'),
       jsonb_build_object('value', 'normal', 'label', 'Normal'),
       jsonb_build_object('value', 'high', 'label', 'High'),
       jsonb_build_object('value', 'critical', 'label', 'Critical'))))
on conflict (capability) do update
  set noun = excluded.noun,
      authority = excluded.authority,
      target_table = excluded.target_table,
      needs_connection = excluded.needs_connection,
      proof_kind = excluded.proof_kind,
      record_write = excluded.record_write;
