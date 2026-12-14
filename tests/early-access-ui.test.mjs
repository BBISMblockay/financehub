import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';

const source = readFileSync(new URL('../assets/landing/early-access.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../demo.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../assets/landing/early-access.css', import.meta.url), 'utf8');

test('home and shared config retain their explicit baselines', () => {
  // Pin intentional homepage/config bytes so shallow CI needs no git history. A demo
  // change must never silently replace the user's existing homepage/router.
  const unchanged = {
    // Public product/company overview intentionally expanded for developer verification.
    // Deliberately changed 2026-10-30: site icon link, so get-silo.com and the MCP connector show SILO's mark.
    // Deliberately changed 2026-11-28: get-silo.com's home page became the Marketing /
    // Affiliate Studio landing (PR #1423 shipped it at /landing-v2.html; Blake: "okay promote it").
    // The auth router half -- the first-paint data-mode decision, #router and its module -- is
    // carried over unchanged; only the landing half was replaced, and /landing-v2.html is now a
    // stub redirect to /.
    // Deliberately changed 2026-11-13: get-silo.com index uses the early-access landing (like
    // redo-welcome/demo) and the public intake form instead of the invitation-only onboarding link.
    // Auth router (#router, data-mode script, signed-in redirect) is unchanged in purpose.
    // Deliberately changed 2026-12-01: Google Tag Manager (container GTM-WH625M86) on the
    // public pages, loaded from /assets/analytics/gtm.js. The app stays untagged.
    'index.html': 'e9dccc505ec1a2e31bf24b91eb47a72d4f9d569bb634a05d7ebd9b44b7965c5f',
    // Deliberately changed 2026-10-14: MFA_ENROLLMENT_OPEN opens two-step login setup.
    // Deliberately changed 2026-11-13: COMPANY_CACHE_VERSION, so a tab holding a company
    // cached before entities.meta started driving the sidebar re-reads it once.
    // Deliberately changed 2026-12-01: COMPANY_CACHE_VERSION again, for
    // entities.meta.beta_integrations -- a tab that cached its company before the
    // workspace was opted in to an unlaunched integration kept hiding the card.
    // Deliberately changed 2026-12-04: loginUrl()/gotoLogin(), so a signed-out
    // visitor is sent to login carrying the page they asked for. 32 pages
    // redirected to a bare /pages/login.html and lost the deep link.
    // Deliberately changed 2026-12-14: twoStepUrl() and the two-step gate, one
    // fetch wrapper installed here for every page, so a member whose workspace
    // requires two-step is sent to /v2/two-step.html instead of watching the
    // page fail. The server is what refuses them (20261214210000).
    'pages/config.js': '87f7a22f964e80b170a42ce679ea67527a7b17e824fb284d53a3f6dc1156e089',
  };
  for (const [file, hash] of Object.entries(unchanged)) {
    const bytes = readFileSync(new URL('../' + file, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, file);
  }
});

test('demo is standalone for all visitors, with no auth/session router or home redirect', () => {
  assert.match(html, /<html[^>]*data-mode="landing"/);
  assert.match(html, /<body class="lp-demo-page">/);
  assert.match(html, /bcn-card lp-connects/);
  assert.match(html, /bcn-card lp-feature/);
  assert.doesNotMatch(html, /fonts\.googleapis\.com/);
  assert.match(html, /href="\/pages\/login\.html">Sign in<\/a>/);
  assert.doesNotMatch(html, /id="router"|type="module"|getSession|createClient|location\.replace|location\.href|http-equiv="refresh"/);
  assert.doesNotMatch(source, /getSession|createClient|location\.replace|localStorage|sessionStorage/);
  assert.match(css, /\.lp-demo-page\s*\{[^}]*margin:\s*0;/);
  assert.match(css, /\.lp-demo-page[^}]*box-sizing:\s*border-box;/);
  assert.match(css, /background:\s*var\(--bcn-bg\)/);
  assert.match(html, /\/pages\/config\.js[\s\S]*\/assets\/landing\/early-access\.js/);
});

