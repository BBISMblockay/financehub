-- Same selected task and approver scope as set_task_stage, different field.
-- Values are the four choices in v2/tasks.html; no assignment or stage change.
insert into public.silo_action_capabilities
  (capability, noun, authority, target_table, proof_kind, needs_connection, record_write)
values (
  'set_task_priority', 'task priority', 'task_edit', 'launch_tasks', 'none', false,
  jsonb_build_object(
    'ask', 'Set priority to',
    'column', 'priority',
    'find_by', 'task_title',
    'names', jsonb_build_array('task priority'),
    'options', jsonb_build_array(
      jsonb_build_object('value', 'low', 'label', 'Low'),
      jsonb_build_object('value', 'normal', 'label', 'Normal'),
      jsonb_build_object('value', 'high', 'label', 'High'),
      jsonb_build_object('value', 'critical', 'label', 'Critical')
    )
  )
)
on conflict (capability) do update
  set noun=excluded.noun, authority=excluded.authority, target_table=excluded.target_table,
      proof_kind=excluded.proof_kind, needs_connection=excluded.needs_connection, record_write=excluded.record_write;
