-- Stop ends the work, not only the wait.
--
-- Pressing Stop on a question hid it while SILO carried on answering. The page
-- now marks the question's own progress row, and silo-chat reads the mark
-- before each model call and each group of tools. The row is already readable
-- and writable by the asker alone (20261223233000), so nothing about access
-- changes here. Re-runnable.

alter table public.silo_chat_progress add column if not exists stopped_at timestamptz;
comment on column public.silo_chat_progress.stopped_at is
  'When the asker pressed Stop. SILO ends the question at its next step.';
