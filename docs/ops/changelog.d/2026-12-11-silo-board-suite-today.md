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

**Not in the nav.** Blake, 2026-12-11: *"Don't want in nav."* The row is a
`tabOf` row — the sidebar is unchanged, and the row exists only so the page is
not orphaned ("Jump to" finds it, the active marker works). `tabOf` Home
rather than Ask SILO, because Home carries no gate and the board is for
everyone who can read rows.

**Review cycle 1 found thirteen things; every one is fixed and pinned by a
test.** The six that changed what the board SAYS:

1. **Open AP was `workflow_status = 'new'`** in seven places. The column's own
   CHECK allows `new / in_review / needs_info / approved / processing / paid /
   rejected / cancelled`, so a bill an approver had moved on vanished from the
   board while still being unpaid and overdue. Now an exclusion list — not
   paid, rejected or cancelled — so a status nobody here has seen counts as
   open and fails loudly. On Baseballism: 220 open rows for $3,692,316 rather
   than 219 for $3,692,077.
2. **The stock lateral matched `product_title` exactly.** A title typed with a
   trailing space or in another case read as "the snapshot has never heard of
   this product", which this board prints as a headline. Now
   `lower(btrim(...))`, as every other title resolver in the schema does, with
   a matching index on `inventory_on_hand_current_mv (company_entity_id,
   lower(btrim(product_title)))` — without which each lateral iteration
   filtered the whole 68,600-row company partition, which is the realistic
   route to the statement timeout.
3. **The `po_status_options` join was inner and case-sensitive**, so an order
   whose status matched no option, or matched in another case, silently
   dropped out and the board said "Every open order is inside its arrival
   date." Now a left join with `coalesce(o.is_open, true)`: still owed unless
   the workspace marks that status closed.
4. **A board that could not be read said "Nothing in … needs you."** Block
   failures were counted into nothing. Now the count is kept: every block
   failing says the board could not be read, and a partial failure says
   something is missing from it.
5. **Four launch blocks measured three different windows** (−14…+30, −21…+45,
   −14…+45), so a number could sit over a list it disagreed with. All of them
   now read −14…+45, and a test asserts every launch block states that same
   window.
6. **The lead grouped by title and date instead of `launch_id`**, so two
   launches sharing a name merged and one's products were reported as the
   other's.

And: the queue contract the comments promised (`record`, `open_label`,
`open_href`) is now the one `REQUIRED` enforces, so a row can always open its
own record; `drop view … cascade` lost its `cascade`, so a future dependent
fails loudly instead of being deleted in silence; "1 are waiting on a receipt"
and "1 of 1 products have no stock" got their singular branches, and the test
that had papered over the first with a permissive alternation now asserts the
sentence exactly; and the `scope` job now publishes its `board` output, without
which the new guards would have skipped for a change to the very file they
protect.

Measured after the fixes: on Baseballism today none of 1, 2 or 3 changes a
number by more than one row — zero purchase orders carry an unmatched status
and zero launch products are found only by the normalised title. The faults
were latent, not live, which is exactly the kind a test has to hold.

One finding worth keeping as a rule: **a comment inside a declared query is
part of the query text.** The first draft of the lead's note said "a recurring
drop", and the shape CHECK refused the row on the word `drop`. The note moved
outside the block.
