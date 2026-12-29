/* The conversational onboarding pilot, driven through the real page.
 *
 * The page is served unmodified; only Supabase is a stand-in. What is being
 * tested is the integrated call path -- the gate, the derivation, the real
 * controls and the first dashboard -- not the pure judging module, which has
 * its own unit suite (v2/tests/unit/onboarding-status.test.js).
 *
 * The cases here are the ones a first-run flow actually fails on: an entry
 * point that fails open, a conversation that believes itself instead of the
 * records, a store whose sync is still running being reported as ready, a
 * double-click making two dashboards, and somebody arriving with the WRONG
 * workspace active in this tab.
 */
'use strict';
const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const r = createReporter('onboarding-pilot');

/* The reporter's test() is synchronous: it does not await its body, so an
   async assertion would resolve after the page it reads is closed (which
   surfaces as "Target page has been closed", not as a failure). This wrapper
   awaits the body and counts it exactly once; the helpers below throw without
   counting, so one test is one result. */
async function test(name, fn) {
  try { await fn(); r.ok(name, true); }
  catch (err) { r.ok(name, false, err && err.message ? err.message : String(err)); }
}
const eq = (actual, expected, msg) => {
  const a = JSON.stringify(actual); const e = JSON.stringify(expected);
  if (a !== e) throw new Error((msg ? msg + ': ' : '') + 'expected ' + e + ', got ' + a);
};
const has = (hay, needle, msg) => {
  if (!String(hay).includes(needle)) {
    throw new Error((msg ? msg + ': ' : '') + 'expected to contain ' + JSON.stringify(needle) + '\n        got: ' + hay);
  }
};
const truthy = (v, msg) => { if (!v) throw new Error(msg || 'expected truthy'); };

/* WHERE EACH APP SITS IN THE WALK IS DERIVED, NEVER WRITTEN DOWN.
 *
 * The connect step walks APP_STEPS in order and `apps_cursor` is an index
 * into it, so every number here used to be a count of the apps shipping that
 * day. Adding Snapchat Ads on 2026-12-15 moved PayPal from 7 to 8 and broke
 * five cases that were testing PayPal and had silently started testing Search
 * Console -- which is how a test that still passes can stop testing what it
 * names. The list is read from the real module instead. */
const APP_STEPS = (() => {
  const src = require('node:fs').readFileSync(
    require('node:path').join(require('../lib/harness').REPO_ROOT, 'v2/onboarding-status.js'), 'utf8');
  const win = {};
  // The file is an IIFE that assigns to window; it touches nothing else at
  // load time, so a bare object is enough to collect what it exports.
  new Function('window', src)(win);
  return win.SiloOnboardingStatus.APP_STEPS;
})();
/** The cursor that lands the walk ON this app. */
/* The walk stops at the first app that is neither connected nor answered, so
 * "they have reached PayPal" is expressed the way a real session expresses it:
 * an answer for every app before it. The stored cursor decides nothing. */
const answeredThrough = (key) => {
  const said = {};
  for (const step of APP_STEPS.slice(0, APP_STEPS.findIndex((s) => s.key === key))) {
    said[step.key] = 'We don\u2019t use ' + step.label + '.';
  }
  return said;
};
const cursorOf = (key) => {
  const i = APP_STEPS.findIndex((s) => s.key === key);
  if (i < 0) throw new Error(`no app step "${key}" in onboarding-status.js`);
  return i;
};

const CO = 'test-company';
const REPORT = {
  id: '5110de50-0000-4000-a000-000000000001',
  title: 'Daily Sales',
  queries_run: ['select 1 where {{date_from}} <= {{date_to}}'],
  parameters: [
    { key: 'date_from', type: 'date', label: 'From', default: 'today-60d' },
    { key: 'date_to', type: 'date', label: 'Through', default: 'today-1d' },
  ],
  columns_metadata: {
    day_date: { label: 'Day', semantic: 'date' },
    net_sales: { label: 'Net Sales', semantic: 'currency' },
  },
  archived_at: null,
};
const STORE = { id: 'conn-1', shop_domain: 'shop-one.myshopify.com', shop_name: 'Shop One', is_active: true, sync_enabled: true, company_entity_id: CO };

function tables(over = {}) {
  return Object.assign({
    entities: [{ id: CO, title: 'Pilot Workspace', meta: { onboarding_chat: true } }],
    entity_memberships: [{ entity_id: CO, user_id: 'test-user', role: 'owner_admin' }],
    profiles: [{ id: 'test-user', role: 'owner', email: 'test@baseballism.com' }],
    company_settings: [{ company_entity_id: CO, business_timezone: 'America/Phoenix', default_currency: 'USD' }],
    supported_business_timezones: [{ tz_name: 'America/Phoenix', is_supported: true }, { tz_name: 'America/New_York', is_supported: true }],
    shopify_connections: [],
    shopify_location_mappings: [],
    ad_platform_connections: [],
    klaviyo_connections: [],
    affiliate_payout_connection_status_v: [],
    company_notification_contacts: [],
    quickbooks_connections: [],
    accounting_settings: [],
    integration_bootstrap_jobs: [],
    sync_jobs: [],
    silo_chat_saved_reports: [REPORT],
    onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'settings', answers: {}, first_dashboard_id: null }],
    dashboards: [],
    dashboard_widgets: [],
  }, over);
}

/* Every RPC fixture is a FUNCTION. The harness passes them as source and
   rebuilds them inside the page (`eval('(' + src + ')')`), so a plain object
   or array arrives as "[object Object]" and the whole init script fails to
   parse -- which shows up as the page never booting, not as a bad fixture.
   They also cannot close over anything declared out here. */
function rpcs(over = {}) {
  return Object.assign({
    billing_entitlement: () => ({ state: 'trialing', days_left: 5, trial_ends_at: '2026-12-06T00:00:00Z', subscription_status: null }),
    billing_usage_summary: () => ({ ok: true, enabled: false, billed_cents: {}, unbilled_micros: {} }),
    list_org_invites: () => [],
    is_admin_user: () => true,
    is_exec_or_owner: () => true,
    chat_run_readonly_query: () => [{ day_date: '2026-11-20', net_sales: 1234.5 }],
    set_workspace_company_name: () => ({}),
    wow_channel_status: () => ({ configured: false, location_tags: [], location_tag_count: 0, unclassified_count: 0, unclassified_tags: [] }),
    create_org_invite: () => ({ email: 'new@example.com', invite_id: 'inv-1', token: 'tok-1' }),
  }, over);
}

const READY = () => {
  const s = document.getElementById('summary');
  const g = document.getElementById('gateCard');
  return (s && s.children.length > 0) || (g && !g.hidden);
};

