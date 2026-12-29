/* onboarding-conversation.js -- the guided setup conversation, in one place.
 *
 * One conversation, two surfaces: the canvas (v2/today-canvas.js), where a new
 * company's owner lands, and /v2/onboarding.html, which a workspace without the
 * canvas still uses. Everything that decides anything -- the steps, the saved
 * progress row, the reads, the writes and their recheck -- is here, so the two
 * cannot drift. A surface supplies only its status line, its wording for "come
 * back here", and what "ask a question" and "open your dashboard" do there.
 *
 * The browser decides nothing about access: onboarding_sessions, entities,
 * create_org_invite and onboarding_first_dashboard each judge the caller.
 */
(function () {
  'use strict';

  const MARKUP = `
    <section class="bcn-card ac-card">
      <div class="bcn-card-header">
        <span>Setting up <span id="coName"></span></span>
        <span class="bcn-pill" id="stepPill" hidden>&mdash;</span>
      </div>
      <div class="ac-log" id="thread" tabindex="-1"></div>
      <div class="ac-inputbar" id="chips"></div>
    </section>
    <div class="onb-side">
      <section class="bcn-card">
        <div class="bcn-card-header">
          <span>Progress <span class="bcn-mono" id="progressCount"></span></span>
          <button class="bcn-btn bcn-btn--ghost" id="btnRefresh" type="button">Refresh</button>
        </div>
        <div class="bcn-card-body">
          <div class="onb-sum" id="summary"></div>
          <div class="onb-hint" id="summaryNote" style="margin-top:10px"></div>
        </div>
      </section>
    </div>`;

  /**
   * opts: db, cfg, company {id, title}, uid, email, setStatus(msg, tone, ms),
   *       shown() -> is it on screen, returnTo, words, ask(), openDashboard(id),
   *       onProgress(progress, session), onLater(), onStop(reason), note
   */
  function create(opts) {
  const { db, cfg, uid } = opts;
  const email = opts.email || '';
  const _co = opts.company;
  const S = window.SiloOnboardingStatus;
  const P = window.SiloReportParams;
  const setStatus = opts.setStatus;
  const shown = opts.shown || (() => true);
  const words = Object.assign({
    resumes: 'Reopen this page any time and it resumes here.',
    finished: 'Set up. Your Setup page stays as the status view, and nothing here is marked complete that I have not verified.',
    questions: 'Any questions? Ask SILO can answer them against your own data, and it reads the same records I just '
      + 'checked. Otherwise you are done here.',
    anyTime: 'Any time. This page stays where it is, and Ask SILO is in the sidebar whenever something does not look right.',
  }, opts.words);

  const root = document.createElement('div');
  root.className = 'onb-wrap';
  root.id = 'wrap';
  root.hidden = true;
  root.innerHTML = MARKUP;
  // Looked up inside this conversation, so it works before it is on the page
  // and never touches a surface's own elements.
  const el = (id) => root.querySelector('#' + id);
  el('coName').textContent = _co.title || 'your workspace';
  root.addEventListener('input', () => { _typed = true; });

  // ── Probes ────────────────────────────────────────────────────────────────
  // supabase-js RESOLVES with { data: null, error } rather than throwing, so a
  // bare `.data || []` turns a permission failure into "you have nothing".
  // Everything below unwraps through must() and is reported as ok/failed, and
  // the judging module renders a failed read as 'unknown' -- never as absence.
  const must = (res) => { if (res?.error) throw res.error; return res?.data; };
  async function probe(fn) {
    try { return { ok: true, value: await fn() }; }
    catch (e) { return { ok: false, error: e?.message || String(e) }; }
  }
  // 42P01 undefined_table / 42883 undefined_function: this pilot's migration is
  // not applied in this database. That is a deployment fact, not a setup fact,
  // and it must say so rather than looking like a step that failed.
  // 42P01 undefined_table, 42883 undefined_function, 42703 undefined_column:
  // all three say the pilot's migration has not been applied in the shape this
  // page needs, which is a DEPLOYMENT fact and not a setup fact.
  const notInstalled = (e) => ['42P01', '42883', '42703'].includes(e?.code);

  // ── State ─────────────────────────────────────────────────────────────────
  let _session = null;          // the onboarding_sessions row
  let _state = {};              // derived judgements
  let _report = null;           // the sales report the first dashboard uses
  let _tz = [];                 // supported timezones
  let _settings = null;         // last-read company_settings row
  let _pollTimer = null;
  let _polls = 0;
  let _busy = false;
  let _pendingInvite = null;    // { email, role, department } awaiting confirmation
  let _lastInvite = null;       // { email, invite_id, token, link } after creation
  let _installed = true;

  const POLL_MS = 10000;
  const POLL_MAX = 30;          // ~5 minutes of waiting, then a manual Check again

  // The window the first dashboard STATES it reports on. Stored as tokens, not
  // resolved dates (v3's rule: a resolved date freezes the board on one
  // window), and verified over exactly this window -- which is what lets the
  // dashboard be offered before a 60-day historical backfill has finished.
  const WINDOW = { date_from: 'today-27d', date_to: 'today-1d' };
  const WINDOW_TEXT = 'the last 28 days';
  // A SILO system report: global to every tenant, defined by a migration, and
  // the same row in every workspace. If it is absent the pilot falls back to
  // any sales report this owner can actually see (below), so no company's data
  // or naming is assumed anywhere.
  const PREFERRED_REPORT = '5110de50-0000-4000-a000-000000000001';

  const STEPS = ['settings', 'billing', 'apps', 'tasks', 'team', 'confirm', 'dashboard', 'finish'];
  const stepIndex = (s) => Math.max(0, STEPS.indexOf(s));

  function answers() { return (_session && _session.answers) || {}; }
  function deferred() {
    const a = answers();
    return { apps: a.apps_deferred === true, invites: a.invites_deferred === true };
  }

  // ── Workspace recheck ─────────────────────────────────────────────────────
  /* Before any read pass and before every write. The workspace can change in
     ANOTHER tab (company-picker sets it account-wide), and a write made on the
     strength of a stale company is a write into the wrong tenant -- RLS would
     refuse it, which is correct and also a confusing failure to read. Stop
     instead and say so. */
  async function companyStillOurs() {
    const now = await cfg.ensureActiveCompany?.(db) || null;
    if (!now?.id) return false;
    if (now._staleReconcile) return true;  // unresolved, not known-wrong
    if (now.id !== _co.id) {
      // `_co` is never moved to the new company: a second press would then
      // pass this check and write one workspace's answers into another.
      setStatus('This workspace changed in another tab. Reload to set up ' + (now.title || 'the workspace that is now active') + '.', 'neg');
      return false;
    }
    return true;
  }

  // ── Session row ───────────────────────────────────────────────────────────
  async function loadSession() {
    const res = await db.from('onboarding_sessions')
      .select('id, status, step, answers, first_dashboard_id, created_at, finished_at')
      .eq('company_entity_id', _co.id).eq('user_id', uid).maybeSingle();
    if (res.error) {
      if (notInstalled(res.error)) { _installed = false; return null; }
      throw res.error;
    }
    return res.data || null;
  }

  async function ensureSession() {
    const existing = await loadSession();
    if (existing || !_installed) return existing;
    // on conflict do nothing, then read: a refresh, a second tab and a double
    // click all land on the one row the unique index allows.
    const ins = await db.from('onboarding_sessions')
      .insert({ company_entity_id: _co.id, user_id: uid, step: 'settings' })
      .select('id, status, step, answers, first_dashboard_id, created_at, finished_at').single();
    if (ins.error && ins.error.code !== '23505') {
      if (notInstalled(ins.error)) { _installed = false; return null; }
      throw ins.error;
    }
    return ins.data || await loadSession();
  }

  async function saveSession(patch) {
    if (!_session || !_installed) return false;
    if (!await companyStillOurs()) return false;
    const next = { ...patch };
    if (patch.answers) next.answers = { ...answers(), ...patch.answers };
    const { data, error } = await db.from('onboarding_sessions')
      .update(next).eq('id', _session.id)
      .select('id, status, step, answers, first_dashboard_id, finished_at');
    if (error) { setStatus('Could not save your progress: ' + error.message, 'neg', 10000); return false; }
    // An RLS refusal on UPDATE is a success with ZERO ROWS, not an error.
    if (!data || !data.length) {
      setStatus('Your progress was not saved — this workspace may no longer be yours to set up.', 'neg', 12000);
      return false;
    }
    _session = { ..._session, ...data[0] };
    return true;
  }

  // ── Reading the records ───────────────────────────────────────────────────
  async function readAll() {
    const [entity, membership, settings, tz, connections, entitlement, usage, members, invites] = await Promise.all([
      probe(async () => must(await db.from('entities').select('id, title, meta').eq('id', _co.id).single())),
      probe(async () => must(await db.from('entity_memberships').select('role')
        .eq('entity_id', _co.id).eq('user_id', uid).maybeSingle())),
      probe(async () => must(await db.from('company_settings')
        .select('business_timezone, default_currency, attribution_store_ids, legal_name, address_line1')
        .eq('company_entity_id', _co.id).maybeSingle())),
      probe(async () => must(await db.from('supported_business_timezones')
        .select('tz_name').eq('is_supported', true).order('tz_name')) || []),
      probe(async () => must(await db.from('shopify_connections')
        .select('id, shop_domain, shop_name, is_active, sync_enabled')
        .eq('company_entity_id', _co.id)) || []),
      probe(async () => must(await db.rpc('billing_entitlement'))),
      probe(async () => must(await db.rpc('billing_usage_summary'))),
      probe(async () => must(await db.from('entity_memberships').select('user_id').eq('entity_id', _co.id)) || []),
      probe(async () => must(await db.rpc('list_org_invites')) || []),
    ]);

    const live = S.liveConnections(connections.ok ? connections.value : []);
    // Sync evidence is only fetched for connections that exist, and is matched
    // on connection_id -- never on company and job_type, which is what let an
    // unrelated green sync vouch for Shopify sales.
    const ids = live.map((c) => c.id).filter(Boolean);
    const [bootstrapJobs, salesJobs] = await Promise.all([
      ids.length
        ? probe(async () => must(await db.from('integration_bootstrap_jobs')
            .select('id, integration, connection_id, status, stages, attempts, last_error, finished_at')
            .eq('company_entity_id', _co.id).eq('integration', 'shopify')
            .order('created_at', { ascending: false })) || [])
        : { ok: true, value: [] },
      ids.length
        ? probe(async () => must(await db.from('sync_jobs')
            .select('connection_id, job_type, status, finished_at, error_message, error')
            .eq('company_entity_id', _co.id)
            .in('connection_id', ids)
            .in('job_type', S.SALES_JOB_TYPES)
            .order('finished_at', { ascending: false, nullsFirst: false })
            .limit(200)) || [])
        : { ok: true, value: [] },
    ]);

    /* The small settings, read from the modules that own them. Each probe is
       independent and fail-soft: one unreadable table makes ONE task say "I
       could not check", never the whole list say "not done". */
    const [locationMappings, channel, notifyContacts, ledgers, accounting] = await Promise.all([
      ids.length
        ? probe(async () => must(await db.from('shopify_location_mappings')
            .select('id, connection_id, location_id')
            .eq('company_entity_id', _co.id).in('connection_id', ids)) || [])
        : { ok: true, value: [] },
      probe(async () => must(await db.rpc('wow_channel_status', { p_channel: 'online' }))),
      probe(async () => must(await db.from('company_notification_contacts')
        .select('id').eq('company_entity_id', _co.id)) || []),
      probe(async () => must(await db.from('quickbooks_connections')
        .select('id, is_active').eq('company_entity_id', _co.id)) || []),
      probe(async () => must(await db.from('accounting_settings')
        .select('accounting_start_date').eq('company_entity_id', _co.id).maybeSingle())),
    ]);

    /* The marketing apps, read as records rather than asked about. Only the
       four long-granted columns: ad_platform_connections grants SELECT column
       by column, and naming an ungranted one fails the whole SELECT with
       "permission denied for table" (see loadAdConnections in
       v2/integrations.html). A failed read makes an app say "I could not
       check", never "not connected". */
    const [adConnections, klaviyo, payout] = await Promise.all([
      probe(async () => must(await db.from('ad_platform_connections')
        .select('id, platform, display_name, is_active')
        .eq('company_entity_id', _co.id)) || []),
      probe(async () => must(await db.from('klaviyo_connections')
        .select('id, display_name, is_active')
        .eq('company_entity_id', _co.id)) || []),
      // The view already scopes to the company and hides the credentials
      // themselves; `payouts_enabled` is PayPal's own answer about the
      // account, which SILO neither sets nor can hurry.
      probe(async () => must(await db.from('affiliate_payout_connection_status_v')
        .select('provider, environment, is_active, account_email, payouts_enabled, credentials_set')
        .eq('provider', 'paypal').maybeSingle())),
    ]);

    _settings = settings.ok ? settings.value : null;
    _tz = tz.ok ? (tz.value || []).map((r) => r.tz_name) : [];

    if (!_report) _report = await pickReport();
    // The data probe is the chosen report itself, run over the window the
    // dashboard states. Only attempted once a store's own import has
    // succeeded; asking before then would report an empty period as a verdict.
    const prelim = S.judgeShopify({ connections, bootstrapJobs, salesJobs, dataProbe: null });
    let dataProbe = null;
    if (prelim.stores.some((s) => s.importOutcome === 'succeeded') && _report) {
      dataProbe = await runReportProbe();
    }

    _state = {
      entity,
      membership: membership.ok ? (membership.value?.role || '') : '',
      membershipRead: membership.ok,
      settings: S.judgeSettings({ settings, companyName: entity.ok ? entity.value?.title : _co.title }),
      billing: S.judgeBilling({ entitlement, usage }),
      shopify: S.judgeShopify({ connections, bootstrapJobs, salesJobs, dataProbe }),
      team: S.judgeTeam({ members, invites }),
      tasks: S.judgeTasks({
        stores: live,
        locationMappings, channel, settings, notifyContacts, accounting,
        hasLedger: ledgers.ok && S.liveConnections(ledgers.value).length > 0,
      }),
      marketing: S.judgeMarketing({ adConnections, klaviyo }),
      paypal: S.judgePaypal(payout),
      deferred: deferred(),
      firstDashboardId: _session?.first_dashboard_id || null,
      usage: usage.ok ? usage.value : null,
      entitlement: entitlement.ok ? entitlement.value : null,
    };
    _state.tasksSummary = S.tasksSummary(_state.tasks);
  }

  /** The sales report the first dashboard is built from.
   *
   * The pilot uses an EXISTING report, never generated SQL. The preferred one
   * is a SILO system report (global to every workspace); if this database does
   * not have it, fall back to any report this owner can see that declares a
   * from/through window and returns a date plus a measure. Nothing here keys
   * off a company, a store or a title. */
  async function pickReport() {
    const want = 'id, title, queries_run, parameters, columns_metadata';
    const one = await db.from('silo_chat_saved_reports').select(want).eq('id', PREFERRED_REPORT).maybeSingle();
    if (!one.error && one.data && usableReport(one.data)) return one.data;
    const many = await db.from('silo_chat_saved_reports').select(want)
      .is('archived_at', null).order('created_at', { ascending: true }).limit(100);
    if (many.error) return null;
    return (many.data || []).find(usableReport) || null;
  }

  function usableReport(r) {
    if (!r || !Array.isArray(r.queries_run) || !r.queries_run.length) return null;
    const keys = (r.parameters || []).map((p) => p && p.key);
    if (!keys.includes('date_from') || !keys.includes('date_to')) return null;
    const meta = r.columns_metadata || {};
    const sem = Object.values(meta).map((m) => m && m.semantic);
    if (!sem.includes('date')) return null;
    if (!sem.some((s) => ['currency', 'count', 'number'].includes(s))) return null;
    // Only the declared tokens may be substituted, so a report whose SQL uses
    // anything else is not usable here.
    const sub = P.substitute(r.queries_run[0], r.parameters, WINDOW);
    return sub.error ? null : r;
  }

  /** Run the chosen report over the stated window, as the signed-in user,
   *  through the one shared report engine. */
  /* A statement the server cancelled -- a timeout under load, or a request
     the browser dropped -- says nothing about the workspace's data, and it is
     the one failure here that is likely to clear by itself. Measured on
     Baseballism 2026-12-02, this report answers in ~170ms, so a cancellation
     is contention rather than a query that cannot finish: try once more
     before reporting it. Anything else (a permission refusal, a broken
     report) is reported immediately -- retrying it would only be slower. */
  const CANCELLED = (e) => e?.code === '57014' || e?.code === '57P01'
    || /cancel+ing statement|statement timeout|query timeout/i.test(e?.message || '');

  async function runReportProbe() {
    try {
      const sub = P.substitute(_report.queries_run[0], _report.parameters, WINDOW);
      if (sub.error) return { ok: false, error: sub.error };
      let { data, error } = await db.rpc('chat_run_readonly_query', { query: sub.sql, p_offset: 0 });
      if (error && CANCELLED(error)) {
        await new Promise((r) => setTimeout(r, 1500));
        ({ data, error } = await db.rpc('chat_run_readonly_query', { query: sub.sql, p_offset: 0 }));
        if (error && CANCELLED(error)) {
          return { ok: false, error: error.message + ' (tried twice — the database was busy, not your data)' };
        }
      }
      if (error) return { ok: false, error: error.message };
      const rows = Array.isArray(data) ? data : [];
      const meta = _report.columns_metadata || {};
      const measures = Object.keys(meta).filter((k) => ['currency', 'count', 'number'].includes(meta[k]?.semantic));
      const usable = rows.some((r) => measures.some((k) => {
        const v = r[k];
        return v != null && Number.isFinite(Number(v));
      }));
      return { ok: true, rows: rows.length, usable };
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  }

  /* ── The connect step, app by app ────────────────────────────────────────
   *
   * Blake: "more like, lets connect shopify, lets connect meta, google, etc."
   * One app at a time, each with its own ask, its own Connect button and its
   * own answer, rather than a list to work through alone.
   *
   * The CURSOR is the only thing stored: how far the conversation has walked.
   * Whether an app is connected is never stored -- it is read from that app's
   * own connection rows every pass, so a store connected in another tab is
   * connected here too, and a row cannot be ticked by having pressed a button.
   */
  const APPS = S.APP_STEPS;
  function appCursor() {
    const n = Number(answers().apps_cursor || 0);
    return Math.max(0, Math.min(APPS.length, Number.isFinite(n) ? n : 0));
  }
  function appStateOf(key) {
    if (key === 'shopify') {
      const c = _state.shopify?.connected;
      return c === 'connected' ? 'connected' : c === 'unknown' ? 'unknown' : 'not_connected';
    }
    if (key === 'paypal') return _state.paypal?.state || 'unknown';
    const row = (_state.marketing?.rows || []).find((r) => r.key === key);
    return row ? row.state : 'unknown';
  }
  function appDetailOf(key) {
    if (key === 'shopify') {
      const stores = _state.shopify?.stores || [];
      return stores.length ? stores.map((x) => x.label).join(', ') : (_state.shopify?.detail || '');
    }
    if (key === 'paypal') return _state.paypal?.detail || '';
    const row = (_state.marketing?.rows || []).find((r) => r.key === key);
    return row ? row.detail : '';
  }
  /** What the person said about an app they have already walked past. Their
   *  own words are stored; the connection itself is not. */
  function appSaid(key) {
    const said = answers().apps_answers || {};
    return said[key] || null;
  }
  /* Where the walk actually stands.
   *
   * It walks the WHOLE list from the start and stops at the first app that is
   * neither connected nor already answered. The stored cursor is not a floor,
   * and this is the second half of the Snapchat lesson: `apps_cursor` is an
   * INDEX, so inserting a connector in the middle of APP_STEPS moves every app
   * after it down one. A cursor used as a floor then does two wrong things at
   * once -- it lands back on an app the person walked past AND it leaves the
   * inserted app BEHIND the floor, so the step this release exists to offer is
   * never offered to anyone mid-setup (one live session sat exactly there).
   *
   * What the person actually did is stored per KEY: their own words in
   * `apps_answers`, and the connection itself in that app's own rows, read
   * fresh every pass so a store connected in another tab or by a teammate
   * counts. Those two survive any change to the list, and the index survives
   * nothing, so the index decides nothing. The next connector can be dropped
   * anywhere in the list and every saved session is still right.
   *
   * It follows that an app stepped over as CONNECTED and since disconnected is
   * asked about again, which is the honest outcome: there is nothing connected
   * and nothing they said about it.
   */
  function appsWalk() {
    let i = 0;
    while (i < APPS.length
      && (appStateOf(APPS[i].key) === 'connected' || appSaid(APPS[i].key))) i++;
    return { from: 0, passed: APPS.slice(0, i), current: i < APPS.length ? APPS[i] : null, index: i };
  }

  /** "I have connected it": look, rather than take it as an answer. The walk
   *  steps over a connected app by itself, so seeing it IS moving on. */
  async function checkApp(app) {
    if (!await refresh()) return;
    const st = appStateOf(app.key);
    if (st === 'connected') setStatus(app.label + ' is connected.', 'pos', 8000);
    else if (st === 'unknown') setStatus('I could not check ' + app.label + ' just now. Try again, or skip it for now.', 'warn', 12000);
    else setStatus('I cannot see a ' + app.label + ' connection yet. Finish it in its own tab and press this again, or skip it for now.', 'warn', 12000);
  }

  /** Answer the app the walk is ON, and move past it.
   *
   * The new cursor comes from the WALK's position, not from the stored cursor
   * plus one: when the walk has stepped over apps that were already
   * connected, cursor+1 would land back on one of them and ask about it. */
  async function advanceApp(key, word) {
    const said = Object.assign({}, answers().apps_answers || {});
    said[key] = word;
    const next = Math.min(APPS.length, appsWalk().index + 1);
    if (await saveSession({ answers: { apps_cursor: next, apps_answers: said } })) await refresh();
  }

  // ── The conversation (deterministic; no model involved) ───────────────────
  /* The transcript is REBUILT from the step plus the derived state on every
     render. It is a view, never a source of truth: nothing in it decides
     whether a store is connected or a teammate joined. */
  function turns() {
    const t = [];
    const say = (text) => t.push({ who: 'silo', text });
    const you = (text) => t.push({ who: 'you', text });
    const a = answers();
    const at = stepIndex(_session?.step || 'settings');

    say('Let’s get your workspace set up.');

    if (at >= 0) {
      say('First, your workspace settings. These decide what every report calls “yesterday” and which currency your numbers are in. '
        + (_state.settings?.state === 'set'
          ? 'Yours read: ' + _state.settings.detail + '. Change them with the controls shown here if they are wrong.'
          : _state.settings?.detail || ''));
    }
    if (at > stepIndex('settings')) you(a.settings_said || 'Settings look right.');

    if (at >= stepIndex('billing')) {
      say('Your plan and billing, as they actually stand: ' + (_state.billing?.detail || 'not available')
        + ' Usage billing for AI is ' + usageText() + '. '
        + 'Nothing here changes by finishing setup — I will not start a subscription or switch usage billing on for you.');
    }
    if (at > stepIndex('billing')) you(a.billing_said || 'Understood.');

    if (at >= stepIndex('apps')) {
      say('Now let’s connect your apps — one at a time, and only the ones you actually use.');
      const done = at > stepIndex('apps');
      const walk = appsWalk();
      /* Shopify is the only app whose DATA is judged, and connected is never
         the same answer as data ready. It is said where Shopify is spoken
         about, not at the end of the step, so the sentence is attached to the
         app it is about. */
      const shopifyData = () => {
        if (appStateOf('shopify') === 'connected' && _state.shopify?.detail) say(_state.shopify.detail);
      };
      // Everything already answered, in the order it was answered.
      for (let i = 0; i < walk.from; i++) {
        const app = APPS[i];
        say('Let’s connect ' + app.label + '. ' + app.why);
        const said = appSaid(app.key);
        if (said) you(said);
        if (app.key === 'shopify') shopifyData();
      }
      // Apps that were connected while the person was away, or in one visit to
      // Integrations. Said, not asked.
      for (const app of walk.passed) {
        // An app the person answered reads back as the exchange they had, the
        // same as one before the cursor -- never as "already connected",
        // which would be a thing SILO cannot see and they did not say.
        const said = appSaid(app.key);
        if (said) {
          say('Let\u2019s connect ' + app.label + '. ' + app.why);
          you(said);
        } else {
          say(app.label + ' is already connected' + (appDetailOf(app.key) ? ': ' + appDetailOf(app.key) : '') + '. Nothing to do there.');
        }
        if (app.key === 'shopify') shopifyData();
      }
      if (!done && walk.current) {
        const app = walk.current;
        const st = appStateOf(app.key);
        say('Let’s connect ' + app.label + '. ' + app.why
          + (st === 'unknown' ? ' I could not check whether this one is connected.' : ' ' + app.how));
        if (app.key === 'shopify') shopifyData();
      } else if (!done) {
        say('That is every app I know how to connect.');
      }
      if (done) shopifyData();
    }
    if (a.apps_deferred) you('Not now — I will connect apps later.');
    else if (at > stepIndex('apps')) you(a.apps_said || 'That is all of them.');

    /* The small settings. Said as one sentence each, because the point is
       that the owner does not have to know these exist -- SILO names them,
       says what each one decides, opens the module that owns it, and then
       reads the answer back out of their own records. */
    if (at >= stepIndex('tasks')) {
      const sum = _state.tasksSummary;
      const open = (sum?.open || []).map((t) => t.label.toLowerCase());
      say('Now the small settings that decide whether SILO is right rather than just connected. '
        + (!sum ? 'I could not check them.'
          : sum.settled ? 'Yours are already done: ' + (_state.tasks || []).filter((t) => t.state === 'done').length + ' of them, checked against your own records.'
          : open.length
            ? 'Each one opens in its own tab, and ticks itself when I can see it done. Still to do: ' + open.join('; ') + '.'
            : 'I could not check some of them, so I am not calling them done.'));
    }
    if (a.tasks_deferred) you('Skip these for now.');
    else if (at > stepIndex('tasks')) you(a.tasks_said || 'Those are done.');

    if (at >= stepIndex('team')) {
      say('Teammates next. An invitation is not a teammate — I will show sent and joined separately, and I will not send anything until you confirm the address and the role. '
        + (_state.team?.detail || ''));
    }
    if (a.invites_deferred) you('Not now — I will invite people later.');
    // `team_said` is written ONLY by the panel that actually creates an
    // invitation, so it is the one thing here that may say one was sent.
    // Pressing Continue without sending leaves it unset, and the old
    // fallback put "Invite sent." in the person's own mouth over an
    // invitation that does not exist -- the one claim a setup whose whole
    // promise is "ticked only when SILO has verified it" cannot make.
    else if (at > stepIndex('team')) you(a.team_said || 'Done with teammates for now.');

    if (at >= stepIndex('confirm')) {
      say('Are you done connecting apps and inviting teammates for now?');
    }
    if (at > stepIndex('confirm')) you(a.confirm_said || 'Yes, done for now.');

    if (at >= stepIndex('dashboard')) {
      if (_state.firstDashboardId) {
        say('Your first dashboard is saved, privately, and I opened it under your own access to check it loads. '
          + 'It reports on ' + WINDOW_TEXT + '. Ready to finish?');
      } else if (S.canBuildDashboard(_state)) {
        const plan = _report ? S.planFirstDashboard(_report) : null;
        say('I can build your first dashboard now. It uses SILO’s existing '
          + (_report ? '“' + _report.title + '”' : 'sales') + ' report over ' + WINDOW_TEXT
          + ', which I have just verified has usable rows. '
          + (plan && plan.ok ? S.planSummary(plan) + ' ' : '')
          + 'It will be saved privately to you.');
      } else {
        const b = S.dashboardBlocker(_state) || {};
        say('I cannot build a first dashboard from verified data yet. ' + (b.text || '')
          + ' You can leave this and come back — your progress is saved.');
      }
    }
    if (_session?.status === 'deferred') {
      // Saving and leaving the thread untouched read as a dead button: same
      // message, same chips, a toast that is gone in eight seconds. The pause
      // is a turn of the conversation like any other.
      you('I will finish this later.');
      say('Saved. Nothing is marked complete that I have not verified, and everything you did is kept. '
        + words.resumes);
    }
    if (_session?.status === 'finished') {
      you('Ready to finish.');
      say(words.finished);
      // Setup ends on an open door, not a full stop (Blake: "it should end
      // with, any questions?"). The handover is to Ask SILO, which answers
      // against the same records this conversation just read -- so a question
      // this script cannot answer still has somewhere to go.
      say(words.questions);
      const asked = answers().finish_said;
      if (asked) {
        you(asked);
        say(words.anyTime);
      }
    }
    return t;
  }

  function usageText() {
    const u = _state.billing?.usageBilling;
    if (u === 'on') return 'ON (you switched it on in Billing)';
    if (u === 'off') return 'OFF';
    if (u === 'unavailable') return 'not configured in this workspace';
    return 'not readable right now';
  }

  // ── Chips: the only way the conversation advances ─────────────────────────
  function chipsFor() {
    const step = _session?.step || 'settings';
    const out = [];
    const chip = (label, kind, fn) => out.push({ label, kind, fn });

    if (_session?.status === 'finished') {
      chip(opts.ask ? 'Ask a question' : 'Ask SILO a question', 'primary', async () => {
        if (!opts.ask) openModule('/v2/silo-chat.html', 'Ask SILO');
        // Recorded so the closing turn answers what they actually pressed
        // instead of asking the same question again on the next render.
        const saved = await saveSession({ answers: { finish_said: opts.ask ? 'I have a question.' : 'I have a question — taking it to Ask SILO.' } });
        if (opts.ask) { opts.ask(); return; }
        if (saved) await refresh();
      });
      chip('No questions', 'ghost', async () => {
        if (await saveSession({ answers: { finish_said: 'No questions for now.' } })) await refresh();
      });
      chip('Reopen setup', 'ghost', async () => {
        if (await saveSession({ status: 'active', step: 'dashboard' })) await refresh();
      });
      return out;
    }

    if (step === 'settings') {
      const ok = _state.settings?.state === 'set';
      chip(ok ? 'These look right' : 'Continue anyway', ok ? 'primary' : 'ghost', async () => {
        if (await saveSession({ step: 'billing', answers: { settings_said: ok ? 'Settings look right.' : 'I will come back to the settings.' } })) await refresh();
      });
    } else if (step === 'billing') {
      chip('Got it', 'primary', async () => {
        if (await saveSession({ step: 'apps', answers: { billing_said: 'Understood.' } })) await refresh();
      });
      chip('Back', 'ghost', async () => { if (await saveSession({ step: 'settings' })) await refresh(); });
    } else if (step === 'apps') {
      const walk = appsWalk();
      if (walk.current) {
        const app = walk.current;
        const on = appStateOf(app.key) === 'connected';
        chip(on ? 'Connected — next' : 'I have connected it', on ? 'primary' : 'ghost',
          () => (on ? advanceApp(app.key, app.label + ' is connected.') : checkApp(app)));
        // Saying no is an answer, not a failure: most companies do not use all
        // of these, and the walk must not feel like a list of chores.
        chip('We don’t use ' + app.label, 'ghost', () => advanceApp(app.key, 'We don’t use ' + app.label + '.'));
        chip('Skip for now', 'ghost', () => advanceApp(app.key, 'I will come back to ' + app.label + '.'));
      } else {
        chip('Continue', 'primary', async () => {
          if (await saveSession({ step: 'tasks', answers: { apps_deferred: false, apps_said: 'That is all of them.' } })) await refresh();
        });
      }
      chip('Not now', 'ghost', async () => {
        if (await saveSession({ step: 'tasks', answers: { apps_deferred: true } })) await refresh();
      });
      chip('Back', 'ghost', async () => {
        /* Back steps from where the WALK is, never from the stored cursor:
           the two are not the same number once the walk has stepped over an
           app that is connected or already answered, and cursor-1 would throw
           the person back past the question they are looking at. */
        let back = appsWalk().index - 1;
        /* Over anything the walk would only step forward over again: a
           CONNECTED app has nothing to answer, so Back on it would land on
           the same question -- and clearing its answer would replace their own
           words with "already connected", which they did not say. */
        while (back >= 0 && appStateOf(APPS[back].key) === 'connected') back--;
        if (back >= 0) {
          /* Going back to an app means re-answering it, so its stored answer
             is dropped -- otherwise the walk, which steps over anything
             already answered, would carry them straight forward again. */
          const said = { ...(answers().apps_answers || {}) };
          delete said[APPS[back].key];
          if (await saveSession({ answers: { apps_cursor: back, apps_answers: said } })) await refresh();
          return;
        }
        if (await saveSession({ step: 'billing' })) await refresh();
      });
    } else if (step === 'tasks') {
      // The settled/not-settled wording is the SUMMARY's, so the button cannot
      // say "all set" over a list that still has an open or unreadable row.
      const settled = !!_state.tasksSummary?.settled;
      chip(settled ? 'Continue' : 'Check again', settled ? 'primary' : 'ghost', async () => {
        if (settled) {
          if (await saveSession({ step: 'team', answers: { tasks_deferred: false, tasks_said: 'Those are done.' } })) await refresh();
        } else { await check(); }
      });
      if (!settled) {
        chip('Skip these for now', 'ghost', async () => {
          if (await saveSession({ step: 'team', answers: { tasks_deferred: true } })) await refresh();
        });
      }
      chip('Back', 'ghost', async () => { if (await saveSession({ step: 'apps' })) await refresh(); });
    } else if (step === 'team') {
      chip('Continue', 'primary', async () => {
        if (await saveSession({ step: 'confirm', answers: { invites_deferred: false } })) await refresh();
      });
      chip('Not now', 'ghost', async () => {
        if (await saveSession({ step: 'confirm', answers: { invites_deferred: true } })) await refresh();
      });
      chip('Back', 'ghost', async () => { if (await saveSession({ step: 'tasks' })) await refresh(); });
    } else if (step === 'confirm') {
      chip('Yes, done for now', 'primary', async () => {
        if (await saveSession({ step: 'dashboard', answers: { confirm_said: 'Yes, done for now.' } })) await refresh();
      });
      chip('Not yet', 'ghost', async () => {
        if (await saveSession({ step: 'apps', answers: { confirm_said: 'Not yet.' } })) await refresh();
      });
    } else if (step === 'dashboard') {
      if (_state.firstDashboardId) {
        chip('Ready to finish', 'primary', async () => {
          if (await saveSession({ status: 'finished' })) { await refresh(); setStatus('Set up. You can reopen this any time.', 'pos', 8000); }
        });
        chip('Not yet', 'ghost', async () => { setStatus('Left open. Nothing is marked complete.', 'info', 5000); });
      } else {
        chip('Check again', 'ghost', () => check());
        // Once it IS deferred the button has nothing left to do, and a chip
        // that repeats its own last turn reads as a broken one.
        if (_session?.status !== 'deferred') chip('Finish later', 'ghost', async () => {
          if (await saveSession({ status: 'deferred' })) {
            await refresh();
            setStatus('Saved. ' + words.resumes, 'pos', 8000);
            if (opts.onLater) opts.onLater();
          }
        });
      }
      chip('Back', 'ghost', async () => { if (await saveSession({ step: 'confirm' })) await refresh(); });
    }
    return out;
  }

  // ── The action panel: the REAL control for the current step ───────────────
  function renderPanel() {
    const step = _session?.step || 'settings';
    // The host lives INSIDE the thread, under the message that asks for it,
    // so it exists only once the conversation has been rendered.
    const host = el('panel');
    if (!host) return;
    host.textContent = '';

    if (step === 'settings') return panelSettings(host);
    if (step === 'billing') return panelBilling(host);
    if (step === 'apps') return panelApps(host);
    if (step === 'tasks') return panelTasks(host);
    if (step === 'team') return panelTeam(host);
    if (step === 'confirm') return panelConfirm(host);
    if (step === 'dashboard') return panelDashboard(host);
  }

  const node = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  function field(labelText, control) {
    const l = node('label', 'onb-field');
    l.append(node('span', null, labelText), control);
    return l;
  }
  function hint(text) { return node('div', 'onb-hint', text); }
  function pill(text, tone) {
    return node('span', 'bcn-pill' + (tone ? ' bcn-pill--' + tone : ''), text);
  }

  function panelSettings(host) {
    const canEdit = _state.membership === 'owner_admin';
    const name = node('input', 'bcn-field');
    name.value = (_state.entity?.ok && _state.entity.value?.title) || _co.title || '';
    name.disabled = !canEdit;
    const tz = node('select', 'bcn-field');
    const current = _settings?.business_timezone || '';
    const offered = _tz.slice();
    if (current && !offered.includes(current)) offered.unshift(current);
    if (!offered.length && current) offered.push(current);
    for (const z of offered) {
      const o = node('option', null, z); o.value = z; tz.append(o);
    }
    if (!offered.length) { const o = node('option', null, 'No timezones available'); o.value = ''; tz.append(o); }
    tz.value = current;
    tz.disabled = !canEdit;
    const cur = node('input', 'bcn-field');
    cur.value = _settings?.default_currency || '';
    cur.maxLength = 3;
    cur.disabled = !canEdit;

    host.append(
      field('Company name', name),
      field('Business timezone', tz),
      field('Reporting currency', cur),
      hint(canEdit
        ? 'These are the same controls as Workspace settings → Company, and they write to the same place.'
        : 'Only a workspace owner can change these. Nothing on this page will change them for you.'),
    );
    const row = node('div', 'onb-actions');
    const save = node('button', 'bcn-btn bcn-btn--primary', 'Save settings');
    save.type = 'button';
    save.disabled = !canEdit;
    save.addEventListener('click', () => saveSettings(name, tz, cur, save));
    const open = moduleLink('Open Workspace settings', '/v2/settings-company.html', 'Workspace settings', 'ghost');
    row.append(save, open);
    host.append(row);
  }

  async function saveSettings(name, tz, cur, btn) {
    if (_busy) return;
    const title = name.value.trim();
    const currency = cur.value.trim().toUpperCase();
    if (!title) { setStatus('A company name is required.', 'neg', 8000); return; }
    if (!/^[A-Z]{3}$/.test(currency)) { setStatus('Currency must be a three-letter code, e.g. USD.', 'neg', 8000); return; }
    if (!tz.value) { setStatus('Pick a business timezone.', 'neg', 8000); return; }
    if (!await companyStillOurs()) return;
    _busy = true; btn.disabled = true;
    setStatus('Saving…', 'info');
    try {
      const currentTitle = (_state.entity?.ok && _state.entity.value?.title) || _co.title || '';
      if (title !== currentTitle) {
        // Through the RPC, as Workspace settings does: `entities` has no update
        // policy, by design.
        const { error } = await db.rpc('set_workspace_company_name', { p_title: title });
        if (error) throw error;
      }
      if (tz.value !== (_settings?.business_timezone || '') || currency !== (_settings?.default_currency || '')) {
        const { data, error } = await db.from('company_settings')
          .update({ business_timezone: tz.value, default_currency: currency })
          .eq('company_entity_id', _co.id)
          .select('company_entity_id');
        if (error) throw error;
        // An RLS refusal on UPDATE is a success with zero rows. Saying "saved"
        // here is how a settings page lies.
        if (!data || !data.length) {
          throw new Error('Those settings were not saved — your account may no longer have owner access here.');
        }
      }
      setStatus('Saved.', 'pos', 5000);
      await refresh();
    } catch (e) {
      setStatus(e?.message || String(e), 'neg', 15000);
    } finally { _busy = false; }
  }

  function panelBilling(host) {
    const facts = node('div', 'onb-facts');
    const ent = _state.entitlement || {};
    const fact = (k, v) => {
      const r = node('div', 'onb-fact');
      r.append(node('span', null, k), node('span', null, v));
      facts.append(r);
    };
    fact('Plan state', _state.billing?.state || 'unknown');
    if (ent.subscription_status) fact('Subscription', String(ent.subscription_status));
    if (_state.billing?.trialDaysLeft != null) fact('Trial', _state.billing.trialDaysLeft + ' day(s) left');
    if (ent.trial_ends_at) fact('Trial ends', new Date(ent.trial_ends_at).toLocaleDateString());
    fact('AI usage billing', usageText());
    host.append(facts, hint(
      'Read from your own billing records. SILO does not quote you a price here, start a subscription, '
      + 'or switch usage billing on because setup finished — both of those live on the Billing tab and '
      + 'need you to do them deliberately.'));
    const row = node('div', 'onb-actions');
    const open = moduleLink('Open Billing', '/v2/billing.html', 'Billing', 'primary');
    row.append(open);
    host.append(row);
  }

  /* One app's panel: what the records say about THIS app, and the one button
     that opens the place it is connected. Shopify keeps the existing
     navigate-and-return path (its connect leaves the browser for Shopify and
     comes back through Integrations); every other app is a sign-in inside
     Integrations, so it opens in its own tab and the conversation stays put. */
  function panelApps(host) {
    /* The stores stay on screen for the whole step, whichever app the walk is
       on. Shopify is the one app whose DATA the first dashboard stands on, so
       "Connected", "Importing" and "Data ready" are three different answers
       and all three have to stay visible while the person works through Meta,
       Google and the rest. */
    const sh = _state.shopify || {};
    for (const st of (sh.stores || [])) {
      const box = node('div', 'onb-store');
      box.append(node('div', 'onb-store-name', st.label));
      const p2 = node('div', 'onb-store-pills');
      p2.append(pill('Connected', 'pos'));
      const d = sh.data;
      if (st.importOutcome === 'succeeded' && d === 'ready') p2.append(pill('Data ready', 'pos'));
      else if (st.importOutcome === 'succeeded' && d === 'empty') p2.append(pill('No orders in window'));
      else if (st.importOutcome === 'running') p2.append(pill('Importing'));
      else if (st.importOutcome === 'failed') p2.append(pill('Import failed', 'neg'));
      else if (st.importOutcome === 'unknown') p2.append(pill('Import state unknown'));
      else p2.append(pill('Import not started'));
      box.append(p2);
      if (st.importDetail) box.append(hint(st.importDetail));
      host.append(box);
    }

    const walk = appsWalk();
    if (!walk.current) {
      host.append(hint('Every app I know how to connect has been through. Integrations is always there if you '
        + 'add another one later.'));
      const done = node('div', 'onb-actions');
      done.append(moduleLink('Open Integrations', '/v2/integrations.html', 'Integrations'));
      host.append(done);
      return;
    }

    /* The app the conversation is ON: what its own records say, and the one
       button that opens where it is connected. */
    const app = walk.current;
    const state = appStateOf(app.key);
    if (app.key !== 'shopify' || !(sh.stores || []).length) {
      const pills = node('div', 'onb-store-pills');
      pills.append(state === 'connected' ? pill(app.label + ' connected', 'pos')
        : state === 'unknown' ? pill(app.label + ' — could not check') : pill(app.label + ' — not connected yet'));
      host.append(pills);
    }
    if (app.key !== 'shopify' && appDetailOf(app.key)) host.append(hint(appDetailOf(app.key)));

    const row = node('div', 'onb-actions');
    const where = app.key === 'paypal' ? 'Affiliate Studio' : 'Integrations';
    if (app.key === 'shopify') {
      /* Shopify keeps the EXISTING navigate-and-return path: its connect
         leaves the browser for Shopify and comes back through Integrations,
         so a new tab would strand the person in the wrong one. */
      const go = node('button', 'bcn-btn bcn-btn--primary',
        state === 'connected' ? 'Open Integrations' : 'Connect ' + app.label);
      go.type = 'button';
      go.addEventListener('click', () => toIntegrations());
      row.append(go);
    } else {
      // Every other app is set up inside its own module, so its own tab keeps
      // the conversation where it is.
      row.append(moduleLink(state === 'connected' ? 'Open ' + where : 'Connect ' + app.label,
        app.url || '/v2/integrations.html', where, state === 'connected' ? 'ghost' : 'primary'));
    }
    /* The same step-by-step drawer Integrations opens, not a second copy of
       the instructions: an app that has to be CREATED on the other side
       (Shopify's Dev Dashboard app, a PayPal Live app) is where setup
       actually goes wrong, and a paraphrase here would drift from the one
       people are given everywhere else. */
    if (app.guide && window.SiloIntegrationGuides) {
      const steps = node('button', 'bcn-btn bcn-btn--ghost', 'Show me the steps');
      steps.type = 'button';
      steps.addEventListener('click', () => {
        if (!window.SiloIntegrationGuides.open(app.guide)) {
          setStatus('That guide could not be opened. ' + where + ' has it too.', 'warn', 8000);
        }
      });
      row.append(steps);
    }
    const again = node('button', 'bcn-btn bcn-btn--ghost', 'Check again');
    again.type = 'button';
    again.addEventListener('click', () => check());
    row.append(again);
    host.append(row);
  }

  /** Hand over to the EXISTING Integrations Shopify flow, and arrange the way
   *  back. The OAuth callback's redirect is not touched (it is an edge
   *  function, and changing it would redeploy it): instead this leaves a
   *  short-lived marker that Integrations reads after a successful connect, so
   *  the owner returns to this same onboarding session. */
  function toIntegrations() {
    try {
      localStorage.setItem('silo:onboarding:return', JSON.stringify({
        company_entity_id: _co.id, at: Date.now(), to: opts.returnTo || '/v2/onboarding.html',
      }));
    } catch (_) { /* a blocked localStorage costs the return trip, nothing else */ }
    location.href = '/v2/integrations.html#shopify';
  }

  /** Open a module in its OWN tab, and say so.
   *
   * A new tab, not a navigation: the conversation stays where it is, so coming
   * back is a tab switch rather than a journey, and the focus listener already
   * re-derives every task the moment they return. The opener is cut by hand:
   * with 'noopener' in the features window.open ALWAYS returns null, so every
   * tab that did open was reported as blocked.
   */
  /** A real link (middle-click, copy, open in background all work) that still
   *  opens in its own tab, so the conversation is never navigated away from. */
  function moduleLink(text, url, label, kind) {
    const a = node('a', 'bcn-btn bcn-btn--' + (kind || 'ghost'), text);
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.addEventListener('click', () => setStatus(
      'Opened ' + label + ' in a new tab. Come back here when you are done and I will re-check.', 'info', 8000));
    return a;
  }

  function openModule(url, label) {
    const w = window.open(url, '_blank');
    if (!w) {
      setStatus('Your browser blocked the new tab. Open ' + label + ' yourself at ' + url + '.', 'warn', 12000);
      return;
    }
    try { w.opener = null; } catch (_) {}
    setStatus('Opened ' + label + ' in a new tab. Come back here when you are done and I will re-check.', 'info', 8000);
  }

  /* The small settings, one row each: what it is, why it matters, where it
     lives, and what the records currently say. Nothing here is ticked by
     pressing anything on this page -- the only way a row goes green is the
     module's own records changing. */
  function panelTasks(host) {
    const tasks = _state.tasks || [];
    const sum = _state.tasksSummary;
    if (!tasks.length) {
      host.append(hint('Nothing to set here yet. Connect a store first and these appear.'));
      return;
    }

    for (const t of tasks) {
      const box = node('div', 'onb-store');
      const head = node('div', 'onb-store-pills');
      head.append(
        t.state === 'done' ? pill('Done', 'pos')
          : t.state === 'partial' ? pill('Partly done', 'accent')
          : t.state === 'unknown' ? pill('Could not check')
          : pill(t.required ? 'Needed' : 'Optional', t.required ? 'accent' : null));
      box.append(node('div', 'onb-store-name', t.label), head);
      box.append(hint(t.why));
      box.append(hint(t.detail));
      const row = node('div', 'onb-actions');
      const open = node('button', 'bcn-btn ' + (t.required && t.state !== 'done' ? 'bcn-btn--primary' : 'bcn-btn--ghost'),
        (t.state === 'done' ? 'Review in ' : 'Open ') + t.module);
      open.type = 'button';
      open.addEventListener('click', () => openModule(t.url, t.module));
      row.append(open);
      box.append(row);
      host.append(box);
    }

    if (sum) {
      host.append(hint(sum.settled
        ? 'Every needed setting is done. The optional ones can wait.'
        : sum.unknown.length
          ? 'SILO could not check ' + sum.unknown.length + ' of these, so it is not claiming they are done.'
          : sum.requiredDone + ' of ' + sum.requiredTotal + ' needed settings are done. These are read from your own records — finish one in its own tab and come back, and it ticks itself.'));
    }
  }

  function panelTeam(host) {
    const t = _state.team || {};
    const facts = node('div', 'onb-facts');
    const fact = (k, v) => { const r = node('div', 'onb-fact'); r.append(node('span', null, k), node('span', null, v)); facts.append(r); };
    fact('Joined', t.joined == null ? 'could not check' : String(t.joined));
    fact('Invited, not joined', t.invited == null ? 'could not check' : String(t.invited));
    host.append(facts);

    if (_lastInvite) {
      host.append(hint('Invitation created for ' + _lastInvite.email + '. This link is shown once — copy it, or email it.'));
      const link = node('input', 'bcn-field onb-link');
      link.readOnly = true; link.value = _lastInvite.link;
      host.append(link);
      const row = node('div', 'onb-actions');
      const copy = node('button', 'bcn-btn bcn-btn--ghost', 'Copy link');
      copy.type = 'button';
      copy.addEventListener('click', () => { link.select(); navigator.clipboard?.writeText(link.value); setStatus('Copied.', 'pos', 3000); });
      const mail = node('button', 'bcn-btn bcn-btn--primary', 'Email it');
      mail.type = 'button';
      mail.addEventListener('click', () => emailInvite(mail));
      const another = node('button', 'bcn-btn bcn-btn--ghost', 'Invite someone else');
      another.type = 'button';
      another.addEventListener('click', () => { _lastInvite = null; renderPanel(); });
      row.append(copy, mail, another);
      host.append(row);
      return;
    }

    const mail = node('input', 'bcn-field');
    mail.type = 'email'; mail.placeholder = 'name@company.com';
    const role = node('select', 'bcn-field');
    for (const [v, l] of [['user', 'Member'], ['admin', 'Admin'], ['owner', 'Owner']]) {
      const o = node('option', null, l); o.value = v; role.append(o);
    }
    const dept = node('select', 'bcn-field');
    for (const d of ['', 'ops', 'finance', 'logistics', 'marketing', 'retail', 'exec']) {
      const o = node('option', null, d || 'No department'); o.value = d; dept.append(o);
    }
    host.append(field('Email address', mail), field('Role', role), field('Department', dept));

    if (_pendingInvite) {
      const box = node('div', 'onb-store');
      box.append(node('div', 'onb-store-name', _pendingInvite.email));
      box.append(hint('Send an invitation to ' + _pendingInvite.email + ' as '
        + ({ user: 'Member', admin: 'Admin', owner: 'Owner' }[_pendingInvite.role] || _pendingInvite.role)
        + (_pendingInvite.department ? ' in ' + _pendingInvite.department : '') + '?'));
      const row = node('div', 'onb-actions');
      const yes = node('button', 'bcn-btn bcn-btn--primary', 'Confirm and create the invitation');
      yes.type = 'button';
      yes.addEventListener('click', () => createInvite(yes));
      const no = node('button', 'bcn-btn bcn-btn--ghost', 'Cancel');
      no.type = 'button';
      no.addEventListener('click', () => { _pendingInvite = null; renderPanel(); });
      row.append(yes, no);
      box.append(row);
      host.append(box);
      return;
    }

    host.append(hint('Nothing is sent until you confirm the address and the role on the next step. '
      + 'Creating an invitation produces a link; emailing it is a second, separate press.'));
    const row = node('div', 'onb-actions');
    const review = node('button', 'bcn-btn bcn-btn--primary', 'Review this invitation');
    review.type = 'button';
    review.addEventListener('click', () => {
      const addr = mail.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) { setStatus('That does not look like an email address.', 'neg', 8000); return; }
      _pendingInvite = { email: addr, role: role.value, department: dept.value || null };
      renderPanel();
    });
    const open = moduleLink('Open Team', '/v2/settings-team.html', 'Team', 'ghost');
    row.append(review, open);
    host.append(row);
  }

  async function createInvite(btn) {
    if (_busy || !_pendingInvite) return;
    if (!await companyStillOurs()) return;
    _busy = true; btn.disabled = true;
    setStatus('Creating the invitation…', 'info');
    try {
      // The same RPC the Team tab calls, with the same arguments. Creating an
      // invitation revokes any live one for that address, so exactly one link
      // is ever valid.
      const { data, error } = await db.rpc('create_org_invite', {
        p_email: _pendingInvite.email, p_role: _pendingInvite.role, p_department: _pendingInvite.department,
      });
      if (error) throw error;
      _lastInvite = {
        email: data.email, invite_id: data.invite_id, token: data.token,
        link: `${location.origin}/pages/login.html?invite=${encodeURIComponent(data.token)}`,
      };
      _pendingInvite = null;
      await saveSession({ answers: { team_said: 'Invitation created for ' + data.email + '.', invites_deferred: false } });
      setStatus('Invitation created. Nothing has been emailed yet.', 'pos', 8000);
      await refresh();
    } catch (e) {
      setStatus(e?.message || String(e), 'neg', 15000);
    } finally { _busy = false; }
  }

  async function emailInvite(btn) {
    if (!_lastInvite) return;
    btn.disabled = true;
    setStatus('Sending…', 'info');
    try {
      const { data, error } = await db.functions.invoke('org-invite-send', {
        body: { invite_id: _lastInvite.invite_id, token: _lastInvite.token },
      });
      if (error) throw error;
      if (!data?.email_sent) throw new Error('email service not configured');
      setStatus('Emailed ' + _lastInvite.email + '. They are invited, not joined — that shows above once they accept.', 'pos', 9000);
    } catch (e) {
      // The link is already on screen; a failed send is not a failed invite.
      setStatus('The invitation exists, but the email did not send: ' + (e?.message || String(e))
        + ' Copy the link and send it yourself.', 'neg', 15000);
    } finally { btn.disabled = false; }
  }

  function panelConfirm(host) {
    const facts = node('div', 'onb-facts');
    const fact = (k, v) => { const r = node('div', 'onb-fact'); r.append(node('span', null, k), node('span', null, v)); facts.append(r); };
    fact('Apps', (_state.shopify?.connected === 'connected' ? 'connected' : 'none connected')
      + (deferred().apps ? ' (deferred)' : ''));
    fact('Data', _state.shopify?.data || 'unknown');
    fact('Teammates', (_state.team?.state || 'unknown') + (deferred().invites ? ' (deferred)' : ''));
    host.append(facts, hint('Either one can wait. Saying yes only means I should try to build your first '
      + 'dashboard from whatever is verified now.'));
  }

  function panelDashboard(host) {
    if (_state.firstDashboardId) {
      host.append(hint('Saved privately to you, over ' + WINDOW_TEXT + '. Opened and re-read under your own access.'));
      if (opts.openDashboard) {
        const open = node('button', 'bcn-btn bcn-btn--primary', 'Open your dashboard');
        open.type = 'button';
        open.addEventListener('click', () => opts.openDashboard(_state.firstDashboardId));
        const only = node('div', 'onb-actions');
        only.append(open);
        host.append(only);
        return;
      }
      const link = moduleLink('Open your dashboard', '/v3/dashboard.html?id=' + encodeURIComponent(_state.firstDashboardId), 'your dashboard', 'primary');
      const row = node('div', 'onb-actions');
      row.append(link);
      host.append(row);
      host.append(node('div', 'onb-link', link.href));
      return;
    }
    const can = S.canBuildDashboard(_state);
    if (!can) {
      const b = S.dashboardBlocker(_state) || {};
      host.append(hint(b.text || ''));
      if (b.kind === 'not_connected') {
        const row = node('div', 'onb-actions');
        const go = node('button', 'bcn-btn bcn-btn--primary', 'Connect a store');
        go.type = 'button'; go.addEventListener('click', () => toIntegrations());
        row.append(go); host.append(row);
      }
      if (b.kind === 'syncing') host.append(hint('I am re-checking on my own while you wait.'));
      return;
    }
    const plan = _report ? S.planFirstDashboard(_report) : null;
    host.append(hint('Built from SILO’s existing ' + (_report ? '“' + _report.title + '”' : 'sales')
      + ' report — no generated SQL, no new dashboard system. '
      + (plan && plan.ok ? S.planSummary(plan) : '')));
    const row = node('div', 'onb-actions');
    const make = node('button', 'bcn-btn bcn-btn--primary', 'Build my first dashboard');
    make.type = 'button';
    make.addEventListener('click', () => buildDashboard(make));
    row.append(make);
    host.append(row);
  }

  /** Create the first dashboard, once.
   *
   * Retry-safety is in the database (onboarding_first_dashboard claims the id
   * on the session row inside one transaction), so a double click, a refresh
   * mid-flight and a second tab all end with ONE dashboard. The button is also
   * disabled while in flight, which is a courtesy, not the guarantee. */
  async function buildDashboard(btn) {
    if (_busy) return;
    // Claimed SYNCHRONOUSLY, before the first await. Setting it afterwards let
    // a second click through in the window the workspace recheck was awaiting,
    // so one double click sent two creation requests -- found by
    // v2/tests/browser/onboarding-pilot.test.js. The database refuses to make a
    // second dashboard either way (onboarding_first_dashboard claims the id on
    // the session row); this is what stops the second REQUEST.
    _busy = true; btn.disabled = true;
    try {
      if (!S.canBuildDashboard(_state)) { setStatus('Not yet — the data for that window is not verified.', 'neg', 8000); return; }
      if (!await companyStillOurs()) return;
      setStatus('Building your first dashboard…', 'info');
      // The tiles are PLANNED from the report's own column semantics, so a
      // report with more to say produces a fuller board and one with less does
      // not get tiles over columns it does not have. See planFirstDashboard.
      const plan = S.planFirstDashboard(_report);
      if (!plan.ok) throw new Error(plan.reason);
      const widgets = plan.widgets;
      const { data, error } = await db.rpc('onboarding_first_dashboard', {
        p_name: (_co.title ? _co.title + ' — first dashboard' : 'First dashboard'),
        p_description: 'Created during setup from SILO’s "' + _report.title + '" report, over ' + WINDOW_TEXT + '.',
        p_report_id: _report.id,
        p_widgets: widgets,
        p_filter_state: WINDOW,
      });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      const id = result?.dashboard_id;
      if (!id) throw new Error('The dashboard was not created.');

      // Verify it loads under the owner's NORMAL access: read it back through
      // the same RLS any page would, including its widgets. A dashboard that
      // cannot be read is not a dashboard, and announcing a link to one is
      // worse than failing here.
      const check = await db.from('dashboards').select('id, name, visibility').eq('id', id).maybeSingle();
      if (check.error) throw check.error;
      if (!check.data) throw new Error('The dashboard was created but cannot be read back under your access.');
      const w = await db.from('dashboard_widgets').select('id').eq('dashboard_id', id);
      if (w.error) throw w.error;
      if (!w.data || !w.data.length) throw new Error('The dashboard was created with no tiles.');

      await loadSessionInto();
      setStatus(result.created
        ? 'Dashboard created, saved privately, and verified it loads for you.'
        : 'You already had a first dashboard from this setup — here it is again.', 'pos', 9000);
      await refresh();
    } catch (e) {
      setStatus(notInstalled(e)
        ? 'The onboarding pilot is not installed in this database yet, so no dashboard was created.'
        : ('Could not create your first dashboard: ' + (e?.message || String(e)) + ' Nothing was half-made.'), 'neg', 15000);
    } finally { _busy = false; }
  }

  async function loadSessionInto() {
    try { const s = await loadSession(); if (s) _session = s; } catch (_) {}
  }

  // ── Render ────────────────────────────────────────────────────────────────
  /* Ask SILO's chat, with Ask SILO's markup: ac-msg / ac-avatar / ac-bubble.
     Text goes in through textContent, never innerHTML -- a workspace name, a
     shop domain and a recorded sync error all land in these bubbles, and none
     of them is ours to trust. */
  let _stickToBottom = true;
  function renderThread() {
    const host = el('thread');
    host.textContent = '';
    for (const t of turns()) {
      const row = node('div', 'ac-msg ac-msg--' + (t.who === 'you' ? 'user' : 'assistant'));
      row.append(node('div', 'ac-avatar', t.who === 'you' ? (email[0] || 'U').toUpperCase() : 'S'));
      const body = node('div', null);
      body.append(node('div', 'ac-bubble', t.text));
      row.append(body);
      host.append(row);
    }
    /* The controls for the step go here: under SILO's last message, inside the
       conversation, because that is where the person is already reading. The
       id is kept so every re-render path (an invite confirmed, a dashboard
       built) still finds its host. */
    const inline = node('div', 'onb-inline');
    inline.id = 'panel';
    host.append(inline);

    /* The dots while an import is actually running. They say "wait" without
       inventing a percentage or an eta, and they stop the moment the derived
       state says the sync finished, failed or came back empty. */
    if (_state.shopify?.data === 'syncing' && _session?.status !== 'finished') {
      const row = node('div', 'ac-msg ac-msg--assistant');
      row.append(node('div', 'ac-avatar', 'S'));
      const bubble = node('div', 'ac-bubble');
      const dots = node('div', 'ac-typing');
      dots.append(node('span'), node('span'), node('span'));
      bubble.append(dots);
      row.append(bubble);
      host.append(row);
    }
    /* Whatever reflows the conversation AFTER this scroll undoes it. The
       measured case: the reply rail wrapped to a second row once the web font
       arrived, the log lost 49px of height, and the step's own Connect button
       ended just below the fold at scrollTop 66 of 115. So BOTH boxes are
       watched -- the panel, which grows the content, and the log itself,
       which shrinks when the rail below it grows. */
    if (window.ResizeObserver) {
      if (!_ro) _ro = new ResizeObserver(() => stickToBottom());
      _ro.disconnect();
      _ro.observe(inline);
      _ro.observe(host);
    }
  }
  let _ro = null;

  /* Scrolling once is not enough: the panel is filled into the thread after
     it renders, and a web font arriving afterwards re-flows every bubble. A
     single scroll therefore landed PART WAY down and left the step's own
     Connect button just under the fold -- measured at scrollTop 66 of 115.
     So: now, on the next frame, and once the fonts have settled. */
  /* Following the conversation is a decision the PERSON makes by scrolling,
     not something inferred from a position that a re-render has already
     moved. Inferring it read a scroll the page itself had just performed as
     "they scrolled up", and froze the view part way down. */
  function watchScroll() {
    const host = el('thread');
    if (!host || host.dataset.scrollWatched) return;
    host.dataset.scrollWatched = '1';
    host.addEventListener('scroll', () => {
      _stickToBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 40;
    }, { passive: true });
  }

  function stickToBottom() {
    if (!_stickToBottom) return;
    const host = el('thread');
    if (host) host.scrollTop = host.scrollHeight;
  }

  /* On a phone the conversation is as long as itself and the PAGE scrolls, so
     a press has to bring the next ask up or it lands under the fold. */
  function toCurrentAsk(tries = 0) {
    const log = el('thread');
    // The canvas puts it on the page a frame or two after the first read.
    if (!log.isConnected) { if (tries < 60) requestAnimationFrame(() => toCurrentAsk(tries + 1)); return; }
    if (log.scrollHeight > log.clientHeight + 1 || (_session?.step || 'settings') === 'settings') return;
    if (!window.matchMedia('(max-width: 1040px)').matches) return;
    const said = log.querySelectorAll('.ac-msg--assistant');
    said[said.length - 1]?.scrollIntoView({ block: 'start' });
  }

  function renderChips() {
    const host = el('chips');
    host.textContent = '';
    for (const c of chipsFor()) {
      const b = node('button', 'bcn-btn bcn-btn--' + (c.kind === 'primary' ? 'primary' : 'ghost'), c.label);
      b.type = 'button';
      b.addEventListener('click', async () => {
        b.disabled = true;
        try { await c.fn(); } finally { b.disabled = false; }
      });
      host.append(b);
    }
  }

  function renderSummary() {
    const p = S.progress(_state);
    const host = el('summary');
    host.textContent = '';
    for (const r of p.rows) {
      const row = node('div', 'onb-sum-row');
      row.append(node('div', 'onb-sum-mark' + (r.done ? ' onb-sum-mark--done' : ''),
        r.done ? '✓' : (r.deferred ? '—' : '·')));
      const body = node('div');
      body.append(node('div', 'onb-sum-label', r.label + (r.deferred && !r.done ? ' (later)' : '')));
      const detail = node('div', 'onb-sum-text', r.text || '');
      detail.title = r.text || '';
      body.append(detail);
      row.append(body);
      host.append(row);
    }
    el('progressCount').textContent = p.done + ' / ' + p.total;
    if (opts.onProgress) opts.onProgress(p, _session);
    el('stepPill').hidden = false;
    el('stepPill').textContent = _session?.status === 'finished' ? 'finished' : (_session?.step || 'settings');
    if (opts.note !== false) el('summaryNote').textContent = 'Every line here is read from your own records, not from this conversation. '
      + 'A line is ticked only when SILO has verified it.';
  }

  function schedulePoll() {
    if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null; }
    const waiting = _state.shopify?.data === 'syncing' && _session?.status !== 'finished';
    if (!waiting) { _polls = 0; return; }
    if (_polls >= POLL_MAX) {
      setStatus('Still importing after a few minutes. I have stopped checking on my own — press Check again when you want another look.', 'info', 12000);
      return;
    }
    _polls += 1;
    // Not on screen: nothing to redraw, and opening it again re-reads anyway.
    _pollTimer = setTimeout(() => { if (shown()) refresh({ quiet: true }); }, POLL_MS);
  }

  /* A timer or a tab switch redrawing the panel would empty a field the
     person is filling in, so those passes update the progress list only. */
  let _typed = false;
  let _shownStep = null;
  function editing() {
    const host = el('panel');
    if (!host || _shownStep !== (_session?.step || 'settings')) return false;
    const at = document.activeElement;
    return _typed || !!(at && host.contains(at) && at.matches('input:not([readonly]), select, textarea'));
  }

  /* Every pass runs to the end: one asked for while another is reading waits
     its turn, because the read in flight may have started before the press. */
  let _tail = Promise.resolve();
  let _waiting = 0;
  function refresh(o = {}) {
    if (o.quiet && _waiting) return _tail;
    _waiting += 1;
    const run = _tail.then(() => pass(o)).finally(() => { _waiting -= 1; });
    _tail = run.catch(() => false);
    return run;
  }

  /** Resolves true only when the records were read and drawn. */
  async function pass(o) {
    if (_stopped) return false;
    try {
      if (!await companyStillOurs()) return false;
      await loadSessionInto();
      if (!_installed) { stop('not_installed'); return false; }
      await readAll();
      // Ownership can be taken away while this is open. A read that FAILED is
      // not that, and leaves the conversation where it is.
      if (_state.membershipRead && _state.membership !== 'owner_admin') { stop('not_owner'); return false; }
      if (!((o.quiet || o.keep) && editing())) {
        // A press rebuilds the buttons, so a keyboard is put back on the
        // conversation instead of being dropped at the top of the page.
        const held = root.contains(document.activeElement);
        renderThread();
        watchScroll();
        renderChips();
        renderPanel();
        _typed = false;
        _shownStep = _session?.step || 'settings';
        if (held && !root.contains(document.activeElement)) el('thread').focus({ preventScroll: true });
      }
      renderSummary();
      stickToBottom();
      if (!o.quiet && (!o.keep || o.reopened)) toCurrentAsk();
      schedulePoll();
      return true;
    } catch (e) {
      setStatus('Could not read your workspace: ' + (e?.message || String(e)), 'neg', 15000);
      return false;
    }
  }

  /* What a check found, said out loud. A press that changes nothing on screen
     otherwise looks like a button that does nothing. */
  function facts() {
    const f = {};
    const put = (key, label, state) => { f[key] = { label, state: state == null ? 'unknown' : String(state) }; };
    for (const app of APPS) put('app:' + app.key, app.label, appStateOf(app.key));
    if (_state.shopify?.connected === 'connected') put('data', 'Shopify data', _state.shopify.data);
    for (const t of (_state.tasks || [])) put('task:' + t.label, t.label, t.state);
    put('joined', 'Teammates joined', _state.team?.joined);
    put('invited', 'Invitations waiting', _state.team?.invited);
    return f;
  }
  const SAID = {
    connected: 'connected', not_connected: 'not connected', done: 'done', partial: 'partly done',
    ready: 'ready', syncing: 'importing', empty: 'no orders in that window', failed: 'import failed',
  };
  async function check() {
    const before = facts();
    if (!await refresh({ keep: true })) return;
    const after = facts();
    const news = Object.keys(after)
      .filter((k) => after[k].state !== 'unknown' && after[k].state !== before[k]?.state)
      .filter((k) => before[k] || ['connected', 'done', 'ready'].includes(after[k].state))
      .map((k) => after[k].label + ': ' + (SAID[after[k].state] || after[k].state.replace(/_/g, ' ')));
    const missed = Object.keys(after).filter((k) => after[k].state === 'unknown').map((k) => after[k].label);
    const at = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const could = missed.length ? ' Could not check ' + missed.join(', ') + '.' : '';
    setStatus('Checked ' + at + '. ' + (news.length ? news.join('. ') + '.' : 'Nothing new.') + could,
      missed.length ? 'warn' : news.length ? 'pos' : 'info', 10000);
  }

  let _stopped = false;
  function stop(reason) {
    _stopped = true;
    if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null; }
    root.hidden = true;
    if (opts.onStop) opts.onStop(reason);
  }

  /** Open the saved conversation, starting one for an owner who has none.
   *  `returned`: they are back from connecting an app. */
  async function open({ returned = false } = {}) {
    try {
      _session = await ensureSession();
    } catch (e) {
      setStatus('Could not open your setup conversation: ' + (e?.message || String(e)), 'neg');
      return false;
    }
    if (!_installed || !_session) { stop('not_installed'); return false; }
    root.hidden = false;
    if (returned) {
      try { localStorage.removeItem('silo:onboarding:return'); } catch (_) {}
      if (_session.step !== 'apps' && stepIndex(_session.step) < stepIndex('apps')) {
        await saveSession({ step: 'apps' });
      }
      setStatus('Back from Integrations. Checking what actually arrived.', 'info', 6000);
    }
    el('btnRefresh').addEventListener('click', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try { await check(); } finally { b.disabled = false; }
    });
    // A sync finishes on the server, so returning to the tab is the moment to
    // re-derive. Both events: a tab switch fires visibilitychange, an alt-tab
    // back to an already-visible tab fires only focus.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && shown()) refresh({ quiet: true });
    });
    window.addEventListener('focus', () => { if (shown()) refresh({ quiet: true }); });
    return refresh();
  }

  return { root, open, refresh, session: () => _session };
  }

  window.SiloOnboarding = { create };
})();
