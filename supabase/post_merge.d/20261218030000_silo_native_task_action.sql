-- 20261218030000: Beacon may propose a private native task; only the approved
-- caller inserts it, under launch_tasks RLS, at most one task per action id.
\ir ../migrations/20261218030000_silo_native_task_action.sql
