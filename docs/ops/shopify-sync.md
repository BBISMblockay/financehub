# Shopify API sync (Phase 2b)

DB-driven Shopify ingestion for **non-Baseballism** companies (or any entity with `sync_enabled=true` on a connection). Baseballism retail stays on the nightly Google Sheets sync unless you explicitly enable API sync on that connection.

## Architecture

| Piece | Role |
|-------|------|
| `shopify_connections` | Per-company shop + token; `sync_enabled` gate |
| `scripts/shopify-sync.mjs` | Orchestrator — orders → `sales_by_day`, inventory → `inventory_on_hand` |
| `sync_jobs` | Audit log per job (`incremental_sales`, `history_import`, `inventory_snapshot`) |
| `.github/workflows/shopify-sync.yml` | Scheduled + manual runs (separate from Sheets sync) |

**Source tag:** `shopify_api` (distinct from Sheets `better_reports` and legacy server `shopify`).

**Inventory retail value:** `total_available_inventory_value` = `variant.price × available` (Shopify variant list price; matches BR “retail value” column intent).

**Company stamping:** every row gets `company_entity_id` from the connection (bulk tables have no insert trigger).

### Sales row math (Shopify POS parity)

Per order line, `sales_by_day` rows are built as:

| Field | Source |
|-------|--------|
| Gross sales | `price × quantity` |
| Discounts | line `discount_allocations` |
| Refunds | `order.refunds[].refund_line_items` matched by `line_item_id` |
| Net sales | gross − discounts − refunds |
| Shipping | `total_shipping_price_set` (minus shipping refunds), allocated per line |
| Duties / additional fees | order-level amounts, allocated per line |
| Taxes | line `tax_lines` minus refunded tax |
| **Total sales** | net + shipping + duties + fees + taxes |

Exclusions (Shopify sales-report parity): **cancelled orders**, **test orders**, and
**gift card line items** (gift card sales are liabilities, not sales) are skipped and
reported in the job result as `rows_skipped`.

**Row identity:** `row_hash` = sha256 of
`company | location_tag | day | sku | product_name | shop_domain | source` — shop_domain
is included so two shops mapped to the same SILO location can't overwrite each other's rows.

**Refunds (Shopify report / BR parity):** refunds are NOT netted into the original
order's day. Each refund emits negative rows dated by its `processed_at` date —
per-SKU return rows (negative qty, `total_refunds` = merchandise subtotal, negative
taxes), plus `[Shipping]` and `[Refund discrepancy]` rows for order-level pieces.
Refund rows are hashed per order + refund date + sku, carry `total_orders = 0`, and
are **additive-only** (Shopify refunds are immutable): day rebuilds delete and
regenerate only sales rows (`total_orders > 0`) and leave refund rows in place.

**Incremental sync** fetches orders by `updated_at_min` (not `created_at_min`) so refunds,
fulfillments, edits, and cancellations on older orders are picked up. Every affected
order-date's sales rows are rebuilt in full (delete + reinsert scoped to that shop +
source + dates), so day aggregates never drift; new refunds upsert as dated rows.

**History imports** over-fetch one UTC day per window and keep only fully-covered
shop-local dates, so chunk-boundary days aren't overwritten with partial aggregates.

After changing this logic, **re-run a sales history import** from Integrations so existing rows are upserted with corrected amounts.

---

## One-time setup (per company)

### 1. Connect Shopify (UI)

There are three ways a store connects, and which one works depends on who owns the store
(Shopify rules, measured onboarding Bat Nutz on 2026-09-27):

| Store | How | Token |
|-------|-----|-------|
| In Baseballism's Shopify organization | **Connect with Shopify** (OAuth, the legacy custom-distributed app) | Never expires |
| Any other store, today | **Connect with your store's own app**: the store owner creates an app in the Shopify **Dev Dashboard** while signed in to THEIR organization, gives it the 8 read scopes below, installs it, adds `read_all_orders` in a second version and installs again, and pastes its client ID + secret into Integrations | SILO mints a 24-hour token (client-credentials grant) and refreshes it before every sync |
| Any store, once SILO's public app passes Shopify review | **Connect with Shopify** (the public app, used automatically once `SHOPIFY_PUBLIC_CLIENT_ID` / `SHOPIFY_PUBLIC_CLIENT_SECRET` are set) | Never expires |

