## New companies start on the canvas (`20261228233000_new_companies_start_on_the_canvas.sql`)

Adds `onboarding_chat_defaults.canvas_for_new_companies` (default true) and has the existing BEFORE INSERT stamp on
`entities` write `meta.canvas_home = 'on'` beside `meta.onboarding_chat = true`. An explicit value on the new row wins, and a
company made without the guided setup is not given the canvas.

**Changes no existing company** and grants no access: the pages read the flag to pick a first screen, and RLS still decides
what each screen shows.

**Switch off:** `update public.onboarding_chat_defaults set canvas_for_new_companies = false;` To move one company back to
the setup page, remove `canvas_home` from its `entities.meta`; its progress row is the same one either way.

**Verified by** `verify_v2_schema.d/new_companies_start_on_the_canvas.sql` and
`scripts/tests/onboarding-chat-default-database.test.mjs`.
