/* The ad-platform cards on the real Integrations page.
 *
 * Why this suite exists: every ad platform's rows live in ONE table,
 * ad_platform_connections, but the page now draws them as cards grouped by
 * where the connection comes from -- Google (Ads, GA4, Search Console, one
 * sign-in each), Meta (a System User token), TikTok (its own sign-in) --
 * because that is what an admin comes here to do. One row set drawn into
 * several cards is the hazard that creates: a connection drawn twice is
 * editable in two places and either copy can overwrite the other, and a
 * connection whose platform belongs to no card would simply vanish from
 * this page while still syncing every night.
 *
 * It also guards the two states that are invisible unless the page says so:
 * a connection with no account chosen syncs nothing, and Search Console has
 * no "Sync now" because one run fills three tables and rebuilds a rollup.
 *
 * Mutations (each must fail at least one assertion):
 *   AD_CARDS_MUTATION=no-cards      loadAdConnections stops drawing the cards
 *   AD_CARDS_MUTATION=cross-card    every card draws every platform's rows
 *   AD_CARDS_MUTATION=other-hidden  the catch-all card stays hidden with rows in it
 *   AD_CARDS_MUTATION=other-empty   an unknown platform's rows go to no card at all
 *   AD_CARDS_MUTATION=no-source     the Google card stops naming which source each row is
 *   AD_CARDS_MUTATION=silent-choice the "nothing syncs until you choose" prompt disappears
 *   AD_CARDS_MUTATION=no-sync-now   TikTok loses Sync now (back to waiting for the nightly)
 *   AD_CARDS_MUTATION=sc-sync-now   Search Console is offered a Sync now it cannot finish
 *   AD_CARDS_MUTATION=no-organic    the Meta card loses its Page / Instagram fields
 *   AD_CARDS_MUTATION=no-failline   a failed nightly sync goes back to showing nothing
 *   AD_CARDS_MUTATION=no-retry      the failure is shown with no way to run the sync again
 *   AD_CARDS_MUTATION=retry-blocked a failure only the client can fix is offered a retry anyway
 *   AD_CARDS_MUTATION=no-error-text the line says a sync failed but not what the provider said
 *   AD_CARDS_MUTATION=no-reload     a retry that succeeds leaves the failure on screen
 *   AD_CARDS_MUTATION=no-fallback   one unreadable column empties the whole page again
 *   AD_CARDS_MUTATION=degraded-edit an unread account looks unset and can be overwritten
 *   AD_CARDS_MUTATION=probe-ignored  the Amazon card appears on a deployment with no LwA client
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const assert = require('node:assert/strict');
const R = createReporter('integrations-ad-platform-cards');

const MUTATIONS = {
  'no-cards': [['      renderPlatformCards(data || []);', '      void 0;']],
  'cross-card': [['        const mine = rows.filter((row) => platforms.includes(row.platform));', '        const mine = rows.slice();']],
  'other-hidden': [['        card.hidden = !other.length;', '        card.hidden = true;']],
  'other-empty': [['      const other = rows.filter((row) => !CARDED_PLATFORMS.includes(row.platform));', '      const other = [];']],
  'no-source': [['        const withPlatform = platforms.length > 1;', '        const withPlatform = false;']],
  'silent-choice': [['      const needsChoice = !acctVal && CHOOSE_PROMPT[row.platform]', '      const needsChoice = false']],
  'no-sync-now': [[
    "    const SYNC_NOW_PLATFORMS = ['google_ads', 'ga4', 'meta_ads', 'tiktok_ads', 'snapchat_ads'];",
    "    const SYNC_NOW_PLATFORMS = ['google_ads', 'ga4', 'meta_ads', 'snapchat_ads'];",
  ]],
  'sc-sync-now': [[
    "    const SYNC_NOW_PLATFORMS = ['google_ads', 'ga4', 'meta_ads', 'tiktok_ads', 'snapchat_ads'];",
    "    const SYNC_NOW_PLATFORMS = ['google_ads', 'ga4', 'meta_ads', 'tiktok_ads', 'snapchat_ads', 'search_console'];",
  ]],
  'no-failline': [['      const syncFailed = lastSync && lastSync.ok === false;', '      const syncFailed = false;']],
  'no-retry': [['      const canRetrySync = SYNC_NOW_PLATFORMS.includes(row.platform) && !clientBlock;', '      const canRetrySync = false;']],
  'retry-blocked': [['      const canRetrySync = SYNC_NOW_PLATFORMS.includes(row.platform) && !clientBlock;', '      const canRetrySync = SYNC_NOW_PLATFORMS.includes(row.platform);']],
  'no-error-text': [["${escHtml(lastSync.error || 'No reason recorded.')}", '']],
  'no-reload': [['      await loadAdConnections();\n    }\n\n    // A failed test says what to DO', '    }\n\n    // A failed test says what to DO']],
  // Removing the fallback read is the outage itself: one ungranted column
  // and every card disappears.
  'no-fallback': [['        const degraded = await read(AD_CORE_COLUMNS);', '        const degraded = { error };']],
  'degraded-edit': [['        _adAccountsUnread = true;', '        _adAccountsUnread = false;']],
  'no-organic': [["      const organicGrp = row.platform !== 'meta_ads' ? '' : _adAccountsUnread ? `", "      const organicGrp = true ? '' : false ? `"]],
  // The drill-in is only a simplification while it is CLOSED on arrival. A
  // panel that renders open puts Remove and Replace token back under a stray
  // click and undoes the whole change, silently.
  // Amazon Ads is launched, so CONFIGURATION is the only gate left on its
  // card. Revealing it on a deployment with no LwA client registered offers a
  // Connect button whose only possible outcome is a raw "Failed to fetch".
  'probe-ignored': [['      if (configured) section.hidden = false;', '      section.hidden = false;']],
  // Snapchat Ads LAUNCHED 2026-12-15, so like Amazon it has CONFIGURATION
  // left and nothing else. snap-probe-ignored offers a Connect button on a
  // deployment with no OAuth app at all.
  'snap-probe-ignored': [['      if (configured) { section.hidden = false; }', '      section.hidden = false;']],
  // Putting it back in the list is the launch undone: every workspace that
  // has not opted in loses the card it can now use.
  'snap-unlaunched': [['    const UNLAUNCHED_PLATFORMS = [];', "    const UNLAUNCHED_PLATFORMS = ['snapchat_ads'];"]],
  // The list is empty, so nothing a customer sees today depends on
  // platformLaunched -- and that is exactly how a gate rots unnoticed before
  // the next connector needs it. This mutation guts it; the static check
  // below is what notices.
  'zero-is-success': [['          const n = Number(data.kpi_rows_upserted || 0);\n          if (n > 0) {',
                      '          const n = Number(data.kpi_rows_upserted || 0);\n          if (true) {']],
  'launch-gate-dead': [['      if (!UNLAUNCHED_PLATFORMS.includes(platform)) return true;\n      const beta = co?.meta?.beta_integrations;\n      return Array.isArray(beta) && beta.includes(platform);',
                        '      return true;']],
  // A partial import that renders nothing is the whole fault: real spend with
  // silently-zeroed purchases, and the only record a log line.
  'no-warnline': [['      const syncWarning = lastSync && lastSync.ok !== false ? (lastSync.warning || null) : null;',
                   '      const syncWarning = null;']],
  // The heading that understates a run which brought nothing back.
  'zero-head': [["      const syncWarnHead = /^no daily rows were returned/.test(syncWarning || '')\n        ? 'Last sync imported nothing.'\n        : 'Last sync imported less than everything.';",
                 "      const syncWarnHead = 'Last sync imported less than everything.';"]],
  'detail-open': [['      const detailRow = `<tr class="int-detail" id="conn-detail-${row.id}" hidden>',
                   '      const detailRow = `<tr class="int-detail" id="conn-detail-${row.id}">']],
};
const MUT = process.env.AD_CARDS_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);

// EVERY pattern is checked on EVERY run, not just the one being applied.
//
// A mutation whose pattern has drifted out of the page still exits non-zero
// -- on the setup assertion, before anything is exercised -- and the CI loop
// reads any non-zero exit as "the guard is tested". So a stale pattern leaves
// a guard silently unguarded while the step stays green. Checking all of them
// here moves that failure into the ORDINARY run, which is the one CI reads
// for its own sake. (Found by review cycle 2 of #1224, in the sibling
// handler suite, where two patterns had drifted.)
{
  const page = require('node:fs').readFileSync(
    require('node:path').join(require('../lib/harness').REPO_ROOT, 'v2/integrations.html'), 'utf8');
  for (const [name, pairs] of Object.entries(MUTATIONS)) {
    for (const [from] of pairs) {
      assert.ok(page.includes(from),
        `mutation ${name} no longer matches v2/integrations.html: fix its pattern, or the guard it tests is untested`);
    }
  }
}

const transform = (rel, source) => {
  if (!MUT || !rel.endsWith('/integrations.html')) return source;
  for (const [from, to] of MUTATIONS[MUT]) {
    assert.ok(source.includes(from), `mutation ${MUT}: pattern missing`);
    source = source.split(from).join(to);
  }
  return source;
};

// THE SAME CHECK, BUT ON THE SOURCE THE BROWSER IS SERVED.
//
// Read from disk it could never see a mutation, because transform() above is
// what the harness applies on the way out -- so launch-gate-dead would have
// passed and the guard would have been decoration.
{
  const served = transform('/integrations.html',
    require('node:fs').readFileSync(
      require('node:path').join(require('../lib/harness').REPO_ROOT, 'v2/integrations.html'), 'utf8'));
  // THE LAUNCH GATE IS NOW LOAD-BEARING FOR NOBODY, WHICH IS THE DANGER.
  //
  // Amazon left UNLAUNCHED_PLATFORMS on 2026-12-03 and Snapchat on
  // 2026-12-15, so the list is empty and no card a customer sees depends on
  // platformLaunched. A gate nothing exercises is a gate that quietly stops
  // working -- and the next connector is built behind it, with its own
  // client-id secret set in order to TEST the flow, which is precisely the
  // moment a dead gate shows a half-finished card to all 18 workspaces.
  //
  // So the mechanism is checked as source: the list exists, and the function
  // still asks it and still reads the company's own opt-in. The
  // launch-gate-dead mutation is what proves this check bites.
  assert.match(served, /const UNLAUNCHED_PLATFORMS = \[/,
    'UNLAUNCHED_PLATFORMS is gone: the next connector has no way to stay hidden while it is built');
  assert.match(served, /UNLAUNCHED_PLATFORMS\.includes\(platform\)/,
    'platformLaunched no longer consults UNLAUNCHED_PLATFORMS, so listing a platform there would do nothing');
  // The EXPRESSION, not the word: `beta_integrations` also appears in this
  // file's prose, so a bare match could not fail while a comment about it
  // stands.
  assert.match(served, /co\?\.meta\?\.beta_integrations/,
    'platformLaunched no longer reads the company\'s own opt-in, so a gated platform could never be tested by one workspace');
  for (const probe of ['amazon_ads', 'snapchat_ads']) {
    assert.ok(served.includes(`if (!platformLaunched('${probe}', _co)) return;`),
      `the ${probe} probe no longer asks the launch gate, so putting it back in the list would not hide it`);
  }
}

// card id -> the platforms it holds, mirroring CARD_PLATFORMS on the page.
const CARDS = { google: ['google_ads', 'ga4', 'search_console'], meta_ads: ['meta_ads'], tiktok_ads: ['tiktok_ads'] };
const PLATFORMS = Object.values(CARDS).flat();
const CARD_OF = Object.fromEntries(Object.entries(CARDS).flatMap(([c, ps]) => ps.map((p) => [p, c])));

(async () => {
  const suite = await startSuite({ transform });
  try {
    const co = 'test-company';
    const adRow = (over) => ({
      company_entity_id: co, is_active: true, sync_enabled: false, display_name: 'Ads',
      last_tested_at: null, last_test_success: null, last_test_error: null,
      google_customer_id: null, meta_ad_account_id: null, tiktok_advertiser_id: null,
      ga4_property_id: null, search_console_site_url: null,
      amazon_profile_id: null, amazon_region: null,
      snapchat_ad_account_id: null, snapchat_timezone: null,
      facebook_page_id: null, instagram_business_account_id: null, meta: null, ...over,
    });
    // One connection per platform, each with a name no other row shares, so
    // a row drawn on the wrong card is caught by the name alone.
    const tables = {
      ad_platform_connections: [
        adRow({ id: 'g1', platform: 'google_ads', display_name: 'Google Ads Acct', google_customer_id: '123-456-7890', sync_enabled: true }),
        adRow({ id: 'a1', platform: 'ga4', display_name: 'GA4 Property', ga4_property_id: '123456789' }),
        adRow({ id: 's1', platform: 'search_console', display_name: 'SC Property', search_console_site_url: 'sc-domain:example.com' }),
        adRow({ id: 'm1', platform: 'meta_ads', display_name: 'Meta Acct', meta_ad_account_id: 'act_1' }),
        // Connected, advertiser not chosen yet: the state that syncs nothing.
        adRow({ id: 't1', platform: 'tiktok_ads', display_name: 'Acme Supply Co' }),
      ],
    };
    const ready = () => !!document.querySelector('#tiktok_ads-connections-list tr');
    const htmlOf = (c) => document.querySelector(`#${c}-connections-list`)?.innerHTML || '';

    const page = await suite.open('/v2/integrations.html', tables, { ready, rpc: { is_admin_user: true } });
    await page.waitForFunction(
      () => (document.querySelector('#google-connections-list')?.innerHTML || '').includes('Google Ads Acct'),
      null, { timeout: 8000 },
    ).catch(() => {});

    // ── Each connection on exactly one card. Display names live in an
    // input's value, so the markup is what carries them.
    const NAME = {
      google_ads: 'Google Ads Acct', ga4: 'GA4 Property', search_console: 'SC Property',
      meta_ads: 'Meta Acct', tiktok_ads: 'Acme Supply Co',
    };
    for (const [platform, name] of Object.entries(NAME)) {
      for (const card of Object.keys(CARDS)) {
        const html = await page.evaluate(htmlOf, card);
        if (card === CARD_OF[platform]) R.has(html, name, `${platform} is drawn on the ${card} card`);
        else R.not(html, name, `the ${card} card must not draw ${platform}'s connection`);
      }
    }
    R.eq(await page.evaluate(() => document.querySelectorAll('#google-connections-list tr[data-platform]').length), 3,
      'the three Google sources share one card');
    for (const card of ['meta_ads', 'tiktok_ads']) {
      R.eq(await page.evaluate((c) => document.querySelectorAll(`#${c}-connections-list tr[data-platform]`).length, card),
        1, `${card}: exactly one connection row`);
    }

    // A card holding three sources has to say which row is which, and in one
    // order whatever order they were connected in.
    R.eq(
      await page.evaluate(() => [...document.querySelectorAll('#google-connections-list tr[data-platform]')]
        .map((tr) => tr.dataset.platform)),
      ['google_ads', 'ga4', 'search_console'],
      'the Google card keeps its own order, not the order they were connected',
    );
    const googleText = await page.evaluate(() => document.querySelector('#google-connections-list')?.textContent || '');
    for (const label of ['Google Ads', 'GA4', 'Search Console']) {
      R.has(googleText, label, `the Google card names each row's source (${label})`);
    }
    R.not(await page.evaluate(() => document.querySelector('#tiktok_ads-connections-list')?.textContent || ''), 'TikTok Ads',
      'a card holding one source does not repeat it in every row');

    // ── The states the page has to say out loud.
    R.has(await page.evaluate(htmlOf, 'tiktok_ads'), 'nothing syncs until you do',
      'a connection with no account chosen says so: it syncs nothing');
    R.not(await page.evaluate(htmlOf, 'google'), 'nothing syncs until you do');

    // ── Per-platform actions, each on the row it belongs to.
    const rowHtml = (platform) => {
      const tr = document.querySelector(`tr[data-platform="${platform}"]`);
      if (!tr) return '';
      let html = tr.innerHTML;
      for (let n = tr.nextElementSibling; n && !n.dataset.platform; n = n.nextElementSibling) html += n.innerHTML;
      return html;
    };
    R.has(await page.evaluate(htmlOf, 'tiktok_ads'), 'syncAdConnection',
      'TikTok offers Sync now, so the first pull does not wait for the nightly');
    R.has(await page.evaluate(htmlOf, 'tiktok_ads'), 'openAccountPicker');
    R.not(await page.evaluate(rowHtml, 'search_console'), 'syncAdConnection',
      'Search Console has no Sync now: one run fills three tables and rebuilds a rollup');
    R.has(await page.evaluate(rowHtml, 'ga4'), 'syncAdConnection', 'GA4 does have one');
    R.has(await page.evaluate(rowHtml, 'google_ads'), 'reconnectAdConnection',
      'a Google sign-in can be renewed in place');
    R.has(await page.evaluate(rowHtml, 'search_console'), 'reconnectAdConnection');
    R.not(await page.evaluate(htmlOf, 'tiktok_ads'), 'reconnectAdConnection',
      'TikTok tokens do not expire: offering Reconnect would invite a pointless re-grant');
    R.has(await page.evaluate(htmlOf, 'meta_ads'), 'toggleMetaTokenForm',
      'Meta is a token, so it is replaced in place rather than re-added');
    R.has(await page.evaluate(htmlOf, 'meta_ads'), 'Instagram Business Account ID',
      'organic rides the same Meta token and needs its two IDs here');

    // ── A row says whether it is connected and syncing, and nothing else.
    // Everything a person does once lives behind Manage, CLOSED on arrival.
    for (const platform of PLATFORMS) {
      const id = await page.evaluate((pf) => document.querySelector(`tr[data-platform="${pf}"]`)
        ?.querySelector('[id^="conn-manage-"]')?.id || '', platform);
      R.eq(!!id, true, `${platform} offers Manage`);
      R.eq(await page.evaluate((pf) => {
        const tr = document.querySelector(`tr[data-platform="${pf}"]`);
        const panel = tr && tr.parentElement.querySelector(`#conn-detail-${tr.querySelector('[id^="conn-manage-"]').id.replace('conn-manage-', '')}`);
        return panel ? panel.hidden : null;
      }, platform), true, `${platform}'s settings panel starts closed`);
      R.not(await page.evaluate((pf) => document.querySelector(`tr[data-platform="${pf}"]`)?.innerHTML || '', platform),
        'removeAdConnection',
        `${platform} does not put Remove one stray click from a working connection`);
    }

    // ── Every platform can be connected, by anyone who can see the page.
    for (const id of ['btn-connect-google-ads', 'btn-connect-ga4', 'btn-connect-search-console', 'btn-connect-meta', 'btn-connect-tiktok']) {
      R.eq(await page.evaluate((i) => !!document.getElementById(i) && !document.getElementById(i).hidden, id),
        true, `${id} is offered`);
    }

    // ── Nothing unknown here, so the catch-all stays out of the way.
    R.eq(await page.evaluate(() => document.getElementById('other-platforms-card')?.hidden), true,
      'the catch-all card is hidden while every connection has a card of its own');
    await page.close();

    // ── A failed sync is the thing this page used to hide: the credential
    // still tests OK, the first import succeeded long ago, and the nightly
    // has been failing where only GitHub Actions can see it.
    const failing = {
      ad_platform_connections: [
        adRow({
          id: 'f1', platform: 'tiktok_ads', display_name: 'Acme Supply Co',
          tiktok_advertiser_id: '7012345678901234567', sync_enabled: true,
          last_tested_at: new Date().toISOString(), last_test_success: true,
          meta: { last_sync: { at: '2026-11-09T11:20:00Z', ok: false, error: 'TikTok said: rate limit exceeded' } },
        }),
      ],
    };
    const bad = await suite.open('/v2/integrations.html', failing, { ready, rpc: { is_admin_user: true } });
    const badCard = await bad.evaluate(htmlOf, 'tiktok_ads');
    R.has(badCard, 'Last sync failed', 'a failed sync is said on the card, not only in the Actions log');
    R.has(badCard, 'rate limit exceeded', "and what the provider actually said, or nobody can act on it");
    R.has(badCard, 'syncAdConnection', 'with a way to run it again right there');
    R.has(await bad.evaluate(() => document.querySelector('#tiktok_ads-connections-list')?.textContent || ''), 'Retry sync now');
    R.eq(await bad.evaluate(() => document.querySelectorAll('#tiktok_ads-connections-list tr[data-sync-failed]').length), 1);
    await bad.close();

    // Retry, and the server says it worked: the warning has to go NOW. This
    // is the one moment the admin is watching the card, and a line that
    // outlives the failure teaches them to ignore it.
    const retry = await suite.open('/v2/integrations.html', failing, { ready, rpc: { is_admin_user: true } });
    await retry.route('**/functions/v1/ad-platform-sync-run', async (route) => {
      // The server has just cleared the failure; the page must re-read it.
      await retry.evaluate(() => {
        window.__FIXTURE_TABLES__.ad_platform_connections[0].meta = { last_sync: { at: '2026-11-10T12:00:00Z', ok: true } };
      });
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, platform: 'tiktok_ads', kpi_rows_upserted: 12, window: { startDate: '2026-10-11', endDate: '2026-11-10' } }),
      });
    });
    await retry.locator('#tiktok_ads-connections-list button', { hasText: 'Retry sync now' }).click();
    await retry.waitForFunction(
      () => !(document.querySelector('#tiktok_ads-connections-list')?.textContent || '').includes('Last sync failed'),
      null, { timeout: 8000 },
    ).catch(() => {});
    R.not(await retry.evaluate(htmlOf, 'tiktok_ads'), 'Last sync failed',
      'a retry that works clears the warning without a page reload');
    await retry.close();

    /* A RUN THAT WROTE NOTHING MUST NOT READ AS A FINISHED IMPORT.
     *
     * The run succeeded -- it reached the vendor and was told nothing -- so
     * this is not the failure line. But "✓ synced: 0 daily rows ... They now
     * show on the Marketing pages" is a tick, a count of nothing and a promise
     * about pages with nothing on them, which is exactly how a broken import
     * passes for an account with no spend. It did, on live Snapchat data. */
    const zero = await suite.open('/v2/integrations.html', {
      ad_platform_connections: [
        adRow({
          id: 'z1', platform: 'tiktok_ads', display_name: 'Acme Supply Co',
          tiktok_advertiser_id: '7012345678901234567', sync_enabled: true,
        }),
      ],
    }, { ready, rpc: { is_admin_user: true } });
    await zero.route('**/functions/v1/ad-platform-sync-run', async (route) => {
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, platform: 'tiktok_ads', kpi_rows_upserted: 0, window: { startDate: '2026-10-11', endDate: '2026-11-10' } }),
      });
    });
    // Sync now sits inside the row's Manage panel, which starts hidden.
    await zero.locator('#tiktok_ads-connections-list button', { hasText: 'Manage' }).first().click();
    await zero.locator('#conn-detail-z1 button', { hasText: 'Sync now' }).click();
    await zero.waitForFunction(
      () => (document.getElementById('status')?.textContent || '').includes('no daily rows'),
      null, { timeout: 8000 },
    ).catch(() => {});
    const zeroStatus = await zero.evaluate(() => document.getElementById('status')?.textContent || '');
    const zeroClass = await zero.evaluate(() => document.getElementById('status')?.className || '');
    R.has(zeroStatus, 'no daily rows', 'a zero-row run says it brought nothing back');
    R.has(zeroStatus, 'nothing changed on the Marketing pages');
    R.not(zeroStatus, '✓', 'nothing was imported, so there is no tick');
    R.not(zeroStatus, 'They now show on the Marketing pages',
      'a run that wrote nothing must not promise rows on a page');
    R.eq(zeroClass.includes('bcn-status--pos'), false, 'and it is not drawn as a success');
    R.eq(zeroClass.includes('bcn-status--warn'), true,
      'it is drawn as a caution, which is the variant beacon.css now has a rule for');
    // And the variant has to be STYLED, not just named: `warn` had no rule at
    // all, so thirteen files' cautions rendered as the bare bar. Computed, not
    // grepped, because only the browser says whether the rule reached it.
    const warnPainted = await zero.evaluate(() => {
      const el = document.getElementById('status');
      const cs = getComputedStyle(el);
      const bg = cs.backgroundColor;
      return { bg, transparent: bg === 'transparent' || /rgba\(0,\s*0,\s*0,\s*0\)/.test(bg) };
    });
    R.eq(warnPainted.transparent, false,
      `bcn-status--warn has no rule, so a caution renders as the bare bar (background ${warnPainted.bg})`);
    await zero.close();

    // A failure the client owns: retrying cannot fix it, so it is not offered.
    const blocked = {
      ad_platform_connections: [
        adRow({
          id: 'b1', platform: 'tiktok_ads', display_name: 'Acme Supply Co',
          tiktok_advertiser_id: '7012345678901234567', sync_enabled: true,
          meta: { last_sync: { at: '2026-11-09T11:20:00Z', ok: false, error: 'access revoked',
            client_block: 'TikTok access was revoked -- reconnect' } },
        }),
      ],
    };
    const blk = await suite.open('/v2/integrations.html', blocked, { ready, rpc: { is_admin_user: true } });
    const blkCard = await blk.evaluate(htmlOf, 'tiktok_ads');
    R.has(blkCard, 'Last sync failed');
    R.has(blkCard, 'revoked');
    R.not(blkCard, 'Retry sync now', 'a retry that can only fail again is not offered');
    await blk.close();

    // Healed: nothing shown. A line that outlives the failure is worse than none.
    const healed = {
      ad_platform_connections: [
        adRow({
          id: 'h1', platform: 'tiktok_ads', display_name: 'Acme Supply Co',
          tiktok_advertiser_id: '7012345678901234567', sync_enabled: true,
          meta: { last_sync: { at: '2026-11-10T11:20:00Z', ok: true } },
        }),
      ],
    };
    const good = await suite.open('/v2/integrations.html', healed, { ready, rpc: { is_admin_user: true } });
    R.not(await good.evaluate(htmlOf, 'tiktok_ads'), 'Last sync failed');
    await good.close();

    // ── A platform added to the table before its card exists must still be
    // visible: it is syncing every night either way.
    const unknown = {
      ad_platform_connections: [adRow({ id: 'x1', platform: 'pinterest_ads', display_name: 'Pinterest Acct' })],
    };
    const odd = await suite.open('/v2/integrations.html', unknown, {
      ready: () => !!document.querySelector('#other-connections-list tr'), rpc: { is_admin_user: true },
    });
    R.eq(await odd.evaluate(() => document.getElementById('other-platforms-card')?.hidden), false,
      'a connection with no card of its own must never be invisible');
    R.has(await odd.evaluate(() => document.querySelector('#other-connections-list')?.innerHTML || ''), 'Pinterest Acct');
    R.has(await odd.evaluate(() => document.querySelector('#other-connections-list')?.textContent || ''), 'pinterest_ads',
      'the catch-all names the platform, which is the one thing its rows do not share');
    for (const card of Object.keys(CARDS)) {
      R.has(await odd.evaluate(htmlOf, card), 'Not connected', `${card}: an empty card invites a connection`);
    }
    await odd.close();

    // ── Chosen and syncing: the prompt is gone and the stored state shows.
    const chosen = {
      ad_platform_connections: [
        adRow({
          id: 't1', platform: 'tiktok_ads', display_name: 'Acme Supply Co',
          tiktok_advertiser_id: '7012345678901234567', sync_enabled: true,
          last_tested_at: new Date().toISOString(), last_test_success: true,
        }),
      ],
    };
    const live = await suite.open('/v2/integrations.html', chosen, { ready, rpc: { is_admin_user: true } });
    R.has(await live.evaluate(htmlOf, 'tiktok_ads'), '7012345678901234567');
    R.not(await live.evaluate(() => document.querySelector('#tiktok_ads-connections-list')?.textContent || ''), 'nothing syncs until you do');
    R.eq(
      await live.evaluate(() => document.querySelector('#tiktok_ads-connections-list input[type="checkbox"]')?.checked),
      true,
      'the nightly toggle reads its stored state',
    );
    await live.close();

    // ── Amazon Ads is LAUNCHED: configuration is the only gate left ───────
    // The launch gate (UNLAUNCHED_PLATFORMS) is empty since 2026-12-03, so a
    // workspace no longer needs entities.meta.beta_integrations to see the
    // card. The configuration probe still decides: a deployment with no LwA
    // client registered must not offer a button that can only fail.
    const amazonConfigured = { 'amazon-oauth-start': { status: 200, body: { configured: true } } };
    const amazonUnconfigured = { 'amazon-oauth-start': { status: 200, body: { configured: false } } };
    const noAmazon = { ad_platform_connections: [adRow({ id: 't1', platform: 'tiktok_ads', display_name: 'Acme Supply Co' })] };

    const launched = await suite.open('/v2/integrations.html', noAmazon, {
      ready, rpc: { is_admin_user: true }, edge: amazonConfigured,
      serverCompany: { id: 'test-company', meta: {} },
    });
    await launched.waitForFunction(
      () => document.getElementById('amazon-ads-card')?.hidden === false,
      null, { timeout: 8000 },
    ).catch(() => {});
    R.eq(
      await launched.evaluate(() => document.getElementById('amazon-ads-card')?.hidden),
      false,
      'a configured deployment shows Amazon Ads to a workspace with no opt-in flag',
    );
    await launched.close();

    const unconfigured = await suite.open('/v2/integrations.html', noAmazon, {
      ready, rpc: { is_admin_user: true }, edge: amazonUnconfigured,
      serverCompany: { id: 'test-company', meta: {} },
    });
    await unconfigured.waitForTimeout(600);
    R.eq(
      await unconfigured.evaluate(() => document.getElementById('amazon-ads-card')?.hidden),
      true,
      'a deployment with no Amazon OAuth client must NOT offer the card',
    );
    await unconfigured.close();

    // A connection that exists outranks both gates: a live connection must
    // never be invisible on the page that manages it.
    const connected = {
      ad_platform_connections: [adRow({
        id: 'am1', platform: 'amazon_ads', display_name: 'Baseballism US',
        amazon_profile_id: '3819238412', amazon_region: 'NA', sync_enabled: true,
      })],
    };
    const live2 = await suite.open('/v2/integrations.html', connected, {
      ready: () => !!document.querySelector('#amazon_ads-connections-list tr'),
      rpc: { is_admin_user: true },
      serverCompany: { id: 'test-company', meta: {} },
    });
    R.eq(
      await live2.evaluate(() => document.getElementById('amazon-ads-card')?.hidden),
      false,
      'an existing connection reveals the card even without the opt-in',
    );
    R.has(await live2.evaluate(htmlOf, 'amazon_ads'), 'Baseballism US');
    await live2.close();

    // ── Snapchat Ads is LAUNCHED: configuration is the only gate left ────
    // It left UNLAUNCHED_PLATFORMS on 2026-12-15, so a workspace no longer
    // needs entities.meta.beta_integrations to see the card -- exactly the
    // shape Amazon has above. The configuration probe still decides: a
    // deployment with no Snap OAuth app must not offer a button that can only
    // fail.
    const snapConfigured = { 'snapchat-oauth-start': { status: 200, body: { configured: true } } };
    const noSnap = { ad_platform_connections: [adRow({ id: 't2', platform: 'tiktok_ads', display_name: 'Acme Supply Co' })] };

    const snapLaunched = await suite.open('/v2/integrations.html', noSnap, {
      ready, rpc: { is_admin_user: true }, edge: snapConfigured,
      serverCompany: { id: 'test-company', meta: {} },
    });
    await snapLaunched.waitForFunction(
      () => document.getElementById('snapchat-ads-card')?.hidden === false,
      null, { timeout: 8000 },
    ).catch(() => {});
    R.eq(
      await snapLaunched.evaluate(() => document.getElementById('snapchat-ads-card')?.hidden),
      false,
      'a configured deployment shows Snapchat Ads to a workspace with no opt-in flag',
    );
    await snapLaunched.close();

    // And an opt-in flag left over from the gated days changes nothing: the
    // card is shown either way, so no workspace is stranded by its own data.
    const snapStillOptedIn = await suite.open('/v2/integrations.html', noSnap, {
      ready, rpc: { is_admin_user: true }, edge: snapConfigured,
      serverCompany: { id: 'test-company', meta: { beta_integrations: ['snapchat_ads'] } },
    });
    await snapStillOptedIn.waitForFunction(
      () => document.getElementById('snapchat-ads-card')?.hidden === false,
      null, { timeout: 8000 },
    ).catch(() => {});
    R.eq(
      await snapStillOptedIn.evaluate(() => document.getElementById('snapchat-ads-card')?.hidden),
      false,
      'a workspace that opted in while it was gated still sees the Snapchat Ads card',
    );
    await snapStillOptedIn.close();

    const snapUnconfigured = await suite.open('/v2/integrations.html', noSnap, {
      ready, rpc: { is_admin_user: true },
      edge: { 'snapchat-oauth-start': { status: 200, body: { configured: false } } },
      serverCompany: { id: 'test-company', meta: {} },
    });
    await snapUnconfigured.waitForTimeout(600);
    R.eq(
      await snapUnconfigured.evaluate(() => document.getElementById('snapchat-ads-card')?.hidden),
      true,
      'a deployment with no Snapchat OAuth app must NOT offer the card',
    );
    await snapUnconfigured.close();

    // A connection that exists outranks BOTH gates, the same rule Amazon
    // follows above: a live connection must never be invisible on the page
    // that manages it.
    const snapLive = await suite.open('/v2/integrations.html', {
      ad_platform_connections: [adRow({
        id: 'sn1', platform: 'snapchat_ads', display_name: 'Acme Snap',
        snapchat_ad_account_id: 'aa-0001', snapchat_timezone: 'America/Los_Angeles', sync_enabled: true,
      })],
    }, {
      ready: () => !!document.querySelector('#snapchat_ads-connections-list tr'),
      rpc: { is_admin_user: true },
      serverCompany: { id: 'test-company', meta: {} },
    });
    R.eq(
      await snapLive.evaluate(() => document.getElementById('snapchat-ads-card')?.hidden),
      false,
      'an existing Snapchat connection reveals the card without any opt-in',
    );
    R.has(await snapLive.evaluate(htmlOf, 'snapchat_ads'), 'Acme Snap');
    await snapLive.close();

    // ── A run that succeeded but imported LESS than everything ───────────
    // marketing_kpis_daily.conversions is `not null default 0`, so a provider
    // that refused to report purchases is stored as a genuine zero and the
    // numbers cannot carry the distinction. The warning must be on screen, or
    // the only record is a log line nobody reads.
    const partial = await suite.open('/v2/integrations.html', {
      ad_platform_connections: [adRow({
        id: 'sn2', platform: 'snapchat_ads', display_name: 'Acme Snap',
        snapchat_ad_account_id: 'aa-0001', snapchat_timezone: 'America/Los_Angeles', sync_enabled: true,
        meta: {
          last_sync: {
            at: '2026-12-14T09:00:00Z', ok: true,
            warning: 'conversion metrics not available for this ad account, spend and delivery imported without purchases',
          },
        },
      })],
    }, {
      ready: () => !!document.querySelector('#snapchat_ads-connections-list tr'),
      rpc: { is_admin_user: true },
      serverCompany: { id: 'test-company', meta: {} },
    });
    const partialHtml = await partial.evaluate(htmlOf, 'snapchat_ads');
    R.has(partialHtml, 'imported less than everything');
    R.has(partialHtml, 'conversion metrics not available');
    // And it is NOT dressed up as a failed sync: nothing is broken, and a
    // "Last sync failed" line would send the customer to reconnect.
    R.eq(
      partialHtml.includes('Last sync failed'), false,
      'a partial import must not be reported as a failed sync',
    );
    await partial.close();

    // ── A run that imported NOTHING says so in those words ───────────────
    // "Less than everything" is the case this row was written for, but it
    // understates the case it matters most for. The zero-rows notice is
    // prepended by syncOutcome, so the opening words decide the heading.
    const zeroCard = await suite.open('/v2/integrations.html', {
      ad_platform_connections: [adRow({
        id: 'sn4', platform: 'snapchat_ads', display_name: 'Acme Snap',
        snapchat_ad_account_id: 'aa-0001', sync_enabled: true,
        meta: {
          last_sync: {
            at: '2026-12-15T09:00:00Z', ok: true,
            warning: 'no daily rows were returned for this window — either no delivery'
              + ' in those days, or an import that needs looking at',
          },
        },
      })],
    }, {
      ready: () => !!document.querySelector('#snapchat_ads-connections-list tr'),
      rpc: { is_admin_user: true },
      serverCompany: { id: 'test-company', meta: {} },
    });
    const zeroCardHtml = await zeroCard.evaluate(htmlOf, 'snapchat_ads');
    R.has(zeroCardHtml, 'imported nothing');
    R.eq(
      zeroCardHtml.includes('imported less than everything'), false,
      'a run that brought nothing back must not be headed as a shortfall',
    );
    R.eq(
      zeroCardHtml.includes('Last sync failed'), false,
      'zero rows is not a failed sync -- the account may simply not have run ads',
    );
    await zeroCard.close();

    // A clean run says nothing. A standing warning on a healthy connection is
    // noise that teaches people to ignore the line.
    const clean = await suite.open('/v2/integrations.html', {
      ad_platform_connections: [adRow({
        id: 'sn3', platform: 'snapchat_ads', display_name: 'Acme Snap',
        snapchat_ad_account_id: 'aa-0001', sync_enabled: true,
        meta: { last_sync: { at: '2026-12-14T09:00:00Z', ok: true } },
      })],
    }, {
      ready: () => !!document.querySelector('#snapchat_ads-connections-list tr'),
      rpc: { is_admin_user: true },
      serverCompany: { id: 'test-company', meta: {} },
    });
    R.eq(
      (await clean.evaluate(htmlOf, 'snapchat_ads')).includes('imported less than everything'),
      false,
      'a clean run must show no warning line',
    );
    await clean.close();

    // ── One unreadable column must not take the whole page down ───────────
    // ad_platform_connections grants SELECT column by column, and Postgres
    // rejects a select that merely NAMES an ungranted column -- for the
    // TABLE, not the column. On 2026-12-01 a newly added, ungranted
    // amazon_profile_id emptied this page for every workspace: no Google
    // card, no Meta card, nothing. The page now falls back to the columns
    // that always exist and says the account details are missing, because a
    // page listing every integration is worth more half-read than blank.
    const degraded = await suite.open('/v2/integrations.html', tables, {
      ready, rpc: { is_admin_user: true },
      missingColumns: { ad_platform_connections: ['amazon_profile_id'] },
    });
    await degraded.waitForFunction(
      () => (document.querySelector('#google-connections-list')?.innerHTML || '').includes('Google Ads Acct'),
      null, { timeout: 8000 },
    ).catch(() => {});
    R.has(await degraded.evaluate(htmlOf, 'google'), 'Google Ads Acct');
    R.has(await degraded.evaluate(htmlOf, 'meta_ads'), 'Meta Acct');
    R.has(await degraded.evaluate(htmlOf, 'tiktok_ads'), 'Acme Supply Co');
    R.eq(
      await degraded.evaluate(() => document.getElementById('status')?.hidden),
      false,
      'the page says the account details could not be read',
    );
    // ...and an absent account id means UNKNOWN, not unset. A "Choose..."
    // prompt here would invite an admin to overwrite a working account id and
    // point the nightly sync at a different account, so every control that
    // writes one is gone until a full read succeeds.
    const degradedHtml = await degraded.evaluate(htmlOf, 'google');
    R.has(degradedHtml, 'Account details unavailable');
    R.eq(degradedHtml.includes('Choose'), false, 'a degraded row never offers to set an account');
    R.eq(
      await degraded.evaluate(() => {
        const rows = document.querySelectorAll('#google-connections-list .int-detail input, #meta_ads-connections-list .int-detail input');
        return [...rows].some((i) => /saveAdField/.test(i.getAttribute('onchange') || ''));
      }),
      false,
      'a degraded panel has no editable account field',
    );
    await degraded.close();
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
