/* What the onboarding conversation is allowed to CLAIM.
 *
 * The defect this suite exists for: SILO's generic first-sync signal counts
 * ANY successful sync_jobs row for the company. sync_jobs.job_type accepts 27
 * values and most of them have nothing to do with Shopify sales -- so one
 * green `seo_serp_weekly` run reads as "your sales data is ready" on a
 * workspace with no store connected at all. An onboarding flow that unlocks a
 * sales dashboard on that evidence hands a new owner a board built from
 * nothing.
 *
 * The other half, and the reason every judgement has an 'unknown' state: a
 * failed read is not an absence. supabase-js resolves with { data: null,
 * error }, so the old pattern `(await db.from(...)).data || []` turned a
 * permission failure into "you have no stores", which is a confident claim and
 * a false one.
 */
'use strict';
const { createReporter } = require('../lib/assert');
const { loadV2 } = require('../lib/load');

const S = loadV2(['onboarding-status.js']).SiloOnboardingStatus;
// The connect walk names guides by key; this is the module that owns them.
const GUIDES = loadV2(['integration-guides.js']).SiloIntegrationGuides;
const r = createReporter('onboarding-status');

const ok = (value) => ({ ok: true, value });
const failed = (error) => ({ ok: false, error });

const STORE = { id: 'conn-1', shop_domain: 'shop-one.myshopify.com', is_active: true };
const OTHER = { id: 'conn-2', shop_domain: 'shop-two.myshopify.com', is_active: true };
const USABLE = { ok: true, rows: 14, usable: true };
const EMPTY = { ok: true, rows: 0, usable: false };

console.log('\n── an unrelated green sync is not Shopify sales ──');
r.test('seo_serp_weekly does not unlock sales, even with a store connected', () => {
  const j = S.judgeShopify({
    connections: ok([STORE]),
    bootstrapJobs: ok([]),
    salesJobs: ok([{ connection_id: 'conn-1', job_type: 'seo_serp_weekly', status: 'success' }]),
    dataProbe: USABLE,
  });
  r.eq(j.connected, 'connected');
  r.not(j.data, 'ready');
});
r.test('the sales job types are named, and the unrelated ones are not among them', () => {
  for (const t of ['history_import', 'incremental_sales', 'orders_backfill']) {
    r.truthy(S.SALES_JOB_TYPES.includes(t), `${t} should count as sales evidence`);
  }
  for (const t of ['seo_serp_weekly', 'klaviyo', 'search_console_daily', 'affiliate_discovery',
    'meta_ads_kpis', 'google_ads_kpis', 'inventory_snapshot', 'test_connection']) {
    r.truthy(!S.SALES_JOB_TYPES.includes(t), `${t} must not count as sales evidence`);
  }
});
r.test('another store’s successful import does not vouch for this one', () => {
  const ev = S.salesImportEvidence('conn-1', [], [
    { connection_id: 'conn-2', job_type: 'incremental_sales', status: 'success' },
  ]);
  r.eq(ev.outcome, 'none');
});
r.test('a company-wide sales job with no connection id is not evidence either', () => {
  const ev = S.salesImportEvidence('conn-1', [], [
    { connection_id: null, job_type: 'history_import', status: 'success' },
  ]);
  r.eq(ev.outcome, 'none');
});

console.log('\n── connected and data ready are two different answers ──');
r.test('a brand-new connection is connected and NOT ready', () => {
  const j = S.judgeShopify({ connections: ok([STORE]), bootstrapJobs: ok([]), salesJobs: ok([]), dataProbe: null });
  r.eq(j.connected, 'connected');
  r.eq(j.data, 'syncing');
});
r.test('no connection reads as not_connected on both', () => {
  const j = S.judgeShopify({ connections: ok([]), bootstrapJobs: ok([]), salesJobs: ok([]), dataProbe: null });
  r.eq(j.connected, 'not_connected');
  r.eq(j.data, 'not_connected');
});
r.test('an inactive connection does not count as connected', () => {
  const j = S.judgeShopify({ connections: ok([{ ...STORE, is_active: false }]), bootstrapJobs: ok([]), salesJobs: ok([]), dataProbe: null });
  r.eq(j.connected, 'not_connected');
});

