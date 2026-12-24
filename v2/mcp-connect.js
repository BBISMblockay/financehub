/* v2/mcp-connect.js — the AI tool servers a workspace connects, and the
 * directory it picks them from.
 *
 * Used by:
 *   v2/settings-connect-ai.html  — the list and the directory. This is a
 *     different kind of thing from a data sync, so it does not sit among the
 *     integrations: Connect AI is the page about AI, in both directions.
 *   v2/integrations.html         — the "Add actions" button on a native
 *     integration's own row. A vendor SILO already syncs keeps that sync as
 *     its one source of data; its MCP server is only ever extra ACTIONS, so it
 *     is offered there and never as a tile in the directory.
 *
 * Nothing here knows a vendor. The directory is rows of silo_mcp_catalog_v,
 * the mark is a path the row carries, and the sign-in is one edge function
 * that reads whatever the server advertises.
 */
(function () {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** Where the vendor logos SILO serves itself live, relative to this page.
   *  Every page that loads this module sits in the same directory. */
  const LOGO_DIR = 'mcp-logos/';

  /** A row names a BARE FILENAME and nothing else. Anything carrying a slash,
   *  a colon, a backslash or a dot-dot is refused here as well as by the
   *  column's own CHECK, so neither a bad row nor a loosened constraint can
   *  point the tile at another origin, a parent directory or a data: URL. */
  const LOGO_FILE = /^[a-z0-9][a-z0-9-]{0,48}\.(svg|png)$/;

  /** The vendor's logo, its single-path mark, or its initials, in that order.
   *  The element is built here either way, so a catalog row can never put
   *  markup on the page: it supplies a filename or a path string, never HTML.
   *  A logo that fails to load falls back to the lettered square, so a file
   *  that goes missing costs the look of one tile and nothing else. */
  function markHtml(entry, size) {
    const px = size || 28;
    const hex = /^[0-9A-Fa-f]{6}$/.test(String(entry.mark_hex || '')) ? `#${entry.mark_hex}` : '#3A4454';
    const initials = String(entry.name || '?').split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();
    const box = `width:${px}px;height:${px}px`;

    const file = String(entry.icon_file || '');
    if (LOGO_FILE.test(file)) {
      // No inline handler: the swap is done by the one delegated listener
      // below, so nothing has to survive being escaped for an HTML attribute
      // and a JavaScript string at the same time.
      return `<span class="mcp-mark mcp-mark--logo" style="${box}">`
        + `<img src="${esc(LOGO_DIR + file)}" alt="" aria-hidden="true"`
        + ` data-mcp-letters="${esc(initials)}" data-mcp-hex="${esc(hex)}"></span>`;
    }

    const inner = entry.mark_path && !/[<>]/.test(entry.mark_path)
      ? `<svg viewBox="0 0 24 24" width="${Math.round(px * 0.58)}" height="${Math.round(px * 0.58)}" fill="#fff" aria-hidden="true"><path d="${esc(entry.mark_path)}"/></svg>`
      : esc(initials);
    return `<span class="mcp-mark" style="${box};background:${hex}">${inner}</span>`;
  }

  /** A logo that will not load becomes the lettered square it would have been
   *  without a file. Registered once per host, in the CAPTURE phase, because
   *  an <img> error does not bubble. */
  function watchLogoFailures(host) {
    host.addEventListener('error', (event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement) || !img.dataset.mcpLetters) return;
      const tile = img.closest('.mcp-mark');
      if (!tile) return;
      tile.classList.remove('mcp-mark--logo');
      // Left on the tile on purpose: a logo that did not load is then visible
      // as a logo that did not load, in the page and to a test, rather than
      // being indistinguishable from a row that never named one.
      tile.dataset.mcpLogo = 'failed';
      tile.style.background = img.dataset.mcpHex || '#3A4454';
      img.replaceWith(document.createTextNode(img.dataset.mcpLetters));
    }, true);
  }

  function statePill(row) {
    if (row.needs_reauth) return '<span class="bcn-pill bcn-pill--neg">Sign in again</span>';
    if (!row.has_token) return '<span class="bcn-pill">No sign-in</span>';
    if (!row.enabled) return '<span class="bcn-pill">Off</span>';
    if (row.is_actions_only) return '<span class="bcn-pill bcn-pill--pos">Actions only</span>';
    return '<span class="bcn-pill bcn-pill--pos">Connected</span>';
  }

  function whose(row) {
    if (row.is_shared) return 'Whole workspace';
    return row.is_mine ? 'You' : 'Someone else';
  }

  function ago(iso) {
    if (!iso) return '—';
    const then = Date.parse(iso);
    if (!Number.isFinite(then)) return '—';
    const mins = Math.max(0, Math.round((Date.now() - then) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.round(mins / 60);
    if (hours < 48) return `${hours}h ago`;
    return new Date(then).toLocaleDateString();
  }

  function SiloMcpConnect(options) {
    const db = options.db;
    const setStatus = options.setStatus || function () {};
    // Told which connection was given a new key: no redirect says so.
    const onKeySaved = options.onKeySaved || function () {};
    // Which page this module is mounted on, so the vendor's redirect brings
    // the person back here and not to the other one. Sent as a key; the
    // callback maps it to a path.
    const from = options.from === 'integrations' || options.from === 'beacon' ? options.from : 'silo-chat';
    const host = options.host;

    let rows = [];
    let catalog = [];
    // The workspace's own registered applications, by vendor slug.
    let wsClients = {};
    // Whether this person may set one up for everybody. UI only -- the save
    // RPC asks the database the same question, and that is the boundary.
    let mayShare = false;
    let enabled = false;
    // Which tile is waiting on the vendor, so a second press cannot start a
    // second sign-in and the first one looks like it is doing something.
    let working = null;

    /**
     * Say something where the person is looking.
     *
     * On the Ask SILO page this module lives inside an overlay, and the page's
     * own status bar is BEHIND it: a message sent there is invisible, which is
     * how a sign-in that could not start looked like a tile that does nothing
     * (Blake, 2026-12-05, on the first day it was live). So the module says it
     * in its own line when it has one, and falls back to the page's bar --
     * which is right for Integrations, where this module is one button with no
     * views of its own.
     */
    function say(message, kind, ms) {
      const line = host && host.querySelector('[data-mcp-say]');
      if (!line) { setStatus(message, kind, ms); return; }
      line.textContent = message || '';
      line.hidden = !message;
      line.className = `mcp-say${kind ? ` mcp-say--${kind}` : ''}`;
    }

    // ---- data ------------------------------------------------------------

    async function isEnabled() {
      const { data } = await db.rpc('silo_actions_enabled', {});
      return data === true;
    }

    async function loadRows() {
      const { data, error } = await db
        .from('silo_mcp_connections_v')
        .select('id,label,server_url,has_token,is_shared,is_mine,owner_user_id,catalog_slug,registration_route,needs_reauth,is_actions_only,tool_allowlist,write_allowlist,enabled,last_ok_at,last_error,last_checked_at')
        .order('label');
      if (error) throw error;
      rows = data || [];
    }

    /** The applications this workspace has registered itself, by vendor slug.
     *  Which application the workspace signs in with is not a secret and not
     *  per person: a member has to be able to see one is set before pressing
     *  Sign in, and an admin has to be able to rotate or remove it. The secret
     *  itself is not in this view and cannot be read back. */
    async function loadWorkspaceClients() {
      const { data, error } = await db
        .from('silo_mcp_workspace_clients_v')
        .select('catalog_slug,client_id,has_secret,issuer,redirect_uri,updated_at');
      // A workspace that has never saved one, or a database without the
      // migration yet, is not an error the page should shout about: it just
      // means nothing is shared, which is what the forms already assume.
      if (error) { wsClients = {}; return; }
      wsClients = Object.fromEntries((data || []).map((r) => [r.catalog_slug, r]));
    }

    /** Whether this person may set an application up for everybody. A failure
     *  here means the box is not offered, never that it is: the save RPC asks
     *  the database the same question and is the boundary. */
    async function loadMayShare() {
      try {
        const { data } = await db.rpc('is_admin_user', {});
        mayShare = data === true;
      } catch { mayShare = false; }
    }

    async function loadCatalog() {
      const { data, error } = await db
        .from('silo_mcp_catalog_v')
        .select('slug,name,category,server_url,sign_in_route,mark_path,mark_hex,icon_file,docs_url,quota_note,sort')
        .order('sort');
      if (error) throw error;
      catalog = data || [];
    }

    /** Hand the person to the vendor. The URL is built server-side from the
     *  catalog row, so nothing the page holds decides which host SILO talks
     *  to. */
    /**
     * Start a sign-in, and say so while it happens.
     *
     * Starting one is not instant: the function asks the vendor for its
     * protected-resource document, then its authorization-server metadata,
     * and registers SILO where the vendor wants that -- several round trips
     * to somebody else's server before there is a URL to go to. Nothing used
     * to change in the meantime, so a slow vendor was indistinguishable from
     * a broken button and a fast one from a working app. The press now owns
     * the tile until it resolves.
     */
    async function startSignIn(body, label) {
      const name = label || 'that server';
      say(`Opening ${name}…`, 'wait');
      const cfg = window.__SILO_CONFIG__ || {};
      let res;
      let payload = {};
      try {
        const { data: { session } = {} } = await db.auth.getSession();
        if (!session) { say('Sign in to SILO again to connect a server.', 'neg', 8000); return; }
        res = await fetch(`${cfg.SUPABASE_URL}/functions/v1/mcp-oauth-start`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: cfg.SUPABASE_ANON_KEY,
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ ...body, from }),
        });
        try { payload = await res.json(); } catch { /* handled below */ }
      } catch (error) {
        // A thrown fetch -- offline, DNS, the request cut off -- used to
        // become an unhandled rejection, so the press did nothing at all and
        // said nothing either.
        say(`SILO could not reach the sign-in service to open ${name}. Try again.`, 'neg', 8000);
        return;
      }
      if (!res.ok || !payload.url) {
        if (payload.code === 'needs_own_client') { openOwnClient(body, payload.error); return; }
        if (payload.code === 'no_oauth') { openPaste(payload.error); return; }
        // The vendor's sign-in is closed to SILO and the server said so: the
        // key form, with that vendor's own row filled in.
        if (payload.code === 'needs_key') {
          // Either a tile press, or a connection whose key expired asking to
          // be signed in again. The second is why this carries the connection
          // id: without it the only way to re-key would be Remove and start
          // over, losing the tools chosen on it.
          const row = body.connection_id ? rows.find((r) => r.id === body.connection_id) : null;
          const entry = catalog.find((c) => c.slug === (body.slug || (row && row.catalog_slug))) || null;
          openPaste(payload.error, entry, row || null);
          return;
        }
        say(payload.error || `${name} could not be opened for signing in.`, 'neg', 8000);
        return;
      }
      // Same tab: the vendor redirects back to this page, and a popup is the
      // thing most likely to be blocked on the one press that matters.
      say(`Taking you to ${name}…`, 'wait');
      window.location.href = payload.url;
    }

    // ---- rendering --------------------------------------------------------

    function renderList() {
      const list = host.querySelector('[data-mcp-list]');
      if (!list) return;
      if (!rows.length) {
        list.innerHTML = '<div class="mcp-empty">Nothing connected yet.</div>';
        return;
      }
      list.innerHTML = rows.map((row) => {
        const entry = catalog.find((c) => c.slug === row.catalog_slug)
          || { name: row.label, mark_hex: null, mark_path: null, icon_file: null };
        const tools = (row.tool_allowlist || []).length;
        const writes = (row.write_allowlist || []).length;
        const counts = tools
          ? `${tools} tool${tools === 1 ? '' : 's'}${writes ? ` · ${writes} change something` : ''}`
          : 'No tools chosen yet';
        const actions = row.needs_reauth || !row.has_token
          ? `<button class="bcn-btn bcn-btn--primary bcn-btn--sm" data-mcp-signin="${esc(row.id)}">Sign in</button>`
          // A working connection can be signed in to again WITHOUT removing
          // it. Removing is the only other way to get a fresh sign-in, and for
          // a connection made with the workspace's own client it throws that
          // client away (live, 2026-12-08). Signing in again keeps the row,
          // its tool choices and its client; mcp-oauth-start reads all three
          // from the stored connection.
          : `<button class="bcn-btn bcn-btn--sm" data-mcp-tools="${esc(row.id)}">Tools</button>
             <button class="bcn-btn bcn-btn--sm" data-mcp-toggle="${esc(row.id)}">${row.enabled ? 'Turn off' : 'Turn on'}</button>
             <button class="bcn-btn bcn-btn--sm" data-mcp-signin="${esc(row.id)}">Sign in again</button>`;
        return `<div class="mcp-row" data-mcp-row="${esc(row.id)}">
          <div class="mcp-row-id">${markHtml({ ...entry, name: row.label })}
            <div class="mcp-row-name"><b>${esc(row.label)}</b><span>${esc(whose(row))}</span></div>
          </div>
          <div class="mcp-row-state">${statePill(row)} <span class="mcp-dim">${esc(counts)}</span></div>
          <div class="mcp-row-seen bcn-mono">${esc(ago(row.last_ok_at || row.last_checked_at))}</div>
          <div class="mcp-row-do">${actions}
            <button class="bcn-btn bcn-btn--sm bcn-btn--danger" data-mcp-remove="${esc(row.id)}">Remove</button></div>
          ${row.last_error ? `<div class="mcp-row-err">${esc(String(row.last_error).slice(0, 180))}</div>` : ''}
          <div class="mcp-tools" data-mcp-tools-slot hidden></div>
        </div>`;
      }).join('');
    }

    function renderDirectory(query) {
      const grid = host.querySelector('[data-mcp-grid]');
      if (!grid) return;
      const q = String(query || '').toLowerCase().trim();
      const matches = catalog.filter((c) => !q
        || c.name.toLowerCase().includes(q)
        || String(c.category || '').toLowerCase().includes(q));
      if (!matches.length) {
        grid.innerHTML = `<p class="mcp-dim">Nothing by that name. <button class="mcp-link" data-mcp-paste>Add it by URL</button></p>`;
        return;
      }
      const cats = [];
      matches.forEach((c) => { if (!cats.includes(c.category)) cats.push(c.category); });
      grid.innerHTML = cats.map((cat) => `
        <div class="mcp-cat">${esc(cat)}</div>
        <div class="mcp-tiles">${matches.filter((c) => c.category === cat).map((c) => {
          // A vendor with no hosted server is LISTED and not pressable: a
          // brand asking "is my stack here?" gets a true answer, which an
          // absent tile does not give. Blake, 2026-12-05: "Or not allow but
          // list". It is rendered as a disabled button rather than a div so
          // the keyboard and a screen reader read it the same way the eye
          // does, and it carries no data-mcp-pick at all.
          const soon = c.sign_in_route === 'not_available';
          const note = soon ? 'No sign-in yet'
            // Once the workspace has registered the application, nobody else
            // has to set anything up or be handed a secret: the tile is an
            // ordinary sign-in.
            : c.sign_in_route === 'own_client' ? (wsClients[c.slug] ? 'Workspace app' : 'Your IT sets it up')
            : c.sign_in_route === 'paste_key' ? 'Your own key'
            : '';
          return `
          <button type="button" class="mcp-tile${soon ? ' mcp-tile--soon' : ''}"${soon ? ' disabled' : ` data-mcp-pick="${esc(c.slug)}"`}>
            ${markHtml(c, 26)}
            <span class="mcp-tile-t"><b>${esc(c.name)}</b>${note ? `<span>${esc(note)}</span>` : ''}</span>
          </button>`;
        }).join('')}</div>`).join('');
      // A vendor whose application the workspace has registered signs in with
      // one press, so its tile is no longer the way to the form that holds it.
      // One link per saved application is, which is also how a second vendor
      // gets one without a line of its own in this file.
      const apps = host.querySelector('[data-mcp-apps]');
      if (apps) {
        const held = Object.keys(wsClients)
          .map((slug) => catalog.find((c) => c.slug === slug))
          .filter(Boolean);
        apps.innerHTML = held.map((c) =>
          `<button class="mcp-link" type="button" data-mcp-own-manage="${esc(c.slug)}">${esc(c.name)} application</button>`).join('');
      }
    }

    // ---- panels -----------------------------------------------------------

    /** The module shows one view at a time in the same box: the connected
     *  list, the directory, or one of the two small forms. Views rather than
     *  a dialog inside a dialog, because this lives inside the Ask SILO
     *  module and a stacked scrim there reads as a mistake.
     *
     *  Integrations borrows this module for one button and has no views at
     *  all, so a path that would open one says what to do instead of
     *  throwing. */
    function hasViews() {
      return Boolean(host && host.querySelector('[data-mcp-view]'));
    }

    function openPanel(id) {
      if (!hasViews()) return false;
      say('');
      host.querySelectorAll('[data-mcp-view]').forEach((v) => {
        v.hidden = v.getAttribute('data-mcp-view') !== id;
      });
      return true;
    }

    function closePanels() {
      openPanel('list');
    }

    function openDirectory() {
      if (!openPanel('directory')) return;
      const search = host.querySelector('[data-mcp-search]');
      if (search) { search.value = ''; renderDirectory(''); search.focus(); }
    }

    let _pendingBody = null;
    let _pendingLabel = '';
    // The directory row the key form was opened from, if any.
    let _pasteVendor = null;
    // Whether the sign-in now in flight was started from the key form itself.
    let _pasteWasTried = false;
    // The connection the key form is replacing the credential of, if any.
    let _pasteExisting = null;

    function openOwnClient(body, message) {
      _pendingBody = body;
      const entry = catalog.find((c) => c.slug === (body && body.slug)) || null;
      _pendingLabel = entry ? entry.name : '';
      if (!openPanel('own-client')) {
        setStatus(message || 'That one needs a client id from your own account. Open Connect AI to set it up.', 'neg', 8000);
        return;
      }
      const note = host.querySelector('[data-mcp-own-note]');
      if (note) note.textContent = message || 'This one needs an application registered in your own account.';
      const idInput = host.querySelector('[data-mcp-own-id]');
      if (idInput) { idInput.value = ''; idInput.focus(); }
      const secret = host.querySelector('[data-mcp-own-secret]');
      if (secret) secret.value = '';
      // Offered only to somebody who may do it. A member pasting an
      // application their own IT gave them is unchanged by this feature, and
      // must not be stopped by a box they cannot tick.
      const share = host.querySelector('[data-mcp-own-share]');
      if (share) {
        share.checked = mayShare;
        const label = share.closest('.mcp-check');
        if (label) label.hidden = !mayShare;
      }
      // What the VENDOR limits per application, in their words, from the
      // catalog row -- because everyone who signs in with this one application
      // shares that allowance, which is the thing worth knowing before sharing
      // it. Data, so no vendor is named in this file.
      const quota = host.querySelector('[data-mcp-own-quota]');
      if (quota) {
        const q = entry && entry.quota_note ? String(entry.quota_note) : '';
        quota.textContent = q;
        quota.hidden = !q;
      }
      const saved = host.querySelector('[data-mcp-own-saved]');
      if (saved) {
        const held = entry ? wsClients[entry.slug] : null;
        saved.innerHTML = held
          ? `<span class="mcp-dim">Saved for this workspace: <span class="bcn-mono">${esc(tail(held.client_id))}</span></span>
             <button class="mcp-link" type="button" data-mcp-own-forget="${esc(entry.slug)}">Remove it</button>`
          : '';
        saved.hidden = !held;
      }
    }

    /** The last of a client id, which is enough to tell two apart without
     *  putting the whole thing on screen. */
    function tail(value) {
      const v = String(value || '');
      return v.length > 14 ? `…${v.slice(-10)}` : v;
    }

    /** Remove the workspace's application for one vendor. Connections already
     *  signed in keep their own stored client and go on working, so this is
     *  not a disconnect -- it only stops the NEXT person inheriting it. */
    async function forgetWorkspaceClient(slug) {
      const entry = catalog.find((c) => c.slug === slug);
      const { data, error } = await db.rpc('silo_mcp_workspace_client_forget', { p_slug: slug });
      if (error) {
        setStatus(/not_permitted/.test(String(error.message || ''))
          ? 'Only an admin can remove the workspace application.'
          : 'SILO could not remove that application.', 'neg', 8000);
        return;
      }
      await loadWorkspaceClients();
      renderDirectory(host.querySelector('[data-mcp-search]')?.value || '');
      openOwnClient({ slug }, data === true
        ? `${entry ? entry.name : 'That application'} is no longer set up for the workspace.`
        : 'There was nothing saved for the workspace.');
    }

    /** The key form. `vendor` is the directory row this was opened from, when
     *  it was opened from one: a vendor whose sign-in is closed to SILO does
     *  not want a URL typed out, it wants its own key, so the name and the
     *  address are filled in and the only thing left to do is paste. A press
     *  that got here from anywhere else is exactly what it was before. */
    function openPaste(message, vendor, existing) {
      // A sign-in STARTED FROM THIS FORM and refused lands here carrying the
      // URL the person just typed, and that is the one case where the form
      // must keep what it holds -- clearing it would make them type the
      // address again. Anything else opens a clean form. Keeping it on any
      // message at all was worse than clearing: pressing a key vendor, going
      // back, then pressing a vendor with no sign-in left that vendor's
      // message above the FIRST vendor's address, and a key pasted there
      // would have gone to the wrong company. Found in review.
      const keep = _pasteWasTried && !vendor && Boolean(message);
      _pasteWasTried = false;
      _pasteVendor = vendor || null;
      // A connection being RE-KEYED rather than made: the save goes to that
      // row, so the tools chosen on it survive a key that expired.
      _pasteExisting = existing && existing.id ? existing : null;
      if (!openPanel('paste')) {
        setStatus(message || 'That server needs a token. Open Connect AI to add it.', 'neg', 8000);
        return;
      }
      const label = host.querySelector('[data-mcp-paste-label]');
      const url = host.querySelector('[data-mcp-paste-url]');
      const token = host.querySelector('[data-mcp-paste-token]');
      if (!keep) {
        const from = _pasteExisting || vendor;
        if (label) label.value = from ? (from.label || from.name || '') : '';
        if (url) url.value = from ? (from.server_url || '') : '';
        if (token) token.value = '';
      }
      const docs = host.querySelector('[data-mcp-paste-docs]');
      if (docs) {
        // Checked here as well as in the database: this is the one catalog
        // value the page puts in an href, and every other one it draws is
        // refused unless it is what it claims to be.
        const raw = vendor && vendor.docs_url ? String(vendor.docs_url) : '';
        const href = /^https:\/\/[^\s<>"']+$/.test(raw) ? raw : '';
        docs.hidden = !href;
        if (href) { docs.href = href; docs.textContent = `Where to find your ${vendor.name} key`; }
        else docs.removeAttribute('href');
      }
      if (vendor && token) token.focus();
      else if (label) label.focus();
      const note = host.querySelector('[data-mcp-paste-note]');
      if (note) { note.textContent = message || ''; note.hidden = !message; }
    }

    // ---- tool chooser -----------------------------------------------------

    async function openTools(id) {
      const row = rows.find((r) => r.id === id);
      const slot = host.querySelector(`[data-mcp-row="${CSS.escape(id)}"] [data-mcp-tools-slot]`);
      if (!row || !slot) return;
      if (!slot.hidden) { slot.hidden = true; return; }
      slot.hidden = false;
      slot.innerHTML = '<div class="mcp-dim">Asking the server what it offers…</div>';

      const { data: { session } = {} } = await db.auth.getSession();
      const cfg = window.__SILO_CONFIG__ || {};
      let payload = {};
      try {
        const res = await fetch(`${cfg.SUPABASE_URL}/functions/v1/silo-action-run`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: cfg.SUPABASE_ANON_KEY,
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ mode: 'probe', connection_id: id }),
        });
        payload = await res.json();
      } catch (error) {
        payload = { ok: false, error: String(error && error.message || error) };
      }
      if (!payload.ok) {
        // The server records what went wrong on the connection itself,
        // including whether the credential was refused, so re-reading the row
        // is what makes the pill say "Sign in again" and puts the Sign in
        // button where Tools was -- carrying the SAME line the row then shows.
        // But the failure may never have reached the server at all (a thrown
        // fetch, a body that is not JSON), and then there is nothing recorded
        // for the row to carry: a refresh would redraw a healthy row and the
        // press would look like it did nothing. So the row is given the first
        // chance to say it, and the slot says it only where the row does not.
        const message = payload.error || 'That server could not be reached.';
        slot.hidden = true;
        slot.innerHTML = '';
        let rowSaysIt = false;
        try {
          await refresh();
          const fresh = rows.find((r) => r.id === id);
          rowSaysIt = !!(fresh && (fresh.last_error || fresh.needs_reauth));
        } catch {
          // The row could not be re-read, so nothing on screen would say what
          // happened. The slot is the only place left.
          rowSaysIt = false;
        }
        if (!rowSaysIt) {
          // refresh() redraws the list, so the slot this press opened may no
          // longer be in the document.
          const live = host.querySelector(`[data-mcp-row="${CSS.escape(id)}"] [data-mcp-tools-slot]`) || slot;
          live.hidden = false;
          live.innerHTML = `<div class="mcp-row-err">${esc(message)}</div>`;
        }
        return;
      }
      // An actions-only connection may switch on nothing but the tools that
      // change something: SILO's own data already answers the questions.
      const offered = row.is_actions_only
        ? payload.tools.filter((t) => t.may_write || /send|create|update|post|write|mark|set/i.test(t.name))
        : payload.tools;
      slot.innerHTML = `
        ${row.is_actions_only ? '<div class="mcp-dim mcp-tools-note">SILO already has this data. These are the actions it can take for you.</div>' : ''}
        ${offered.map((tool) => `
          <label class="mcp-tool">
            <input type="checkbox" data-mcp-tool="${esc(tool.name)}" ${tool.allowed ? 'checked' : ''} />
            <span class="bcn-mono">${esc(tool.name)}</span>
            <span class="mcp-dim">${esc(String(tool.description || '').slice(0, 90))}</span>
            ${tool.says ? `<span class="mcp-dim mcp-tool-says" data-mcp-says="${esc(tool.name)}" data-mcp-read-only="${tool.says_read_only ? '1' : '0'}">${esc(tool.says)}, the app says</span>` : ''}
            <label class="mcp-write"><input type="checkbox" data-mcp-write="${esc(tool.name)}" ${tool.may_write ? 'checked' : ''} /> changes something</label>
          </label>`).join('')}
        <div class="mcp-tools-do">
          ${offered.some((tool) => tool.says) ? `<button class="bcn-btn bcn-btn--sm" data-mcp-derive="${esc(id)}">Use what the app says</button>` : ''}
          <button class="bcn-btn bcn-btn--primary bcn-btn--sm" data-mcp-save="${esc(id)}">Save</button>
          <button class="bcn-btn bcn-btn--sm" data-mcp-close-tools="${esc(id)}">Close</button>
        </div>`;
    }

    // WHAT THE APP SAYS, moved onto the ticks -- on a press, never on its own.
    // A workspace with 74 tools switched on chose them one at a time, and
    // nothing SILO reads from a server is allowed to quietly rewrite that: this
    // sets the "changes something" ticks from the server's own labels and
    // leaves which tools are ON exactly as the person left them, so the only
    // way to lose a choice is to press Save afterwards.
    function deriveWrites(id) {
      const scope = host.querySelector(`[data-mcp-row="${CSS.escape(id)}"] [data-mcp-tools-slot]`);
      if (!scope) return;
      let moved = 0;
      for (const says of scope.querySelectorAll('[data-mcp-says]')) {
        const name = says.dataset.mcpSays;
        const box = scope.querySelector(`[data-mcp-write="${CSS.escape(name)}"]`);
        if (!box) continue;
        const write = says.dataset.mcpReadOnly !== '1';
        if (box.checked !== write) moved += 1;
        box.checked = write;
      }
      setStatus(moved
        ? `${moved} changed to what the app says. Nothing is saved until you press Save.`
        : 'Already matches what the app says.', 'pos', 4000);
    }

    async function saveTools(id) {
      const row = rows.find((r) => r.id === id);
      const scope = host.querySelector(`[data-mcp-row="${CSS.escape(id)}"] [data-mcp-tools-slot]`);
      if (!row || !scope) return;
      const allow = [...scope.querySelectorAll('[data-mcp-tool]')].filter((b) => b.checked).map((b) => b.dataset.mcpTool);
      const writes = [...scope.querySelectorAll('[data-mcp-write]')].filter((b) => b.checked).map((b) => b.dataset.mcpWrite)
        .filter((name) => allow.includes(name));
      // An actions-only connection cannot be read from, and the database
      // refuses it too — this is the same rule said early, so the person gets
      // a sentence rather than a constraint name.
      if (row.is_actions_only && allow.some((name) => !writes.includes(name))) {
        setStatus(`${row.label} is connected for actions only, so only tools that change something can be switched on.`, 'neg');
        return;
      }
      const { error } = await db.rpc('silo_mcp_connection_save', {
        p_id: id,
        p_label: row.label,
        p_server_url: row.server_url,
        p_tool_allowlist: allow,
        p_write_allowlist: writes,
        p_enabled: allow.length > 0,
        p_shared: row.is_shared,
      });
      if (error) { setStatus('Could not save: ' + error.message, 'neg'); return; }
      setStatus(`${row.label} saved.`, 'pos', 2500);
      await refresh();
    }

    async function toggle(id) {
      const row = rows.find((r) => r.id === id);
      if (!row) return;
      const { error } = await db.rpc('silo_mcp_connection_save', {
        p_id: id,
        p_label: row.label,
        p_server_url: row.server_url,
        p_tool_allowlist: row.tool_allowlist || [],
        p_write_allowlist: row.write_allowlist || [],
        p_enabled: !row.enabled,
        p_shared: row.is_shared,
      });
      if (error) { setStatus('Could not change that: ' + error.message, 'neg'); return; }
      await refresh();
    }

    async function remove(id) {
      const row = rows.find((r) => r.id === id);
      if (!row) return;
      const { error } = await db.rpc('silo_mcp_connection_remove', { p_id: id });
      if (error) { setStatus('Could not remove that: ' + error.message, 'neg'); return; }
      setStatus(`${row.label} removed.`, 'pos', 2500);
      await refresh();
    }

    async function addByUrl() {
      const label = host.querySelector('[data-mcp-paste-label]').value.trim();
      const url = host.querySelector('[data-mcp-paste-url]').value.trim();
      const token = host.querySelector('[data-mcp-paste-token]').value;
      const shared = host.querySelector('[data-mcp-paste-shared]').checked;
      if (!label || !url) { setStatus('A name and a server address, please.', 'neg'); return; }
      if (!token) {
        // A vendor already known to refuse SILO's sign-in: there is nothing
        // to try, and trying would end at their refusal with the form gone.
        // ...and only while the form still points AT that vendor. Replace
        // the address with your own server and the refusal would otherwise
        // still name the vendor whose tile opened the form, with no sign-in
        // tried and no way to tell why. Found in review cycle 2.
        const bare = (value) => String(value || '').replace(/\/+$/, '');
        const forVendor = _pasteVendor && bare(_pasteVendor.server_url) === bare(url);
        const forExisting = _pasteExisting && bare(_pasteExisting.server_url) === bare(url);
        const vendorName = (forVendor && _pasteVendor.name) || (forExisting && _pasteExisting.label);
        if (vendorName) {
          // Inside the overlay, not on the page behind it: that was the first
          // day's defect and it reads as a dead button.
          say(`Paste the key from your ${vendorName} account.`, 'neg', 8000);
          return;
        }
        // No token given: try a sign-in first, which is what most servers
        // want now. If it has none, the refusal brings the person back here,
        // with what they typed still in the form.
        _pasteWasTried = true;
        await startSignIn({ server_url: url, shared });
        return;
      }
      // Re-keying an existing connection keeps everything chosen on it: its
      // tools, its write ticks, whether it is on. Only the credential moves.
      const existing = _pasteExisting;
      const { error } = await db.rpc('silo_mcp_connection_save', {
        p_id: existing ? existing.id : null, p_label: label, p_server_url: url,
        p_tool_allowlist: existing ? (existing.tool_allowlist || []) : [],
        p_write_allowlist: existing ? (existing.write_allowlist || []) : [],
        p_auth_token: token, p_enabled: existing ? existing.enabled : false,
        p_shared: existing ? existing.is_shared : shared,
      });
      if (error) { setStatus('Could not add that: ' + error.message, 'neg'); return; }
      _pasteVendor = null;
      _pasteExisting = null;
      closePanels();
      setStatus(existing
        ? `${label} has a new key.`
        : `${label} added. Press Tools to choose what SILO may use.`, 'pos', 4000);
      await refresh();
      if (existing) onKeySaved(existing.id);
    }

    // ---- wiring -----------------------------------------------------------

    /**
     * Hold a button for as long as the work behind it takes.
     *
     * The button goes busy, a second press on anything is ignored while one
     * sign-in is in flight, and the state is released in a finally -- a press
     * that threw used to leave the module silent AND the tile looking idle,
     * so the only honest reading was that the button did nothing. Where the
     * work ends in a redirect the release never matters, which is why it must
     * not be the only thing that reports.
     */
    function press(button, key, work) {
      if (working) return;
      working = key;
      button.classList.add('is-working');
      button.setAttribute('aria-busy', 'true');
      Promise.resolve()
        .then(work)
        .catch((error) => {
          say('That did not finish. Try again.', 'neg', 8000);
          console.error('[mcp] a press did not finish', error);
        })
        .finally(() => {
          working = null;
          button.classList.remove('is-working');
          button.removeAttribute('aria-busy');
        });
    }

    function onClick(event) {
      const t = event.target.closest('[data-mcp-pick],[data-mcp-signin],[data-mcp-tools],[data-mcp-toggle],[data-mcp-remove],[data-mcp-save],[data-mcp-derive],[data-mcp-close-tools],[data-mcp-open],[data-mcp-paste],[data-mcp-close],[data-mcp-own-go],[data-mcp-own-forget],[data-mcp-own-manage],[data-mcp-paste-go]');
      if (!t || !host.contains(t)) return;
      const d = t.dataset;
      if (d.mcpOpen !== undefined) { openDirectory(); return; }
      if (d.mcpPaste !== undefined) { openPaste(''); return; }
      if (d.mcpClose !== undefined) { closePanels(); return; }
      if (d.mcpPick) {
        const entry = catalog.find((c) => c.slug === d.mcpPick);
        if (!entry) return;
        if (entry.sign_in_route === 'not_available' || !entry.server_url) {
          say(`${entry.name} has no server to sign in to yet.`, 'neg', 6000);
          return;
        }
        if (entry.sign_in_route === 'own_client') {
          // The application is the workspace's, the consent is yours: with one
          // saved there is nothing to paste, so the press signs you in.
          if (wsClients[entry.slug]) { press(t, entry.slug, () => startSignIn({ slug: entry.slug }, entry.name)); return; }
          openOwnClient({ slug: entry.slug }, null);
          return;
        }
        // A vendor that will not sign SILO in. Nothing is opened at the
        // vendor at all -- the press goes straight to the key form, because
        // a sign-in started here could only end at their refusal.
        if (entry.sign_in_route === 'paste_key') {
          openPaste(`${entry.name} connects with a key you make in your own ${entry.name} account.`, entry);
          return;
        }
        press(t, entry.slug, () => startSignIn({ slug: entry.slug }, entry.name));
        return;
      }
      if (d.mcpOwnGo !== undefined) {
        const clientId = host.querySelector('[data-mcp-own-id]').value.trim();
        if (!clientId) { setStatus('Paste the client id first.', 'neg'); return; }
        const share = host.querySelector('[data-mcp-own-share]');
        startSignIn({
          ...(_pendingBody || {}),
          client_id: clientId,
          client_secret: host.querySelector('[data-mcp-own-secret]').value.trim() || undefined,
          share_client: Boolean(share && share.checked),
        }, _pendingLabel);
        return;
      }
      if (d.mcpOwnManage) {
        const entry = catalog.find((c) => c.slug === d.mcpOwnManage);
        openOwnClient({ slug: d.mcpOwnManage },
          `${entry ? entry.name : 'This vendor'} signs in with the application this workspace registered. Paste a new one to replace it.`);
        return;
      }
      if (d.mcpOwnForget) { forgetWorkspaceClient(d.mcpOwnForget); return; }
      if (d.mcpPasteGo !== undefined) { addByUrl(); return; }
      if (d.mcpSignin) {
        const row = rows.find((r) => r.id === d.mcpSignin);
        press(t, d.mcpSignin, () => startSignIn({ connection_id: d.mcpSignin }, row?.label));
        return;
      }
      if (d.mcpTools) { openTools(d.mcpTools); return; }
      if (d.mcpCloseTools) { openTools(d.mcpCloseTools); return; }
      if (d.mcpToggle) { toggle(d.mcpToggle); return; }
      if (d.mcpRemove) { remove(d.mcpRemove); return; }
      if (d.mcpDerive) { deriveWrites(d.mcpDerive); return; }
      if (d.mcpSave) { saveTools(d.mcpSave); return; }
    }

    async function refresh() {
      await loadRows();
      renderList();
    }

    /** What the vendor's redirect left in the URL. Said once, then cleaned out
     *  of the address bar so a reload does not repeat it. */
    function reportRedirect() {
      const params = new URLSearchParams(window.location.search);
      const connected = params.get('mcp_connected');
      const failed = params.get('mcp_error');
      if (!connected && !failed) return;
      if (connected) {
        setStatus('Connected. Press Tools to choose what SILO may use.', 'pos', 6000);
      } else {
        const said = {
          expired: 'That sign-in took too long. Try again.',
          already_connected: 'You already have a connection with that name pointing somewhere else. Rename it, or remove it, then sign in again.',
          needs_own_client: 'That one needs a client id from your own account.',
          save_failed: 'The sign-in worked but SILO could not save it. Try again.',
          token_failed: 'That server refused the sign-in.',
          access_denied: 'The sign-in was declined.',
          missing_params: 'That sign-in came back incomplete. Try again.',
          not_permitted: 'Only an admin can connect a server for the whole workspace. Nothing was saved.',
          needs_key: 'That one connects with a key from your own account, not a sign-in.',
        }[failed] || `That sign-in did not finish (${failed}).`;
        setStatus(said, 'neg', 8000);
      }
      const url = new URL(window.location.href);
      url.searchParams.delete('mcp_connected');
      url.searchParams.delete('mcp_error');
      window.history.replaceState({}, '', url.toString());
    }

    return {
      async mount() {
        enabled = await isEnabled();
        if (!enabled) { host.hidden = true; return false; }
        host.hidden = false;
        await Promise.all([loadRows(), loadCatalog(), loadWorkspaceClients(), loadMayShare()]);
        renderList();
        renderDirectory('');
        host.addEventListener('click', onClick);
        watchLogoFailures(host);
        const search = host.querySelector('[data-mcp-search]');
        if (search) search.addEventListener('input', () => renderDirectory(search.value));
        reportRedirect();
        return true;
      },
      refresh,
      openDirectory,
      /** Used by Integrations: start a sign-in for a vendor that already feeds
       *  SILO natively, so the connection it makes is actions-only. The slug
       *  identifies it; the catalog row carries native_provider, and the
       *  server decides what the connection becomes. */
      connectActionsFor(slug) { return startSignIn({ slug }); },
      /** Sign in again to a connection that already exists, from somewhere
       *  other than its row: Ask SILO offers this in the chat itself when a
       *  request names an app that needs it. Same press, same path. */
      signIn(connectionId, label) { return startSignIn({ connection_id: connectionId }, label); },
    };
  }

  // This is fixed application markup, not HTML supplied by a tool or user.
  SiloMcpConnect.fillPanel = function (host) { host.innerHTML = `

      <div class="mcp-say" data-mcp-say hidden></div>

      <div data-mcp-view="list">
        <div class="mcp-head">
          <span class="mcp-dim">Your own accounts. SILO acts as you, and only you.</span>
          <button class="bcn-btn bcn-btn--primary bcn-btn--sm" type="button" data-mcp-open>Connect a server</button>
        </div>
        <div data-mcp-list></div>
      </div>

      <div data-mcp-view="directory" hidden>
        <div class="mcp-head">
          <input class="bcn-field" type="search" placeholder="Search" data-mcp-search aria-label="Search servers" />
          <button class="bcn-btn bcn-btn--sm" type="button" data-mcp-close>Back</button>
        </div>
        <div data-mcp-grid></div>
        <div class="mcp-foot">
          <button class="mcp-link" type="button" data-mcp-paste>Add a server by URL</button>
          <span class="mcp-dim">for your own internal server</span>
          <span data-mcp-apps></span>
        </div>
      </div>

      <div data-mcp-view="own-client" hidden>
        <p class="mcp-note" data-mcp-own-note></p>
        <p class="mcp-note mcp-dim" data-mcp-own-saved hidden></p>
        <label class="bcn-label" for="mcpOwnId">Client ID</label>
        <input class="bcn-field bcn-mono" id="mcpOwnId" data-mcp-own-id autocomplete="off" spellcheck="false" />
        <label class="bcn-label" for="mcpOwnSecret">Client secret <span class="mcp-dim">if it has one</span></label>
        <input class="bcn-field bcn-mono" id="mcpOwnSecret" type="password" data-mcp-own-secret autocomplete="off" />
        <label class="mcp-check"><input type="checkbox" data-mcp-own-share checked /> Everyone here signs in with this application</label>
        <p class="mcp-note mcp-dim" data-mcp-own-quota hidden></p>
        <div class="mcp-do">
          <button class="bcn-btn bcn-btn--primary" type="button" data-mcp-own-go>Sign in</button>
          <button class="bcn-btn" type="button" data-mcp-close>Back</button>
        </div>
      </div>

      <div data-mcp-view="paste" hidden>
        <p class="mcp-note" data-mcp-paste-note hidden></p>
        <label class="bcn-label" for="mcpPasteLabel">Name</label>
        <input class="bcn-field" id="mcpPasteLabel" data-mcp-paste-label />
        <label class="bcn-label" for="mcpPasteUrl">Server address</label>
        <input class="bcn-field bcn-mono" id="mcpPasteUrl" type="url" placeholder="https://&#8230;/mcp" data-mcp-paste-url autocomplete="off" spellcheck="false" />
        <label class="bcn-label" for="mcpPasteToken">Token <span class="mcp-dim">only if it offers no sign-in</span></label>
        <input class="bcn-field bcn-mono" id="mcpPasteToken" type="password" data-mcp-paste-token autocomplete="off" />
        <a class="mcp-link" data-mcp-paste-docs target="_blank" rel="noopener noreferrer" hidden></a>
        <label class="mcp-check"><input type="checkbox" data-mcp-paste-shared /> For the whole workspace</label>
        <div class="mcp-do">
          <button class="bcn-btn bcn-btn--primary" type="button" data-mcp-paste-go>Add</button>
          <button class="bcn-btn" type="button" data-mcp-close>Back</button>
        </div>
      </div>
  `; };
  window.SiloMcpConnect = SiloMcpConnect;
})();
