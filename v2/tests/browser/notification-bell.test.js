'use strict';
// The notification bell as it is actually drawn: a real v2 page, the real
// chrome, only the feed faked.
//
// The bell runs on EVERY page in the product, so the two things that matter
// most are what the badge counts and what happens when the feed is not there:
//
//   * the badge counts MY unread items only -- a company had 184 open payment
//     requests with nobody assigned when this was built, so a badge that
//     counted the department's queue would read "99+" forever and be ignored;
//   * the two scopes are separate -- an item targeted at a person never also
//     shows in the department list;
//   * a feed that errors (table not applied yet, policy denied, offline)
//     leaves the chrome exactly as it was: no badge, no broken page;
//   * mark-all-read clears the badge;
//   * the panel fits a phone, in both themes.
//
// Mutations (each must fail at least one assertion):
//   BELL_UI_MUTATION=countall    the badge adds the department's count
//   BELL_UI_MUTATION=failclosed  a feed error is allowed to throw
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');
const { tables } = require('../lib/payments-fixtures');

const MUTATIONS = {
  countall: [
    "      const mine = Number(bellState.counts.mine) || 0;",
    "      const mine = (Number(bellState.counts.mine) || 0) + (Number(bellState.counts.department) || 0);",
  ],
  failclosed: [
    "      const { data, error } = await q;\n      if (error) throw error;\n      panel.innerHTML = renderBellPanel(renderBellRows(data || [], bellState.scope));\n    } catch (e) {\n      bellState.broken = true;\n      panel.innerHTML = renderBellPanel('<div class=\"silo-bell-empty\">Notifications are unavailable here.</div>');",
    "      const { data, error } = await q;\n      if (error) throw error;\n      panel.innerHTML = renderBellPanel(renderBellRows(data || [], bellState.scope));\n    } catch (e) {\n      bellState.broken = true;\n      throw e;",
  ],
};
const MUT = process.env.BELL_UI_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);

const transform = (rel, source) => {
  if (!MUT || !rel.endsWith('/silo-chrome.js')) return source;
  const [from, to] = MUTATIONS[MUT];
  assert.ok(source.includes(from), `mutation ${MUT}: pattern missing`);
  return source.split(from).join(to);
};

const ago = (mins) => new Date(Date.now() - mins * 60000).toISOString();

const feed = [
  { id: 'n1', kind: 'comp_request.submitted', title: 'A compensation request was submitted for review',
    url: '/v2/comp-requests.html?request=c1', severity: 'info', created_at: ago(120), is_read: false, is_mine: true },
  { id: 'n2', kind: 'payment_request.assigned', title: 'Air Tiger Express · $10,309.80 was assigned to you',
    url: '/v2/request_manager.html?request=p1', severity: 'info', created_at: ago(240), is_read: false, is_mine: true },
  { id: 'n3', kind: 'on_deck.ready', title: 'On Deck draft ready to review: Restock',
    url: '/v2/on-deck.html?proposal=o1', severity: 'info', created_at: ago(1500), is_read: false, is_mine: true },
  { id: 'n4', kind: 'payment_request.new', title: 'MTAR LLC · $1,879.43 needs review',
    url: '/v2/request_manager.html?request=p2', severity: 'info', created_at: ago(90), is_read: false, is_mine: false },
  { id: 'n5', kind: 'on_deck.failed', title: 'On Deck draft could not be prepared: Ads',
    url: '/v2/on-deck.html?proposal=o2', severity: 'warn', created_at: ago(300), is_read: true, is_mine: false },
];

// Fixtures reach the page as SOURCE TEXT, so these must be closure-free.
const rpc = {
  silo_notification_counts: function () {
    return window.__BELL_MARKED__
      ? [{ mine: 0, department: 0, department_label: 'finance' }]
      : [{ mine: 3, department: 12, department_label: 'finance' }];
  },
  silo_notifications_mark_read: function () { window.__BELL_MARKED__ = true; return 3; },
};

const withFeed = () => Object.assign(tables(), { silo_notifications_v: feed });

