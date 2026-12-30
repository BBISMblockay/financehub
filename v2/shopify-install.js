/* /v2/shopify-install.html -- attach a just-installed Shopify store to a SILO
 * workspace. The install callback (shopify-app-install) sends the browser here
 * with #claim=<token> or #error=<code>.
 *
 * The claim token is moved out of the address bar into this tab's
 * sessionStorage at once, so it survives the sign-in round trip (login.html
 * returns to ?next=) without ever being sent to a server in a URL.
 *
 * Pure helpers are exported on window.SiloShopifyInstall for
 * scripts/tests/shopify-install.test.mjs. */
(function () {
  'use strict';
  const STORE_KEY = 'silo:shopify:claim';
  const PAGE = '/v2/shopify-install.html';

  const ERROR_TEXT = {
    not_configured: 'SILO’s Shopify app is not switched on yet. Contact support@get-silo.com.',
    invalid_request: 'That link was incomplete. Open SILO again from your Shopify admin.',
    invalid_signature: 'Shopify’s signature on that link did not check out. Open SILO again from your Shopify admin.',
    stale_launch: 'That link had expired. Open SILO again from your Shopify admin.',
    invalid_or_expired_state: 'The install took too long. Open SILO again from your Shopify admin.',
    shop_mismatch: 'Shopify returned a different store than the one being installed. Open SILO again from your Shopify admin.',
    token_exchange_failed: 'Shopify did not complete the connection. Open SILO again from your Shopify admin.',
    save_failed: 'SILO could not save the install. Open SILO again from your Shopify admin.',
  };

  const PLAN_NOTE = {
    connect: 'Connects this store and starts its first import.',
    refresh: 'Already connected through this app — refreshes its access.',
    refuse: 'Already connected another way. Remove that connection in Integrations first.',
  };

  /** Read #claim= / #error= from a hash string. */
  function parseFragment(hash) {
    const p = new URLSearchParams(String(hash || '').replace(/^#/, ''));
    const claim = p.get('claim');
    return {
      claim: claim && /^[A-Za-z0-9_-]{43}$/.test(claim) ? claim : null,
      error: p.get('error') || null,
    };
  }

  function errorText(code) { return ERROR_TEXT[code] || ERROR_TEXT.invalid_request; }

  function loginUrl() { return '/pages/login.html?next=' + encodeURIComponent(PAGE); }

  /** What to call the workspace before the merchant edits it. Shopify's own
   *  shop name when it sent one, otherwise the store's subdomain with its
   *  hyphens opened out -- never the raw myshopify.com domain, which reads as
   *  a URL rather than a business. */
  function defaultWorkspaceName(shopName, shopDomain) {
    const given = String(shopName || '').trim();
    if (given) return given.slice(0, 120);
    const sub = String(shopDomain || '').split('.')[0].replace(/[-_]+/g, ' ').trim();
    if (!sub) return '';
    return sub.replace(/\b[a-z]/g, (c) => c.toUpperCase()).slice(0, 120);
  }

  window.SiloShopifyInstall = { parseFragment, errorText, loginUrl, defaultWorkspaceName, PLAN_NOTE, STORE_KEY };
  if (typeof document === 'undefined' || !document.getElementById('siSub')) return;

  const $ = (id) => document.getElementById(id);
  function setStatus(msg, type = 'info') {
    const el = $('status');
    el.className = `bcn-status bcn-status--${type}`;
    el.textContent = msg;
    el.hidden = false;
  }
  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }
  const storage = {
    get() { try { return sessionStorage.getItem(STORE_KEY); } catch (_) { return null; } },
    set(v) { try { sessionStorage.setItem(STORE_KEY, v); } catch (_) { /* private mode */ } },
    clear() { try { sessionStorage.removeItem(STORE_KEY); } catch (_) { /* ignore */ } },
  };

  /** Where a person goes once the store is on a workspace. A reviewer who is
   *  left on a page that only says "connected" has been stopped, not finished:
   *  a workspace billed by Shopify needs to pick a plan next, and every other
   *  one can watch its import on Integrations. The rail is read from the database rather than
   *  assumed, and a failed read simply means Integrations. The link stays on
   *  the page, so a blocked redirect is still a way forward rather than a dead
   *  end. */
  async function continueTo(db, companyId) {
    let rail = null;
    try {
      const { data } = await db.rpc('billing_source_for_company', { p_company: companyId });
      rail = data;
    } catch (_) { /* unknown rail: Integrations is right for everyone else */ }
    return rail === 'shopify' ? '/v2/billing.html' : '/v2/integrations.html';
  }

  /** Ask the server to run the import this connect queued NOW rather than at
   *  the next quarter hour. Bounded and best effort: the job is already queued,
   *  so nothing here may hold the person up or read as a failed connect. */
  async function startImport(cfg, token, jobId) {
    if (!jobId) return;
    try {
      await fetch(`${cfg.SUPABASE_URL}/functions/v1/integration-bootstrap-wake`, {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ job_id: jobId }),
        signal: AbortSignal.timeout(8000),
      });
    } catch (_) { /* still queued; the worker's schedule runs it */ }
  }

  /** Let the person read what happened before the page moves. */
  function goOn(href) { setTimeout(() => { location.href = href; }, 1600); }

  (async function main() {
    const frag = parseFragment(location.hash);
    if (location.hash) history.replaceState(null, '', PAGE);
    if (frag.error) {
      storage.clear();
      $('siSub').textContent = errorText(frag.error);
      return;
    }
    if (frag.claim) storage.set(frag.claim);
    const claim = frag.claim || storage.get();
    if (!claim) {
      $('siSub').textContent = 'Nothing to connect. Install or open SILO from your Shopify admin to connect a store.';
      return;
    }

    const cfg = window.__SILO_CONFIG__ || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !window.supabase) {
      setStatus('Missing Supabase config', 'neg');
      return;
    }
    const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    const { data: sess } = await db.auth.getSession();
    if (!sess?.session) { location.href = loginUrl(); return; }

    const call = async (body) => {
      const res = await fetch(`${cfg.SUPABASE_URL}/functions/v1/shopify-install-claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${sess.session.access_token}`,
        },
        body: JSON.stringify({ claim, ...body }),
      });
      let data = {};
      try { data = await res.json(); } catch (_) { /* empty */ }
      return { status: res.status, data };
    };

    const peek = await call({ action: 'peek' });
    if (peek.status === 410) {
      storage.clear();
      $('siSub').textContent = 'This install link has expired or was already used. Open SILO again from your Shopify admin.';
      return;
    }
    if (peek.status !== 200) { setStatus(peek.data.error || 'Could not read the install.', 'neg'); return; }

    const { shop_domain: shop, shop_name: shopName, workspaces = [] } = peek.data;
    $('siTitle').textContent = `Connect ${shopName || shop}`;
    $('siSub').innerHTML = `<span class="si-store">${esc(shop)}</span> &mdash; choose the SILO workspace this store belongs to.`;
    // Founding, offered to everyone: a merchant with no workspace must have it
    // (that was the dead end), and someone who already runs one may well be
    // adding a second brand rather than a second store to the same books.
    const openFounding = async () => {
      $('siNew').hidden = false;
      $('siName').value = defaultWorkspaceName(shopName, shop);
      const tz = $('siTz');
      // The supported list is DATA, read live: onboarding refuses a timezone
      // SILO cannot anchor daily reporting to, and this must refuse the same
      // ones rather than keep its own copy that drifts.
      const { data: zones } = await db.from('supported_business_timezones')
        .select('tz_name, is_supported').eq('is_supported', true).order('tz_name');
      const list = (zones || []).map((z) => z.tz_name);
      tz.innerHTML = (list.length ? list : ['America/Los_Angeles'])
        .map((z) => `<option value="${esc(z)}">${esc(z)}</option>`).join('');
      const guess = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (guess && list.includes(guess)) tz.value = guess;
      $('siCur').value = (peek.data.shop_currency || 'USD').toUpperCase();
      $('siCreate').addEventListener('click', async () => {
        const name = $('siName').value.trim();
        if (!name) { setStatus('Name your workspace.', 'neg'); return; }
        $('siCreate').disabled = true;
        setStatus('Creating your workspace…');
        const out = await call({
          action: 'found', company: name, timezone: tz.value, currency: $('siCur').value.trim(),
        });
        if (out.status !== 200) {
          setStatus(out.data.error || 'Could not create the workspace.', 'neg');
          $('siCreate').disabled = false;
          return;
        }
        storage.clear();
        await db.rpc('set_active_company', { p_entity_id: out.data.company_entity_id });
        try { localStorage.setItem('silo:company:switched', String(Date.now())); } catch (_) { /* ignore */ }
        $('siNew').hidden = true; $('siList').hidden = true; $('siActions').hidden = true;
        if (out.data.outcome === 'founded_not_connected') {
          $('siSub').innerHTML = `<span class="si-store">${esc(shop)}</span> &mdash; your workspace is ready, `
            + 'but the store did not connect. <a href="/v2/integrations.html">Open Integrations</a> to try again.';
          setStatus(out.data.error || 'Workspace created.', 'warn');
          return;
        }
        await startImport(cfg, sess.session.access_token, out.data.import_job_id);
        const next = await continueTo(db, out.data.company_entity_id);
        $('siSub').innerHTML = `<span class="si-store">${esc(shop)}</span> is connected to `
          + `<strong>${esc(out.data.company || name)}</strong>. `
          + (out.data.import_job_id ? 'Its import is starting. ' : '')
          + (next === '/v2/billing.html'
            ? 'Taking you to Billing to choose your plan. <a href="/v2/billing.html">Go now</a>.'
            : 'Taking you to <a href="/v2/integrations.html">Integrations</a>.');
        setStatus('✓ Workspace created and store connected.', 'pos');
        goOn(next);
      }, { once: false });
    };

    if (!workspaces.length) {
      $('siSub').innerHTML = `<span class="si-store">${esc(shop)}</span> is installed. `
        + 'Name the SILO workspace it belongs to and you are set up.';
      await openFounding();
      return;
    }

    const list = $('siList');
    list.innerHTML = workspaces.map((w, i) => `
      <label class="si-option" ${w.plan === 'refuse' ? 'aria-disabled="true"' : ''}>
        <input type="radio" name="siWorkspace" value="${esc(w.company_entity_id)}" ${w.plan === 'refuse' ? 'disabled' : ''}
          ${w.plan !== 'refuse' && workspaces.filter((x) => x.plan !== 'refuse').length === 1 ? 'checked' : ''} data-i="${i}" />
        <span><span class="si-option-name">${esc(w.title)}</span>
          <span class="si-option-note" style="display:block">${esc(PLAN_NOTE[w.plan] || '')}</span></span>
      </label>`).join('');
    list.hidden = false;
    $('siActions').hidden = false;
    // Someone who already runs a workspace may be adding a second brand, not a
    // second store to the same books, so founding stays reachable here too.
    const or = document.createElement('p');
    or.className = 'si-or';
    or.innerHTML = 'or <a href="#" id="siNewLink">create a new workspace for this store</a>.';
    $('siActions').insertAdjacentElement('afterend', or);
    $('siNewLink').addEventListener('click', async (e) => {
      e.preventDefault();
      or.hidden = true; list.hidden = true; $('siActions').hidden = true;
      await openFounding();
    });
    const btn = $('siConnect');
    const chosen = () => list.querySelector('input[name="siWorkspace"]:checked');
    btn.disabled = !chosen();
    list.addEventListener('change', () => { btn.disabled = !chosen(); });

    btn.addEventListener('click', async () => {
      const pick = chosen();
      if (!pick) return;
      btn.disabled = true;
      setStatus('Connecting…');
      const out = await call({ action: 'claim', company_entity_id: pick.value });
      if (out.status === 200) {
        storage.clear();
        // Open the workspace the store now belongs to; the RPC re-checks membership.
        await db.rpc('set_active_company', { p_entity_id: pick.value });
        try { localStorage.setItem('silo:company:switched', String(Date.now())); } catch (_) { /* ignore */ }
        const verb = out.data.outcome === 'refreshed' ? 'reconnected' : 'connected';
        list.hidden = true; $('siActions').hidden = true; or.hidden = true;
        await startImport(cfg, sess.session.access_token, out.data.import_job_id);
        const next = await continueTo(db, pick.value);
        $('siSub').innerHTML = `<span class="si-store">${esc(shop)}</span> is ${verb}. `
          + (out.data.import_job_id ? 'Its import is starting. ' : '')
          + (next === '/v2/billing.html'
            ? 'Taking you to Billing to choose your plan. <a href="/v2/billing.html">Go now</a>.'
            : 'Taking you to <a href="/v2/integrations.html">Integrations</a>.');
        setStatus(`✓ Store ${verb}.`, 'pos');
        goOn(next);
        return;
      }
      if (out.status === 410) {
        storage.clear();
        setStatus('This install link has expired or was already used. Open SILO again from your Shopify admin.', 'neg');
        return;
      }
      if (out.status === 409) {
        setStatus('That workspace already connects this store another way. Remove that connection in Integrations first, or choose another workspace.', 'neg');
        btn.disabled = false;
        return;
      }
      setStatus(out.data.error || 'Could not connect the store.', 'neg');
      btn.disabled = false;
    });
  })().catch((e) => setStatus('Something went wrong: ' + e.message, 'neg'));
})();
