/* Picking a server out of the directory and signing in, on the real page.
 *
 * Blake: "clients don't want to paste url keys. They want click resend in
 * directory and login", and the module belongs on Ask SILO as a "big overlay
 * pop window", not among the integrations.
 *
 * What is asserted against the real v2/silo-chat.html running the real
 * v2/mcp-connect.js, with only the database and the start function faked:
 *
 *   - the overlay is reachable from Tools, and Tools is hidden in a workspace
 *     the pilot flag does not cover (the module hides itself; the database
 *     and the start function refuse it too, which is their own suites' job)
 *   - the directory shows real groups and tiles, searches by name and by
 *     category, and offers the by-URL escape at the bottom
 *   - a vendor's mark is built by the PAGE as an <svg><path>, so a catalog row
 *     carrying markup cannot inject it
 *   - pressing a tile asks mcp-oauth-start for THAT SLUG and sends no server
 *     address of its own, then follows the URL the function returns
 *   - a vendor that needs the customer's own client id opens that form rather
 *     than failing, and one with no OAuth at all falls back to the paste form
 *   - a vendor whose sign-in refuses SILO goes straight to the key form with
 *     its own name, address and key link filled in, starts no sign-in at any
 *     point, and refuses an empty box rather than falling through to one --
 *     while Add a server by URL still opens an empty form
 *   - a connection waiting for a fresh sign-in offers Sign in, not Tools
 *   - Escape closes the overlay
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const r = createReporter('ask-silo-mcp-directory');

// Three catalog rows is enough to prove grouping, search and both fallbacks.
// The last one carries markup in mark_path on purpose: the database CHECK
// refuses it, and the page must refuse it a second time.
const CATALOG = [
  { slug: 'resend', name: 'Resend', category: 'Email', server_url: 'https://mcp.resend.com/mcp', sign_in_route: 'discover', mark_path: 'M2 4h20v16H2z', mark_hex: '000000', icon_file: 'resend.svg', docs_url: null, sort: 10 },
  { slug: 'linear', name: 'Linear', category: 'Work', server_url: 'https://mcp.linear.app/mcp', sign_in_route: 'discover', mark_path: 'M3 12l9 9', mark_hex: '5E6AD2', icon_file: '../mcp-connect.js', docs_url: null, sort: 20 },
  { slug: 'gmail', name: 'Gmail', category: 'Email', server_url: 'https://mcp.example.com/gmail', sign_in_route: 'own_client', mark_path: '<script>x</script>', mark_hex: 'zzzz', icon_file: 'https://evil.example/x.svg', docs_url: null, quota_note: '5,000 requests a day for the whole application.', sort: 30 },
  // A vendor whose sign-in is closed to SILO: real server, its own key.
  { slug: 'apparelmagic', name: 'ApparelMagic', category: 'Work', server_url: 'https://api.apparelmagic.com/mcp', sign_in_route: 'paste_key', mark_path: null, mark_hex: '0072EE', icon_file: 'apparelmagic.png', docs_url: 'https://apparelmagic.example/keys', sort: 35 },
  // Listed so a brand can see SILO knows it, with no server to sign in to.
  { slug: 'recharge', name: 'Recharge', category: 'Work', server_url: null, sign_in_route: 'not_available', mark_path: null, mark_hex: '4B2E83', icon_file: null, docs_url: null, sort: 40 },
];

const CONNECTIONS = [
  // A key that expired: the row asks to be signed in again, and this vendor
  // has no sign-in SILO can use.
  { id: 'c3', label: 'ApparelMagic', server_url: 'https://api.apparelmagic.com/mcp', has_token: true, is_shared: false, is_mine: true, owner_user_id: 'u1', catalog_slug: 'apparelmagic', registration_route: 'paste', needs_reauth: true, is_actions_only: false, tool_allowlist: ['list_orders'], write_allowlist: [], enabled: true, last_ok_at: null, last_error: 'Sign in again to reconnect this app.', last_checked_at: null },
  { id: 'c1', label: 'Resend', server_url: 'https://mcp.resend.com/mcp', has_token: true, is_shared: false, is_mine: true, owner_user_id: 'u1', catalog_slug: 'resend', registration_route: 'cimd', needs_reauth: false, is_actions_only: false, tool_allowlist: ['send-email'], write_allowlist: ['send-email'], enabled: true, last_ok_at: null, last_error: null, last_checked_at: null },
  { id: 'c2', label: 'Linear', server_url: 'https://mcp.linear.app/mcp', has_token: true, is_shared: false, is_mine: true, owner_user_id: 'u1', catalog_slug: 'linear', registration_route: 'dcr', needs_reauth: true, is_actions_only: false, tool_allowlist: [], write_allowlist: [], enabled: false, last_ok_at: null, last_error: null, last_checked_at: null },
];

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 950 }, secureContext: true });

  await suite.context.route('**/functions/v1/silo-chat', async (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ answer: 'OK.' }) }));

  // What mcp-oauth-start answers. Recorded so a check can assert on the
  // BODY the page sent -- a slug and no server address of its own.
  const starts = [];
  await suite.context.route('**/functions/v1/mcp-oauth-start', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    starts.push(body);
    // Kept so a regression that DID round-trip an own-client vendor would be
    // answered rather than hanging -- the check below asserts it is never hit.
    if (body.slug === 'gmail') {
      return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ code: 'needs_own_client', error: 'Your IT registers an app for this one.' }) });
    }
    // A server the person typed themselves that turns out to offer no
    // sign-in: the refusal brings them back to the form.
    if (body.server_url === 'https://mcp.nokey.example/mcp') {
      return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ code: 'no_oauth', error: 'That server offers no sign-in.' }) });
    }
    if (body.slug === 'linear') {
      return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ code: 'no_oauth', error: 'That server offers no sign-in.' }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: 'https://vendor.example/authorize?state=nonce1' }) });
  });

  // The applications the WORKSPACE registered, by vendor. Empty in most
  // checks: that is the state every one of them was written against.
  const WS_CLIENT = {
    catalog_slug: 'gmail', client_id: 'workspace-app.apps.googleusercontent.com',
    has_secret: true, issuer: 'https://accounts.google.com',
    redirect_uri: 'https://get-silo.com/oauth/mcp-callback.html', updated_at: '2026-12-11T00:00:00Z',
  };

  const open = (gate, rows, wsClients = [], admin = true) => suite.open('/v2/silo-chat.html', {
    silo_mcp_catalog_v: CATALOG,
    silo_mcp_connections_v: rows === undefined ? CONNECTIONS : rows,
    silo_mcp_workspace_clients_v: wsClients,
  }, {
    rpc: gate
      ? {
        silo_actions_enabled: () => true,
        // Who may set an application up for everybody. UI only: the save RPC
        // asks the database the same thing.
        // Chosen in Node, so the function the page gets closes over nothing:
        // the fixture injects these by source, and a closure variable would
        // be a ReferenceError in the page.
        is_admin_user: admin ? (() => true) : (() => false),
        silo_mcp_connection_save: (args) => { (window.__saves = window.__saves || []).push(args); return 'new-id'; },
        silo_mcp_workspace_client_forget: (args) => {
          (window.__forgets = window.__forgets || []).push(args);
          const t = window.__FIXTURE_TABLES__.silo_mcp_workspace_clients_v || [];
          const i = t.findIndex((r) => r.catalog_slug === args.p_slug);
          if (i >= 0) t.splice(i, 1);
          return i >= 0;
        },
      }
      : { silo_actions_enabled: () => false },
    ready: () => !!document.getElementById('input'),
  });

  // ── 1. a workspace the pilot does not cover ────────────────────────────
  const off = await open(false);
  await off.waitForTimeout(600);
  r.ok('Tools is not offered at all', await off.isHidden('#btnTools'));
  r.ok('and the overlay is not open', !(await off.evaluate(() =>
    document.getElementById('mcpBackdrop').classList.contains('open'))));
  await off.close();

  // ── 2. the overlay, from Tools ─────────────────────────────────────────
  const on = await open(true);
  await on.waitForTimeout(700);
  r.ok('Tools is offered', await on.isVisible('#btnTools'));
  await on.click('#btnTools');
  await on.waitForTimeout(200);
  r.ok('pressing it opens the overlay', await on.evaluate(() =>
    document.getElementById('mcpBackdrop').classList.contains('open')));
  r.ok('the connected list is the view it opens on', await on.evaluate(() =>
    !document.querySelector('[data-mcp-view="list"]').hidden
    && document.querySelector('[data-mcp-view="directory"]').hidden));

  // A connection whose sign-in expired asks for a sign-in, not for tools.
  r.ok('a connection needing a fresh sign-in offers Sign in', await on.evaluate(() => {
    const row = document.querySelector('[data-mcp-row="c2"]');
    return !!row && !!row.querySelector('[data-mcp-signin]') && !row.querySelector('[data-mcp-tools]');
  }));
  r.ok('...and says so in its pill', /sign in again/i.test(await on.textContent('[data-mcp-row="c2"]')));
  r.ok('a healthy one offers its tools', await on.evaluate(() =>
    !!document.querySelector('[data-mcp-row="c1"] [data-mcp-tools]')));

  // ── 3. the directory ───────────────────────────────────────────────────
  await on.click('[data-mcp-open]');
  await on.waitForTimeout(250);
  r.ok('Connect a server shows the directory', await on.evaluate(() =>
    !document.querySelector('[data-mcp-view="directory"]').hidden
    && document.querySelector('[data-mcp-view="list"]').hidden));
  r.test('every catalog row is a tile', async () =>
    r.eq(await on.evaluate(() => document.querySelectorAll('[data-mcp-pick]').length), 4));
  r.test('grouped by category, each heading once', async () =>
    r.eq(await on.evaluate(() => [...document.querySelectorAll('.mcp-cat')].map((e) => e.textContent).join('|')), 'Email|Work'));
  r.ok('a vendor needing the customer\'s own app says so on its tile',
    /your it sets it up/i.test(await on.textContent('[data-mcp-pick="gmail"]')));
  r.ok('the by-URL escape is at the bottom, not a tile',
    await on.isVisible('[data-mcp-view="directory"] [data-mcp-paste]'));

  // Blake, on the lettered directory: "Would like to use these servers logos
  // not just a letter for directory design." A row names a FILE SILO serves,
  // and the page prepends the one directory it serves them from.
  r.ok('a vendor with a logo draws that logo', await on.evaluate(() => {
    const img = document.querySelector('[data-mcp-pick="resend"] .mcp-mark img');
    return !!img && img.getAttribute('src') === 'mcp-logos/resend.svg';
  }));
  r.ok('...and the real file behind it loads', await on.evaluate(() => {
    const img = document.querySelector('[data-mcp-pick="resend"] .mcp-mark img');
    return !!img && img.complete && img.naturalWidth > 0;
  }));
  r.ok('a logo sits on a plain tile, not on the brand colour', await on.evaluate(() =>
    document.querySelector('[data-mcp-pick="resend"] .mcp-mark').classList.contains('mcp-mark--logo')));

  // A row that names anything but a bare filename is refused by the page as
  // well as by the column: no request may leave for another origin, and no
  // tile may reach outside the directory SILO serves.
  // Nothing is drawn AND nothing was attempted: a tile that tried and failed
  // carries data-mcp-logo="failed", so "no image on the page" cannot be the
  // fallback quietly cleaning up after a request that did leave.
  r.ok('a row naming a path neither draws nor fetches an image', await on.evaluate(() => {
    const tile = document.querySelector('[data-mcp-pick="linear"] .mcp-mark');
    return !tile.querySelector('img') && tile.dataset.mcpLogo !== 'failed';
  }));
  r.ok('a row naming another origin neither draws nor fetches an image', await on.evaluate(() => {
    const tile = document.querySelector('[data-mcp-pick="gmail"] .mcp-mark');
    return !tile.querySelector('img') && tile.dataset.mcpLogo !== 'failed';
  }));

  // A mark is BUILT by the page: an <svg> with a path attribute, never the
  // row's text put into the document.
  r.ok('a mark is an svg path the page built', await on.evaluate(() => {
    const svg = document.querySelector('[data-mcp-pick="linear"] svg path');
    return !!svg && svg.getAttribute('d') === 'M3 12l9 9';
  }));
  r.ok('a row carrying markup draws no element from it', await on.evaluate(() => {
    const tile = document.querySelector('[data-mcp-pick="gmail"]');
    return !tile.querySelector('script') && !tile.querySelector('svg');
  }));
  r.ok('...and falls back to its initial', /^G/.test(await on.evaluate(() =>
    document.querySelector('[data-mcp-pick="gmail"] .mcp-mark').textContent.trim())));
  r.ok('a bad hex is not used as a colour', !/zzzz/.test(await on.evaluate(() =>
    document.querySelector('[data-mcp-pick="gmail"] .mcp-mark').getAttribute('style'))));

  // Search, by name and by category.
  await on.fill('[data-mcp-search]', 'lin');
  await on.waitForTimeout(200);
  r.test('search by name narrows to one', async () =>
    r.eq(await on.evaluate(() => document.querySelectorAll('[data-mcp-pick]').length), 1));
  await on.fill('[data-mcp-search]', 'email');
  await on.waitForTimeout(200);
  r.test('search by category finds the group', async () =>
    r.eq(await on.evaluate(() => document.querySelectorAll('[data-mcp-pick]').length), 2));
  await on.fill('[data-mcp-search]', 'nothingbythisname');
  await on.waitForTimeout(200);
  r.ok('a search with no match offers the by-URL path',
    await on.isVisible('[data-mcp-grid] [data-mcp-paste]'));
  await on.fill('[data-mcp-search]', '');
  await on.waitForTimeout(200);

  // ── 4. pressing a tile ─────────────────────────────────────────────────
  // The page must follow the URL the function returns, so navigation is
  // intercepted rather than performed.
  await on.route('https://vendor.example/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<title>vendor</title>' }));
  await on.click('[data-mcp-pick="resend"]');
  await on.waitForTimeout(900);
  r.test('exactly one sign-in was started', () => r.eq(starts.length, 1));
  r.test('it named the slug', () => r.eq(starts[0].slug, 'resend'));
  r.ok('and sent no server address of its own', !('serverUrl' in starts[0]) && !('server_url' in starts[0]) && !('url' in starts[0]));
  r.ok('the page followed the vendor URL the function returned',
    (await on.url()).startsWith('https://vendor.example/authorize'));
  await on.close();

  // ── 4b. signing in again on a connection that still works ──────────────
  // Remove used to be the only way to a fresh sign-in on a healthy row, and
  // for a connection made with the workspace's own client it took that
  // client with it. The press names the STORED connection and nothing else,
  // so the function reuses its address, its client and its tool choices.
  starts.length = 0;
  const again = await open(true);
  await again.waitForTimeout(700);
  await again.click('#btnTools');
  await again.waitForTimeout(200);
  await again.route('https://vendor.example/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<title>vendor</title>' }));
  const healthy = await again.evaluate(() =>
    [...document.querySelectorAll('[data-mcp-row="c1"] button')].map((b) => b.textContent.trim()));
  r.ok('a healthy connection offers Sign in again beside its tools',
    healthy.includes('Sign in again') && healthy.includes('Tools') && healthy.includes('Remove'));
  r.ok('one that needs a sign-in still offers exactly one sign-in press', await again.evaluate(() =>
    document.querySelectorAll('[data-mcp-row="c2"] [data-mcp-signin]').length === 1));
  await again.click('[data-mcp-row="c1"] [data-mcp-signin]');
  await again.waitForTimeout(900);
  r.test('pressing it starts exactly one sign-in', () => r.eq(starts.length, 1));
  r.test('for the stored connection', () => r.eq(starts[0] && starts[0].connection_id, 'c1'));
  r.ok('and sends no slug, address, client id or secret of its own', !!starts[0]
    && !['slug', 'server_url', 'serverUrl', 'url', 'client_id', 'client_secret', 'oauth_client_id', 'oauth_client_secret']
      .some((k) => k in starts[0]));
  r.ok('the page followed the vendor URL the function returned',
    (await again.url()).startsWith('https://vendor.example/authorize'));
  await again.close();

  // ── 5. the two fallbacks ───────────────────────────────────────────────
  starts.length = 0;
  const fb = await open(true);
  await fb.waitForTimeout(700);
  await fb.click('#btnTools');
  await fb.click('[data-mcp-open]');
  await fb.waitForTimeout(250);
  await fb.click('[data-mcp-pick="gmail"]');
  await fb.waitForTimeout(500);
  r.ok('a vendor needing your own client id opens that form', await fb.evaluate(() =>
    !document.querySelector('[data-mcp-view="own-client"]').hidden));
  r.ok('...explaining what it needs, in its own note',
    /registered in your own account/i.test(await fb.textContent('[data-mcp-own-note]')));
  // Nothing was asked of the vendor: the catalog already says this one needs
  // the customer's own application, so the form opens without a round trip.
  r.test('and no sign-in was started for it', () => r.eq(starts.length, 0));

  // ── 5b. the workspace's own registered application ────────────────────
  //
  // Blake, 2026-12-11, about a second person connecting their own mailbox:
  // "can Elias use that same client id and secret". He can -- an OAuth client
  // is the application, not an account -- but he must never be HANDED it. So
  // an admin saves it once and everybody else just signs in.
  r.ok('the form offers the application to the workspace by default', await fb.evaluate(() => {
    const box = document.querySelector('[data-mcp-own-share]');
    return !!box && box.checked;
  }));
  r.ok('...and says what the vendor limits per application',
    /5,000 requests a day/.test(await fb.textContent('[data-mcp-own-quota]')));

  await fb.click('[data-mcp-view="own-client"] [data-mcp-close]');
  await fb.click('[data-mcp-open]');
  await fb.waitForTimeout(250);
  await fb.click('[data-mcp-pick="linear"]');
  await fb.waitForTimeout(500);
  r.ok('a server with no sign-in at all falls back to the paste form', await fb.evaluate(() =>
    !document.querySelector('[data-mcp-view="paste"]').hidden));
  // ...with what the person typed still there. SILO tries a sign-in on their
  // behalf when they leave the token empty, and a refusal must not cost them
  // the address they entered.
  await fb.fill('[data-mcp-paste-url]', 'https://mcp.nokey.example/mcp');
  await fb.fill('[data-mcp-paste-label]', 'Our own');
  await fb.click('[data-mcp-paste-go]');
  await fb.waitForTimeout(500);
  r.ok('a refused sign-in leaves what they typed in the form', await fb.evaluate(() =>
    document.querySelector('[data-mcp-paste-url]').value === 'https://mcp.nokey.example/mcp'
    && document.querySelector('[data-mcp-paste-label]').value === 'Our own'));

  // ── 6. listed, and plainly not connectable ─────────────────────────────
  //
  // Blake, the first hour it was live: "Or not allow but list". The tile is
  // there, says so, and cannot start anything.
  starts.length = 0;
  await fb.click('[data-mcp-view="paste"] [data-mcp-close]');
  await fb.click('[data-mcp-open]');
  await fb.waitForTimeout(250);
  r.ok('a vendor with no server is still listed', await fb.evaluate(() =>
    Array.from(document.querySelectorAll('.mcp-tile')).some((t) => /Recharge/.test(t.textContent))));
  const soon = await fb.evaluate(() => {
    const tile = Array.from(document.querySelectorAll('.mcp-tile')).find((t) => /Recharge/.test(t.textContent));
    return {
      disabled: tile.disabled,
      pick: tile.getAttribute('data-mcp-pick'),
      says: tile.textContent.trim(),
      soonClass: tile.classList.contains('mcp-tile--soon'),
    };
  });
  r.test('...and cannot be pressed', () => r.eq(soon.disabled, true));
  r.test('...carries no slug to press', () => r.eq(soon.pick, null));
  r.ok('...says so on the tile', /No sign-in yet/i.test(soon.says));
  r.ok('...and is dimmed', soon.soonClass);
  r.test('no sign-in was started for it', () => r.eq(starts.length, 0));

  // ── 6b. saving an application, and signing in with one already saved ──
  starts.length = 0;
  const off2 = await open(true, undefined, []);
  await off2.waitForTimeout(700);
  await off2.click('#btnTools');
  await off2.click('[data-mcp-open]');
  await off2.waitForTimeout(250);
  await off2.click('[data-mcp-pick="gmail"]');
  await off2.waitForTimeout(300);
  await off2.fill('[data-mcp-own-id]', 'pasted-app.apps.googleusercontent.com');
  await off2.fill('[data-mcp-own-secret]', 'pasted-secret');
  await off2.click('[data-mcp-own-go]');
  await off2.waitForTimeout(600);
  r.test('pressing Sign in sends the application and the offer', () => {
    r.eq(starts.length, 1);
    r.eq(starts[0].slug, 'gmail');
    r.eq(starts[0].client_id, 'pasted-app.apps.googleusercontent.com');
    r.eq(starts[0].share_client, true);
  });
  await off2.close();

  // A member pasting an application of their own is unchanged: no box they
  // cannot tick, and nothing offered to the workspace on their behalf.
  starts.length = 0;
  const mem = await open(true, undefined, [], false);
  await mem.waitForTimeout(700);
  await mem.click('#btnTools');
  await mem.click('[data-mcp-open]');
  await mem.waitForTimeout(250);
  await mem.click('[data-mcp-pick="gmail"]');
  await mem.waitForTimeout(300);
  r.ok('a member is not offered the box at all', await mem.evaluate(() => {
    const box = document.querySelector('[data-mcp-own-share]');
    return box.closest('.mcp-check').hidden && !box.checked;
  }));
  await mem.fill('[data-mcp-own-id]', 'their-own-app');
  await mem.click('[data-mcp-own-go]');
  await mem.waitForTimeout(600);
  r.test('...and their sign-in offers nothing to the workspace', () => {
    r.eq(starts.length, 1);
    r.eq(starts[0].client_id, 'their-own-app');
    r.eq(starts[0].share_client, false);
  });
  await mem.close();

  // With one saved, nobody is asked for anything: the tile is an ordinary
  // sign-in rather than a form asking for somebody else's secret.
  starts.length = 0;
  const ws = await open(true, undefined, [{ ...WS_CLIENT }]);
  await ws.waitForTimeout(700);
  await ws.click('#btnTools');
  await ws.click('[data-mcp-open]');
  await ws.waitForTimeout(250);
  r.ok('a vendor with a saved application says so on its tile',
    /workspace app/i.test(await ws.textContent('[data-mcp-pick="gmail"]')));
  r.ok('...and the form is not what the tile opens', await ws.evaluate(() =>
    document.querySelector('[data-mcp-view="own-client"]').hidden));
  await ws.click('[data-mcp-pick="gmail"]');
  await ws.waitForTimeout(600);
  r.test('...pressing it starts a sign-in with no client id of its own', () => {
    r.eq(starts.length, 1);
    r.eq(starts[0].slug, 'gmail');
    r.eq(starts[0].client_id, undefined);
  });
  await ws.close();

  // Replacing or removing it: reached by its own link, because the tile now
  // signs in.
  const mg = await open(true, undefined, [{ ...WS_CLIENT }]);
  await mg.waitForTimeout(700);
  await mg.click('#btnTools');
  await mg.click('[data-mcp-open]');
  await mg.waitForTimeout(250);
  r.ok('the saved application has a link of its own', await mg.isVisible('[data-mcp-own-manage="gmail"]'));
  await mg.click('[data-mcp-own-manage="gmail"]');
  await mg.waitForTimeout(300);
  r.ok('...which opens the form that holds it', await mg.evaluate(() =>
    !document.querySelector('[data-mcp-view="own-client"]').hidden));
  r.ok('...showing only the end of the client id, and no secret', await mg.evaluate(() => {
    const line = document.querySelector('[data-mcp-own-saved]');
    return !line.hidden
      && /\u2026/.test(line.textContent)
      && !/workspace-app/.test(line.textContent)
      && !/secret/i.test(line.textContent);
  }));
  await mg.click('[data-mcp-own-forget="gmail"]');
  await mg.waitForTimeout(600);
  r.test('removing it asks the database, by slug', async () =>
    r.eq(await mg.evaluate(() => JSON.stringify(window.__forgets || [])), '[{"p_slug":"gmail"}]'));
  await mg.click('[data-mcp-view="own-client"] [data-mcp-close]');
  await mg.click('[data-mcp-open]');
  await mg.waitForTimeout(300);
  r.ok('...and the tile goes back to asking for one',
    /your it sets it up/i.test(await mg.textContent('[data-mcp-pick="gmail"]')));
  await mg.close();

  // ── 7. the press says something while it waits ─────────────────────────
  //
  // The defect Blake hit on the first day: starting a sign-in is several
  // round trips to the vendor, nothing changed on the tile, and the failure
  // line was rendered BEHIND this overlay -- so a slow vendor and a broken
  // button looked identical.
  const slow = await open(true);
  await slow.waitForTimeout(700);
  let release;
  await slow.context().route('**/functions/v1/mcp-oauth-start', async (route) => {
    await new Promise((resolve) => { release = resolve; });
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The vendor did not answer.' }) });
  });
  await slow.click('#btnTools');
  await slow.click('[data-mcp-open]');
  await slow.waitForTimeout(250);
  await slow.click('[data-mcp-pick="resend"]');
  await slow.waitForTimeout(400);
  r.ok('the tile shows it is working', await slow.evaluate(() =>
    document.querySelector('[data-mcp-pick="resend"]').classList.contains('is-working')));
  r.ok('...and says which vendor it is opening, inside the overlay', await slow.evaluate(() => {
    const line = document.querySelector('[data-mcp-say]');
    return !line.hidden && /Opening Resend/i.test(line.textContent);
  }));
  if (release) release();
  await slow.waitForTimeout(600);
  r.ok('a refusal is reported where the person is looking', await slow.evaluate(() => {
    const line = document.querySelector('[data-mcp-say]');
    return !line.hidden && /did not answer/i.test(line.textContent);
  }));
  r.ok('...and the tile is pressable again', await slow.evaluate(() =>
    !document.querySelector('[data-mcp-pick="resend"]').classList.contains('is-working')));
  await slow.close();

  // ── 7b. a server that refuses the credential ───────────────────────────
  // Live, 2026-12-07: monday.com was reached at the WRONG ADDRESS -- its web
  // login, which knows nothing about bearer tokens -- and answered 401. The
  // row went on saying Connected, and the one line a person could act on was
  // printed twice, in two different wordings, both carrying "--".
  const ref = await open(true);
  await ref.waitForTimeout(700);
  await ref.click('#btnTools');
  await ref.waitForTimeout(200);
  // The runner records the refusal on the connection and answers with the
  // same plain line the row will carry. Both halves are faked here exactly
  // as the function writes them.
  await ref.route('**/functions/v1/silo-action-run', async (route) => {
    await ref.evaluate(() => {
      const row = (window.__FIXTURE_TABLES__.silo_mcp_connections_v || [])
        .find((c) => c.id === 'c1');
      if (row) { row.needs_reauth = true; row.last_error = 'Sign in again to reconnect this app.'; }
    });
    return route.fulfill({
      status: 502, contentType: 'application/json',
      body: JSON.stringify({ ok: false, error: 'Sign in again to reconnect this app.' }),
    });
  });
  await ref.click('[data-mcp-row="c1"] [data-mcp-tools]');
  await ref.waitForTimeout(700);

  const after = await ref.evaluate(() => {
    const row = document.querySelector('[data-mcp-row="c1"]');
    return {
      pills: [...row.querySelectorAll('.bcn-pill')].map((p) => p.textContent.trim()),
      errors: [...row.querySelectorAll('.mcp-row-err')].map((e) => e.textContent.trim()),
      buttons: [...row.querySelectorAll('button')].map((b) => b.textContent.trim()),
    };
  });
  r.ok('a refused connection stops reading as Connected',
    !after.pills.includes('Connected') && after.pills.includes('Sign in again'));
  r.ok('...and offers a sign-in instead of a tool chooser',
    after.buttons.includes('Sign in') && !after.buttons.includes('Tools'));
  r.test('the reason is said once, not twice', () => r.eq(after.errors.length, 1));
  r.ok('...in one plain line, with no developer punctuation',
    after.errors[0] === 'Sign in again to reconnect this app.');
  await ref.close();

  // ── 7c. the press never reached the server ─────────────────────────────
  // Review cycle 1, #1568: a thrown fetch or a body that is not JSON records
  // NOTHING on the connection, so a refresh redraws a healthy row and the
  // press would look like it did nothing at all.
  const down = await open(true);
  await down.waitForTimeout(700);
  await down.click('#btnTools');
  await down.waitForTimeout(200);
  await down.route('**/functions/v1/silo-action-run', (route) => route.abort('failed'));
  await down.click('[data-mcp-row="c1"] [data-mcp-tools]');
  await down.waitForTimeout(700);

  const offline = await down.evaluate(() => {
    const row = document.querySelector('[data-mcp-row="c1"]');
    return {
      pills: [...row.querySelectorAll('.bcn-pill')].map((p) => p.textContent.trim()),
      errors: [...row.querySelectorAll('.mcp-row-err')].map((e) => e.textContent.trim()),
    };
  });
  r.ok('a press that never reached the server still says something',
    offline.errors.length === 1 && offline.errors[0].length > 0);
  r.ok('...and does not claim the credential was refused',
    !/sign in again/i.test(offline.errors[0]) && !offline.pills.includes('Sign in again'));
  await down.close();

  // ── 7d. what the APP says about each tool, beside what was chosen ──────
  // Blake ticked 9 reads and one write on monday by hand, from 74 tools whose
  // names are all the clue there was. A server that publishes annotations is
  // saying which of its own tools only read -- shown here, and moved onto the
  // ticks only when a person presses for it, because 74 choices must not be
  // rewritten by something SILO read from a server.
  const says = await open(true);
  await says.waitForTimeout(700);
  await says.click('#btnTools');
  await says.waitForTimeout(200);
  await says.route('**/functions/v1/silo-action-run', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      label: 'Tracker',
      tools: [
        { name: 'get_items', description: 'read items', allowed: true, may_write: true, says: 'reads', says_read_only: true },
        { name: 'create_item', description: 'make one', allowed: true, may_write: false, says: 'changes something', says_read_only: false },
        { name: 'delete_item', description: 'remove one', allowed: false, may_write: false, says: 'changes something, cannot be undone', says_read_only: false },
      ],
      as_of: '2026-12-07T00:00:00Z',
    }),
  }));
  await says.click('[data-mcp-row="c1"] [data-mcp-tools]');
  await says.waitForTimeout(700);

  const labels = await says.evaluate(() => [...document.querySelectorAll('[data-mcp-says]')]
    .map((e) => `${e.dataset.mcpSays}:${e.textContent.trim()}`));
  r.test('every tool the app labelled carries its label', () => r.eq(labels.length, 3));
  r.ok('...saying which ones only read', labels.includes('get_items:reads, the app says'));
  r.ok('...and which cannot be undone',
    labels.includes('delete_item:changes something, cannot be undone, the app says'));

  const before = await says.evaluate(() => ({
    on: [...document.querySelectorAll('[data-mcp-tool]')].filter((b) => b.checked).map((b) => b.dataset.mcpTool),
    writes: [...document.querySelectorAll('[data-mcp-write]')].filter((b) => b.checked).map((b) => b.dataset.mcpWrite),
  }));
  r.ok('what the person chose is shown as they left it',
    before.writes.includes('get_items') && !before.writes.includes('create_item'));

  await says.click('[data-mcp-row="c1"] [data-mcp-derive]');
  await says.waitForTimeout(250);
  const after2 = await says.evaluate(() => ({
    on: [...document.querySelectorAll('[data-mcp-tool]')].filter((b) => b.checked).map((b) => b.dataset.mcpTool),
    writes: [...document.querySelectorAll('[data-mcp-write]')].filter((b) => b.checked).map((b) => b.dataset.mcpWrite),
  }));
  r.ok('the press moves the labels onto the write ticks',
    !after2.writes.includes('get_items') && after2.writes.includes('create_item'));
  r.test('...and never changes which tools are switched ON',
    () => r.eq(after2.on.join(','), before.on.join(',')));
  await says.close();

  // ── 7c. a vendor that will not sign SILO in ────────────────────────────
  //
  // Measured 2026-12-09: ApparelMagic's authorize endpoint refuses SILO's
  // client document outright and says to use an API key instead. So the press
  // must go straight to the key form -- a sign-in started here could only end
  // at their refusal, in their browser, where SILO would never see it.
  starts.length = 0;
  const key = await open(true);
  // A PAGE route, which wins over the blocking one section 7 left on the
  // context.
  await key.route('**/functions/v1/mcp-oauth-start', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    starts.push(body);
    return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ code: 'no_oauth', error: 'That server offers no sign-in.' }) });
  });
  await key.waitForTimeout(700);
  await key.click('#btnTools');
  await key.click('[data-mcp-open]');
  await key.waitForTimeout(250);
  r.ok('a key vendor says so on its tile',
    /your own key/i.test(await key.textContent('[data-mcp-pick="apparelmagic"]')));
  await key.click('[data-mcp-pick="apparelmagic"]');
  await key.waitForTimeout(400);
  r.ok('pressing it opens the key form', await key.evaluate(() =>
    !document.querySelector('[data-mcp-view="paste"]').hidden));
  r.test('and no sign-in was started for it', () => r.eq(starts.length, 0));
  const filled = await key.evaluate(() => ({
    label: document.querySelector('[data-mcp-paste-label]').value,
    url: document.querySelector('[data-mcp-paste-url]').value,
    token: document.querySelector('[data-mcp-paste-token]').value,
    docs: document.querySelector('[data-mcp-paste-docs]').hidden
      ? null : document.querySelector('[data-mcp-paste-docs]').getAttribute('href'),
    note: document.querySelector('[data-mcp-paste-note]').textContent,
  }));
  r.test('the vendor is filled in, so the only thing to do is paste',
    () => r.eq(filled.label + ' ' + filled.url, 'ApparelMagic https://api.apparelmagic.com/mcp'));
  r.test('...with nothing left in the token box', () => r.eq(filled.token, ''));
  r.test('...and a link to where the key is made',
    () => r.eq(filled.docs, 'https://apparelmagic.example/keys'));
  r.ok('...saying it is their own key', /key you make in your own/i.test(filled.note));

  // An empty box must not fall through to a sign-in: this vendor has none.
  await key.click('[data-mcp-paste-go]');
  await key.waitForTimeout(300);
  r.test('pressing Add with no key starts no sign-in', () => r.eq(starts.length, 0));
  r.ok('...and says to paste the key, inside the overlay', await key.evaluate(() => {
    const line = document.querySelector('[data-mcp-say]');
    return !line.hidden && /paste the key/i.test(line.textContent);
  }));

  await key.fill('[data-mcp-paste-token]', 'am-key-123');
  await key.click('[data-mcp-paste-go]');
  await key.waitForTimeout(400);
  const saved = await key.evaluate(() => (window.__saves || [])[0] || null);
  r.ok('a pasted key is saved against that vendor’s own address',
    !!saved && saved.p_server_url === 'https://api.apparelmagic.com/mcp' && saved.p_auth_token === 'am-key-123');
  r.test('...with no sign-in attempted at any point', () => r.eq(starts.length, 0));

  // The refusal names the vendor only while the form still points at it.
  // Replace the address with your own server and the empty-token press must
  // go back to trying a sign-in, not keep refusing in that vendor's name.
  // Found in review cycle 2.
  await key.click('[data-mcp-open]');
  await key.waitForTimeout(200);
  await key.click('[data-mcp-pick="apparelmagic"]');
  await key.waitForTimeout(300);
  await key.fill('[data-mcp-paste-url]', 'https://mcp.internal.example/mcp');
  await key.fill('[data-mcp-paste-label]', 'Our own');
  starts.length = 0;
  await key.click('[data-mcp-paste-go]');
  await key.waitForTimeout(600);
  r.ok('changing the address stops the refusal naming that vendor',
    starts.some((b) => b.server_url === 'https://mcp.internal.example/mcp'));
  await key.click('[data-mcp-view="paste"] [data-mcp-close]');

  // A DIFFERENT vendor's refusal must not leave the LAST one's address in the
  // form. Keeping the fields on any message at all did exactly that: press a
  // key vendor, go back, press a vendor with no sign-in, and a key pasted
  // under that vendor's message would have gone to the first company. Found
  // in review.
  starts.length = 0;
  await key.click('[data-mcp-open]');
  await key.waitForTimeout(200);
  await key.click('[data-mcp-pick="linear"]');
  await key.waitForTimeout(600);
  r.ok('a refusal for one vendor never leaves another’s address in the form', await key.evaluate(() =>
    !document.querySelector('[data-mcp-view="paste"]').hidden
    && document.querySelector('[data-mcp-paste-url]').value === ''
    && document.querySelector('[data-mcp-paste-label]').value === ''));
  await key.click('[data-mcp-view="paste"] [data-mcp-close]');

  // And the escape hatch is unchanged: by-URL opens an EMPTY form.
  await key.click('[data-mcp-open]');
  await key.waitForTimeout(200);
  await key.click('[data-mcp-view="directory"] [data-mcp-paste]');
  await key.waitForTimeout(250);
  const blank = await key.evaluate(() => ({
    label: document.querySelector('[data-mcp-paste-label]').value,
    url: document.querySelector('[data-mcp-paste-url]').value,
    docs: document.querySelector('[data-mcp-paste-docs]').hidden,
  }));
  r.ok('adding a server by URL still opens an empty form',
    blank.label === '' && blank.url === '' && blank.docs === true);
  await key.close();

  // ── 7d. re-keying a connection whose key ran out ───────────────────────
  //
  // ApparelMagic keys can be given an expiry. An expired one is a 401, which
  // marks the connection as needing a sign-in -- and the only button the row
  // then offers is Sign in, which for this vendor can only reach their "this
  // app is not set up to connect" page. Found in review: without this the
  // only way back would be Remove, losing the tools chosen on it.
  const rekey = await open(true);
  // A PAGE route, which wins over the context one: section 7 left a handler
  // on the context that blocks until it is released, and it would hold this
  // press for ever.
  await rekey.route('**/functions/v1/mcp-oauth-start', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    starts.push(body);
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'needs_key', error: 'ApparelMagic does not let SILO sign you in. Make a new key in your own ApparelMagic account and paste it here instead.' }) });
  });
  await rekey.waitForTimeout(700);
  await rekey.click('#btnTools');
  await rekey.waitForTimeout(250);
  r.ok('the expired key asks to be signed in again', await rekey.evaluate(() =>
    !!document.querySelector('[data-mcp-row="c3"] [data-mcp-signin]')));
  await rekey.click('[data-mcp-row="c3"] [data-mcp-signin]');
  await rekey.waitForTimeout(600);
  r.ok('...and the connection it names is the one being re-keyed',
    starts.some((b) => b.connection_id === 'c3'));
  r.ok('pressing it opens the key form, not the vendor', await rekey.evaluate(() =>
    !document.querySelector('[data-mcp-view="paste"]').hidden));
  r.ok('...filled in from the connection itself', await rekey.evaluate(() =>
    document.querySelector('[data-mcp-paste-label]').value === 'ApparelMagic'
    && document.querySelector('[data-mcp-paste-url]').value === 'https://api.apparelmagic.com/mcp'));
  await rekey.fill('[data-mcp-paste-token]', 'am-key-456');
  await rekey.click('[data-mcp-paste-go]');
  await rekey.waitForTimeout(400);
  const rekeyed = await rekey.evaluate(() => (window.__saves || [])[0] || null);
  r.ok('the new key is saved onto that same connection',
    !!rekeyed && rekeyed.p_id === 'c3' && rekeyed.p_auth_token === 'am-key-456');
  r.ok('...keeping the tools chosen on it', !!rekeyed
    && JSON.stringify(rekeyed.p_tool_allowlist) === JSON.stringify(['list_orders'])
    && rekeyed.p_enabled === true);
  await rekey.close();

  // ── 7e. a docs link the page will not follow ───────────────────────────
  //
  // docs_url is the one catalog value this page puts in an href, and every
  // other value a row carries is refused unless it is what it claims to be.
  const hostileDocs = CATALOG.map((c) => (c.slug === 'apparelmagic'
    ? { ...c, docs_url: 'javascript:window.__pwned = 1' } : c));
  const evil = await suite.open('/v2/silo-chat.html', {
    silo_mcp_catalog_v: hostileDocs,
    silo_mcp_connections_v: CONNECTIONS,
  }, {
    rpc: { silo_actions_enabled: () => true },
    ready: () => !!document.getElementById('input'),
  });
  await evil.waitForTimeout(700);
  await evil.click('#btnTools');
  await evil.click('[data-mcp-open]');
  await evil.waitForTimeout(250);
  await evil.click('[data-mcp-pick="apparelmagic"]');
  await evil.waitForTimeout(400);
  r.ok('a docs link that is not an https address is not rendered at all', await evil.evaluate(() => {
    const a = document.querySelector('[data-mcp-paste-docs]');
    return a.hidden && !a.getAttribute('href');
  }));
  await evil.close();

  // ── 8. Escape closes it ────────────────────────────────────────────────
  await fb.keyboard.press('Escape');
  await fb.waitForTimeout(250);
  r.ok('Escape closes the overlay', !(await fb.evaluate(() =>
    document.getElementById('mcpBackdrop').classList.contains('open'))));
  await fb.close();

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