console.log('\n── syncing, failed and genuinely empty stay apart ──');
r.test('a running first import is syncing, not empty', () => {
  const j = S.judgeShopify({
    connections: ok([STORE]),
    bootstrapJobs: ok([{ integration: 'shopify', connection_id: 'conn-1', status: 'running', stages: { sales_history: { status: 'running' } } }]),
    salesJobs: ok([]), dataProbe: null,
  });
  r.eq(j.data, 'syncing');
});
r.test('a failed first import is failed, and carries the recorded reason', () => {
  const j = S.judgeShopify({
    connections: ok([STORE]),
    bootstrapJobs: ok([{ integration: 'shopify', connection_id: 'conn-1', status: 'error', last_error: 'token rejected by Shopify', stages: { sales_history: { status: 'error', detail: 'token rejected by Shopify' } } }]),
    salesJobs: ok([]), dataProbe: null,
  });
  r.eq(j.data, 'failed');
  r.has(j.detail, 'token rejected by Shopify');
});
r.test('a succeeded import with no rows in the window is empty, and says so as a period', () => {
  const j = S.judgeShopify({
    connections: ok([STORE]),
    bootstrapJobs: ok([{ integration: 'shopify', connection_id: 'conn-1', status: 'done', stages: { sales_history: { status: 'done' } } }]),
    salesJobs: ok([]), dataProbe: EMPTY,
  });
  r.eq(j.data, 'empty');
  r.has(j.detail, 'not a zero');
});
r.test('a succeeded import WITH rows is ready', () => {
  const j = S.judgeShopify({
    connections: ok([STORE]),
    bootstrapJobs: ok([]),
    salesJobs: ok([{ connection_id: 'conn-1', job_type: 'history_import', status: 'success', finished_at: '2026-12-01T00:00:00Z' }]),
    dataProbe: USABLE,
  });
  r.eq(j.data, 'ready');
  r.truthy(S.canBuildDashboard({ shopify: j }));
});
r.test('one store empty while another still imports is NOT called empty', () => {
  const j = S.judgeShopify({
    connections: ok([STORE, OTHER]),
    bootstrapJobs: ok([
      { integration: 'shopify', connection_id: 'conn-1', status: 'done', stages: { sales_history: { status: 'done' } } },
      { integration: 'shopify', connection_id: 'conn-2', status: 'running', stages: { sales_history: { status: 'running' } } },
    ]),
    salesJobs: ok([]), dataProbe: EMPTY,
  });
  r.eq(j.data, 'syncing');
});
r.test('a skipped sales stage is a failure with its reason, not a success', () => {
  const ev = S.salesImportEvidence('conn-1', [
    { integration: 'shopify', connection_id: 'conn-1', status: 'done', stages: { sales_history: { status: 'skipped', detail: 'no read_all_orders scope' } } },
  ], []);
  r.eq(ev.outcome, 'failed');
  r.has(ev.detail, 'read_all_orders');
});