(async () => {
  const suite = await startSuite({ transform });
  let passed = 0;
  async function check(name, fn) { await fn(); passed++; console.log('PASS ' + name); }
  try {
    const page = await suite.open('/v2/tasks.html', withFeed(), {
      rpc,
      ready: () => {
        const c = document.querySelector('[data-silo-bell-count]');
        return !!c && !c.hidden;
      },
    });

    await check('the badge counts only what is waiting on ME', async () => {
      const badge = page.locator('[data-silo-bell-count]');
      assert.equal(await badge.isVisible(), true);
      assert.equal((await badge.textContent()).trim(), '3',
        'the department queue must not inflate the badge');
    });

    await check('the panel opens with two scopes, the second named after the department', async () => {
      assert.equal(await page.locator('[data-silo-bell-panel]').isVisible(), false);
      await page.click('[data-silo-action="bell"]');
      await page.locator('.silo-bell-row').first().waitFor({ state: 'visible' });
      const tabs = page.locator('.silo-bell-tab');
      assert.equal(await tabs.count(), 2);
      assert.match(await tabs.nth(0).innerText(), /My items\s+3/);
      assert.match(await tabs.nth(1).innerText(), /Finance\s+12/,
        'the department tab is labelled from the reader, not hardcoded');
      assert.equal(await tabs.nth(0).getAttribute('aria-selected'), 'true');
    });

    await check('My items shows only my rows, and each links to the item', async () => {
      const rows = page.locator('.silo-bell-row');
      assert.equal(await rows.count(), 3);
      assert.match(await rows.nth(0).innerText(), /compensation request/);
      assert.equal(await rows.nth(1).getAttribute('href'), '/v2/request_manager.html?request=p1');
      assert.equal(await page.locator('.silo-bell-row:has-text("MTAR LLC")').count(), 0,
        'a department item must not appear under My items');
      // The tag is derived from the kind, not stored prose.
      assert.match(await rows.nth(1).innerText(), /PAYMENT REQUEST/i);
    });

    await check('the department scope shows what nobody has picked up', async () => {
      await page.click('.silo-bell-tab[data-scope="department"]');
      await page.locator('.silo-bell-row:has-text("MTAR LLC")').waitFor({ state: 'visible' });
      const rows = page.locator('.silo-bell-row');
      assert.equal(await rows.count(), 2);
      assert.equal(await page.locator('.silo-bell-row:has-text("compensation request")').count(), 0,
        'a targeted item must not also sit in the department list');
      // Read rows are still listed, just not marked unread.
      assert.equal(await page.locator('.silo-bell-row--unread').count(), 1);
    });

    await check('the panel survives a phone and both themes with no page overflow', async () => {
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
          assert.equal(await page.locator('[data-silo-bell-panel]').isVisible(), true, `${theme} ${width}`);
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            true, `horizontal overflow at ${width} (${theme})`);
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
    });

    await check('mark all read clears the badge', async () => {
      await page.click('[data-silo-action="bell-read-all"]');
      await page.waitForFunction(() => document.querySelector('[data-silo-bell-count]').hidden);
      const called = await page.evaluate(() =>
        window.__QUERIES__.filter((q) => q.table === 'rpc:silo_notifications_mark_read').length);
      assert.ok(called >= 1, 'it goes through the RPC, not a direct write');
    });

    await check('Escape closes the panel', async () => {
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('[data-silo-bell-panel]').isVisible(), false);
    });

    // ── The feed is not there ───────────────────────────────────────────────
    const broken = await suite.open('/v2/tasks.html', withFeed(), {
      rpc: { silo_notification_counts: function () { throw new Error('relation does not exist'); } },
      broken: ['silo_notifications_v'],
      ready: () => !!document.querySelector('[data-silo-action="bell"]'),
    });
    await check('a feed that is not there leaves the chrome exactly as it was', async () => {
      assert.equal(await broken.locator('[data-silo-bell-count]').isVisible(), false,
        'no badge when there is nothing to count');
      await broken.click('[data-silo-action="bell"]');
      await broken.locator('.silo-bell-empty').waitFor({ state: 'visible' });
      assert.match(await broken.locator('.silo-bell-empty').innerText(), /unavailable/i);
      // The rest of the chrome still works.
      assert.equal(await broken.locator('.silo-utility').isVisible(), true);
      assert.equal(await broken.locator('.silo-sb-nav, #siloSbNav').first().isVisible(), true);
    });

    // ── The count works but the feed read does not ──────────────────────────
    // A different failure from the one above: the person HAS a badge, so they
    // will open the panel, and the read behind it is what fails.
    const halfBroken = await suite.open('/v2/tasks.html', withFeed(), {
      rpc,
      broken: ['silo_notifications_v'],
      ready: () => {
        const c = document.querySelector('[data-silo-bell-count]');
        return !!c && !c.hidden;
      },
    });
    await check('a feed read that fails says so instead of spinning', async () => {
      await halfBroken.click('[data-silo-action="bell"]');
      await halfBroken.locator('.silo-bell-empty').waitFor({ state: 'visible' });
      assert.match(await halfBroken.locator('.silo-bell-empty').innerText(), /unavailable/i,
        'a failed read must resolve to a message, not leave "Loading" on screen');
      assert.equal(await halfBroken.locator('.silo-bell-tab').count(), 2,
        'the panel is still a panel');
    });

    console.log(`notification-bell: ${passed} checks passed`);
  } finally {
    await suite.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
