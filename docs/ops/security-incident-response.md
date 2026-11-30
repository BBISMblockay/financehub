# Security incident response policy

Adopted 2026-11-30. Owner: SILO's operator (today, Blake). Review annually.

This is a working policy for a small team, not an aspiration. Everything in it is something
SILO can actually do today. Where a step depends on a tool or a person, it says which.

## What counts as an incident

Anything that may have exposed, altered or destroyed data SILO holds for a customer company,
or that may have given someone access they should not have. Concretely:

- A credential leaked or suspected leaked: a Supabase service role key, a connected service's
  OAuth token, an API token, a staff password.
- Any sign one company's data was readable by another, or by a signed-out visitor. A
  row-level-security policy that was missing or wrong counts, whether or not anyone used it.
- Unexpected access to the database, the Supabase dashboard, the GitHub repository, or a
  connected merchant account.
- Loss or corruption of stored data: anything that backups have to repair, and any write that
  silently replaced correct data with incorrect data.
- A report from a customer, a platform (Shopify, Google, Meta, Intuit, Stripe) or a researcher
  that any of the above happened.

A failed sync, a bug in a report, or a page that errors is not an incident. It becomes one if it
exposed, **corrupted** or destroyed data — a sync that writes wrong values over right ones counts,
even though nothing was deleted and nobody saw data they shouldn't have, because the customer is
acting on numbers that are not theirs.

## Reporting

Anyone who suspects an incident sends it to **support@get-silo.com** immediately, and does not
wait to be certain. Reporting something that turns out to be nothing is the intended behaviour.
An external reporter may use the same address; it is published in the privacy policy.

## Response

**1. Contain, within hours of confirming.** Stop the exposure before investigating it. Rotate
the affected credential (Supabase dashboard for service and anon keys, the provider's console
for a connected service, GitHub for repository secrets). Revoke sessions if a staff account is
involved. Disable the affected path if containment requires it — a degraded SILO is preferable
to a leaking one.

**2. Assess.** Establish what data was reachable, for how long, and whether it was actually
accessed. Supabase's logs, the database's own `updated_by` stamps and GitHub's audit log are
the evidence. Record what is known and, just as explicitly, what cannot be determined.

**3. Fix.** Correct the cause, not only the symptom. A policy or gate that was wrong gets a
migration and a test that fails without the fix. Ship it the same way as any other change.

**4. Notify.** Tell every affected customer company without undue delay, and within **72 hours**
of confirming that their data was affected. Say what happened, what data, what has been done and
what they should do. Where a platform's own rules require telling them as well — Shopify,
Google, Meta, Intuit, Stripe each do for data obtained through their APIs — notify them in the
same window. If a customer's own end customers must be told, SILO gives the customer company
what they need; the merchant notifies their own customers.

**5. Write it down.** Every incident gets an entry in `docs/ops/CHANGELOG.md` describing what
happened and what changed as a result, in the same detail as any other fix. An incident that
leaves no durable change has not been finished.

## Preventive measures this relies on

These are the controls the policy assumes, listed so that letting one lapse is visible:

- Row-level security is the access boundary, not application code. Every company-scoped table
  carries `company_entity_id` and policies scope reads to the active company.
- Service role keys are used only by server-side functions and scheduled jobs, never by a
  browser.
- OAuth tokens for connected services are readable only server-side, and are deleted when the
  integration is disconnected.
- Production and test data are in separate Supabase projects. Customer data is never copied
  into a test environment.
- Backups are managed by Supabase, encrypted at rest, with point-in-time recovery.
- `deployment-drift-check.yml` reports daily when deployed code differs from `main`, so an
  unreviewed change to production is detected rather than assumed impossible.

## Limits, stated honestly

SILO is operated by a small team and does not run a 24/7 monitored security operations centre.
Response begins when a report is read, which in practice means within a business day, and faster
for anything reported as active. SILO holds no third-party security certification; this policy
and the controls above are what it offers instead, and any claim made to a platform or a
customer should say exactly that.