console.log('\n── a failed read is never an absence ──');
r.test('an unreadable connections table is unknown on both answers', () => {
  const j = S.judgeShopify({ connections: failed('permission denied'), bootstrapJobs: ok([]), salesJobs: ok([]), dataProbe: null });
  r.eq(j.connected, 'unknown');
  r.eq(j.data, 'unknown');
  r.has(j.detail, 'permission denied');
});
r.test('unreadable sync records leave the data answer unknown, not failed', () => {
  const j = S.judgeShopify({
    connections: ok([STORE]), bootstrapJobs: failed('42501'), salesJobs: failed('42501'), dataProbe: null,
  });
  r.eq(j.connected, 'connected');
  r.eq(j.data, 'unknown');
});
r.test('an unreadable report after a successful import is unknown, never empty', () => {
  const j = S.judgeShopify({
    connections: ok([STORE]),
    bootstrapJobs: ok([{ integration: 'shopify', connection_id: 'conn-1', status: 'done', stages: { sales_history: { status: 'done' } } }]),
    salesJobs: ok([]), dataProbe: failed('statement timeout'),
  });
  r.eq(j.data, 'unknown');
  r.has(j.detail, 'statement timeout');
});
r.test('an unknown data state blocks the dashboard and says we could not look', () => {
  const j = S.judgeShopify({ connections: failed('x'), bootstrapJobs: ok([]), salesJobs: ok([]), dataProbe: null });
  const state = { shopify: j };
  r.truthy(!S.canBuildDashboard(state));
  r.eq(S.dashboardBlocker(state).kind, 'unknown');
});

console.log('\n── rows present but every measure null is not data ──');
r.test('a window of null measures does not count as usable', () => {
  const j = S.judgeShopify({
    connections: ok([STORE]),
    bootstrapJobs: ok([{ integration: 'shopify', connection_id: 'conn-1', status: 'done', stages: { sales_history: { status: 'done' } } }]),
    salesJobs: ok([]), dataProbe: { ok: true, rows: 28, usable: false },
  });
  r.eq(j.data, 'empty');
});

console.log('\n── both connection paths judge identically ──');
r.test('a pasted-token store and an OAuth store are the same fact here', () => {
  const pasted = S.judgeShopify({
    connections: ok([{ ...STORE, auth_method: 'token', oauth_app: null }]),
    bootstrapJobs: ok([]),
    salesJobs: ok([{ connection_id: 'conn-1', job_type: 'incremental_sales', status: 'completed' }]),
    dataProbe: USABLE,
  });
  const oauth = S.judgeShopify({
    connections: ok([{ ...STORE, auth_method: 'oauth', oauth_app: 'public' }]),
    bootstrapJobs: ok([]),
    salesJobs: ok([{ connection_id: 'conn-1', job_type: 'incremental_sales', status: 'completed' }]),
    dataProbe: USABLE,
  });
  r.eq(pasted.connected, oauth.connected);
  r.eq(pasted.data, oauth.data);
  r.eq(oauth.data, 'ready');
});

console.log('\n── invited is not joined ──');
r.test('an invitation sent and unaccepted is not a teammate', () => {
  const t = S.judgeTeam({ members: ok([{ user_id: 'me' }]), invites: ok([{ status: 'pending' }]) });
  r.eq(t.state, 'invited');
  r.eq(t.joined, 1);
  r.eq(t.invited, 1);
  r.has(t.detail, 'not a teammate');
});
r.test('a second member who joined IS counted', () => {
  const t = S.judgeTeam({ members: ok([{ user_id: 'a' }, { user_id: 'b' }]), invites: ok([]) });
  r.eq(t.state, 'joined');
});
r.test('an unreadable team is unknown, not alone', () => {
  const t = S.judgeTeam({ members: failed('x'), invites: failed('x') });
  r.eq(t.state, 'unknown');
});