(async () => {
  const suite = await startSuite();
  const { open, close } = suite;

  const text = (page, sel) => page.$eval(sel, (n) => n.textContent);

  /* The page re-reads its session row on every pass -- deliberately, because
     progress is derived from records and not from a variable. A static fixture
     therefore hands back the OLD step after every save, and the conversation
     looks frozen. This makes the fixture remember its own updates, which is
     what a database does. */
  const persistSessions = (page) => page.evaluate(() => {
    window.__FIXTURE_UPDATE_RETURNS__ = (table, patch) => {
      if (table !== 'onboarding_sessions') return undefined;
      const rows = (window.__FIXTURE_TABLES__ || {}).onboarding_sessions || [];
      if (!rows.length) return [];
      Object.assign(rows[0], patch);
      return [rows[0]];
    };
  });
  const chips = (page) => page.$$eval('#chips button', (ns) => ns.map((n) => n.textContent));
  /* Press a reply chip and WAIT for the conversation to have moved. A fixed
     pause raced the re-render: the step advanced after the assertion ran,
     which read as the page ignoring the press. */
  const clickChip = async (page, label) => {
    const before = await page.$eval('#stepPill', (n) => n.textContent)
      + '|' + await page.$eval('#thread', (n) => String(n.textContent.length));
    await page.$$eval('#chips button', (ns, l) => {
      const hit = ns.find((x) => x.textContent === l);
      if (hit) hit.click();
    }, label);
    await page.waitForFunction((was) => {
      const pill = document.getElementById('stepPill');
      const thread = document.getElementById('thread');
      if (!pill || !thread) return false;
      return (pill.textContent + '|' + String(thread.textContent.length)) !== was;
    }, before, { timeout: 10000 }).catch(() => {});
  };

  try {
    // ── the gate ───────────────────────────────────────────────────────────
    console.log('\n── the entry gate fails closed ──');
    {
      const page = await open('/v2/onboarding.html',
        tables({ entities: [{ id: CO, title: 'Pilot Workspace', meta: {} }] }),
        { ready: READY, rpc: rpcs() });
      await test('with the flag off the conversation does not open', async () => {
        eq(await page.evaluate(() => { const w = document.getElementById('wrap'); return !w || w.hidden; }), true);
        has(await text(page, '#gateBody'), 'not switched on');
      });
      await page.close();
    }
    {
      const page = await open('/v2/onboarding.html',
        tables({ entity_memberships: [{ entity_id: CO, user_id: 'test-user', role: 'admin' }] }),
        { ready: READY, rpc: rpcs() });
      await test('an admin who is not the owner is not offered it', async () => {
        eq(await page.evaluate(() => { const w = document.getElementById('wrap'); return !w || w.hidden; }), true);
        has(await text(page, '#gateBody'), 'workspace owner');
      });
      await page.close();
    }
    {
      /* A founder sent here straight from signup, into a workspace whose flag
         is off (turned off between signup and this page, or an unreadable
         read). They must land on the page that signup used to open, not on a
         card telling them they are in the wrong place. */
      const page = await open('/v2/onboarding.html?welcome=1',
        tables({ entities: [{ id: CO, title: 'Pilot Workspace', meta: {} }] }),
        { ready: () => /setup-checklist/.test(location.pathname), rpc: rpcs() });
      await test('a brand-new owner is never stranded on the gate card', async () => {
        has(page.url(), '/v2/setup-checklist.html');
        has(page.url(), 'welcome=1');
      });
      await page.close();
    }
    {
      const page = await open('/v2/onboarding.html', tables(), { ready: READY, rpc: rpcs(), broken: ['entities'] });
      await test('an unreadable flag stays off and says SILO could not check', async () => {
        eq(await page.evaluate(() => { const w = document.getElementById('wrap'); return !w || w.hidden; }), true);
        has(await text(page, '#gateBody'), 'could not check');
      });
      await page.close();
    }

    // ── the opening, and the settings step ─────────────────────────────────
    console.log('\n── it opens on settings, with the real controls ──');
    {
      const page = await open('/v2/onboarding.html', tables(), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('it opens with the agreed first line', async () => {
        has(await text(page, '#thread'), 'Let’s get your workspace set up.');
      });
      await test('it shows the ACTUAL company name, timezone and currency', async () => {
        eq(await page.$eval('#panel input', (n) => n.value), 'Pilot Workspace');
        eq(await page.$eval('#panel select', (n) => n.value), 'America/Phoenix');
        const inputs = await page.$$eval('#panel input', (ns) => ns.map((n) => n.value));
        truthy(inputs.includes('USD'), 'the real currency is offered: ' + inputs.join(','));
      });
      // Every way out of the conversation is a new tab, links included: one of
      // them navigating away would lose the place in the setup.
      await test('the module link beside it opens in its own tab', async () => {
        const links = await page.$$eval('#thread a', (ns) => ns.map((n) => ({
          text: n.textContent, target: n.getAttribute('target'), rel: n.getAttribute('rel'),
        })));
        truthy(links.some((l) => /Workspace settings/.test(l.text)), JSON.stringify(links));
        for (const l of links) {
          eq(l.target, '_blank', l.text);
          truthy(/noopener/.test(l.rel || ''), l.text);
        }
      });
      await test('the settings step offers a save that writes where Workspace settings writes', async () => {
        await page.$eval('#panel input', (n) => { n.value = 'Renamed Workspace'; });
        await page.$$eval('#panel button', (ns) => { const b = ns.find((x) => /Save settings/.test(x.textContent)); if (b) b.click(); });
        await page.waitForTimeout(400);
        const q = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'rpc:set_workspace_company_name'));
        eq(q.length, 1);
        eq(q[0].args.p_title, 'Renamed Workspace');
      });
      await test('nothing about billing is written by walking through it', async () => {
        await clickChip(page, 'These look right');
        await page.waitForFunction(() => document.getElementById('stepPill').textContent === 'billing', null, { timeout: 10000 });
        await clickChip(page, 'Got it');
        const writes = await page.evaluate(() => window.__QUERIES__
          .filter((x) => ['rpc:billing_usage_set', 'rpc:billing_checkout', 'rpc:billing_subscribe'].includes(x.table)));
        eq(writes.length, 0);
      });
      await test('the billing step reports the real trial and leaves usage billing off', async () => {
        await page.waitForFunction(() => /left in your trial/.test(document.getElementById('thread').textContent), null, { timeout: 10000 });
        const body = await text(page, '#thread');
        has(body, '5 days left in your trial');
        has(body, 'usage billing for AI is OFF'.replace('usage', 'Usage'));
      });
      await page.close();
    }

    // ── connected is not data ready ────────────────────────────────────────
    console.log('\n── connected and data ready are reported apart ──');
    {
      const page = await open('/v2/onboarding.html', tables({
        shopify_connections: [STORE],
        integration_bootstrap_jobs: [{ id: 'bs-1', integration: 'shopify', connection_id: 'conn-1', status: 'running', stages: { sales_history: { status: 'running' } }, attempts: 1, last_error: null, finished_at: null, company_entity_id: CO }],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'apps', answers: {}, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('a store mid-import shows Connected and NOT Data ready', async () => {
        const pills = await page.$$eval('#panel .bcn-pill', (ns) => ns.map((n) => n.textContent));
        truthy(pills.includes('Connected'), 'pills: ' + pills.join(','));
        truthy(!pills.includes('Data ready'), 'pills: ' + pills.join(','));
        truthy(pills.includes('Importing'), 'pills: ' + pills.join(','));
      });
      // The conversation is SILO's chat, not a bespoke transcript: Ask SILO's
      // ac-msg / ac-avatar / ac-bubble, with the answers on the composer rail.
      // Asserted so a later edit cannot quietly drift the two apart.
      await test('it is rendered in SILO’s chat shell, speaker by speaker', async () => {
        const shape = await page.evaluate(() => ({
          log: !!document.querySelector('#thread.ac-log'),
          rail: !!document.querySelector('#chips.ac-inputbar'),
          silo: document.querySelectorAll('.ac-msg--assistant .ac-bubble').length,
          you: document.querySelectorAll('.ac-msg--user .ac-bubble').length,
          avatars: [...document.querySelectorAll('.ac-msg--assistant .ac-avatar')].map((n) => n.textContent)[0],
        }));
        truthy(shape.log && shape.rail, JSON.stringify(shape));
        truthy(shape.silo > 1 && shape.you > 0, JSON.stringify(shape));
        eq(shape.avatars, 'S', 'the assistant avatar');
      });
      // An import that is genuinely running gets the dots; nothing else does,
      // so a failed or empty store cannot look like one still working.
      await test('an import in flight shows the working dots', async () => {
        eq(await page.$$eval('.ac-typing', (ns) => ns.length), 1, 'typing indicators while importing');
      });
      await test('the summary ticks Apps connected but not Data ready', async () => {
        const rows = await page.$$eval('.onb-sum-row', (ns) => ns.map((n) => n.textContent));
        const apps = rows.find((x) => x.includes('Apps connected'));
        const data = rows.find((x) => x.includes('Data ready'));
        truthy(apps.includes('✓'), apps);
        truthy(!data.includes('✓'), data);
      });
      await test('it asks the agreed question once apps and teammates are passed', async () => {
        await clickChip(page, 'Not now');            // apps deferred
        await page.waitForFunction(() => document.getElementById('stepPill').textContent === 'tasks', null, { timeout: 10000 });
        await clickChip(page, 'Skip these for now'); // the small settings deferred
        await page.waitForFunction(() => document.getElementById('stepPill').textContent === 'team', null, { timeout: 10000 });
        await clickChip(page, 'Not now');            // invites deferred
        await page.waitForFunction(() => document.getElementById('stepPill').textContent === 'confirm', null, { timeout: 10000 });
        has(await text(page, '#thread'), 'Are you done connecting apps and inviting teammates for now?');
      });
      await test('a deferral is recorded as a deferral, not as done', async () => {
        const rows = await page.$$eval('.onb-sum-row', (ns) => ns.map((n) => n.textContent));
        const team = rows.find((x) => x.includes('Teammates'));
        truthy(team.includes('(later)'), team);
        truthy(!team.includes('\u2713'), team);
      });
      await test('with the data unverified it refuses to build a dashboard and shows the real blocker', async () => {
        await clickChip(page, 'Yes, done for now');
        await page.waitForFunction(() => document.getElementById('stepPill').textContent === 'dashboard', null, { timeout: 10000 });
        const body = await text(page, '#panel');
        has(body, 'import is running');
        const buttons = await page.$$eval('#panel button, #panel a', (ns) => ns.map((n) => n.textContent));
        truthy(!buttons.includes('Build my first dashboard'), buttons.join(','));
      });
      await page.close();
    }

    /* ── the small settings, and the fact that NOTHING on this page ticks them
       The point of this step is that an owner who has never heard of a
       location mapping ends up with one. SILO names each setting, says what it
       decides, opens the module that owns it in its own tab, and then reads
       the answer back out of that module's records. */
    // ── one app at a time, and never twice ─────────────────────────────────
    console.log('\n── the connect step walks app by app ──');
    {
      const page = await open('/v2/onboarding.html', tables({
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'apps', answers: {}, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('it starts on Shopify alone, with Shopify’s own Connect button', async () => {
        const body = await text(page, '#thread');
        has(body, 'Let’s connect Shopify.');
        truthy(!/Let’s connect Meta Ads\./.test(body), 'the whole list must not be dumped at once');
        const btns = await page.$$eval('#panel .bcn-btn', (ns) => ns.map((n) => n.textContent));
        truthy(btns.includes('Connect Shopify'), btns.join(','));
      });
      /* The step's own control has to be ON SCREEN. It ended below the fold
         once, when the reply rail wrapped to a second row after the web font
         loaded and the log lost 49px under a scroll that had already
         happened. */
      await test('the conversation is scrolled to the control, not to where it used to be', async () => {
        // Settled, not polled: reading scrollHeight in a polling loop forces
        // the very layout whose absence caused the bug, so a poll here would
        // hide it. Wait for the fonts and a frame, then look once.
        await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
        await page.waitForTimeout(800);
        const seen = await page.evaluate(() => {
          const t = document.getElementById('thread').getBoundingClientRect();
          const b = [...document.querySelectorAll('#panel .bcn-btn')].find((x) => /^Connect /.test(x.textContent));
          const r = b && b.getBoundingClientRect();
          return r ? (r.bottom <= t.bottom + 1 && r.top >= t.top - 1) : null;
        });
        truthy(seen === true, 'the Connect button was not inside the visible conversation');
      });
      await test('the replies are the person’s real answers, including "we don’t use it"', async () => {
        const labels = await chips(page);
        truthy(labels.some((x) => /^We don’t use Shopify$/.test(x)), labels.join(','));
        truthy(labels.includes('Skip for now'), labels.join(','));
      });
      await test('answering moves to the next app and keeps the answer in the conversation', async () => {
        await clickChip(page, 'We don’t use Shopify');
        await page.waitForFunction(() => /Let’s connect Meta Ads\./.test(document.getElementById('thread').textContent), null, { timeout: 10000 });
        const body = await text(page, '#thread');
        has(body, 'We don’t use Shopify.');
        has(body, 'Let’s connect Meta Ads.');
      });
      await test('Back steps to the previous app, not out of the step', async () => {
        await clickChip(page, 'Back');
        await page.waitForFunction(() => {
          const t = document.getElementById('thread').textContent;
          return /Let’s connect Shopify\./.test(t) && !/Let’s connect Meta Ads\./.test(t);
        }, null, { timeout: 10000 });
        eq(await text(page, '#stepPill'), 'apps');
      });
      await page.close();
    }

    {
      // Somebody who opens Integrations once and connects three things should
      // not come back to three questions about them.
      const page = await open('/v2/onboarding.html', tables({
        ad_platform_connections: [
          { id: 'ad-1', company_entity_id: CO, platform: 'meta_ads', display_name: 'Pilot Meta', is_active: true },
          { id: 'ad-2', company_entity_id: CO, platform: 'google_ads', display_name: 'Pilot Google', is_active: true },
        ],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'apps', answers: { apps_cursor: 1, apps_answers: { shopify: 'We don’t use Shopify.' } }, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('apps already connected are said, not asked about again', async () => {
        const body = await text(page, '#thread');
        has(body, 'Meta Ads is already connected');
        has(body, 'Google Ads is already connected');
        truthy(!/Let’s connect Meta Ads\./.test(body), 'an already connected app must not be asked about');
        has(body, 'Let’s connect TikTok Ads.');
      });
      await test('answering the app it landed on does not walk back over the skipped ones', async () => {
        // Whatever app comes after TikTok today -- derived, because the point
        // of this case is that the walk goes FORWARD from where it landed,
        // not that any particular app is next.
        const next = APP_STEPS[cursorOf('tiktok_ads') + 1];
        await clickChip(page, 'We don’t use TikTok Ads');
        await page.waitForFunction(
          (label) => new RegExp('Let’s connect ' + label + '\\.').test(document.getElementById('thread').textContent),
          next.label, { timeout: 10000 },
        );
        const cursor = await page.evaluate(() => ((window.__FIXTURE_TABLES__ || {}).onboarding_sessions || [])[0].answers.apps_cursor);
        eq(cursor, cursorOf(next.key), 'the cursor follows the walk, not cursor+1');
      });
      await test('nothing about a connection is written by walking', async () => {
        const writes = await page.evaluate(() => window.__QUERIES__
          .filter((x) => (x._op === 'update' || x._op === 'insert')
            && ['ad_platform_connections', 'klaviyo_connections', 'shopify_connections'].includes(x.table)));
        eq(writes.length, 0);
      });
      await page.close();
    }

    {
      /* A session saved BEFORE Snapchat Ads joined the list, exactly as
       * production held one: the cursor sat at what was then GA4's index, the
       * apps before it were stepped over because they were connected, and the
       * only stored answer was the one app they spoke about.
       *
       * The point of this release is that such a workspace is OFFERED
       * Snapchat. A cursor used as a floor would leave the inserted step
       * behind it and never ask -- which is why the walk reads the whole list
       * and the index decides nothing. */
      const page = await open('/v2/onboarding.html', tables({
        shopify_connections: [STORE],
        ad_platform_connections: [
          { id: 'ad-1', company_entity_id: CO, platform: 'meta_ads', display_name: 'Pilot Meta', is_active: true },
          { id: 'ad-2', company_entity_id: CO, platform: 'google_ads', display_name: 'Pilot Google', is_active: true },
          { id: 'ad-3', company_entity_id: CO, platform: 'tiktok_ads', display_name: 'Pilot TikTok', is_active: true },
        ],
        onboarding_sessions: [{
          id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'apps',
          // 5 = where GA4 sat before the insertion, i.e. PAST Snapchat's new index.
          answers: { apps_cursor: 5, apps_answers: { klaviyo: 'We don\u2019t use Klaviyo.' } },
          first_dashboard_id: null,
        }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('a session saved before the connector existed is still offered it', async () => {
        const body = await text(page, '#thread');
        has(body, 'Let\u2019s connect Snapchat Ads.');
        truthy(!/Let\u2019s connect Google Ads\./.test(body),
          'an app connected and walked past must not be asked about again');
      });
      await page.close();
    }

    {
      /* A cursor that has been SHIFTED by a new connector joining the list.
       *
       * `apps_cursor` is an index, so adding a platform in the middle of
       * APP_STEPS moves every app after it down one and the stored cursor
       * points at an app this person already walked past. The walk must read
       * their own stored words and go forward, never re-ask what they
       * answered -- and must not claim an app they declined is connected. */
      const answered = {};
      for (const step of APP_STEPS.slice(0, cursorOf('tiktok_ads') + 1)) {
        answered[step.key] = 'We don\u2019t use ' + step.label + '.';
      }
      const landedOn = APP_STEPS[cursorOf('tiktok_ads')];
      const next = APP_STEPS[cursorOf('tiktok_ads') + 1];
      const page = await open('/v2/onboarding.html', tables({
        onboarding_sessions: [{
          id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'apps',
          // Deliberately BEHIND where they got to, as a list insertion leaves it.
          answers: { apps_cursor: cursorOf(landedOn.key), apps_answers: answered },
          first_dashboard_id: null,
        }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('an app already answered is not asked again when the list shifts under the cursor', async () => {
        const body = await text(page, '#thread');
        has(body, 'We don\u2019t use ' + landedOn.label + '.');
        has(body, 'Let\u2019s connect ' + next.label + '.');
        truthy(!body.includes(landedOn.label + ' is already connected'),
          'an app the person declined must never be read back as connected');
      });
      await test('Back from a shifted cursor goes to the question on screen, not behind it', async () => {
        /* The stored cursor is BEHIND the walk here, so Back must be derived
           from the walk: cursor-1 would throw them back two apps and delete an
           answer they never asked to redo. */
        await clickChip(page, 'Back');
        await page.waitForFunction(
          (label) => new RegExp('Let\u2019s connect ' + label + '\\.').test(
            document.getElementById('thread').textContent),
          landedOn.label, { timeout: 10000 },
        );
        const saved = await page.evaluate(() => ((window.__FIXTURE_TABLES__ || {}).onboarding_sessions || [])[0].answers);
        eq(saved.apps_cursor, cursorOf(landedOn.key), 'Back lands on the app that was on screen');
        truthy(!saved.apps_answers[landedOn.key], 'the answer being redone is dropped, so the walk stops there');
        const before = APP_STEPS[cursorOf(landedOn.key) - 1];
        truthy(!!saved.apps_answers[before.key], 'no answer before it is touched');
      });
      await page.close();
    }

    {
      /* The end of the walk: PayPal, which is connected somewhere else and
         whose real blocker is PayPal's own approval, not SILO. */
      const page = await open('/v2/onboarding.html', tables({
        affiliate_payout_connection_status_v: [{
          company_entity_id: CO, provider: 'paypal', environment: 'live', is_active: true,
          account_email: 'pay@example.com', payouts_enabled: false, credentials_set: true,
        }],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'apps', answers: { apps_cursor: cursorOf('paypal'), apps_answers: answeredThrough('paypal') }, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('a PayPal connection PayPal has not approved is not reported as ready to pay', async () => {
        const body = await text(page, '#thread');
        has(body, 'PayPal is already connected');
        has(body, 'has not approved Payouts');
        has(body, 'per company');
      });
      await page.close();
    }

    {
      /* Keys saved, connection switched OFF. The payout sender refuses this,
         so the walk must stop on PayPal and say what is wrong, not step over
         it as connected. */
      const page = await open('/v2/onboarding.html', tables({
        affiliate_payout_connection_status_v: [{
          company_entity_id: CO, provider: 'paypal', environment: 'live', is_active: false,
          account_email: 'pay@example.com', payouts_enabled: true, credentials_set: true,
        }],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'apps', answers: { apps_cursor: cursorOf('paypal'), apps_answers: answeredThrough('paypal') }, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('saved keys with the connection off are asked about, not called connected', async () => {
        const body = await text(page, '#thread');
        has(body, 'Let\u2019s connect PayPal.');
        truthy(!/PayPal is already connected/.test(body), 'an inactive connection cannot pay anyone');
        has(await text(page, '#panel'), 'switched off');
      });
      await page.close();
    }

    {
      // Not connected: PayPal is set up in Affiliate Studio, so that is where
      // its button goes -- Integrations has no PayPal card to find.
      const page = await open('/v2/onboarding.html', tables({
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'apps', answers: { apps_cursor: cursorOf('paypal'), apps_answers: answeredThrough('paypal') }, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('an unconnected PayPal points at Affiliate Studio, not Integrations', async () => {
        has(await text(page, '#thread'), 'Let’s connect PayPal.');
        const hrefs = await page.$$eval('#panel a', (ns) => ns.map((n) => n.getAttribute('href')));
        truthy(hrefs.some((h) => h && h.includes('/v2/affiliates/index.html')), hrefs.join(','));
      });
      await test('and its guide is PayPal’s own, Live keys and the Payouts request in it', async () => {
        await page.$$eval('#panel .bcn-btn', (ns) => {
          const b = ns.find((x) => x.textContent === 'Show me the steps');
          if (b) b.click();
        });
        await page.waitForFunction(() => !!document.querySelector('dialog.ig-drawer[open]'), null, { timeout: 8000 });
        const guide = await page.$eval('dialog.ig-drawer', (n) => n.textContent);
        has(guide, 'Pay affiliates with PayPal');
        has(guide, 'Request Payouts');
        has(guide, 'Create a Live app');
      });
      await page.close();
    }

    {
      // The steps for an app you have to create on the other side are the
      // SAME drawer Integrations opens, not a second copy written here.
      const page = await open('/v2/onboarding.html', tables({
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'apps', answers: {}, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('Shopify offers the real step-by-step guide, with the traps in it', async () => {
        const btns = await page.$$eval('#panel .bcn-btn', (ns) => ns.map((n) => n.textContent));
        truthy(btns.includes('Show me the steps'), btns.join(','));
        await page.$$eval('#panel .bcn-btn', (ns) => {
          const b = ns.find((x) => x.textContent === 'Show me the steps');
          if (b) b.click();
        });
        await page.waitForFunction(() => !!document.querySelector('dialog.ig-drawer[open]'), null, { timeout: 8000 });
        const guide = await page.$eval('dialog.ig-drawer', (n) => n.textContent);
        has(guide, 'Connect a Shopify store with its own app');
        has(guide, 'read_all_orders');
      });
      await page.close();
    }

    console.log('\n── the small settings are named, opened and read back ──');
    {
      const page = await open('/v2/onboarding.html', tables({
        shopify_connections: [STORE],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'tasks', answers: {}, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);

      await test('an unconfigured workspace is told which settings are missing, and why', async () => {
        const body = await text(page, '#panel');
        has(body, 'Map your store locations');
        has(body, 'Say which locations are your online store');
        has(body, 'Every marketing report is scoped to the online channel');
        has(body, 'No location is mapped yet.');
      });
      await test('a one-store workspace is not handed a choice it does not have', async () => {
        const body = await text(page, '#panel');
        truthy(!body.includes('Attribution reports on'), 'attribution needs two stores');
        truthy(!body.includes('where your books start'), 'books need a ledger');
      });
      await test('each one opens its own module in a NEW tab, not by navigating away', async () => {
        const opened = await page.evaluate(() => {
          window.__OPENED__ = [];
          window.open = (url, target, feat) => { const w = { opener: window }; window.__OPENED__.push({ url, target, feat, w }); return w; };
          const b = [...document.querySelectorAll('#panel button')].find((x) => /^Open Integrations/.test(x.textContent));
          b.click();
          return window.__OPENED__.map((o) => ({ url: o.url, target: o.target, feat: o.feat || '', cut: o.w.opener === null, said: document.getElementById('status').textContent }));
        });
        eq(opened.length, 1);
        has(opened[0].url, '/v2/integrations.html');
        eq(opened[0].target, '_blank', 'a new tab, so the conversation is still there to come back to');
        // With 'noopener' in the features the real window.open returns null, and
        // a tab that DID open was reported as blocked.
        eq(opened[0].feat, '');
        eq(opened[0].cut, true, 'the new tab cannot reach back');
        has(opened[0].said, 'Opened Integrations in a new tab.');
      });
      await test('Check again says what it found, including nothing new', async () => {
        await page.$$eval('#chips button', (ns) => ns.find((x) => x.textContent === 'Check again').click());
        await page.waitForFunction(() => /Checked .*Nothing new\./.test(document.getElementById('status').textContent), null, { timeout: 8000 });
        await page.evaluate(() => { window.__FIXTURE_TABLES__.company_notification_contacts = [{ id: 'n1', company_entity_id: 'test-company' }]; });
        await page.$eval('#btnRefresh', (n) => n.click());
        await page.waitForFunction(() => /Checked .*: done\./.test(document.getElementById('status').textContent), null, { timeout: 8000 });
      });
      await test('pressing Open ticks nothing — the records decide', async () => {
        const body = await text(page, '#panel');
        has(body, 'No location is mapped yet.');
        const rows = await page.$$eval('.onb-sum-row', (ns) => ns.map((n) => n.textContent));
        const setup = rows.find((x) => x.includes('Setup details'));
        truthy(!setup.includes('\u2713'), setup);
        has(setup, '0 of 2 needed');
      });
      // The side column once squeezed its own cards: with four tasks the panel
      // was clipped at the viewport and the last two were unreachable, border
      // and all. Measured rather than eyeballed, because it looked fine.
      await test('every task is actually reachable, not clipped by the column', async () => {
        const m = await page.evaluate(() => {
          const b = document.getElementById('panel');
          return { scroll: b.scrollHeight, height: Math.round(b.getBoundingClientRect().height),
                   cards: document.querySelectorAll('#panel .onb-store').length };
        });
        eq(m.cards, 4, 'two needed settings and two optional ones');
        truthy(m.scroll - m.height < 2, 'panel clipped: ' + JSON.stringify(m));
      });
      await test('and it will not move on while a needed setting is open', async () => {
        const labels = await chips(page);
        truthy(!labels.includes('Continue'), labels.join(','));
        truthy(labels.includes('Check again') && labels.includes('Skip these for now'), labels.join(','));
      });
      await page.close();
    }

    /* The same step on a workspace whose records say the work is done: the
       rows tick themselves, with no press on this page involved. */
    {
      const page = await open('/v2/onboarding.html', tables({
        shopify_connections: [STORE],
        shopify_location_mappings: [{ id: 'map-1', company_entity_id: CO, connection_id: 'conn-1', location_id: 'loc-1' }],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'tasks', answers: {}, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs({
        wow_channel_status: () => ({ configured: true, location_tags: ['web'], location_tag_count: 1, unclassified_count: 0, unclassified_tags: [] }),
      }) });
      await persistSessions(page);
      await test('settings done in their own module tick themselves here', async () => {
        const body = await text(page, '#panel');
        has(body, '1 location mapped.');
        has(body, 'Online resolves to web.');
        const rows = await page.$$eval('.onb-sum-row', (ns) => ns.map((n) => n.textContent));
        const setup = rows.find((x) => x.includes('Setup details'));
        has(setup, '\u2713');
        has(setup, '2 of 2 needed');
      });
      await test('only then does it offer to move on', async () => {
        truthy((await chips(page)).includes('Continue'), (await chips(page)).join(','));
      });
      await page.close();
    }

    /* A setting SILO cannot read is the one thing it must never call done. */
    {
      const page = await open('/v2/onboarding.html', tables({
        shopify_connections: [STORE],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'tasks', answers: {}, first_dashboard_id: null }],
      }), { ready: READY, broken: ['shopify_location_mappings'], rpc: rpcs({
        wow_channel_status: () => ({ configured: true, location_tags: ['web'], location_tag_count: 1, unclassified_count: 0, unclassified_tags: [] }),
      }) });
      await persistSessions(page);
      await test('a setting it could not read says so, and is not counted as done', async () => {
        const body = await text(page, '#panel');
        has(body, 'Could not check');
        const rows = await page.$$eval('.onb-sum-row', (ns) => ns.map((n) => n.textContent));
        const setup = rows.find((x) => x.includes('Setup details'));
        truthy(!setup.includes('\u2713'), setup);
        has(setup, 'could not check');
        truthy(!(await chips(page)).includes('Continue'), 'an unreadable setting is not a finished one');
      });
      await page.close();
    }

    // ── an unrelated green sync must not unlock sales ──────────────────────
    console.log('\n── an unrelated green sync does not unlock the dashboard ──');
    {
      const page = await open('/v2/onboarding.html', tables({
        shopify_connections: [STORE],
        sync_jobs: [{ connection_id: 'conn-1', company_entity_id: CO, job_type: 'seo_serp_weekly', status: 'success', finished_at: '2026-12-01T00:00:00Z' }],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'dashboard', answers: { confirm_said: 'yes' }, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await test('a green SERP sync leaves the first dashboard unavailable', async () => {
        const buttons = await page.$$eval('#panel button, #panel a', (ns) => ns.map((n) => n.textContent));
        truthy(!buttons.includes('Build my first dashboard'), buttons.join(','));
      });
      await test('the page did not even ask the report engine, because no sales import succeeded', async () => {
        const probes = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'rpc:chat_run_readonly_query'));
        eq(probes.length, 0);
      });
      await test('and it only ever asks sync_jobs for SALES job types', async () => {
        const asked = await page.evaluate(() => window.__QUERIES__
          .filter((x) => x.table === 'sync_jobs')
          .map((x) => (x.filters.find((f) => f.op === 'in' && f.col === 'job_type') || {}).vals));
        truthy(asked.length > 0, 'sync_jobs was never read');
        for (const vals of asked) {
          truthy(Array.isArray(vals) && !vals.includes('seo_serp_weekly'),
            'job_type filter: ' + JSON.stringify(vals));
        }
      });
      await page.close();
    }

    // ── a failed import, and an empty one ──────────────────────────────────
    console.log('\n── failed, and genuinely empty, are not the same screen ──');
    {
      const page = await open('/v2/onboarding.html', tables({
        shopify_connections: [STORE],
        integration_bootstrap_jobs: [{ id: 'bs-1', integration: 'shopify', connection_id: 'conn-1', status: 'error', attempts: 3, last_error: 'Shopify rejected the token', stages: { sales_history: { status: 'error', detail: 'Shopify rejected the token' } }, company_entity_id: CO, finished_at: null }],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'dashboard', answers: {}, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await test('a failed import shows the recorded reason, not a generic retry', async () => {
        has(await text(page, '#panel'), 'Shopify rejected the token');
      });
      await page.close();
    }
    {
      const page = await open('/v2/onboarding.html', tables({
        shopify_connections: [STORE],
        integration_bootstrap_jobs: [{ id: 'bs-1', integration: 'shopify', connection_id: 'conn-1', status: 'done', attempts: 1, last_error: null, stages: { sales_history: { status: 'done' } }, company_entity_id: CO, finished_at: '2026-12-01T00:00:00Z' }],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'dashboard', answers: {}, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs({ chat_run_readonly_query: () => [] }) });
      await test('an empty window is called an empty period, and never a zero', async () => {
        const body = await text(page, '#panel');
        has(body, 'no orders');
        has(body, 'not a zero');
      });
      await test('it ran the chosen report over the stated window to find that out', async () => {
        const probes = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'rpc:chat_run_readonly_query'));
        truthy(probes.length >= 1, 'the report was never run');
      });
      await page.close();
    }

    // ── the happy path: a real private first dashboard ─────────────────────
    console.log('\n── the first dashboard, on verified data ──');
    {
      const page = await open('/v2/onboarding.html', tables({
        shopify_connections: [STORE],
        sync_jobs: [{ connection_id: 'conn-1', company_entity_id: CO, job_type: 'history_import', status: 'success', finished_at: '2026-12-01T00:00:00Z' }],
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'dashboard', answers: {}, first_dashboard_id: null }],
        dashboards: [{ id: 'dash-1', name: 'First', visibility: 'private', company_entity_id: CO }],
        dashboard_widgets: [{ id: 'w-1', dashboard_id: 'dash-1' }, { id: 'w-2', dashboard_id: 'dash-1' }],
      }), {
        ready: READY,
        rpc: rpcs({
          onboarding_first_dashboard: (args) => {
            window.__DASH_CALLS__ = (window.__DASH_CALLS__ || 0) + 1;
            window.__DASH_ARGS__ = args;
            // What the real function does: claim the id on the session row, in
            // one transaction, so a second call returns the same board.
            const sessions = (window.__FIXTURE_TABLES__ || {}).onboarding_sessions || [];
            const first = window.__DASH_CALLS__ === 1 && !sessions[0].first_dashboard_id;
            if (first) sessions[0].first_dashboard_id = 'dash-1';
            return { dashboard_id: 'dash-1', created: first };
          },
        }),
      });
      await persistSessions(page);
      await test('with verified data the build is offered', async () => {
        const buttons = await page.$$eval('#panel button', (ns) => ns.map((n) => n.textContent));
        truthy(buttons.includes('Build my first dashboard'), buttons.join(','));
      });
      await test('the promise on screen is counted from the plan, not written by hand', async () => {
        const said = '3 tiles: 1 headline number, a daily trend, the rows themselves.';
        has(await text(page, '#thread'), said);
        has(await text(page, '#panel'), said);
      });
      await test('a double click fires ONE creation, not two', async () => {
        await page.$$eval('#panel button', (ns) => {
          const b = ns.find((x) => /Build my first dashboard/.test(x.textContent));
          if (b) { b.click(); b.click(); }
        });
        await page.waitForFunction(() => (window.__DASH_CALLS__ || 0) > 0, null, { timeout: 10000 });
        await page.waitForFunction(() => Array.from(document.querySelectorAll('#panel a'))
          .some((a) => (a.getAttribute('href') || '').includes('/v3/dashboard.html?id=')), null, { timeout: 10000 });
        eq(await page.evaluate(() => window.__DASH_CALLS__), 1);
      });
      await test('it asks for a PRIVATE board over the stated window, from the existing report', async () => {
        const args = await page.evaluate(() => window.__DASH_ARGS__);
        eq(args.p_report_id, REPORT.id);
        eq(args.p_filter_state.date_from, 'today-27d');
        eq(args.p_filter_state.date_to, 'today-1d');
        const types = args.p_widgets.map((w) => w.visual_type);
        eq(types.join(','), 'kpi,line,table', 'the tiles the report can actually support');
        eq(args.p_widgets[0].visual_config.y_field, 'net_sales');
        eq(args.p_widgets[1].visual_config.x_field, 'day_date');
        eq(args.p_widgets[1].visual_config.y_field, 'net_sales');
        eq(args.p_widgets[1].visual_config.sort, 'x_asc', 'a date axis is never sorted by value');
      });
      await test('it verifies the board loads under the owner’s own access before offering the link', async () => {
        const reads = await page.evaluate(() => window.__QUERIES__
          .filter((x) => (x.table === 'dashboards' || x.table === 'dashboard_widgets') && x._op === 'select'));
        truthy(reads.some((x) => x.table === 'dashboards'), 'the dashboard was never read back');
        truthy(reads.some((x) => x.table === 'dashboard_widgets'), 'the tiles were never read back');
      });
      await test('then it returns the link and asks the agreed closing question', async () => {
        const link = await page.$$eval('#panel a', (ns) => ns.map((n) => n.getAttribute('href')));
        truthy(link.some((h) => h && h.includes('/v3/dashboard.html?id=dash-1')), link.join(','));
        has(await text(page, '#thread'), 'Ready to finish?');
      });
      await test('finishing is the owner’s press, and it is what writes finished', async () => {
        await clickChip(page, 'Ready to finish');
        await page.waitForFunction(() => window.__QUERIES__
          .some((x) => x.table === 'onboarding_sessions' && x._op === 'update' && x.patch && x.patch.status === 'finished'),
        null, { timeout: 10000 }).catch(() => {});
        const writes = await page.evaluate(() => window.__QUERIES__
          .filter((x) => x.table === 'onboarding_sessions' && x._op === 'update'));
        truthy(writes.some((x) => x.patch && x.patch.status === 'finished'), JSON.stringify(writes.map((x) => x.patch)));
      });
      // Setup ends on an open door: a question has somewhere to go, and the
      // somewhere is Ask SILO, over the same records.
      await test('it ends by asking whether anything is unclear, with a way to ask', async () => {
        await page.waitForFunction(() => /Any questions\?/.test(document.getElementById('thread').textContent), null, { timeout: 10000 });
        const labels = await chips(page);
        truthy(labels.includes('Ask SILO a question'), labels.join(','));
        truthy(labels.includes('No questions'), labels.join(','));
      });
      await test('and saying no questions is recorded as their line, not as an answer', async () => {
        await clickChip(page, 'No questions');
        await page.waitForFunction(() => /No questions for now\./.test(document.getElementById('thread').textContent), null, { timeout: 10000 });
        has(await text(page, '#thread'), 'Ask SILO is in the sidebar');
      });
      await page.close();
    }

    // ── resume, and the wrong workspace ────────────────────────────────────
    console.log('\n── interrupted setup, and the wrong workspace ──');
    {
      const page = await open('/v2/onboarding.html', tables({
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'deferred', step: 'team', answers: { apps_deferred: true }, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await test('a deferred setup resumes on the step it left, not at the top', async () => {
        eq(await text(page, '#stepPill'), 'team');
        has(await text(page, '#panel'), 'Invited, not joined');
        truthy(await page.evaluate(() => {
          const p = document.getElementById('panel');
          return !!p && !!p.closest('#thread');
        }), 'the controls belong to the conversation, not a side panel');
      });
      await test('and it still remembers the deferral it was given', async () => {
        has(await text(page, '#thread'), 'I will connect apps later');
      });
      await page.close();
    }

    /* ── passing the teammates step is not sending an invitation ───────────
       The real signup of 2026-12-15 walked out of this step with "Invite
       sent." in its own transcript over an invitation nobody created: the
       fallback line spoke for a person who had only pressed Continue. On a
       page whose whole promise is that a line is ticked only when SILO has
       verified it, that is the one sentence it cannot put in their mouth. */
    /* ── pausing is a turn, not a silent save ──────────────────────────────
       "Finish later" saved and left the thread exactly as it was: same
       message, same chips, a toast gone in eight seconds. NOTHING is syncing
       in this workspace, so no background poll comes along to redraw the page
       -- which is the state a person who connected nothing is actually in,
       and the state in which the button looked dead. */
    console.log('\n── finishing later ──');
    {
      const page = await open('/v2/onboarding.html', tables({
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'dashboard', answers: { apps_deferred: true, tasks_deferred: true, invites_deferred: true, confirm_said: 'Yes, done for now.' }, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('finishing later answers in the conversation, with nothing redrawing it', async () => {
        await page.$$eval('#chips button', (ns) => { const hit = ns.find((x) => x.textContent === 'Finish later'); if (hit) hit.click(); });
        await page.waitForFunction(() => /I will finish this later\./.test(document.getElementById('thread').textContent), null, { timeout: 4000 });
        has(await text(page, '#thread'), 'Reopen this page any time and it resumes here');
      });
      await test('and the button that has nothing left to do is gone', async () => {
        const chips = await page.$$eval('#chips button', (ns) => ns.map((n) => n.textContent));
        truthy(!chips.includes('Finish later'), 'the chip repeats its own last turn: ' + chips.join(','));
        truthy(chips.includes('Back'), chips.join(','));
      });
      await page.close();
    }

    console.log('\n── Continue on teammates claims nothing ──');
    {
      const page = await open('/v2/onboarding.html', tables({
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'team', answers: {}, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('Continue on the teammates step never says an invite was sent', async () => {
        await clickChip(page, 'Continue');
        await page.waitForFunction(() => document.getElementById('stepPill').textContent === 'confirm', null, { timeout: 10000 });
        const thread = await text(page, '#thread');
        truthy(!/Invite sent\./.test(thread), 'the transcript claims an invitation nobody created');
        has(thread, 'Done with teammates for now.');
      });
      await test('and the summary does not tick Teammates on the strength of it', async () => {
        const rows = await page.$$eval('.onb-sum-row', (ns) => ns.map((n) => n.textContent));
        const team = rows.find((x) => x.includes('Teammates'));
        truthy(!team.includes('\u2713'), team);
      });
      await page.close();
    }
    {
      /* The workspace is switched -- in ANOTHER TAB -- after this page has
         booted. company-picker's RPC changes the active workspace for the
         whole account, not for the tab that clicked it, so the next thing this
         page writes would be a write judged against a workspace the owner is
         no longer in. RLS would refuse it, which is correct and also a
         baffling failure to read; the page has to stop instead. */
      const page = await open('/v2/onboarding.html', tables(), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('the session row is always read by workspace AND by the caller', async () => {
        const reads = await page.evaluate(() => window.__QUERIES__
          .filter((x) => x.table === 'onboarding_sessions' && x._op === 'select'));
        truthy(reads.length > 0, 'the session was never read');
        for (const q of reads) {
          const cols = q.filters.filter((f) => f.op === 'eq').map((f) => f.col);
          truthy(cols.includes('company_entity_id') && cols.includes('user_id'), JSON.stringify(cols));
        }
      });
      await test('a workspace switched in another tab stops the conversation rather than writing', async () => {
        await page.evaluate(() => {
          window.__FIXTURE_SERVER_COMPANY__ = { id: 'another-company', title: 'Someone Else' };
          window.__WRITES_BEFORE__ = window.__QUERIES__
            .filter((x) => x.table === 'onboarding_sessions' && x._op === 'update').length;
        });
        await page.$$eval('#chips button', (ns) => { if (ns[0]) ns[0].click(); });
        await page.waitForFunction(() => {
          const st = document.getElementById('status');
          return st && !st.hidden && /changed in another tab/.test(st.textContent);
        }, null, { timeout: 10000 });
        has(await text(page, '#status'), 'changed in another tab');
        const after = await page.evaluate(() => window.__QUERIES__
          .filter((x) => x.table === 'onboarding_sessions' && x._op === 'update').length);
        eq(after, await page.evaluate(() => window.__WRITES_BEFORE__));
      });
      await page.close();
    }

    // ── the invite is never sent without a confirmation ───────────────────
    console.log('\n── no invitation without an explicit confirmation ──');
    {
      const page = await open('/v2/onboarding.html', tables({
        onboarding_sessions: [{ id: 'sess-1', company_entity_id: CO, user_id: 'test-user', status: 'active', step: 'team', answers: {}, first_dashboard_id: null }],
      }), { ready: READY, rpc: rpcs() });
      await persistSessions(page);
      await test('typing an address and pressing Review sends nothing', async () => {
        await page.$eval('#panel input[type=email]', (n) => { n.value = 'new@example.com'; });
        await page.$$eval('#panel button', (ns) => { const b = ns.find((x) => /Review this invitation/.test(x.textContent)); if (b) b.click(); });
        await page.waitForTimeout(250);
        const calls = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'rpc:create_org_invite'));
        eq(calls.length, 0);
      });
      await test('the confirmation names the recipient AND the role', async () => {
        const body = await text(page, '#panel');
        has(body, 'new@example.com');
        has(body, 'as Member');
      });
      await test('confirming creates the invitation and emails nothing', async () => {
        await page.$$eval('#panel button', (ns) => { const b = ns.find((x) => /Confirm and create/.test(x.textContent)); if (b) b.click(); });
        await page.waitForTimeout(400);
        const calls = await page.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'rpc:create_org_invite'));
        eq(calls.length, 1);
        eq(calls[0].args.p_email, 'new@example.com');
        const sends = await page.evaluate(() => window.__INVOKES__ || []);
        eq(sends.length, 0);
      });
      await test('emailing it is a second, separate press', async () => {
        await page.$$eval('#panel button', (ns) => { const b = ns.find((x) => x.textContent === 'Email it'); if (b) b.click(); });
        await page.waitForTimeout(400);
        const sends = await page.evaluate(() => (window.__INVOKES__ || []).map((x) => x.name));
        truthy(sends.includes('org-invite-send'), sends.join(','));
      });
      await page.close();
    }

    // ── the pilot's migration is not applied ──────────────────────────────
    // ── the door on the Setup page ─────────────────────────────────────────
    /* Setup is the admin STATUS view and stays exactly that: the pilot adds a
       door to it and removes nothing. It is also a page every workspace loads,
       so the gate there has to fail closed for the same reasons it does on the
       conversation itself. */
    console.log('\n── the door on the Setup page ──');
    {
      const SETUP_READY = () => {
        const p = document.getElementById('progressPill');
        return p && p.textContent && p.textContent !== '—';
      };
      const page = await open('/v2/setup-checklist.html', tables({ shopify_connections: [STORE] }),
        { ready: SETUP_READY, rpc: rpcs() });
      await test('an opted-in owner is offered guided setup from Setup', async () => {
        eq(await page.$eval('#guidedCard', (n) => n.hidden), false);
        eq(await page.$eval('#guidedLink', (n) => n.getAttribute('href')), '/v2/onboarding.html');
      });
      await test('and Setup still shows its own status, unchanged', async () => {
        const steps = await page.$$eval('.sc-step', (ns) => ns.length);
        truthy(steps >= 5, 'the checklist lost steps: ' + steps);
      });
      await page.close();
    }
    {
      const SETUP_READY = () => {
        const p = document.getElementById('progressPill');
        return p && p.textContent && p.textContent !== '—';
      };
      const page = await open('/v2/setup-checklist.html',
        tables({ entities: [{ id: CO, title: 'Pilot Workspace', meta: {} }] }),
        { ready: SETUP_READY, rpc: rpcs() });
      await test('a workspace that is not in the pilot sees no door', async () => {
        eq(await page.$eval('#guidedCard', (n) => n.hidden), true);
      });
      await page.close();
    }

    console.log('\n── storage it cannot read is not a finished setup ──');
    {
      const page = await open('/v2/onboarding.html', tables(), {
        ready: () => {
          const st = document.getElementById('status');
          const g = document.getElementById('gateCard');
          return (st && !st.hidden) || (g && !g.hidden);
        },
        rpc: rpcs(),
        broken: ['onboarding_sessions'],
      });
      await test('unreadable setup storage does not open the conversation, and says so', async () => {
        eq(await page.evaluate(() => { const w = document.getElementById('wrap'); return !w || w.hidden; }), true);
        const said = (await text(page, '#status')) + (await text(page, '#gateBody'));
        truthy(/could not|not installed/i.test(said), said);
      });
      await test('and it writes nothing on the way to that conclusion', async () => {
        const writes = await page.evaluate(() => window.__QUERIES__
          .filter((x) => x._op === 'update' || x._op === 'insert' || String(x.table).startsWith('rpc:onboarding')));
        eq(writes.length, 0);
      });
      await page.close();
    }
  } finally {
    await close();
  }

  console.log('');
  process.exit(r.summary().fail ? 1 : 0);
})();
