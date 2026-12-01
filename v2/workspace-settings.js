/* Workspace Settings navigation only. Each destination retains its page and
   data logic -- Integrations and Billing in particular are the pages that
   already existed, at their existing URLs, carrying their existing gates.

   Deliberately the same shape as accounting-suite.js rather than a new
   pattern: a strip of REAL links across REAL pages. A single-page shell would
   have meant new routes for two tabs that already have working ones, and
   losing every bookmark into them. */
(function () {
  'use strict';
  // Tolerate a cached nav-config from before WORKSPACE_SETTINGS_PAGES existed.
  const pages = () => window.SiloNav?.WORKSPACE_SETTINGS_PAGES || [];
  function contains(active) { return pages().some(([id]) => id === active); }

  /* Same drawing as the sidebar and the accounting strip -- 24-unit box, 1.6
     stroke, round caps, currentColor -- so the three navs read as one system.
     Keyed by tab id with a neutral fallback, so a tab added without an icon
     gets a plain page mark rather than a ragged row. */
  const ICONS = {
    'settings/modules': '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    // A building: the company itself.
    'settings/company': '<path d="M4 21V6l8-3 8 3v15"/><path d="M9 21v-5h6v5"/><line x1="8" y1="10" x2="8" y2="10.01"/><line x1="12" y1="10" x2="12" y2="10.01"/><line x1="16" y1="10" x2="16" y2="10.01"/>',
    // Two people: who is in the workspace.
    'settings/team': '<circle cx="9" cy="8" r="3"/><path d="M3 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1"/><path d="M16 5.5a3 3 0 0 1 0 5.8"/><path d="M18 14.2A4.6 4.6 0 0 1 21 18.5V20"/>',
    // Two linked blocks: connections out.
    'settings/integrations': '<rect x="3" y="8" width="7" height="8" rx="1.5"/><rect x="14" y="8" width="7" height="8" rx="1.5"/><line x1="10" y1="12" x2="14" y2="12"/>',
    // A card: the subscription.
    'settings/billing': '<rect x="3" y="5" width="18" height="14" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="7" y1="15" x2="11" y2="15"/>',
    // A bell: who gets told.
    'settings/notifications': '<path d="M18 9a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6"/><path d="M10.5 20a2 2 0 0 0 3 0"/>',
    // A spark over a plug: handing your own AI a way in. (The old
    // 'settings/connected-apps' tab merged into this one on 2026-10-30.)
    'settings/connect-ai': '<path d="M9 7V4"/><path d="M15 7V4"/><path d="M7 7h10v4a5 5 0 0 1-5 5 5 5 0 0 1-5-5z"/><path d="M12 16v4"/><path d="M19 3.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  };
  const FALLBACK = '<path d="M14 3H6v18h12V7z"/><polyline points="14 3 14 7 18 7"/>';
  const svg = (id) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"'
    + ' stroke-linecap="round" stroke-linejoin="round" width="15" height="15" aria-hidden="true" focusable="false">'
    + (ICONS[id] || FALLBACK) + '</svg>';

  function mount(main, active) {
    if (!contains(active) || main.querySelector('[data-workspace-settings]')) return;
    const nav = document.createElement('nav');
    nav.className = 'workspace-settings-nav';
    nav.dataset.workspaceSettings = '';
    nav.setAttribute('aria-label', 'Workspace settings');
    const label = document.createElement('span');
    label.className = 'workspace-settings-label';
    label.textContent = 'Workspace';
    nav.append(label);
    const links = document.createElement('div');
    links.className = 'workspace-settings-links';
    for (const [id, title, path] of pages()) {
      const link = document.createElement('a');
      link.href = '/v2/' + path;
      link.title = title;
      link.innerHTML = svg(id);
      const text = document.createElement('span');
      text.className = 'workspace-settings-text';
      text.textContent = title;
      link.append(text);
      if (id === active) link.setAttribute('aria-current', 'page');
      links.append(link);
    }
    nav.append(links);
    main.firstElementChild.after(nav);
  }

  window.SiloWorkspaceSettings = { contains, mount };
})();

/* ---------------------------------------------------------------------------
   Value rows (2026-11-30).

   The settings tabs used to show every saved setting as a filled-in input
   sitting in a form. They now show the VALUE, with an Edit beside it that
   reveals the field. The point of doing it here, rather than per page, is that
   THE INPUT NEVER LEAVES THE DOM: it is hidden by CSS, so every page's existing
   script keeps reading `el(id).value`, keeps the listeners it attached and
   keeps its save path untouched. This file only decides which of the two --
   the read-out or the field -- is visible.

   Markup a page provides:

     <div class="ws-row" data-ws-row>
       <div class="ws-k">Company name</div>
       <div class="ws-v">
         <span class="ws-v-read"></span>
         <span class="ws-v-edit"><input id="fldName" class="bcn-field" /></span>
       </div>
       <div class="ws-e"><button type="button" class="ws-link" data-ws-edit>Edit</button></div>
     </div>

   A page calls SiloSettingsRows.refresh() once after it has loaded its values,
   because assigning `.value` in script fires no event and nothing else can know
   the read-out is stale. Everything after that is handled here.
   ------------------------------------------------------------------------- */
(function () {
  'use strict';

  const FIELD = 'input, select, textarea';

  /* What a control reads as when nobody is editing it. A select shows its
     chosen option's LABEL, not its value -- 'America/Los_Angeles' is a value a
     person recognises, but 'owner_admin' is not. */
  function readOut(field) {
    if (!field) return '';
    if (field.type === 'checkbox') return field.checked ? 'On' : 'Off';
    if (field.tagName === 'SELECT') {
      const opt = field.selectedOptions && field.selectedOptions[0];
      return opt ? opt.textContent.trim() : '';
    }
    if (field.type === 'password') return field.value ? '••••••••' : '';
    return field.value || '';
  }

  function paint(row) {
    const read = row.querySelector('.ws-v-read');
    if (!read) return;
    // A row may hold SEVERAL fields that read as one thing -- a postal address
    // is four inputs and one sentence. data-ws-join is what goes between them,
    // and a blank field drops out rather than leaving a stray separator.
    const join = row.getAttribute('data-ws-join');
    const fields = [...row.querySelectorAll('.ws-v-edit ' + FIELD)];
    const text = (join === null
      ? readOut(fields[0])
      : fields.map(readOut).map((v) => v.trim()).filter(Boolean).join(join)).trim();
    // A blank setting says so in words. An empty cell reads as a page that
    // failed to load, which is the one thing a settings screen must not do.
    const empty = row.getAttribute('data-ws-empty') || 'Not set';
    read.textContent = text || empty;
    read.classList.toggle('ws-v-empty', !text);
  }

  function rows(root) {
    return (root || document).querySelectorAll('.ws-row[data-ws-row]');
  }

  /** Re-read every row's control. Call after loading values into the fields. */
  function refresh(root) { rows(root).forEach(paint); }

  /** Leave edit mode on every row, discarding nothing: the field keeps its value. */
  function close(root) {
    rows(root).forEach((row) => { row.classList.remove('ws-row-edit'); paint(row); });
  }

  function open(row) {
    row.classList.add('ws-row-edit');
    const field = row.querySelector('.ws-v-edit ' + FIELD);
    if (field && !field.disabled) { try { field.focus(); } catch (_) { /* not focusable */ } }
  }

  window.SiloSettingsRows = { refresh, close, paint };

  // The strip is also loaded into bare vm contexts by scripts/tests, whose
  // document is a stub with no event API. Nothing below is needed to expose
  // the helper, so a missing addEventListener must not take the file down
  // with it -- that would break the tab strip itself.
  if (typeof document.addEventListener !== 'function') return;

  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-ws-edit]');
    if (!btn) return;
    const row = btn.closest('.ws-row[data-ws-row]');
    if (!row) return;
    ev.preventDefault();
    if (row.classList.contains('ws-row-edit')) { row.classList.remove('ws-row-edit'); paint(row); }
    else open(row);
  });

  /* Typing keeps the read-out honest for the moment the row closes, and Escape
     closes the row without touching the value -- the page's own Save is still
     the only thing that writes. */
  document.addEventListener('input', (ev) => {
    const row = ev.target.closest && ev.target.closest('.ws-row[data-ws-row]');
    if (row) paint(row);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const row = ev.target.closest && ev.target.closest('.ws-row[data-ws-row].ws-row-edit');
    if (row) { row.classList.remove('ws-row-edit'); paint(row); }
  });

  document.addEventListener('DOMContentLoaded', () => refresh());
})();