console.log('\n── settings and billing are reported, not invented ──');
r.test('a missing settings row is missing, not defaulted', () => {
  r.eq(S.judgeSettings({ settings: ok(null), companyName: 'Acme' }).state, 'missing');
});
r.test('a half-filled settings row is incomplete and names what is unset', () => {
  const j = S.judgeSettings({ settings: ok({ business_timezone: 'America/Phoenix', default_currency: '' }), companyName: 'Acme' });
  r.eq(j.state, 'incomplete');
  r.has(j.detail, 'currency');
});
r.test('an unreadable settings row is unknown', () => {
  r.eq(S.judgeSettings({ settings: failed('x'), companyName: 'Acme' }).state, 'unknown');
});
r.test('a trial is reported with its own days, and nothing is activated', () => {
  const b = S.judgeBilling({
    entitlement: ok({ state: 'trialing', days_left: 4 }),
    usage: ok({ ok: true, enabled: false }),
  });
  r.eq(b.state, 'trialing');
  r.eq(b.trialDaysLeft, 4);
  r.eq(b.usageBilling, 'off');
});
r.test('usage billing left off reads as off, never as on', () => {
  r.eq(S.judgeBilling({ entitlement: ok({ state: 'subscribed' }), usage: ok({ ok: true, enabled: false }) }).usageBilling, 'off');
});
r.test('an unreadable usage summary is unknown, not off', () => {
  r.eq(S.judgeBilling({ entitlement: ok({ state: 'subscribed' }), usage: failed('x') }).usageBilling, 'unknown');
});

console.log('\n── the entry gate fails closed ──');
r.test('no flag means off', () => {
  r.eq(S.isEligible({ entity: ok({ meta: {} }), membershipRole: 'owner_admin' }).eligible, false);
});
r.test('the flag on, for an owner, is the only way in', () => {
  r.eq(S.isEligible({ entity: ok({ meta: { onboarding_chat: true } }), membershipRole: 'owner_admin' }).eligible, true);
});
r.test('an admin who is not the owner is not offered it', () => {
  const g = S.isEligible({ entity: ok({ meta: { onboarding_chat: true } }), membershipRole: 'admin' });
  r.eq(g.eligible, false);
  r.eq(g.reason, 'not_owner');
});
r.test('an unreadable flag means off, not on', () => {
  const g = S.isEligible({ entity: failed('permission denied'), membershipRole: 'owner_admin' });
  r.eq(g.eligible, false);
  r.eq(g.reason, 'flag_unknown');
});
r.test('a truthy-but-not-true flag is still off', () => {
  r.eq(S.isEligible({ entity: ok({ meta: { onboarding_chat: 'yes' } }), membershipRole: 'owner_admin' }).eligible, false);
});

console.log('\n── the progress summary only ticks what was verified ──');
r.test('a syncing store does not tick Data ready', () => {
  const p = S.progress({
    settings: { state: 'set', detail: 'x' },
    billing: { state: 'trialing', detail: 'x' },
    shopify: { connected: 'connected', data: 'syncing', detail: 'importing' },
    team: { state: 'alone' }, deferred: {}, firstDashboardId: null,
  });
  r.eq(p.rows.find((x) => x.key === 'apps').done, true);
  r.eq(p.rows.find((x) => x.key === 'data').done, false);
  r.eq(p.rows.find((x) => x.key === 'dashboard').done, false);
});
r.test('an unknown read never ticks anything', () => {
  const p = S.progress({
    settings: { state: 'unknown' }, billing: { state: 'unknown' },
    shopify: { connected: 'unknown', data: 'unknown' }, team: { state: 'unknown' },
    deferred: {}, firstDashboardId: null,
  });
  r.eq(p.done, 0);
});
r.test('a deferral is marked as deferred, not as done', () => {
  const p = S.progress({
    settings: { state: 'set' }, billing: { state: 'trialing' },
    shopify: { connected: 'not_connected', data: 'not_connected' }, team: { state: 'alone' },
    deferred: { apps: true, invites: true }, firstDashboardId: null,
  });
  const apps = p.rows.find((x) => x.key === 'apps');
  r.eq(apps.done, false);
  r.eq(apps.deferred, true);
});

