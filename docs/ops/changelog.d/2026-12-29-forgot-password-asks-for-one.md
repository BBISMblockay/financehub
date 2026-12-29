## 2026-12-29 — Accounts — "Forgot password?" asks for the new password

The reset email came back to `pages/login.html`, where the link's session counted as an ordinary sign-in: the person
was let into SILO and never asked for a new password, so the old, forgotten one was still the password. Found on
production with a demo account. `pages/login.html` now hands a reset link to `pages/set-password.html` before the
Supabase client can use it, so links already in inboxes work too. That page says it is a reset, not an invite, asks
for the two-step code first where it is on, and returns the person to the page they were heading for; the login page
still decides whether that page is safe.

Tests: `login-founder-invite-recovery` (11 new, one through a refresh). Static files only; nothing applies or deploys but the pages.
