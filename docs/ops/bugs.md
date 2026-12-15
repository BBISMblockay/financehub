# Known bugs & limitations

Only items that still matter today. Fixed items live in [CHANGELOG.md](CHANGELOG.md).

**Severity:** P1 = workflow blocked · P2 = workaround exists · P3 = polish

---

## Fix these first (P1)

- Nothing is queued at P1. The `executive` self-assignment entry that was here was closed on
  2026-10-19 (`20261019180000`, see CHANGELOG). The `company-onboarding-database.test.mjs`
  entry was removed on 2026-11-11: the suite's `four checks` assertion now stops at the On Deck
  marker rather than running to the Plaid one, so it counts the section it means and passes --
  confirmed green on `main` in the `sync-tests` run of 2026-11-11.

---

## Scheduled report email: what SILO cannot tell you yet (P3)

Written up 2026-11-20 with the Reports front door, so the gaps are recorded rather than papered
over in the UI. None of these is a regression; each is a limit of the delivery path as it stands.

- **"Sent" is not "Delivered."** `report_email_runs` records that `report-email-deliver` handed the
  message to Resend and that Resend accepted it. There is no Resend webhook and no per-recipient
  row, so a bounce, a spam placement or a rejected mailbox is invisible to SILO. The Schedules view
  and the run history therefore say **Sent**, with a line saying what that means, and never
  "Delivered". Closing this needs a Resend webhook endpoint and a per-recipient table.
- **Delivery times are limited to 6:00 and 7:00 company time** because delivery runs on the GitHub
  Actions cron in `report-email-sync.yml` (`5 13,14,15,18,23 * * *`), and those are the only hours
  whose slot lands correctly under both PDT and PST. The panel offers exactly what the cron can
  serve. More times means more cron slots, not a schema change.
- **One business timezone.** `supported_business_timezones` ships a single row
  (`America/Los_Angeles`) and `set_company_settings()` refuses anything else, so the schedule panel
  states the zone and says why instead of offering a choice. It renders a real picker the moment a
  second supported zone exists -- nothing in the page names a zone.
- **A send leaves within about two hours of its time, not at it.** The runner claims a schedule at
  the next cron slot at or after `next_run_at`; free-tier Actions crons start late. The panel says
  so in the first-send line rather than promising a minute.

---

## An admin can deactivate an owner, platform-wide, and the owner cannot undo it (P2)

Found 2026-10-19 while closing the `admin_update_profile` owner-escalation hole (Critical 4 of the
2026-10-14 audit). Deliberately **not** fixed in that migration: it is a different property
(availability, not privilege), the fix would change what the Backend users panel's Active toggle is
allowed to do, and widening a security migration into live admin behaviour is not a call to make
without Blake.