console.log('\n── the blocker shown is the real one ──');
r.test('each unready state names itself, and only an actionable one offers a retry', () => {
  const kinds = {};
  for (const data of ['not_connected', 'syncing', 'failed', 'empty', 'unknown']) {
    const b = S.dashboardBlocker({ shopify: { data, detail: 'because ' + data } });
    kinds[data] = b.kind;
    r.truthy(b.text.length > 0, `${data} should carry text`);
  }
  r.eq(kinds.not_connected, 'not_connected');
  r.eq(kinds.failed, 'failed');
  r.eq(kinds.empty, 'empty');
  r.eq(S.dashboardBlocker({ shopify: { data: 'not_connected', detail: 'x' } }).retry, false);
  r.eq(S.dashboardBlocker({ shopify: { data: 'ready' } }), null);
});

console.log('\n── the small settings SILO checks on the owner’s behalf ──');

const TASKS = (over) => Object.assign({
  stores: [STORE],
  locationMappings: ok([]),
  channel: ok({ configured: false, unclassified_count: 0, location_tags: [] }),
  settings: ok({ attribution_store_ids: [], legal_name: '', address_line1: '' }),
  notifyContacts: ok([]),
  accounting: ok(null),
  hasLedger: false,
}, over);
const byKey = (tasks) => Object.fromEntries(tasks.map((t) => [t.key, t]));

r.test('an unconfigured workspace is told exactly which settings are missing', () => {
  const t = byKey(S.judgeTasks(TASKS()));
  r.eq(t.locations.state, 'todo');
  r.eq(t.channel.state, 'todo');
  r.eq(t.notify.state, 'todo');
  r.truthy(t.locations.required && t.channel.required, 'mapping and channel are what make reports correct');
  r.truthy(!t.notify.required, 'a reply-to contact is a choice, not a blocker');
  r.truthy(/integrations\.html/.test(t.locations.url), t.locations.url);
});

r.test('a read that FAILED is unknown — never done, and never "not set"', () => {
  const t = byKey(S.judgeTasks(TASKS({
    locationMappings: failed('permission denied'),
    channel: failed('function missing'),
    settings: failed('denied'),
  })));
  for (const k of ['locations', 'channel', 'identity']) r.eq(t[k].state, 'unknown', k);
  r.truthy(/could not/i.test(t.locations.detail), t.locations.detail);
});

r.test('online resolved but a selling location in no channel is PARTLY done, not done', () => {
  const t = byKey(S.judgeTasks(TASKS({
    locationMappings: ok([{ id: 'm1' }]),
    channel: ok({ configured: true, location_tags: ['web'], unclassified_count: 2 }),
  })));
  r.eq(t.channel.state, 'partial');
  r.truthy(/2 selling locations/.test(t.channel.detail), t.channel.detail);
  r.eq(t.locations.state, 'done');
});

r.test('a task that cannot apply to this workspace is not shown at all', () => {
  const one = byKey(S.judgeTasks(TASKS()));
  r.eq(one.attribution, undefined, 'one store has no attribution choice to make');
  r.eq(one.books, undefined, 'no ledger connected, no books to open');
  const many = byKey(S.judgeTasks(TASKS({ stores: [STORE, OTHER], hasLedger: true })));
  r.truthy(!!many.attribution && !!many.books, 'two stores and a ledger bring both back');
  r.eq(many.attribution.state, 'todo');
});

r.test('settled means every NEEDED setting is done and none is a question mark', () => {
  const allDone = S.judgeTasks(TASKS({
    locationMappings: ok([{ id: 'm1' }]),
    channel: ok({ configured: true, location_tags: ['web'], unclassified_count: 0 }),
  }));
  r.eq(S.tasksSummary(allDone).settled, true);
  r.eq(S.tasksSummary(allDone).requiredDone, 2);

  const oneUnknown = S.judgeTasks(TASKS({
    locationMappings: failed('denied'),
    channel: ok({ configured: true, location_tags: ['web'], unclassified_count: 0 }),
  }));
  r.eq(S.tasksSummary(oneUnknown).settled, false, 'a setting SILO could not read is not a finished one');
  r.eq(S.tasksSummary(oneUnknown).unknown.length, 1);

  const partial = S.judgeTasks(TASKS({
    locationMappings: ok([{ id: 'm1' }]),
    channel: ok({ configured: true, location_tags: ['web'], unclassified_count: 1 }),
  }));
  r.eq(S.tasksSummary(partial).settled, false, 'partly done is not done');
});