function fixture({ mode = 'landing', config = {}, label = 'Join for early access', controllerSource = source, fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }) } = {}) {
  const listeners = {};
  const elements = {};
  function element(id, extra = {}) {
    const el = {
      id, value: '', hidden: false, disabled: false, readOnly: false, textContent: '', attributes: {},
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; },
      addEventListener(type, fn) { listeners[id + ':' + type] = fn; },
      focus() { this.focused = true; },
      ...extra,
    };
    elements[id] = el;
    return el;
  }
  element('lpInterestForm', {
    attributes: {},
    getAttribute(name) { return this.attributes[name] ?? null; },
    reportValidity() { return ['lpName', 'lpCompanyName', 'lpEmail'].every(id => elements[id].value); },
  });
  element('lpJoinButton', { disabled: true, textContent: label });
  element('lpFormStatus', { hidden: true });
  element('lpName', { value: ' Test Person ' });
  element('lpCompanyName', { value: ' Example Company ' });
  element('lpEmail', { value: ' test@example.com ' });
  element('lpWebsite');
  element('lpDemoVideo', { hidden: true });
  element('lpDemoPlaceholder');
  element('lpDemoCaption', { textContent: 'A closer look at SILO is on the way.' });
  const timers = new Map();
  let timerId = 0;
  const requests = [];
  const window = {
    __SILO_CONFIG__: { SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_ANON_KEY: 'public-fixture-key', ...config },
    location: { href: 'https://get-silo.com/demo.html', origin: 'https://get-silo.com' },
    fetch(url, options) { requests.push({ url, options }); return fetch(url, options); },
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(controllerSource, { window, document: {
    documentElement: { getAttribute: () => mode },
    getElementById: id => elements[id],
  }, URL, AbortController });
  return { elements, listeners, timers, requests, submit: () => listeners['lpInterestForm:submit']?.({ preventDefault() {} }) };
}

