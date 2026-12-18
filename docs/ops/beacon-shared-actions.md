# Let Beacon use the same actions as SILO pages

The repo is an inventory, not authorization. Map a page's user-visible control to the authenticated read, draft or action it actually calls. Expose that same operation through a typed catalog, never through unrestricted database writes or by giving the agent every button in the UI.

A useful action entry carries the source page, input schema and sensible defaults, user-visible result, workspace/user checks, whether it reads or writes, approval rules, and what counts as a receipt. At runtime filter the catalog as the caller. Check permissions again when applying an approved write, not only when suggesting it. Connected tools fit that same contract; none get a broader scope than the person's grant.

Sweep every suite for candidates. Start on reporting, Task Manager, Purchasing and AP: reuse RLS-scoped reads, deep links and reversible drafts first, then approval-gated writes. For each candidate record one ordinary phrasing test, one denied access case, and for writes one idempotent approval test. Do not make users learn a special incantation.

## Attribution example

A broad ad-performance answer should compare platform claims, SILO's own credited Shopify orders, and actual online net sales as distinct measures. Link to SILO Attribution for details, use matching store/date/currency scope, state the model and attribution window, and surface coverage and observed journey eligibility. Avoid raw order journeys for overview questions; the next reusable read should be a compact attribution summary shared with the page, not a second model that silently diverges. The current guidance points to existing RLS-scoped ledger and day controls; it does not add a new aggregate endpoint or claim a verified production total.

## Shared native navigation catalog

`supabase/functions/_shared/native-capability-catalog.mjs` is consumed by Ask SILO's matched guidance and MCP's `how_to_use_silo` tool. Its first eight operations distinguish native page affordances from agent execution across purchasing, AP, AR, reporting, and affiliates. It contains no authority, workspace data, or executable writes. The existing action capability rows, tool allowlists, approval paths, and server-side checks still control execution. Grow the catalog from verified native surfaces and reserve an executable status for actions proven through those checks.