r.test('the progress row counts needed settings only, and never ticks on an unknown', () => {
  const rows = (tasks) => Object.fromEntries(
    S.progress({ tasks, tasksSummary: S.tasksSummary(tasks) }).rows.map((x) => [x.key, x]));
  const open = rows(S.judgeTasks(TASKS()));
  r.eq(open.tasks.done, false);
  r.truthy(/0 of 2 needed/.test(open.tasks.text), open.tasks.text);

  const settled = rows(S.judgeTasks(TASKS({
    locationMappings: ok([{ id: 'm1' }]),
    channel: ok({ configured: true, location_tags: ['web'], unclassified_count: 0 }),
  })));
  r.eq(settled.tasks.done, true);
});

/* ── The marketing apps, read as records ──────────────────────────────── */

r.test('a marketing app is connected only when an ACTIVE row says so', () => {
  const m = S.judgeMarketing({
    adConnections: ok([
      { id: 'a1', platform: 'meta_ads', display_name: 'Baseballism Meta', is_active: true },
      { id: 'a2', platform: 'google_ads', display_name: 'Ads', is_active: false },
    ]),
    klaviyo: ok([]),
  });
  const by = Object.fromEntries(m.rows.map((x) => [x.key, x]));
  r.eq(by.meta_ads.state, 'connected');
  r.eq(by.google_ads.state, 'not_connected', 'a switched-off connection is not a connected app');
  r.eq(by.klaviyo.state, 'not_connected');
  r.truthy(m.connected.includes('Meta Ads'), m.connected.join(','));
});

r.test('an unreadable connection table makes the app unknown, never not connected', () => {
  const m = S.judgeMarketing({ adConnections: failed('permission denied for table'), klaviyo: ok([]) });
  const by = Object.fromEntries(m.rows.map((x) => [x.key, x]));
  r.eq(by.meta_ads.state, 'unknown');
  r.eq(by.klaviyo.state, 'not_connected', 'one failed read does not spoil a probe that succeeded');
  r.eq(m.unknown, true);
});

r.test('a platform SILO has no label for is still reported under its own key', () => {
  const m = S.judgeMarketing({
    adConnections: ok([{ id: 'z', platform: 'pinterest_ads', display_name: 'Pin', is_active: true }]),
    klaviyo: ok([]),
  });
  const row = m.rows.find((x) => x.key === 'pinterest_ads');
  r.truthy(row, 'an unknown platform must not vanish from the walk');
  r.eq(row.state, 'connected');
});

r.test('the walk asks about Shopify first and covers every app exactly once', () => {
  r.eq(S.APP_STEPS[0].key, 'shopify');
  const keys = S.APP_STEPS.map((x) => x.key);
  r.eq(keys.length, new Set(keys).size, 'an app asked twice is a loop: ' + keys.join(','));
  for (const step of S.APP_STEPS) {
    r.truthy(step.label && step.why && step.how, 'every app needs a label, a reason and a how: ' + step.key);
  }
});

/* ── The first dashboard's tiles ─────────────────────────────────────────── */

const RPT = (meta, title) => ({ id: 'r1', title: title || 'Sales', columns_metadata: meta });