test('required, labelled intake fields and disabled native submission are present', () => {
  assert.match(html, /<form\b[^>]*id="lpInterestForm"[^>]*method="post"/);
  for (const [id, name, type, length] of [
    ['lpName', 'name', 'text', 120], ['lpCompanyName', 'company_name', 'text', 200], ['lpEmail', 'email', 'email', 254],
  ]) {
    assert.match(html, new RegExp(`<label[^>]+for="${id}"`));
    const input = html.match(new RegExp(`<input[^>]+id="${id}"[^>]*>`))[0];
    assert.match(input, new RegExp(`name="${name}"`));
    assert.match(input, new RegExp(`type="${type}"`));
    assert.match(input, new RegExp(`maxlength="${length}"`));
    assert.match(input, /\brequired\b/);
  }
  assert.match(html, /<button[^>]*id="lpJoinButton"[^>]*disabled/);
  assert.match(html, /id="lpFormStatus"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(html, /class="lp-honeypot"[^>]*aria-hidden="true"[^>]*inert/);
  assert.match(html, /id="lpWebsite"[^>]*name="website"[^>]*tabindex="-1"/);
});

test('router mode does not attach form or load demo media', () => {
  const f = fixture({ mode: 'router', config: { LANDING_DEMO_VIDEO_URL: '/walkthrough.mp4' } });
  assert.equal(f.elements.lpJoinButton.disabled, true);
  assert.equal(f.listeners['lpInterestForm:submit'], undefined);
  assert.equal(f.elements.lpDemoVideo.src, undefined);
});

test('empty/unsafe configuration fails closed without a request', async () => {
  for (const url of ['', null, 'http://fixture.supabase.co', 'javascript:alert(1)', 'https://user:password@fixture.supabase.co', 'https://fixture.supabase.co/?x=1']) {
    const f = fixture({ config: { SUPABASE_URL: url } });
    assert.equal(f.elements.lpJoinButton.disabled, true, String(url));
    assert.match(f.elements.lpFormStatus.textContent, /temporarily unavailable/);
    await f.submit();
    assert.equal(f.requests.length, 0);
  }
});

test('trimmed required validation precedes network and does not accept spaces', async () => {
  const f = fixture();
  f.elements.lpName.value = '   ';
  await f.submit();
  assert.equal(f.requests.length, 0);
  assert.equal(f.elements.lpJoinButton.disabled, false);
});

test('successful POST sends only intake fields, public apikey, and no session credentials', async () => {
  const f = fixture();
  await f.submit();
  assert.equal(f.requests.length, 1);
  const { url, options } = f.requests[0];
  assert.equal(url, 'https://fixture.supabase.co/functions/v1/onboarding-interest');
  assert.equal(options.method, 'POST');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.deepEqual(JSON.parse(options.body), { name: 'Test Person', company_name: 'Example Company', email: 'test@example.com', website: '' });
  assert.deepEqual(JSON.parse(JSON.stringify(options.headers)), { 'Content-Type': 'application/json', apikey: 'public-fixture-key' });
  assert.equal(options.signal instanceof AbortSignal, true);
  assert.match(f.elements.lpFormStatus.textContent, /request has been received/);
  assert.equal(f.elements.lpFormStatus.focused, true);
  assert.equal(f.elements.lpJoinButton.disabled, true);
  assert.equal(f.elements.lpJoinButton.textContent, 'Join for early access');
  assert.equal(f.elements.lpName.readOnly, true);
  assert.equal(f.timers.size, 0);
  await f.submit();
  assert.equal(f.requests.length, 1, 'a received request is not immediately re-posted');
});

test('pending request has one in-flight POST, busy status and a 15s timeout', async () => {
  let resolve;
  const f = fixture({ fetch: () => new Promise(r => { resolve = r; }) });
  const first = f.submit();
  assert.equal(f.requests.length, 1);
  assert.equal(f.elements.lpInterestForm.attributes['aria-busy'], 'true');
  assert.equal(f.elements.lpName.readOnly, true);
  assert.equal(f.elements.lpJoinButton.textContent, 'Sending…');
  assert.deepEqual([...f.timers.values()].map(t => t.ms), [15000]);
  await f.submit();
  assert.equal(f.requests.length, 1);
  resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  await first;
  assert.equal(f.elements.lpInterestForm.attributes['aria-busy'], undefined);
});

test('HTTP failures, malformed JSON and non-boolean ok preserve values and allow retry', async () => {
  const cases = [
    { ok: false, status: 500, json: async () => ({ ok: true, error: 'private database detail' }) },
    { ok: true, status: 200, json: async () => { throw new Error('json'); } },
    { ok: true, status: 200, json: async () => ({ ok: false, duplicate: true, account_exists: true }) },
    { ok: true, status: 200, json: async () => ({ ok: 'true' }) },
    { ok: true, status: 204, json: async () => null },
  ];
  for (const response of cases) {
    const f = fixture({ fetch: async () => response });
    await f.submit();
    assert.match(f.elements.lpFormStatus.textContent, /couldn’t submit/);
    assert.doesNotMatch(f.elements.lpFormStatus.textContent, /private|duplicate|account/);
    assert.equal(f.elements.lpName.value, 'Test Person');
    assert.equal(f.elements.lpCompanyName.value, 'Example Company');
    assert.equal(f.elements.lpEmail.value, 'test@example.com');
    assert.equal(f.elements.lpJoinButton.disabled, false);
    assert.equal(f.elements.lpName.readOnly, false);
    assert.equal(f.timers.size, 0);
    await f.submit();
    assert.equal(f.requests.length, 2);
  }
});

test('rate limits explain when to retry without exposing server details', async () => {
  const f = fixture({ fetch: async () => ({ ok: false, status: 429, json: async () => ({ error: 'ip_limit secret' }) }) });
  await f.submit();
  assert.match(f.elements.lpFormStatus.textContent, /wait a few minutes/);
  assert.doesNotMatch(f.elements.lpFormStatus.textContent, /ip_limit|secret/);
  assert.equal(f.elements.lpJoinButton.disabled, false);
});

test('regression checks reject mutations that report success without a confirmed write', async () => {
  // Mutate only the in-memory source, never the shared checkout. The same
  // checks must reject both a removed HTTP guard and a removed body guard.
  const guard = 'if (!response.ok || body?.ok !== true) {';
  assert.ok(source.includes(guard));
  const cases = [
    ['if (false) {', { ok: false, status: 500, json: async () => ({ ok: false }) }],
    ['if (body?.ok !== true) {', { ok: false, status: 500, json: async () => ({ ok: true }) }],
    ['if (!response.ok) {', { ok: true, status: 200, json: async () => ({ ok: false }) }],
  ];
  function assertFailureState(f) {
    assert.match(f.elements.lpFormStatus.textContent, /couldn’t submit/);
    assert.equal(f.elements.lpJoinButton.disabled, false);
    assert.equal(f.elements.lpEmail.value, 'test@example.com');
  }
  for (const [replacement, response] of cases) {
    const control = fixture({ fetch: async () => response });
    await control.submit();
    assertFailureState(control);
    const mutated = fixture({ controllerSource: source.replace(guard, replacement), fetch: async () => response });
    await mutated.submit();
    assert.throws(() => assertFailureState(mutated), { name: 'AssertionError' });
  }
});

test('network and timeout errors keep inputs and are honestly unconfirmed', async () => {
  const failed = fixture({ fetch: async () => { throw new Error('Disconnected'); } });
  await failed.submit();
  assert.match(failed.elements.lpFormStatus.textContent, /couldn’t confirm/);
  assert.equal(failed.elements.lpEmail.value, 'test@example.com');
  assert.equal(failed.elements.lpJoinButton.disabled, false);
  const timeout = fixture({ fetch: (_, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('abort')));
  }) });
  const request = timeout.submit();
  [...timeout.timers.values()][0].fn();
  await request;
  assert.match(timeout.elements.lpFormStatus.textContent, /couldn’t confirm/);
  assert.equal(timeout.elements.lpEmail.value, 'test@example.com');
  assert.equal(timeout.elements.lpJoinButton.disabled, false);
  assert.equal(timeout.timers.size, 0);
});

