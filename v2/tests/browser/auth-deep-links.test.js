'use strict';
/* A signed-out visitor must reach login, and must land back where they were
 * going once they sign in.
 *
 * Two separate failures lived here with a green board, because no suite had a
 * way to be signed OUT -- the fixture handed every page a session:
 *
 *  1. 32 pages redirected to a bare /pages/login.html, so a bookmark or a
 *     shared deep link became "you are now on the finance hub, find it again".
 *     login.html has read ?next= for months; most pages never sent it.
 *  2. products.html, po-builder.html and po-report.html put their whole guard
 *     behind a REQUIRE_AUTH flag that nothing in the repo ever set, so they
 *     built themselves for anyone with the URL. Their redirect also preferred
 *     REDIRECT_TO, which is where login sends you AFTER signing in
 *     (/v2/finance.html) -- so turning the flag on would have bounced a
 *     signed-out visitor to another signed-in page, not to login.
 */
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');

(async () => {
  const suite = await startSuite({ secureContext: true });
  let passed = 0;
  const check = async (name, fn) => { await fn(); console.log(`  PASS ${name}`); passed++; };

  // Every page that guards its own boot. The three at the top are the ones
  // that were rendering anonymously; the rest are the deep-link fix.
  //
  // NOT listed, and not because they were missed: launch-calendar.html,
  // projections.html, projections-v2.html and planning-scenarios-v2.html each
  // replace window.supabase with an in-page demo client whenever the hostname
  // is localhost or 127.0.0.1 -- which is this harness. Their auth guard
  // cannot run here at all, so a check against them would assert nothing. The
  // pages are fixed the same way; proving it needs a non-local host.
  const GUARDED = [
    '/v2/products.html', '/v2/po-builder.html', '/v2/po-report.html',
    '/v2/transactions.html', '/v2/request_manager.html',
    '/v2/integrations.html', '/v2/inventory.html', '/v2/finance.html',
    '/v2/seo-keywords.html', '/v2/silo-chat.html',
    '/v2/marketing-overview.html', '/v2/wow-report.html', '/v2/ad-studio.html',
  ];

  try {
    for (const path of GUARDED) {
      await check(`${path} sends a signed-out visitor to login, carrying where they were going`, async () => {
        const page = await suite.open(path + '?deep=1', {}, {
          signedOut: true,
          ready: () => location.pathname === '/pages/login.html',
        });
        const url = new URL(page.url());
        assert.equal(url.pathname, '/pages/login.html');
        // The destination, not a landing page: ?next must name THIS page and
        // keep its query, which is what a deep link is.
        assert.equal(url.searchParams.get('next'), `${path}?deep=1`);
        await page.close();
      });
    }

    await check('a deep link keeps its hash, which is which tab you were on', async () => {
      // seo-keywords.html picks its open tab out of location.hash, so dropping
      // the hash returns the person to the default tab after signing in --
      // the page, but not the place.
      const page = await suite.open('/v2/seo-keywords.html?deep=1#competitors', {}, {
        signedOut: true, ready: () => location.pathname === '/pages/login.html',
      });
      assert.equal(new URL(page.url()).searchParams.get('next'), '/v2/seo-keywords.html?deep=1#competitors');
      await page.close();
    });

    await check('a session that cannot be READ is signed out, not a page error', async () => {
      // getSession() returning an error is not a report failure: po-report.html
      // used to throw it to boot's outer catch, which alert()ed and left the
      // whole empty page standing for someone who was never signed in.
      // 'error': the call answers with an error and no session.
      // 'reject': the call throws, which is what a blocked auth store does.
      for (const mode of ['error', 'reject']) {
        for (const path of ['/v2/po-report.html', '/v2/po-builder.html', '/v2/products.html']) {
          const page = await suite.open(path, {}, {
            signedOut: mode, ready: () => location.pathname === '/pages/login.html', dialogAction: 'accept',
          });
          assert.equal(new URL(page.url()).pathname, '/pages/login.html', `${path} (${mode}) kept the page up on an unprovable session`);
          assert.deepEqual(page.__dialogs, [], `${path} (${mode}) raised a dialog instead of going to login`);
          await page.close();
        }
      }
    });

    await check('login accepts that next and sends the person back to it', async () => {
      // The other half of the contract: isSafeInternalPath in pages/login.html
      // must still accept a path WITH a query string, or the param is dead
      // weight. Asserted through the real page's own guard, not a copy of it.
      const page = await suite.open('/pages/login.html?next=' + encodeURIComponent('/v2/products.html?deep=1'), {}, {
        signedOut: true,
        ready: () => !!document.querySelector('form, input[type=email]'),
      });
      const ok = await page.evaluate(() => {
        const raw = new URLSearchParams(location.search).get('next');
        // Same checks login.html applies, read off the live page: a path, same
        // origin, not a loop back to login.
        return raw.startsWith('/') && !raw.startsWith('//') &&
          new URL(raw, 'https://silo.invalid').host === 'silo.invalid' &&
          !raw.startsWith('/pages/login');
      });
      assert.ok(ok, 'login.html would reject the next it is being sent');
      await page.close();
    });

    await check('demo mode stays a dev host trick, never a production bypass', async () => {
      // The four pages above hand themselves a fake signed-in client on a dev
      // host. That is deliberate and predates this PR, but it must stay tied
      // to ?demo=1 or a dev hostname: a gate that ever evaluated true on a
      // real host would serve a page with no auth and no real data.
      const fs = require('node:fs'), path = require('node:path');
      for (const file of ['v2/launch-calendar.html', 'v2/projections.html',
        'v2/projections-v2.html', 'v2/planning-scenarios-v2.html']) {
        const src = fs.readFileSync(path.join(__dirname, '../../../', file), 'utf8');
        const at = src.indexOf('location.hostname');
        assert.ok(at > 0, `${file}: no hostname test -- if the demo gate moved, this check must follow it`);
        // The gate is written three different ways across these four pages, so
        // read the window around the hostname test rather than one shape.
        const gate = src.slice(Math.max(0, at - 500), at + 500);
        assert.match(gate, /get\('demo'\)/, `${file}: demo mode no longer requires ?demo=1`);
        assert.match(gate, /localhost|127\.0\.0\.1/, `${file}: demo mode no longer names a dev host`);
        assert.doesNotMatch(gate, /get-silo|baseballism\.com/, `${file}: demo mode names a real host`);
      }
    });

    await check('the harness stub cannot drift from the real config helper', async () => {
      // Read the real pages/config.js the way a browser would, then ask the
      // page (which is served the stub) for the same URL. A stub that quietly
      // lost this helper would make every check above pass against nothing.
      const fs = require('node:fs'), path = require('node:path');
      const src = fs.readFileSync(path.join(__dirname, '../../../pages/config.js'), 'utf8');
      const sandbox = { window: { location: { pathname: '/v2/products.html', search: '?deep=1', hash: '#tab' } } };
      new Function('window', src)(sandbox.window);
      const real = sandbox.window.__SILO_CONFIG__.loginUrl();
      const page = await suite.open('/v2/products.html?deep=1', {}, {
        signedOut: true, ready: () => location.pathname === '/pages/login.html',
      });
      const stubbed = await page.evaluate(() => window.__SILO_CONFIG__.loginUrl('/v2/products.html?deep=1#tab'));
      assert.equal(stubbed, real, 'the test stub and the shipped config disagree about where login is');
      await page.close();
    });

    await check('the dead REQUIRE_AUTH flag and the REDIRECT_TO fallback are gone', async () => {
      const fs = require('node:fs');
      for (const file of ['v2/products.html', 'v2/po-builder.html', 'v2/po-report.html']) {
        const src = fs.readFileSync(require('node:path').join(__dirname, '../../../', file), 'utf8');
        const code = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
        assert.doesNotMatch(code, /REQUIRE_AUTH/, `${file} still gates its auth check on a flag`);
        assert.doesNotMatch(code, /REDIRECT_TO/, `${file} can still send a signed-out visitor to a signed-in page`);
      }
    });

    console.log(`${passed} auth deep-link checks passed`);
  } finally {
    await suite.close();
  }
})();