r.test('the plan grows with what the report actually declares', () => {
  const thin = S.planFirstDashboard(RPT({
    day_date: { label: 'Day', semantic: 'date' },
    net_sales: { label: 'Net Sales', semantic: 'currency' },
  }));
  r.eq(thin.widgets.map((w) => w.visual_type).join(','), 'kpi,line,table');

  const rich = S.planFirstDashboard(RPT({
    day_date: { label: 'Day', semantic: 'date' },
    net_sales: { label: 'Net Sales', semantic: 'currency' },
    orders: { label: 'Orders', semantic: 'count' },
    units: { label: 'Units', semantic: 'number' },
    channel: { label: 'Channel', semantic: 'category' },
    product: { label: 'Product', semantic: 'category' },
  }));
  r.eq(rich.widgets.map((w) => w.visual_type).join(','), 'kpi,kpi,kpi,line,bar,table');
  r.eq(rich.widgets[0].visual_config.y_field, 'net_sales', 'money is the headline when there is money');
  r.eq(rich.widgets[3].visual_config.measures.join(','), 'net_sales,orders');
  r.eq(rich.widgets[4].visual_config.x_field, 'channel', 'the first breakdown outranks the second');
});

/* onboarding_first_dashboard raises "between one and six widgets are
   required". A plan of seven would be promised on screen and then fail at
   the create, leaving the owner with no board. */
r.test('the plan never exceeds the six tiles the create accepts', () => {
  const everything = S.planFirstDashboard(RPT({
    day_date: { label: 'Day', semantic: 'date' },
    net_sales: { label: 'Net Sales', semantic: 'currency' },
    cogs: { label: 'COGS', semantic: 'currency' },
    orders: { label: 'Orders', semantic: 'count' },
    units: { label: 'Units', semantic: 'number' },
    channel: { label: 'Channel', semantic: 'category' },
    product: { label: 'Product', semantic: 'category' },
    region: { label: 'Region', semantic: 'category' },
  }));
  r.eq(everything.widgets.length, 6);
  const types = everything.widgets.map((w) => w.visual_type);
  r.truthy(types.includes('table'), 'the rows themselves outrank a fourth headline: ' + types.join(','));
  r.truthy(types.includes('line'), types.join(','));
  r.truthy(types.includes('bar'), types.join(','));
});

r.test('a rate is never summed: percent and fraction get no KPI and no axis', () => {
  const plan = S.planFirstDashboard(RPT({
    day_date: { label: 'Day', semantic: 'date' },
    conv_rate: { label: 'Conversion', semantic: 'percent' },
    margin: { label: 'Margin', semantic: 'fraction' },
    net_sales: { label: 'Net Sales', semantic: 'currency' },
  }));
  const named = JSON.stringify(plan.widgets.map((w) => w.visual_config));
  r.truthy(!/conv_rate|margin/.test(named), 'a ratio must not be pooled by this planner: ' + named);
});

r.test('a report with no quantity is refused rather than charted', () => {
  const plan = S.planFirstDashboard(RPT({
    day_date: { label: 'Day', semantic: 'date' },
    channel: { label: 'Channel', semantic: 'category' },
  }));
  r.eq(plan.ok, false);
  r.eq(plan.widgets.length, 0);
});

r.test('a report with no date still gets a board, just not a trend', () => {
  const plan = S.planFirstDashboard(RPT({
    channel: { label: 'Channel', semantic: 'category' },
    net_sales: { label: 'Net Sales', semantic: 'currency' },
  }));
  r.eq(plan.widgets.map((w) => w.visual_type).join(','), 'kpi,bar,table');
});

r.test('the sentence shown is counted from the plan', () => {
  const plan = S.planFirstDashboard(RPT({
    day_date: { label: 'Day', semantic: 'date' },
    net_sales: { label: 'Net Sales', semantic: 'currency' },
    orders: { label: 'Orders', semantic: 'count' },
    channel: { label: 'Channel', semantic: 'category' },
  }));
  r.eq(S.planSummary(plan), '5 tiles: 2 headline numbers, a daily trend, a breakdown, the rows themselves.');
  r.eq(S.planSummary({ ok: false, widgets: [] }), '');
});

/* ── PayPal, and the guides the walk hands people ───────────────────────── */

