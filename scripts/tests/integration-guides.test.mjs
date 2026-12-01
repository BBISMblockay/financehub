/* Integration setup guides (v2/integration-guides.js).
 *
 * Proven:
 *   1. The Shopify own-app guide lists PUBLIC_SCOPES plus read_all_orders -- shopify-connect-dev-app
 *      refuses a token missing one, so a guide that drifts walks a store owner
 *      into a refusal.
 *   2. Every guide renders, has numbered steps, and links only to https.
 *   3. A live ctx value (Redo's webhook URL) becomes a copy chip and never
 *      reaches the HTML unescaped; without ctx there is no chip at all.
 *   4. Integrations loads the module and its CSS, and every data-guide on the
 *      page names a guide that exists.
 *
 * Run: node scripts/tests/integration-guides.test.mjs
 * Mutations: GUIDES_MUTATION=scope-drift (a Shopify scope dropped),
 * no-pages-show-list, no-all-orders, all-orders-first (read_all_orders asked for in the
 * first version, which Shopify rejects), remedy-ignores-method (Dev Dashboard advice for
 * every connection type) and faq-request-access (the dead-end access request is back)
 * must each fail. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PUBLIC_SCOPES } from '../lib/shopify-auth-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const mutation = process.env.GUIDES_MUTATION || '';
assert.ok(['', 'scope-drift', 'no-pages-show-list', 'no-all-orders', 'all-orders-first', 'remedy-ignores-method', 'faq-request-access', 'null-is-legacy', 'token-guide-capped'].includes(mutation), `Unknown mutation ${mutation}`);

let src = read('v2/integration-guides.js');
if (mutation === 'scope-drift') src = src.replace("    'read_publications',\n", '');
if (mutation === 'no-all-orders') src = src.replace(".concat(['read_all_orders'])", '');
if (mutation === 'all-orders-first') src = src.replace("label: 'Copy scopes', value: SHOPIFY_SCOPES.join(',')", "label: 'Copy scopes', value: SHOPIFY_OWN_APP_SCOPES.join(',')");
if (mutation === 'remedy-ignores-method') src = src.replace("if (authMethod === 'client_credentials') {", 'if (true) {');
if (mutation === 'faq-request-access') src = src.replace('(Shopify accepts it once the app is installed; there is no access request to submit)', '(request access if Shopify asks)');
if (mutation === 'null-is-legacy') src = src.replace("if (authMethod === 'manual_token') {", 'if (authMethod === \'manual_token\' || !authMethod) {');
if (mutation === 'token-guide-capped') src = src.replace("          scopes: SHOPIFY_OWN_APP_SCOPES,\n          note: '<strong>Include", "          scopes: SHOPIFY_SCOPES,\n          note: '<strong>Include");
if (mutation === 'no-pages-show-list') src = src.replace("['pages_show_list', ", '[');
const sandbox = { window: {} };
vm.runInNewContext(src, sandbox);
const G = sandbox.window.SiloIntegrationGuides;
assert.ok(G, 'window.SiloIntegrationGuides defined');

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('ok -', name); };

t('Shopify scopes equal PUBLIC_SCOPES', () => {
  assert.deepEqual([...G.SHOPIFY_SCOPES].sort(), [...PUBLIC_SCOPES].sort());
  // The own-app route carries every READ of PUBLIC_SCOPES. write_discounts is
  // deliberately NOT in its base list: a store's own app grants the one write
  // only if it uses Affiliate Studio, which is the separate optional step.
  for (const s of PUBLIC_SCOPES) {
    if (s === 'write_discounts') continue;
    assert.ok(G.SHOPIFY_OWN_APP_SCOPES.includes(s), `own-app route includes ${s}`);
  }
  assert.ok(!G.SHOPIFY_OWN_APP_SCOPES.includes('write_discounts'),
    'the own-app base list stays read-only; the write is its own opt-in step');
  // A duplicated scope is pasted into Shopify as a duplicate, so every list a
  // merchant copies must be unique.
  for (const [name, list] of [
    ['SHOPIFY_SCOPES', G.SHOPIFY_SCOPES],
    ['SHOPIFY_OWN_APP_SCOPES', G.SHOPIFY_OWN_APP_SCOPES],
    ['SHOPIFY_AFFILIATE_SCOPES', G.SHOPIFY_AFFILIATE_SCOPES],
  ]) {
    assert.equal(new Set(list).size, list.length, `${name} has a duplicate scope`);
  }
  assert.ok(G.SHOPIFY_AFFILIATE_SCOPES.includes('write_discounts'),
    'the affiliate opt-in list is the one that adds the write');
});

t('Meta Ads guide runs Business app before system user hub', () => {
  const steps = G.resolve('meta_ads', {}).steps;
  assert.match(steps[0].title, /Business app/i);
  assert.ok(steps[0].links && steps[0].links.length >= 2, 'app step links to Developers + portfolio Apps');
  assert.match(steps[1].title, /System users/i);
  assert.match(steps[3].title, /Assign the app and ad account/i);
  assert.match(steps[4].title, /Generate and copy/i);
});

t('Meta Ads guide uses verified Business settings deep links', () => {
  const html = G.render('meta_ads', {});
  for (const u of [
    G.META_SYSTEM_USERS,
    G.META_PORTFOLIO_APPS,
    G.META_DEVELOPERS_APPS,
    G.META_BUSINESS_SETTINGS,
    G.META_SYSTEM_USER_HELP,
  ]) {
    assert.ok(html.includes(u), `render includes ${u}`);
  }
});

t('Meta organic scopes include pages_show_list (Test lists Pages via /me/accounts)', () => {
  for (const s of ['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_manage_insights']) {
    assert.ok(G.META_ORGANIC_SCOPES.includes(s), `organic scope ${s}`);
  }
  const extra = G.resolve('meta_ads', {}).extra.steps[0];
  assert.ok(extra.scopes.includes('pages_show_list'), 'the guide step shows it');
});

t('every guide renders with steps and https-only links', () => {
  for (const key of G.keys()) {
    const g = G.resolve(key, {});
    assert.ok(g.title && g.summary && g.steps.length >= 3, `${key} has content`);
    const html = G.render(key, {});
    assert.ok(html.includes('class="ig-steps"'), `${key} renders steps`);
    for (const m of html.matchAll(/href="([^"]+)"/g)) assert.match(m[1], /^https:\/\//, `${key} link ${m[1]}`);
    const all = g.steps.concat(g.extra ? g.extra.steps : []);
    for (const s of all) {
      if (s.link) assert.match(s.link.href, /^https:\/\//);
      for (const L of s.links || []) assert.match(L.href, /^https:\/\//);
    }
  }
  assert.equal(G.render('nope', {}), '');
  assert.equal(G.resolve('nope'), null);
});

t('the own-app route asks for read_all_orders (full history backfill)', () => {
  // Every READ of PUBLIC_SCOPES plus read_all_orders. The write is not here:
  // a store's own app grants it only through the Affiliate Studio step.
  assert.deepEqual([...G.SHOPIFY_OWN_APP_SCOPES].sort(),
    [...PUBLIC_SCOPES.filter((x) => x !== 'write_discounts'), 'read_all_orders'].sort());
  assert.deepEqual([...G.SHOPIFY_AFFILIATE_SCOPES].sort(),
    [...PUBLIC_SCOPES, 'read_all_orders'].sort(), 'the opt-in list is the own-app list plus the write');
  // Shopify rejects read_all_orders on a brand-new app, so the guide creates the
  // app without it and adds it in a later version. The first scoped step must
  // leave it out; the last one must carry it.
  const scoped = G.resolve('shopify_dev_app', {}).steps.filter((s) => s.copy);
  const first = scoped[0];
  const step = scoped[scoped.length - 1];
  assert.ok(scoped.length >= 2, 'scopes are added across two versions');
  // The one verified order: install BEFORE adding read_all_orders, then install again.
  const steps = G.resolve('shopify_dev_app', {}).steps;
  const installAt = steps.findIndex((st) => /^Install the app/.test(st.title));
  assert.ok(installAt > steps.indexOf(first) && installAt < steps.indexOf(step), 'install sits between the two versions');
  assert.match(step.body, /Install app<\/strong> again/);
  assert.ok(!first.copy[0].value.split(',').includes('read_all_orders'), 'not in the first version');
  assert.deepEqual(first.copy[0].value.split(',').sort(), [...PUBLIC_SCOPES].sort(), 'first version is the public set');
  assert.ok(step.scopes.includes('read_all_orders'), 'listed in the step');
  assert.ok(step.copy[0].value.split(',').includes('read_all_orders'), 'in Copy all scopes');
  const page = read('v2/integrations.html');
  assert.match(page, /historyDays > 60 && granted\.length && !granted\.includes\('read_all_orders'\)/, 'import warns first');
});

t('the own-app guide never sends the owner to an access request', () => {
  // A store-owned Dev Dashboard app has no access-request form; the scope is
  // added in a later version. Steps, notes and troubleshooting all say so.
  const g = G.resolve('shopify_dev_app', {});
  const text = JSON.stringify({ steps: g.steps, troubleshooting: g.troubleshooting });
  assert.doesNotMatch(text, /request access|submit the request|submit a request/i);
  const faq = g.troubleshooting.find((f) => /60 days/.test(f.q));
  assert.match(faq.a, /New version/);
  assert.match(faq.a, /Install app<\/strong> again/);
});

t('the read_all_orders fix depends on whose app the connection uses', () => {
  const own = G.allOrdersRemedy('client_credentials');
  assert.equal(own.guide, 'shopify_dev_app');
  assert.match(own.text, /New version/);
  assert.match(own.text, /Install app again/);
  // SILO's public app: the store cannot add the scope, so no Dev Dashboard steps.
  const pub = G.allOrdersRemedy('oauth');
  assert.equal(pub.guide, 'shopify_dev_app');
  assert.doesNotMatch(pub.text, /New version|Install app again/);
  // An OAuth store cannot switch itself: shopify-connect-dev-app refuses a row
  // connected another way, and Remove fails once orders exist. Support, not self-serve.
  assert.doesNotMatch(pub.text, /connect this store|reconnect/i);
  assert.match(pub.text, /SILO support/);
  // Legacy admin custom app: only an explicit manual_token.
  const legacy = G.allOrdersRemedy('manual_token');
  assert.equal(legacy.guide, 'shopify_token');
  assert.match(legacy.text, /Develop apps/);
  assert.doesNotMatch(legacy.text, /Dev Dashboard|New version/);
  // NULL predates the column (no backfill) and may be OAuth or a token, so it
  // names both routes rather than guessing the legacy one.
  for (const m of [null, undefined, '', 'something_new']) {
    const unknown = G.allOrdersRemedy(m);
    assert.notEqual(unknown.guide, 'shopify_token', String(m));
    assert.match(unknown.text, /Develop apps/, String(m));
    assert.match(unknown.text, /New version/, String(m));
    assert.doesNotMatch(unknown.text, /reconnect/i, String(m));
  }
  for (const k of ['shopify_dev_app', 'shopify_token']) assert.ok(G.GUIDES[k], k);
  // Every guide a remedy opens actually tells the reader to add read_all_orders.
  for (const m of ['client_credentials', 'oauth', 'manual_token', null]) {
    const g = G.resolve(G.allOrdersRemedy(m).guide, {});
    assert.match(JSON.stringify({ steps: g.steps, troubleshooting: g.troubleshooting }), /read_all_orders/, String(m));
  }
  const tok = G.resolve('shopify_token', {});
  // The required access step itself, not the optional discounts step that follows it.
  assert.ok((tok.steps.find((st) => st.title === 'Check its access')?.scopes || []).includes('read_all_orders'), 'token guide lists read_all_orders');
  const disc = tok.steps.find((st) => /discount codes/i.test(st.title));
  assert.ok(disc && disc.scopes.includes('write_discounts') && /optional/i.test(disc.title), 'token guide offers write_discounts as an optional step');
  // Both Integrations warnings take the text and guide from allOrdersRemedy.
  const page = read('v2/integrations.html');
  assert.match(page, /allOrdersRemedy\?\.\(row\?\.auth_method\)/, 'store-row banner');
  assert.match(page, /allOrdersRemedy\?\.\(conn\?\.auth_method\)/, 'history-import confirm');
  assert.match(page, /data-guide="\$\{escHtml\(remedy\.guide\)\}"/, 'banner opens the matching guide');
});

t('ctx values are copy chips, escaped, and absent without ctx', () => {
  const evil = 'https://x.supabase.co/functions/v1/redo-webhook/"><img src=x onerror=alert(1)>';
  const html = G.render('redo', { redoWebhookUrl: evil });
  assert.ok(!html.includes('<img'), 'no raw markup from ctx');
  assert.ok(Object.values(G.copyValues('redo', { redoWebhookUrl: evil })).includes(evil));
  assert.deepEqual(Object.keys(G.copyValues('redo', {})), []);
  assert.ok(!G.render('redo', {}).includes('data-copy'));
});

t('Integrations loads the guides and every opener names a real guide', () => {
  const page = read('v2/integrations.html');
  assert.ok(page.includes('<script src="integration-guides.js"></script>'));
  assert.ok(page.includes('href="integration-guides.css"'));
  assert.match(page, /href="integration-setup-guides\.pdf"/, 'setup guide PDF linked from header');
  assert.match(page, /download="SILO-integration-setup-guides\.pdf"/, 'download filename set');
  // Literal openers only: the 60-day banner's guide is computed by
  // allOrdersRemedy(), whose keys are checked in their own test.
  const keys = [...page.matchAll(/data-guide="([^"$]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 5, 'openers present');
  for (const k of keys) assert.ok(G.GUIDES[k], `guide ${k} exists`);
  for (const k of ['shopify_dev_app', 'shopify_token', 'meta_ads', 'redo']) assert.ok(keys.includes(k), `${k} reachable`);
});

t('onboarding print document includes every side-drawer guide', () => {
  // Derived, not a count: the document's whole job is to be EVERY guide, so a
  // guide added to the side drawer and forgotten here is the failure to catch.
  // A hardcoded number only ever says somebody updated the number.
  assert.deepEqual(
    [...G.ONBOARDING_PRINT_ORDER.map((o) => o.key)].sort(),
    [...G.keys()].sort(),
    'the print document covers every guide, and names no guide that does not exist');
  const html = G.renderOnboardingDocument({}, { generatedOn: '2026-10-05' });
  assert.match(html, /Integration setup guides/);
  assert.ok(html.includes('ig-print-cover'), 'print layout');
  assert.ok(!html.includes('data-copy'), 'print uses text, not copy chips');
  for (const { key, section } of G.ONBOARDING_PRINT_ORDER) {
    assert.ok(html.includes(`id="guide-${key}"`), `guide anchor ${key}`);
    const needle = section.includes('&') ? section.replace(/&/g, '&amp;') : section;
    assert.ok(html.includes(needle), `section ${section}`);
  }
  for (const key of G.keys()) {
    const g = G.resolve(key, {});
    const chunk = G.renderGuidePrint(key, {});
    assert.ok(chunk.includes(g.title), `${key} print renders title`);
  }
});

console.log(`\n${passed} passed`);