test('optional anon key is not replaced with account Authorization and honeypot is sent', async () => {
  const f = fixture({ config: { SUPABASE_ANON_KEY: '' } });
  f.elements.lpWebsite.value = 'filled-by-bot';
  await f.submit();
  assert.deepEqual(Object.keys(f.requests[0].options.headers), ['Content-Type']);
  assert.equal(JSON.parse(f.requests[0].options.body).website, 'filled-by-bot');
});

test('absent demo stays an honest still with no fake active play or old animation load', () => {
  const f = fixture();
  assert.equal(f.elements.lpDemoVideo.hidden, true);
  assert.equal(f.elements.lpDemoVideo.src, undefined);
  assert.equal(f.elements.lpDemoPlaceholder.hidden, false);
  const landing = html;
  assert.match(landing, /Product walkthrough coming soon/);
  assert.doesNotMatch(landing, /<iframe|autoplay|\bloop\b|Play animation|Watch animation|lpMotionToggle|lpMotionFallback/);
  assert.doesNotMatch(html, /<script[^>]*silo-hero-motion/);
});

test('only safe direct media URLs enable native controls and errors restore the still', () => {
  for (const url of ['/assets/demo.mp4', 'https://cdn.example.com/demo.webm?version=1', 'https://get-silo.com/demo.ogv']) {
    const f = fixture({ config: { LANDING_DEMO_VIDEO_URL: url } });
    assert.equal(f.elements.lpDemoVideo.hidden, false, url);
    assert.equal(f.elements.lpDemoPlaceholder.hidden, true);
    assert.match(f.elements.lpDemoVideo.src, /^https:\/\//);
    f.listeners['lpDemoVideo:error']();
    assert.equal(f.elements.lpDemoVideo.hidden, true);
    assert.equal(f.elements.lpDemoPlaceholder.hidden, false);
    assert.match(f.elements.lpDemoCaption.textContent, /couldn’t load/);
  }
  for (const url of ['', 'javascript:alert(1)', 'data:video/mp4,test', '//evil.example/video.mp4', 'https://user:password@cdn.example.com/video.mp4',
    'http://cdn.example.com/video.mp4', 'https://cdn.example.com/embed/1', 'https://cdn.example.com/video.html', 'https://cdn.example.com/a b.mp4', '\\evil.example\\video.mp4']) {
    const f = fixture({ config: { LANDING_DEMO_VIDEO_URL: url } });
    assert.equal(f.elements.lpDemoVideo.src, undefined, url);
    assert.equal(f.elements.lpDemoVideo.hidden, true, url);
    assert.equal(f.elements.lpDemoPlaceholder.hidden, false, url);
  }
  assert.match(html, /<video[^>]*id="lpDemoVideo"[^>]*controls[^>]*playsinline[^>]*preload="none"/);
});

// /redo-welcome.html: the Redo layout, kept beside /demo.html rather than replacing it.
const welcome = readFileSync(new URL('../redo-welcome.html', import.meta.url), 'utf8');

test('redo-welcome is its own page with its own stylesheet; demo.html is untouched', () => {
  assert.match(welcome, /assets\/landing\/redo-welcome\.css/);
  assert.doesNotMatch(welcome, /early-access\.css/);
  assert.match(html, /assets\/landing\/early-access\.css/);
  const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  // The home page carries its own styles since the 2026-11-28 redesign and no
  // longer loads early-access.css; demo.html and redo-welcome.html still do,
  // which is why that stylesheet stays. It shares only the CONTROLLER.
  assert.doesNotMatch(indexHtml, /assets\/landing\/early-access\.css/);
  assert.match(indexHtml, /assets\/landing\/early-access\.js/);
  assert.match(indexHtml, /id="lpInterestForm"/);
  assert.doesNotMatch(html, /redo-welcome\.css|Redo Marketing Performance/);
  assert.match(welcome, /lp-hub-core/);
  assert.doesNotMatch(welcome, /class="lp-render"/);
  assert.match(welcome, /Redo Marketing Performance/);
  assert.match(welcome, /lp-int-chip/);
  assert.match(welcome, /id="icon-redo"/);
  assert.match(welcome, /lp-hub-cards/);
  assert.match(welcome, /Sample · Last 30 days/);
  for (const file of ['redo-demo-marketing.jpg', 'redo-demo-returns-marketing.jpg']) {
    assert.match(welcome, new RegExp('data-asset="' + file.replace('.', '\\.') + '"'));
  }
  assert.doesNotMatch(welcome, /data-asset="redo-demo-chart\.png"/);
  assert.match(welcome, /lp-ask-preview/);
  assert.match(welcome, /ac-log/);
  assert.match(welcome, /ac-msg--user/);
  assert.match(welcome, /ac-bubble--md/);
  assert.match(welcome, /bcn-btn--primary[^>]*id="lpHeroCta"/);
  assert.match(welcome, /href="#lpAsk"/);
  assert.match(welcome, /id="lpAsk"/);
  assert.match(welcome, /lp-ask[\s\S]*lp-understand/);
  assert.match(welcome, /bcn-card lp-board/);
  assert.match(welcome, /bcn-pill/);
  assert.match(welcome, /lp-slideshow/);
  assert.match(welcome, /lp-workflows/);
  assert.match(welcome, /Accounting with AI/);
  assert.match(welcome, /PO management/);
  assert.match(welcome, /based on SMS and email performance/);
  assert.match(welcome, /data-lp-ask-type="draft-sms"/);
  assert.match(welcome, /Dugout Chatter/);
  assert.match(welcome, /redo-welcome-motion\.js/);
  assert.doesNotMatch(welcome, /What you get/);
  assert.match(source, /\.lp-shot\[data-asset\]/);
  assert.doesNotMatch(welcome, /<iframe|autoplay|\bloop\b|Play animation|Watch animation|lpMotionToggle|lpMotionFallback/);
});

test('each page keeps its own button label after a submission', async () => {
  const f = fixture({ label: 'Request Redo access' });
  await f.submit();
  assert.equal(f.elements.lpJoinButton.textContent, 'Request Redo access');
});

test('optional data-ack-success overrides the default acknowledgement copy', async () => {
  const f = fixture();
  f.elements.lpInterestForm.attributes['data-ack-success'] = 'Check your inbox for your signup link.';
  await f.submit();
  assert.match(f.elements.lpFormStatus.textContent, /Check your inbox for your signup link/);
});

// The home page reuses this same controller, so it has to carry the contract
// the controller reads: the landing data-mode (the
// script returns early without it), the five element ids it looks up by name,
// the success copy it shows, and both script tags in the order that leaves
// window.__SILO_CONFIG__ defined before the controller runs. A page that is
// missing any of these fails silently -- the button never enables and nothing
// is logged -- which is exactly what this suite exists to catch.
test('the home page carries the contract the shared early-access controller reads', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  // The home page decides its mode by host before first paint, so the landing
  // half only runs for a signed-out visitor on the public domain.
  assert.match(page, /get-silo\\\.com\$/);
  assert.match(page, /setAttribute\('data-mode', publicHost && !authHash \? 'landing' : 'router'\)/);
  for (const id of ['lpInterestForm', 'lpJoinButton', 'lpFormStatus', 'lpName', 'lpCompanyName', 'lpEmail', 'lpWebsite']) {
    assert.match(page, new RegExp(`id="${id}"`), id);
  }
  assert.match(page, /data-ack-success="[^"]+"/);
  assert.match(page, /\/pages\/config\.js[\s\S]*\/assets\/landing\/early-access\.js/);
  // The auth router shares this page; the landing half must not be shown to a
  // visitor the router is handling, and vice versa.
  assert.match(page, /html:not\(\[data-mode="landing"\]\) #landing \{ display: none; \}/);
  assert.match(page, /html\[data-mode="landing"\] #router \{ display: none; \}/);
  // Its screenshots live in their own directory; nothing may point back at a
  // scratch path or at the mockup banner.
  assert.doesNotMatch(page, /src="media\/|class="note"/);
});
