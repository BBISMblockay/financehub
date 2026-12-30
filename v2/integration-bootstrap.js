/* v2/integration-bootstrap.js -- the browser half of first-connect auto sync.
 *
 * Two jobs, and deliberately nothing else:
 *   1. enqueue()  -- on connect, write one integration_bootstrap_jobs row, so
 *      the server finishes the first full sync whether or not the person
 *      stays on the page.
 *   2. describe() -- turn that row into one line the Integrations page can
 *      show, so "setting up, 4 of 9" replaces "Keep this tab open".
 *
 * The immediate half is NOT here: the page keeps calling the per-connection
 * sync functions it already called, right after enqueueing, so numbers appear
 * while somebody is still looking at the screen. The queue is what makes the
 * rest land. Both halves are needed -- GitHub's schedules on this repo arrive
 * late and in bursts, and an edge function cannot hold a 60-day import open.
 *
 * STAGES is a LABEL table, not a plan. The plan lives in
 * scripts/lib/integration-bootstrap-core.mjs (BOOTSTRAP_PLANS) and is what
 * the drainer executes; this copy exists only so the page can say how many
 * stages to expect before the drainer has recorded any. The two are pinned
 * together by scripts/tests/integration-bootstrap.test.mjs, which fails if a
 * stage is added to one and not the other -- a drifted label would quietly
 * report a job complete at "7 of 7" while two stages were still owed.
 */