r.test('PayPal is connected, waiting on PayPal, or not connected — never guessed', () => {
  r.eq(S.judgePaypal(ok(null)).state, 'not_connected');
  r.eq(S.judgePaypal(ok({ credentials_set: false, is_active: false })).state, 'not_connected');
  r.eq(S.judgePaypal(failed('permission denied')).state, 'unknown');

  const waiting = S.judgePaypal(ok({
    credentials_set: true, is_active: true, environment: 'live',
    account_email: 'pay@example.com', payouts_enabled: false,
  }));
  r.eq(waiting.state, 'connected');
  r.truthy(/not approved Payouts/.test(waiting.detail), waiting.detail);
  r.truthy(/per company/.test(waiting.detail), 'each company needs its own approval: ' + waiting.detail);

  const live = S.judgePaypal(ok({
    credentials_set: true, is_active: true, environment: 'live',
    account_email: 'pay@example.com', payouts_enabled: true,
  }));
  r.truthy(/Payouts are approved/.test(live.detail), live.detail);
});

r.test('keys saved but the connection off is NOT connected — the sender refuses it', () => {
  /* affiliate-payouts requires is_active AND a client id and secret. Either
     half missing means nothing can be paid, so the walk has to ask about it
     rather than step over PayPal as already done. */
  const off = S.judgePaypal(ok({
    credentials_set: true, is_active: false, environment: 'live',
    account_email: 'pay@example.com', payouts_enabled: true,
  }));
  r.eq(off.state, 'not_connected');
  r.truthy(/switched off/.test(off.detail), off.detail);

  const noKeys = S.judgePaypal(ok({ credentials_set: false, is_active: true, environment: 'live' }));
  r.eq(noKeys.state, 'not_connected');
  r.truthy(/Client ID/.test(noKeys.detail), noKeys.detail);
});

r.test('sandbox keys are named as such, because they cannot pay anyone', () => {
  const sandbox = S.judgePaypal(ok({
    credentials_set: true, is_active: true, environment: 'sandbox', payouts_enabled: true,
  }));
  r.truthy(/sandbox/.test(sandbox.detail), sandbox.detail);
});

r.test('whether PayPal approved Payouts is unknown, not false, when unreadable', () => {
  const quiet = S.judgePaypal(ok({ credentials_set: true, is_active: true, environment: 'live' }));
  r.eq(quiet.state, 'connected');
  r.truthy(/not readable/.test(quiet.detail), quiet.detail);
  r.truthy(!/not approved/.test(quiet.detail), 'an unreadable flag must not be reported as a refusal');
});

r.test('PayPal comes last in the walk and every named guide really exists', () => {
  const keys = S.APP_STEPS.map((x) => x.key);
  r.eq(keys[keys.length - 1], 'paypal', 'paying affiliates comes after having something to pay them for');
  const paypal = S.APP_STEPS[S.APP_STEPS.length - 1];
  r.eq(paypal.url, '/v2/affiliates/index.html', 'PayPal is connected in Affiliate Studio, not Integrations');
  r.truthy(/Live/.test(paypal.how), 'Live vs Sandbox is the mistake people make: ' + paypal.how);
  r.truthy(/Payouts/.test(paypal.how), paypal.how);

  // A guide key with a typo opens nothing and says nothing: the button would
  // simply fail. Pinned against the module that owns the guides.
  for (const step of S.APP_STEPS) {
    if (!step.guide) continue;
    r.truthy(!!GUIDES.GUIDES[step.guide], step.key + ' names a guide that does not exist: ' + step.guide);
  }
  r.eq(S.APP_STEPS[0].guide, 'shopify_dev_app', 'the own-app route, which is the live one');
  r.truthy(/read_all_orders/.test(S.APP_STEPS[0].how), 'the 60-day trap has to be said: ' + S.APP_STEPS[0].how);
});

process.exit(r.summary().fail ? 1 : 0);