`admin_update_profile` writes `is_active = coalesce(p_is_active, is_active)` in **both** of its
branches, gated only on `is_admin()` plus "the target belongs to my active company". After
`20261019180000` a membership `admin` can no longer change an owner's ROLE, nor grant themselves the
global `executive` role or the `finance`/`exec` department (that half was closed in the same
migration on Blake's instruction of 2026-10-19) -- but nothing stops them sending
`p_is_active => false` for that same owner. Three facts make that worse than it sounds, each
read live from production rather than from a migration file:

- `profiles.is_active` is **global**, one column for the whole platform, which
  `20260918120000` documents as deliberate. So company A's admin deactivating an owner disables that
  person in **every** company they belong to, including tenants A has nothing to do with.
- `is_admin()` begins `coalesce(p.is_active, true) = true`. A deactivated owner therefore cannot call
  `admin_update_profile` -- so they cannot re-enable themselves, and recovery needs a *different*
  still-active admin, or service-role SQL.
- Deactivation leaves `entity_memberships` untouched, so it is not a membership change anything else
  would notice; the row still says `owner_admin`.

The shape of a fix is the guard already in the function: when the stored membership role of the
target is `owner_admin` and `p_is_active` would turn it off, require
`is_owner_admin_of_active_company()`, and under the same per-company advisory key refuse the last
active owner. It should land with whatever is decided about the Active toggle in
`v2/backend.html`, not before.

Not P1: it needs an account that is already a trusted `admin` of a company the owner belongs to, it
grants the attacker no new read or write, and another admin can reverse it.

---

## WoW report: the cohort card is still too slow to render (P2)

Found 2026-10-12 while measuring `/v2/wow-report.html`.

`wow_cohorts(12)` measured ~11.0s on production as `authenticated` before
`20261012180000`, and a steady 4.1s after it (re-measured three times, 4.16 / 4.08 / 4.09),
against that role's 8s statement timeout. So the Retention card now usually renders and is no
longer the page's worst problem, but it has little headroom and it is the long pole of the
report's second batch. This is NOT the resolver problem `20261012180000` fixed -- it calls
neither `silo_channel_location_tags` nor `wow_online_shop_domains`, and it sped up only because
it stopped competing with five functions that each took tens of seconds. Its `o_all` CTE is every order the company has ever taken with no
date bound (597,543 rows after the source filter, 353,340 distinct customers), and it joins
that to itself to compute each customer's month offset from their first order. The plan spends
7.3s before the retention arithmetic starts, with the `firsts` HashAggregate spilling to disk
(21 batches, 15,888kB). No index fixes this: the work is proportional to the whole history and
is recomputed on every page load.

Bounding the scan does not help, because `firsts` needs the full history to know which month a
customer belongs to. The fix is a rollup refreshed nightly -- cohort month, size and the m1/m2/m3/m4+
counts, which change once a day at most -- read through a `security_invoker = false` wrapper
carrying its own `company_entity_id = active_company_id()` filter, like the other matview
wrappers. That would put the card at well under a second. Needs a migration and Blake's
go-ahead; the retention numbers themselves are correct today for anyone willing to wait, and
the card already says when it is unavailable rather than showing a wrong curve.

---

## WoW report: wow_report is 1.9s warm and is the page's single point of failure (P2)

Found 2026-10-12, after `20261012180000` was applied and the first load still failed sometimes.

`wow_report` is the one RPC on `/v2/wow-report.html` whose failure is fatal: the window dates,
the KPI band and every sales table are built from it, so `load()` throws on its error while the
other nine degrade to an "unavailable" card. It is also the call with the least headroom --
measured 4.6s on its first run against a cold cache versus 1.9s warm, under the 8s cap.

The retry added the same day turns the common cold-cache case into a slower load rather than a
red banner, and that is a floor, not a fix: 1.9s warm for a KPI band and a handful of sales
tables is still high, and nothing has yet measured WHERE inside the function that goes. Next
step is to time its constituent statements and look for a remaining hot spot, the same way the
resolver hoist was found. Until then the page's worst case is two attempts, so up to 16s before
the banner.

---

## SEO SERP sync: a failed post strands the keywords already posted (P2)

Found 2026-10-12 while explaining why the week's SEO sync had no mobile data.

In `syncSerpSchedule` (`scripts/lib/seo-serp-sync-core.mjs`) the per-device loop posts
BEFORE it collects: `postKeywords(...)` then `collectPending(...)`. When a post throws
part-way through a device -- on 2026-10-05 DataForSEO answered HTTP 402 / `4020` (out of
balance) on the third batch -- the throw escapes before `collectPending` runs, so the
tasks the provider already accepted are never fetched. 100 of that run's 150 mobile
tasks sat at `status = 'posted'` for a week, and the same-day catch-up re-entered the
device loop, tried to post the remaining 50 first, and threw on the same 402 again: while
the account was dry, every retry failed before collecting anything.

Those 100 were recovered on 2026-10-12 by a manual `workflow_dispatch` once the balance
was restored -- the earlier-day resume path (`RESUME_WINDOW_DAYS` = 21, collect-only) did
exactly its job, writing 1,606 observations and completing the run. So the resume design
is right; what is wrong is that the SAME-DAY path has no equivalent, which is why a week
passed before anything collected them. The 50 keywords that were never posted read as
never observed for 2026-10-05 mobile, which is correct but permanent. Candidate fix: collect any pending ledger rows before posting, or
run the post inside a `try` whose `finally` still collects, so a post failure costs only
the keywords that were never posted. Needs a test that a post throwing mid-run still
collects what the ledger holds.

Related: `sync_jobs.error_message` is left empty on a failed SEO SERP run (the `finish`
call writes `error`, and the row's `error_message` column stays null), so the provider's
own message exists only in the Actions log. Anything reading `error_message` to explain a
failure sees nothing.

---

## Security audit 2026-10-08: items not fixed in the fix PR (P2)

Fixed items are in [CHANGELOG.md](CHANGELOG.md) (2026-10-09). Still open:

- **CI secrets have no environment protection.** `SUPABASE_ACCESS_TOKEN` (full DB control) and the
  service-role key are repo-level secrets any branch's workflow can read. Create a `production`
  environment (branches: `main`, reviewer: Blake), move both secrets into it, add
  `environment: production` to the jobs that use them. Repo settings, not code.
- **`ar_sync_status_v`** is definer, unfiltered and readable by anon (documented in
  `supabase/CLAUDE.md`). Needs a company filter that keeps the wholesale freshness banner working.
- **`quickbooks-oauth-start` / `quickbooks-accounts-sync` skip `is_active`.** A deactivated admin can
  connect a QuickBooks company. Use `mayConnect`.
- **`plaid-finance/handler.ts:44`** compares the service-role key with `===` (timing).
- **Notification emails still interpolating raw fields:** `review-portal`, `review-finish`,
  `mail-item-notify`, `org-invite-send`. Low (email clients do not run script), but phishing-shaped
  HTML is possible.
- **`customer-onboarding` open form** has no per-company rate limit and returns raw DB / Stripe errors
  to anonymous callers.
- **No CSP on any page; CDN scripts are unpinned** (`@supabase/supabase-js@2`, `marked@12`,
  `dompurify@3`) with no SRI. Any XSS is account takeover while the session sits in `localStorage`.
- **`chat_run_readonly_query`** was not reviewed for read-only bypasses in this audit.

---

## Shopify order facts are keyed without the company (P2, guarded)

`shopify_orders (shop_domain, order_id)`, `shopify_order_lines (shop_domain, order_id, line_item_id)`,
`shopify_draft_orders (shop_domain, draft_order_id)` and `shopify_payouts (payout_id)` are unique with
no `company_entity_id`, and every sync upserts on those keys with the service role. A store connected
under two companies therefore does not get a copy per company: the second company's sync REWRITES the
rows' `company_entity_id`, moving the orders between tenants (`sales_by_day` and `inventory_on_hand` hash
the company into their key and are not affected). Live 2026-10-13: baseballismmlb's orders are held by
Baseballism and the store is also connected under BlockayOps; baseballismchicago and baseballismdsg are
connected under Baseballism and Test Company and hold no order facts under either, so the guard below
does not protect them -- the first company to write their orders owns them.

**Guarded since PR #971**: `scripts/lib/shopify-tenant-guard.mjs` refuses to sync a store whose order
facts another company already holds -- in the nightly and the first-import job (`scripts/shopify-sync.mjs`),
the manual orders backfill (`scripts/shopify-orders-backfill.mjs`), and `shopify-sync-run`'s two history
actions (needs a deploy to take effect there). Two companies importing a never-synced store at the same
moment can both pass it.

**Fix written, not live** (`20261013220000_shopify_order_facts_per_company.sql`,
`scripts/lib/shopify-order-fact-keys.mjs`): the four keys gain `company_entity_id`, every order-fact
upsert goes through `upsertOrderFact` (per-company key, old key only while the migration is unapplied),
and the guard stands aside once `shopify_order_facts_keyed_by_company()` is true. Live only after, IN THIS
ORDER: merge, deploy `shopify-sync-run` and `ad-platform-sync-run`, apply the migration (Blake's approval;
outside the sync window). Move this entry to the CHANGELOG then. Until then BlockayOps' baseballismmlb
connection stays refused.

## support@get-silo.com: cross-tenant access through one mailbox (accepted risk, Blake 2026-10-13)

Raised as P1 by both PR #968 review cycles. Since 2026-10-13 support@get-silo.com is a platform admin and
`admin` in 14 client companies (plus owner of State Forty Eight), and its department is `finance`, so it
holds journal-entry authority in all of them. Whoever can read that mailbox can reset its SILO password and
act in every one of those workspaces, money included, under one identity. SILO has no MFA (no `aal2`/TOTP in the login code).

**Accepted by Blake on 2026-10-13:** he is the only person with access to that mailbox, so in practice
it is a second login for one named operator, not a shared one. The control is therefore the mailbox
itself: keep it single-user and protected by its provider's 2-step verification.

**Revisit, and move to the reviewer's fix, the moment any of these is true:** anyone else gets access to
the mailbox (an alias, a forward, a delegate, a group), support work is handed to another person, or the
mailbox is suspected compromised. The fix: one named, non-shared SILO login per operator with the same
memberships, then remove support@'s `platform_admins` row and memberships and keep it as a contact
alias. MFA in SILO is separate hardening work.

## Signup confirmation links lose their destination — Supabase redirect allowlist (P2)

Found 2026-10-09. Every signup on production asks Supabase to send the
confirmation back to `/pages/login.html?next=/v2/company-onboarding.html?invite=...`,
and every confirmation link in the auth logs (2026-10-07, 2026-10-08) came back
to the bare Site URL `https://get-silo.com/` instead. That is what Supabase
does with a `redirect_to` the Redirect URLs allowlist does not match. Two invited
founders (Joel, Erik) were stranded with an account and no company.
`pages/login.html` now recovers in the SAME browser (20261009120000's PR), so
the remaining gap is a founder who confirms on another device. **Fix (dashboard,
not code):** Supabase → Authentication → URL Configuration → Redirect URLs, add
`https://get-silo.com/**` (and `https://silo-baseballism.com/**`). Verify by
signing up from a founding invite and checking that the emailed link's
`redirect_to` is the login URL, not `https://get-silo.com/`. Silo Admin →
Accounts lists anyone still stranded.

---

## Integrations' ad-account picker lists only the first 50 Meta ad accounts / Pages (P3)

Found 2026-10-08 (PR #933 review, cycle 1). `test-ad-platform-connection`
lists `me/adaccounts` and `me/accounts` with `limit=50` and ignores
`paging.next`, so a Meta token that reaches more than 50 ad accounts or Pages
shows only the first 50 in Integrations' picker. Workaround: type the account
id into the row. The App Review test page's own discovery (`meta-oauth-review`)
follows paging; porting the same walk here needs a `test-ad-platform-connection`
redeploy.

---

## Two client ad accounts are dead (P2)

Found 2026-10-13 while clearing the red GitHub Actions. Neither is a code defect; the workflows
that reported them are fixed, so these are now reported as warnings instead of as failures.

- **Bat Nutz's Meta ad account** has returned `API access blocked.` (OAuthException 200) on every
  run since 2026-10-07, and **BlockayOps' Google Ads account** has been cancelled
  (`CUSTOMER_NOT_ENABLED`) since 2026-09-30. Both need the account owner to fix the account with
  the platform, or the connection switched off in `/v2/integrations.html`. **Neither connection has
  ever written a row** to `marketing_kpis_daily`, so nothing is being lost by either -- but it is a
  refusal, not a zero: the APIs decline before any number comes back. Bat Nutz's Google Ads
  connection is healthy ($186 of spend in the 45 days to 2026-10-13); only its Meta one is blocked.
  Switching Sync off on those two rows drops them out of the freshness alarm's expected list
  entirely (`expectedCompanies` skips `sync_enabled = false`), which is cleaner than leaving them
  to the `client-blocked` path. Until one or the other, BlockayOps' marketing feed stays at
  2026-10-05 and reads `client-blocked` in the freshness run.

---

## ~~BBISM Receivables is a frozen book with live collections actions (P2)~~ — CLOSED 2026-11-11

Found 2026-10-13 (review cycle 2 on #957). `/v2/baseballismwholesale.html` reads the retired `ar_*`
tables, which stop at 2026-09-14, and it still computes open and past-due balances and offers a
collections queue with actions. Its banner now says the book is frozen and that payments after that
date are missing too, so nobody should act on a balance without checking Shopify first — but the
actions are still there to click, and the aging KPIs still read as current numbers.

**Decided 2026-10-20 (Blake): make it historical, replace the numbers with a report.** Open
receivables now come from the Shopify sync on the Wholesale Tracking dashboard (saved report
"Wholesale AR — open balances (Shopify)"), the nav row was removed, and the page's banner links to
that board. **Closed 2026-11-11 (Blake: "Retire old page but keep data? We have wholesale capable reporting in
place."). The page is gone**, so there is no longer a screen anywhere that computes an open balance
from the frozen book or offers a collections action against it. `/v2/baseballismwholesale.html` is a
stub redirect to the reports library; `pages/baseballismwholesale.html` was deleted.

**No data was dropped, and that is the point of the fix.** `ar_invoices` (1,432), `ar_customers`
(446), `ar_contact_log` (65), `ar_action_queue` (12), `ar_statements` (0) and their views all stay,
and `server/ar-sync.mjs` remains dispatchable. What the pre-2026-05 wholesale history, the
collections queue and the contact log lost is a page of their own, not their rows: they are read
through Reports / Ask SILO / the MCP connector now. Two consequences worth knowing — nobody can
*write* a contact-log entry or queue action any more (the last entry was 2026-08-05, and no statement
was ever sent), and the two open items that exist only in this book, `#4340` ($1,359.73) and `#4656`
($157.50), are now visible only by querying those tables. They are still Blake's calls to make.

---

## Shared freight invoices are not linked to their POs (P2)

Found 2026-10-08. A freight payment request covering several POs stores them as one comma-joined
text value (`payment_requests.internal_po_number`), and nothing links it to `po_headers`. Phase 1
(Costing finds a shared request on each of its POs and never prefills the full shared amount into
one PO) is in `docs/ops/freight-multi-po.md`. Still open: there is no record of which request a PO's
freight came from, and nothing checks that the shares saved across a shared invoice's POs add up to
the invoice. Phase 2 (a link table, allocation and approval) is planned in the same file and needs
decisions and a migration approval first.

---

## Renaming a PO line mid-typing can leave a stray Pipeline item (P3)

`/v2/po-builder.html` autosaves a line 650ms after typing stops, and on a
new-product PO every save syncs the Pipeline (`v2/po-pipeline-sync.js`). If
someone renames a line's product title and pauses mid-word, the half-typed
title ("Solo Tee - Bl") briefly exists on the PO and gets its own Pipeline
item. When typing finishes that item's product is no longer on the PO, so it
is **released** (unlinked, expected units cleared) — never left reporting
units — but it is not deleted, because the sync never deletes an item a
person may have added photos, samples or a launch to. Result: a stray,
figure-less Pipeline item to delete by hand.

Not new: before PR #769 the sync created the same stray item AND kept a
one-size figure on it. Fix direction: sync product-title changes on the
title field's `change` (blur) rather than on autosave, keeping qty/other
edits on autosave. Workaround: delete the stray item from the Pipeline drawer.

---

## Ask SILO's 30s query budget has never been in effect (P2)

`chat_run_readonly_query` declares `set local statement_timeout = '30s'`. It does
not govern. `SET LOCAL` cannot re-arm the timeout of the statement already
running, and a PostgREST RPC *is* that statement, so the **caller's** timeout
wins — and the `authenticated` role carries `statement_timeout=8s`.

**Measured through the RPC, 2026-09-16.** A `select pg_sleep(10)`:

| caller `statement_timeout` | outcome |
|---|---|
| 20s | succeeded |
| 4s | cancelled |

If the function's 30s governed, the 4s case would have passed.

**Production agrees.** Across all 54 queries in `silo_chat_audit_log.diagnostics`:
every timeout at **8,105 / 8,263 / 8,285 ms**, longest successful query
**7,816 ms**. Nothing has ever run past ~8.3s.

**Why it matters beyond the number.** A heavy query costs a whole tool round to
discover it cannot run, and `WALL_CLOCK_BUDGET_MS`, `MAX_TOOL_ROUNDS` and the
CLAUDE.md note that raising 10s → 30s "removed the accidental wall-clock
governor" are all reasoned against 30s. On the 2026-09-16 Sonic request one
query died at 8.3s and another spent 6.1s, together burning a round out of six.

**Not obvious what the fix is, which is why this is filed rather than patched.**
Raising the `authenticated` default widens every query in the app, and 8s is
load-bearing elsewhere (it is why `wow_sales_daily_type_mv` exists).
`ALTER FUNCTION … SET statement_timeout` is the obvious candidate and is
probably inert for the same reason — untested. The honest minimum is to stop
declaring 30s and correct CLAUDE.md, so nothing downstream keeps reasoning
against a number that has never held.

**Update 2026-09-28 — the timeouts people actually hit were statement SHAPE, not
the 8s ceiling.** Loomis's executive-summary request lost four of eighteen
queries to the timeout. Measured as `authenticated` under his RLS, every one was
fast once rewritten: `current_date - interval '90 days'` is a timestamp, the
date-vs-timestamp comparison is not leakproof, so RLS keeps it out of the index
and the scan reads all history (8,170 ms → 388 ms as `current_date - 90`); and
`silo_channel_location_tags()` re-runs once PER ROW unless hoisted into a
scalar sub-select (180-day channel split > 60 s → 278 ms; 90 days of online
sales with the documented filter alone, 28.9 s). `query-shape-lib.mjs` now
rewrites both value-identically before Ask SILO runs a statement. Raising the
ceiling was deliberately NOT done: it would have rescued none of the channel
queries, and `budget-lib.mjs`'s correction-round arithmetic stops admitting a
round once a query may exceed ~13s.

**Follow-up, not yet measured:** the bare `= any(public.silo_channel_location_tags(...))`
form is also inside the eight `wow_*` RPCs (`20260920180000`) and the system
report in `20260925150000`. Those read smaller relations, but the per-row cost is
the same (~0.2 ms × rows scanned); hoist it there if the Marketing Report is slow.

**What it does NOT block:** the Sonic acceptance tests. Those assert column
correction, date provenance, channel labelling and partial-answer structure —
none depends on how long a query may run. It changes how often the budget path
is *reached*, not what happens on it.

---

## Common (P2)

| **P3 — the `Header.StartPeriod` check on a trial balance can never fire.** `20260915210000` checks each report's declared `StartPeriod` against the ledger's start date. For the GeneralLedger that is a real check. For the TrialBalance it is vacuous: **QBO ignores `start_date` on that report and echoes the requested value back in the header** (measured 2026-09-15 — two runs asking for `2025-08-01` and `2026-01-01` returned byte-identical rows, `0ebb2460535dd4f69dc885eb3c62761a`). It produces no false refusals, so it is not urgent; the risk is false assurance, since the migration's own comment claims it catches "QBO answering for a different range than it was asked". Removing or re-scoping it needs another `archive_qbo_ledger` re-creation, which is why it is recorded rather than done. The practical protection is the fiscal-year buttons on `/v2/accounting-books.html`, which make a non-reconcilable window unreachable. See `docs/ops/qbo-history.md` | Open — low priority, no false refusals |
| Issue | Workaround |
|-------|------------|
| **Ask SILO's prompt rules are asserted to REACH the prompt; nothing proves the model follows them.** The 2026-09-16 language contract (lead with the business answer, no backend vocabulary, no invented capabilities, a metric must be valid and not merely runnable) is pinned by `prompt.test.mjs`, and that suite can only ever prove the text is in the block an ordinary question is built from. Whether answers actually read differently needs eval runs against the deployed function, scored against independently verified expected results — which does not exist yet. The 30 days of `silo_chat_audit_log` reviewed for the audit are a good starting corpus, but each case still needs a verified expected answer, an explicit date/scope definition, and a rule for when SILO should DECLINE a calculation | Read new answers against the contract by hand for now; treat a green prompt suite as "the instruction is present", never as "the behaviour changed" |
| **The read-only query boundary stops writes, not arbitrary function calls.** `chat_run_readonly_query` now runs in a read-only transaction (`20260916120000`), which the executor enforces however a write is reached. It does not allowlist WHICH functions a report may call, and it would not stop a function writing outside transactional visibility (dblink, an untrusted PL opening its own connection). No such function is reachable from `authenticated` today. An allowlist is the stronger boundary and was deliberately not attempted, since it would have to enumerate every function every legitimate report already calls | Nothing needed today; re-examine if any extension or PL that writes out-of-transaction is ever granted to `authenticated` |
| **A saved Ask SILO report stores the whole tool transcript as its SQL, not the query that produced the answer.** `queries_run` is every statement the model ran that turn — schema probes, failed attempts, intermediate cuts — and the "Saved reports" modal re-runs them. `/v3/` already works around it (`defaultQueryIndex()` skips probe queries), but the saved row itself still conflates discovery with the final definition, and re-running regenerates ROWS while the saved prose explanation stays frozen at its original numbers | Check which query a saved report actually points at before building a tile on it; re-read the answer text against fresh rows rather than trusting it |
| **Sharing a saved Ask SILO answer as company-visible copies FACTS out from under the RLS that produced them.** The stored `answer` is prose. RLS scoped the query that generated it to the creator, but nothing re-filters the text on read, so an answer a manager could legitimately produce (a comp figure, a salary aggregate) becomes readable by every active company member once saved with `visibility = 'company'`. Re-running the SQL is safe — `chat_run_readonly_query` is SECURITY INVOKER — but the prose beside it is not re-derived. Policy decision pending: which result classes may be shared at all | Save anything touching compensation, payroll or an individual's numbers as `private`; the save dialog asks every time |
| **Nothing bounds Ask SILO per user or per company, and every turn resubmits the whole conversation.** No request quota, no rate limit, no end-to-end cancellation (the browser aborts its fetch; the edge function keeps running to completion and still pays for its model rounds), and no idempotency beyond the new `request_id`, which identifies a request but does not deduplicate one. Fine at ~29 people; none of it has been load-tested, so no scale claim should be made from the current behaviour | Keep an eye on `silo_chat_health_v` and the Anthropic bill; bound these before opening Ask SILO to a materially larger population |
| **`wow_creatives` was deployed ahead of this repo and no migration held the difference.** Found 2026-09-15 while adding ad destinations. `20260901170000` is the only create-or-replace for it here, and the version running in production additionally computed `thruplays`, `leads`, `cost_per_thruplay` and `cost_per_lead` at both the group and the ad grain -- which `/v2/wow-report.html` reads BY NAME (`g.cost_per_lead`, `g.cost_per_thruplay`, `a.thruplays`). The deployed body also had every explanatory comment stripped, so it was applied by hand from an edited copy rather than from `supabase/migrations/`. Rebuilding the function from the repo file would have silently deleted the Thruplays and Subscribers headlines with nothing in the diff to show it. **Reconciled by `20260915150000`**, whose body is reconstructed from `pg_get_functiondef()` against production with this repo's comments restored; `verify_v2_schema.sql` now fails CRITICAL if `cost_per_thruplay` disappears from the deployed function again. Same family as `notify_slack_sample_created()` and `notify_sample_events()`: functions live in the database, and the migration directory is not proof of what is running | Reconciled on merge + apply. When touching any RPC, read `pg_get_functiondef()` first rather than the newest migration that mentions it |
| **`refresh_chat_schema_catalog()` deletes catalog rows for FUNCTIONS.** Its prune keeps only public relations, so the `seo_collection_candidates` entry seeded by `20260909380000` (and any future `relkind = 'f'` row) is removed by the refresh at the end of the same migration. Ask SILO knows that function from the prompt text, not the catalog. Found 2026-09-14 | Describe functions on the TABLE rows they read (appends), as `20260914120000` does; a fix to the prune is a small separate migration |
| **"No site row = day not ingested" is not strictly true.** `search_console_site_daily` gets a row only for days Google's site cut returned; a day with zero clicks and zero impressions returns no row, so the catalog/prompt/page rule reads a true zero as "not ingested". Conservative in the safe direction and not observed on this property | Leave the rule; if a zero-traffic day ever matters, distinguish it from the `sync_jobs` window of the run that covered it |
| **A failed Search Console nightly records no partial state.** `finishJob(jobId,'error')` writes the error and no `result`, unlike the backfill; a nightly that wrote page rows and then failed on query cannot say so from `sync_jobs` | Read the run log; the site row is written last so it never describes rows that are not there |
| **`seed_accounting_from_qbo` still requires a digit before the decimal point.** `20260912231606_accounting_foundation.sql` parses trial-balance debits, credits and the grand total with `^[0-9]+([.][0-9]{1,2})?$`; QBO writes a 44-cent balance as `.44`, which that regex rejects (`Unsupported debit or credit value`). Baseballism's seed succeeded because its trial balance happened to carry no sub-dollar balances; a company or period with one cannot seed. The archive RPC was fixed by `20260914220000` with a shared `qbo_report_number(text,text)`; the seed RPC should be re-created to use the same parser in its own additive migration | Seed at a cutoff whose trial balance has no sub-dollar account balances, or wait for the follow-up |
| **RESOLVED 2026-09-15 (`20260915200000`).** QBO groups lines with no account under a header named `Not Specified` with no account id, and the archive refused the whole import over it, which left the full-year window permanently unarchivable. Measured on the stored reports: exactly ONE such section in each window (209 leaf sections / 36,778 rows in the full year; 193 / 23,002 in the half year), holding 24 rows, every one a Journal Entry for `.00` or a Payment with a blank amount reading `Created by QB Online to link credits to ...`. No row carries an amount, and there were zero duplicate account ids, so the `duplicate` half of the old message was never involved. The section is now ARCHIVED rather than skipped: all rows kept under `silo:unattributed` (cannot collide with a numeric QBO id), typed `Unattributed`, and named in the reconciliation under `unattributed_ledger_section` with a null difference. An account-less section carrying an actual amount still refuses the whole import and names what it found -- that is a bookkeeping problem for a person, and a placeholder would hide it. Because the placeholder has no trial-balance counterpart, admission is the only test it ever faces, so it requires amount cells, running balance cells, the period total AND the section's ending balance all present and all blank or zero (an amounts-only test admits a `Beginning Balance` row's real balance and reports `matched`; and zero movement does not vouch for a balance carried out). A blank running balance reads as zero on the placeholder only -- four of the seven stored windows carry one such row and were failing on `Missing running balance` instead. The `unattributed_ledger_section` notice is deliberately NOT counted in `exception_count` (provably zero, the books tie, and an exception on every archive forever is one nobody reads), but every other problem on that section is. See `docs/ops/qbo-history.md` | Resolved; apply `20260915200000` |
| **QBO history snapshots have no supersession: overlapping windows are listed side by side and the browser shows whichever is selected.** Each snapshot is independent by design (`docs/ops/qbo-history.md`), but there is no "newest history for this date range" selection, so a re-fetched window sits beside the one it replaces with nothing marking which is current. Deliberately kept out of the number-format fix (PR of 2026-09-14) | Read the `saved` timestamp in the snapshot picker; the newest fetch of a window is the one to use |
| **No period lock anywhere in SILO.** `entry_date` on card batches and adjustments is client-set and unchecked at approval; an entry dated before the accepted opening balance is approved (executed 2026-09-14, see [accounting-controls-review.md](accounting-controls-review.md)). Policy decision pending | Use QBO's closing date on the connected company; review every entry date at approval |
| **No bank reconciliation in SILO.** Coding, provider-change exceptions and the QBO history tie-out exist; a statement beginning/ending balance, cleared flags and a reconciled-period record do not | Reconcile in QBO after posting; treat `plaid_accounts.current_balance` as a hint, not a statement |
| BI vs Shopify report variance (online, Jan–Jun) restates only after a history re-import — sync fixes (cancelled orders included, shipping tax) apply to new days immediately but historical rows keep the old math until the backfill runs | Run Actions → "Shopify API Sync" with `sync_mode=history`, `history_days=200`, then re-reconcile against the Shopify export. If a residual Returns gap remains after restate, suspect exchange/store-credit returns (Redo) with $0 refund subtotals |
| Costing fallback JSON in `po_headers.internal_notes` | Apply migrations; move data into `po_costing` |
| Old bookmarks hit `/finance.html` instead of `/v2/finance.html` | Use `/v2/*` paths; nav links live in `v2/nav-config.js` (not `silo-chrome.js`, which only renders them) |
| Many v2 pages still iframe legacy HTML | Expected until Beacon migration (see roadmap) |
| Planning: projection seed has no product type | By design — see [planning-scenarios-filter-scope.md](../planning-scenarios-filter-scope.md) |
| Optional DB view missing → empty open POs on planning page | Create view in Supabase or ignore |

---

## Low priority (P3)

| Issue | Notes |
|-------|-------|
| Error UX differs (`alert` vs status line vs debug box) | See [errors.md](errors.md) |
| **Two undefined Beacon tokens survive OUTSIDE the Accounting Suite.** `v2/products.html` reads `var(--bcn-bg-2)` and `v2/po-builder-beacon.css` / `v2/po-workbench.css` read `var(--bcn-surface-2)`; neither is defined in `beacon.css` and neither use carries a fallback, so those declarations are invalid at computed-value time and the property falls back to its initial value (`transparent` for a background). Same cause as the see-through Accounting dialogs fixed 2026-09-15; left alone rather than swept into an accounting PR. Found 2026-09-15 | Replace each with the real token (`--bcn-sunken` or `--bcn-surface`) in a purchasing/products PR, then delete its entry from `KNOWN_ELSEWHERE` in `v2/tests/unit/beacon-tokens.test.js`, which fails if the list grows |
| **Saved split rules cannot be deleted or edited from SILO.** `card_split_rules` / `card_split_rule_lines` take no client writes at all (select-only grants; `set_card_transaction_splits` is the sole writer and there is no delete RPC), so the Rules page lists them read-only. Re-saving a split for the same merchant or card replaces its shape, but a rule for a merchant you no longer want remembered can only be removed in SQL | Re-save the split with the accounts you do want, or remove the row in the SQL editor. A delete RPC is a small migration, deliberately not added in a UI-only PR |
| **Every Beacon token is declared only inside `:root[data-theme="light"]` and `:root[data-theme="dark"]`, never on bare `:root`.** With no `data-theme` attribute on `<html>`, every `var(--bcn-*)` without a fallback is invalid at computed-value time and the page renders essentially unstyled — borders vanish, backgrounds go transparent. In practice this never happens: `v2/silo-chrome.js` sets the attribute unconditionally on mount and its toggle only ever swaps `light`/`dark`, so nothing removes it. It is recorded because it makes the whole design system depend on one line of JS running, and because a page that renders before chrome mounts, or any future "follow the system theme" option (which is normally expressed by leaving the attribute OFF), lands straight in it. Found 2026-09-15 while testing the migration flow, where a test that removed the attribute produced a convincingly page-shaped failure | Duplicate the light palette onto bare `:root` in `beacon.css` and keep the two `[data-theme]` blocks as overrides — additive, changes nothing for either current theme. Not done here: `beacon.css` is shared by every page and is not a UI-pass edit |
| Planning v2 UX was clunky | Rebuilt from v1; old analysis in [planning-scenarios-v2-ux-plan.md](../planning-scenarios-v2-ux-plan.md) |
| **Two suites under `scripts/tests/` are never run by CI.** `customer-readiness-ui.test.mjs` and `seo-overview.test.mjs` are named by no workflow step, so a change breaking either goes green. `seo-overview` passes on a bare checkout as of 2026-09-22; **`customer-readiness-ui` FAILS** (`node --test scripts/tests/customer-readiness-ui.test.mjs`: "customer-facing settings do not link to implementation docs or expose secret names" -- `v2/settings-notifications.html` names an edge-function secret since its 2026-09-20 rewrite, and the unwired suite never said so). An earlier version of this line said both pass; that was read off a `tail` exit code, not the test's. Found while wiring `legacy-slack-pause.test.mjs`, which PR #750 had shipped the same way; `workflow-env-contract.test.mjs` now fails on any NEW unwired suite and pins these two in `KNOWN_UNWIRED`, so wiring one up means removing it from that set | Open — add a step to `sync-tests.yml`'s Unit job |

---

## Report a new bug

Add a row here (or a GitHub issue) with: symptom, page/URL, severity, workaround if any.

## SEO recommendations: the currency fingerprint follows the ingested Search Console day, not the rollup (2026-12-08)

`seo_recommendations_source_fingerprint()` (20261208050000) uses
`max(day_date)` from `search_console_site_daily`, not the 28-day rollup the
recommendations actually read. `ad-platforms-sync.mjs` logs a failed
`refresh_search_console_query_rollup_mv()` and continues by design, so day D's
rows can land while the rollup still holds D-1: a reader then builds the cache
from the older rollup and stamps it with the newer day, and that list is served
as current until the next ingest moves the fingerprint again.

Reading the rollup's own window per company instead costs **176 ms on every page
load**, measured 2026-12-08, against a one-day window of staleness in a case the
sync already reports. Left as is deliberately. A cheap per-company refresh
watermark on the rollup would close it properly.

## Removing a Shopify store takes its attribution evidence with it (2026-12-15)

Remove on a store row (`v2/integrations.html`) deletes the
`shopify_connections` row. Since `20261215020000` the sales it imported stay —
orders, lines, draft orders and payouts let go of the connection — but
`shopify_attribution_days`, `shopify_attribution_orders`,
`shopify_attribution_orders_staged` and `shopify_attribution_coverage` are
**primary-keyed on `connection_id`** and carry no `shop_domain`, so they
cascade. The press now counts the days and names the number in the confirm, so
nothing goes silently, but there is no way to keep them.

Keeping them properly is a re-keying of those four tables onto a stable store
identity (company + shop domain), a backfill, and an attribution report that
can select a store that no longer has a connection — `loadRows()` in
`v2/silo-attribution-report.js` requires a `connectionId` to run at all.
Not worth doing until someone asks for the history of a removed store.
`scripts/tests/shopify-remove-store-database.test.mjs` fails if
`shopify_attribution_days` ever gains a `shop_domain`, which is the signal that
this became fixable.

## The four Shopify import tables were unindexed on connection_id (2026-12-15, fixed)

Noted because the shape recurs. `shopify_orders` (1.07M rows / 900 MB) and
`shopify_order_lines` (3.09M / 2.7 GB) carried a `connection_id` foreign key
and **no index on it**, so any delete of a `shopify_connections` row scanned
both tables end to end and died on the statement timeout — the Remove button
failed that way even for a store that had imported nothing, which read as the
foreign-key error underneath it. `shopify_customers` and `sync_jobs` had both
a delete rule and an index from the start; these four had neither.

**The rule: a foreign key whose parent is ever deleted needs an index on the
child column.** Postgres has to find the referencing rows to apply ANY delete
rule, `SET NULL` included, so adding a delete rule without the index moves the
failure rather than fixing it. Worth a sweep of the other `*_connection_id`
and `*_company_entity_id` keys on the large tables.