(function () {
  const STAGES = {
    shopify: [
      ['sales_history', 'order history'],
      ['storefront', 'products, stock and analytics'],
    ],
    google_ads: [['kpis', 'daily performance']],
    ga4: [['kpis', 'daily traffic']],
    meta_ads: [['recent_data', 'recent campaign and ad performance'], ['history', '365-day history']],
    tiktok_ads: [['kpis', 'daily performance']],
    amazon_ads: [['kpis', 'daily performance']],
    snapchat_ads: [['kpis', 'daily performance']],
    search_console: [['backfill', 'search history']],
    redo: [
      ['returns_backfill', 'past returns'],
      ['marketing', 'campaign reporting'],
    ],
    klaviyo: [['performance', 'campaign and flow reporting']],
  };

  const LABEL = {
    shopify: 'Shopify',
    google_ads: 'Google Ads',
    ga4: 'GA4',
    meta_ads: 'Meta',
    tiktok_ads: 'TikTok',
    amazon_ads: 'Amazon Ads',
    snapchat_ads: 'Snapchat Ads',
    search_console: 'Search Console',
    redo: 'Redo',
    klaviyo: 'Klaviyo',
  };

  /** Queue the first full sync for a connection that was just saved.
   *
   * Returns { queued, already, error }. An `already` is a SUCCESS: the
   * partial unique index on (company, integration, connection) for open rows
   * is what stops a double-click, a reconnect or a retried insert from
   * queueing the same work twice, and the page must not report that as a
   * failure. Nothing here throws -- a connection that worked must not look
   * broken because its bookkeeping row did not land.
   */
  async function enqueue(db, { companyId, integration, connectionId = null }) {
    if (!db || !companyId || !integration) {
      return { queued: false, already: false, error: 'missing company or integration' };
    }
    if (!STAGES[integration]) {
      return { queued: false, already: false, error: `unknown integration "${integration}"` };
    }
    // The row comes BACK from the insert rather than being read again
    // afterwards. The caller's next move is to ask the server to start this
    // job now, which needs its id -- and a second read is a second thing
    // that can come back empty (a slow replica, a filter that does not match
    // what was just written), each of which would leave the import queued
    // with nobody dispatching it until the quarter-hour cron.
    const { data, error } = await db.from('integration_bootstrap_jobs').insert({
      company_entity_id: companyId,
      integration,
      connection_id: connectionId,
    }).select('id, integration, connection_id, status').single();
    if (!error) return { queued: true, already: false, error: null, job: data || null };
    // 23505 is the unique violation: an open job already covers this.
    if (error.code === '23505') return { queued: false, already: true, error: null, job: null };
    return { queued: false, already: false, error: error.message, job: null };
  }

  /** The newest job for one connection, or null.
   *
   * Used instead of a bare "has one" where the ANSWER depends on what the
   * last one did: a Redo connection made without an API secret finishes with
   * both its stages recorded skipped, and pasting the secret afterwards is
   * exactly when the catch-up becomes possible. Queueing on "no job exists"
   * would never queue that one; queueing unconditionally would re-import on
   * every re-paste.
   */
  async function latest(db, { companyId, integration, connectionId = null }) {
    if (!db || !companyId || !integration) return null;
    let q = db.from('integration_bootstrap_jobs')
      .select('id, integration, connection_id, status, stages, progress, attempts, deferrals, last_error, created_at, finished_at')
      .eq('company_entity_id', companyId)
      .eq('integration', integration)
      .order('created_at', { ascending: false })
      .limit(1);
    q = connectionId ? q.eq('connection_id', connectionId) : q.is('connection_id', null);
    const { data, error } = await q;
    // A read error is reported AS an error, never as a job. Answering "a job
    // exists" would make the caller skip the insert and say nothing, and the
    // most likely read error is the one this feature ships with: the
    // migration is not applied yet, so the table does not exist (42P01).
    // Somebody connecting a store in that window would be told the
    // connection worked and never told that nothing was set up. What stops a
    // duplicate import is the partial unique index in the database, not this
    // read.
    if (error) return { error: error.message || String(error), code: error.code || null };
    return (data || [])[0] || null;
  }

  /** Did this job finish with a stage it could not run? */
  function wasSkipped(job) {
    return Object.values((job && job.stages) || {}).some((v) => v?.status === 'skipped');
  }

  /** The open and recently finished jobs for the active company. */
  async function load(db, companyId) {
    if (!db || !companyId) return [];
    const { data, error } = await db
      .from('integration_bootstrap_jobs')
      .select('id, integration, connection_id, status, stages, progress, attempts, deferrals, last_error, created_at, finished_at')
      .eq('company_entity_id', companyId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) return [];
    return data || [];
  }

  /** The job covering one connection, or null. Redo has one row per company
   * and no connection id, so it is matched on the integration alone. */
  function forConnection(jobs, integration, connectionId) {
    return (jobs || []).find((j) => j.integration === integration
      && (connectionId ? j.connection_id === connectionId : !j.connection_id)) || null;
  }

  // load() returns newest first. A superseded failure is not a current
  // blocker after this connection's replacement import has succeeded.
  function currentJobs(jobs) {
    const seen = new Set();
    return (jobs || []).filter((job) => {
      const key = `${job.integration}:${job.connection_id || 'company'}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /** What to say after asking the server to start a queued import NOW.
   *
   * Generic since 2026-12-04: the endpoint used to accept Meta alone, so
   * every other integration's first sync waited for the quarter-hour drain --
   * measured on production, an Amazon Ads connect waited 2h14m. The provider
   * is named from the response, which carries the job's own integration, and
   * falls back to neutral wording rather than guessing.
   */
  function wakeMessage(out, integration) {
    const name = LABEL[out?.integration || integration] || 'This integration';
    if (out.requested) return `${name} connected — its first import is starting now. Progress appears below; you can leave this page.`;
    if (out.status === 'done') return `${name} import is already finished. Refreshing its recorded status.`;
    if (['error', 'partial', 'cancelled'].includes(out.status)) return `${name} import is not running. Review its recorded status below.`;
    return `${name} import is already requested or running. Progress appears below; you can leave this page.`;
  }

  /** The bar, out of server facts only.
   *
   * `percent` is finished stages plus the running stage's OWN measured
   * fraction, and is null until there is something measured to show. When the
   * running stage reports a count with no total -- a provider that cannot say
   * how much is left -- `exact` is false and the bar stops at that stage's
   * boundary: the count is shown and no percentage is invented, which is the
   * whole point of reading this from the server rather than animating
   * something.
   *
   * Pure, and the only place the percentage is computed: the server stores
   * raw numbers (stage, stage_index, done, total) and never a percent, so the
   * page and the row cannot disagree about the same job.
   */
  function progressOf(job) {
    if (!job) return null;
    const stages = STAGES[job.integration] || [];
    if (!stages.length) return null;
    const recorded = job.stages || {};
    const finished = stages.filter(([k]) => ['done', 'skipped'].includes(recorded[k]?.status)).length;
    const live = job.progress && typeof job.progress === 'object' ? job.progress : {};
    // WHICH stage is running is the stages map's answer, never the progress
    // column's: progress is display data left behind by whatever last
    // reported, so a stage that has finished can still be named there while
    // the next one runs. Crediting its count to the stage now running would
    // show a full sub-bar over a stage that has not started.
    const runningKey = stages.find(([k]) => recorded[k]?.status === 'running')?.[0] || null;
    const running = runningKey ? stages.find(([k]) => k === runningKey) : null;
    const total = Number(live.total);
    const done = Number(live.done);
    const measured = !!running && live.stage === runningKey
      && Number.isFinite(total) && total > 0 && Number.isFinite(done);
    const fraction = measured ? Math.min(1, Math.max(0, done / total)) : 0;
    const open = ['pending', 'running'].includes(job.status);
    const percent = Math.round(((finished + fraction) / stages.length) * 100);
    const fresh = !!running && live.stage === runningKey;
    const counted = fresh && Number.isFinite(done) && live.unit
      ? `${done.toLocaleString('en-US')}${Number.isFinite(total) && total > 0 ? ` of ${total.toLocaleString('en-US')}` : ''} ${live.unit}`
      : null;
    return {
      // A finished job is a full bar whatever the last stage reported.
      percent: open ? percent : 100,
      exact: measured || !open,
      stageIndex: finished + (running ? 1 : 0),
      stageCount: stages.length,
      stageLabel: running ? running[1] : null,
      counted,
      note: fresh ? (live.note || null) : null,
      startedAt: live.started_at || null,
      at: live.at || null,
    };
  }

  /** One line for the row: what is happening, and what is left.
   *
   * A stage recorded `skipped` counts as finished, because it is: Redo
   * without an API secret cannot import past returns, and reporting that as
   * "1 of 2, stuck" would send someone looking for a fault that is really a
   * missing credential. The reason travels in `detail` and is shown.
   */
  function describe(job) {
    if (!job) return null;
    const stages = STAGES[job.integration] || [];
    const recorded = job.stages || {};
    const finished = stages.filter(([k]) => ['done', 'skipped'].includes(recorded[k]?.status));
    const running = stages.find(([k]) => recorded[k]?.status === 'running');
    const errored = stages.filter(([k]) => recorded[k]?.status === 'error');
    const name = LABEL[job.integration] || job.integration;
    const of = `${finished.length} of ${stages.length}`;

    if (job.status === 'cancelled') {
      return { tone: 'warn', text: `${name} first sync stopped — ${job.last_error || 'cancelled'}` };
    }
    if (job.status === 'done' && job.integration === 'meta_ads' && finished.length < stages.length) {
      return { tone: 'info', text: 'Meta previous import recorded — detailed history status is unavailable' };
    }
    if (job.status === 'done') {
      const skipped = stages.filter(([k]) => recorded[k]?.status === 'skipped');
      if (skipped.length) {
        return {
          tone: 'warn',
          text: `${name} set up — ${skipped.map(([, l]) => l).join(' and ')} not imported (${recorded[skipped[0][0]]?.detail || 'prerequisite missing'})`,
        };
      }
      return { tone: 'pos', text: `${name} first sync complete` };
    }
    if (job.status === 'error') {
      return {
        tone: 'neg',
        text: `${name} first sync failed after ${job.attempts} attempt${job.attempts === 1 ? '' : 's'} — ${job.last_error || 'see the sync log'}`,
      };
    }
    if (job.status === 'partial') {
      return {
        tone: 'warn',
        text: `${name} partly set up (${of}) — ${errored.map(([, l]) => l).join(', ')} did not import`,
      };
    }
    if (job.status === 'pending' && errored.length) {
      return { tone: 'warn', text: `${name}: automatic retry queued (${of}) — ${errored.map(([, l]) => l).join(', ')} did not finish; completed stages are kept` };
    }
    if (running) {
      // No "(1 of 2)" here: the bar underneath carries the step count and the
      // running stage's own numbers, and two different counts on two lines
      // about the same import is how a reader starts distrusting both.
      return { tone: 'info', text: `${name}: importing ${running[1]}` };
    }
    // Queued, and nothing claimed yet. Saying "shortly" rather than a time is
    // deliberate: the drainer is a scheduled runner and this page cannot know
    // when it will pick the row up.
    return { tone: 'info', text: `${name} first sync queued (${of}) — it runs on the server, you can close this page` };
  }

  window.SiloBootstrap = { STAGES, LABEL, enqueue, latest, wasSkipped, load, forConnection, currentJobs, wakeMessage, progressOf, describe };
})();
