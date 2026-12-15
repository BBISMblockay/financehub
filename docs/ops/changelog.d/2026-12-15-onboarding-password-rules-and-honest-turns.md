## 2026-12-15 — Onboarding: the password rules a signup is actually judged on, and two turns that claimed more than they did

Found by walking a real self-serve signup through production before a demo
(landing form → invite email → confirm → workspace → all seven setup steps and
all nine connect apps, Snapchat included).

- **`pages/password-policy.js` told people the wrong rule.** It said "at least
  10 characters… a long phrase works better than a short complicated one",
  while Supabase Auth also requires a lowercase letter, a capital, a number and
  a symbol. A 31-character passphrase was refused, and `explain` flattened
  every `weak_password` into "Password must be at least 10 characters" — wrong
  over a password three times that long, and impossible to act on. RULES and
  `check` now name every class, and `explain` reads the server's own
  `weak_password.reasons` so a refusal names the rule it broke. One list,
  `CLASSES`, so the line a person reads cannot disagree with the check they
  fail.
- **`v2/onboarding.html` said "Invite sent." when nobody had sent one.**
  `team_said` is written only by the panel that creates an invitation;
  pressing Continue left it unset and the fallback spoke for the person. The
  fallback is now "Done with teammates for now."
- **"Finish later" saved and redrew nothing** — same message, same chips, a
  toast gone in eight seconds, and no background poll in a workspace with
  nothing syncing. It now answers in the conversation and drops the chip that
  has nothing left to do.

- **And the refusal was invisible.** The signup form lives in a `<dialog>`, so
  the page-level `#status` it wrote to sat behind the open modal: a refused
  password read as "Create account did nothing". The dialog now carries its own
  status line, for both the page's check and the server's.

Static files only; no migration, no function. Ten mutations proved
(`password-policy`, `onboarding-pilot`); two login browser suites carried
fixture passwords the page now refuses before the server sees them, and were
raised to a password the real rules accept.
