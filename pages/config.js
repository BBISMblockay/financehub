// /public/config.js
window.__SILO_CONFIG__ = {
  SUPABASE_URL: "https://mkquclffrvlzyecnabyf.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1rcXVjbGZmcnZsenllY25hYnlmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzEzODk4MDEsImV4cCI6MjA4Njk2NTgwMX0.vkOceXSXLnUMPp5FwvivcFvFcDxuVyQnlmmRc9hp1V4",
  REDIRECT_TO: "/v2/finance.html",
  EXPECT_EMAIL_CONFIRMATION: true,
  // Two-step login setup is offered in My profile. The server enforces the
  // code for every enrolled account (20261014000000); Supabase Auth TOTP
  // enrollment must also be Enabled. See docs/ops/two-step-login.md.
  MFA_ENROLLMENT_OPEN: true,

  // Returns the active company object stored after login, or null.
  // Shape: { id, title, entity_key, meta, role }
  getActiveCompany() {
    try {
      return JSON.parse(sessionStorage.getItem('__SILO_COMPANY__') || 'null');
    } catch { return null; }
  },

  // Bump this whenever a NEW field of the entity row starts driving UI, so a
  // tab holding a company cached under the old shape re-reads it once instead
  // of serving a record that predates the field. 2 = entities.meta began
  // deciding the sidebar profile (2026-11-13): a tab that cached its company
  // before that migration has no meta.nav_profile, and without this it would
  // keep drawing the smaller menu for the life of the tab.
  // 3 = entities.meta.beta_integrations began deciding which unlaunched
  // integrations a workspace can see (2026-12-01). A tab that cached its
  // company before a workspace was opted in would keep hiding the card for
  // the life of the tab.
  COMPANY_CACHE_VERSION: 3,

  // Call this to store the active company (used by login + company-picker).
  setActiveCompany(company) {
    if (company) sessionStorage.setItem('__SILO_COMPANY__', JSON.stringify(
      { ...company, _cv: this.COMPANY_CACHE_VERSION }));
    else sessionStorage.removeItem('__SILO_COMPANY__');
  },

  // getActiveCompany() reads sessionStorage, which login.html populates --
  // but sessionStorage is per-TAB, while the Supabase auth session lives in
  // localStorage and survives new tabs/reloads/restarts. A returning user
  // who lands on a v2 page directly (bookmark, deep link, reopened tab)
  // skips login.html entirely, so this tab never got a __SILO_COMPANY__
  // value even though they're fully authenticated. Any page logic gated on
  // getActiveCompany() then silently no-ops (RLS-only queries still work
  // fine since active_company_id() reads the server-side profiles column,
  // which is what makes this so hard to spot -- most of the page looks
  // normal). Call this instead of a bare getActiveCompany() wherever the
  // result feeds a client-side query or write.
  //
  // ALWAYS reconciles the cache against profiles.active_company_id -- it
  // used to return an existing cache untouched, which fixed only the EMPTY
  // case. A tab that already has a company cached from before another tab
  // switched companies (company-picker's RPC changes the server-side column
  // for the whole account, not just the tab that clicked it) kept serving
  // its stale label forever: RLS reads still land on the new server-side
  // company (correct), but the sidebar/label and any client-side branch
  // reading getActiveCompany() kept naming the OLD one. Found 2026-09-30
  // (PR #830 review) as the residual half of the company-picker race fix --
  // that fix ordered one tab's own switch correctly but never touched any
  // OTHER tab's cache. A network hiccup here falls back to whatever cache
  // already existed rather than blanking it, so this is strictly additive:
  // it can only correct a wrong cache, never make a working one worse.
  async ensureActiveCompany(supabaseClient) {
    const existing = this.getActiveCompany();
    if (!supabaseClient) return existing?.id ? existing : null;
    try {
      const { data: auth } = await supabaseClient.auth.getUser();
      const uid = auth?.user?.id;
      if (!uid) return existing?.id ? existing : null;
      // A FAILED read (error set, whether or not the client also throws --
      // most Supabase JS errors resolve rather than throw) is NOT the same
      // fact as "the server confirmed no active company", and must not be
      // treated as one: that read used to clear a perfectly good cache on
      // a transient failure, which is worse than leaving it alone (found
      // 2026-09-30, PR #830 review). Only a definite, error-free `null`
      // clears the cache.
      const { data: prof, error: profErr } = await supabaseClient.from('profiles')
        .select('active_company_id').eq('id', uid).single();
      if (profErr) return existing?.id ? existing : null;
      const serverId = prof?.active_company_id || null;
      if (!serverId) {
        if (existing?.id) this.setActiveCompany(null);
        return null;
      }
      if (existing?.id === serverId) {
        // Right company, but possibly a record cached before a field the UI
        // now reads existed. Re-read it ONCE and re-stamp; a failed read
        // leaves the cache exactly as it was, so this cannot make a working
        // tab worse.
        if (existing._cv === this.COMPANY_CACHE_VERSION) return existing;
        const { data: fresh } = await supabaseClient.from('entities')
          .select('id, title, entity_key, meta').eq('id', serverId).single();
        if (!fresh) return existing;
        const merged = { ...existing, ...fresh };
        this.setActiveCompany(merged);
        return merged;
      }
      // The server has DEFINITIVELY named a different company than the
      // cache -- this is a known mismatch, not a maybe. One retry gives a
      // transient blip (the common cause of one failed read) a real
      // second chance before falling back to the stale cache; the fallback
      // itself is unavoidable without breaking the ~60 call sites that
      // need SOME id back to scope their own query by, but it must never
      // be confused with a resolved answer by whoever called this -- see
      // the `stale` flag below.
      let entity = null;
      for (let attempt = 0; attempt < 2 && !entity; attempt += 1) {
        const { data } = await supabaseClient.from('entities')
          .select('id, title, entity_key, meta').eq('id', serverId).single();
        entity = data || null;
      }
      if (!entity) {
        // Known-wrong, not resolved: mark it so a caller that repaints UI
        // from this return value (silo-chrome.js's sidebar label) can tell
        // "still the old value because reconciliation is unresolved" apart
        // from "confirmed current" and skip repainting a value it cannot
        // trust either way, rather than presenting stale as certain. This
        // flag is in-memory only -- never written to sessionStorage, so it
        // cannot leak into the cache format callers already round-trip.
        return existing?.id ? { ...existing, _staleReconcile: true } : null;
      }
      this.setActiveCompany(entity);
      return entity;
    } catch {
      return existing?.id ? existing : null;
    }
  },

  // Where a signed-out visitor is sent, carrying where they were going.
  //
  // REDIRECT_TO above is NOT this: it is where login sends a person AFTER
  // they sign in, and it points at /v2/finance.html. Three pages wrote
  // `REDIRECT_TO || ('/pages/login.html?next=' + next)`, which would have
  // sent a signed-out visitor to another signed-in page instead of to login.
  // Nothing noticed because the flag guarding that branch was never set.
  //
  // `next` is the path the person asked for, so a bookmark or a shared deep
  // link survives an expired session: login.html rejects anything that is
  // not a same-origin path (isSafeInternalPath), so this cannot become an
  // open redirect, and a page may pass `path` explicitly where the current
  // URL is not the place to come back to.
  loginUrl(path) {
    // The hash is part of where they were going, not decoration: several
    // pages pick their open tab or panel out of location.hash, so dropping it
    // lands the person on the page's default tab after signing in.
    const target = typeof path === 'string' && path
      ? path
      : window.location.pathname + window.location.search + window.location.hash;
    return '/pages/login.html?next=' + encodeURIComponent(target);
  },

  // Send a signed-out visitor to login. Returns false, so a boot guard can
  // read `if (!session) return cfg.gotoLogin();`.
  gotoLogin(path) {
    window.location.href = this.loginUrl(path);
    return false;
  },

  // Where a member who has not finished two-step setup is sent, carrying where
  // they were going. The server is what refuses them: silo_check_request()
  // (20261214210000) answers 403 with code `mfa_enrollment_required` for every
  // Data API request once their workspace's deadline has passed. Three RPC
  // paths stay open so this page can read the deadline and switch workspace.
  twoStepUrl(path) {
    const target = typeof path === 'string' && path
      ? path
      : window.location.pathname + window.location.search + window.location.hash;
    return '/v2/two-step.html?next=' + encodeURIComponent(target);
  },

  // Stamp company_entity_id on insert payloads when a page omitted it.
  // DB trigger is the safety net; prefer these helpers in new UI writes.
  withCompany(row) {
    if (!row || row.company_entity_id != null) return row;
    const co = this.getActiveCompany();
    if (!co?.id) return row;
    return { ...row, company_entity_id: co.id };
  },

  withCompanyRows(rows) {
    if (!Array.isArray(rows)) return rows;
    const co = this.getActiveCompany();
    if (!co?.id) return rows;
    return rows.map((row) =>
      row && row.company_entity_id == null
        ? { ...row, company_entity_id: co.id }
        : row
    );
  }
};


