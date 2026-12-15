/* v2/onboarding-status.js — what onboarding is allowed to CLAIM.
 *
 * Every function here is pure: records in, a judgement out. The page reads the
 * records, this file decides what they mean, and the unit suite can therefore
 * test the judgement without a browser or a database.
 *
 * The rule the whole file exists for: SILO must not tell a new owner that
 * something is ready when it is not, and must not tell them something failed
 * when SILO simply could not look. So every judgement is one of six states,
 * and 'unknown' is a first-class answer rather than a fallback to "no":
 *
 *   unknown        a read FAILED. Says nothing about the workspace.
 *   not_connected  no connection row exists.
 *   syncing        connected, the first import is queued or running.
 *   failed         connected, the first import recorded an error (carried).
 *   empty          the import succeeded and the window genuinely has no rows.
 *   ready          the import succeeded AND the chosen report returns usable
 *                  rows over the window the dashboard states.
 *
 * "Connected" and "data ready" are deliberately two different answers in two
 * different fields, because they are two different facts and conflating them
 * is the oldest lie in integration UI.
 */
(function () {
  'use strict';

  // Shopify sync jobs that could possibly be evidence of a SALES import.
  //
  // This list is the fix for the generic first-sync signal. sync_jobs.job_type
  // accepts 27 values, among them seo_serp_weekly, klaviyo, search_console_daily
  // and affiliate_discovery -- none of which touch Shopify sales. The Setup
  // page's "Confirm the first sync" step counted ANY of them, filtered only by
  // company, so one green SERP sync turned the step green on a workspace with
  // no store at all. Sales evidence has to name the job AND the connection.
  var SALES_JOB_TYPES = ['history_import', 'incremental_sales', 'orders_backfill'];
  // The bootstrap stage that imports order history for a Shopify connection
  // (BOOTSTRAP_PLANS in scripts/lib/integration-bootstrap-core.mjs, labelled in
  // v2/integration-bootstrap.js).
  var SALES_STAGE = 'sales_history';

  var SUCCESS = ['success', 'completed'];
  var FAILURE = ['error', 'failed'];

  function arr(v) { return Array.isArray(v) ? v : []; }
  function str(v) { return v == null ? '' : String(v); }

  /** A probe result: { ok: true, value } or { ok: false, error }. The page
   *  wraps every read in this so a failure cannot be mistaken for an answer. */
  function probeFailed(p) { return !!p && p.ok === false; }

  /** Live Shopify connections, independent of how they were authorised.
   *
   * auth_method and oauth_app are deliberately NOT consulted. A store
   * connected through SILO's public Shopify app, through the legacy app, or
   * with an Admin API token pasted by hand is the same fact here -- which is
   * what lets the public install stay behind its own gate while the pilot is
   * tested on the connection path that already works.
   */
  function liveConnections(rows) {
    return arr(rows).filter(function (r) { return r && r.is_active !== false; });
  }

  /** The stage record for a connection's first sales import, or null. */
  function salesStage(job) {
    if (!job || !job.stages || typeof job.stages !== 'object') return null;
    return job.stages[SALES_STAGE] || null;
  }

  /** Sales-import evidence for ONE connection.
   *
   * Returns { outcome: 'none'|'running'|'failed'|'succeeded', detail, at }.
   * Matched on connection_id, never on company alone: a company-wide match
   * would let one store's import vouch for another's.
   */
  function salesImportEvidence(connectionId, bootstrapJobs, salesJobs) {
    var id = str(connectionId);
    var job = arr(bootstrapJobs).find(function (j) {
      return j && j.integration === 'shopify' && str(j.connection_id) === id;
    }) || null;
    var jobs = arr(salesJobs).filter(function (j) {
      return j && str(j.connection_id) === id && SALES_JOB_TYPES.indexOf(str(j.job_type)) !== -1;
    });

    var succeeded = jobs.filter(function (j) { return SUCCESS.indexOf(str(j.status)) !== -1; });
    if (succeeded.length) {
      return { outcome: 'succeeded', detail: null, at: succeeded[0].finished_at || null };
    }

    var stage = salesStage(job);
    // A stage recorded 'skipped' finished: the drainer decided it could not run
    // (a missing prerequisite), and the reason travels in detail. It is not a
    // success, and it is not a crash either.
    if (stage && stage.status === 'skipped') {
      return { outcome: 'failed', detail: stage.detail || 'the first sales import was skipped', at: null };
    }
    if (stage && stage.status === 'done') {
      // The stage says it ran; no sales sync_jobs row is recorded for it. Treat
      // the stage as the authority on "it ran", and let the data probe decide
      // whether anything arrived.
      return { outcome: 'succeeded', detail: null, at: job.finished_at || null };
    }
    if (stage && stage.status === 'error') {
      return { outcome: 'failed', detail: stage.detail || (job && job.last_error) || 'the first sales import failed', at: null };
    }
    if (job && job.status === 'error') {
      return { outcome: 'failed', detail: job.last_error || 'the first import failed', at: null };
    }
    if (job && job.status === 'cancelled') {
      return { outcome: 'failed', detail: job.last_error || 'the first import was stopped', at: null };
    }
    if (job && ['pending', 'running', 'partial'].indexOf(str(job.status)) !== -1) {
      return { outcome: 'running', detail: null, at: null };
    }
    if (stage && stage.status === 'running') {
      return { outcome: 'running', detail: null, at: null };
    }

    var failedJobs = jobs.filter(function (j) { return FAILURE.indexOf(str(j.status)) !== -1; });
    if (failedJobs.length) {
      return {
        outcome: 'failed',
        detail: failedJobs[0].error_message || failedJobs[0].error || 'the first sales import failed',
        at: null,
      };
    }
    if (jobs.some(function (j) { return ['pending', 'running'].indexOf(str(j.status)) !== -1; })) {
      return { outcome: 'running', detail: null, at: null };
    }
    return { outcome: 'none', detail: null, at: null };
  }

  /** A data probe result for the chosen report over the stated window:
   *    { ok: true, rows: n, usable: bool } | { ok: false, error }
   *  `usable` means at least one row carried a non-null number. A window of
   *  rows whose every measure is null is not data -- it is a shape. */
  function probeUsable(probe) {
    return !!probe && probe.ok === true && probe.usable === true;
  }

  /**
   * The whole Shopify judgement. Connected and data-ready as separate fields.
   *
   * connections / bootstrapJobs / salesJobs / dataProbe are each a probe
   * ({ ok, value } / { ok, error }), so a failed read is reported as a failed
   * read rather than as an absence.
   */
  function judgeShopify(input) {
    var i = input || {};
    if (probeFailed(i.connections)) {
      return {
        connected: 'unknown', data: 'unknown', stores: [],
        detail: 'Could not check your stores — ' + (i.connections.error || 'the read failed') + '.',
      };
    }
    var live = liveConnections(i.connections && i.connections.value);
    if (!live.length) {
      return {
        connected: 'not_connected', data: 'not_connected', stores: [],
        detail: 'No Shopify store is connected yet.',
      };
    }

    var jobsFailed = probeFailed(i.bootstrapJobs) && probeFailed(i.salesJobs);
    var stores = live.map(function (c) {
      var ev = jobsFailed
        ? { outcome: 'unknown', detail: (i.bootstrapJobs && i.bootstrapJobs.error) || 'the sync records could not be read', at: null }
        : salesImportEvidence(c.id, (i.bootstrapJobs && i.bootstrapJobs.value) || [], (i.salesJobs && i.salesJobs.value) || []);
      return {
        id: c.id,
        label: c.shop_domain || c.shop_name || 'this store',
        importOutcome: ev.outcome,
        importDetail: ev.detail,
        importedAt: ev.at,
      };
    });

    // One store's state is the workspace's state for the pilot: the first
    // dashboard is built from the company's sales, so the question is whether
    // ANY store has delivered usable rows for the stated window.
    var anySucceeded = stores.some(function (s) { return s.importOutcome === 'succeeded'; });
    var anyRunning = stores.some(function (s) { return s.importOutcome === 'running'; });
    var anyUnknown = stores.some(function (s) { return s.importOutcome === 'unknown'; });
    var allFailed = stores.every(function (s) { return s.importOutcome === 'failed'; });

    var out = { connected: 'connected', data: 'syncing', stores: stores, detail: '' };

    if (anySucceeded) {
      if (probeFailed(i.dataProbe)) {
        out.data = 'unknown';
        out.detail = 'The first import finished, but the sales report could not be read — '
          + (i.dataProbe.error || 'the read failed') + '. Nothing is claimed about your numbers.';
        return out;
      }
      if (!i.dataProbe) {
        out.data = 'syncing';
        out.detail = 'The first import finished. Checking whether the sales report has usable rows.';
        return out;
      }
      if (probeUsable(i.dataProbe)) {
        out.data = 'ready';
        out.detail = 'Sales data is present for the window the dashboard reports on.';
        return out;
      }
      // Import succeeded, the window has nothing. If another store is still
      // importing, the honest answer is still "syncing" -- an empty verdict
      // would be a claim about a store nobody has finished reading.
      if (anyRunning) {
        out.data = 'syncing';
        out.detail = 'One store has finished importing and has no orders in this window; another is still importing.';
        return out;
      }
      out.data = 'empty';
      out.detail = 'The import succeeded and there are no orders in the window the dashboard reports on. '
        + 'That is an empty period, not a zero.';
      return out;
    }

    if (anyRunning) {
      out.data = 'syncing';
      out.detail = 'The first sales import is running. It finishes on the server, so you can leave this page.';
      return out;
    }
    if (anyUnknown) {
      out.data = 'unknown';
      out.detail = 'Could not read the sync records, so nothing is claimed about whether your data arrived.';
      return out;
    }
    if (allFailed) {
      out.data = 'failed';
      out.detail = stores.map(function (s) {
        return s.label + ': ' + (s.importDetail || 'the first sales import failed');
      }).join(' · ');
      return out;
    }
    out.data = 'syncing';
    out.detail = 'The store is connected and its first sales import has not started yet.';
    return out;
  }

  /** Teammates: invited and joined are separate facts and stay separate. */
  function judgeTeam(input) {
    var i = input || {};
    if (probeFailed(i.members) && probeFailed(i.invites)) {
      return { joined: null, invited: null, state: 'unknown',
        detail: 'Could not check your team — ' + (i.members.error || 'the read failed') + '.' };
    }
    var members = probeFailed(i.members) ? null : arr(i.members && i.members.value).length;
    var invited = probeFailed(i.invites) ? null
      : arr(i.invites && i.invites.value).filter(function (x) { return x && x.status === 'pending'; }).length;

    if (members != null && members > 1) {
      return { joined: members, invited: invited, state: 'joined',
        detail: members + ' people have joined this workspace.' };
    }
    if (invited) {
      return { joined: members, invited: invited, state: 'invited',
        detail: invited + ' invitation' + (invited === 1 ? '' : 's') + ' sent. Nobody has accepted yet — an invite is not a teammate.' };
    }
    if (members == null && invited == null) {
      return { joined: null, invited: null, state: 'unknown', detail: 'Could not check your team.' };
    }
    return { joined: members, invited: invited || 0, state: 'alone', detail: 'It is just you so far.' };
  }

  /** Workspace settings: present or not. Never invented. */
  function judgeSettings(input) {
    var i = input || {};
    if (probeFailed(i.settings)) {
      return { state: 'unknown', detail: 'Could not read your workspace settings — ' + (i.settings.error || 'the read failed') + '.' };
    }
    var s = (i.settings && i.settings.value) || null;
    var name = str(i.companyName).trim();
    if (!s) {
      return { state: 'missing', detail: 'This workspace has no settings row yet, so its timezone and currency are unset.' };
    }
    var tz = str(s.business_timezone).trim();
    var cur = str(s.default_currency).trim();
    if (!tz || !cur || !name) {
      return { state: 'incomplete',
        detail: 'Still unset: ' + [!name ? 'company name' : null, !tz ? 'business timezone' : null, !cur ? 'reporting currency' : null]
          .filter(Boolean).join(', ') + '.' };
    }
    return { state: 'set', detail: name + ' · ' + tz + ' · ' + cur };
  }

  /**
   * Billing, reported and never acted on.
   *
   * No price is inferred and nothing is activated: the plan's own row supplies
   * the amount, billing_entitlement() supplies the trial, and usage billing is
   * reported exactly as billing_usage_summary() states it. Completing setup
   * changes none of them.
   */
  function judgeBilling(input) {
    var i = input || {};
    if (probeFailed(i.entitlement)) {
      return { state: 'unknown', trialDaysLeft: null, usageBilling: 'unknown',
        detail: 'Could not read your plan — ' + (i.entitlement.error || 'the read failed') + '.' };
    }
    var ent = (i.entitlement && i.entitlement.value) || null;
    var usage = probeFailed(i.usage) ? 'unknown'
      : (i.usage && i.usage.value && i.usage.value.ok
        ? (i.usage.value.enabled ? 'on' : 'off')
        : 'unavailable');
    if (!ent || typeof ent !== 'object') {
      return { state: 'unknown', trialDaysLeft: null, usageBilling: usage,
        detail: 'Your plan state is not available.' };
    }
    var state = str(ent.state) || 'unknown';
    var days = ent.days_left == null ? null : Number(ent.days_left);
    var detail;
    if (state === 'subscribed') detail = 'Subscribed.';
    else if (state === 'trialing') {
      detail = days == null ? 'On trial.' : (days + ' day' + (days === 1 ? '' : 's') + ' left in your trial.');
    } else if (state === 'payment_issue') detail = 'A renewal payment is failing. Stripe is still retrying.';
    else if (state === 'locked') detail = 'The trial has ended and this workspace needs a subscription.';
    else if (state === 'not_required') detail = 'No subscription is required for this workspace.';
    else detail = 'Plan state unknown.';
    return { state: state, trialDaysLeft: days, usageBilling: usage, detail: detail };
  }

  /** Can this person be offered the pilot?
   *
   * The flag is the workspace's own DATA (entities.meta.onboarding_chat), never
   * a company name, key or id in code. Absent = off, and a FAILED read is off
   * too: an entry point that fails open is an entry point nobody chose.
   */
  function isEligible(input) {
    var i = input || {};
    if (probeFailed(i.entity)) return { eligible: false, reason: 'flag_unknown' };
    var meta = (i.entity && i.entity.value && i.entity.value.meta) || null;
    if (!meta || meta.onboarding_chat !== true) return { eligible: false, reason: 'flag_off' };
    if (str(i.membershipRole) !== 'owner_admin') return { eligible: false, reason: 'not_owner' };
    return { eligible: true, reason: null };
  }

  /** The compact progress summary. Only a verified step counts as done, and
   *  'unknown' never does. A deferral is its own state, not a tick. */
  /* ── The marketing side of "connected" ──────────────────────────────────
   *
   * Shopify answers "what did we sell". These answer "what did we spend, and
   * what did people do before they bought" -- and a new workspace that never
   * connects one gets marketing reports that are empty rather than wrong.
   * Asking is the whole point: SILO cannot know which of these a company
   * runs, and a list of names is the cheapest way to find out.
   *
   * The platform keys come from ad_platform_connections.platform, which is
   * SILO's own vocabulary, not any one company's. A platform SILO has no
   * label for still shows, under its own key, rather than being hidden.
   */
  var MARKETING = [
    { key: 'meta_ads', label: 'Meta Ads', why: 'Facebook and Instagram spend, beside the sales it produced.' },
    { key: 'google_ads', label: 'Google Ads', why: 'Search and Shopping spend, beside the sales it produced.' },
    { key: 'tiktok_ads', label: 'TikTok Ads', why: 'TikTok spend, beside the sales it produced.' },
    { key: 'snapchat_ads', label: 'Snapchat Ads', why: 'Snapchat spend, beside the sales it produced.' },
    // The rule this list follows: it sends a workspace to
    // /v2/integrations.html to sign in, and a platform in
    // UNLAUNCHED_PLATFORMS has no card there unless that workspace opted in,
    // so an onboarding step would point at a card that is not on the page --
    // worse than no step. Snapchat Ads was added 2026-12-15, the day it left
    // that list. amazon_ads is still absent for a different reason: it is a
    // marketplace, not a channel every workspace sells on, so it is offered
    // on Integrations rather than asked for during onboarding.
    //
    // One condition Snapchat is the FIRST step here to carry: its card is also
    // CONFIGURATION-gated (probeSnapchatOauth reveals it only when
    // snapchat-oauth-start answers configured), where every other marketing
    // card is always drawn. So this step is honest only while
    // SNAPCHAT_CLIENT_ID is set on the deployment -- it is, which is what let
    // the platform launch -- and on a deployment without it, or for as long as
    // that probe is failing, the step points at a card that is not on the
    // page. Making the step itself read that probe is the generic fix and is
    // not built; nothing else in this list needs it yet.
    { key: 'klaviyo', label: 'Klaviyo', why: 'Email and SMS performance, and the audiences behind it.', guide: 'klaviyo' },
    { key: 'ga4', label: 'Google Analytics', why: 'Sessions and behaviour before the order.' },
    { key: 'search_console', label: 'Search Console', why: 'What people searched to reach the site.' },
  ];

  /* The connect step, one app at a time. Shopify first because every sales
   * number depends on it; the rest in the order a store usually adds them;
   * PayPal last, because it only matters once there are affiliates to pay.
   *
   * `how` is the one sentence of what the person will actually do. `guide` is
   * the key of the SAME step-by-step drawer Integrations opens
   * (v2/integration-guides.js), so the instructions exist once: an app that
   * needs work on the other side first -- create an app, copy a Client ID and
   * secret -- is walked through there rather than in a paraphrase here that
   * would quietly go stale. `url` is where that app is actually connected,
   * which is not Integrations for all of them. */
  var APP_STEPS = [{
    key: 'shopify', label: 'Shopify',
    why: 'Your orders, products and customers. Every sales number in SILO is built on this one.',
    how: 'You create a small app in Shopify\u2019s Dev Dashboard, give it the access SILO needs and paste its Client ID and secret into SILO, which checks the pair with Shopify before saving anything. The guide has every step, including the two that trip people up: read_all_orders has to go in a SECOND version (Shopify rejects it on a brand-new app), and without it you only get the last 60 days of orders.',
    guide: 'shopify_dev_app', url: '/v2/integrations.html',
  }].concat(MARKETING.map(function (m) {
    return {
      key: m.key, label: m.label, why: m.why,
      how: 'Integrations takes you through the sign-in for ' + m.label + '.',
      guide: m.guide || null, url: '/v2/integrations.html',
    };
  })).concat([{
    key: 'paypal', label: 'PayPal',
    why: 'How Affiliate Studio pays your affiliates. Skip it if you do not run a programme, or if you would rather pay by hand.',
    how: 'You create a LIVE app in PayPal\u2019s Developer Dashboard and paste its Client ID and Secret into Affiliate Studio \u2192 Money. Two things are easy to miss, and the guide covers both: the keys must come from a Live app and not a Sandbox one, and PayPal has to approve Payouts on your account separately \u2014 until it does, SILO can connect but cannot send. Every company needs its own approval.',
    guide: 'paypal_payouts', url: '/v2/affiliates/index.html',
  }]);

  /** PayPal, read from the company's own payout connection.
   *
   * Three things are separate and are reported separately: whether keys are
   * saved, whether the connection is on, and whether PAYPAL has approved
   * Payouts -- which SILO does not control and cannot hurry. A connection
   * whose Payouts are not approved is connected and still cannot pay, so it
   * is walked past with that said rather than reported as done in silence. */
  function judgePaypal(probe) {
    if (probeFailed(probe)) {
      return { state: 'unknown', detail: 'I could not check your PayPal connection.' };
    }
    var row = probe && probe.value;
    var creds = !!(row && row.credentials_set);
    var on = !!(row && row.is_active);
    /* The sender needs BOTH: affiliate-payouts refuses a connection that is
       not is_active, and refuses one with no client id or secret. So either
       half missing is still "cannot pay anyone", and the walk must ASK about
       it rather than step over it as done. */
    if (!creds && !on) return { state: 'not_connected', detail: '' };
    if (!on) {
      return {
        state: 'not_connected',
        detail: 'Your PayPal keys are saved, but the connection is switched off, so SILO cannot send payouts. Turn it back on in Affiliate Studio \u2192 Money.',
      };
    }
    if (!creds) {
      return {
        state: 'not_connected',
        detail: 'The PayPal connection is on, but no Client ID and Secret are saved, so SILO cannot send payouts. Paste them in Affiliate Studio \u2192 Money.',
      };
    }
    var who = str(row.account_email);
    var where = str(row.environment);
    var head = 'PayPal is connected' + (who ? ' as ' + who : '')
      + (where && where !== 'live' ? ' (' + where + ' keys, not Live \u2014 a sandbox app cannot pay anyone)' : '') + '.';
    if (row.payouts_enabled === false) {
      return {
        state: 'connected',
        detail: head + ' PayPal has not approved Payouts on this account yet, so SILO can hold approved payouts but cannot send them. That approval is PayPal\u2019s, per company, and the guide has the request link.',
      };
    }
    if (row.payouts_enabled !== true) {
      return { state: 'connected', detail: head + ' Whether PayPal has approved Payouts is not readable right now.' };
    }
    return { state: 'connected', detail: head + ' Payouts are approved.' };
  }

  function marketingLabel(key) {
    for (var i = 0; i < MARKETING.length; i++) if (MARKETING[i].key === key) return MARKETING[i].label;
    return key;
  }

  function judgeMarketing(input) {
    var i = input || {};
    var adFailed = probeFailed(i.adConnections);
    var klFailed = probeFailed(i.klaviyo);
    var ads = adFailed ? [] : liveConnections(i.adConnections && i.adConnections.value);
    var kl = klFailed ? [] : liveConnections(i.klaviyo && i.klaviyo.value);

    var byKey = {};
    ads.forEach(function (c) {
      var k = str(c.platform);
      if (!k) return;
      (byKey[k] = byKey[k] || []).push(str(c.display_name) || k);
    });
    if (kl.length) byKey.klaviyo = kl.map(function (c) { return str(c.display_name) || 'Klaviyo'; });

    var rows = MARKETING.map(function (m) {
      var failed = m.key === 'klaviyo' ? klFailed : adFailed;
      var names = byKey[m.key] || [];
      return {
        key: m.key, label: m.label, why: m.why,
        state: failed ? 'unknown' : (names.length ? 'connected' : 'not_connected'),
        detail: failed ? 'SILO could not check this one.'
          : names.length ? names.join(', ') : '',
      };
    });
    // A platform SILO carries no label for is still somebody's connection.
    Object.keys(byKey).forEach(function (k) {
      if (rows.some(function (r) { return r.key === k; })) return;
      rows.push({ key: k, label: marketingLabel(k), why: '', state: 'connected', detail: byKey[k].join(', ') });
    });

    var connected = rows.filter(function (r) { return r.state === 'connected'; });
    return {
      rows: rows,
      connected: connected.map(function (r) { return r.label; }),
      // Never a count built on a read that failed.
      unknown: (adFailed ? 1 : 0) + (klFailed ? 1 : 0) > 0,
    };
  }

  /* ── The small settings that decide whether SILO is CORRECT ─────────────
   *
   * Connecting a store is the visible half of setup. The other half is the
   * handful of per-workspace settings nobody knows to look for, each of which
   * makes a whole area quietly wrong when it is missing -- unmapped Shopify
   * locations leave orders with no location tag, no `online` location leaves
   * every Marketing report empty, an unset attribution choice silently keeps
   * legacy behaviour. They are small, they are one-time, and they are exactly
   * what a new workspace gets wrong.
   *
   * Each task is a LABEL, the one sentence of why it matters, the module that
   * owns it, and a state derived from that module's own records:
   *
   *   done     the records say it is configured
   *   partial  configured, but SILO can see something still unclassified
   *   todo     the records say it is not configured
   *   unknown  the read failed. NEVER done, never todo.
   *
   * `applies` keeps a task out of the list when it cannot apply to this
   * workspace (an attribution choice with one store, books with no ledger
   * connected), so nobody is handed a chore that is not theirs.
   *
   * Nothing here names a company, a store or a vendor: a task is a table and a
   * page, and every workspace is judged by its own rows.
   */
  function taskState(probe, isDone, isPartial) {
    if (probeFailed(probe)) return 'unknown';
    if (isDone && isPartial) return 'partial';
    return isDone ? 'done' : 'todo';
  }

  function judgeTasks(input) {
    var i = input || {};
    var stores = arr(i.stores);
    var out = [];

    // 1. Shopify locations -> SILO locations. Without a mapping an order
    //    carries no location tag, so every channel-scoped number is undefined.
    (function () {
      var p = i.locationMappings;
      var n = probeFailed(p) ? null : arr(p && p.value).length;
      out.push({
        key: 'locations', label: 'Map your store locations', required: true,
        url: '/v2/integrations.html#shopify', module: 'Integrations',
        why: 'Orders arrive with a Shopify location on them. Until each one points at a SILO location, your sales are not attached to a store.',
        state: taskState(p, !!n, false),
        detail: n == null ? 'Could not read your location mappings.'
          : n ? n + ' location' + (n === 1 ? '' : 's') + ' mapped.'
              : 'No location is mapped yet.',
      });
    }());

    // 2. The online channel. wow_channel_status() is the DATABASE's own answer
    //    to "what does online mean here" -- deliberately not re-derived in JS,
    //    which is how a second copy of that rule drifts from the first.
    (function () {
      var p = i.channel;
      var v = (p && p.value) || null;
      var configured = !!(v && v.configured);
      var unclassified = v ? Number(v.unclassified_count || 0) : 0;
      var tags = arr(v && v.location_tags);
      out.push({
        key: 'channel', label: 'Say which locations are your online store', required: true,
        url: '/v2/integrations.html#shopify', module: 'Integrations',
        why: 'Every marketing report is scoped to the online channel. With no location marked online, those reports are empty rather than wrong — which is harder to notice.',
        state: taskState(p, configured, unclassified > 0),
        detail: probeFailed(p) ? 'Could not read your channel setup.'
          : !configured ? 'No location is marked as your online store yet.'
          : unclassified > 0
            ? (tags.length + ' location' + (tags.length === 1 ? '' : 's') + ' online, but ' + unclassified
               + ' selling location' + (unclassified === 1 ? '' : 's') + ' still belong to no channel.')
            : ('Online resolves to ' + tags.join(', ') + '.'),
      });
    }());

    // 3. Which stores Attribution reports on. Only a question once there is
    //    more than one store -- with one, there is nothing to choose.
    (function () {
      var p = i.settings;
      var v = (p && p.value) || null;
      var chosen = arr(v && v.attribution_store_ids).length;
      out.push({
        key: 'attribution', label: 'Choose the stores Attribution reports on', required: false,
        applies: stores.length > 1,
        url: '/v2/settings-company.html', module: 'Company settings',
        why: 'You have more than one store, so Attribution needs to know which of them its numbers are about.',
        state: taskState(p, chosen > 0, false),
        detail: probeFailed(p) ? 'Could not read your company settings.'
          : chosen ? chosen + ' store' + (chosen === 1 ? '' : 's') + ' chosen.'
                   : 'Not chosen yet, so Attribution keeps its old behaviour.',
      });
    }());

    // 4. The details SILO prints on a document someone outside the company
    //    reads. Missing, the first purchase order goes out with holes in it.
    (function () {
      var p = i.settings;
      var v = (p && p.value) || null;
      var have = !!(v && str(v.legal_name).trim() && str(v.address_line1).trim());
      out.push({
        key: 'identity', label: 'Add the details SILO prints on documents', required: false,
        url: '/v2/settings-company.html', module: 'Company settings',
        why: 'Your legal name and address go on every purchase order a vendor receives.',
        state: taskState(p, have, false),
        detail: probeFailed(p) ? 'Could not read your company settings.'
          : have ? 'Legal name and address are set.' : 'Legal name or address is still blank.',
      });
    }());

    // 5. Who a notification actually reaches. An empty list is not an error
    //    anywhere -- the emails simply go nowhere.
    (function () {
      var p = i.notifyContacts;
      var n = probeFailed(p) ? null : arr(p && p.value).length;
      out.push({
        key: 'notify', label: 'Say who SILO’s emails come from', required: false,
        url: '/v2/settings-notifications.html', module: 'Notifications',
        why: 'Without a contact, a notification SILO sends has nobody to reply to.',
        state: taskState(p, !!n, false),
        detail: n == null ? 'Could not read your notification contacts.'
          : n ? n + ' contact' + (n === 1 ? '' : 's') + ' set.' : 'No contact set yet.',
      });
    }());

    // 6. Books. Only once a ledger is connected: a workspace with no ledger
    //    has no opening date to set.
    (function () {
      var p = i.accounting;
      var v = (p && p.value) || null;
      out.push({
        key: 'books', label: 'Set where your books start', required: false,
        applies: !!i.hasLedger,
        url: '/v2/accounting-books.html', module: 'Books & setup',
        why: 'The start date decides which period SILO posts into, and nothing before it is touched.',
        state: taskState(p, !!(v && v.accounting_start_date), false),
        detail: probeFailed(p) ? 'Could not read your accounting settings.'
          : (v && v.accounting_start_date) ? 'Books start ' + v.accounting_start_date + '.'
                                           : 'No start date set yet.',
      });
    }());

    return out.filter(function (t) { return t.applies !== false; });
  }

  /** How the task list reads as one line. Required tasks only: an optional one
   *  left undone is a choice, not an unfinished setup. */
  function tasksSummary(tasks) {
    var list = arr(tasks);
    var required = list.filter(function (t) { return t.required; });
    var open = required.filter(function (t) { return t.state === 'todo' || t.state === 'partial'; });
    var unknown = required.filter(function (t) { return t.state === 'unknown'; });
    return {
      total: list.length,
      done: list.filter(function (t) { return t.state === 'done'; }).length,
      requiredTotal: required.length,
      requiredDone: required.filter(function (t) { return t.state === 'done'; }).length,
      // Settled means every REQUIRED task is done and none of them is a
      // question mark. An unreadable task is never settled.
      settled: required.length > 0 && open.length === 0 && unknown.length === 0,
      open: open,
      unknown: unknown,
    };
  }

  function progress(state) {
    var s = state || {};
    var rows = [
      { key: 'settings', label: 'Workspace settings',
        done: s.settings && s.settings.state === 'set',
        text: (s.settings && s.settings.detail) || '' },
      { key: 'billing', label: 'Plan and billing',
        // Reading the plan is the step. Nothing here is completed by paying,
        // and nothing is completed by not paying.
        done: !!(s.billing && s.billing.state && s.billing.state !== 'unknown'),
        text: (s.billing && s.billing.detail) || '' },
      { key: 'apps', label: 'Apps connected',
        done: !!(s.shopify && s.shopify.connected === 'connected'),
        deferred: !!(s.deferred && s.deferred.apps),
        // The stores themselves, not the data verdict -- that is the next row,
        // and printing it twice made the two rows look like one answer.
        text: (s.shopify && s.shopify.stores && s.shopify.stores.length)
          ? s.shopify.stores.map(function (x) { return x.label; }).join(', ')
          : ((s.shopify && s.shopify.detail) || '') },
      { key: 'data', label: 'Data ready',
        done: !!(s.shopify && s.shopify.data === 'ready'),
        text: (s.shopify && s.shopify.data === 'ready')
          ? 'Verified for the dashboard window'
          : ((s.shopify && s.shopify.detail) || '') },
      { key: 'tasks', label: 'Setup details',
        // Required tasks only, and never ticked from an unreadable read.
        done: !!(s.tasksSummary && s.tasksSummary.settled),
        deferred: !!(s.deferred && s.deferred.tasks),
        text: s.tasksSummary
          ? (s.tasksSummary.requiredDone + ' of ' + s.tasksSummary.requiredTotal + ' needed settings done'
             + (s.tasksSummary.unknown.length ? ', ' + s.tasksSummary.unknown.length + ' SILO could not check' : ''))
          : '' },
      { key: 'team', label: 'Teammates',
        done: !!(s.team && s.team.state === 'joined'),
        deferred: !!(s.deferred && s.deferred.invites),
        text: (s.team && s.team.detail) || '' },
      { key: 'dashboard', label: 'First dashboard',
        done: !!s.firstDashboardId,
        text: s.firstDashboardId ? 'Saved privately' : 'Not created yet' },
    ];
    var done = rows.filter(function (r) { return r.done; }).length;
    return { rows: rows, done: done, total: rows.length };
  }

  /** May the first dashboard be offered? Only on verified data. */
  function canBuildDashboard(state) {
    var s = state || {};
    return !!(s.shopify && s.shopify.data === 'ready');
  }

  /** The blocker to SHOW when it may not. Never "no data" when the truth is
   *  "we could not look". */
  function dashboardBlocker(state) {
    var s = state || {};
    var d = (s.shopify && s.shopify.data) || 'unknown';
    if (d === 'ready') return null;
    var text = (s.shopify && s.shopify.detail) || '';
    if (d === 'not_connected') return { kind: d, text: text || 'No sales source is connected yet.', retry: false };
    if (d === 'syncing') return { kind: d, text: text, retry: true };
    if (d === 'failed') return { kind: d, text: text, retry: true };
    if (d === 'empty') return { kind: d, text: text, retry: true };
    return { kind: 'unknown', text: text || 'SILO could not check your data, so it is not claiming anything about it.', retry: true };
  }

  /* ── The first dashboard's tiles ────────────────────────────────────────
   *
   * Planned from the chosen report's OWN column semantics, not from a fixed
   * pair of tiles: a new workspace's first board should be worth opening
   * twice (Blake: "their first dashboard should be more powerful").
   *
   * Rules that are not negotiable here:
   *  - A RATE is never summed or averaged across rows. `percent` and
   *    `fraction` columns are therefore never made into a KPI or an axis;
   *    v3/js/metrics.js pools a ratio from its parts or refuses, and this
   *    planner must not hand it something to get wrong.
   *  - A date axis is a time series, so it is drawn in date order, never
   *    sorted by value.
   *  - `table` is the last tile whenever the report has more columns than the
   *    charts used, because a table is never WRONG -- it is the fallback that
   *    makes a board honest when the shape was ambiguous.
   *  - Nothing is invented: every field named here is a column the report
   *    already declares.
   */
  var MEASURE_RANK = { currency: 3, count: 2, number: 1 };
  /* onboarding_first_dashboard refuses an array of more than six widgets
     ("between one and six widgets are required", in
     20261201233000_onboarding_sessions.sql). A richer report could otherwise
     be PLANNED at seven or eight tiles, promised on screen, and then fail at
     the create with no board -- so the cap belongs here, before the promise.
     What is dropped is decided by rank, not by position. */
  var MAX_WIDGETS = 6;
  function planFirstDashboard(report) {
    var meta = (report && report.columns_metadata) || {};
    var keys = Object.keys(meta);
    var semantic = function (k) { return str(meta[k] && meta[k].semantic); };
    var label = function (k) { return str(meta[k] && meta[k].label) || k; };

    var measures = keys.filter(function (k) { return MEASURE_RANK[semantic(k)]; })
      .sort(function (a, b) { return MEASURE_RANK[semantic(b)] - MEASURE_RANK[semantic(a)]; });
    var dateCol = keys.filter(function (k) { return semantic(k) === 'date'; })[0] || null;
    var dims = keys.filter(function (k) { return semantic(k) === 'category'; });

    if (!measures.length) {
      return { ok: false, reason: 'That report has no quantity to chart, so I am not inventing one.', widgets: [] };
    }

    var primary = measures[0];
    /* `rank` is what survives the cap: the headline number, the trend, one
       breakdown and the rows themselves come before a second headline, and a
       second breakdown is the first thing to go. `order` is how the board
       reads once the cap has been applied. */
    var picks = [];
    var add = function (rank, order, w) { picks.push({ rank: rank, order: order, w: w }); };
    var KPI_RANK = [1, 5, 6, 8];

    // One KPI per measure, up to four: four fills the 12-column row exactly,
    // and a fifth headline number stops being a headline.
    measures.slice(0, 4).forEach(function (m, i) {
      add(KPI_RANK[i], 10 + i, {
        title: label(m), visual_type: 'kpi', query_index: 0,
        visual_config: { y_field: m, aggregate: 'sum' }, layout: { w: 3, h: 2 },
      });
    });
    if (dateCol) {
      // Up to two measures on the trend: one line is a shape, two is a
      // comparison, and more is a tangle nobody reads.
      add(2, 20, {
        title: label(primary) + ' by day', visual_type: 'line', query_index: 0,
        visual_config: {
          x_field: dateCol, y_field: primary, measures: measures.slice(0, 2),
          sort: 'x_asc', limit: 0, aggregate: 'sum',
        },
        layout: { w: 12, h: 4 },
      });
    }
    dims.slice(0, 2).forEach(function (d, i) {
      add(i === 0 ? 3 : 7, 30 + i, {
        title: label(primary) + ' by ' + label(d), visual_type: 'bar', query_index: 0,
        visual_config: { x_field: d, y_field: primary, sort: 'desc', limit: 10, aggregate: 'sum' },
        layout: { w: dims.length > 1 ? 6 : 12, h: 4 },
      });
    });
    // The rows themselves. Everything above is a reading of the report; this
    // is the report, which is why it outranks a second headline number.
    add(4, 40, {
      title: str(report && report.title) || 'Detail', visual_type: 'table', query_index: 0,
      visual_config: {}, layout: { w: 12, h: 5 },
    });

    var kept = picks.slice()
      .sort(function (a, b) { return a.rank - b.rank; })
      .slice(0, MAX_WIDGETS)
      .sort(function (a, b) { return a.order - b.order; })
      .map(function (x) { return x.w; });
    return { ok: true, reason: null, widgets: kept, primary: primary, dateCol: dateCol, dims: dims };
  }

  /** One plain sentence describing the board about to be built, counted from
   *  the plan rather than written by hand -- so the promise cannot drift from
   *  what is actually created. */
  function planSummary(plan) {
    if (!plan || !plan.ok) return '';
    var byType = {};
    plan.widgets.forEach(function (w) { byType[w.visual_type] = (byType[w.visual_type] || 0) + 1; });
    var parts = [];
    if (byType.kpi) parts.push(byType.kpi + (byType.kpi === 1 ? ' headline number' : ' headline numbers'));
    if (byType.line) parts.push('a daily trend');
    if (byType.bar) parts.push(byType.bar === 1 ? 'a breakdown' : byType.bar + ' breakdowns');
    if (byType.table) parts.push('the rows themselves');
    var n = plan.widgets.length;
    return n + (n === 1 ? ' tile: ' : ' tiles: ') + parts.join(', ') + '.';
  }

  window.SiloOnboardingStatus = {
    SALES_JOB_TYPES: SALES_JOB_TYPES,
    SALES_STAGE: SALES_STAGE,
    liveConnections: liveConnections,
    salesImportEvidence: salesImportEvidence,
    judgeShopify: judgeShopify,
    judgeTeam: judgeTeam,
    judgeSettings: judgeSettings,
    judgeBilling: judgeBilling,
    APP_STEPS: APP_STEPS,
    judgeMarketing: judgeMarketing,
    judgePaypal: judgePaypal,
    judgeTasks: judgeTasks,
    tasksSummary: tasksSummary,
    isEligible: isEligible,
    progress: progress,
    planFirstDashboard: planFirstDashboard,
    planSummary: planSummary,
    canBuildDashboard: canBuildDashboard,
    dashboardBlocker: dashboardBlocker,
  };
})();
