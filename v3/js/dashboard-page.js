/* ==========================================================================
   SILO v3 — the dashboard page
   --------------------------------------------------------------------------
   Everything a dashboard does around its tiles: load it, its filters and
   saved views, edit mode, full screen, export, click to filter and drill.

   It runs in two places with the same markup (v3/dashboard.html): that page,
   and SILO's canvas, which takes the markup and scripts from that page and
   calls start() with a host (v2/silo-boards.mjs). A saved dashboard is ONE
   thing wherever it is opened, so nothing about it is written twice.

   host (none of it on the page itself):
     sb                the signed-in client the canvas already holds
     params            the query string this board was opened with
     open(id, params)  open another dashboard where this one is
     reload()          open this one again, from what is saved
     onLoad(dashboard) its row has been read
   start() returns { destroy, isDirty, context }.
   ========================================================================== */
(function (global) {
  'use strict';

  /**
   * What a reader does to one tile: read it again, load more, retry, sort,
   * search, export. All of it changes what is on screen and never the
   * dashboard, so none of it marks one dirty and none is saved. A build on
   * the canvas draws the same tiles and reads them the same way.
   */
  function tileReading(getRuntime, setStatus) {
    function exportCsv(id) {
      const out = getRuntime().tableCsvFor(id);
      if (!out) { setStatus('Nothing to export from that widget yet.', 'neg', 4000); return; }
      const blob = new Blob([out.csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = out.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      // Say what the file covers. An export that quietly stops at the page
      // cap is the most expensive kind of wrong number, because it leaves
      // the building.
      setStatus(out.hasMore
        ? `Exported the ${out.loaded.toLocaleString()} rows loaded in this tile${out.estimate
            ? ` — the report returns about ${Number(out.estimate).toLocaleString()}` : ''}. Use “Load next 1,000 rows” first for the rest.`
        : `Exported ${out.loaded.toLocaleString()} rows.`,
        out.hasMore ? 'info' : 'pos', out.hasMore ? 9000 : 4000);
    }

    /** One tile read again, and said: the same number twice looks like nothing happened. */
    async function again(runtime, id) {
      let came = 'failed';
      try { came = await runtime.refreshWidget(id); } catch (_) { /* said below */ }
      if (came === 'failed') setStatus('That could not be read. Try again.', 'neg', 4000);
      else if (came === 'warming') setStatus('Still being computed.', 'info', 4000);
      else if (came === 'loaded') setStatus(`Read again at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`, 'pos', 4000);
    }

    /** True when the click was one of these. */
    function click(e, id) {
      const runtime = getRuntime();
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'reload' || act === 'retry') { void again(runtime, id); return true; }
      if (act === 'loadmore') { runtime.loadMoreWidget(id); return true; }
      if (act === 'export-csv') { exportCsv(id); return true; }
      const th = e.target.closest('[data-sort-col]');
      if (!th) return false;
      runtime.setTableView(id, { sortCol: th.dataset.sortCol, sortDir: th.dataset.sortDir });
      return true;
    }

    function input(e) {
      const box = e.target.closest('[data-role="table-search"]');
      const tile = box && box.closest('.dw');
      if (tile && getRuntime()) getRuntime().setTableView(tile.dataset.widgetId, { search: box.value });
    }

    return { click, input, exportCsv };
  }

  function start(host) {
  const life = new AbortController();
  const { signal } = life;
  // The page's own address, or what the canvas was asked to open.
  const query = () => new URLSearchParams(host ? host.params : location.search);
  /** Keep the page's address on what is shown. The canvas keeps its own. */
  function setParam(key, value) {
    if (host) return;
    const url = new URL(location.href);
    if (value === null) url.searchParams.delete(key); else url.searchParams.set(key, value);
    history.replaceState(null, '', url);
  }
  function openBoard(id, params) {
    if (host) { host.open(id, params); return; }
    window.location.href = `/v3/dashboard.html?id=${encodeURIComponent(id)}${params.size ? '&' + params : ''}`;
  }

  const cfg = window.__SILO_CONFIG__ || {};
  const SUPABASE_URL = cfg.SUPABASE_URL || '';
  const SUPABASE_ANON_KEY = cfg.SUPABASE_ANON_KEY || '';
  // Closed while something was still loading: what it writes next must not
  // land on the board opened after it, which carries the same ids.
  const el = (id) => (signal.aborted ? document.createElement('div') : document.getElementById(id));

  let statusTimer;
  function setStatus(msg, type = 'info', ms = 0) {
    clearTimeout(statusTimer);
    const s = el('status');
    s.className = `bcn-status bcn-status--${type}`;
    s.textContent = msg;
    s.hidden = false;
    if (ms) statusTimer = setTimeout(() => { s.hidden = true; }, ms);
  }

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    setStatus('Missing Supabase config — pages/config.js did not load.', 'neg');
    return;
  }
  const sb = host ? host.sb : window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  let runtime = null;
  const reading = tileReading(() => runtime, setStatus);
  let builder = null;
  let filterBar = null;
  let dashboard = null;
  let editing = false;
  let canEdit = false;
  let savedViews = [];
  let viewsAvailable = true;

  // ── Density ───────────────────────────────────────────────────────────
  // A per-reader preference, not a property of the dashboard: the same
  // board is read on a laptop and thrown on a wall display. Stored in
  // localStorage, which is per-browser and exactly the right scope for it.
  const DENSITY_KEY = 'silo.v3.density';
  function readDensity() {
    try { return localStorage.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable'; }
    catch (e) { return 'comfortable'; }
  }
  function applyDensity(mode) {
    document.body.dataset.density = mode;
    el('btnDensity').textContent = mode === 'compact' ? 'Comfortable' : 'Compact';
    el('btnDensity').setAttribute('aria-pressed', String(mode === 'compact'));
    try { localStorage.setItem(DENSITY_KEY, mode); } catch (e) { /* private mode */ }
  }

  function setMode(next) {
    if (next) setReportView(false);
    editing = !!next && canEdit;
    runtime.setEditable(editing);
    el('btnSettings').hidden = !editing;
    // Name, description and visibility are set once and then read from the
    // header pill. Entering edit mode should not cost a permanent band.
    el('metaBar').hidden = true;
    el('btnSettings').setAttribute('aria-expanded', 'false');
    el('layoutPicker').hidden = !editing;
    if (editing && builder) builder.renderLayouts();
    el('btnAddWidget').hidden = !editing;
    el('btnAddSection').hidden = !editing;
    el('btnBlankAdd').hidden = !editing;
    el('btnSave').hidden = !editing;
    el('btnEdit').textContent = editing ? 'Done' : 'Edit';
    document.body.classList.toggle('is-editing-dashboard', editing);
    if (!editing && builder) builder.closeTile();
    // Keep the mode in the URL so a reload, or a link someone pastes to a
    // colleague, lands in the same mode rather than silently in view mode.
    setParam('edit', editing ? '1' : null);
  }

  let reportView = false;
  function setReportView(next) {
    if (!runtime) return;
    if (next) closeFullscreen();
    if (next && editing) setMode(false);
    reportView = !!next;
    runtime.setReportLayout(reportView);
    document.body.classList.toggle('is-report-view', reportView);
    el('btnReportView').textContent = reportView ? 'Dashboard view' : 'Report view';
    el('btnReportView').setAttribute('aria-pressed', String(reportView));
    el('btnPrintReport').hidden = !reportView;
    setParam('view', reportView ? 'report' : null);
  }

  // Printing is a temporary reading state, never a layout save. Include
  // expanded sections and leave pagination/error notes on the printed copy.
  let beforePrintState = null;
  window.addEventListener('beforeprint', () => {
    if (host || !runtime || beforePrintState) return;
    beforePrintState = { reportView, editing };
    setReportView(true);
    runtime.resizeCharts();
  }, { signal });
  window.addEventListener('afterprint', () => {
    if (!beforePrintState) return;
    const previous = beforePrintState;
    beforePrintState = null;
    setReportView(previous.reportView);
    if (previous.editing) setMode(true);
  }, { signal });
  el('btnReportView').addEventListener('click', () => setReportView(!reportView));
  el('btnPrintReport').addEventListener('click', () => window.print());

  function syncBlankState() {
    const empty = !runtime.getWidgets().length;
    el('blank').hidden = !empty;
    el('grid').hidden = empty;
  }

  function setDirty(d) {
    el('btnSave').textContent = d ? 'Save changes' : 'Save';
    el('btnSave').classList.toggle('is-dirty', !!d);
    el('dirtyPill').hidden = !d;
  }

  // ── Filters ───────────────────────────────────────────────────────────
  /**
   * Mark the tiles a filter does not reach.
   *
   * A dashboard-level control that silently misses three of nine tiles
   * teaches the reader that all nine are filtered. The tile says otherwise
   * itself, next to its own title, because that is where the number being
   * misread actually is.
   */
  function markUnsupported() {
    const decls = runtime.parameterDeclarations().filter((d) => !d.conflict && d.filters !== false);
    const active = decls.map((d) => d.key);
    for (const w of runtime.getWidgets()) {
      const tile = el('grid').querySelector(`.dw[data-widget-id="${CSS.escape(w.id)}"]`);
      if (!tile) continue;
      let mark = tile.querySelector('.dw-nofilter');
      const isContent = w.visual_type === 'section' || w.visual_type === 'answer';
      const keys = runtime.widgetParamKeys(w.id);
      const missing = active.filter((k) => !keys.includes(k));
      const show = active.length && !isContent && w.query_sql && missing.length === active.length;
      if (!show) { if (mark) mark.remove(); continue; }
      if (!mark) {
        mark = document.createElement('span');
        mark.className = 'dw-nofilter';
        const head = tile.querySelector('.dw-head-text');
        if (head) head.appendChild(mark); else continue;
      }
      mark.textContent = 'not filtered';
      mark.title = `This report does not read ${missing.map((k) => `{{${k}}}`).join(', ')}, so the dashboard filters do not change it.`;
    }
  }

  /* Choices for a parameter whose options come from the database rather
     than its own declaration. Read once per page and handed to the filter
     bar; a failure leaves the control offering "All locations", which is
     the report's default and always a correct answer, rather than blocking
     the page on a dropdown. */
  const choicesRead = new Set();
  async function loadChoiceSources(bar) {
    if (!bar || !bar.setChoices) return;
    // One source per entry; each is read and reported on its own, so a view
    // that is missing or slow leaves the OTHER dropdown populated rather
    // than emptying both.
    const SOURCES = [
      { key: 'location', view: 'silo_report_locations_v', value: 'location_tag' },
      { key: 'channel', view: 'silo_report_channels_v', value: 'channel' },
      ...['platform', 'factory', 'product_type'].map((key) => ({ key, view: 'silo_report_options_v', value: 'value', source: key })),
    ];
    const asked = new Set(runtime.parameterDeclarations().map((d) => d.options_source));
    for (const src of SOURCES) {
      // The last three are read once a tile on the board asks for one.
      if (choicesRead.has(src.key) || (src.source && !asked.has(src.source))) continue;
      choicesRead.add(src.key);
      try {
        let read = sb.from(src.view).select(`${src.value}, label`);
        if (src.source) read = read.eq('source', src.source);
        const { data, error } = await read.order('label');
        if (error) throw error;
        bar.setChoices(src.key, (data || []).map((r) => ({ value: r[src.value], label: r.label })));
      } catch (e) {
        // Not a page failure, but the control must not pass a failed read off
        // as a workspace with no locations: null tells it the read failed.
        if (bar.setChoices) bar.setChoices(src.key, null);
        console.warn(`[v3] ${src.key} choices unavailable`, e?.message || e);
      }
    }
  }

  /* Say so when a report is pinned to a literal date. Read-only: it never
     changes the report, because rewriting someone's saved SQL from a
     banner is not a thing a page should do quietly. The report builder is
     where the fix is made, so that is where it points. */
  function showFrozenDates(report) {
    const box = el('frozenDates');
    const F = window.SiloReportDateFreeze;
    if (!box || !F) return;
    const info = F.inspect(report?.queries_run, report?.parameters);
    if (!info.frozen) { box.hidden = true; return; }
    const esc = window.SiloChart.esc;
    box.innerHTML = `${esc(F.describe(info))} `
      + `<a href="report-builder.html?id=${encodeURIComponent(report.id)}">Make the dates adjustable</a>`;
    box.hidden = false;
  }

  async function applyParams(patch) {
    setStatus('Re-running the tiles that use this filter…', 'info');
    await runtime.setParamValues(patch);
    if (editing && builder) builder.markFiltersDirty();
    markUnsupported();
    setStatus(editing
      ? 'Filters updated. Save to make this the dashboard’s saved position.'
      : 'Filters updated for this session.', 'pos', 4000);
  }

  // ── Filter bar disclosure ─────────────────────────────────────────────
  // Collapsed keeps the CHIPS and drops the controls, never the reverse: the
  // chips are what say which values are actually applied, what a relative
  // date token resolves to today, and how many tiles each one reaches. A
  // collapsed bar that hid those would be smaller and dishonest.
  const FILTERS_KEY = 'silo.v3.filters.collapsed';

  function filtersCollapsed() {
    try {
      const v = localStorage.getItem(FILTERS_KEY);
      if (v === '1') return true;
      if (v === '0') return false;
    } catch (e) { /* private window, no stored preference */ }
    return null;   // never chosen -- the caller picks by size
  }

  function setFiltersCollapsed(on, remember) {
    el('slicerBar').classList.toggle('is-collapsed', on);
    el('slicerFields').hidden = on;
    el('btnFilters').setAttribute('aria-expanded', String(!on));
    if (remember) {
      try { localStorage.setItem(FILTERS_KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
    }
    // A hidden control must not keep the focus -- that leaves the keyboard
    // silently parked on something nobody can see.
    const active = document.activeElement;
    if (on && active && el('slicerFields').contains(active)) el('btnFilters').focus();
    if (runtime) runtime.resizeCharts();
  }

  function renderSlicers() {
    loadChoiceSources(filterBar);
    // Seed any declared-but-unset parameter with the report's own default
    // BEFORE painting, so a control can never render blank over results
    // that were filtered by that default.
    runtime.ensureParamDefaults();
    const count = filterBar.sync();
    el('slicerBar').hidden = !count;
    // Count the CONTROLS, not the declarations: a start/end date pair is
    // grouped into one range control, and the label has to match what a
    // reader sees when they open it.
    const fields = el('slicerFields').querySelectorAll('.v3-slicer-field').length;
    el('filterCount').textContent = fields ? `(${fields})` : '';
    // Default by size, and only until someone chooses for themselves: a
    // two-filter bar is not in anybody's way, a seven-filter one was the
    // whole complaint.
    const chosen = filtersCollapsed();
    setFiltersCollapsed(chosen === null ? fields > 4 : chosen, false);
    markUnsupported();
  }

  // ── Saved filter views ────────────────────────────────────────────────
  async function loadViews() {
    if (!viewsAvailable || !dashboard) return;
    const { data, error } = await sb.from('dashboard_filter_views')
      .select('id, name, filter_state').eq('dashboard_id', dashboard.id).order('name');
    if (error) {
      // The page ships ahead of, or behind, its migration without breaking:
      // a missing table just means no saved views, not a broken filter bar.
      viewsAvailable = false;
      el('viewSelect').hidden = true;
      el('btnSaveView').hidden = true;
      return;
    }
    savedViews = data || [];
    renderViews();
  }

  function renderViews() {
    const sel = el('viewSelect');
    sel.hidden = false;
    el('btnSaveView').hidden = false;
    const cur = sel.value;
    sel.innerHTML = '<option value="">Dashboard default</option>'
      + savedViews.map((v) => `<option value="${window.SiloChart.esc(v.id)}">${window.SiloChart.esc(v.name)}</option>`).join('');
    if (savedViews.some((v) => v.id === cur)) sel.value = cur;
  }

  async function applyView(id) {
    const view = savedViews.find((v) => v.id === id);
    const decls = runtime.parameterDeclarations();
    const base = view ? view.filter_state : (dashboard.filter_state || {});
    await runtime.setParamValues(window.SiloReportParams.defaultsFor(decls, base || {}));
    filterBar.paint();
    markUnsupported();
    setStatus(view ? `Showing your "${view.name}" view.` : 'Back to this dashboard’s saved filters.', 'pos', 3000);
  }

  async function saveView() {
    const name = (el('viewName').value || '').trim();
    if (!name) { el('viewName').focus(); return; }
    const decls = runtime.parameterDeclarations().filter((d) => !d.conflict).map((d) => d.key);
    const live = runtime.getParamValues();
    const state = {};
    for (const k of decls) if (live[k] !== undefined && live[k] !== '') state[k] = String(live[k]);
    const { error } = await sb.from('dashboard_filter_views')
      .upsert({ dashboard_id: dashboard.id, name, filter_state: state },
              { onConflict: 'dashboard_id,created_by,name' });
    if (error) {
      setStatus('Could not save this view: ' + error.message, 'neg', 7000);
      return;
    }
    el('viewBackdrop').classList.remove('open');
    await loadViews();
    const hit = savedViews.find((v) => v.name.toLowerCase() === name.toLowerCase());
    if (hit) el('viewSelect').value = hit.id;
    setStatus(`Saved "${name}" as your view of this dashboard.`, 'pos', 4000);
  }

  async function deleteView() {
    const id = el('viewSelect').value;
    const view = savedViews.find((v) => v.id === id);
    if (!view) return;
    if (!confirm(`Delete your "${view.name}" view? The dashboard itself is untouched.`)) return;
    const { error } = await sb.from('dashboard_filter_views').delete().eq('id', id);
    if (error) { setStatus('Could not delete that view: ' + error.message, 'neg', 6000); return; }
    el('viewBackdrop').classList.remove('open');
    el('viewSelect').value = '';
    await loadViews();
    await applyView('');
  }

  // ── Full-screen one widget ────────────────────────────────────────────
  let fsWidgetId = null;
  let fsHome = null;
  function openFullscreen(id) {
    const w = runtime.getWidgets().find((x) => x.id === id);
    const tile = el('grid').querySelector(`.dw[data-widget-id="${CSS.escape(id)}"]`);
    if (!w || !tile) return;
    const body = tile.querySelector('[data-role="body"]');
    if (!body) return;
    fsWidgetId = id;
    fsHome = body.parentElement;
    el('fsTitle').textContent = w.title || w.report_title || 'Widget';
    el('fsBody').appendChild(body);
    el('fsOverlay').hidden = false;
    document.body.classList.add('v3-fs-open');
    el('btnCloseFs').focus();
    // A chart sized for a 3-column tile has to be told the box changed.
    if (runtime) runtime.resizeCharts();
  }
  function closeFullscreen() {
    if (!fsWidgetId) return;
    const body = el('fsBody').firstElementChild;
    const foot = fsHome && fsHome.querySelector('[data-role="foot"]');
    if (body && fsHome) fsHome.insertBefore(body, foot || null);
    el('fsOverlay').hidden = true;
    document.body.classList.remove('v3-fs-open');
    const tile = el('grid').querySelector(`.dw[data-widget-id="${CSS.escape(fsWidgetId)}"]`);
    fsWidgetId = null; fsHome = null;
    runtime.resizeCharts();
    const btn = tile && tile.querySelector('[data-act="fullscreen"]');
    if (btn) btn.focus();
  }

  async function boot() {
    applyDensity(readDensity());

    const sessRes = await sb.auth.getSession();
    if (!sessRes?.data?.session) { window.location.href = '/pages/login.html'; return; }
    const user = sessRes.data.session.user;

    // ensureActiveCompany, not the sync getActiveCompany(): a dashboard link
    // pasted into Slack opens in a fresh tab with an empty sessionStorage,
    // and every insert here needs the company stamped.
    const company = await window.__SILO_CONFIG__?.ensureActiveCompany?.(sb);

    if (signal.aborted) return;
    const { data: profile } = await sb.from('profiles').select('name, email, role').eq('id', user.id).single();
    const isExecOrOwner = ['owner', 'executive'].includes(String(profile?.role || '').toLowerCase());

    if (window.SiloChrome && !host) {
      window.SiloChrome.mount({
        appEl: '#silo-app',
        active: 'reports/dashboards',
        user: { email: profile?.email || user.email, role: profile?.role },
        crumbs: ['Reports', 'Dashboards'],
        supabaseClient: sb,
      });
    }

    // ?report=<id>: one saved report on a temporary board, nothing saved.
    const previewId = query().get('report');
    if (previewId) { await bootPreview(previewId, user, isExecOrOwner, company); return; }

    const id = query().get('id');
    if (!id) { window.location.replace('/v3/dashboards.html'); return; }

    const { data: dash, error } = await sb.from('dashboards_v').select('*').eq('id', id).maybeSingle();
    if (signal.aborted) return;
    if (error) { setStatus('Could not load this dashboard: ' + error.message, 'neg'); return; }
    if (!dash) {
      setStatus('That dashboard does not exist, or it is private to someone else.', 'neg');
      el('blank').hidden = true;
      return;
    }
    dashboard = dash;

    // A SILO board is one global definition every company reads with its own
    // data. It is never edited in place -- not even by an exec/owner, and RLS
    // refuses the write either way -- so the reader is offered a copy.
    const isSilo = window.SiloReportLibrary.isSiloDashboard(dash);
    if (host) host.onLoad(dash); else document.title = `SILO · ${dash.name}`;
    // The canvas has its own way out and no page to print.
    el('btnReportView').hidden = !!host;
    // The same board on SILO's canvas, keeping the filters as they are now:
    // entities.meta.working_boards is 'on' for a whole company, or the ids of
    // the people who have it.
    const boardsOn = company?.meta?.working_boards;
    if (!host && (boardsOn === 'on' || (Array.isArray(boardsOn) && boardsOn.includes(user.id)))) {
      const work = el('btnWorkOn');
      work.addEventListener('click', () => {
        const to = new URLSearchParams({ canvas: 'beacon', board: id });
        for (const [k, v] of query()) if (k.startsWith('f.')) to.append(k, v);
        work.href = '/v2/today.html?' + to;
      });
      work.href = '/v2/today.html?' + new URLSearchParams({ canvas: 'beacon', board: id });
      work.hidden = false;
    }
    el('headerName').textContent = dash.name;
    el('headerScope').textContent = isSilo ? 'SILO' : (dash.visibility === 'private' ? 'Only you' : 'Company');
    el('headerScope').hidden = false;
    el('headerScope').classList.toggle('bcn-pill--accent', isSilo || dash.visibility !== 'private');
    const madeIn = dash.made_in && dash.made_in.app;
    el('headerMadeIn').hidden = !madeIn;
    if (madeIn) {
      el('headerMadeIn').textContent = `Made in ${madeIn}, saved ${new Date(dash.made_in.saved_at)
        .toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
    }
    el('headerDesc').textContent = dash.description || 'No description.';
    el('headerMeta').textContent = (isSilo
        ? 'Maintained by SILO for every company, each seeing its own data'
        : (dash.visibility === 'private' ? 'Visible to you only' : 'Visible to everyone at your company'))
      + ` · created by ${dash.created_by_name || 'Unknown'}`
      + (dash.updated_at ? ` · updated ${new Date(dash.updated_at).toLocaleString()}` : '');
    el('btnCopy').hidden = !isSilo;
    el('btnInfo').hidden = false;
    el('dashName').value = dash.name;
    el('dashDescription').value = dash.description || '';
    el('dashVisibility').value = dash.visibility;

    // Mirrors the RLS update policy. Nav/UI gating is UX only -- a user who
    // forces edit mode still cannot write, the policy rejects it.
    canEdit = !isSilo && (isExecOrOwner || dash.created_by === user.id);
    el('btnEdit').hidden = !canEdit;

    const { data: widgets, error: wErr } = await sb
      .from('dashboard_widgets_v').select('*').eq('dashboard_id', id).order('sort_order');
    if (wErr) { setStatus('Could not load widgets: ' + wErr.message, 'neg'); return; }
    // Filters asked for by an added data set are the board's filters too.
    await window.SiloAddedData.load(sb, widgets || []);
    if (signal.aborted) return;

    // Seed the slicer values BEFORE the runtime draws anything: the first
    // load of a parameterised tile has to substitute, so an empty value map
    // would make every such tile render "needs a value" and then correct
    // itself. mergeDeclarations reads the raw view rows, which is exactly
    // what we already hold.
    const startValues = window.SiloReportParams.defaultsFor(
      window.SiloReportParams.mergeDeclarations(window.SiloAddedData.reads(widgets || [])),
      dash.filter_state || {});

    document.body.classList.add('v3-board-reader');
    runtime = window.SiloDashboardRenderer.createRuntime({
      sb,
      gridEl: el('grid'),
      readerPresentation: true,
      editable: false,
      paramValues: startValues,
      density: readDensity(),
      onLayoutChange: () => { if (builder) builder.markLayoutDirty(); },
      onArrangementChange: (kind) => { if (builder) builder.arrangementChanged(kind); },
      onPointClick,
      onDrawn: (id) => { if (builder) builder.tileDrawn(id); },
      onTable: host && host.onTable,
      onPoint: (host && host.onPoint) || null,
      look: host && host.look,
    });

    filterBar = window.SiloFilterBar.create({
      root: el('slicerFields'),
      chipsEl: el('filterChips'),
      getDeclarations: () => runtime.parameterDeclarations(),
      getValues: () => runtime.getParamValues(),
      participation: (key) => runtime.participationFor(key),
      onApply: applyParams,
    });
    loadChoiceSources(filterBar);

    if (canEdit) {
      builder = window.SiloDashboardBuilder.create({
        sb, runtime, dashboard, setStatus,
        onDirtyChange: setDirty,
        // Adding or removing a widget can add or remove a slicer, so the
        // filter bar is rebuilt alongside the blank state.
        onWidgetsChange: () => { syncBlankState(); renderSlicers(); },
      });
    }

    // Debug handle. Config-driven rendering is only debuggable if you can
    // read the config the page is actually holding -- this is how you check
    // a widget's live visual_config from the console, and what the browser
    // test drives.
    window.__siloDashboard = { runtime, builder, dashboard, get filterBar() { return filterBar; } };

    await runtime.setWidgets(widgets || []);
    syncBlankState();
    renderSlicers();
    await loadViews();

    const params = query();
    if (canEdit && params.get('edit') === '1') setMode(true);
    else if (params.get('view') === 'report') setReportView(true);

    // Drill-through arrives as filter values in the URL. Applied on top of
    // the board's own position, never instead of it, and reported in the
    // status line so a reader who followed a link knows why the numbers are
    // narrower than the board's name suggests.
    const carried = {};
    for (const [k, v] of params) {
      if (k.startsWith('f.')) carried[k.slice(2)] = v;
    }
    if (Object.keys(carried).length) {
      await runtime.setParamValues(carried);
      filterBar.paint();
      markUnsupported();
      setStatus('Filtered from the widget you came from: '
        + Object.entries(carried).map(([k, v]) => `${k} = ${v}`).join(', ')
        + '. Use Reset to go back to this dashboard’s own filters.', 'info', 9000);
    }

    // Hand-off from Ask SILO's save dialog. Strip the parameter BEFORE
    // acting on it: a refresh or a back-navigation would otherwise add the
    // same report again, and the user has no way to tell two identical
    // tiles apart.
    const addReport = params.get('add_report');
    if (addReport) {
      setParam('add_report', null);
      if (!canEdit) {
        setStatus('This report was saved, but you do not have edit access to this dashboard.', 'neg', 6000);
      } else {
        setMode(true);
        await builder.addReportById(addReport);
        syncBlankState();
      }
    }
  }

  // ── A report on a temporary board (?report=<id>) ─────────────────────
  // Reads like an expanded tile: the viewer's own data, the report's own
  // filters, a chart where the rows have a shape and the full table under
  // it. NOTHING is written -- no dashboard id exists, so Edit, Save and
  // saved views stay off -- and the renderer is the one every saved board
  // uses, so the preview is exactly the tile the report becomes once added.
  async function bootPreview(reportId, user, isExecOrOwner, company) {
    const P = window.SiloReportPreview;
    const { data: report, error } = await sb.from('silo_chat_saved_reports_v')
      .select(window.SiloDashboardBuilder.REPORT_FIELDS).eq('id', reportId).maybeSingle();
    if (error) { setStatus('Could not load this report: ' + error.message, 'neg'); return; }
    if (!report) {
      setStatus('That report does not exist, or it is private to someone else.', 'neg');
      return;
    }
    const queries = report.queries_run || [];
    if (!queries.length) { setStatus(`"${report.title}" has no stored SQL, so there is nothing to show.`, 'neg'); return; }

    const isSiloReport = report.source === 'system' && report.company_entity_id == null;
    dashboard = P.previewBoard(report);
    document.title = `SILO · ${dashboard.name}`;
    el('headerName').textContent = dashboard.name;
    el('headerScope').textContent = isSiloReport ? 'SILO report' : 'Report';
    el('headerScope').hidden = false;
    el('headerScope').classList.add('bcn-pill--accent');
    el('headerDesc').textContent = report.description || report.question || 'No description.';
    el('headerMeta').textContent = 'Showing your company\u2019s data. Not saved to any dashboard.'
      + (report.created_by_name ? ` · created by ${report.created_by_name}` : (isSiloReport ? ' · created by SILO' : ''));
    el('btnInfo').hidden = false;
    // SILO's report cannot be edited in place; the builder offers the copy.
    // Reading a report, the primary action is Run -- "Refresh" is the word for
    // a dashboard you are watching, not for a report you came to run.
    el('btnRefresh').textContent = 'Run';
    el('btnRefresh').title = 'Run this report again using data already in SILO';
    el('btnExportReport').hidden = false;
    const builderLink = el('previewBuilder');
    builderLink.href = `/v3/report-builder.html?id=${encodeURIComponent(report.id)}`;
    // One named door to SQL on every report, with the one fact that changes
    // what clicking it does kept in the LABEL rather than only in a tooltip:
    // a SILO report opens as a copy, because it cannot be edited in place.
    builderLink.textContent = isSiloReport ? 'Advanced Builder (copy)' : 'Advanced Builder';
    builderLink.title = isSiloReport
      ? 'SQL, schema and diagnostics. A SILO report cannot be edited in place, so this offers a copy.'
      : 'SQL, schema and query diagnostics for this report.';
    // Catalog discovery must not introduce authoring in standard workspaces.
    // This mirrors the library's existing authoring navigation; RLS remains
    // the authority for writes, including direct builder URLs.
    builderLink.hidden = window.SiloNav?.resolveNavProfile?.(company) !== 'grandfathered';

    // A report that declares its queries as parts of one answer draws every
    // part; anything else draws the one query a transcript ends on.
    const parts = P.declaredQueries(report);
    const qi = window.SiloReportBuilder.defaultQueryIndex(queries);
    const table = P.tableWidget(report, qi, window.SiloDashboardBuilder.reportFieldsFor(report, qi));
    const partTables = parts
      ? parts.map((p) => P.queryTable(report, p, window.SiloDashboardBuilder.reportFieldsFor(report, p.index)))
      : null;
    const startValues = window.SiloReportParams.defaultsFor(
      window.SiloReportParams.mergeDeclarations(partTables || [table]), {});
    runtime = window.SiloDashboardRenderer.createRuntime({
      sb, gridEl: el('grid'), editable: false, paramValues: startValues,
      density: readDensity(), onLayoutChange: () => {}, onPointClick,
    });
    filterBar = window.SiloFilterBar.create({
      root: el('slicerFields'),
      chipsEl: el('filterChips'),
      getDeclarations: () => runtime.parameterDeclarations(),
      getValues: () => runtime.getParamValues(),
      participation: (key) => runtime.participationFor(key),
      onApply: applyParams,
    });
    loadChoiceSources(filterBar);
    showFrozenDates(report);
    viewsAvailable = false;
    window.__siloDashboard = { runtime, builder: null, dashboard, preview: true, get filterBar() { return filterBar; } };

    // Table first: its rows are what the chart is chosen from, the same
    // deterministic recommendation "Add insight" makes. No model call.
    if (partTables) {
      await runtime.setWidgets(P.stack(partTables.map((t) => ({ table: t, rowCount: 9 }))));
      const built = parts.map((p, i) => {
        const t = partTables[i];
        const rows = runtime.rowsFor(t.id) || [];
        let chart = null;
        if (p.chart && rows.length) {
          const rec = P.preferPrimary(window.SiloChart.recommend(rows, runtime.semanticsFor(t, rows)),
            report.columns_metadata, rows);
          chart = P.chartWidget(t, rec, P.queryChartId(p.index));
          if (chart) chart.title = p.title;
        }
        return { table: t, chart, rowCount: rows.length };
      });
      await runtime.setWidgets(P.stack(built));
      syncBlankState();
      renderSlicers();
      await loadPreviewTargets(report.id, user, isExecOrOwner);
      await finishPreview(report, user, parts);
      return;
    }
    await runtime.setWidgets([table]);
    const rows = runtime.rowsFor(P.TABLE_ID);
    if (rows && rows.length) {
      const rec = P.preferPrimary(window.SiloChart.recommend(rows, runtime.semanticsFor(table, rows)),
        report.columns_metadata, rows);
      const chart = P.chartWidget(table, rec);
      if (chart) await runtime.setWidgets(P.arrange(table, chart));
    }
    syncBlankState();
    renderSlicers();
    await loadPreviewTargets(report.id, user, isExecOrOwner);
    await finishPreview(report, user, null);
  }

  /**
   * The last of the preview wiring, for BOTH shapes of report.
   *
   * It was inline at the end of the single-query branch, and the multi-part
   * branch returns before reaching it -- so every report that declares its
   * queries as parts of one answer (most of the shared SILO catalogue) had no
   * Schedule button, and `?openSchedule=1` did nothing on exactly the reports
   * a merchant is most likely to want emailed.
   */
  async function finishPreview(report, user, parts) {
    await setupReportEmailSchedule({
      reportId: report.id,
      title: report.title,
      userId: user.id,
      queries: (report.columns_metadata?._queries) || null,
      // The period picker pairs the report's date parameters by their
      // declarations, not by what the filter bar happens to be showing.
      parameters: report.parameters || [],
      getParams: () => runtime?.getParamValues?.() || {},
    });
    // Export, from the header rather than only the tile menu. A multi-part
    // report exports the FIRST declared part, named, because one button
    // cannot hand over four files and silently picking one of them is how an
    // export leaves the building describing the wrong thing.
    const exportId = parts && parts.length
      ? window.SiloReportPreview.queryTableId(parts[0].index)
      : window.SiloReportPreview.TABLE_ID;
    const exportLabel = parts && parts.length > 1 ? parts[0].title : '';
    el('btnExportReport').onclick = () => {
      if (exportLabel) setStatus(`Exporting “${exportLabel}”. Other parts export from their own table menu.`, 'info', 6000);
      reading.exportCsv(exportId);
    };
    if (query().get('openSchedule') === '1') {
      el('btnEmailSchedule')?.click();
    }
  }

  async function setupReportEmailSchedule(ctx) {
    const btn = el('btnEmailSchedule');
    if (!btn || !window.SiloReportEmailScheduleMount) return;
    const co = await window.__SILO_CONFIG__?.ensureActiveCompany?.(sb);
    const companyId = co?.id;
    if (!companyId || !await window.SiloReportEmailSchedule.isWorkspaceAdmin(sb, ctx.userId, companyId)) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    btn.onclick = () => window.SiloReportEmailScheduleMount.openReportPanel({
      sb, userId: ctx.userId, companyId, onStatus: setStatus,
      context: {
        reportId: ctx.reportId,
        title: ctx.title,
        queries: ctx.queries,
        parameters: ctx.parameters,
        parameter_state: ctx.getParams(),
        // No timezone is passed. It is a company fact -- company_settings.business_timezone
        // -- and the panel reads it, along with the zones SILO honours, from
        // the database. This used to hand in the literal 'America/Los_Angeles'.
      },
    });
  }

  /** Boards this person can add a widget to -- their company's, and theirs
      or any if exec/owner, mirroring the widget insert policy. Picking one
      goes through the existing ?add_report hand-off, which adds and saves. */
  async function loadPreviewTargets(reportId, user, isExecOrOwner) {
    const sel = el('previewAdd');
    const { data, error } = await sb.from('dashboards_v')
      .select('id, name, created_by, company_entity_id').order('name');
    if (error) return;
    const boards = (data || []).filter((d) => d.company_entity_id && (isExecOrOwner || d.created_by === user.id));
    if (!boards.length) return;
    const esc = window.SiloChart.esc;
    sel.innerHTML = '<option value="">Add to a dashboard…</option>'
      + boards.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');
    sel.hidden = false;
    sel.addEventListener('change', () => {
      if (!sel.value) return;
      window.location.href = `/v3/dashboard.html?id=${encodeURIComponent(sel.value)}&add_report=${encodeURIComponent(reportId)}`;
    });
  }

  // ── Header actions ────────────────────────────────────────────────────
  el('btnFilters').addEventListener('click', () => {
    setFiltersCollapsed(!el('slicerFields').hidden, true);
  });

  el('btnSettings').addEventListener('click', () => {
    const show = el('metaBar').hidden;
    el('metaBar').hidden = !show;
    el('btnSettings').setAttribute('aria-expanded', String(show));
    if (show) el('dashName').focus();
    if (runtime) runtime.resizeCharts();
  });

  el('btnInfo').addEventListener('click', () => {
    const open = el('headerInfo').hidden;
    el('headerInfo').hidden = !open;
    el('btnInfo').setAttribute('aria-expanded', String(open));
  });

  el('btnCopy').addEventListener('click', async () => {
    if (!runtime || !dashboard) return;
    el('btnCopy').disabled = true;
    setStatus('Saving a copy…', 'info');
    try {
      const { data: widgets, error } = await sb.from('dashboard_widgets')
        .select(window.SiloDashboardCopy.WIDGET_COLUMNS.join(', '))
        .eq('dashboard_id', dashboard.id).order('sort_order');
      if (error) throw new Error(error.message);
      const copyId = await window.SiloDashboardCopy.saveCopy(sb, dashboard, widgets || []);
      // Straight into edit mode: changing it is the reason for the copy.
      openBoard(copyId, new URLSearchParams({ edit: '1' }));
    } catch (e) {
      el('btnCopy').disabled = false;
      setStatus('Could not save a copy: ' + (e.message || e), 'neg', 8000);
    }
  });

  el('btnDensity').addEventListener('click', () => {
    const next = readDensity() === 'compact' ? 'comfortable' : 'compact';
    applyDensity(next);
    if (runtime) runtime.setDensity(next);
  });

  el('btnRefresh').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    if (!runtime || button.disabled) return;
    button.disabled = true;
    setStatus('Running queries using the data already in SILO…', 'info');
    try {
      const { loaded, failed, warming } = await runtime.refresh();
      markUnsupported();
      // `warming` is a tile too slow for a signed-in read: it is being
      // computed, so it is neither loaded nor failed, and a board made only
      // of those must not be reported as having nothing to run.
      const preparing = warming ? `${warming} tile${warming === 1 ? '' : 's'} still being computed.` : '';
      if (failed) {
        setStatus([loaded
          ? `Some results could not load (${failed} of ${loaded + failed} tiles). Check the affected tiles below and retry.`
          : 'Results could not load. Check the affected tiles below and retry.', preparing].filter(Boolean).join(' '), 'neg');
      } else if (loaded) {
        setStatus(['Queries finished. Source integrations were not synced.', preparing].filter(Boolean).join(' '), 'pos', 4000);
      } else if (warming) {
        setStatus(preparing, 'info', 4000);
      } else {
        setStatus('There are no data queries to run.', 'info', 4000);
      }
    } catch (_) {
      setStatus('Results could not load. Try running again.', 'neg');
    } finally {
      button.disabled = false;
    }
  });

  el('btnEdit').addEventListener('click', async () => {
    if (!runtime) return;
    if (editing && builder && builder.isDirty()) {
      if (!confirm('You have unsaved changes. Leave edit mode and discard them?')) return;
      if (host) host.reload(); else window.location.reload();
      return;
    }
    setMode(!editing);
  });

  el('btnSave').addEventListener('click', async (e) => {
    e.target.disabled = true;
    // A value typed into a filter but not yet committed is part of what the
    // person means by "save this". Commit it first rather than writing a
    // filter_state that disagrees with the bar they are looking at.
    if (filterBar) await filterBar.flush();
    const ok = await builder.save();
    e.target.disabled = false;
    if (ok) {
      el('headerName').textContent = dashboard.name;
      el('headerScope').textContent = dashboard.visibility === 'private' ? 'Only you' : 'Company';
      el('headerScope').classList.toggle('bcn-pill--accent', dashboard.visibility !== 'private');
      el('headerDesc').textContent = el('dashDescription').value || 'No description.';
      syncBlankState();
    }
  });

  el('btnBlankAdd').addEventListener('click', () => builder && builder.openAddWidget());
  el('btnAddSection').addEventListener('click', () => builder && builder.addSection());

  el('btnResetFilters').addEventListener('click', async () => {
    el('viewSelect').value = '';
    await applyView('');
  });

  el('viewSelect').addEventListener('change', (e) => applyView(e.target.value));
  el('btnSaveView').addEventListener('click', () => {
    const sel = el('viewSelect');
    const existing = savedViews.find((v) => v.id === sel.value);
    el('viewName').value = existing ? existing.name : '';
    el('btnDeleteView').hidden = !existing;
    const decls = runtime.parameterDeclarations().filter((d) => !d.conflict);
    const live = runtime.getParamValues();
    el('viewSummary').textContent = 'Saving: '
      + decls.map((d) => `${d.label} = ${live[d.key] === undefined ? '—' : live[d.key]}`).join(' · ');
    el('viewBackdrop').classList.add('open');
    el('viewName').focus();
  });
  el('btnConfirmView').addEventListener('click', saveView);
  el('btnDeleteView').addEventListener('click', deleteView);
  el('btnCloseView').addEventListener('click', () => el('viewBackdrop').classList.remove('open'));
  el('viewBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'viewBackdrop') el('viewBackdrop').classList.remove('open');
  });
  el('viewName').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveView(); });

  // Tile actions that belong to the page rather than to editing.
  const onTileClick = (e) => {
    if (!runtime) return;
    const tile = e.target.closest('.dw');
    if (!tile) return;
    const id = tile.dataset.widgetId;
    if (reading.click(e, id)) return;
    if (e.target.closest('[data-act="fullscreen"]')) { openFullscreen(id); return; }
    if (e.target.closest('[data-act="collapse"]')) { runtime.toggleSection(id); return; }
    const record = e.target.closest('a[data-record]');
    if (record) {
      // Another board opens where this one is; a record opens its own page.
      if (record.dataset.record !== 'dashboard') return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
      e.preventDefault();
      openBoard(record.dataset.recordKey, new URLSearchParams());
      return;
    }
    // A dimension cell is a click target for the same reasons a bar is.
    const cell = e.target.closest('td[data-value]');
    if (cell && !cell.closest('#inspStage')) {
      const w = runtime.getWidgets().find((x) => x.id === id);
      const cfg = w ? (w.visual_config || {}) : {};
      if (w && (cfg.cross_filter || cfg.drill_to)) {
        onPointClick(w, { field: cell.dataset.col, value: cell.dataset.value });
      }
    }
  };

  // A tile open full size is outside the grid and reads the same way.
  for (const place of ['grid', 'inspStage']) {
    el(place).addEventListener('click', onTileClick);
    el(place).addEventListener('input', reading.input);
  }

  // ── Click to filter, and drill-through ────────────────────────────────
  /**
   * A click on a bar, a slice or a dimension cell.
   *
   * Two things can happen, and the widget's own config decides which:
   *
   *   drill_to      Go to another dashboard, carrying this value AND every
   *                 filter currently applied here, so the destination shows
   *                 the same window narrowed by what was clicked.
   *   cross_filter  Apply the value as a dashboard filter here, which
   *                 re-runs every OTHER tile that reads the same parameter.
   *
   * Cross-filtering goes through the parameter system rather than filtering
   * already-fetched rows client-side. That is the only version that is
   * true: each tile has its own query and its own grain, and hiding rows in
   * one tile while another silently keeps its total would produce two
   * numbers on one screen that cannot both be right.
   */
  async function onPointClick(widget, point) {
    const cfg = widget.visual_config || {};
    if (!point || point.value === null || point.value === undefined || point.value === '') return;
    const value = String(point.value);

    if (cfg.drill_to) {
      const carried = new URLSearchParams();
      // Carry the whole current filter position, not just the click: the
      // destination has to show the same window, or the drill lands on a
      // number that cannot be reconciled with the one just clicked.
      for (const [k, v] of Object.entries(runtime.getParamValues())) {
        if (v !== undefined && v !== '') carried.set('f.' + k, String(v));
      }
      if (cfg.drill_key) carried.set('f.' + cfg.drill_key, value);
      openBoard(cfg.drill_to, carried);
      return;
    }

    const key = cfg.cross_filter;
    if (!key) return;
    const decl = runtime.parameterDeclarations().find((d) => d.key === key);
    if (!decl) {
      setStatus(`This tile is set to filter on "${key}", but no report on this dashboard declares it.`, 'neg', 6000);
      return;
    }
    const current = runtime.getParamValues()[key];
    // Clicking the selected value again clears it. A selection you cannot
    // undo where you made it is the standard cross-filter complaint.
    const next = String(current || '') === value ? (decl.default || '') : value;
    await runtime.setParamValues({ [key]: next });
    filterBar.paint();
    markUnsupported();
    markSelection(widget.id, next === value ? value : null);
    setStatus(next === value
      ? `Filtered by ${decl.label} = ${value}. Click it again, or Reset, to clear.`
      : `Cleared the ${decl.label} filter.`, 'pos', 5000);
  }

  /** Visible selection state: which tile drove the current cross-filter. */
  function markSelection(widgetId, value) {
    for (const tile of el('grid').querySelectorAll('.dw')) {
      const on = tile.dataset.widgetId === widgetId && value !== null;
      tile.classList.toggle('is-selection-source', on);
      let chip = tile.querySelector('.dw-selection');
      if (!on) { if (chip) chip.remove(); continue; }
      if (!chip) {
        chip = document.createElement('span');
        chip.className = 'dw-selection';
        const head = tile.querySelector('.dw-head-text');
        if (head) head.appendChild(chip); else continue;
      }
      chip.textContent = `filtering: ${value}`;
    }
  }

  el('btnCloseFs').addEventListener('click', closeFullscreen);

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (fsWidgetId) { closeFullscreen(); return; }
    if (el('viewBackdrop').classList.contains('open')) { el('viewBackdrop').classList.remove('open'); return; }
    if (builder) builder.escape();
  }, { signal });

  // Buffered editing means a stray tab close loses work; the browser's own
  // prompt is the only reliable guard against that.
  window.addEventListener('beforeunload', (e) => {
    if (builder && builder.isDirty()) { e.preventDefault(); e.returnValue = ''; }
  }, { signal });

  // Charts bake theme colours in at draw time, so a system theme flip has
  // to redraw them. Data is cached, so this is a re-render, not a refetch.
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)')
      .addEventListener('change', () => runtime && runtime.retheme(), { signal });
  }

  boot().catch((err) => {
    // Closed before it finished loading: its markup is gone, nothing failed.
    if (!signal.aborted) setStatus('Something went wrong loading this dashboard: ' + err.message, 'neg');
  });

  return {
    isDirty: () => !!(builder && builder.isDirty()),
    /** Every tile read again, as Refresh does. */
    refresh: () => runtime && runtime.refresh(),
    redraw: (id) => runtime && runtime.redraw(id),
    whatIf: (fn) => runtime && runtime.setOverlay(fn),
    /** The reader's view of a table: sort, search, columns. Never saved. */
    view: (id, patch) => runtime && runtime.setTableView(id, patch),
    filters: () => (runtime ? runtime.parameterDeclarations().filter((d) => !d.conflict) : []),
    async filter(key, value) {
      await runtime.setParamValues({ [key]: value });
      filterBar.paint(); markUnsupported();
    },
    /** One tile, for a question about something on it: as drawn, and read again. */
    tile(id) {
      const w = runtime && runtime.getWidgets().find((x) => x.id === id);
      return w ? { widget: w, rows: runtime.rowsFor(id) || [], semantics: runtime.semanticsFor(w, runtime.rowsFor(id) || []), again: () => runtime.readAgain(id), draw: () => runtime.rerenderWidget(id) } : null;
    },
    /** What is on this board right now, in words, for a question about it. */
    context() {
      if (!dashboard || !runtime) return null;
      return {
        id: dashboard.id,
        name: dashboard.name,
        updated_at: dashboard.updated_at || null,
        tiles: runtime.getWidgets().filter((w) => w.visual_type !== 'section')
          .map((w) => ({ id: w.id, sql: w.query_sql, as_of: runtime.asOf(w.id), title: w.title || w.report_title || 'Untitled', visual: w.visual_type, rows: runtime.rowsFor(w.id) })),
        filters: runtime.parameterDeclarations().filter((d) => !d.conflict)
          .map((d) => ({ label: d.label || d.key, value: runtime.getParamValues()[d.key] }))
          .filter((f) => f.value !== undefined && f.value !== ''),
      };
    },
    destroy() {
      if (builder) builder.closeTile();
      life.abort();
      if (runtime) runtime.destroy();
      document.body.classList.remove('v3-board-reader', 'is-editing-dashboard', 'is-report-view', 'v3-fs-open');
      delete document.body.dataset.density;
      delete window.__siloDashboard;
    },
  };
  }

  global.SiloDashboardPage = { start, tileReading };
})(window);