// The two-step gate, installed once for every page that loads this file -- which
// is every page -- so no page carries its own copy and a page that forgets it
// cannot exist.
//
// WHY A FETCH WRAPPER: the refusal comes from PostgREST, so it lands in whatever
// query the page happened to run first; there is no single call site to check.
// Every page builds its own Supabase client, and the JS client uses the global
// fetch, so one wrapper sees them all. It reads the body only for a 403 from the
// configured Supabase host, and only clones the response -- a page that handles
// its own 403 still sees it untouched.
//
// Fail-soft by construction: any throw, any other status, any other host and any
// body that is not that one code leaves the response exactly as it was.
(function installTwoStepGate(cfg) {
  'use strict';
  if (!cfg || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  if (window.__SILO_MFA_GATE__) return;

  const base = String(cfg.SUPABASE_URL || '');
  const original = window.fetch.bind(window);
  let armed = true;
  let sent = false;

  // The page that fixes it must not be sent to itself.
  const onTwoStepPage = /\/v2\/two-step\.html$/.test(window.location.pathname);

  async function looksLikeEnrollmentRequired(res) {
    if (!res || res.status !== 403) return false;
    try {
      const body = await res.clone().text();
      return body.indexOf('mfa_enrollment_required') >= 0;
    } catch (_) {
      return false;
    }
  }

  window.fetch = async function siloFetch(input, init) {
    const res = await original(input, init);
    if (!armed || sent || onTwoStepPage || !base) return res;
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (url.indexOf(base) !== 0) return res;
      if (await looksLikeEnrollmentRequired(res)) {
        sent = true;
        window.location.href = cfg.twoStepUrl();
      }
    } catch (_) {
      /* a gate that throws must never break the page it is guarding */
    }
    return res;
  };

  window.__SILO_MFA_GATE__ = {
    off() { armed = false; },
    on() { armed = true; },
  };
})(window.__SILO_CONFIG__);
