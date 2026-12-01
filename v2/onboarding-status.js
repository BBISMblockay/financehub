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

  window.SiloOnboardingStatus = {
    SALES_JOB_TYPES: SALES_JOB_TYPES,
    SALES_STAGE: SALES_STAGE,
    liveConnections: liveConnections,
    salesImportEvidence: salesImportEvidence,
    judgeShopify: judgeShopify,
    judgeTeam: judgeTeam,
    judgeSettings: judgeSettings,
    judgeBilling: judgeBilling,
    isEligible: isEligible,
    progress: progress,
    canBuildDashboard: canBuildDashboard,
    dashboardBlocker: dashboardBlocker,
  };
})();
