## 2026-12-11 — v4 — Today: the suite's board, and the first read that joins a launch to its stock

**What was wrong.** Nothing in SILO joined a launch to the purchase order
behind each of its products and to whether those products can actually be
sold. Measured on production the day this was built: the Tech Travel
Collection went live on 10 December with eight products, every one of them
`not_reviewed` and `not_started` on the website, against purchase order
`Healong-5` reading **Received** with an arrival date of 21 August — and **no
inventory row exists under any of those eight titles** in a 68,612-row
snapshot. Five more launches in the same window are in the same state. Every
page involved was telling the truth on its own; only the join says the launch
has nothing to sell. Separately, answers from Ask SILO die in the chat log:
there was nowhere to keep a composed board at all.

**What it now does.** A new page, `/v2/today.html`, opens already full: the
board for a suite — Owner, Marketing, Accounts payable, Purchasing — made of
blocks SILO has already read. It greets the person by name and says plainly
that everyone in that suite sees the same rows, because that is the truth
about the data: `payment_requests.assigned_to` is null on all 219 open rows,
so a row says "yours" only where the record itself names the person and
otherwise says "anyone in accounts payable". Every queue row carries its own
record in mono and a button that opens the page that owns it — Today is a
second door, and nothing is retired, redirected or duplicated by it.

**How it is built, and what it costs.** A board is DATA, not code:
`silo_board_blocks` holds one row per block with its kind, its title and one
declared SELECT, written only by migration — no insert, update or delete
policy exists, and no function writes one. The page substitutes the active
company's id for the row's `{{company}}` token and runs the query through
`chat_run_readonly_query` (SECURITY INVOKER, SELECT-only), so RLS stays the
tenant boundary and **the whole page costs no model call**. A CHECK holds
every row to one self-scoping statement: 20–4,000 characters, starts
`select` or `with`, no semicolon, must contain `{{company}}`, and no write
word on a word boundary — the same shape `silo_routine_finders`
(20261209190000) uses. Thirteen blocks ship, all of them generic: where a
workspace's own vocabulary is needed the query joins the table that holds it,
so "an order still owed" is `po_status_options.is_open` and not a hard-coded
status name.

**Files.** `supabase/migrations/20261211090000_silo_board_blocks.sql` (the
view `launch_stock_readiness_v`, the helper `silo_day_count`, the table and
its thirteen blocks), `v2/today.html`, `v2/today-board.js`,
`v2/today-board.css`, one nav row in `v2/nav-config.js`, fragments in
`supabase/post_merge.d/`, `supabase/verify_v2_schema.d/` and
`supabase/README.d/`, and tests in `scripts/tests/` and `v2/tests/`.

**What was measured.** All thirteen declared queries were run against
production read-only before the page existed: 82 open purchase orders past
their arrival date (27 of them waiting on a receipt), 219 open payment
requests for $3,692,077, six launches in a 66-day window carrying products
with no stock, and the lead sentence reading "Tech Travel Collection has
nothing sellable on it. Went live 1 day ago · 8 of them are not in the stock
snapshot at all." One real column fault was caught that way:
`factories.factory_name`, not `factories.name`.

**Applies on merge** (`auto-apply-migrations.yml`). No edge function changed.
Nothing in this change writes, sends or moves money.
