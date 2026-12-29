/* Posts from affiliates: an Instagram or TikTok LINK shows its picture.
 *
 *   node v2/tests/browser/affiliate-post-embeds.test.js
 *   POST_EMBED_MUTATION=<name> ...   breaks one guard; the run must fail
 *   POST_EMBED_LIVE=<dir> ...        loads the real embeds and saves pictures
 *                                    of the page into <dir>; needs the network
 *
 * Neither platform gives out a picture SILO can store, so the tile is the
 * platform's own public embed (2026-12-28).
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const LIVE = process.env.POST_EMBED_LIVE || '';
const MUTATIONS = {
  noembed: ['/affiliates/studio.js', "if (em?.tile && !big) return", 'if (false) return'],
  nobutton: ['/affiliates/studio.js', '<button type="button" class="af-ctile-open" ${open}', '<button type="button" class="af-ctile-open"'],
  reload: ['/affiliates/studio.js', "if (!old.length || typeof host.moveBefore !== 'function')", 'if (true)'],
  loadingtext: ['/affiliates/studio.js', "  if (!S.share) {\n    $('shareBody')", "  $('shareBody').innerHTML = '';\n  if (!S.share) {\n    $('shareBody')"],
  opencut: ['/affiliates/index.html', '.af-copen-media:has(> iframe) { flex: none; }', ''],
  noresolve: ['/affiliates/studio.js', 'ensureContentStats(); ensurePostEmbeds();', 'ensureContentStats();'],
  openlate: ['/affiliates/studio.js', '    showOpenEmbed();\n', ''],
  waitall: ['/affiliates/studio.js', 'due ||= setTimeout(show, 50); }\n    } catch { /* no picture: the row still shows */ }\n  }));', 'due = 1; }\n    } catch { /* no picture: the row still shows */ }\n  }));\n  show();'],
  unsized: ['/affiliates/index.html', 'transform: scale(tan(atan2(100cqw, 320px))) translateY(var(--embed-top));', ''],
  anyid: ['/affiliates/studio-core.js', 'const TT_ID = /^\\d{5,25}$/;', 'const TT_ID = /./;'],
  storyok: ['/affiliates/portal.html', "if (/^https:\\/\\/(www\\.|m\\.)?instagram\\.com\\/stories\\/(?!highlights\\/)/i.test(link))", 'if (false)'],
};
const M = process.env.POST_EMBED_MUTATION;
if (M && !MUTATIONS[M]) { console.error(`unknown mutation ${M}`); process.exit(2); }
let mutated = false;
const transform = (url, body) => {
  // A plain run checks every mutation still matches, so none goes stale unseen.
  if (!M) {
    for (const [name, [f, from]] of Object.entries(MUTATIONS)) {
      if (url.split('?')[0].endsWith(f) && !body.includes(from)) { console.error(`MUTATION ${name} IS STALE: its text is not in ${f}`); process.exit(3); }
    }
    return body;
  }
  const [file, from, to] = MUTATIONS[M];
  if (!url.split('?')[0].endsWith(file)) return body;
  if (!body.includes(from)) { console.error(`MUTATION ${M} IS STALE: its text is not in ${file}`); process.exit(3); }
  mutated = true;
  return body.replace(from, () => to);
};

const CO = 'test-company';
const PROG = '11111111-1111-4111-8111-111111111111';
const AFF = '22222222-2222-4222-8222-222222222222';
const now = new Date().toISOString();
const link = (id, url, day) => ({ id, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'link', link_url: url, state: 'submitted', submitted_at: `2026-12-${day}T00:00:00Z` });
const tables = {
  affiliate_programs: [{ id: PROG, company_entity_id: CO, name: 'Creators', status: 'active', currency: 'USD', content_bonus_cents: 2500, commission_kind: 'percent', commission_percent: 10, created_at: now }],
  affiliates: [{ id: AFF, company_entity_id: CO, program_id: PROG, display_name: 'Pat Trails', handle: '@pat', status: 'active', created_at: now }],
  affiliate_content_submissions: [
    link('reel', 'https://www.instagram.com/reel/DS-sF1bEmi4/?igsh=abc', '27'),
    link('photo', 'https://www.instagram.com/p/DhHRaloRJFb/?igsh=abc', '26'),
    link('short', 'https://www.tiktok.com/t/ZPFxUkqvX/', '25'),
    link('bad', 'https://www.tiktok.com/t/ZBADBADBA/', '24'),
    link('story', 'https://www.instagram.com/stories/pat/4058978009313915886?x=1', '23'),
  ],
};
const rpc = { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true };
const ready = () => { const el = document.getElementById('homeBody'); return !!el && el.innerHTML.trim().length > 0 && !el.querySelector('.af-skel-wrap'); };

