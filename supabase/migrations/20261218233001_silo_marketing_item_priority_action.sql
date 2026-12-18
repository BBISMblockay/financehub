-- Marketing Ops parity: plan-item priority only. It does not schedule, send,
-- publish, buy ads, or modify a campaign/provider. The native editing form
-- uses the same four values (v2/marketing-ops.html, ITEM_PRIORITY). Unlike a
-- recurring rule, a card selects one explicit work item to prioritize.
insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, needs_connection, proof_kind, active, record_write)
values
  ('set_marketing_item_priority', 'marketing item priority', 'work_record_edit',
   'launch_channel_items', false, 'none', true,
   jsonb_build_object(
     'ask', 'Set priority to',
     'column', 'priority',
     'find_by', 'item_title',
     'names', jsonb_build_array('marketing item priority', 'marketing initiative priority', 'channel item priority'),
     'options', jsonb_build_array(
       jsonb_build_object('value', 'low', 'label', 'Low'),
       jsonb_build_object('value', 'normal', 'label', 'Normal'),
       jsonb_build_object('value', 'high', 'label', 'High'),
       jsonb_build_object('value', 'critical', 'label', 'Critical'))))
on conflict (capability) do update set
  noun = excluded.noun, authority = excluded.authority, target_table = excluded.target_table,
  needs_connection = excluded.needs_connection, proof_kind = excluded.proof_kind,
  record_write = excluded.record_write;
