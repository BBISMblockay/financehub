/* ========================================================================
   SILO nav profiles — visibility only (no route guards, no data logic).
   Load before silo-chrome.js on Beacon pages.
   ======================================================================== */
(function (global) {
  /** @typedef {{ id: string, title?: string, entity_key?: string, meta?: object }} SiloCompany */

  /**
   * @param {SiloCompany | null | undefined} company
   * @returns {'grandfathered' | 'standard'}
   */
  function resolveNavProfile(company) {
    // The profile is the company's OWN DATA: entities.meta.nav_profile, set to
    // 'grandfathered' for Baseballism by 20261113040000. It used to be decided
    // here by `entity_key === 'baseballism'`, which is the company-specific
    // logic the project rule forbids -- a second workspace could never be
    // grandfathered without editing this file, and the literal said in shared
    // code which tenant SILO grew up in.
    //
    // No company resolved yet => 'standard', NOT 'grandfathered'. This used to
    // return 'grandfathered', and it was the one place SILO fell back to
    // Baseballism's configuration on missing tenant context. It matters because
    // getActiveCompany() reads sessionStorage, which is per-TAB, while the auth
    // session lives in localStorage -- so any user landing on a v2 page from a
    // bookmark or deep link is fully authenticated with NO cached company. A
    // second tenant's user in that state was served Baseballism's sidebar,
    // BBISM Receivables and all. No data leaked (RLS still scopes every query,
    // and the links render empty pages), but "another company's menu" is not
    // something a prospect should ever see, and the fallback is exactly the
    // silent-default-to-Baseballism pattern this codebase tries not to have.
    //
    // Failing to 'standard' is the same stance the grant-based nav unlocks
    // already take: the first paint shows the SMALLER menu, and silo-chrome.js
    // re-renders once it has resolved the real company (mount() calls
    // ensureActiveCompany). A grandfathered user on a deep link therefore sees
    // the standard menu for one frame instead of permanently seeing a menu that
    // belongs to someone else's company. An UNSET flag reads the same way, so
    // the flag's data load must land before this file ships -- that order is
    // the PR's own note, and the worst case is the smaller menu, never
    // someone else's.
    if (!company) return 'standard';
    const metaProfile = company.meta && company.meta.nav_profile;
    if (metaProfile === 'grandfathered' || metaProfile === 'standard') return metaProfile;
    return 'standard';
  }

  // Departments that see finance-sensitive links. Employee-facing forms
  // (Payment Request) are NOT gated — everyone submits those. Nav hiding is
  // UX only; the data itself is gated by department-aware RLS.
  const ACCOUNTING_PAGES = [
    ['finance/accounting-home','Overview','accounting.html'],
    ['finance/month-end','Month-end','accounting-month-end.html'],
    // Margin (2026-12-06, Blake: "probably just in finance or reports"). It is
    // where a sold product's margin is read and the cost behind it is settled,
    // so it belongs with the money pages rather than beside the PO costing
    // screen that only ever sees what was bought.
    ['finance/product-margin','Margin','product-margin.html'],
    ['finance/card-coding','Transactions','transactions.html'],
    ['finance/invoicing','Invoicing','invoicing.html'],
    ['finance/accounting-export','Shopify journal','accounting-export.html'],
    // Reports opens SILO's own statements (2026-11-26). The connected ledger's
    // reports stay one click away at qbo-reports.html, linked from that page.
    ['finance/qbo-reports','Reports','silo-books.html'],
    // QuickBooks sync (2026-11-28): the page shipped at its own address and
    // is finance-gated like every other tab here. It is not in the strip's
    // PRIMARY list, so it lands in the More dropdown rather than widening the
    // row.
    ['finance/qbo-sync','QuickBooks sync','quickbooks-sync.html'],
    ['finance/schedules','Schedules','schedules.html'],
    ['finance/fixed-assets','Fixed assets','fixed-assets.html'],
    ['finance/books','Books & setup','accounting-books.html'],
    ['finance/cash-forecast','Cash forecast','cash-forecast.html'],
  ];

  // ── Workspace Settings ────────────────────────────────────────────────
  // The customer-facing settings area, drawn as one tab strip by
  // workspace-settings.js exactly as ACCOUNTING_PAGES is drawn by
  // accounting-suite.js. These are REAL pages at their own URLs, not panels in
  // a single-page shell: /v2/integrations.html and /v2/billing.html are the
  // pages that already existed, so every bookmark and every link into them
  // keeps working and there is no second implementation of either.
  //
  // Nothing here is a permission boundary. Each page carries its own gate
  // (is_admin_user() for connection secrets, is_owner_admin_of_active_company()
  // for company settings, is_admin() for the team RPCs) and RLS is what
  // actually decides.
  const WORKSPACE_SETTINGS_PAGES = [
    ['settings/company','Company','settings-company.html'],
    ['settings/modules','Silo Modules','settings-modules.html'],
    ['settings/team','Team','settings-team.html'],
    ['settings/integrations','Integrations','integrations.html'],
    ['settings/billing','Billing','billing.html'],
    ['settings/notifications','Notifications','settings-notifications.html'],
    ['settings/connect-ai','Connect AI','settings-connect-ai.html'],
  ];

  // The SEO suite, drawn as one tab strip by seo-suite.js exactly as the
  // settings and accounting strips are: REAL pages at their own URLs. Studio
  // first -- it is where the work happens; Search performance and Keywords are
  // the reports behind it. One 'SEO' sidebar row replaces a row per page.
  const SEO_SUITE_PAGES = [
    ['seo/studio','Studio','seo-studio.html'],
    ['seo/performance','Search performance','seo-overview.html'],
    ['seo/keywords','Keywords','seo-keywords.html'],
    ['seo/tasks','Tasks','seo-tasks.html'],
  ];

  // The Ad Studio suite (2026-10-13), drawn by marketing-suite.js exactly as
  // the strips above: REAL pages at their own URLs, one sidebar row. Ad Studio
  // first -- it holds the baselines and the idea bank an idea starts from --
  // then the test record and the schedule that idea ends up in. One
  // destination for marketing's own work, which is how Sammie's mockup reads
  // it, rather than a sidebar row per page.
  // The fourth element is the OPTIONAL profiles list for that tab alone: a tab
  // without one shows wherever the row does. The Schedule tab is
  // Baseballism-only for now (Blake, 2026-10-13) while the page is shaped
  // around how Baseballism schedules, so the row stays on both profiles and
  // only the tab narrows. Discovery only -- the schedule's own RLS is the
  // boundary, and a direct URL is not a leak.
  const AD_STUDIO_SUITE_PAGES = [
    ['ads/studio','Ad Studio','ad-studio.html'],
    ['ads/testing','Schedule','marketing-ops.html',['grandfathered']],
  ];

  // The Performance suite (2026-11-11), drawn by performance-suite.js: the four
  // places marketing results are READ, as one sidebar row with a tab strip of
  // REAL pages at their existing URLs. Nothing is merged: each page keeps its
  // own numbers, and the fourth element says which revenue figure that page is
  // built on, because the four do not agree and must not be added together.
  // Unlike the other strips, every tab here is ALSO a NAV_ITEMS row (marked
  // `tabOf`), so each tab's visibility is its row's own, unchanged gate, and
  // "Jump to" still finds every page by name. The sidebar simply does not draw
  // a `tabOf` row (sidebarSections below).
  //
  // The Marketing Report (wow-report.html) left this strip and the sidebar on
  // 2026-12-04 (Blake: "remove wow report from menu, i don't think its being
  // used"). The PAGE is untouched and still answers at /v2/wow-report.html --
  // nav is UX only, RLS is the boundary -- it is simply no longer offered.
  const PERFORMANCE_ROW = 'reports/marketing-overview';
  const PERFORMANCE_SUITE_PAGES = [
    ['reports/marketing-overview','Overview','marketing-overview.html','Shopify net sales'],
    ['reports/silo-attribution','Attribution','silo-attribution.html','Last click'],
    // One Marketing destination (2026-11-13, Blake: "marketing sub
    // performance, all tabbed"). Ad Studio and SEO join the strip as tabs of
    // the same row; each keeps its own URL, its own gate and its own inner
    // strip (AD_STUDIO_SUITE_PAGES / SEO_SUITE_PAGES), which draws underneath
    // this one on those pages.
    ['reports/ad-studio','Ad Studio','ad-studio.html','Meta ad results'],
    ['reports/seo','SEO','seo-studio.html','Google Search Console'],
  ];

  // The four remaining one-row suites (2026-11-13, Blake: "solid
  // consolidations makes menu less overwhelming"). Same mechanism as
  // Purchasing and the Performance strip: every tab below is ALSO a NAV_ITEMS
  // row marked `tabOf`, so its gate, its URL and its "Jump to" entry are
  // exactly what they were -- the sidebar simply draws one row instead of
  // three. Nothing is merged and no page moves.
  //
  // `row` is the sidebar row the suite collapses into, and the first page is
  // always that row's own page. A tab is shown only when
  // navSectionsForCompany() returns its row, so TikTok Live Schedule and the
  // whole Team suite stay grandfathered-only exactly as before.
  // A collapsed row is named after the SUITE, not after the page it opens
  // (Blake, 2026-11-13: 'planning showing "task manager" then that being
  // calendar tabs is wild choice'). The row says Planning, Requests,
  // Inventory or Team; the page it lands on is the first tab, which keeps its
  // own name (Tasks, Payment Request, Inventory Manager, Performance
  // Reviews). Same shape as the Purchasing row.
  const SUITES = [
    {
      // Home and the workspace-level pages beside it (2026-11-16). Home gets
      // the same Overview-plus-tabs shape as Accounting, Marketing, Purchasing
      // and Inventory, so the way into "my account" things is a strip on the
      // page rather than a hunt through the menu.
      //
      // Start collapses to ONE row like every other suite (Blake, 2026-11-16:
      // "my profile and help ... are available if your in the tabbed suite, so
      // don't wanna duplicate menu names and dropdowns"). My Profile, Help and
      // Setup are `tabOf` rows: each keeps its own gate, URL and "Jump to"
      // entry, and is reached through the strip on Home rather than from a
      // second place in the menu. The one sidebar row then has no group left
      // to expand, so it is drawn as a direct link to Home.
      key: 'start',
      label: 'Home',
      row: 'finance/menu',
      pages: [
        ['finance/menu', 'Overview', '/v2/finance.html'],
        ['start/setup', 'Setup', '/v2/setup-checklist.html'],
        ['people/profile', 'My Profile', '/v2/profile.html'],
        ['start/help', 'Help', '/v2/help.html'],
      ],
    },
    {
      key: 'inventory',
      label: 'Inventory',
      // Overview first (2026-11-16), the same shape as Accounting, Marketing
      // and Purchasing: the suite opens on what you hold, and the workbench
      // keeps its own name as the next tab and its own URL.
      row: 'inventory/overview',
      pages: [
        ['inventory/overview', 'Overview', '/v2/inventory-overview.html'],
        ['inventory/workboard', 'Inventory Manager', '/v2/inventory.html'],
        ['inventory/products', 'Products', '/v2/products.html'],
        ['purchasing/product-studio', 'Product Studio', '/v3/product-workflow.html'],
      ],
    },
    {
      key: 'requests',
      label: 'Requests',
      row: 'finance/payment-request',
      pages: [
        ['finance/payment-request', 'Payment Request', '/v2/purchase_request2.html'],
        ['finance/request-manager', 'Request Manager', '/v2/request_manager.html'],
        ['finance/mailroom', 'Mailroom', '/v2/mailroom.html'],
      ],
    },
    {
      // The Org calendar stays a tab of Calendar, switched inside the two
      // calendar pages by their own `.cal-switch` markup, so it is not
      // repeated here: both pages mount active:'planning/calendar' and this
      // strip marks Calendar current on either of them.
      key: 'planning',
      label: 'Planning',
      // Calendar is the first tab and the page the row lands on, and Tasks is
      // last (Blake, 2026-11-16: 'planning goes to tasks as first tab, let's
      // make that last tab, calendar first').
      row: 'planning/calendar',
      pages: [
        ['planning/calendar', 'Calendar', '/v2/launch-calendar.html'],
        ['planning/live-schedule', 'TikTok Live Schedule', '/v2/live-schedule.html'],
        ['planning/tasks', 'Tasks', '/v2/tasks.html'],
      ],
    },
    {
      key: 'team',
      label: 'Team',
      row: 'team/reviews',
      pages: [
        ['team/reviews', 'Performance Reviews', '/v2/reviews.html'],
        ['team/my-review', 'My Reviews', '/v2/my-review.html'],
        ['team/comp-requests', 'Compensation', '/v2/comp-requests.html'],
      ],
    },
  ];

  // The Purchasing suite (2026-11-12), drawn by purchasing-suite.js: the five
  // purchasing surfaces as one sidebar row with a tab strip of REAL pages at
  // their existing URLs. Nothing is merged and nothing moves: po-builder.html,
  // po-costing.html, po-report.html and factories.html keep their own URLs,
  // bookmarks and deep links, and the only new page is the Overview.
  //
  // As in the Performance strip, every tab is ALSO a NAV_ITEMS row (marked
  // `tabOf`), so each tab's visibility is its row's own gate with no second
  // copy of it, and "Jump to" still finds every page by name. The sidebar
  // simply does not draw a `tabOf` row (sidebarSections below).
  //
  // Order is the order of the work: the overview, then building a PO, then
  // what is coming in, then what it cost, then who makes it.
  const PURCHASING_ROW = 'purchasing/home';
  const PURCHASING_SUITE_PAGES = [
    ['purchasing/home', 'Overview', 'purchasing.html'],
    ['purchasing/po-builder', 'PO Builder', 'po-builder.html'],
    ['purchasing/po-report', 'PO Report', 'po-report.html'],
    ['purchasing/shipments', 'Shipments', 'shipments.html'],
    ['purchasing/po-costing', 'Landed Cost', 'po-costing.html'],
    ['purchasing/factories', 'Factories', 'factories.html'],
  ];

  // The Revenue projection suite (2026-11-13), drawn by projections-suite.js:
  // the projection and the scenarios built on it as ONE sidebar row with a two
  // tab strip. Blake: "Revenue projection and planning scenarios should go
  // under accounting in menu ... rev proj (tabbed with planning scenario not as
  // own tab in finance)". Both pages keep their own URL and bookmarks; only
  // where they are FOUND moves, from Planning into Finance.
  //
  // Same mechanism as the Performance and Purchasing strips: each tab is also
  // a NAV_ITEMS row (marked `tabOf`), so its visibility is its row's own gate
  // with no second copy, and "Jump to" still finds both pages by name.
  const PROJECTIONS_ROW = 'planning/revenue-projections';
  //
  // 2026-11-28: both tabs open the rebuilt pages (projections-v2.html and
  // planning-scenarios-v2.html). The ids do not change, so every gate, the
  // module switch and "Jump to" behave exactly as before -- only the page a
  // row opens moved. The previous pages stay live and untouched at
  // projections.html and planning-scenarios.html, so a revert is this edit
  // backwards and nothing else.
  const PROJECTIONS_SUITE_PAGES = [
    ['planning/revenue-projections', 'Revenue projections', 'projections-v2.html'],
    ['planning/scenarios', 'Scenarios', 'planning-scenarios-v2.html'],
  ];

  const FINANCE_DEPTS = ['exec', 'finance'];

  // profiles.role values that see exec-only links (e.g. Ask SILO during its
  // soft launch). Same simplified profile-role check used client-side for
  // silo_chat_notes write access (review-templates.html, silo-chat.html) --
  // UX only, not a security boundary; membership owner_admin isn't checked
  // here the way the real is_exec_or_owner() RLS gate checks it.
  const EXEC_ROLES = ['owner', 'owner_admin', 'executive'];

  // profiles.role values that see admin-only links (e.g. Integrations,
  // which reads connection secrets gated server-side by is_admin_user() --
  // see 20260814000000_lock_connection_secrets_to_admin.sql). UX only, same
  // caveat as EXEC_ROLES: the real boundary is RLS, not this list.
  const ADMIN_ROLES = ['owner', 'owner_admin', 'admin', 'executive'];

  // Existing sales pages now live in SILO Reports. `profiles` says which
  // workspaces' library lists each one (absent = grandfathered only). Four are
  // offered to standard workspaces too (Blake, 2026-10-13): every one reads
  // sales_by_day through company-scoped RLS, and SILO's shared system reports
  // have no equivalent. Daily Sales Trend and Top Sellers stay grandfathered:
  // standard workspaces already get Daily Sales / Sales vs Last Year and Top
  // Products. Listing is discovery only; each URL already works for anyone.
  const SALES_REPORT_PAGES = [
    {
      id: 'reports/sales-overview',
      profiles: ['grandfathered', 'standard'],
      title: 'Sales Performance Overview',
      href: '/v2/bi-sales-overview.html',
      description: 'Compare sales performance across locations and periods.'
    },
    {
      id: 'reports/daily-trend',
      profiles: ['grandfathered'],
      title: 'Daily Sales Trend',
      href: '/v2/bi-daily-trend.html',
      description: 'Explore daily sales with prior-year comparisons and a seven-day average.'
    },
    {
      id: 'reports/top-sellers',
      profiles: ['grandfathered'],
      title: 'Top Sellers',
      href: '/v2/bi-top-sellers.html',
      description: 'Rank products by sales alongside stock, velocity and days of cover.'
    },
    {
      id: 'reports/product-types',
      profiles: ['grandfathered', 'standard'],
      title: 'Product Type Performance',
      href: '/v2/bi-product-types.html',
      description: 'Compare product categories by month, then drill into their products.'
    },
    {
      id: 'reports/product-search',
      profiles: ['grandfathered', 'standard'],
      title: 'Product Search',
      href: '/v2/bi-product-search.html',
      description: 'Find sales by product name or SKU, with store and month breakdowns.'
    },
    {
      id: 'reports/sales-report',
      profiles: ['grandfathered', 'standard'],
      title: 'Sales Report',
      href: '/v2/sales-verification.html',
      description: 'Inspect sales records and filter exceptions such as blank SKUs or negative net sales.'
    }
  ];

  /**
   * profiles: which nav profiles include this link
   * departments: user departments that see this link (absent = everyone;
   *              a null/unresolved department shows everything, an unlisted
   *              one hides the link)
   * roles: profiles.role values that see this link (absent = everyone;
   *        a null/unresolved role shows everything, same fail-open
   *        behavior as departments -- avoids hiding links before the
   *        profile fetch lands)
   * grantTable: name of a table where a caller-visible row
   *             (select ... where user_id = auth.uid()) also unlocks this
   *             link even if `roles` doesn't match -- e.g. silo_chat_managers,
   *             so someone granted Ask SILO access via backend.html sees the
   *             link without needing an exec/owner profiles.role. Resolved
   *             async (silo-chrome.js) since it needs a DB round trip, same
   *             timing as departments; unlike departments this fails CLOSED
   *             (no extra visibility) if the check errors or hasn't run yet
   *             -- `roles` already decided "no" and this can only add a "yes".
   * requiresGrant: with grantTable, makes the grant the ONLY way in: the link
   *             is hidden until the row is read back, and no role, department
   *             or unresolved-profile fail-open can show it. Use for anything
   *             outside the workspace's own scope (platform_admins).
   * sectionStandard: optional section label for standard profile
   * labelStandard: optional link label for standard profile
   * rolesStandard: optional role gate for standard profile, overriding roles
   * featured: optional; a section whose only visible row is featured is drawn
   *           as one accented direct link instead of an expandable group
   *           (presentation only, silo-chrome.js)
   */
  const NAV_ITEMS = [
    { id: 'finance/menu', section: 'Start', label: 'Home', href: '/v2/finance.html', profiles: ['grandfathered', 'standard'], phoneTab: { key: 'home', label: 'Home', order: 1 } },
    // Ask SILO is its own top-level section, right after Start, on both
    // profiles (Blake, 2026-10-08) -- the same shape as Accounting: a section
    // whose one row carries its name. It used to sit inside Reports /
    // Insights. Same people see it as before: exec/owner, or a
    // silo_chat_managers grant. Nav is discovery only -- silo-chat checks
    // company membership and AI credits itself. The id stays
    // reports/silo-chat so the page's active marker keeps working. Its place
    // in the grandfathered menu comes from this row's position (that order is
    // first-seen), and in the standard menu from STANDARD_SECTION_ORDER.
    // featured: the sidebar draws this one-row section as a single accented
    // link (no expand step) so it stands out (Blake, 2026-10-08). Styling
    // only -- the same visibility filter applies.
    { roles: EXEC_ROLES, grantTable: 'silo_chat_managers', id: 'reports/silo-chat', section: 'Ask SILO', label: 'Ask SILO', href: '/v2/silo-chat.html', profiles: ['grandfathered', 'standard'], featured: true, phoneTab: { key: 'ask', label: 'Ask', order: 2 } },
    // Today (20261211090000): the suite's board -- what SILO already looked at
    // before anyone opened a page, composed from silo_board_blocks and read
    // under the viewer's own RLS. It is a SECOND DOOR, never a replacement:
    // every row on it names and opens the page that owns the work.
    //
    // NOT DRAWN IN THE SIDEBAR. Blake, 2026-12-11: "Don't want in nav." So this
    // is a `tabOf` row, exactly as Routines is: the menu is UNCHANGED, and the
    // row exists only so the page is not orphaned -- "Jump to" can find it by
    // name and the active marker works when it is open. tabOf Home rather than
    // Ask SILO because Home carries no gate: the board is for everyone who can
    // read rows, and Ask SILO's row is exec/owner or a silo_chat_managers
    // grant. No phoneTab either.
    { id: 'start/today', section: 'Start', label: 'Today', href: '/v2/today.html', profiles: ['grandfathered', 'standard'], tabOf: 'finance/menu', unlisted: true },
    // Routines (20261208230000): the cards somebody keeps, and the log of what
    // the clock did with them. A `tabOf` row, so the sidebar is UNCHANGED --
    // Ask SILO stays the single accented link it was asked to be (featured
    // above draws a one-row section that way, and a second drawn row here
    // would turn it back into an ordinary expandable group). The page is
    // reached from Ask SILO's own header, and this row is what gives it the
    // same gate and keeps "Jump to" able to find it by name.
    { id: 'people/profile', section: 'Start', label: 'My Profile', href: '/v2/profile.html', profiles: ['grandfathered', 'standard'] , tabOf: 'finance/menu'},
    { id: 'start/help', section: 'Start', label: 'Help', href: '/v2/help.html', profiles: ['grandfathered', 'standard'] , tabOf: 'finance/menu'},
    // Standard-profile only, and admin-only within that. Baseballism is years
    // past needing it, and a permanent "Setup" row on a fully configured
    // company is the kind of clutter nobody removes later. A new tenant's
    // owner lands here straight out of company creation; the row is how they
    // find their way back. It stays visible after every step is green --
    // hiding it on completion would mean the one page that explains WHY the
    // sales pages are empty disappears exactly when someone goes looking.
    { roles: ADMIN_ROLES, id: 'start/setup', section: 'Start', label: 'Setup', href: '/v2/setup-checklist.html', profiles: ['standard'] , tabOf: 'finance/menu'},


    { departments: FINANCE_DEPTS, id: 'finance/accounting', section: 'Finance', label: 'Accounting', href: '/v2/accounting.html', profiles: ['grandfathered', 'standard'] },
    // BBISM Receivables left the nav 2026-10-20 (Blake) and the PAGE was retired
    // 2026-11-11: same stale Google Sheets story as WPV above. Its tables
    // (ar_customers / ar_invoices) were written only by the retired sheet sync and
    // froze on 2026-10-12; open receivables come from the Shopify sync, on the
    // Wholesale Tracking dashboard. /v2/baseballismwholesale.html is now a stub
    // redirect. The ar_* tables were NOT dropped -- the pre-2026-05 wholesale
    // history, collections queue and contact log are read through Reports /
    // Ask SILO / MCP instead of a page of their own.
    // Invoicing lives inside ACCOUNTING_PAGES rather than duplicating a
    // sidebar destination. The page/Stripe function retain their finance
    // authorization; workspace navigation is never the security boundary.

    // Customer onboarding and Connect routing are deployed. Keep discovery
    // aligned with the finance authorization used by the page's RPCs.
    { departments: FINANCE_DEPTS, id: 'finance/customers', section: 'Finance', label: 'Customers', href: '/v2/customers.html', profiles: ['grandfathered', 'standard'] },

    // Revenue projection sits in Finance, not Planning, and the scenarios are
    // a TAB of it rather than a row of their own (Blake, 2026-11-13). The ids
    // keep their `planning/` prefix: they are what every page mounts, what the
    // module map and "Jump to" index, and renaming them would move a URL for
    // no gain. The id is a key, not the menu it appears in.
    { id: 'planning/revenue-projections', section: 'Finance', label: 'Revenue projections', href: '/v2/projections-v2.html', profiles: ['grandfathered', 'standard'] },
    { id: 'planning/scenarios', section: 'Finance', label: 'Planning scenarios', href: '/v2/planning-scenarios-v2.html', profiles: ['grandfathered', 'standard'], tabOf: PROJECTIONS_ROW },

    // Requests (AP intake/approval + mail handling) was split out of
    // Accounting once that section reached nine items and stopped reading as
    // a section at all. Mail Intake is reached from the Mailroom page (not a
    // separate nav row); both are "things that came in and need routing."
    // The nav is an accordion with one section open at a time, so this costs
    // no height -- opening Requests collapses Accounting.
    //
    // sectionStandard stays 'Finance' on purpose. A section name absent
    // from STANDARD_SECTION_ORDER is DROPPED for standard-profile companies,
    // so renaming it here without adding it there would make these links
    // vanish for every company but this one. Standard profile already reads
    // all four of these as one 'Finance' bucket, so this change is
    // grandfathered-only.
    // WPV Receivables removed 2026-08-16 — stale Google Sheets flow, page retired.
    // Promoted 2026-09-22 (Blake): the assisted intake that shipped as
    // "Payment Request 2 · Beta" is now THE Payment Request, and the only
    // one in the menu. The original form is renamed "Payment Request 2" and
    // stays at /v2/purchase_request.html, reachable from the promoted page's
    // header link but deliberately NOT a nav row (Blake, same day). URLs are
    // unchanged -- purchase_request2.html is the promoted page -- because six
    // inbound links, bookmarks and the docs name them, and the nav is what
    // people click. Swapping the files would buy nothing but broken links.
    { id: 'finance/payment-request', section: 'Requests', sectionStandard: 'Finance', label: 'Requests', href: '/v2/purchase_request2.html', profiles: ['grandfathered', 'standard'] },
    // logistics added alongside FINANCE_DEPTS so that department can still
    // see Request Manager to track payment requests they submitted --
    // RLS (payment_requests_active_select) already lets anyone see their
    // own created_by rows regardless of department; this just keeps the
    // nav link (and dept-guard.js on the page itself) from hiding it.
    { departments: [...FINANCE_DEPTS, 'logistics'], id: 'finance/request-manager', section: 'Requests', sectionStandard: 'Finance', label: 'Request Manager', href: '/v2/request_manager.html', profiles: ['grandfathered', 'standard'] , tabOf: 'finance/payment-request' },
    { departments: FINANCE_DEPTS, id: 'finance/mailroom', section: 'Requests', sectionStandard: 'Finance', label: 'Mailroom', href: '/v2/mailroom.html', profiles: ['grandfathered', 'standard'] , tabOf: 'finance/payment-request' },
    // Travel Report removed 2026-08-16 — stale Google Sheets dashboard, page retired.

    // One nav row for both calendars (2026-11-11, Blake): "Calendar" is the
    // sidebar row and the Org calendar is a TAB of it (`tabOf`, same mechanism
    // as the Performance suite above) -- it stays a row here so its gate and
    // its "Jump to" entry are what they were, and only the sidebar skips it.
    // The tab strip itself is plain markup on each page (`.cal-switch`): the
    // two views are separate Pattern-1 pages with their own data layers, so
    // each keeps its own URL, deep links and bookmarks. Both mount chrome with
    // active:'planning/calendar', so the one row highlights on either tab.
    // The Calendar row is the one the sidebar DRAWS, so it carries the suite's
    // name ('Planning'); each tab keeps its own name in the strip, from SUITES.
    { id: 'planning/calendar', section: 'Planning', label: 'Planning', href: '/v2/launch-calendar.html', profiles: ['grandfathered', 'standard'] },
    { id: 'planning/org-calendar', section: 'Planning', label: 'Org calendar', href: '/v2/calendar.html', profiles: ['grandfathered', 'standard'], tabOf: 'planning/calendar' },
    { id: 'planning/live-schedule', section: 'Planning', label: 'TikTok Live Schedule', href: '/v2/live-schedule.html', profiles: ['grandfathered'] , tabOf: 'planning/calendar' },
    { id: 'planning/tasks', section: 'Planning', label: 'Tasks', href: '/v2/tasks.html', profiles: ['grandfathered', 'standard'] , tabOf: 'planning/calendar' },

    { id: 'team/reviews', section: 'Team', label: 'Team', href: '/v2/reviews.html', profiles: ['grandfathered'] },
    { id: 'team/my-review', section: 'Team', label: 'My Reviews', href: '/v2/my-review.html', profiles: ['grandfathered'] , tabOf: 'team/reviews' },
    // Ungated on purpose: any manager can submit a request for their own
    // reports; the Finance Queue tab inside the page self-hides for
    // non-finance via an RPC check (current_user_can_manage_comp_requests()),
    // same "nav shows it to everyone, the page/RLS narrows what's actually
    // usable" shape as Payment Request / Request Manager above.
    { id: 'team/comp-requests', section: 'Team', label: 'Compensation', href: '/v2/comp-requests.html', profiles: ['grandfathered'] , tabOf: 'team/reviews' },

    // Product Studio (2026-09-30): where an Ask SILO concept is confirmed and
    // marked Ready for PO, then becomes a Draft PO. Replaces the Product
    // Concepts page (now a forward). Ungated like PO Builder: reading is
    // company-wide, and every write is refused server-side without
    // po_builder_can_write().
    // Hidden from the menu 2026-10-05 (page still reachable by URL). Back
    // for STANDARD workspaces only, under Product & inventory below (Blake,
    // 2026-10-06); Baseballism's menu stays without it for now.
    // One Purchasing sidebar row (2026-11-12). The four working pages are TABS
    // of it (`tabOf`, the Calendar and Performance mechanism), so each keeps
    // its own URL, its own row and its own gate, and the sidebar draws one row
    // instead of four. See PURCHASING_SUITE_PAGES above.
    { id: 'purchasing/home', section: 'Purchasing', label: 'Purchasing', href: '/v2/purchasing.html', profiles: ['grandfathered', 'standard'] },
    { id: 'purchasing/po-builder', section: 'Purchasing', label: 'PO Builder', href: '/v2/po-builder.html', profiles: ['grandfathered', 'standard'], tabOf: PURCHASING_ROW },
    { id: 'purchasing/po-costing', section: 'Purchasing', label: 'PO Landed Cost', href: '/v2/po-costing.html', profiles: ['grandfathered', 'standard'], tabOf: PURCHASING_ROW },
    { id: 'purchasing/po-report', section: 'Purchasing', label: 'PO Report', href: '/v2/po-report.html', profiles: ['grandfathered', 'standard'], tabOf: PURCHASING_ROW },
    { id: 'purchasing/shipments', section: 'Purchasing', label: 'Shipments', href: '/v2/shipments.html', profiles: ['grandfathered', 'standard'], tabOf: PURCHASING_ROW },
    { id: 'purchasing/factories', section: 'Purchasing', label: 'Factories', href: '/v2/factories.html', profiles: ['grandfathered', 'standard'], tabOf: PURCHASING_ROW },

    // The Inventory suite's sidebar row is its Overview (2026-11-16). The
    // workbench keeps its own row, its own URL and its own name as a tab.
    { id: 'inventory/overview', section: 'Inventory', sectionStandard: 'Product & inventory', label: 'Inventory', href: '/v2/inventory-overview.html', profiles: ['grandfathered', 'standard'] },
    { id: 'inventory/workboard', section: 'Inventory', sectionStandard: 'Product & inventory', label: 'Inventory Manager', href: '/v2/inventory.html', profiles: ['grandfathered', 'standard'], tabOf: 'inventory/overview' },
    { id: 'inventory/products', section: 'Inventory', sectionStandard: 'Product & inventory', label: 'Products', href: '/v2/products.html', profiles: ['grandfathered', 'standard'] , tabOf: 'inventory/overview' },
    { id: 'purchasing/product-studio', section: 'Product & inventory', label: 'Product Studio', href: '/v3/product-workflow.html', profiles: ['standard'] , tabOf: 'inventory/overview' },

    // The Marketing entries, ordered by how they are used rather than
    // alphabetically: the dashboard you watch, the tool you dig with.
    //
    // They drop their 'Marketing' prefix: the section header above them
    // already says MARKETING, so repeating it crowded out the word that
    // actually distinguishes each one.
    // Performance and Explorer are the customer-ready marketing surface: an
    // executive performance view and the drill-down explorer. Their queries
    // are company-scoped and their empty states explain what to connect, so
    // standard workspaces can discover them without inheriting Baseballism's
    // standalone Sales pages or the report-building tools.
    // The Marketing Report row was REMOVED 2026-12-04 (Blake: "remove wow
    // report from menu, i don't think its being used"). It was grandfathered-
    // only and nobody was opening it. /v2/wow-report.html still loads, with
    // its own auth and RLS, for anyone holding the URL or a saved link.
    // Silo Attribution is open to EVERY workspace (Blake, 2026-11-13: "lets
    // unlock attribution page if we are syncing well"). It was gated on
    // Baseballism's entity id as a pilot; the attribution sync has since run
    // for every connected store, and on 2026-11-13 all five syncing companies
    // were collected through the same day with the same two-day lag. The page
    // was always company-scoped -- it reads shopify_connections,
    // shopify_attribution_days and company_settings by the ACTIVE company and
    // nothing else -- so nothing about it was Baseballism-specific except the
    // gate. Its own guard still refuses an unresolved or switched company, and
    // the company id is shape-checked before it reaches the coverage probe.
    // ONE Marketing destination (2026-11-11): this is the sidebar row, and the
    // others are TABS of it (`tabOf`, see PERFORMANCE_SUITE_PAGES). They stay
    // rows here so their gates and their "Jump to" entries are exactly what
    // they were; only the sidebar skips them.
    //
    // The row is named for the SUITE, not for its first page (Blake,
    // 2026-11-16: 'marketing "performance" menu name should be "Marketing"').
    // It used to say Performance, which is the name of the page it opens --
    // the same mistake the Planning row made. Overview keeps that page's own
    // name inside the strip.
    { id: 'reports/silo-attribution', section: 'Marketing', label: 'Silo Attribution', href: '/v2/silo-attribution.html', profiles: ['grandfathered', 'standard'], tabOf: PERFORMANCE_ROW },
    { id: 'reports/marketing-overview', section: 'Marketing', label: 'Marketing', href: '/v2/marketing-overview.html', profiles: ['grandfathered', 'standard'] },
    // Past Meta ads as baselines and an idea bank measured against them
    // (2026-09-27). It launched behind the same exec gate the SEO row started
    // with -- who sees it first, not who may read it; RLS is the boundary.
    // Soft launch over 2026-10-13 (Blake): marketing is the page's actual
    // audience, and the roles/departments gates are AND-ed here, so there is
    // no "exec OR marketing" to write -- the row now carries no gate at all,
    // like its Performance and Explorer siblings. Nobody who could see it
    // loses it, and ad_ideas RLS (company-scoped, any member reads/writes)
    // is unchanged and remains the boundary. ad-studio.html has no
    // page-level role check, so this row was the whole gate.
    // ONE Ad Studio destination (2026-10-13), not a row per page: the schedule
    // (/v2/marketing-ops.html) is a TAB of it (AD_STUDIO_SUITE_PAGES above),
    // the same collapse as SEO, Accounting and Workspace settings.
    // silo-chrome.js maps any AD_STUDIO_SUITE_PAGES id onto this row. That tab
    // shipped as its own row for a few hours on 2026-10-13 and as "Testing &
    // schedule" until 2026-10-29, when the test record moved into the idea
    // bank (an idea in Testing names the element it is testing). The URL is
    // unchanged either way, so nothing that was linked to it breaks.
    { id: 'reports/ad-studio', section: 'Marketing', label: 'Ad Studio', href: '/v2/ad-studio.html', profiles: ['grandfathered', 'standard'] , tabOf: PERFORMANCE_ROW },
    // ONE SEO destination (2026-09-27), not a row per page: Studio, Search
    // performance and Keywords are TABS of it (SEO_SUITE_PAGES above), the
    // same collapse as Accounting and Workspace settings. silo-chrome.js maps
    // any SEO_SUITE_PAGES id onto this row. The gate is the union of the two
    // rows it replaces -- the exec soft-launch gate, OR a seo_approvers grant
    // (the person who may switch tracking on must be able to find it). Nav is
    // discovery only; every read is RLS, every approver write re-checked.
    { roles: EXEC_ROLES, grantTable: 'seo_approvers', id: 'reports/seo', section: 'Marketing', label: 'SEO', href: '/v2/seo-studio.html', profiles: ['grandfathered', 'standard'] , tabOf: PERFORMANCE_ROW },
    // Affiliate Studio (2026-11-10): one destination, tabs inside the page.
    // Same gate shape as SEO: execs, or an affiliate_program_managers grant.
    // Nav is discovery only -- RLS and can_manage_affiliate_programs() decide
    // every write. The affiliate-facing pages (join/portal/apply) are not in
    // the nav at all: affiliates are never SILO users.
    // Back in the sidebar as its own Marketing row (Blake, 2026-11-28: "Aff
    // studio needs a menu under marketing"); it was hidden from 2026-11-10
    // while the Studio was being built. A row of its own rather than a tab of
    // the Performance strip: the Studio is a destination with its own tabs
    // inside it, not another report.
    { roles: EXEC_ROLES, grantTable: 'affiliate_program_managers', id: 'marketing/affiliates', section: 'Marketing', label: 'Affiliate Studio', href: '/v2/affiliates/index.html', profiles: ['grandfathered', 'standard'] },

    // Both profiles discover shared reports and dashboards through Reports.
    // Standard workspaces discover Reports as admin-and-up (admins added
    // 2026-10-18, previously exec-only); custom
    // management remains an explicit Ask SILO route, and the builder stays
    // outside standard sections. Specialized v2 reports stay grandfathered-only.
    { rolesStandard: ADMIN_ROLES, id: 'reports/dashboards', section: 'Reports', sectionStandard: 'Insights', label: 'Reports', labelStandard: 'Reports', href: '/v3/dashboards.html', profiles: ['grandfathered', 'standard'], phoneTab: { key: 'reports', label: 'Reports', order: 3 } },
    { roles: EXEC_ROLES, id: 'reports/builder', section: 'Reports', label: 'Report builder', href: '/v3/report-builder.html', profiles: ['grandfathered', 'standard'] },
    // Hidden from nav for now -- redo_returns only covers a small, recent
    // slice of Shopify's actual refund volume (Redo doesn't see all refunds,
    // and there's no historical backfill yet). Page itself still works at
    // /v2/returns-overview.html; re-add this row once that's sorted out.
    // { id: 'reports/returns-overview', section: 'Sales', label: 'Returns & Exchanges', href: '/v2/returns-overview.html', profiles: ['grandfathered'] },


    // ONE Settings destination, not one row per settings page. Integrations
    // and Billing are TABS of it now (WORKSPACE_SETTINGS_PAGES above), and a
    // sidebar row per tab beside a tab strip is two navigations for one place
    // -- the same reason the seven accounting pages collapse to a single
    // 'Accounting' row. /v2/integrations.html and /v2/billing.html are
    // unchanged URLs, so every existing bookmark and in-app link still lands
    // on the same page; it simply now carries the strip and highlights this
    // row. silo-chrome.js maps any WORKSPACE_SETTINGS_PAGES id onto this one.
    //
    // Admin-only for discovery, the same approximation the Integrations row
    // carried before: that page displays connection secrets, RLS-gated to
    // is_admin_user() (20260814000000_lock_connection_secrets_to_admin.sql),
    // and each tab re-checks its own gate server-side. The landing tab is
    // Company because it is the one every workspace has something to say
    // about on day one.
    { roles: ADMIN_ROLES, id: 'settings/workspace', section: 'Settings', label: 'Workspace settings', href: '/v2/settings-company.html', profiles: ['grandfathered', 'standard'] },

    // ── Silo Admin: PLATFORM scope, not workspace scope ────────────────────
    // A company owner is not a platform admin. `requiresGrant` makes this row
    // visible ONLY once a platform_admins row for the caller has actually been
    // read back -- unlike `roles`, which fails OPEN while the profile fetch is
    // in flight, and would flash a platform link at every user on every deep
    // link. The page and every RPC behind it re-check is_platform_admin()
    // server-side; this row only decides who DISCOVERS it.
    //
    // Grandfathered (Baseballism) only, and absent from STANDARD_SECTION_ORDER
    // too (Blake, 2026-10-06): a customer workspace's menu never carries the
    // platform's own controls, even for a platform admin who is a member
    // there. Silo Admin is run from Baseballism; the URL still works.
    { requiresGrant: true, grantTable: 'platform_admins', id: 'platform/admin', section: 'Platform', label: 'Silo Admin', href: '/v2/platform-admin.html', profiles: ['grandfathered'] },

    // Billing has no sidebar row of its own by design -- it is the Billing tab
    // of Workspace settings above. Changing the plan needs owner_admin, which
    // stripe-billing enforces server-side. Settings rather than Accounting:
    // account administration, not part of anybody's close.
  ];

  // Standard-profile section order. A section missing from this list is
  // DROPPED for standard-profile companies (the grandfathered branch below
  // appends leftovers; this one does not) -- 'Sales' and 'Marketing' are
  // Sales remains listed as a safe landing place for a future canonical
  // dashboard/page, but no standalone Sales report is exposed today.
  const STANDARD_SECTION_ORDER = ['Start', 'Ask SILO', 'Insights', 'Finance', 'Marketing', 'Planning', 'Team', 'Purchasing', 'Product & inventory', 'Sales', 'Settings'];

  // ── Sidebar grouping and icons (presentation only) ───────────────────
  // Blake, 2026-12-03: "i like b flat list grouped with icons, and i think it
  // should be able to collapse into icons only bar". Two things follow, and
  // NEITHER changes what a row is or who may see it:
  //
  // 1. SIDEBAR_GROUPS maps SECTION names onto the four headers the sidebar
  //    draws. The headers are dividers, not buttons: every row under one is
  //    always visible, so nothing is two clicks and 'Finance' stops being the
  //    bucket everything landed in. A section missing from this list is drawn
  //    above the groups (Start, Ask SILO) or below them (Settings, Platform),
  //    which is where the fixed rows belong. Each item's own `section` is
  //    UNTOUCHED -- MODULES, Home's cards (home-nav.js reads data-section) and
  //    the module switches all key on it, so regrouping here moves pixels and
  //    nothing else.
  // 2. SIDEBAR_ICONS gives each sidebar ROW an icon, which is what makes the
  //    collapsed 56px rail usable: collapsed, the icon IS the row. Keyed by
  //    nav id, with a section fallback and a neutral dot last, so a new row
  //    renders fine before anyone picks it an icon.
  const SIDEBAR_GROUPS = [
    { label: 'Money',      sections: ['Finance', 'Requests'] },
    { label: 'Operations', sections: ['Purchasing', 'Inventory', 'Product & inventory', 'Planning', 'Team'] },
    { label: 'Growth',     sections: ['Marketing', 'Sales'] },
    { label: 'Insights',   sections: ['Insights', 'Reports'] },
  ];
  // Sections drawn ABOVE every group, in this order. Everything else that is
  // in no group is drawn below them, in the order the profile gave it.
  const SIDEBAR_PINNED_TOP = ['Start', 'Ask SILO'];

  const ICON_PATHS = {
    home:     'M3 10.5 12 4l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
    gauge:    'M12 20a8 8 0 1 1 8-8M12 12l4.5-3',
    ledger:   'M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2zM8 3v18',
    users:    'M16 20v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 7.5a3 3 0 1 0 0 .01M21 20v-1a4 4 0 0 0-3-3.9',
    chart:    'M4 20V10M10 20V4M16 20v-7M22 20H2',
    inbox:    'M3 13h5l1 3h6l1-3h5M3 13 5.5 5h13L21 13v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
    calendar: 'M3 8h18M7 3v4M17 3v4M4 5h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
    team:     'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1',
    cart:     'M4 5h2l2.5 10h9L20 8H7M9 20h.01M17 20h.01',
    box:      'M3 8 12 3l9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8',
    megaphone:'M4 10v4h3l6 4V6L7 10zM18 9a4 4 0 0 1 0 6',
    star:     'm12 3 2.6 5.6 6 .8-4.4 4.2 1.1 6.1L12 16.8 6.7 19.7l1.1-6.1L3.4 9.4l6-.8z',
    bars:     'M4 4h16v16H4zM8 15V9M12 15v-3M16 15v-6',
    build:    'M4 20h16M6 16V9M11 16V5M16 16v-4M3 20h18',
    gear:     'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4.5 12a7.5 7.5 0 0 0 .1 1.2l-1.8 1.4 1.8 3.1 2.2-.7a7.5 7.5 0 0 0 2 1.2l.3 2.3h3.6l.3-2.3a7.5 7.5 0 0 0 2-1.2l2.2.7 1.8-3.1-1.8-1.4a7.5 7.5 0 0 0 0-2.4l1.8-1.4-1.8-3.1-2.2.7a7.5 7.5 0 0 0-2-1.2L12.8 2.8H9.2l-.3 2.3a7.5 7.5 0 0 0-2 1.2l-2.2-.7-1.8 3.1 1.8 1.4A7.5 7.5 0 0 0 4.5 12z',
    shield:   'M12 3l8 3v6c0 4.4-3.3 7.9-8 9-4.7-1.1-8-4.6-8-9V6z',
    dot:      'M12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
  };

  const SIDEBAR_ICONS = {
    'finance/menu': 'home',
    'finance/accounting': 'ledger',
    'finance/customers': 'users',
    'planning/revenue-projections': 'chart',
    'finance/payment-request': 'inbox',
    'planning/calendar': 'calendar',
    'team/reviews': 'team',
    'purchasing/home': 'cart',
    'inventory/overview': 'box',
    'reports/marketing-overview': 'megaphone',
    'marketing/affiliates': 'star',
    'reports/dashboards': 'bars',
    'reports/builder': 'build',
    'settings/workspace': 'gear',
    'platform/admin': 'shield',
  };
  const SECTION_ICONS = {
    Finance: 'ledger', Requests: 'inbox', Purchasing: 'cart',
    Inventory: 'box', 'Product & inventory': 'box', Planning: 'calendar',
    Team: 'team', Marketing: 'megaphone', Sales: 'chart',
    Insights: 'gauge', Reports: 'bars', Settings: 'gear', Platform: 'shield',
  };

  /** @returns {string} an SVG path `d` for a nav row — never empty. */
  function iconPathFor(item) {
    const key = (item && SIDEBAR_ICONS[item.id])
      || (item && SECTION_ICONS[item.section])
      || 'dot';
    return ICON_PATHS[key] || ICON_PATHS.dot;
  }

  /**
   * Fold rendered sections into the sidebar's group blocks.
   * Presentation only: every section passed in comes back exactly once, in a
   * block, with its items untouched. A section in no group keeps its place
   * above or below the groups rather than being dropped — a new section must
   * never disappear from the menu just because nobody listed it here.
   * @param {{section: string, items: any[]}[]} sections
   * @returns {{label: string|null, sections: {section: string, items: any[]}[]}[]}
   */
  function sidebarGroups(sections) {
    const list = Array.isArray(sections) ? sections.slice() : [];
    const taken = new Set();
    const pick = (name) => {
      const i = list.findIndex((s, idx) => s.section === name && !taken.has(idx));
      if (i < 0) return null;
      taken.add(i);
      return list[i];
    };
    const top = [];
    for (const name of SIDEBAR_PINNED_TOP) {
      const sec = pick(name);
      if (sec) top.push(sec);
    }
    const blocks = top.length ? [{ label: null, sections: top }] : [];
    for (const group of SIDEBAR_GROUPS) {
      const inGroup = [];
      for (const name of group.sections) {
        const sec = pick(name);
        if (sec) inGroup.push(sec);
      }
      if (inGroup.length) blocks.push({ label: group.label, sections: inGroup });
    }
    const rest = list.filter((_, idx) => !taken.has(idx));
    if (rest.length) blocks.push({ label: null, sections: rest });
    return blocks;
  }

  // Menu preferences only. Core destinations and unknown/future sections stay on.
  // Team sidebar (reviews, comp) stays on nav-profile rules until standard is ready.
  // People management lives under Workspace settings → Team, not here.
  const MODULES = [
    { id: 'marketing', label: 'Marketing & SEO', sections: ['Marketing'] },
    // 'Finance' here is the SECTION name, which these rows carry on both
    // profiles since 2026-11-13 (it was 'Accounting' for grandfathered).
    // moduleVisible() matches on item.section, so this list and the rows'
    // `section` have to move together or the module switch stops reaching
    // them. Revenue projection and its scenarios are in this section now,
    // so they follow the Finance switch rather than the Planning one.
    { id: 'finance', label: 'Finance', sections: ['Finance', 'Requests'] },
    { id: 'purchasing_inventory', label: 'Purchasing & Inventory', sections: ['Purchasing', 'Inventory', 'Product & inventory'] },
    { id: 'planning', label: 'Planning', sections: ['Planning'] },
  ];
  let moduleState = null;
  let moduleLoad = 0;
  let modulePending = null;

  // Which rail bills the active workspace, read on the same pass as the module
  // preferences so there is one extra call per workspace load and not one per
  // page. A workspace billed through Shopify App Pricing must not be offered a
  // Stripe payment surface -- Shopify's review refuses an App Store app that
  // does (requirements 1.1.2, 1.1.7) -- so these destinations come out of its
  // menus. Hiding is UX, as ever: the pages and the edge functions refuse on
  // their own, which is what actually holds.
  let railState = null;
  // Pages only a Stripe-billed workspace is offered. Unknown is not Stripe: the
  // menu is drawn before the rail is read, and a read can fail, so a menu that
  // waits for "shopify" shows a Shopify merchant the page first and takes it
  // away after. The last answer is remembered per workspace, so a Stripe
  // workspace's menu is whole from first paint; it holds only until this load's
  // own read comes back, and a read nobody answered hides the page again.
  const SHOPIFY_HIDDEN_PAGES = ['finance/invoicing'];
  const railKey = (companyId) => `silo:billing-rail:${companyId}`;
  const isRail = (value) => value === 'stripe' || value === 'shopify';
  function billingRail() {
    const activeId = global.__SILO_CONFIG__?.getActiveCompany?.()?.id || null;
    if (!activeId) return null;
    if (railState?.companyId === activeId) return railState.rail;
    try {
      const kept = global.localStorage.getItem(railKey(activeId));
      return isRail(kept) ? kept : null;
    } catch { return null; }
  }
  function railHides(id) {
    return SHOPIFY_HIDDEN_PAGES.includes(id) && billingRail() !== 'stripe';
  }
  // The rail of one named workspace. The function answers 'stripe' for any id it
  // does not know, a missing one included, so callers pass a real id.
  async function railById(db, companyId) {
    try {
      const { data, error } = await db.rpc('billing_source_for_company', { p_company: companyId });
      return !error && isRail(data) ? data : null;
    } catch { return null; }
  }
  // The rail of whichever workspace the SERVER has active. 'unknown' on the
  // stripe rail is its answer when it has none, which is not an answer.
  async function railOfActive(db) {
    try {
      const { data, error } = await db.rpc('billing_entitlement');
      const ent = Array.isArray(data) ? data[0] : data;
      if (error || !isRail(ent?.source)) return null;
      return ent.source === 'stripe' && ent.state === 'unknown' ? null : ent.source;
    } catch { return null; }
  }
  /** Which rail bills the workspace on screen: 'stripe', 'shopify', or null when
   *  nobody could tell us. A page that would name a payment processor must treat
   *  null as "do not". Only the server says which workspace that is: the id a
   *  tab has cached can belong to another one, and nothing marks it when the
   *  read that would have corrected it failed. */
  async function readBillingRail(db) {
    const rail = await railOfActive(db);
    if (rail) return rail;
    try {
      const { data, error } = await db.rpc('active_company_id');
      return error || typeof data !== 'string' ? null : await railById(db, data);
    } catch { return null; }
  }
  async function refreshRail(db, company) {
    const announce = () => {
      if (typeof CustomEvent === 'function') global.dispatchEvent?.(new CustomEvent('silo:billing-rail'));
    };
    // Never carry another workspace's rail across a switch -- and say so now,
    // because the read below may never answer for the new one.
    if (railState?.companyId !== company?.id) railState = null;
    announce();
    if (!company?.id) return;
    const own = company._staleReconcile ? null : await railById(db, company.id);
    const rail = own || (company._staleReconcile ? null : await railOfActive(db));
    // 'stripe' is remembered only from an answer about this id. 'shopify' always
    // is: an old 'stripe' left behind would offer the page again next load.
    const keep = own || (rail === 'shopify' ? rail : null);
    if (keep) try { global.localStorage.setItem(railKey(company.id), keep); } catch { /* read again next load */ }
    if (global.__SILO_CONFIG__?.getActiveCompany?.()?.id !== company.id) return;
    // Nobody answered: unknown, unless an earlier read on this page did.
    if (!rail && railState) return;
    railState = { companyId: company.id, rail };
    announce();
  }
  function loadModuleVisibility(db, company, fresh = false) {
    // A save/reload must not reuse a read started before that write committed.
    if (fresh && modulePending?.companyId === company?.id) {
      return modulePending.promise.then(() => loadModuleVisibility(db, company));
    }
    if (company?.id && modulePending?.companyId === company.id) return modulePending.promise;
    const pending = { companyId: company?.id };
    // Beside the module read, not after it: neither may hold up or lose the other.
    refreshRail(db, company);
    pending.promise = readModuleVisibility(db, company).finally(() => {
      if (modulePending === pending) modulePending = null;
    });
    modulePending = pending;
    return pending.promise;
  }
  async function readModuleVisibility(db, company) {
    const generation = ++moduleLoad;
    // Never carry another workspace's preferences across a switch or failure.
    moduleState = null;
    if (!company?.id || company._staleReconcile) return null;
    try {
      const { data, error } = await db.from('workspace_module_visibility')
        .select('company_entity_id,module_id,visible').eq('company_entity_id', company.id);
      if (error || !Array.isArray(data)) throw new Error('Module settings unavailable');
      const visibility = {};
      for (const row of data) {
        if (row.company_entity_id !== company.id || typeof row.visible !== 'boolean') {
          throw new Error('Invalid module settings');
        }
        if (!MODULES.some(m => m.id === row.module_id)) continue;
        visibility[row.module_id] = row.visible;
      }
      if (generation !== moduleLoad || global.__SILO_CONFIG__?.getActiveCompany?.()?.id !== company.id) return null;
      moduleState = { companyId: company.id, visibility };
      return visibility;
    } catch { return null; }
  }
  function moduleVisible(item, company) {
    const module = MODULES.find(m => m.sections.includes(item.section));
    return !module || !company?.id || moduleState?.companyId !== company.id
      || moduleState.visibility[module.id] !== false;
  }

  /**
   * @param {'grandfathered' | 'standard'} profile
   * @returns {{ section: string, items: typeof NAV_ITEMS }[]}
   */
  function navSectionsForProfile(profile, department, role, grantIds, company) {
    const dept = department ? String(department).toLowerCase() : null;
    const userRole = role ? String(role).toLowerCase() : null;
    const hasGrant = (id) => !!(grantIds && grantIds.has && grantIds.has(id));
    const rolesFor = (item) => profile === 'standard' && item.rolesStandard ? item.rolesStandard : item.roles;
    const visible = NAV_ITEMS.filter((item) =>
      item.profiles.includes(profile)
      && moduleVisible(item, company)
      && (!item.companyGate || item.companyGate(company))
      && (!item.requiresGrant || hasGrant(item.id))
      && (!item.departments || !dept || item.departments.includes(dept))
      && (!rolesFor(item) || !userRole || rolesFor(item).includes(userRole)
          || hasGrant(item.id)));
    const bySection = new Map();

    for (const item of visible) {
      const sectionName = profile === 'standard' && item.sectionStandard ? item.sectionStandard : item.section;
      if (!bySection.has(sectionName)) bySection.set(sectionName, []);
      bySection.get(sectionName).push({
        ...item,
        label: profile === 'standard' && item.labelStandard ? item.labelStandard : item.label,
      });
    }

    const order = profile === 'standard'
      ? STANDARD_SECTION_ORDER
      : [...bySection.keys()];

    const sections = [];
    for (const name of order) {
      const items = bySection.get(name);
      if (items && items.length) sections.push({ section: name, items });
    }

    if (profile === 'grandfathered') {
      for (const [name, items] of bySection.entries()) {
        if (!sections.some((s) => s.section === name)) sections.push({ section: name, items });
      }
    }

    return sections;
  }

  /**
   * @param {SiloCompany | null | undefined} company
   */
  function navSectionsForCompany(company, department, role, grantIds) {
    return navSectionsForProfile(resolveNavProfile(company), department, role, grantIds, company);
  }

  // The rows for the person LOOKING at the page: the company's nav profile
  // plus the department, role and grants the chrome resolved for them. A tab
  // strip must filter on exactly what the sidebar filtered on -- calling
  // navSectionsForCompany(company) alone leaves department, role and grants
  // undefined, which every gate below reads as "no filter", so a strip would
  // offer tabs the sidebar correctly hides (a marketing member being shown
  // Request Manager, 2026-11-13). Before the chrome has mounted there is no
  // context yet and this is exactly the old call, which is the right failure:
  // the strip narrows when refresh() runs.
  function navSectionsForViewer(company) {
    const ctx = (typeof global !== 'undefined' && global.SiloChrome?.navContext?.()) || {};
    return navSectionsForCompany(company, ctx.department, ctx.role, ctx.grantIds);
  }

  // What the SIDEBAR draws: a row that is a tab of another row is reached
  // through that row's strip, so it is not drawn twice. Everything else that
  // reads the nav (the "Jump to" palette, the strips, tests) keeps the full
  // list. Presentation only -- it runs after every visibility filter above.
  function sidebarSections(sections) {
    return sections
      .map((s) => ({ ...s, items: s.items.filter((i) => !i.tabOf) }))
      .filter((s) => s.items.length);
  }

  // What SEARCH offers: `unlisted` is a row that is reachable by URL and is
  // not offered anywhere a person browses. `tabOf` already keeps a row out of
  // the sidebar, but it deliberately KEEPS it in "Jump to" -- that is right
  // for a page that lives in another row's tab strip, and wrong for one that
  // is not finished. Blake, 2026-12-12, seeing Today in the palette: "I saw
  // 'today' in search menu need to ensure hidden until go live with ut".
  //
  // This is presentation, exactly like sidebarSections: nav is UX and RLS is
  // the boundary, so an unlisted page still answers at its own URL to anyone
  // whose policies let it. Removing the flag is what ships the page.
  function searchSections(sections) {
    return sections
      .map((s) => ({ ...s, items: s.items.filter((i) => !i.unlisted) }))
      .filter((s) => s.items.length);
  }

  /* The phone tab bar's destinations (silo-chrome.js draws it under 760px).
     Declared ON the nav row with `phoneTab`, so an href lives in exactly one
     place: change a row's href and the tab follows it. The bar still only
     draws a slot the rendered sidebar actually contains, so every gate above
     applies unchanged -- this list is the candidates, never the permission. */
  const PHONE_TABS = NAV_ITEMS
    .filter((i) => i.phoneTab && i.href && !i.unlisted)
    .map((i) => ({ ...i.phoneTab, href: i.href, id: i.id }));

  global.SiloNav = {
    PHONE_TABS,
    navSectionsForViewer,
    MODULES,
    loadModuleVisibility,
    billingRail,
    readBillingRail,
    railHides,
    SHOPIFY_HIDDEN_PAGES,
    SALES_REPORT_PAGES,
    ACCOUNTING_PAGES,
    WORKSPACE_SETTINGS_PAGES,
    SEO_SUITE_PAGES,
    AD_STUDIO_SUITE_PAGES,
    PERFORMANCE_ROW,
    PERFORMANCE_SUITE_PAGES,
    SUITES,
    PURCHASING_ROW,
    PURCHASING_SUITE_PAGES,
    PROJECTIONS_ROW,
    PROJECTIONS_SUITE_PAGES,
    sidebarSections,
    searchSections,
    sidebarGroups,
    iconPathFor,
    SIDEBAR_GROUPS,
    ICON_PATHS,
    resolveNavProfile,
    navSectionsForProfile,
    navSectionsForCompany,
    NAV_ITEMS,
  };
})(window);