(async () => {
  const suite = await startSuite({ transform });
  const R = createReporter('affiliate-post-embeds');
  let failed = null;
  try {
    const loads = [];
    if (LIVE) {
      for (const host of ['instagram.com', 'cdninstagram.com', 'fbcdn.net', 'facebook.com', 'tiktok.com', 'tiktokcdn-us.com', 'tiktokcdn.com', 'tiktokw.us', 'ttwstatic.com']) {
        await suite.context.route((u) => u.hostname === host || u.hostname.endsWith(`.${host}`), (r) => r.continue());
      }
    } else {
      const card = '<body style="margin:0;background:#0a7"><h1>post</h1></body>';
      await suite.context.route('https://www.instagram.com/**', (r) => { loads.push(r.request().url()); return r.fulfill({ contentType: 'text/html', body: card }); });
      await suite.context.route('https://www.tiktok.com/player/**', (r) => { loads.push(r.request().url()); return r.fulfill({ contentType: 'text/html', body: card }); });
      await suite.context.route('https://www.tiktok.com/oembed**', (r) => r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ embed_product_id: /BADBAD/.test(r.request().url()) ? '1/../../evil' : '7596064668641266957' }) }));
    }
    const p = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc });
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.evaluate(() => document.getElementById('afDialog')?.close());
    await p.click('#tabs [data-tab="share"]');
    await p.waitForSelector('#shareBody [data-act="share-tab"][data-k="content"]', { timeout: 5000 });
    await p.click('#shareBody [data-act="share-tab"][data-k="content"]');
    await p.waitForFunction(() => document.querySelectorAll('#shareBody .af-ctile').length === 5, null, { timeout: 5000 });
    await p.waitForFunction(() => !!document.querySelector('#shareBody iframe[data-embed="short"]'), null, { timeout: LIVE ? 15000 : 3000 }).catch(() => {});
    const srcs = () => p.$$eval('#shareBody iframe[data-embed]', (n) => Object.fromEntries(n.map((f) => [f.dataset.embed, f.getAttribute('src')])));
    R.eq(await srcs(), {
      reel: 'https://www.instagram.com/reel/DS-sF1bEmi4/embed/',
      photo: 'https://www.instagram.com/p/DhHRaloRJFb/embed/',
      short: 'https://www.tiktok.com/player/v1/7596064668641266957?autoplay=0&controls=0&rel=0',
    }, 'an Instagram link and a TikTok short link are each drawn with the platform\'s own post; an id TikTok did not give is never used');
    R.has(await p.textContent('#shareBody'), 'Instagram story', 'a story says what it is instead of a blank Instagram tile');

    // The 320px card is scaled to the tile it is in, whatever that size is.
    // Found and measured in one step: $$eval does it in two, and a redraw in
    // between carries the frames off to the new tiles.
    const cover = () => p.evaluate(() => [...document.querySelectorAll('#shareBody .af-ctile-media--embed')].map((b) => {
      const f = b.querySelector('iframe').getBoundingClientRect(); const r = b.getBoundingClientRect();
      // Instagram's is a little larger than its tile, the same on both sides.
      const over = b.classList.contains('af-ctile-media--instagram') ? 0.14 * b.clientWidth : 0;
      return Math.abs(f.width - b.clientWidth - over) <= 1 && Math.abs((r.left + b.clientLeft - f.left) - over / 2) <= 1 && f.top <= r.top + 2 && f.bottom >= r.bottom - 1;
    }));
    R.eq(await cover(), [true, true, true], 'each post fills its tile and is scaled to its width');

    if (LIVE) { await p.waitForTimeout(10000); await p.screenshot({ path: `${LIVE}/tiles.png` }); }

    // A tick redraws the list. The posts on screen must not load again.
    await p.waitForTimeout(300);
    const before = loads.length;
    if (!LIVE) R.eq(before, 3, 'each post is loaded once');
    await p.click('#shareBody .af-q-pick');
    await p.waitForFunction(() => /1 selected/.test(document.querySelector('#shareBody')?.textContent || ''), null, { timeout: 3000 });
    await p.waitForTimeout(400);
    if (!LIVE) R.eq(loads.length, before, 'ticking a post does not load every post again');
    R.eq(Object.keys(await srcs()).length, 3, 'and every post is still there after the tick');
    await p.click('#shareBody .af-q-pick');

    // The press goes to SILO, not into the embed, and opens the post in full.
    await p.click('#shareBody .af-ctile-media--embed', { timeout: 3000 });
    await p.waitForFunction(() => document.getElementById('afDialog')?.open, null, { timeout: 3000 });
    R.eq(await p.$eval('#afDialogBody .af-copen-media iframe', (f) => f.getAttribute('src')), 'https://www.instagram.com/reel/DS-sF1bEmi4/embed/', 'the opened post is the whole Instagram post');
    R.ok('the opened post is not cut off by its box', await p.$eval('#afDialogBody .af-copen-media', (b) => b.clientHeight >= b.querySelector('iframe').getBoundingClientRect().height - 1 && b.clientHeight > 400));
    if (LIVE) { await p.waitForTimeout(6000); await p.screenshot({ path: `${LIVE}/open.png` }); }
    await p.click('#afDialogBody [data-act="dialog-close"]');
    await p.click('#shareBody [data-act="content-open"][data-id="story"]');
    R.has(await p.textContent('#afDialogBody'), 'removes a story after a day', 'an opened story says why there is nothing to see');
    await p.click('#afDialogBody [data-act="dialog-close"]');

    await p.click('#shareBody [data-act="content-view"][data-v="list"]');
    await p.waitForSelector('#shareBody table', { timeout: 3000 });
    R.eq(await cover(), [true, true, true], 'the list view scales the same posts to its small pictures');
    if (LIVE) { await p.waitForTimeout(6000); await p.screenshot({ path: `${LIVE}/list.png` }); }
    R.eq(errors, [], 'no page error');
    await p.close();

    // Lookups that take their time: one held, one answering after its post was
    // opened and a price was being typed.
    if (!LIVE) {
      const gate = {};
      await suite.context.route('https://www.tiktok.com/oembed**', async (r) => {
        const k = /SLOWSLOW/.test(r.request().url()) ? 'slow' : 'held';
        await new Promise((ok) => { gate[k] = ok; });
        return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ embed_product_id: '7596064668641266957' }) }).catch(() => {});
      });
      const q = await suite.open('/v2/affiliates/index.html', { ...tables, affiliate_content_submissions: [
        link('slow', 'https://www.tiktok.com/t/SLOWSLOW1/', '27'), link('held', 'https://www.tiktok.com/t/HELDHELD1/', '26')] }, { ready, rpc });
      await q.evaluate(() => document.getElementById('afDialog')?.close());
      await q.click('#tabs [data-tab="share"]');
      await q.click('#shareBody [data-act="share-tab"][data-k="content"]');
      await q.click('#shareBody [data-act="content-open"][data-id="slow"]');
      await q.fill('#afDialogBody #offerAmt', '275');
      for (let i = 0; i < 40 && !(gate.slow && gate.held); i += 1) await q.waitForTimeout(50);
      R.ok('nothing is drawn before TikTok answers', !!gate.slow && !!gate.held && !(await q.$('iframe[data-embed]')));
      gate.slow();
      const got = await q.waitForSelector('#shareBody iframe[data-embed="slow"]', { state: 'attached', timeout: 3000 }).catch(() => null);
      R.ok('a post is drawn while another lookup is still out', !!got && !(await q.$('iframe[data-embed="held"]')));
      R.eq(await q.$$eval('#afDialogBody iframe', (n) => n.length), 1, 'a post opened before the answer gets its player');
      R.eq(await q.$eval('#afDialogBody #offerAmt', (n) => n.value), '275', 'and the price being typed is kept');
      gate.held();
      await q.close();
    }

    // The affiliate's side: a story link is turned back with what to do.
    const asked = [];
    await suite.context.route('**/functions/v1/affiliate-portal', (route) => {
      const b = JSON.parse(route.request().postData() || '{}'); asked.push(b);
      const out = b.action === 'content' ? { bonus_cents: 2500, currency: 'USD', items: [] }
        : b.action === 'content_start' ? { id: 'n1', state: 'submitted' }
          : b.action === 'seeds' ? { items: [] }
            : b.action === 'statement' ? { statement: { currency: 'USD', totals: {}, affiliate: { display_name: 'Pat' } }, feed: null }
              : { ok: true, purpose: 'portal', brand: 'Acme', affiliate: { display_name: 'Pat' }, program: { name: 'Creators', currency: 'USD' }, links: [], codes: [] };
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(out) });
    });
    const pp = await suite.open(`/v2/affiliates/portal.html?t=${'P'.repeat(43)}`, {}, { ready: () => !!document.getElementById('contentCard') });
    const started = () => asked.filter((b) => b.action === 'content_start').length;
    // The card is on the Posts tab; only its own handler is under test.
    const share = (v) => pp.evaluate((u) => { document.getElementById('ctLink').value = u; document.getElementById('ctLinkGo').click(); }, v);
    await share('https://www.instagram.com/stories/pat/4058978009313915886?x=1');
    await pp.waitForTimeout(200);
    R.eq(started(), 0, 'a story link is not sent');
    R.has(await pp.textContent('#status'), 'Upload the photo or video instead', 'and the affiliate is told what to do');
    await share('https://www.instagram.com/p/DhHRaloRJFb/');
    await pp.waitForTimeout(300);
    R.eq(started(), 1, 'a post link still is');
  } catch (e) { failed = e; }
  await suite.close();
  if (failed) { console.error(failed.message || failed); process.exit(1); }
  if (M && !mutated) { console.error(`MUTATION ${M} was never served`); process.exit(3); }
  if (R.summary().fail) process.exitCode = 1;
})();