A pasted `shpat_` token still works for a store that already has one, but Shopify stopped letting new
stores create "Develop apps" custom apps on 2026-01-01, so it is tucked behind a disclosure.

The 8 scopes (`PUBLIC_SCOPES` in `scripts/lib/shopify-auth-lib.mjs`): `read_orders`, `read_products`,
`read_inventory`, `read_locations`, `read_shopify_payments_payouts`, `read_draft_orders`,
`read_reports`, `read_publications`. **`read_all_orders` is deliberately absent from the PUBLIC app** until
Shopify grants it: without it the Admin API returns only the last 60 days of orders, and the Test button
says so rather than letting a store look fully backfilled. **A store's own Dev Dashboard app is told to
add it** (Integrations' setup guide, `SHOPIFY_OWN_APP_SCOPES` in `v2/integration-guides.js`), **in a second
version**: the Dev Dashboard rejects `read_all_orders` on a brand-new app ("Contains invalid scopes") and
accepts it once the app has been installed, after which the store must Install the app again to approve
it (State Forty Eight, 2026-10-13, the only order verified). There is no access-request form for a
store-owned app: that app is
custom-distributed in the store's own organization, the same kind as Baseballism's legacy app, which holds
`read_all_orders` and backfills full history. `shopify-connect-dev-app` takes whatever scopes the app
was given, so nothing server-side changes. A history import over 60 days on a store without it asks
first, since it would otherwise "complete" holding 60 days.

The client secret is stored in `shopify_client_credentials`, which no browser can read (RLS on, no
policy, no grant) -- `shopify_connections` is readable by every company member, so the secret is not
on it. Deleting the connection deletes the secret. The Admin API token itself stays on `shopify_connections`, but its
`access_token` column is not granted to members (column privilege), so only the service role reads it.
A store's token and its app credentials are saved in one transaction, so a failed save never leaves a
token from one app beside another app's secret.

Then:

1. Log in → pick company
2. Open **Settings → Integrations** (`/v2/integrations.html`) and connect by one of the routes above
3. Confirm **all sync scopes granted** (green + no scope warning)

#### Rolling out 20260928120000 (order matters)

The migration withholds `access_token` from members, so anything still reading it as the caller
breaks the moment it applies. Do it in three phases; nothing here is atomic, and each phase is
safe to stop after:

1. **Merge, and deploy `test-shopify-connection` + `shopify-sync-run`.** Both read the token only as
   the service role and work on either side of the migration; the Integrations page falls back to
   the pre-migration columns (`42703` / `PGRST204`) until it runs.
2. **Apply the migration**, then run `verify_v2_schema.sql` (the `shopify_client_credentials` row
   must read `ok`).
3. **Deploy `shopify-oauth-start`, `shopify-oauth-callback`, `shopify-connect-dev-app`,
   `shopify-compliance-webhook`.** These write the new columns or call the new functions, so they
   need phase 2. Until then "Connect with your store's own app" returns an error; nothing else
   changes.

`deploy-edge-function.yml` deploys `shopify-compliance-webhook` with `--no-verify-jwt` on every
path, `all` included: the plain `all` deploy is followed by a public redeploy of each function in
`NO_JWT_FUNCTIONS`. Shopify presents no Supabase JWT, so a JWT-verified deploy would reject every
privacy webhook before the handler ran.

#### Privacy (GDPR) webhooks

A public app must answer three mandatory webhooks. Point all three at
`https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/shopify-compliance-webhook` in the public
app's version settings. The function (deployed with `--no-verify-jwt`; the signature is the auth)
logs every request to `shopify_compliance_requests` and:

- `customers/data_request` -- recorded as `needs_response`; a person answers it. Check
  `shopify_orders`, `shopify_draft_orders` (notes and tags too), `shopify_customers`,
  `company_customer_profiles`, `affiliate_customer_social`, `affiliate_prospects` and any outreach to them,
  `shopify_attribution_orders` for their orders, `redo_returns` and `redo_return_items`, and this request log itself. Send the answer to the
  merchant only after Blake approves it.
  **Stay inside the requesting store:** take the shop from the signed request, find its company, and look
  up rows by that company, that `shop_domain` and the request's customer and order ids, never by email
  alone. `company_customer_profiles`, `affiliate_customer_social` and `affiliate_prospects` cover all of a
  company's stores, so use them only to find records: rebuild the figures from that store's own orders, and
  ask Blake about any match that is not certain. The same limits apply to anything cleared by hand
- `customers/redact` -- erases every copy of the person for that store (`shopify_redact_customer`):
  customer record, profile, social match, customer-sourced prospect and Redo returns are deleted, and
  their orders and draft orders lose name, email and id. Sale amounts stay. A running sync cannot
  write them back. The log keeps ids, and earlier log entries that match by id or email lose their contact
  details. A request with no usable id, email or listed order (a phone number alone) is kept as sent and
  no later erasure matches it: a person finds the customer, deletes them, then clears that log entry's
  payload. That is a production write and needs Blake's approval
- `shop/redact` -- does the same for every customer of the store, in batches, answering 503 until done
  so Shopify's retry resumes it. No data is erased for a company that still has a live connection. The
  signing app's connections made before the uninstall are closed first, even when the company has another
  live one; a connection made since stays open
- `shop/redact` also opens a row in `store_deletion_requests`, due 30 days after the uninstall. Nothing
  else is deleted until a platform admin approves it; nothing alerts anyone that one is waiting. Steps:
  `supabase/README.d/2026-12-31-store-data-deletion.md`

### 2. Enable sync

Either toggle **API sync enabled** on the Integrations page, or run SQL:

```sql
update public.shopify_connections
set sync_enabled = true
where id = '<connection-uuid>'
  and company_entity_id = '<company-entity-uuid>';
```

Optional: set `history_days_default` (default 90) before first history import.

### 3. Map Shopify locations (recommended)

**From Integrations UI:** open **Map locations** on your connection. For each Shopify location, link an existing SILO location or create a new one (name, code, store type, domain). SILO stores the Shopify location id on `locations.shopify_location_id`.

After mapping, **re-run a sales history import** so existing `sales_by_day` rows pick up the correct `location_tag` (mapped locations use `location_code`; unmapped fall back to `{shop}_{name}`).

**Manual SQL** (optional):

```sql
update public.locations
set shopify_location_id = '123456789'  -- Shopify location id (numeric or gid://shopify/Location/…)
where company_entity_id = '<company-entity-uuid>'
  and location_code = 'ONL';
```

Unmapped Shopify locations fall back to `{shop}_{location_name}` tags.

**Sales location linking:** when Shopify omits `location_id` on orders (common for online stores), sales rows use your SILO mapping when the company has exactly one linked location. Product/SKU/amount metadata is unchanged. A fresh **history import** purges prior `shopify_api` sales rows for **that shop only** (`shop_domain`) so location tags refresh without wiping other stores.

**Multi-store companies:** Baseballism has one `company_entity_id` but many Shopify connections. History imports only purge/replace rows for the connection being imported — never the whole company.

---

## Run sync

### From Integrations UI (recommended for customers)

1. Settings → **Integrations** (admin, correct company selected)
2. Enable **API sync enabled** for nightly incremental job (optional)
3. **Sales history:** click **90d**, **365d**, or **730d** — imports run in **7-day windows** (edge CPU limit); keep the tab open until the progress bar completes. If you see **546**, click **Resume** — progress is saved.
4. **Inventory:** click **Sync now**
5. If a long import is interrupted, click **Resume** (or **Cancel** to abort)

Backfill progress is stored on the connection (`meta.history_backfill`) and in `sync_jobs`.

**Deploy:** `supabase functions deploy shopify-sync-run` after merge.

### Manual (GitHub Actions — ops / scheduled only)

1. Repo → **Actions** → **Shopify API Sync** → **Run workflow**
2. Inputs:
   - `sync_mode`: `incremental` (default), `history` (90d backfill), or `full` (history + inventory)
   - `company_entity_id` / `connection_id` — optional scoping
3. Watch job logs; inspect `sync_jobs` in Supabase for per-connection results

### Local

```bash
export SUPABASE_URL=...
export SUPABASE_SERVICE_ROLE_KEY=...

# Incremental (last ~2 days orders + inventory snapshot)
node scripts/shopify-sync.mjs

# 90-day history import for one company
SHOPIFY_SYNC_MODE=history \
SHOPIFY_ONLY_COMPANY_ID=<uuid> \
node scripts/shopify-sync.mjs

# Full first run: history + inventory
SHOPIFY_SYNC_MODE=full \
SHOPIFY_ONLY_CONNECTION_ID=<uuid> \
node scripts/shopify-sync.mjs
```

### npm script

```bash
npm run sync:shopify
```

---

## Verify

```sql
-- Recent jobs
select id, job_type, status, started_at, finished_at, result, error
from public.sync_jobs
order by started_at desc
limit 20;

-- Rows landed for a company
select count(*) from public.sales_by_day
where company_entity_id = '<uuid>' and source = 'shopify_api';

select count(*) from public.inventory_on_hand
where company_entity_id = '<uuid>' and source = 'shopify_api';
```

In the app: switch to the company → Inventory / Sales Verification should show data scoped to that entity only.

---

## Modes

| Mode | Sales | Inventory | Trigger |
|------|-------|-----------|---------|
| UI **90d / 365d / 730d** | Windowed history import | — | Integrations → edge function |
| UI **Sync now** | — | Snapshot | Integrations → edge function |
| `incremental` (GHA) | Orders since last sync | Snapshot | Nightly 11:00 UTC |
| `history` / `full` (GHA) | Windowed history | full only | Ops manual dispatch |

Window size: **30 days** per chunk (tunable via `chunk_days` in edge request). 730d ≈ 25 windows; UI loops automatically.

---

## Safety

- **Baseballism:** leave `sync_enabled = false` on all connections until Phase 5 cutover
- **Scopes:** connections with non-empty `scopes_missing` are skipped
- **Schedule:** workflow runs 11:00 UTC (after Sheets sync at 10:30 UTC)
- **No dual-write:** only connections with `sync_enabled=true` are processed

---

## Next (Phase 3+)

- Show `sync_jobs` history inline on Integrations
- `entities.meta.integrations.shopify` company-level flag
- Baseballism online-only cutover from Sheets

## The freshness invariant: yesterday is always complete, today may be partial

That is the contract, stated deliberately in Pacific terms. Today being partial is fine and
expected; YESTERDAY being partial is a bug, because it is what every morning report reads.

Three things hold it up, and the first is the one that was missing:

**`runIncrementalSales` always rebuilds Pacific yesterday and today.** Which dates got rebuilt
used to be driven entirely by which orders came back as touched since the watermark. That is a
decent optimisation and a bad guarantee: once the watermark has advanced past an order, its
day is never recomputed and silently keeps whatever partial totals it had when last built. On
2026-08-31 that left 08-30 at $14,990 online against Shopify's own $18,245, and that day's
orders at essentially zero, across several successive SUCCESSFUL syncs -- nothing errored, the
job log was clean, and the number was simply wrong. Both days are now forced into the rebuild
set on every run, so yesterday converges to complete on the first run after Pacific midnight
and stays there.

**Day boundaries are Pacific, not UTC.** `isoDateOnly()` is UTC; use `pacificDateOnly()` for
anything deciding what "today" or "yesterday" is. Between 5pm and midnight Pacific the two
disagree, and a UTC "today" is already tomorrow -- which is how a run at 6:15pm Pacific came to
write that day as closed.

**The freshness check tests completeness, not presence.** A day counts as complete only once
its newest `synced_at` lands after that Pacific day ended. Present-but-partial reads healthy on
a `day_date`-only check, which is exactly how 08-30 passed twice while short six hours of sales.

The practical rule when touching any of this: **a day is a Pacific day, and a day is only done
when it was captured after it ended.**
