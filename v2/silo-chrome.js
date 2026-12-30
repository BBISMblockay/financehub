/* ========================================================================
   SILO chrome v2 — sidebar + utility bar.
   Every SILO page mounts this once. Active branch auto-expands.

   Include on each page (after beacon.css + inline styles):
     <link rel="stylesheet" href="silo-brand.css" />
     <link rel="stylesheet" href="beacon-mirrors-unified.css" />
     <link rel="stylesheet" href="v2-mobile.css" />
     <script src="v2-shell.js" defer></script>
     <script src="nav-config.js"></script>
     <script src="silo-chrome.js"></script>
     <script>
       SiloChrome.mount({
         appEl: '#silo-app',
         active: 'planning/revenue-projections',
         user: { email: 'drew@baseballism.com', role: 'OWNER' },
         crumbs: ['Planning', 'Revenue projections'],
         supabaseClient,  // optional — used for sign-out
       });
     </script>
   ======================================================================== */

(function () {
  // Captured at load, while document.currentScript is still this file: the pay
  // gate is its own module next to this one, and a classic script's dynamic
  // import() resolves against the DOCUMENT, which is the wrong base for any
  // page served from outside /v2/.
  const SELF_SRC = (document.currentScript && document.currentScript.src) || '';
  const Nav = window.SiloNav;
  if (!Nav) {
    console.error('SiloChrome: load nav-config.js before silo-chrome.js');
    return;
  }

  const { resolveNavProfile, navSectionsForCompany } = Nav;

  const ICONS = {
    hub:        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>',
    finance:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><line x1="12" y1="2" x2="12" y2="22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>',
    inventory:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M3 7l9-4 9 4-9 4-9-4z"/><path d="M3 7v10l9 4 9-4V7"/><line x1="12" y1="11" x2="12" y2="21"/></svg>',
    sales:      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><polyline points="3 17 9 11 13 15 21 7"/><polyline points="14 7 21 7 21 14"/></svg>',
    purchasing: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.5 13.5a2 2 0 0 0 2 1.5h7.5a2 2 0 0 0 2-1.5L21 7H6"/></svg>',
    wholesale:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M3 21V9l9-6 9 6v12"/><path d="M9 21v-7h6v7"/><line x1="3" y1="21" x2="21" y2="21"/></svg>',
    planning:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><rect x="3" y="4" width="18" height="17" rx="1"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="16" y1="2" x2="16" y2="6"/></svg>',
    people:     '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><circle cx="9" cy="8" r="3.5"/><path d="M2 21c0-3.5 3-6 7-6s7 2.5 7 6"/><circle cx="17" cy="6" r="2.5"/><path d="M16 13c3 0 6 2 6 5"/></svg>',
    ops:        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    search:     '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><circle cx="11" cy="11" r="6.5"/><line x1="20" y1="20" x2="16" y2="16"/></svg>',
    bell:       '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M6 8a6 6 0 1 1 12 0c0 4 2 5 2 7H4c0-2 2-3 2-7z"/><path d="M10 21a2 2 0 0 0 4 0"/></svg>',
    sun:        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
    moon:       '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
    collapse:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><polyline points="15 18 9 12 15 6"/></svg>',
  };

  const LS_COLLAPSED     = 'silo.sidebar.collapsed';
  const LS_THEME         = 'silo.theme';

  function el(html) {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // Accordion nav: exactly one section open at a time. Nothing persists —
  // each page load opens only the section containing the active page, so the
  // menu always "resets" instead of accumulating expanded sections. (The old
  // silo.nav.sections.open localStorage set grew forever; it is abandoned.)

  function getActiveCompany() {
    try {
      return window.__SILO_CONFIG__?.getActiveCompany?.() || null;
    } catch {
      return null;
    }
  }

  // Department-based nav filtering. The department comes from profiles and
  // is cached per session; the first render of a fresh session shows the
  // unfiltered nav (null department = no filtering) and re-renders once the
  // profile fetch lands. Hiding is UX only — the data behind finance links
  // is gated by department-aware RLS, not by this menu.
  const SS_DEPT = 'silo:nav:department';
  function getCachedDepartment() {
    try { return sessionStorage.getItem(SS_DEPT) || null; } catch { return null; }
  }
  async function resolveDepartment(sb) {
    const cached = getCachedDepartment();
    if (cached) return cached;
    if (!sb) return null;
    try {
      const sess = await sb.auth.getSession();
      const uid = sess?.data?.session?.user?.id;
      if (!uid) return null;
      const { data } = await sb.from('profiles').select('department').eq('id', uid).single();
      const dept = String(data?.department || 'unknown').toLowerCase();
      try { sessionStorage.setItem(SS_DEPT, dept); } catch {}
      return dept;
    } catch {
      return null;
    }
  }

  // Grant-based nav unlocks (nav-config.js item.grantTable) — e.g.
  // silo_chat_managers, so someone granted Ask SILO access via
  // backend.html sees the link without an exec/owner profiles.role. Same
  // session-cache-then-resolve shape as department, but the first paint
  // uses an EMPTY set (fails closed — roles already decided visibility,
  // this can only add a "yes" once confirmed) instead of failing open.
  const SS_GRANTS = 'silo:nav:grantIds';
  function getCachedGrantIds() {
    try {
      const raw = sessionStorage.getItem(SS_GRANTS);
      return raw ? new Set(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
  }
  async function resolveGrantIds(sb) {
    const cached = getCachedGrantIds();
    if (cached) return cached;
    const grantItems = (Nav.NAV_ITEMS || []).filter((i) => i.grantTable);
    if (!grantItems.length || !sb) return new Set();
    try {
      const sess = await sb.auth.getSession();
      const uid = sess?.data?.session?.user?.id;
      if (!uid) return new Set();
      const ids = new Set();
      for (const item of grantItems) {
        // 'user_id' rather than 'id': it is the column every grant table is
        // keyed on and the only one all of them have -- platform_admins has
        // no 'id' at all, and selecting one there errors into the catch
        // below, which reads as "no grant" and hides the link forever.
        // limit(1) because silo_chat_managers is one row per company, so a
        // user granted in two companies would otherwise fail maybeSingle().
        const { data } = await sb.from(item.grantTable).select('user_id').eq('user_id', uid).limit(1).maybeSingle();
        if (data) ids.add(item.id);
      }
      try { sessionStorage.setItem(SS_GRANTS, JSON.stringify([...ids])); } catch {}
      return ids;
    } catch {
      return new Set();
    }
  }

  // Sidebar badges: how many things wait on the caller, per nav id, from ONE
  // nav_badge_counts() call. The counting rules live in that database
  // function; this only draws the numbers. Cached per company for the first
  // paint, then refreshed on every page load, since the counts move.
  function badgeCacheKey() { return 'silo:nav:badges:' + (getActiveCompany()?.id || ''); }
  function getCachedBadges() {
    try { return JSON.parse(sessionStorage.getItem(badgeCacheKey()) || '{}') || {}; } catch { return {}; }
  }
  let navBadges = {};
  async function resolveBadges(sb) {
    try {
      const { data, error } = await sb.rpc('nav_badge_counts');
      if (error) return null;
      const out = {};
      (data || []).forEach((r) => { if (r && r.nav_id && r.badge_count > 0) out[r.nav_id] = r.badge_count; });
      try { sessionStorage.setItem(badgeCacheKey(), JSON.stringify(out)); } catch {}
      return out;
    } catch { return null; }
  }
  function badgeHtml(n, label) {
    return n > 0 ? `<span class="silo-sb-badge" aria-label="${n} ${escHtml(label)}">${n > 99 ? '99+' : n}</span>` : '';
  }

  // One icon per sidebar row. It is decoration while the sidebar is open and
  // the ONLY thing left when it is collapsed to the 56px rail, which is why
  // every row gets one: nav-config falls back to a neutral dot rather than
  // rendering a row with nothing in it.
  function navIconHtml(item) {
    const d = (Nav.iconPathFor || (() => ''))(item);
    if (!d) return '';
    return `<svg class="silo-sb-link-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${escHtml(d)}"/></svg>`;
  }

  // Sidebar user avatar — same session-cache-then-resolve pattern as
  // department above, so the first paint (initials) never blocks on a
  // network round trip and only re-renders once the real photo is known.
  const SS_AVATAR = 'silo:nav:avatarUrl';
  function getCachedAvatarUrl() {
    try { return sessionStorage.getItem(SS_AVATAR) || null; } catch { return null; }
  }
  async function resolveAvatarUrl(sb) {
    if (!sb) return null;
    try {
      const sess = await sb.auth.getSession();
      const uid = sess?.data?.session?.user?.id;
      if (!uid) return null;
      const { data } = await sb.from('profiles').select('avatar_url').eq('id', uid).single();
      const url = data?.avatar_url || '';
      try { sessionStorage.setItem(SS_AVATAR, url); } catch {}
      return url || null;
    } catch {
      return null;
    }
  }

  // What the sidebar filtered its rows WITH. The tab strips show the tabs
  // whose nav row is visible, so they need the same three inputs: without
  // them navSectionsForCompany() treats an unknown department, role and grant
  // set as "no filter" and a strip offers tabs the sidebar correctly hides
  // (a marketing member being shown Request Manager, 2026-11-13).
  let navViewer = { department: null, role: null, grantIds: null };

  // Every tab strip, redrawn with whatever the sidebar now knows: the nav
  // profile (company), the department, the role and the grants. A strip only
  // replaces itself when its tab set actually changed, so this never flickers.
  function refreshSuiteStrips(mainEl, active) {
    if (!mainEl) return;
    window.SiloAdStudioSuite?.refresh(mainEl, active);
    window.SiloPerformanceSuite?.refresh(mainEl, active);
    window.SiloPurchasingSuite?.refresh(mainEl, active);
    window.SiloProjectionsSuite?.refresh(mainEl, active);
    window.SiloSuiteNav?.refresh(mainEl, active);
  }

  function renderNavSections(active, department, role, grantIds) {
    const company = getActiveCompany();
    navViewer = {
      department: department ?? getCachedDepartment(),
      role: role ?? null,
      grantIds: grantIds ?? getCachedGrantIds(),
    };
    // sidebarSections drops rows that are tabs of another row (the Performance
    // suite); tolerate a cached nav-config from before it existed.
    const NAV_SECTIONS = (Nav.sidebarSections || ((s) => s))(
      navSectionsForCompany(company, department ?? getCachedDepartment(), role, grantIds ?? getCachedGrantIds()));
    // A tab row is not drawn, so its badge would vanish with it. Resolve each
    // id through its chain (an SEO page is a tab of SEO, which is a tab of
    // Performance) to the row the sidebar does draw, and add the counts up
    // there -- otherwise collapsing a section silently drops the "waiting on
    // you" counts that section used to show (2026-11-13).
    const parentOf = (id) => {
      let cur = id;
      for (let i = 0; i < 6; i++) {
        const row = (Nav.NAV_ITEMS || []).find((x) => x.id === cur);
        if (!row?.tabOf) return cur;
        cur = row.tabOf;
      }
      return cur;
    };
    const badges = {};
    for (const [id, n] of Object.entries(navBadges)) {
      if (!(n > 0)) continue;
      const root = parentOf(id);
      badges[root] = (badges[root] || 0) + n;
    }
    // Every section is drawn open (2026-12-03). Nothing in the sidebar
    // expands any more, so no section needs to know whether it holds the
    // active row.
    const renderSection = (sec) => {
      // A featured one-row section (Ask SILO) is drawn as a single accented
      // link: one click opens it, no expand step. Presentation only -- the
      // row already passed the same visibility filter as every other row.
      if (sec.items.length === 1 && sec.items[0].featured) {
        const item = sec.items[0];
        const isActive = item.id === active;
        return `
        <div class="silo-sb-section silo-sb-section--featured" data-section="${escHtml(sec.section)}">
          <a class="silo-sb-feature${isActive ? ' silo-sb-feature--active' : ''}" href="${escHtml(item.href)}" data-nav-id="${escHtml(item.id)}"${isActive ? ' aria-current="page"' : ''} title="${escHtml(item.label)}">
            <svg class="silo-sb-feature-icon" viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>
            <span class="silo-sb-feature-label">${escHtml(item.label)}</span>
            ${badgeHtml(badges[item.id], 'waiting')}
            <svg class="silo-sb-feature-arrow" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>
          </a>
        </div>
      `;
      }
      // A section with ONE visible row is not a group: clicking its header
      // should GO there, not expand a list of one (Blake, 2026-11-16: "if
      // 'Planning' only has 'planning' sub menu, when they click main header
      // menu for 'Planning' just go, don't require two clicks"). Drawn as the
      // row itself, with no toggle and no chevron, and kept as one
      // `a.silo-sb-link` inside `.silo-sb-links` so the Home mirror
      // (home-nav.js) and the palette read it exactly as before.
      //
      // The row keeps the ITEM's label, not the section's: those labels were
      // chosen deliberately for the collapsed suite rows (Performance,
      // Inventory, Workspace settings), and `data-section` still carries the
      // group name for Home's card titles. A featured one-row section is
      // handled above and is unaffected.
      if (sec.items.length === 1) {
        const item = sec.items[0];
        const isActive = item.id === active;
        const ext = item.external ? ' target="_blank" rel="noopener noreferrer"' : '';
        return `
        <div class="silo-sb-section silo-sb-section--solo" data-section="${escHtml(sec.section)}">
          <div class="silo-sb-links">
            <a class="silo-sb-link silo-sb-link--solo${isActive ? ' silo-sb-link--active' : ''}" href="${escHtml(item.href)}" data-nav-id="${escHtml(item.id)}"${ext}${isActive ? ' aria-current="page"' : ''} title="${escHtml(item.label)}">
              ${navIconHtml(item)}
              <span class="silo-sb-link-label">${escHtml(item.label)}</span>
              ${item.external ? '<span class="silo-sb-link-ext" aria-hidden="true">EXT</span>' : ''}
              ${badgeHtml(badges[item.id], 'waiting')}
            </a>
          </div>
        </div>
      `;
      }
      // A section with several rows is drawn FLAT: its rows are listed under
      // the group header above it, with no header of its own, no chevron and
      // nothing to expand. Blake picked this over the accordion on
      // 2026-12-03. `data-section` stays on the wrapper because home-nav.js
      // titles Home's cards from it.
      const links = sec.items.map(item => {
        const isActive = item.id === active;
        const ext = item.external ? ' target="_blank" rel="noopener noreferrer"' : '';
        return `<a class="silo-sb-link${isActive ? ' silo-sb-link--active' : ''}" href="${escHtml(item.href)}" data-nav-id="${escHtml(item.id)}"${ext}${isActive ? ' aria-current="page"' : ''} title="${escHtml(item.label)}">
            ${navIconHtml(item)}
            <span class="silo-sb-link-label">${escHtml(item.label)}</span>
            ${item.external ? '<span class="silo-sb-link-ext" aria-hidden="true">EXT</span>' : ''}
            ${badgeHtml(badges[item.id], 'waiting')}
          </a>`;
      }).join('');
      return `
        <div class="silo-sb-section silo-sb-section--flat" data-section="${escHtml(sec.section)}">
          <div class="silo-sb-links">${links}</div>
        </div>
      `;
    };

    // Group the sections under their headers. sidebarGroups is presentation
    // only and returns every section it was given, so a section nobody listed
    // still renders -- tolerate a cached nav-config from before it existed.
    const blocks = (Nav.sidebarGroups || ((list) => [{ label: null, sections: list }]))(NAV_SECTIONS);
    return blocks.map((block) => {
      const body = block.sections.map(renderSection).join('');
      if (!block.label) return `<div class="silo-sb-group">${body}</div>`;
      // The header is a label, not a control: there is nothing to toggle.
      // Collapsed, it becomes a hairline (beacon.css) so the rail still shows
      // where one group ends and the next begins.
      return `
        <div class="silo-sb-group" data-group="${escHtml(block.label)}">
          <div class="silo-sb-group-label" role="presentation">${escHtml(block.label)}</div>
          ${body}
        </div>
      `;
    }).join('');
  }

  // Company name doubles as the switcher — the picker self-loads
  // memberships and returns here via ?next= after set_active_company.
  // Factored out so the post-mount reconciliation below (mount()'s
  // ensureActiveCompany() repaint) can redraw exactly this markup when the
  // resolved company differs from what first paint showed, rather than
  // drifting into a second definition of this line.
  function companyLineHtml(company) {
    const switchHref = '/v2/company-picker.html?next='
      + encodeURIComponent(window.location.pathname + window.location.search);
    return company?.title
      ? `<a href="${escHtml(switchHref)}" title="Switch company" style="color:inherit;text-decoration:none;">${escHtml(company.title)} <span style="opacity:.55" aria-hidden="true">⇄</span></a>`
      // No environment label in the chrome: it reads as somebody's dev build
      // to anyone being shown the product. Blank until the company resolves.
      : '';
  }

  function renderSidebar(opts) {
    const { active, user } = opts;
    const company = getActiveCompany();
    const companyLine = companyLineHtml(company);

    return `
      <aside class="silo-sidebar" role="navigation" aria-label="SILO menu">
        <div class="silo-sb-brand">
          <div style="display:flex; align-items:center; gap:9px; min-width:0;">
            <div class="silo-sb-logo">S</div>
            <div class="silo-sb-brand-text">
              <div class="silo-sb-name">SILO</div>
              <div class="silo-sb-ver">${companyLine}</div>
            </div>
          </div>
          <button class="silo-sb-collapse" type="button" data-silo-action="collapse" aria-label="Collapse sidebar">
            ${ICONS.collapse}
          </button>
        </div>

        <div class="silo-sb-search">
          <div class="silo-sb-search-inner" data-silo-action="search" role="button" tabindex="0">
            <span class="silo-sb-search-icon">${ICONS.search}</span>
            <span>Jump to…</span>
            <span class="kbd">⌘K</span>
          </div>
        </div>

        <nav class="silo-sb-nav" id="siloSbNav">
          ${renderNavSections(active, undefined, user && user.role)}
        </nav>

        <div class="silo-sb-footer">
          <div class="silo-sb-user">
            ${renderSidebarAvatar(user, opts.avatarUrl)}
            <div class="silo-sb-user-text">
              <span class="silo-sb-user-name">${escHtml(shortName(user && user.email))}</span>
              <span class="silo-sb-user-role" data-silo-role>${escHtml(roleLabel(user && user.role))}</span>
            </div>
          </div>
        </div>
      </aside>
    `;
  }

  // Falls back to the old plain-initials markup if avatar.js isn't loaded
  // on a given page yet — never a hard dependency.
  function renderSidebarAvatar(user, avatarUrl) {
    if (window.SiloAvatar) {
      return window.SiloAvatar.html({ email: user && user.email, avatarUrl: avatarUrl || null }, 'sm', 'silo-sb-avatar');
    }
    return `<div class="silo-sb-avatar">${escHtml((user && user.email || 'U').slice(0, 2).toUpperCase())}</div>`;
  }

  function shortName(email) {
    if (!email) return 'Signed in';
    const local = email.split('@')[0] || email;
    return local.length > 18 ? local.slice(0, 16) + '…' : local;
  }

  function roleLabel(role) {
    const value = String(role || '').trim().toLowerCase();
    return ({
      owner_admin: 'Owner', owner: 'Owner', executive: 'Executive',
      admin: 'Admin', member: 'Member', user: 'Member', viewer: 'Viewer',
    })[value] || 'Member';
  }

  /* ---- Notification bell -------------------------------------------------
     Two scopes, one surface: what is targeted at YOU, and what is waiting on
     your DEPARTMENT with nobody on it. Rows come from silo_notifications_v,
     which is security_invoker -- the policy on silo_notifications is the only
     thing deciding what anyone sees, and this code adds no gate of its own.

     Deliberately a feed of EVENTS, not a count of open work: one company had
     184 open payment requests with zero assigned when this was built, so a
     backlog badge would have read "300+" forever. Open work and Home's
     "Needs you" remain the places the work is DONE; the footer links there.

     Fail-soft everywhere: this runs on every page in the product, so a
     missing table (frontend deployed before its migration applied), a denied
     policy or an offline client must leave the chrome exactly as it was --
     no badge, no panel, no console noise beyond one warning.
  -------------------------------------------------------------------------- */

  const BELL_PAGE_SIZE = 25;
  let bellState = { open: false, scope: 'mine', counts: null, loading: false, broken: false };

  function bellEls() {
    return {
      wrap:  document.querySelector('.silo-bell'),
      btn:   document.querySelector('[data-silo-action="bell"]'),
      count: document.querySelector('[data-silo-bell-count]'),
      panel: document.querySelector('[data-silo-bell-panel]'),
    };
  }

  function bellLabel(dept) {
    const d = (dept || '').trim();
    if (!d) return 'Department';
    return d.charAt(0).toUpperCase() + d.slice(1);
  }

  function bellWhen(iso) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.round(hrs / 24);
    if (days === 1) return 'yesterday';
    if (days < 7) return `${days}d ago`;
    return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  // "payment_request.new" -> "Payment request"
  function bellTag(kind) {
    const prefix = String(kind || '').split('.')[0].replace(/_/g, ' ').trim();
    if (!prefix) return 'Update';
    return prefix.charAt(0).toUpperCase() + prefix.slice(1);
  }

  async function refreshBellCounts(opts) {
    const db = opts && opts.supabaseClient;
    const { count } = bellEls();
    if (!db || !count || bellState.broken) return;
    try {
      // Always an args object: a bare rpc() leaves `args` undefined, which
      // some test doubles record and then read through.
      const { data, error } = await db.rpc('silo_notification_counts', {});
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      bellState.counts = row || { mine: 0, department: 0, department_label: null };
      const mine = Number(bellState.counts.mine) || 0;
      count.textContent = mine > 99 ? '99+' : String(mine);
      count.hidden = mine === 0;
    } catch (e) {
      // Most often: the migration has not applied yet on this environment.
      bellState.broken = true;
      count.hidden = true;
      console.warn('SiloChrome bell: counts unavailable', e && e.message ? e.message : e);
    }
  }

  function renderBellRows(rows, scope) {
    if (!rows.length) {
      return `<div class="silo-bell-empty">${scope === 'mine'
        ? 'Nothing is waiting on you.'
        : 'Nothing is waiting on your department.'}</div>`;
    }
    return rows.map((r) => `
      <a class="silo-bell-row${r.is_read ? '' : ' silo-bell-row--unread'}"
         href="${escHtml(r.url || '#')}" data-silo-bell-item="${escHtml(r.id)}">
        <span class="silo-bell-dot"></span>
        <span class="silo-bell-body">
          <span class="silo-bell-title">${escHtml(r.title || '')}</span>${r.detail ? `
          <span class="silo-bell-detail">${escHtml(r.detail)}</span>` : ''}
          <span class="silo-bell-meta">
            <span class="silo-bell-tag${r.severity === 'alert' ? ' silo-bell-tag--alert'
              : r.severity === 'warn' ? ' silo-bell-tag--warn' : ''}">${escHtml(bellTag(r.kind))}</span>
            <span>${escHtml(bellWhen(r.created_at))}</span>
          </span>
        </span>
      </a>`).join('');
  }

  function renderBellPanel(bodyHtml) {
    const c = bellState.counts || {};
    const mine = Number(c.mine) || 0;
    const dept = Number(c.department) || 0;
    const tab = (scope, label, n) => `
      <button class="silo-bell-tab" type="button" data-silo-action="bell-tab" data-scope="${scope}"
              aria-selected="${bellState.scope === scope}">
        ${escHtml(label)}${n ? ` <b>${n > 99 ? '99+' : n}</b>` : ''}
      </button>`;
    return `
      <div class="silo-bell-tabs">
        ${tab('mine', 'My items', mine)}
        ${tab('department', bellLabel(c.department_label), dept)}
      </div>
      <div class="silo-bell-head">
        <span>Recent</span>
        <button type="button" data-silo-action="bell-read-all">Mark all read</button>
      </div>
      <div class="silo-bell-list">${bodyHtml}</div>
      <div class="silo-bell-foot">
        <a href="/v2/finance.html">Open work &rarr;</a>
        <span>Last 30 days</span>
      </div>`;
  }

  async function loadBell(opts) {
    const db = opts && opts.supabaseClient;
    const { panel } = bellEls();
    if (!panel) return;
    if (!db || bellState.broken) {
      panel.innerHTML = renderBellPanel('<div class="silo-bell-empty">Notifications are unavailable here.</div>');
      return;
    }
    bellState.loading = true;
    panel.innerHTML = renderBellPanel('<div class="silo-bell-empty">Loading&hellip;</div>');
    try {
      let q = db.from('silo_notifications_v')
                .select('*')
                .order('created_at', { ascending: false })
                .limit(BELL_PAGE_SIZE);
      q = bellState.scope === 'mine' ? q.eq('is_mine', true) : q.eq('is_mine', false);
      const { data, error } = await q;
      if (error) throw error;
      panel.innerHTML = renderBellPanel(renderBellRows(data || [], bellState.scope));
    } catch (e) {
      bellState.broken = true;
      panel.innerHTML = renderBellPanel('<div class="silo-bell-empty">Notifications are unavailable here.</div>');
      console.warn('SiloChrome bell: feed unavailable', e && e.message ? e.message : e);
    } finally {
      bellState.loading = false;
    }
  }

  function setBellOpen(open, opts) {
    const { btn, panel } = bellEls();
    if (!panel || !btn) return;
    bellState.open = open;
    panel.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) loadBell(opts);
  }

  function toggleBell(opts) {
    if (bellState.open) { setBellOpen(false, opts); return; }
    refreshBellCounts(opts).finally(() => setBellOpen(true, opts));
  }

  function setBellTab(scope, opts) {
    if (scope !== 'mine' && scope !== 'department') return;
    bellState.scope = scope;
    loadBell(opts);
  }

  async function markBellRead(opts, ids) {
    const db = opts && opts.supabaseClient;
    if (!db || bellState.broken) return;
    try {
      // null marks everything this person can see; the RPC is SECURITY
      // INVOKER, so their own RLS decides what that is.
      await db.rpc('silo_notifications_mark_read', ids ? { p_ids: ids } : {});
    } catch (e) {
      console.warn('SiloChrome bell: mark read failed', e && e.message ? e.message : e);
      return;
    }
    await refreshBellCounts(opts);
    if (bellState.open) await loadBell(opts);
  }

  function wireBell(opts) {
    const { wrap, panel } = bellEls();
    if (!wrap || !panel) return;

    // A click on a row marks just that row read and then follows the link.
    // Marking first would risk losing it to the navigation, so the navigation
    // waits for the write -- it is one round trip and the row is already open
    // in front of the person.
    panel.addEventListener('click', (e) => {
      const row = e.target.closest('[data-silo-bell-item]');
      if (!row) return;
      const href = row.getAttribute('href');
      if (!href || href === '#') return;
      e.preventDefault();
      markBellRead(opts, [row.getAttribute('data-silo-bell-item')])
        .finally(() => { window.location.href = href; });
    });

    // CAPTURE phase on purpose. A click on a tab re-renders the panel in the
    // bubbling handler above, which DETACHES the clicked element -- so by the
    // time a bubbling outside-click listener ran, closest('.silo-bell') was
    // null and switching tabs closed the panel instead of switching it.
    document.addEventListener('click', (e) => {
      if (!bellState.open) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t && t.closest('.silo-bell')) return;
      setBellOpen(false, opts);
    }, true);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && bellState.open) setBellOpen(false, opts);
    });

    // A notice read on the page itself is read here too.
    window.addEventListener('silo-notices-changed', () => refreshBellCounts(opts));
    refreshBellCounts(opts);
  }

  function renderUtility(opts) {
    const crumbs = (opts.crumbs || []).map((c, i, a) => {
      const last = i === a.length - 1;
      return `<span class="${last ? 'crumb-last' : ''}">${escHtml(c)}</span>${last ? '' : '<span class="crumb-sep">/</span>'}`;
    }).join('');
    return `
      <div class="silo-utility">
        <button class="silo-icon-btn silo-nav-toggle" type="button" data-silo-action="nav-toggle" aria-label="Open menu" aria-expanded="false">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" width="14" height="14"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>
        </button>
        <div class="silo-crumbs">${crumbs}</div>
        <div class="silo-utility-spacer"></div>
        <div class="silo-utility-divider"></div>
        <span class="bcn-pill" data-silo-role>${escHtml(roleLabel(opts.user && opts.user.role))}</span>
        <button class="silo-icon-btn" type="button" data-silo-action="theme" aria-label="Toggle theme" data-silo-theme-icon>${ICONS.moon}</button>
        <span class="silo-bell">
          <button class="silo-icon-btn" type="button" data-silo-action="bell" aria-label="Notifications"
                  aria-expanded="false" aria-controls="siloBellPanel">${ICONS.bell}</button>
          <span class="silo-bell-count" data-silo-bell-count hidden></span>
          <div class="silo-bell-panel" id="siloBellPanel" data-silo-bell-panel hidden></div>
        </span>
        <button class="silo-icon-btn" type="button" data-silo-action="signout" aria-label="Sign out" title="Sign out">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="14" height="14">
            <path d="M15 16l4-4-4-4"/><line x1="19" y1="12" x2="9" y2="12"/><path d="M11 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6"/>
          </svg>
        </button>
      </div>
    `;
  }

  /* ---- Command palette (the sidebar's "Jump to…" / ⌘K) -------------------
     Fed by the SAME navSectionsForCompany() call renderNavSections() uses, so
     profile / department / role / grantTable filtering applies unchanged — a
     page deliberately kept out of nav-config.js (parked, or still in testing)
     is not reachable here either. This is a faster route to the menu, never a
     route around it, and it is still UX only: RLS remains the boundary. */
  let paletteEl = null;
  let paletteRole = null;
  let paletteItems = [];
  let paletteCursor = 0;

  function paletteSource() {
    // searchSections drops rows marked `unlisted`: a page reachable by URL
    // that is not offered anywhere a person browses. The rule lives in
    // nav-config.js with every other nav rule; this file only asks for it, and
    // tolerates a cached nav-config from before it existed.
    const sections = (Nav.searchSections || ((x) => x))(navSectionsForCompany(
      getActiveCompany(), getCachedDepartment(), paletteRole, getCachedGrantIds()
    ));
    const out = [];
    for (const sec of sections) {
      for (const item of sec.items) out.push({ ...item, section: sec.section });
    }
    return out;
  }

  // Lower score sorts first; ties keep nav order. Label-prefix beats
  // label-substring beats a section-name hit, and a subsequence match
  // ("pobld" → "PO Builder") is the last resort. -1 means no match.
  function paletteScore(item, q) {
    if (!q) return 0;
    const label = item.label.toLowerCase();
    const at = label.indexOf(q);
    if (at === 0) return 0;
    if (at > 0) return 1;
    if ((label + ' ' + item.section.toLowerCase()).includes(q)) return 2;
    let i = 0;
    for (const ch of label) if (ch === q[i]) i++;
    return i === q.length ? 3 : -1;
  }

  function paletteFilter(q) {
    const scored = [];
    paletteSource().forEach((item, idx) => {
      const score = paletteScore(item, q);
      if (score >= 0) scored.push({ item, score, idx });
    });
    scored.sort((a, b) => a.score - b.score || a.idx - b.idx);
    return scored.map((s) => s.item);
  }

  function paletteHighlight(label, q) {
    const at = q ? label.toLowerCase().indexOf(q) : -1;
    if (at < 0) return escHtml(label);
    return escHtml(label.slice(0, at))
      + '<mark>' + escHtml(label.slice(at, at + q.length)) + '</mark>'
      + escHtml(label.slice(at + q.length));
  }

  function paletteRenderList() {
    const listEl = paletteEl.querySelector('.silo-palette-list');
    const q = paletteEl.querySelector('.silo-palette-input').value.trim().toLowerCase();
    paletteItems = paletteFilter(q);
    if (paletteCursor >= paletteItems.length) paletteCursor = 0;
    if (!paletteItems.length) {
      listEl.innerHTML = '<div class="silo-palette-empty">No menu item matches that.</div>';
      return;
    }
    listEl.innerHTML = paletteItems.map((item, i) => {
      const on = i === paletteCursor;
      const ext = item.external ? ' target="_blank" rel="noopener noreferrer"' : '';
      return `<a class="silo-palette-item${on ? ' silo-palette-item--on' : ''}" href="${escHtml(item.href)}" data-palette-idx="${i}" role="option" aria-selected="${on}"${ext}>
          <span class="silo-palette-item-label">${paletteHighlight(item.label, q)}</span>
          <span class="silo-palette-item-section">${escHtml(item.section)}</span>
        </a>`;
    }).join('');
    const onEl = listEl.querySelector('.silo-palette-item--on');
    if (onEl && onEl.scrollIntoView) onEl.scrollIntoView({ block: 'nearest' });
  }

  function paletteMove(delta) {
    if (!paletteItems.length) return;
    paletteCursor = (paletteCursor + delta + paletteItems.length) % paletteItems.length;
    paletteRenderList();
  }

  function paletteGo(item) {
    closePalette();
    if (item.external) window.open(item.href, '_blank', 'noopener');
    else window.location.href = item.href;
  }

  function ensurePalette() {
    if (paletteEl) return paletteEl;
    paletteEl = el(`
      <div class="silo-palette" hidden>
        <div class="silo-palette-box" role="dialog" aria-modal="true" aria-label="Jump to page">
          <div class="silo-palette-field">
            <span class="silo-palette-icon" aria-hidden="true">${ICONS.search}</span>
            <input class="silo-palette-input" type="text" placeholder="Jump to…" autocomplete="off" spellcheck="false"
                   role="combobox" aria-expanded="true" aria-controls="siloPaletteList" aria-autocomplete="list" />
            <span class="silo-palette-esc">ESC</span>
          </div>
          <div class="silo-palette-list" id="siloPaletteList" role="listbox" aria-label="Menu items"></div>
        </div>
      </div>
    `);
    document.body.appendChild(paletteEl);

    const input = paletteEl.querySelector('.silo-palette-input');
    input.addEventListener('input', () => { paletteCursor = 0; paletteRenderList(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); paletteMove(1); }
      else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) { e.preventDefault(); paletteMove(-1); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        const item = paletteItems[paletteCursor];
        if (item) paletteGo(item);
      } else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
    });

    paletteEl.addEventListener('click', (e) => {
      // A click on a row lets the anchor navigate on its own; closing here
      // just keeps the overlay from flashing during the page swap.
      if (e.target.closest('.silo-palette-item')) { closePalette(); return; }
      if (!e.target.closest('.silo-palette-box')) closePalette();
    });

    paletteEl.addEventListener('mousemove', (e) => {
      const row = e.target.closest('.silo-palette-item');
      if (!row) return;
      const idx = Number(row.getAttribute('data-palette-idx'));
      if (idx === paletteCursor) return;
      paletteCursor = idx;
      paletteEl.querySelectorAll('.silo-palette-item').forEach((n, i) => {
        n.classList.toggle('silo-palette-item--on', i === idx);
        n.setAttribute('aria-selected', i === idx ? 'true' : 'false');
      });
    });

    return paletteEl;
  }

  function isPaletteOpen() { return !!paletteEl && !paletteEl.hidden; }

  function openPalette() {
    ensurePalette();
    paletteEl.hidden = false;
    const input = paletteEl.querySelector('.silo-palette-input');
    input.value = '';
    paletteCursor = 0;
    paletteRenderList();
    input.focus();
  }

  function closePalette() {
    if (paletteEl) paletteEl.hidden = true;
  }


  /* ---- Phone layer (2026-12-08) ------------------------------------------
     Three pieces, all of them no-ops above 760px (v2-mobile.css decides):

       renderTabBar   a bottom bar with the four destinations a phone needs.
                      A slot is drawn ONLY when the rendered sidebar actually
                      contains that link, so every existing gate -- profile,
                      role, department, grantTable -- applies here with no
                      second copy of the rules, and a workspace that cannot
                      see Ask SILO gets three tabs rather than a dead one.
       labelPhoneRows writes each table cell's column name onto the cell, so
                      `table[data-mobile="rows"]` can read as list rows
                      instead of a sideways scroll. Driven off the table's own
                      <thead>, re-run when the page repaints its rows.
       desktopOnly    a page that genuinely needs a keyboard says so, and
                      offers the one action that does work on a phone.
     -------------------------------------------------------------------- */

  const TAB_ICONS = {
    home:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>',
    ask:     '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/></svg>',
    reports: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="1"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="3" y1="9" x2="21" y2="9"/></svg>',
    menu:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>',
  };

  // The destinations are declared in nav-config.js (`phoneTab` on the row),
  // not here: CLAUDE.md's rule is that nav lives in one file, and an href
  // changed there -- which happened to the projections rows on 2026-11-28 --
  // would otherwise silently drop a tab. Approve joins the list when
  // /v2/approve.html exists; until then a phone reaches cards through Ask
  // SILO, which is where they are raised.
  function phoneTabs() {
    const declared = (Nav && Nav.PHONE_TABS) || [];
    return declared.slice().sort((a, b) => (a.order || 99) - (b.order || 99));
  }

  function pathOf(href) {
    try { return new URL(href, location.origin).pathname; } catch { return String(href || ''); }
  }

  function renderTabBar(sidebarEl, currentPath) {
    const have = new Set(
      Array.from(sidebarEl.querySelectorAll('a[href]')).map((a) => pathOf(a.getAttribute('href')))
    );
    const slots = phoneTabs().filter((t) => have.has(pathOf(t.href))).map((t) => {
      const on = currentPath === pathOf(t.href);
      // A key with no icon draws nothing rather than the word "undefined".
      const icon = TAB_ICONS[t.key] || '';
      return `<a href="${escHtml(t.href)}"${on ? ' aria-current="page"' : ''}>${icon}<span>${escHtml(t.label)}</span></a>`;
    });
    // The menu slot is the drawer, which every page has, so it is always last
    // and always present. With no other slot the bar would duplicate the
    // header's own menu button, so it is not drawn at all.
    if (!slots.length) return '';
    slots.push(
      // A distinct action name, not "nav-toggle": that one already exists on
      // the header button, and a suite that clicks it by attribute (v3's
      // product-workflow does) would resolve two elements and fail.
      `<a href="#" data-silo-action="nav-menu" aria-label="Open menu">${TAB_ICONS.menu}<span>Menu</span></a>`
    );
    return `<nav class="silo-tabbar" data-silo-tabbar aria-label="Sections">${slots.join('')}</nav>`;
  }

  function paintTabBar(appEl, sidebarEl) {
    const html = renderTabBar(sidebarEl, location.pathname);
    const existing = appEl.querySelector('[data-silo-tabbar]');
    if (!html) { if (existing) existing.remove(); return; }
    if (existing) existing.outerHTML = html;
    else appEl.appendChild(el(html));
  }

  function headerLabels(table) {
    const head = table.tHead;
    if (!head || !head.rows.length) return [];
    const row = head.rows[head.rows.length - 1];
    const out = [];
    for (const th of row.cells) {
      const span = Math.max(1, th.colSpan || 1);
      const text = (th.textContent || '').trim().replace(/\s+/g, ' ');
      // A spanning header names no single column, so its columns get no label
      // rather than the wrong one.
      for (let i = 0; i < span; i++) out.push(span === 1 ? text : '');
    }
    return out;
  }

  function cellHidden(cell) {
    if (cell.hidden) return true;
    // The cell's OWN display, which is readable even inside a pane the page
    // has hidden -- offsetParent would call every cell hidden there.
    try { return getComputedStyle(cell).display === 'none'; } catch { return false; }
  }

  // The first cell the page is actually SHOWING, by index in tr.cells.
  function firstShownCell(tr) {
    for (let i = 0; i < tr.cells.length; i++) {
      const cell = tr.cells[i];
      if (Math.max(1, cell.colSpan || 1) !== 1) continue;
      if (!cellHidden(cell)) return i;
    }
    return 0;
  }

  function labelRow(tr, labels, headIndex) {
    let col = 0;
    const head = headIndex >= 0 ? headIndex : firstShownCell(tr);
    for (let i = 0; i < tr.cells.length; i++) {
      const cell = tr.cells[i];
      const span = Math.max(1, cell.colSpan || 1);
      const label = span === 1 ? (labels[col] || '') : '';   // '' when unaligned
      if (i === head && span === 1) {
        // The row's identity: no label, drawn as the row's own heading.
        cell.setAttribute('data-mobile-row-head', '');
        cell.removeAttribute('data-label');
      } else {
        cell.removeAttribute('data-mobile-row-head');
        if (label) cell.setAttribute('data-label', label);
        else cell.removeAttribute('data-label');
      }
      col += span;
    }
  }

  function columnCount(tr) {
    let n = 0;
    for (const cell of tr.cells) n += Math.max(1, cell.colSpan || 1);
    return n;
  }

  // Only a phone renders a label, and a page can repaint a thousand rows on
  // every keystroke (po-report's search re-renders both tbodies), so the work
  // is not done at all above the breakpoint. 760px is the phone layer's own
  // width, in one place.
  const PHONE_MQ = '(max-width: 760px)';
  function onPhone() {
    try { return window.matchMedia(PHONE_MQ).matches; } catch { return true; }
  }

  function labelPhoneRows(root) {
    if (!onPhone()) return;
    const scope = root && root.querySelectorAll ? root : document;
    const tables = scope.querySelectorAll('table[data-mobile="rows"]');
    for (const table of tables) {
      const labels = headerLabels(table);
      if (!labels.length) continue;
      for (const body of table.tBodies) {
        // Which column holds the row's identity is a property of the TABLE
        // (which columns the page is showing), so it is resolved once rather
        // than with a getComputedStyle per row.
        let headIndex = -1;
        for (const tr of body.rows) {
          if (headIndex < 0) headIndex = firstShownCell(tr);
          // A row with a different number of columns than the head cannot be
          // labelled by position, and a label that is off by one puts every
          // value under the wrong heading -- which is worse than no label at
          // all and reads as real data. tasks.html does exactly this: its
          // default view omits the Order cell the head still declares.
          // The identity cell is still marked, so the row keeps its heading.
          const aligned = columnCount(tr) === labels.length;
          labelRow(tr, aligned ? labels : [], headIndex);
        }
      }
    }
  }

  // Pages repaint their own rows from a query, so the labels have to follow
  // the DOM rather than the load. One observer for the document is cheaper
  // than one per table and survives a table that appears later.
  let phoneRowObserver = null;
  function watchPhoneRows() {
    if (phoneRowObserver || typeof MutationObserver !== 'function') return;
    let queued = false;
    phoneRowObserver = new MutationObserver((records) => {
      if (queued) return;
      const touched = records.some((r) => {
        const t = r.target;
        return t && t.closest && t.closest('table[data-mobile="rows"]');
      }) || records.some((r) => Array.from(r.addedNodes).some(
        (n) => n.nodeType === 1 && (n.matches?.('table[data-mobile="rows"]') || n.querySelector?.('table[data-mobile="rows"]'))
      ));
      if (!touched) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; labelPhoneRows(document); });
    });
    phoneRowObserver.observe(document.documentElement, { childList: true, subtree: true });
    // Rotating a tablet, or dragging a window narrow, crosses the breakpoint
    // with the rows already drawn and unlabelled.
    try {
      window.matchMedia(PHONE_MQ).addEventListener('change', () => labelPhoneRows(document));
    } catch { /* older engines: the next repaint labels them */ }
  }

  /* A page that cannot be used on a phone. Every block of the page's own
     column is hidden by ATTRIBUTE -- CSS acts on it only under 760px, so
     rotating a tablet or widening the window brings the page straight back,
     and nothing is removed from the DOM or from the menu.

     Three things are deliberately NOT hidden:
       - the page title, so the phone shows where it is;
       - `.bcn-status`, the page's only way to report an error. A page whose
         write paths still run (po-builder.html follows ?fromConcept= and
         creates a PO) would otherwise succeed or fail in silence;
       - the gate card itself.
     And the kept header's ACTION controls are swept: PO Builder's header
     carries "Apply prior FOB", which rewrites every line's unit cost with no
     confirmation, and a gate that says "you cannot use this page here" must
     not leave a mistap able to do that.

     A block the page adds LATER is swept too (the suite strip repaints itself
     from the company/role reconciliation), for as long as the card is there. */
  function sweepForGate(host) {
    for (const child of Array.from(host.children)) {
      if (child.classList.contains('silo-utility')) continue;
      if (child.classList.contains('silo-desktop-only')) continue;
      if (child.classList.contains('bcn-status')) continue;
      if (child.matches('header.bcn-header')) {
        for (const actions of child.querySelectorAll('.bcn-header-actions')) {
          actions.setAttribute('data-silo-desktop-hidden', '');
        }
        continue;
      }
      child.setAttribute('data-silo-desktop-hidden', '');
    }
  }

  function desktopOnly(options) {
    const o = options || {};
    const host = document.querySelector(o.into || '.silo-main') || document.body;
    if (host.querySelector(':scope > .silo-desktop-only')) return;
    sweepForGate(host);
    const action = o.action && o.action.href
      ? `<a class="bcn-btn bcn-btn--primary" href="${escHtml(o.action.href)}">${escHtml(o.action.label || 'Open')}</a>`
      : '';
    host.appendChild(el(
      `<section class="silo-desktop-only">
         <h2>${escHtml(o.title || 'Open on a computer')}</h2>
         <p>${escHtml(o.note || 'This page needs a bigger screen.')}</p>
         ${action}
       </section>`
    ));
    if (typeof MutationObserver !== 'function') return;
    new MutationObserver(() => {
      if (!host.querySelector(':scope > .silo-desktop-only')) return;
      sweepForGate(host);
    }).observe(host, { childList: true });
  }

  function mount(opts) {
    opts = opts || {};
    const appEl = typeof opts.appEl === 'string' ? document.querySelector(opts.appEl) : opts.appEl;
    if (!appEl) { console.error('SiloChrome.mount: appEl not found'); return; }

    // The palette filters by the same role the sidebar renders with. This is
    // replaced by the active workspace membership as soon as it resolves.
    let effectiveRole = (opts.user && opts.user.role) || null;
    paletteRole = effectiveRole;
    navBadges = getCachedBadges();

    // restore collapsed state
    const collapsed = localStorage.getItem(LS_COLLAPSED) === '1';
    appEl.setAttribute('data-collapsed', collapsed ? 'true' : 'false');

    // restore theme
    const theme = localStorage.getItem(LS_THEME) || 'light';
    document.documentElement.setAttribute('data-theme', theme);

    opts.avatarUrl = opts.avatarUrl || getCachedAvatarUrl();
    // A suite page highlights its ONE sidebar row, not a row per tab: the
    // strip is the navigation within the suite. Same mapping for both suites.
    let navActive = opts.active;
    if (window.SiloAccounting?.contains(navActive)) navActive = 'finance/accounting';
    else if (window.SiloWorkspaceSettings?.contains(navActive)) navActive = 'settings/workspace';
    else if (window.SiloSeoSuite?.contains(navActive)) navActive = 'reports/seo';
    else if (window.SiloAdStudioSuite?.contains(navActive)) navActive = 'reports/ad-studio';
    else if (window.SiloPerformanceSuite?.contains(navActive)) navActive = Nav.PERFORMANCE_ROW || navActive;
    else if (window.SiloPurchasingSuite?.contains(navActive)) navActive = Nav.PURCHASING_ROW || navActive;
    else if (window.SiloProjectionsSuite?.contains(navActive)) navActive = Nav.PROJECTIONS_ROW || navActive;
    else if (window.SiloSuiteNav?.contains(navActive)) navActive = window.SiloSuiteNav.rowOf(navActive);
    // Ad Studio and SEO are themselves tabs of the Marketing row, so a page
    // that resolved to one of them resolves once more to the row the sidebar
    // actually draws (2026-11-13).
    if (Nav.PERFORMANCE_ROW && (Nav.PERFORMANCE_SUITE_PAGES || []).some(([id]) => id === navActive)) {
      navActive = Nav.PERFORMANCE_ROW;
    }
    const sidebar = el(renderSidebar({ ...opts, active: navActive }));
    // What first paint's sidebar LABEL actually shows, so the reconciliation
    // below only touches the DOM when ensureActiveCompany() resolves a
    // DIFFERENT company than this -- a normal load (cache already correct)
    // never flickers it.
    let lastRenderedCompanyId = getActiveCompany()?.id || null;
    // The company this PAGE was built for. Pages read the company once, at
    // load (products.html, po-builder.html: `const _co = getActiveCompany()`),
    // so if the server's active company is later found to differ, the
    // sidebar is not the only thing that is wrong -- everything on screen
    // belongs to the old company and every further query filters by it while
    // RLS reads the new one. Repainting the label alone (the 2026-09-30 first
    // pass) made that worse: the right name over the wrong page.
    // A deep link with nothing cached has no company yet. Its queries ran
    // against whatever the server had active at load, so the first company
    // the check below resolves is recorded as this page's company. Without
    // that, a tab opened from a link would never notice a later switch.
    let mountedCompany = getActiveCompany();
    let mountedCompanyId = mountedCompany?.id || null;
    const backdrop = el('<div class="silo-nav-backdrop" data-silo-nav-backdrop hidden></div>');
    appEl.prepend(sidebar);
    appEl.prepend(backdrop);

    const mainEl = appEl.querySelector('.silo-main');
    if (mainEl) {
      const util = el(renderUtility(opts));
      mainEl.prepend(util);
      updateThemeIcon();
      wireBell(opts);
      window.SiloAccounting?.mount(mainEl, opts.active, { supabaseClient: opts.supabaseClient });
      window.SiloWorkspaceSettings?.mount(mainEl, opts.active);
      window.SiloSeoSuite?.mount(mainEl, opts.active);
      window.SiloAdStudioSuite?.mount(mainEl, opts.active);
      window.SiloPerformanceSuite?.mount(mainEl, opts.active);
      window.SiloPurchasingSuite?.mount(mainEl, opts.active);
      window.SiloProjectionsSuite?.mount(mainEl, opts.active);
      window.SiloSuiteNav?.mount(mainEl, opts.active);
    }

    // First render of a session may predate the department fetch — re-render
    // the nav once it resolves so gated links appear/disappear correctly.
    if (!getCachedDepartment() && opts.supabaseClient) {
      resolveDepartment(opts.supabaseClient).then((dept) => {
        if (!dept) return;
        const navEl = sidebar.querySelector('#siloSbNav');
        if (navEl) navEl.innerHTML = renderNavSections(navActive, dept, effectiveRole);
        paintTabBar(appEl, sidebar);
        refreshSuiteStrips(mainEl, opts.active);
      });
    }

    // Same deal for grant-based unlocks (e.g. Ask SILO access granted via
    // backend.html without an exec/owner role) — first paint can't know
    // about a grant yet, so re-render once resolveGrantIds confirms one.
    if (!getCachedGrantIds() && opts.supabaseClient) {
      resolveGrantIds(opts.supabaseClient).then((grantIds) => {
        if (!grantIds || !grantIds.size) return;
        const navEl = sidebar.querySelector('#siloSbNav');
        // navActive, not opts.active: a suite page's own id is not a sidebar
        // id, so repainting with it left no row highlighted at all.
        if (navEl) navEl.innerHTML = renderNavSections(navActive, getCachedDepartment(), effectiveRole, grantIds);
        paintTabBar(appEl, sidebar);
        refreshSuiteStrips(mainEl, opts.active);
      });
    }

    // Badges: paint from the session cache, then refresh (they move). Only
    // repaint when the numbers changed, so a quiet page does not flicker.
    if (opts.supabaseClient) {
      resolveBadges(opts.supabaseClient).then((fresh) => {
        if (!fresh || JSON.stringify(fresh) === JSON.stringify(navBadges)) return;
        navBadges = fresh;
        const navEl = sidebar.querySelector('#siloSbNav');
        if (navEl) navEl.innerHTML = renderNavSections(navActive, getCachedDepartment(), effectiveRole, getCachedGrantIds());
      });
    }

    // Same deal for the sidebar avatar: first paint uses whatever was
    // cached this session (often nothing, on a fresh sign-in), then swaps
    // in the real photo once the profile fetch lands.
    if (!getCachedAvatarUrl() && opts.supabaseClient) {
      resolveAvatarUrl(opts.supabaseClient).then((avatarUrl) => {
        if (!avatarUrl) return;
        const userEl = sidebar.querySelector('.silo-sb-user');
        if (userEl) {
          const existing = userEl.querySelector('.silo-sb-avatar');
          if (existing) existing.outerHTML = renderSidebarAvatar(opts.user, avatarUrl);
        }
      });
    }

    // Company, role and nav-profile all key off ONE ensureActiveCompany()
    // resolution, unconditionally (not gated on an empty cache): that
    // function now self-heals a STALE cache too, not only an empty one
    // (2026-09-30, PR #830 review) -- a tab that already had a company
    // cached before another tab switched companies used to keep it forever,
    // because both this and the block this replaced used to run only when
    // getActiveCompany() was empty. Three things were wrong at once on a
    // stale tab, and all three are fixed by one repaint here:
    //   1. the SIDEBAR LABEL (companyLineHtml) kept naming the old company
    //      even once ensureActiveCompany() had corrected sessionStorage --
    //      nothing ever told THIS element to redraw from the correction.
    //   2. the NAV PROFILE (resolveNavProfile(null) answers 'standard', not
    //      'grandfathered') was stuck on whichever menu the OLD company's
    //      profile implied, for the rest of the tab's life.
    //   3. the ROLE label/gating (see below) was stuck on the old
    //      company's membership.
    // Fails quiet throughout: if ensureActiveCompany() cannot resolve a
    // company at all, first paint is left exactly as it was.
    //
    // Named and reused (2026-09-30, supplemental review) rather than a
    // mount-time-only .then(): calling this ONLY at mount fixes a tab that
    // NAVIGATES after another tab's switch, but a tab already sitting open
    // and idle through that switch never mounts again, so it never got
    // this reconciliation at all -- reproduced concretely: open Products in
    // tab A, switch companies in tab B, come back to tab A without
    // navigating, and A keeps its stale label and stale nav profile
    // indefinitely. Called again below on a cross-tab broadcast and on
    // visibility, so an already-open tab gets the SAME correction an idle
    // page load would have.
    //
    // A request that arrives while one is already running is NOT dropped:
    // the running one may have read the server before the other tab's switch
    // committed, in which case dropping the later request would leave this
    // tab stale until its next focus. It sets `rerun`, and the running call
    // starts one more pass when it finishes.
    let reconciling = false;
    let rerun = false;
    let isInitialPass = true;
    function reconcileCompanyRoleAndNav() {
      if (!opts.supabaseClient || pageSuperseded) return;
      if (reconciling) { rerun = true; return; }
      reconciling = true;
      const initial = isInitialPass;
      isInitialPass = false;
      Promise.resolve(window.__SILO_CONFIG__?.ensureActiveCompany?.(opts.supabaseClient))
        .then(async (company) => {
          if (!company?.id) return;
          // A KNOWN mismatch ensureActiveCompany() could not resolve (the
          // entities lookup for the server's own answer failed twice) --
          // company here is the OLD cached value handed back only because
          // callers need some id to scope queries by. Repainting the label,
          // role or nav-profile from it would present a value already
          // known to be wrong as though it were freshly confirmed. Leave
          // everything exactly as first paint showed it; the next
          // reconciliation attempt tries again.
          // The billing rail is the exception: it is asked of the server, not
          // of this value, so a menu never stands on the old workspace's.
          if (company._staleReconcile) {
            Nav.refreshBillingRail?.(opts.supabaseClient, company);
            return;
          }

          // The page was built for a different company than the server now
          // has active. Nothing on it can be trusted or safely used, so it is
          // replaced rather than relabelled -- see companyChangedUnderPage().
          // A deep link with no cached company adopts this first answer as
          // its own (the ordinary self-heal) and is checked from then on.
          if (!mountedCompanyId) {
            mountedCompany = company;
            mountedCompanyId = company.id;
          } else if (company.id !== mountedCompanyId) {
            companyChangedUnderPage(company, initial);
            return;
          }
          clearReloadGuard();
          // Navigation owns the preferences and fail-open handling. This same
          // reconciliation paints the sidebar and feeds the command palette.
          await Nav.loadModuleVisibility?.(opts.supabaseClient, company);

          // 1. Company label -- only touch the DOM if it actually changed,
          // so a normal load (cache already correct) never flickers it.
          if (company.id !== (lastRenderedCompanyId || null)) {
            const verEl = sidebar.querySelector('.silo-sb-ver');
            if (verEl) verEl.innerHTML = companyLineHtml(company);
            lastRenderedCompanyId = company.id;
          }

          // 2 & 3. Role -- profile-level owner/executive OUTRANKS membership
          // everywhere else in SILO (is_admin_user(), is_exec_or_owner(),
          // every EXEC_ROLES-equivalent DB gate: see CLAUDE.md's role system
          // section), and this nav refresh was the one place that rule
          // wasn't applied -- it discarded profile role outright. A
          // Baseballism executive who is merely membership 'admin' there
          // (28 of 29 profiles are) got a sidebar that could never show an
          // EXEC_ROLES-only link like SEO, no matter how the page mounted,
          // because this correction always ran and always won.
          const sess = await opts.supabaseClient.auth.getSession();
          const uid = sess?.data?.session?.user?.id;
          if (!uid) return;
          const [{ data: membership }, { data: profile }] = await Promise.all([
            opts.supabaseClient.from('entity_memberships')
              .select('role').eq('entity_id', company.id).eq('user_id', uid).maybeSingle(),
            opts.supabaseClient.from('profiles').select('role').eq('id', uid).maybeSingle(),
          ]);
          const profileRole = String(profile?.role || '').toLowerCase();
          const outranks = profileRole === 'owner' || profileRole === 'executive';
          const resolvedRole = outranks ? profileRole : membership?.role;
          if (resolvedRole) {
            effectiveRole = resolvedRole;
            paletteRole = effectiveRole;
            appEl.querySelectorAll('[data-silo-role]').forEach((node) => {
              node.textContent = roleLabel(resolvedRole);
            });
          }

          // Repaint the nav ONCE, after both the company (nav profile) and
          // the role have had their chance to change -- two separate
          // repaints here is how this drifted into missing the label fix
          // in the first place.
          const navEl = sidebar.querySelector('#siloSbNav');
          if (navEl) navEl.innerHTML = renderNavSections(
            navActive, getCachedDepartment(), effectiveRole, getCachedGrantIds());
          // The phone's tab bar is built FROM the sidebar, so it follows the
          // same repaint: a workspace on the other nav profile can offer a
          // different set of slots.
          paintTabBar(appEl, sidebar);
          // The Ad Studio strip for the same reason the sidebar is repainted:
          // one of its tabs is narrowed by nav profile, and first paint on a
          // deep link has no company yet, so it drew the smaller strip.
          refreshSuiteStrips(mainEl, opts.active);
        })
        .catch(() => {})
        .finally(() => {
          reconciling = false;
          if (rerun && !pageSuperseded) { rerun = false; reconcileCompanyRoleAndNav(); }
        });
    }

    // What to do when the page turns out to belong to another company.
    // During the FIRST pass (the page has only just loaded -- nothing typed
    // yet) the page is simply reloaded, which rebuilds it from the corrected
    // cache ensureActiveCompany() has already written. Any LATER pass means
    // the user may be mid-edit in a tab that sat open while another tab
    // switched, so the page is blocked behind a notice with a Reload button
    // instead of being reloaded out from under them: they can still see what
    // they typed, but cannot act on it under the wrong company.
    //
    // RELOAD_GUARD stops a reload loop: if the reloaded page STILL disagrees
    // with the server (sessionStorage blocked, or a failed cache write), the
    // second pass falls back to the notice rather than reloading forever.
    const RELOAD_GUARD = 'silo:company:reloaded-for';
    let pageSuperseded = false;
    function clearReloadGuard() {
      try { sessionStorage.removeItem(RELOAD_GUARD); } catch (_) { /* nothing to clear */ }
    }
    function companyChangedUnderPage(company, initial) {
      if (pageSuperseded) return;
      if (initial) {
        let guarded = false;
        try {
          guarded = sessionStorage.getItem(RELOAD_GUARD) === company.id;
          if (!guarded) sessionStorage.setItem(RELOAD_GUARD, company.id);
        } catch (_) {
          guarded = true; // cannot record the attempt, so cannot rule out a loop
        }
        if (!guarded) { pageSuperseded = true; window.location.reload(); return; }
      }
      pageSuperseded = true;
      showCompanyChangedNotice(company);
    }
    function showCompanyChangedNotice(company) {
      const was = mountedCompany?.title || 'another workspace';
      const now = company?.title || 'another workspace';
      const notice = el(`
        <div class="silo-company-changed" role="alertdialog" aria-modal="true" aria-labelledby="siloCompanyChangedTitle"
             style="position:fixed; inset:0; z-index:10000; display:flex; align-items:center; justify-content:center; padding:16px; background:rgba(15,17,23,.55);">
          <div class="bcn-card" style="max-width:440px; width:100%;">
            <div class="bcn-card-body">
              <div id="siloCompanyChangedTitle" style="font-weight:650; font-size:15px; margin-bottom:8px;">Workspace changed in another tab</div>
              <p style="margin:0 0 14px; font-size:13px; color:var(--bcn-ink-2); line-height:1.5;">
                You're now working in <strong>${escHtml(now)}</strong>, but this page was loaded for
                <strong>${escHtml(was)}</strong>. Reload before doing anything else here — nothing on this page can be
                saved to the right workspace until you do.
              </p>
              <button type="button" class="bcn-btn bcn-btn--primary" data-silo-action="reload-for-company">Reload page</button>
            </div>
          </div>
        </div>`);
      notice.querySelector('[data-silo-action="reload-for-company"]')
        .addEventListener('click', () => window.location.reload());
      // inert keeps keyboard focus and screen readers off the stale page
      // underneath, not just the mouse.
      appEl.setAttribute('inert', '');
      document.body.appendChild(notice);
      notice.querySelector('button').focus();
    }

    reconcileCompanyRoleAndNav();
    window.addEventListener('silo:modules:changed', reconcileCompanyRoleAndNav);

    // The pay gate. Its decision is billing_entitlement()'s and its drawing is
    // billing-gate.js's -- no rule about who pays lives in this file, which is
    // the same line nav gating is held to. It fails open: a module that cannot
    // load leaves the page as it is, because RLS, not a wall, is what protects
    // data.
    if (opts.supabaseClient && SELF_SRC) {
      import(new URL('billing-gate.js', SELF_SRC).href)
        .then((m) => m.applyBillingGate({ db: opts.supabaseClient, appEl }))
        .catch(() => {});
    }

    // Cross-tab wake-up: v2/company-picker.html writes this key to
    // localStorage (shared across tabs, unlike sessionStorage) right after
    // a successful switch. The written VALUE is never trusted -- it is
    // purely a nudge to re-run the SAME server-truth reconciliation above,
    // so a stale or even tampered value here cannot mislead anything.
    window.addEventListener('storage', (e) => {
      if (e.key === 'silo:company:switched') reconcileCompanyRoleAndNav();
    });
    // Fallback for the same problem, independent of the broadcast above:
    // catches a switch made from anywhere the broadcast doesn't cover, and
    // is the only mechanism at all when localStorage is blocked (private
    // browsing, storage partitioning). Cheap -- ensureActiveCompany() only
    // makes a second round trip when the cache does NOT already match the
    // server (see its own short-circuit), so a tab alt-tabbed back into
    // with nothing changed costs one lightweight profiles select.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reconcileCompanyRoleAndNav();
    });

    function setNavOpen(open) {
      appEl.classList.toggle('silo-nav-open', !!open);
      backdrop.hidden = !open;
      const toggle = appEl.querySelector('[data-silo-action="nav-toggle"]');
      if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      document.body.style.overflow = open ? 'hidden' : '';
    }

    sidebar.addEventListener('click', (e) => {
      const collapseBtn = e.target.closest('[data-silo-action="collapse"]');
      if (collapseBtn) {
        e.preventDefault();
        toggleCollapse(appEl);
        return;
      }
      if (e.target.closest('[data-silo-action="search"]')) {
        e.preventDefault();
        setNavOpen(false);   // mobile: the box lives inside the drawer
        openPalette();
        return;
      }
      // Clicking anywhere on the collapsed rail expands it
      if (appEl.getAttribute('data-collapsed') === 'true') {
        toggleCollapse(appEl);
        return;
      }
      // There is no section toggle any more: every row is drawn, always.
      if (e.target.closest('.silo-sb-link, .silo-sb-feature')) {
        setNavOpen(false);
      }
    });

    sidebar.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (!e.target.closest('[data-silo-action="search"]')) return;
      e.preventDefault();
      setNavOpen(false);
      openPalette();
    });

    backdrop.addEventListener('click', () => setNavOpen(false));

    // The tab bar is a sibling of .silo-main, so the page-level handler below
    // never sees it. Its Menu slot opens the SAME drawer the header does.
    appEl.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-silo-tabbar] [data-silo-action="nav-menu"]');
      if (!tab) return;
      e.preventDefault();
      setNavOpen(!appEl.classList.contains('silo-nav-open'));
    });

    if (mainEl) {
      mainEl.addEventListener('click', (e) => {
        const t = e.target.closest('[data-silo-action]');
        if (!t) return;
        const action = t.getAttribute('data-silo-action');
        if (action === 'nav-toggle') { e.preventDefault(); setNavOpen(!appEl.classList.contains('silo-nav-open')); }
        if (action === 'theme') { e.preventDefault(); toggleTheme(); }
        if (action === 'signout') { e.preventDefault(); signOut(opts); }
        if (action === 'bell') { e.preventDefault(); toggleBell(opts); }
        if (action === 'bell-tab') { e.preventDefault(); setBellTab(t.getAttribute('data-scope'), opts); }
        if (action === 'bell-read-all') { e.preventDefault(); markBellRead(opts, null); }
      });
    }

    document.addEventListener('keydown', (e) => {
      // A page that handles ⌘K itself wins, and a second mount on the same
      // document can't undo the first one's work (both listeners see the
      // same event, so without this the second would close what the first
      // just opened).
      if (e.defaultPrevented) return;
      if (e.key === 'Escape' && isPaletteOpen()) {
        closePalette();
        return;
      }
      if (e.key === 'Escape' && appEl.classList.contains('silo-nav-open')) {
        setNavOpen(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (isPaletteOpen()) { closePalette(); return; }
        setNavOpen(false);
        openPalette();
      }
    });

    paintTabBar(appEl, sidebar);
    labelPhoneRows(document);
    watchPhoneRows();

    return {};
  }

  function toggleCollapse(appEl) {
    const next = appEl.getAttribute('data-collapsed') !== 'true';
    appEl.setAttribute('data-collapsed', next ? 'true' : 'false');
    localStorage.setItem(LS_COLLAPSED, next ? '1' : '0');
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    const next = cur === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(LS_THEME, next);
    updateThemeIcon();
  }

  function updateThemeIcon() {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    const btn = document.querySelector('[data-silo-theme-icon]');
    if (btn) btn.innerHTML = cur === 'light' ? ICONS.moon : ICONS.sun;
  }

  async function signOut(opts) {
    try {
      if (opts && opts.supabaseClient) {
        // scope 'local' ends THIS browser's session only. The default is
        // 'global', which deletes every GoTrue session the person has --
        // including the one an MCP/API connection holds, so signing out of
        // SILO made Claude, Cursor and the rest ask to be authorized again
        // (measured on production 2026-11-03). The 90-day grant and the
        // 30-day idle window are unchanged; this only stops a sign-out here
        // from ending sessions it was never about.
        await opts.supabaseClient.auth.signOut({ scope: 'local' });
      }
    } catch (e) { console.warn('signOut error:', e); }
    window.location.href = '/pages/login.html';
  }

  // The tab strips read this so they filter on exactly what the sidebar did.
  function navContext() { return { ...navViewer }; }

  window.SiloChrome = { mount, resolveNavProfile, navSectionsForCompany, navContext, desktopOnly, labelPhoneRows };
})();
