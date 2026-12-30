/* ==========================================================================
   SILO v3 — dashboard renderer
   --------------------------------------------------------------------------
   Reads saved configuration and draws it. This file is the "runtime" half of
   the v3 idea: a dashboard is rows in `dashboards` / `dashboard_widgets`,
   never stored HTML, so changing a tile from a table to a bar chart is a
   config change that re-renders here rather than a new page someone has to
   write.

   It is used unchanged in both view and edit mode -- the builder layers
   interaction on top of this, it does not fork the drawing path. That is
   deliberate: the milestone is "save a dashboard, reload it identically",
   and two render paths is the usual way that stops being true.

   Data comes from chat_run_readonly_query which, despite the name, is a
   generic read-only SQL runner (SECURITY INVOKER, single SELECT/WITH,
   1000-row cap per page, 30s timeout) -- the same engine Ask SILO's
   "Refresh data" button uses. Zero LLM involvement, and a viewer can never
   see through a dashboard anything their own RLS would not already show
   them.

   Pagination (table widgets only): a query that fills a page is re-run with
   p_offset advanced by the page size, and the new rows are appended to what
   is already drawn -- never a fresh render, since that would lose scroll
   position and any in-progress reading. A chart draws once and does not
   offer "load more": a bar/line/donut/KPI/matrix is a computed shape over
   whatever page it got, and re-shaping it live while someone is looking at
   it would move the thing they were reading. The cap-hit note on those
   visuals still says to aggregate in the report itself.

   This file has no idea where a widget's report was authored. It reads
   `query_sql` and draws the result, so an Ask SILO save, a central SILO
   report definition and a hand-defined report all render identically.
   Keep it that way: source-specific behaviour belongs in the builder's
   picker, not here.

   Parameters (dashboard slicers) enter at exactly one point: resolveSql()
   turns a widget's stored SQL into the SQL that runs, substituting each
   {{token}} with a type-validated literal (see v3/js/report-params.js).
   Every fetch goes through it, and the data cache is keyed on the RESOLVED
   sql -- so two tiles on the same report and the same slicer values still
   cost one query, and moving a slicer misses the cache without anyone
   having to invalidate it by hand.
   ========================================================================== */
(function (global) {
  'use strict';

  const esc = (s) => window.SiloChart.esc(s);
  // Must match chat_run_readonly_query's per-page cap (20260904320000).
  const PAGE_CAP = 1000;

  // ── Reusable inner markup ────────────────────────────────────────────
  /* Full screen is offered on anything that draws -- a section is a
     heading and there is nothing to enlarge. It is present in VIEW mode
     too: reading one tile bigger is reading, not editing, the same stance
     slicers and pagination already take. */
  const canFullscreen = (w) => w.visual_type !== 'section';

  function headActionsHtml(widget, editable) {
    // In edit mode the visual type is the primary control, not a status
    // pill: it is a button that opens the tile, with a caret so it
    // reads as "this changes". A plain pill next to a gear icon taught
    // people the type was informational and the gear was for "settings".
    const fs = canFullscreen(widget)
      ? `<button type="button" class="dw-icon-btn" data-act="fullscreen"
                 title="View full screen" aria-label="View ${esc(widget.title || widget.report_title || 'widget')} full screen">⤢</button>`
      : '';
    return editable
      ? `
        <button type="button" class="dw-type-badge dw-type-badge--btn" data-act="configure"
                title="Change visualization" aria-label="Change visualization, currently ${esc(widget.visual_type)}">
          ${esc(widget.visual_type)}<span class="dw-caret" aria-hidden="true">▾</span>
        </button>
        ${fs}
        <button type="button" class="dw-icon-btn" data-act="duplicate" title="Duplicate widget" aria-label="Duplicate widget">⧉</button>
        <button type="button" class="dw-icon-btn" data-act="remove" title="Remove widget" aria-label="Remove widget">✕</button>`
      : `
        <span class="dw-type-badge">${esc(widget.visual_type)}</span>
        ${fs}
        <button type="button" class="dw-icon-btn" data-act="reload" title="Refresh this widget" aria-label="Refresh this widget">↻</button>`;
  }

  /**
   * A SECTION's head actions. Its own function because setEditable()
   * rebuilds head actions in place when edit mode toggles, and it used to
   * rebuild every tile -- sections included -- with headActionsHtml(), so
   * leaving edit mode turned a section's collapse arrow into a regular
   * tile's "Refresh this widget" button.
   */
  function sectionActionsHtml(widget, editable) {
    // The collapse control is view-mode only. Collapsing detaches tiles
    // from the grid, and doing that while someone is dragging is how a
    // layout gets saved in a shape nobody arranged -- entering edit mode
    // expands everything first for exactly that reason.
    const collapse = editable ? '' : `
            <button type="button" class="dw-icon-btn dw-collapse" data-act="collapse"
                    aria-expanded="true" title="Collapse this section"
                    aria-label="Collapse ${esc(widget.title || 'section')}">▾</button>`;
    return `${collapse}${editable
            ? `<button type="button" class="dw-type-badge dw-type-badge--btn" data-act="configure"
                       title="Edit this section">section<span class="dw-caret" aria-hidden="true">▾</span></button>
               <button type="button" class="dw-icon-btn" data-act="duplicate" aria-label="Duplicate section">⧉</button>
               <button type="button" class="dw-icon-btn" data-act="remove" aria-label="Remove section">✕</button>`
            : ''}`;
  }

  /** "Dec 22", with the year once it is not this one. */
  function shortDay(iso) {
    const [y, m, d] = String(iso || '').split('-').map(Number);
    if (!y || !m || !d) return '';
    return new Date(y, m - 1, d).toLocaleDateString('en-US',
      { month: 'short', day: 'numeric', ...(y === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  }

  /**
   * What on this tile does not move with the data: text written once, dates
   * fixed in the SQL, a list somebody typed (visual_config.basis, written when
   * an AI saves a dashboard). The last two are about the SQL, so each goes
   * when the SQL no longer holds what it describes.
   */
  function basisText(widget) {
    const basis = (widget.visual_config || {}).basis;
    if (!basis || typeof basis !== 'object') return '';
    if (widget.visual_type === 'answer') {
      const day = shortDay(basis.snapshot);
      return day ? `Snapshot: ${day}` : '';
    }
    const sql = String(widget.query_sql || '');
    const out = [];
    const fixed = basis.fixed || {};
    if (fixed.label && ((fixed.dates || []).some((d) => sql.includes(d)) || /\bmake_date\s*\(/i.test(sql))) out.push(`Fixed: ${fixed.label}`);
    if (/\bvalues\s*\(/i.test(sql)) {
      for (const l of Array.isArray(basis.lists) ? basis.lists : []) if (l && l.name) out.push(`${l.name} from ${shortDay(l.as_of)}`);
    }
    for (const l of Array.isArray(basis.typed) ? basis.typed : []) if (l && l.name && l.column === widget.visual_config.target_field) out.push(`${l.name} from ${shortDay(l.as_of)}`);
    return out.join(' · ');
  }

  function tileShell(widget, editable) {
    if (widget.visual_type === 'section') {
      return `
      <div class="dw dw--section" data-widget-id="${esc(widget.id)}">
        <header class="dw-head dw-head--section">
          <div class="dw-head-text"><span class="dw-section-title">${esc(widget.title || '')}</span></div>
          <div class="dw-head-actions">${sectionActionsHtml(widget, editable)}</div>
        </header>
        <div class="dw-body dw-body--section" data-role="body"></div>
        <footer class="dw-foot" data-role="foot" hidden></footer>
      </div>`;
    }
    const title = widget.title || widget.report_title || 'Untitled';
    // Drawn by whoever put it here: only its place on the grid is ours.
    if (widget.own) {
      return `
      <div class="dw dw--own" data-widget-id="${esc(widget.id)}">
        <header class="dw-head">
          <div class="dw-head-text"><span class="dw-title">${esc(title)}</span></div>
          <div class="dw-head-actions"></div>
        </header>
        <div class="dw-body dw-body--own" data-role="body"></div>
      </div>`;
    }
    const sub = [widget.report_title && widget.title && widget.title !== widget.report_title ? widget.report_title : '',
      basisText(widget)].filter(Boolean).join(' · ');
    return `
      <div class="dw${(widget.visual_config || {}).plain ? ' dw--plain' : ''}" data-widget-id="${esc(widget.id)}">
        <header class="dw-head">
          <div class="dw-head-text">
            <span class="dw-title">${esc(title)}</span>
            ${sub ? `<span class="dw-sub" title="${esc(sub)}">${esc(sub)}</span>` : ''}
          </div>
          <div class="dw-head-actions">${headActionsHtml(widget, editable)}</div>
        </header>
        <div class="dw-body" data-role="body"><div class="dw-loading">Loading…</div></div>
        <footer class="dw-foot" data-role="foot"></footer>
      </div>`;
  }

  const Added = window.SiloAddedData;

  /** The rows this visual can place. A KPI and a table take every one. */
  function placeable(widget, rows) {
    if (['kpi', 'table', 'section', 'answer'].includes(widget.visual_type) || !rows.length) return rows;
    const cfg = widget.visual_config || {};
    const dims = window.SiloChart.dimensionsOf(window.SiloChart.profileColumns(rows)).map((c) => c.name);
    const grid2d = ['matrix', 'heatmap'].includes(widget.visual_type);
    const row = grid2d ? cfg.row_field || dims[0] : null;
    const across = dims.includes(cfg.x_field) && cfg.x_field !== row ? cfg.x_field : dims.find((d) => d !== row);
    return Added.placeable(rows, [across, row, widget.visual_type === 'treemap' ? cfg.group_field : null,
      dims.includes(cfg.split) ? cfg.split : null]);
  }

  function createRuntime(options) {
    const sb = options.sb;
    const gridEl = options.gridEl;
    // Mutable, not fixed at construction: toggling Edit must not tear down
    // and rebuild the runtime, or every tile would refetch its query just
    // to gain a drag handle.
    let editable = !!options.editable;
    const onLayoutChange = options.onLayoutChange || function () {};
    const onArrangementChange = options.onArrangementChange || function () {};
    const readerPresentation = options.readerPresentation === true;
    /** Called when a reader clicks a point or a dimension cell. The page
        turns it into a filter or a drill-through; the renderer has no
        opinion about which. */
    const onPointClick = options.onPointClick || function () {};
    /** A tile's rows arrived and were drawn. */
    const onDrawn = options.onDrawn || function () {};
    /** A table was drawn, also after a sort or a search: (widget, its rows,
        its body, column metadata, semantics). Its lines then carry their row number. */
    const onTable = options.onTable || null;
    /** (widget, { field, value }): a point pressed on a tile that neither
        filters nor drills, so the press can say what a question is about. */
    const onPoint = options.onPoint || null;
    const asksAbout = (widget) => !!onPoint && !(widget.visual_config || {}).cross_filter && !(widget.visual_config || {}).drill_to;
    const workedOut = new Map();
    const press = (widget, point) => (asksAbout(widget) ? onPoint : onPointClick)(widget, point);
    // How the SILO canvas dresses a tile it reads (v2/canvas-look.js). The
    // dashboard page gives none, and editing or full size is never dressed.
    const look = options.look || null;
    const dressed = (id) => !!look && !editable && !hosts.has(id);
    if (look) look.start({ gridEl, redraw, order: inReadingOrder });
    /** sql -> its first page, when whoever is drawing has just read it. */
    const held = options.held || function () { return null; };

    /** (widget, rows, column metadata) -> the rows to draw instead, or the same
        ones: a what-if over what was read. Never saved, never fetched. */
    let overlay = null;
    function setOverlay(fn) {
      overlay = fn || null;
      for (const w of widgets) if (pageState.has(w.id)) redraw(w.id);
    }

    let grid = null;
    let widgets = [];
    /** RESOLVED sql -> { rows } | { error } — one fetch per distinct SQL per
        refresh, so two tiles reading the same report cost one query.
        Keyed on the resolved SQL, not the stored SQL, so two tiles on the
        same parameterised report still share a fetch while a slicer change
        naturally misses the cache instead of needing manual invalidation. */
    let dataCache = new Map();
    /** RESOLVED sql -> in-flight promise, so two tiles sharing a report share
        the fetch instead of racing it. Dropped as each one settles. */
    let inflight = new Map();
    /** widget id -> timer id, for a tile waiting on its first computed result. */
    const warmTimers = new Map();
    /** widget id -> { sql, rows, hasMore, loading }. Tracks pagination state
        for TABLE widgets only -- see the file header for why charts don't
        page. `rows` here is the full accumulated set across every page
        loaded so far; dataCache above holds one entry per individual page
        fetch, which is what actually dedupes two tiles sharing a report. */
    const pageState = new Map();
    /** widget id -> { search, sortCol, sortDir }. The READER's view of a
        table, never written back to visual_config: searching or re-sorting
        a table is reading, and an edit-mode reader should not be handed a
        dirty dashboard for having looked. */
    const tableView = new Map();
    /** Current slicer values, keyed by parameter key. Dashboard-level: one
        value per key, applied to every widget declaring it. */
    let paramValues = Object.assign({}, options.paramValues || {});
    let density = options.density === 'compact' ? 'compact' : 'comfortable';
    /** Section widget ids currently collapsed (view mode only). */
    const collapsed = new Set();
    /** Geometry as it was before the first collapse, so expanding restores
        exactly rather than leaving GridStack's compaction in place. */
    let preCollapseLayout = null;
    /** widget id -> echarts instance */
    const charts = new Map();
    /** Tiles of a `hide_empty` section that has nothing to show, and the
        heading itself: loaded, but not on the board. */
    const absent = new Set();
    /** widget id -> did its last read bring anything to show? */
    const hasContent = new Map();
    let resizeObserver = null;
    // The grounded layer of field semantics, fetched once per tab. Started
    // here rather than awaited at call time so it overlaps the widget
    // queries instead of serialising behind them.
    const catalogIndexPromise = window.SiloFieldSemantics.loadCatalogIndex(sb);
    let catalogIndex = new Map();
    catalogIndexPromise.then((idx) => { catalogIndex = idx; });

    /* Two spacing modes, one grid. Compact is not a different layout --
       the same 12 columns and the same {x,y,w,h} -- only a shorter row and
       a tighter gutter, so a board saved in one density reloads identically
       in the other. That is why density is a per-reader localStorage
       preference and never touches `layout`. */
    const DENSITY = {
      comfortable: { cellHeight: 78, margin: 8 },
      compact: { cellHeight: 58, margin: 5 },
    };

    function onBrokenImage(e) {
      const img = e.target;
      if (!img || img.tagName !== 'IMG' || !img.classList.contains('dw-thumb') || !img.closest('.dw')) return;
      const holder = document.createElement('span');
      holder.innerHTML = window.SiloChart.imagePlaceholderHtml();
      img.replaceWith(holder.firstChild);
    }

    /** Let go of everything outside this grid. A page never calls it (leaving
        the page does the same); the canvas opens one board after another. */
    function destroy() {
      if (look) look.destroy();
      document.removeEventListener('error', onBrokenImage, true);
      for (const id of Array.from(warmTimers.keys())) clearWarmPoll(id);
      for (const id of Array.from(charts.keys())) disposeChart(id);
      if (resizeObserver) resizeObserver.disconnect();
      widgets = [];
      if (grid) grid.destroy(true);
      grid = null;
    }

    function initGrid() {
      const d = DENSITY[density] || DENSITY.comfortable;
      grid = GridStack.init({
        column: 12,
        cellHeight: d.cellHeight,
        margin: d.margin,
        float: false,
        animate: true,
        // Its row heights are rules added to a <style>, which a browser
        // empties when that element is moved. A build moves its tiles each
        // time it redraws around them.
        styleInHead: true,
        disableDrag: !editable,
        disableResize: !editable,
        handle: '.dw-head',
        // Below 700px a 6-of-12 tile is half a phone screen: axis labels
        // overlap the plot and a KPI clips mid-number. Collapse to a single
        // column so every tile gets full width and stacks.
        //
        // layout: 'list' governs a LIVE resize across the breakpoint, where
        // nodes already exist: it re-stacks them in (y, x) order instead of
        // scaling their 12-column positions down. It does NOT cover a page
        // LOADED narrow -- the collapse runs before any widget exists, so
        // columnChanged() returns early with no nodes -- which is what
        // stackForNarrowScreen() handles after the tiles are added.
        columnOpts: { breakpoints: [{ w: 700, c: 1 }], layout: 'list' },
      }, gridEl);

      // Someone placed a tile by hand: from here on the board is read the way
      // it was arranged, not re-flowed. Programmatic moves do not count.
      grid.on('dragstop resizestop', () => { if (editable && grid.getColumn() === 12) setArrangement('custom'); });
      grid.on('change', () => { if (editable) onLayoutChange(); });
      // A thumbnail whose URL stopped resolving (Meta's signed image links
      // expire days after a sync) becomes the same placeholder as a row that
      // never had one. 'error' does not bubble, hence the capture phase.
      // On the document, because a tile open full size is outside the grid.
      document.addEventListener('error', onBrokenImage, true);
      // Charts do not reflow on their own. A ResizeObserver on each body
      // catches every cause -- grid resize, sidebar drawer, window, the
      // browser zoom -- where listening to gridstack's resizestop alone
      // would miss most of them.
      resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const id = entry.target.closest('.dw')?.dataset.widgetId;
          const chart = id && charts.get(id);
          if (chart) chart.resize();
        }
      });
    }

    function disposeChart(id) {
      const c = charts.get(id);
      if (c) { c.dispose(); charts.delete(id); }
    }

    /** widget id -> where its tile is drawn while it is open full size. */
    const hosts = new Map();
    function tileEl(id) {
      return hosts.get(id) || gridEl.querySelector(`.grid-stack-item[gs-id="${CSS.escape(id)}"]`);
    }

    /**
     * The tile as it is being drawn. While a measure is being written the
     * editor lays it over the stored config here, so nothing unfinished is
     * ever part of what Save writes.
     */
    function viewOf(widget) {
      const p = widget.preview;
      if (!p) return widget;
      const cfg = widget.visual_config || {};
      return Object.assign({}, widget, p.visual_type ? { visual_type: p.visual_type } : null, {
        visual_config: Object.assign({}, cfg, p.config, {
          local_measures: Object.assign({}, cfg.local_measures, p.measures),
          local_parameters: (cfg.local_parameters || []).concat(p.parameters || []),
        }),
      });
    }

    /** What the columns are called and hold: the report's own, then this tile's. */
    function metadataOf(widget) {
      return Object.assign({}, widget.report_columns_metadata, Added.metadataOf(widget), (widget.visual_config || {}).local_measures);
    }

    // ── Parameters ─────────────────────────────────────────────────────
    /** Every parameter a tile reads, in its own report and the ones it added. */
    const tokensOf = (w) => Array.from(new Set(Added.reads([viewOf(w)]).flatMap((x) => window.SiloReportParams.widgetTokens(x))));

    /**
     * The SQL this widget should actually run: its stored SQL with every
     * {{token}} replaced by a type-validated literal.
     *
     * Returns { sql } or { error }. A report with no tokens comes straight
     * back, so an unparameterised dashboard costs nothing and behaves
     * exactly as it did before parameters existed.
     */
    function resolveSql(widget) {
      return window.SiloReportParams.substitute(
        widget.query_sql, widget.report_parameters, paramValues);
    }

    /** Which parameters this dashboard's widgets actually read. */
    function parameterDeclarations() {
      return window.SiloReportParams.mergeDeclarations(Added.reads(widgets.map(viewOf)));
    }

    function getParamValues() {
      return Object.assign({}, paramValues);
    }

    /**
     * Give every declared parameter a value in the map, taking the report's
     * own default where the dashboard has none.
     *
     * Without this the control and the query disagree the moment a
     * parameterised report is ADDED to a board: substitute() falls back to
     * the declaration's default, so the tile runs with (say) `today-27d`
     * while the header control renders blank -- a filter bar showing
     * nothing over results that are filtered. Seeding is deliberately
     * silent (no reload): it does not CHANGE what any tile ran, it records
     * what it ran with.
     *
     * @returns {boolean} true if anything was seeded.
     */
    function ensureParamDefaults() {
      const seeded = window.SiloReportParams.defaultsFor(parameterDeclarations(), paramValues);
      let changed = false;
      for (const [k, v] of Object.entries(seeded)) {
        if (paramValues[k] === undefined || paramValues[k] === '') { paramValues[k] = v; changed = true; }
      }
      return changed;
    }

    /**
     * Which widgets read a given parameter key, split into the ones a
     * change will actually move and the ones it will not.
     *
     * The filter bar needs both halves: "this control drives 6 of 9 tiles"
     * is the honest statement, and the three that ignore it have to be
     * marked on the tile rather than left looking stale. A section or an
     * answer widget is neither -- it has no query at all -- so it is
     * excluded from both counts rather than being reported as unsupported.
     */
    function participationFor(key) {
      const supported = [];
      const unsupported = [];
      for (const w of widgets) {
        if (w.visual_type === 'section' || w.visual_type === 'answer') continue;
        if (!w.query_sql) continue;
        (tokensOf(w).includes(key) ? supported : unsupported).push(w.id);
      }
      return { supported, unsupported };
    }

    /** Every parameter key a widget's own SQL reads. */
    function widgetParamKeys(id) {
      const w = widgets.find((x) => x.id === id);
      if (!w || !w.query_sql) return [];
      return tokensOf(w);
    }

    /**
     * Apply new slicer values and reload only what they change.
     *
     * Widgets that declare none of the changed keys are left alone: a date
     * slicer on a nine-tile board should not re-run the two tiles that do
     * not take a date.
     */
    function setParamValues(next) {
      const changed = new Set();
      const merged = Object.assign({}, paramValues);
      for (const [k, v] of Object.entries(next || {})) {
        if (String(merged[k] == null ? '' : merged[k]) !== String(v == null ? '' : v)) changed.add(k);
        merged[k] = v;
      }
      paramValues = merged;
      if (!changed.size) return Promise.resolve();
      const affected = widgets.filter((w) => {
        if (!w.query_sql) return false;
        return tokensOf(w).some((k) => changed.has(k));
      });
      return Promise.all(affected.map(loadWidget));
    }

    // ── Data ───────────────────────────────────────────────────────────
    /** offset 0 is the common case and keys the cache exactly as before
        pagination existed, so an unparameterised, single-page dashboard
        costs nothing extra and shares its cache entry the same way it
        always has. Later pages get their own key -- they are a different
        query result, not a variant of the first page. */
    /** A read the database cancelled for taking too long, in any of the
        spellings it reaches the browser in. */
    const RAN_OUT_OF_TIME = /57014|statement timeout|canceling statement/i;

    /** The plain read every tile starts with: one signed-in query, 8 seconds. */
    async function runDirect(sql, offset) {
      const t0 = Date.now();
      try {
        const { data, error } = await sb.rpc('chat_run_readonly_query', { query: sql, p_offset: offset || 0 });
        if (error) return { error: error.message };
        return { rows: Array.isArray(data) ? data : [], ms: Date.now() - t0 };
      } catch (err) {
        return { error: err.message || String(err) };
      }
    }

    /** The last result SILO holds for THIS reader and this exact query, or
        null. One indexed row: no report SQL runs. */
    async function readRemembered(sql, offset) {
      try {
        const { data, error } = await sb.rpc('silo_report_result_get', { p_sql: sql, p_offset: offset || 0 });
        if (error || !data || !data.state || data.state === 'none') return null;
        return data;
      } catch (err) {
        return null;
      }
    }

    /** What a stored entry means for the tile. Its STATE decides, never the
        number of rows: a slow query that honestly returns nothing is an
        answer ("No rows matched"), and an entry the refresh could not run at
        all is a failure the reader should see -- reading either of those as
        "still preparing" leaves the tile saying so for ever. */
    function keptEntry(m) {
      if (!m || !m.state || m.state === 'none') return null;
      if (m.state === 'ok' && Array.isArray(m.rows)) {
        return { rows: m.rows, computedAt: m.computed_at || null, kept: true };
      }
      if (m.state === 'failed' && m.error) {
        // Even the refresh could not finish it. Saying "canceling statement
        // due to statement timeout" over a Retry that cannot help is the
        // state this change exists to remove.
        return RAN_OUT_OF_TIME.test(String(m.error)) ? { tooSlow: true } : { error: m.error };
      }
      return null;   // 'wanted': asked for, not computed yet
    }

    /**
     * One tile's rows.
     *
     * A report whose honest work takes longer than the 8 s every signed-in
     * read is cancelled at cannot be fixed by running it again, so a timeout
     * is not an error state here -- it is the moment to draw what was
     * computed last and let the database recompute it on its own clock
     * (silo_report_cache_tick, 20261214210000). Three outcomes:
     *
     *   rows                   the live read landed
     *   rows + computedAt      it did not; these are the last computed rows
     *   warming                it did not, and there are none yet
     *
     * onInterim is called with kept rows while the live read is still
     * running, so a board that HAS numbers paints them at once instead of
     * holding a skeleton for the full eight seconds.
     */
    async function runQuery(sql, offset, onInterim) {
      const first = offset ? null : held(sql);
      if (first) return { rows: first };
      const kept = readRemembered(sql, offset);
      let live = null;
      kept.then((m) => {
        if (live) return;
        const e = m && keptEntry(m);
        if (!e || !e.rows || !e.rows.length) return;
        if (onInterim) onInterim(Object.assign({}, e, { refreshing: true }));
      }).catch(() => {});

      live = await runDirect(sql, offset);

      if (!live.error) {
        // Keep what is held current for free. The RPC updates an entry that
        // already exists and never creates one, so a report that has always
        // been fast stays out of the refresh list entirely.
        const m = await kept.catch(() => null);
        if (m) {
          sb.rpc('silo_report_result_save', {
            p_sql: sql, p_offset: offset || 0, p_rows: live.rows, p_ms: live.ms || null,
          }).then(() => {}, () => {});
        }
        return { rows: live.rows };
      }
      if (!RAN_OUT_OF_TIME.test(String(live.error))) return { error: live.error };

      // Out of time. Record the query so the refresh picks it up; the same
      // call answers with whatever is already held.
      let m = null;
      try {
        const { data } = await sb.rpc('silo_report_result_note_timeout', {
          p_sql: sql, p_offset: offset || 0, p_error: String(live.error),
        });
        if (data && data.state && data.state !== 'none') m = data;
      } catch (err) { /* what is held is an improvement, never the gate */ }
      if (!m) m = await kept.catch(() => null);

      const e = m && keptEntry(m);
      if (e) return e;
      return { warming: true };
    }

    async function fetchQuery(sql, offset, onInterim) {
      const key = offset ? `${sql}\u0000offset=${offset}` : sql;
      if (dataCache.has(key)) return dataCache.get(key);
      // Five tiles on one report ran the same 15-second query five times
      // over, because the entry was only written after the await. The
      // in-flight promise is shared from the first caller instead.
      if (inflight.has(key)) return inflight.get(key);
      // The MAPS are captured, not the variables: Refresh replaces both, and
      // a read that started before it must not land in the new generation --
      // it would cache pre-refresh rows for the rest of the session and drop
      // the newly started fetch out of the in-flight map.
      const myCache = dataCache;
      const myInflight = inflight;
      const p = runQuery(sql, offset, onInterim).then((entry) => {
        myInflight.delete(key);
        // A tile still being prepared is not an answer to cache: the next
        // poll has to ask again.
        if (!entry.warming) myCache.set(key, entry);
        return entry;
      }, (err) => {
        myInflight.delete(key);
        return { error: err.message || String(err) };
      });
      myInflight.set(key, p);
      return p;
    }

    /**
     * What this widget's columns MEAN. Four layers, most authoritative
     * first: the widget's own override, the source report's saved
     * columns_metadata, the database's column types, then profiling +
     * name heuristics. The renderer resolves it once per draw and hands
     * the adapter a flat map -- the adapter never asks where a semantic
     * came from.
     */
    function semanticsFor(widget, rows) {
      const cfg = widget.visual_config || {};
      return window.SiloFieldSemantics.semanticMap(window.SiloChart.profileColumns(rows), {
        overrides: cfg.field_semantics,
        reportMetadata: metadataOf(widget),
        catalogIndex,
      });
    }

    /* A tile's added columns: what each set's query returned last, read here
       rather than fetched, because drawing is not a place to wait. */
    const addedRows = new Map();
    const stackedRows = new WeakMap();

    async function loadAdded(widget) {
      const sets = Added.setsOf(widget);
      if (!sets.length) return [];
      await Added.load(sb, [widget]);
      return Promise.all(sets.map(async (set) => {
        const read = Added.readOf(widget, set);
        const lost = (why) => ({ ...set, rows: [], problem: `${set.title || 'Added data'} ${why}` });
        if (!read) return lost('is private to someone else or was deleted');
        const r = resolveSql(read);
        if (r.error) return lost(`needs a filter value: ${r.error}`);
        const got = await fetchAll(r.sql);
        return got.rows ? { ...set, rows: got.rows } : lost(got.why);
      }));
    }

    /**
     * A query's pages, up to a fixed number of them.
     *
     * @returns {{rows, all?:boolean, tooMany?:boolean, why?:string}} without
     *   `all`, rows holds what was read before `why` stopped it.
     */
    async function fetchPages(sql) {
      const rows = [];
      for (let page = 0; page < 5; page += 1) {
        const entry = await fetchQuery(sql, page * PAGE_CAP);
        if (entry.warming || entry.tooSlow) return { rows, why: 'is still being worked out' };
        if (entry.error) return { rows, why: `could not be read: ${entry.error}` };
        rows.push(...(entry.rows || []));
        if ((entry.rows || []).length < PAGE_CAP) return { rows, all: true };
      }
      return { rows, tooMany: true, why: 'has too many rows to line up' };
    }

    /** Every page of a query already totalled to a tile's own days or products. */
    async function fetchAll(sql) {
      const got = await fetchPages(sql);
      return got.all ? { rows: got.rows } : { why: got.why };
    }

    /* A number the look sets over a tile. It stays that number's own query,
       read and refreshed with the tile, and is never worked out from the
       tile's rows: those can be cut, filtered or failed when it is not. */
    const overRows = new Map();
    const overOf = (widget) => (look && look.over(widget)) || null;
    async function loadOver(over) {
      const r = resolveSql(over);
      const entry = r.error ? { error: r.error } : await fetchQuery(r.sql, 0);
      return { widget: over, entry };
    }
    function overFor(id) {
      const got = overRows.get(id);
      if (!got) return null;
      const rows = got.entry.rows ? measured(got.widget, got.entry.rows) : null;
      return { widget: got.widget, rows, semantics: rows ? semanticsFor(got.widget, rows) : {} };
    }

    function withAdded(widget, rows) {
      const sets = addedRows.get(widget.id);
      if (!sets || !rows.length || !Added.setsOf(widget).length) return rows;
      const kept = stackedRows.get(rows);
      if (kept && kept.sets === sets) return kept.rows;
      const out = Added.stack(rows, sets);
      stackedRows.set(rows, { sets, rows: out });
      return out;
    }

    /** A tile's rows with its added columns and calculated measures in place. */
    const measuredRows = new WeakMap();
    function measured(widget, plain) {
      const rows = withAdded(widget, overlay ? overlay(widget, plain, metadataOf(widget)) : plain);
      const formulas = window.SiloMetrics.measuresFor(widget);
      if (!rows.length || !Object.keys(formulas).length) return rows;
      const P = window.SiloReportParams;
      const inputs = {};
      for (const d of P.declarationsOf(widget)) inputs[d.key] = P.effectiveValue(d, paramValues);
      const semantics = semanticsFor(widget, rows);
      const key = JSON.stringify([formulas, inputs, semantics]);
      const kept = measuredRows.get(rows);
      if (kept && kept.key === key) return kept.rows;
      const out = window.SiloMetrics.withMeasures(rows, formulas, {
        columns: window.SiloChart.profileColumns(rows), semantics, inputs });
      measuredRows.set(rows, { key, rows: out });
      return out;
    }

    // ── Rendering one tile ─────────────────────────────────────────────
    /** A table's settings with the columns the reader hid or brought in, for
        the screen and the CSV alike. Like the sort, never saved. */
    function shownAs(widget, cfg) {
      const view = tableView.get(widget.id);
      return view && view.columns ? Object.assign({}, cfg, { columns: view.columns }) : cfg;
    }

    const lifted = new WeakMap();
    function renderBody(stored, state) {
      if (!state.loading) {
        const field = stored.visual_type === 'kpi' && (stored.visual_config || {}).y_field;
        hasContent.set(stored.id, !state.rows || stored.visual_type === 'answer' || state.rows.some((r) => !field || (r[field] !== null && r[field] !== undefined)));
        placeSections();
      }
      // An empty table off the board is still drawn, so whoever follows its rows
      // hears that there are none.
      if (absent.has(stored.id) && stored.visual_type !== 'table') return;
      const widget = viewOf(stored);
      const el = tileEl(widget.id);
      if (!el) return;
      // Full screen lifts the body out of its tile; it is still the one to draw in.
      const body = el.querySelector('[data-role="body"]') || lifted.get(el);
      if (!body) return;
      lifted.set(el, body);
      if (look) look.clear(el, body);
      const foot = el.querySelector('[data-role="foot"]');
      disposeChart(widget.id);
      foot.textContent = '';

      // A skeleton rather than the word "Loading": a tile that keeps its
      // shape while it fetches does not make the whole board jump when six
      // of them land at slightly different times.
      if (state.loading) {
        body.innerHTML = `<div class="dw-skeleton" role="status" aria-live="polite">
            <span class="dw-skeleton-bar"></span><span class="dw-skeleton-bar"></span>
            <span class="dw-skeleton-bar"></span><span class="dw-sr-only">Loading…</span>
          </div>`;
        return;
      }

      if (state.notice) {
        body.innerHTML = `<div class="dw-empty dw-empty--warn">${esc(state.notice)}</div>`;
        return;
      }
      // A query too slow for a signed-in read is not an error any more: it
      // is being computed, and the tile says so. There is nothing for a
      // reader to do and nothing to explain, so there is no Retry here --
      // loadWidget polls, and the numbers arrive.
      if (state.tooSlow) {
        body.innerHTML = `<div class="dw-empty dw-empty--warn">
            <strong>Too slow to finish.</strong>
            <span class="dw-empty-hint">This report needs narrowing in Report builder.</span>
          </div>`;
        return;
      }
      if (state.warming) {
        body.innerHTML = `<div class="dw-empty" role="status" aria-live="polite">
            <strong>Preparing\u2026</strong>
            <span class="dw-empty-hint">Numbers in about a minute.</span>
            ${state.waitedOut ? '<button type="button" class="bcn-btn bcn-btn--ghost dw-retry" data-act="retry">Check again</button>' : ''}
          </div>`;
        return;
      }
      if (state.error) {
        // Naming the likely cause matters: a saved report's SQL can stop
        // working because the schema moved under it, and "column does not
        // exist" on its own reads like a bug in the dashboard.
        //
        // Retry is offered because a share of these are a dropped
        // connection, and re-running is exactly what a person does next. It
        // bypasses the cache, so it is a genuine retry rather than a redraw
        // of the failure.
        body.innerHTML = `<div class="dw-empty dw-empty--error">
            <strong>Query failed.</strong> ${esc(state.error)}
            <button type="button" class="bcn-btn bcn-btn--ghost dw-retry" data-act="retry">Retry</button>
          </div>`;
        return;
      }

      const everyRow = measured(widget, state.rows || []);
      const cfg = widget.visual_config || {};
      const rows = placeable(widget, everyRow);

      if (widget.visual_type === 'section') {
        // The widget's own title is the content; the shell already renders
        // it, so the body only carries an optional standfirst.
        body.innerHTML = cfg.note ? `<p class="dw-section-note">${esc(cfg.note)}</p>` : '';
        return;
      }
      if (widget.visual_type === 'answer') {
        // No query, no rows -- the widget's content is the report's saved
        // answer TEXT, not anything queries_run returned. loadWidget() never
        // fetches for this type; it either got here with report_answer set
        // or with a notice already rendered, so this is the only path left.
        body.innerHTML = (basisText(widget) ? '' : '<p class="dw-saved-answer-note">Saved answer — wording does not update with filters or Refresh.</p>')
          + window.SiloChart.answerHtml(widget.report_answer);
        return;
      }
      if (!rows.length) {
        // "0 rows" alone reads as broken. Naming the filters that are
        // narrowing it is the difference between a bug report and a person
        // widening a date range.
        const keys = widget.query_sql ? window.SiloReportParams.tokensIn(widget.query_sql) : [];
        const applied = keys.filter((k) => paramValues[k] !== undefined && paramValues[k] !== '')
          .map((k) => `${k} = ${paramValues[k]}`);
        body.innerHTML = `<div class="dw-empty">
            <strong>No rows matched.</strong>
            <span class="dw-empty-hint">${typeof cfg.empty_message === 'string' && cfg.empty_message.trim()
              ? esc(cfg.empty_message.trim())
              : applied.length
                ? `The query ran fine with ${esc(applied.join(', '))}. Widening a filter is the usual fix.`
                : 'The query ran fine and returned nothing — this report has no data for its own window.'}</span>
          </div>`;
        if (onTable && widget.visual_type === 'table') onTable(widget, rows, body, metadataOf(widget), {});
        return;
      }

      const semantics = semanticsFor(widget, rows);

      if (widget.visual_type === 'table') {
        // The reader's own view of the table -- search text and the column
        // they clicked to sort by. Kept OUT of visual_config on purpose:
        // searching a table is reading, not editing, so it must not mark
        // the dashboard dirty or become everyone's saved position.
        const page = pageState.get(widget.id);
        const view = tableView.get(widget.id) || {};
        const meta = metadataOf(widget);
        const labels = {};
        const imageLinks = {};
        const records = {};
        // A tile whose clicks filter the board keeps its cells for that.
        const opens = !cfg.cross_filter && !cfg.drill_to;
        for (const k of Object.keys(meta)) {
          if (!meta[k] || typeof meta[k] !== 'object') continue;
          if (meta[k].label) labels[k] = meta[k].label;
          if (meta[k].link_column) imageLinks[k] = meta[k].link_column;
          // Where rows open in place, only another board is a link.
          if (opens && meta[k].record && (!options.onTable || meta[k].record === 'dashboard')) records[k] = { kind: meta[k].record, key: meta[k].record_key };
        }
        body.innerHTML = window.SiloChart.tableHtml(rows, shownAs(widget, cfg), semantics, {
          labels,
          imageLinks,
          records,
          search: view.search || '',
          sortCol: view.sortCol || null,
          sortDir: view.sortDir || 'desc',
          totalRows: widget.report_row_estimate || null,
          hasMore: !!(page && page.hasMore),
          numbered: !!onTable,
        });
        if (onTable) onTable(widget, rows, body, meta, semantics);
        const loaded = Added.ownRows(rows).length;
        // Pagination lives here, not in the cap-message block below: a table
        // is the one visual where "more" is just more rows in the same
        // shape, so it is the one visual that can offer to fetch them.
        if (page && page.hasMore) {
          foot.innerHTML = `<div class="dw-loadmore">
              <button type="button" class="bcn-btn bcn-btn--ghost" data-act="loadmore"
                      ${page.loading ? 'disabled' : ''}>${page.loading ? 'Loading…' : `Load next ${PAGE_CAP} rows`}</button>
              <span>${loaded.toLocaleString()} loaded${
                widget.report_row_estimate ? ` of ${Number(widget.report_row_estimate).toLocaleString()}` : ' so far'}</span>
            </div>`;
        } else if (page && page.rows.length > PAGE_CAP) {
          // Pagination ran to completion. Say so once rather than the
          // footer just going quiet after two "loaded so far" updates,
          // which reads as broken -- did it stop, or is that everything?
          foot.textContent = `${loaded.toLocaleString()} rows loaded — that's everything.`;
        }
      } else if (widget.visual_type === 'matrix') {
        body.innerHTML = window.SiloChart.matrixHtml(rows, cfg, semantics);
      } else if (widget.visual_type === 'kpi') {
        const meta = metadataOf(widget);
        const blankReasons = {};
        const labels = {};
        for (const k of Object.keys(meta)) {
          if (meta[k] && meta[k].blank_reason) blankReasons[k] = meta[k].blank_reason;
          if (meta[k] && meta[k].label) labels[k] = meta[k].label;
        }
        body.innerHTML = window.SiloChart.kpiHtml(rows, Object.assign({}, cfg, { blank_reasons: blankReasons, labels }), semantics);
      } else if (widget.visual_type === 'heatmap') {
        const grid2d = window.SiloChart.grid2dOf(rows, cfg, semantics);
        if (!grid2d) {
          body.innerHTML = `<div class="dw-empty">A heatmap needs two dimensions and a measure. ${editable ? 'Open the type badge to pick them.' : ''}</div>`;
          return;
        }
        body.innerHTML = '<div class="dw-chart" data-role="chart"></div>';
        const host = body.querySelector('[data-role="chart"]');
        const chart = echarts.init(host, null, { renderer: 'canvas' });
        chart.setOption(window.SiloChart.heatmapOption(grid2d, window.SiloChart.theme(), grid2d.semantic), true);
        charts.set(widget.id, chart);
        const missing = grid2d.rows.length * grid2d.cols.length - grid2d.data.length;
        foot.textContent = `${grid2d.rows.length} × ${grid2d.cols.length}`
          + (missing > 0 ? ` · ${missing} pair${missing === 1 ? '' : 's'} had no row — drawn as gaps, not zeros` : '');
      } else {
        // A result carrying jsonb columns cannot be charted at all -- there
        // is no axis in a nested object. Ask SILO produces this shape often
        // (json_agg / row_to_json reads well in prose), so say what is wrong
        // and where to fix it rather than drawing an empty chart.
        const prof = window.SiloChart.profileColumns(rows);
        const jsonCols = prof.filter((c) => c.type === 'json').map((c) => c.name);
        if (jsonCols.length) {
          body.innerHTML = `<div class="dw-empty dw-empty--warn">
              <strong>This report returns nested JSON, not rows.</strong>
              ${esc(jsonCols.join(', '))} ${jsonCols.length === 1 ? 'is an object' : 'are objects'}, so there is
              nothing for an axis to plot. Switch to Table to read it, or rebuild it as flat columns
              ${editable ? '<a href="/v3/report-builder.html">in the report builder</a>' : 'in the report builder'}.
            </div>`;
          return;
        }
        // Refuse before drawing, and say what is missing. A waterfall over
        // percentages or a combo with one measure produces a chart that
        // renders and lies; "needs two numeric columns" is a better tile.
        const valid = window.SiloChart.validateVisual(widget.visual_type, rows, cfg, semantics);
        if (!valid.ok) {
          body.innerHTML = `<div class="dw-empty dw-empty--warn">
              <strong>A ${esc(widget.visual_type)} ${esc(valid.reason)}.</strong>
              ${editable ? '<span class="dw-empty-hint">Pick a different visual from the type badge, or change the report.</span>' : ''}
            </div>`;
          return;
        }
        const { cfg: drawCfg, shaped } = window.SiloChart.shapeFor(widget.visual_type, rows, cfg, semantics);
        if (!shaped) {
          body.innerHTML = `<div class="dw-empty">This visual needs a dimension and a measure. ${editable ? 'Open the type badge to pick them.' : ''}</div>`;
          return;
        }
        drawCfg.fieldLabels = metadataOf(widget);
        const split = window.SiloChart.splitPanels(widget.visual_type, rows, drawCfg, semantics);
        if (split) {
          renderSplit(widget, body, split);
        } else if (dressed(widget.id) && look.draw({ widget, rows, shaped, el, body, semantics, over: overFor(widget.id), press: asksAbout(widget) ? (value) => press(widget, { field: shaped.xField, value }) : null })) {
          // The canvas drew it.
        } else {
          body.innerHTML = window.SiloChart.keyHtml(widget.visual_type, shaped, drawCfg)
            + '<div class="dw-chart" data-role="chart"></div>';
          body.classList.toggle('has-key', !!body.querySelector('.dw-key'));
          const host = body.querySelector('[data-role="chart"]');
          const chart = echarts.init(host, null, { renderer: 'canvas' });
          // Shorter, human-facing labels only. Series IDs, units, data,
          // drill dimensions and the stored visual_config remain untouched.
          const chartCfg = readerPresentation
            ? Object.assign({}, drawCfg, { readerSeriesLabels: metadataOf(widget) })
            : drawCfg;
          // Which names fit in a treemap, and how big a bubble may be, depend
          // on the tile's own size, and so does how many bars beside their names
          // can be named. Those are drawn again on a resize.
          const build = () => {
            const made = window.SiloChart.optionFor(widget.visual_type, shaped,
              Object.assign({}, chartCfg, { hostWidth: host.clientWidth, hostHeight: host.clientHeight }));
            return dressed(widget.id) ? look.option(widget, shaped, made, { w: host.clientWidth, h: host.clientHeight }) : made;
          };
          let option = build();
          if (dressed(widget.id)) {
            // What stands over the chart takes room from it.
            look.head({ widget, rows, shaped, option, el, body, semantics, over: overFor(widget.id) });
            chart.resize();
            option = build();
          }
          const sized = !!option.siloSized || ['treemap', 'bubble'].includes(widget.visual_type)
            || (widget.visual_type === 'bar' && !!option.yAxis && option.yAxis.type === 'category');
          chart.setOption(option, true);
          // Click-to-filter and drill-through both start here: a click on a
          // point hands the page the dimension VALUE it was drawn from. The
          // page decides what that means -- neither is a chart concern.
          chart.on('click', (p) => {
            // pointForClick undoes the horizontal chart's reversal, which the
            // raw dataIndex does not: on a ranked bar the drawn index 0 is the
            // LAST of shaped.points. It returns null where the click was not
            // on a row of the result (a donut's "Other" slice), and the page
            // is told nothing rather than filtered by a row that is not there.
            const value = window.SiloChart.pointForClick(shaped, option, p);
            // Open full size it is being built, not read.
            if (value === null || value === undefined || hosts.has(widget.id)) return;
            press(widget, { field: shaped.xField, value });
          });
          // A line draws a mark only on its last day, so the day nearest the
          // press is the one pressed.
          if (asksAbout(widget) && widget.visual_type === 'line' && option.xAxis && option.xAxis.type === 'category' && !option.siloPointOrder) {
            chart.getZr().on('click', (e) => {
              if (e.target || hosts.has(widget.id) || !chart.containPixel('grid', [e.offsetX, e.offsetY])) return;
              const point = shaped.points[Math.round(chart.convertFromPixel({ xAxisIndex: 0 }, e.offsetX))];
              if (point && point.label !== null && point.label !== undefined) press(widget, { field: shaped.xField, value: point.label });
            });
          }
          charts.set(widget.id, sized ? {
            // Drawn again at once: replaying the bars growing would put a
            // half-grown chart on paper when printing resizes the page.
            resize: () => { chart.resize(); chart.setOption({ ...build(), animation: false }, true); },
            dispose: () => chart.dispose(),
          } : chart);
        }
        // Say what the chart is actually showing. Grouping is invisible
        // otherwise: "top 10 of 46" reads very differently once you know
        // those 46 were rolled up from 1,204 rows.
        const parts = [];
        if (shaped.truncated) parts.push(`Top ${shaped.points.length} of ${shaped.totalRows}${shaped.rankedByTotal ? ' by total' : ''}`);
        // A measure is worked out from totals, not summed from rows.
        if (shaped.aggregatedFrom && !window.SiloMetrics.isMeasure(rows, shaped.yField)) {
          parts.push(`${shaped.aggregate} of ${window.SiloChart.columnLabel(shaped.yField, metadataOf(widget))} over ${shaped.aggregatedFrom.toLocaleString()} rows`);
        }
        // A ratio that had to be averaged rather than pooled says so. A
        // mis-weighted number that does not admit it is mis-weighted is the
        // thing the metric layer exists to prevent.
        if (shaped.ratioNote) parts.push(shaped.ratioNote);
        if (shaped.notDrawn) parts.push(`${shaped.notDrawn} not drawn: ${widget.visual_type === 'treemap' ? 'zero or below' : 'no value'}`);
        if (split && split.count > split.panels.length) parts.push(`${split.panels.length} of ${split.count} charts`);
        foot.textContent = parts.join(' · ');
      }

      // PAGE_CAP is the query runner's hard cap per page. A chart cannot
      // page (see the file header), so it still just says so; a table gets
      // the Load more control above instead of this note.
      if (widget.visual_type !== 'table' && (state.rows || []).length >= PAGE_CAP) {
        foot.textContent = (foot.textContent ? foot.textContent + ' · ' : '')
          + `Source query hit the ${PAGE_CAP}-row cap — aggregate in the report itself for a complete picture.`;
      }
      // A chart missing the column someone added has to say which and why.
      const missing = (addedRows.get(widget.id) || []).map((s) => s.problem).filter(Boolean);
      if (missing.length) foot.insertAdjacentHTML('beforeend', `<div class="dw-foot-warn">${esc(missing.join(' · '))}</div>`);

      // Rows that were computed earlier say when, on whatever visual drew
      // them. A number with no age is the thing a cache must never be.
      if (state.computedAt) {
        const when = new Date(state.computedAt);
        const stamp = isNaN(when.getTime()) ? null
          : when.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        if (stamp) {
          const note = `Computed ${stamp}${state.refreshing ? ' \u00b7 refreshing' : ''}`;
          // A table's footer may already hold the Load more control, which
          // textContent would delete.
          if (foot.firstElementChild) foot.insertAdjacentHTML('beforeend', `<div>${esc(note)}</div>`);
          else foot.textContent = note + (foot.textContent ? ` \u00b7 ${foot.textContent}` : '');
        }
      }
      if (dressed(widget.id)) {
        const page = pageState.get(widget.id);
        look.drawn({ widget, rows, el, body, semantics, hasMore: !!(page && page.hasMore), over: overFor(widget.id) });
      }
      if (resizeObserver) resizeObserver.observe(body);
    }

    async function loadWidget(widget) {
      // A section is a heading, not a query. It short-circuits before every
      // report check below -- otherwise the "no saved report attached"
      // notice would fire on a tile that correctly has none.
      if (widget.visual_type === 'section') { renderBody(widget, { rows: [] }); return 'static'; }
      if (widget.own) return 'static';
      // An answer widget needs report_answer, never query_sql -- it has to
      // short-circuit before the query_sql check below, which would
      // otherwise fire "no stored SQL to run" on a widget that was never
      // supposed to run one.
      if (widget.visual_type === 'answer') {
        if (!widget.report_id) {
          renderBody(widget, { notice: 'No saved report attached to this widget.' });
          return 'static';
        }
        if (!widget.report_answer) {
          // Same ambiguity as the query_sql check below: dashboard_widgets_v
          // is security_invoker, so a private report belonging to someone
          // else yields null here too -- and a manual/system report never
          // had answer text to begin with. Both read identically from here.
          renderBody(widget, {
            notice: widget.report_title
              ? `"${widget.report_title}" has no saved answer text — it may be private to someone else, or it was built as a manual/system report rather than asked in chat.`
              : 'The source report was deleted, or it is private to someone else.',
          });
          return 'static';
        }
        renderBody(widget, { rows: [] });
        return 'static';
      }
      if (!widget.report_id) {
        renderBody(widget, { notice: 'No saved report attached to this widget.' });
        return 'failed';
      }
      if (!widget.query_sql) {
        // dashboard_widgets_v is security_invoker, so a private report
        // belonging to someone else comes back with a null query_sql
        // rather than leaking its SQL. Both causes look identical from
        // here, so the message names both instead of guessing.
        renderBody(widget, {
          notice: widget.report_query_count === 0 && widget.report_title
            ? `"${widget.report_title}" has no stored SQL to run.`
            : 'The source report was deleted, or it is private to someone else.',
        });
        return 'failed';
      }
      // Substitution failures are AUTHORING errors -- an undeclared token, a
      // value that is not a date -- so they are reported on the tile rather
      // than sent to Postgres to come back as a syntax error nobody can act
      // on. Nothing runs until the SQL is fully resolved.
      const resolved = resolveSql(widget);
      if (resolved.error) {
        renderBody(widget, { notice: resolved.error });
        return 'failed';
      }
      // Dropped BEFORE anything is drawn: an interim draw of rows computed
      // earlier would otherwise offer "Load next 1000 rows" from the
      // previous query, which fetches at an offset into a different result.
      pageState.delete(widget.id);
      renderBody(widget, { loading: true });
      // Rows computed earlier are drawn the moment they arrive, without
      // waiting out the live read behind them -- but still behind the column
      // catalogue, or the first paint uses name heuristics for semantics and
      // currency columns flip to formatted a moment later.
      let settled = false;
      const over = overOf(widget);
      const interim = (state) => {
        // A tile with added columns waits for them: drawn early it would show
        // the chart without the thing it was built to compare.
        if (Added.setsOf(widget).length && !addedRows.has(widget.id)) return;
        if (over && !overRows.has(widget.id)) return;
        catalogIndexPromise.then(() => { if (!settled) renderBody(widget, state); }, () => {});
      };
      const [entry, , added, number] = await Promise.all([fetchQuery(resolved.sql, 0, interim), catalogIndexPromise, loadAdded(widget), over ? loadOver(over) : null]);
      settled = true;
      if (number) overRows.set(widget.id, number); else overRows.delete(widget.id);
      if (added.length) addedRows.set(widget.id, added); else addedRows.delete(widget.id);
      // Every fresh load starts pagination over at page 1 -- a stale
      // "load more" from a previous slicer value or refresh would otherwise
      // point at an offset that no longer matches this query.
      if (entry.error) {
        pageState.delete(widget.id);
      } else {
        // A search typed against last week's rows must not survive into a
        // different query's results -- it would silently hide rows the new
        // filter legitimately returned.
        tableView.delete(widget.id);
        workedOut.set(widget.id, entry.computedAt || null);
        pageState.set(widget.id, {
          sql: resolved.sql, rows: entry.rows || [], hasMore: (entry.rows || []).length >= PAGE_CAP, loading: false,
        });
      }
      renderBody(widget, entry);
      // The tile's own rows failed or are empty: its number still stands.
      if (number && dressed(widget.id)) {
        const el = tileEl(widget.id), body = el && lifted.get(el);
        if (body) look.keepOver({ widget, el, body, over: overFor(widget.id) });
      }
      onDrawn(widget.id);
      // Nothing to show yet: the refresh job computes it within the minute,
      // so the tile waits for it rather than making the reader press Retry
      // on something a retry cannot fix.
      if (entry.warming) {
        // Once the poll budget is spent the tile stops asking on its own and
        // offers the press instead, rather than polling an open board for ever.
        if (!scheduleWarmPoll(widget)) renderBody(widget, { warming: true, waitedOut: true });
        return 'warming';
      }
      clearWarmPoll(widget.id);
      return entry.error ? 'failed' : 'loaded';
    }

    /** How long a tile keeps waiting for its first computed result: the
        refresh runs every minute, so a few minutes covers a queue of them
        without polling forever at a board nobody is watching. */
    // Twelve seconds unless a test shortens it -- a suite proving that the
    // poll re-reads the store and never re-runs the query would otherwise
    // have to wait twelve real seconds per poll. Nothing in the app sets it.
    const WARM_POLL_MS = (typeof global.__WARM_POLL_MS__ === 'number' && global.__WARM_POLL_MS__ > 0)
      ? global.__WARM_POLL_MS__ : 12000;
    const WARM_POLL_TRIES = 15;

    function clearWarmPoll(id) {
      const t = warmTimers.get(id);
      if (t) { if (t.timer) clearTimeout(t.timer); warmTimers.delete(id); }
    }

    function scheduleWarmPoll(widget) {
      const prev = warmTimers.get(widget.id);
      const tries = (prev ? prev.tries : 0) + 1;
      clearWarmPoll(widget.id);
      if (tries > WARM_POLL_TRIES || typeof setTimeout !== 'function') return false;
      const timer = setTimeout(async () => {
        // The count stays: clearing it here would restart the budget on
        // every poll and leave a board polling an unanswerable query for as
        // long as it was left open.
        warmTimers.set(widget.id, { timer: null, tries });
        const w = widgets.find((x) => x.id === widget.id);
        const r = w && resolveSql(w);
        if (!w || !r || !r.sql) return;
        // ONLY the store. Re-running the live query here would re-run a
        // query known to be cancelled at 8 s every twelve seconds, and each
        // of those re-records the timeout -- which resets the refresh's own
        // give-up count and keeps a broken report in the queue for as long
        // as the board is open.
        const m = await readRemembered(r.sql, 0);
        const entry = m && keptEntry(m);
        if (!entry) {
          if (!scheduleWarmPoll(w)) renderBody(w, { warming: true, waitedOut: true });
          return;
        }
        clearWarmPoll(w.id);
        dataCache.set(r.sql, entry);
        loadWidget(w);
      }, WARM_POLL_MS);
      warmTimers.set(widget.id, { timer, tries });
      return true;
    }

    /**
     * Fetch the next page for a TABLE widget already showing a full page,
     * and append it. Table-only: see the file header for why charts do not
     * get this. Appends rather than re-rendering from scratch so a reader
     * mid-scroll does not lose their place.
     */
    async function loadMoreWidget(id) {
      const widget = widgets.find((w) => w.id === id);
      const page = pageState.get(id);
      if (!widget || !page || !page.hasMore || page.loading) return;
      page.loading = true;
      renderBody(widget, { rows: page.rows });
      const entry = await fetchQuery(page.sql, page.rows.length);
      page.loading = false;
      // A page that ran out of time is not "that was everything": dropping
      // the button there would show a part of the table as the whole of it.
      if (entry.error || entry.warming || !Array.isArray(entry.rows)) {
        // Keep what is already shown; the button just goes back to its
        // normal state so the reader can retry rather than losing the page.
        renderBody(widget, { rows: page.rows });
        return;
      }
      const newRows = entry.rows || [];
      page.rows = page.rows.concat(newRows);
      page.hasMore = newRows.length >= PAGE_CAP;
      renderBody(widget, { rows: page.rows });
    }

    /** Small charts side by side. One entry in `charts`, however many panels. */
    function renderSplit(widget, body, split) {
      body.innerHTML = `<div class="dw-split">${split.panels.map((p) => `
          <div class="dw-split-panel">
            <div class="dw-split-title" title="${esc(p.title)}">${esc(p.title)}</div>
            <div class="dw-split-peak">${p.peak === null ? '' : `peak ${esc(window.SiloChart.compact(p.peak, p.semantic))}`}</div>
            <div class="dw-split-chart" data-role="panel"></div>
          </div>`).join('')}</div>`;
      const drawn = Array.from(body.querySelectorAll('[data-role="panel"]')).map((host, i) => {
        const chart = echarts.init(host, null, { renderer: 'canvas' });
        chart.setOption(window.SiloChart.panelOption(widget.visual_type, split.panels[i]), true);
        chart.on('click', (p) => {
          const point = split.shaped.points[p.dataIndex];
          if (point && point.label !== null && point.label !== undefined) {
            press(widget, { field: split.shaped.xField, value: point.label, ...split.panels[i].of });
          }
        });
        return chart;
      });
      charts.set(widget.id, {
        resize: () => drawn.forEach((c) => c.resize()),
        dispose: () => drawn.forEach((c) => c.dispose()),
      });
    }

    // ── Public surface ─────────────────────────────────────────────────
    /**
     * Minimum tile height, in grid rows.
     *
     * A section is a one-row heading; every other visual needs room to draw.
     * This was a flat gs-min-h of 2 for everything, which silently broke
     * every section on a board: GridStack cannot honour a height below the
     * minimum, so an h=1 section was resized to 2 and the resulting
     * collisions reflowed it -- on the Logistics board two of the three
     * headings ended up stacked at the very bottom, under the last tile.
     */
    const minHeightFor = (w) => (w && w.visual_type === 'section' ? 1 : (SIZE[w.visual_type] || SIZE._default).minH);

    /**
     * Per-visual size constraints, and the size a fresh tile is given.
     *
     * These are not aesthetics. A donut in a 2x2 box is a ring of unreadable
     * labels; a matrix in one that narrow paints its row labels over the
     * first data column (the trap dashboard.css already documents); a KPI
     * dragged to 6x5 reads as a chart that failed to draw. The minimums are
     * the smallest box in which each visual is still honest, and GridStack
     * enforces them on drag as well as on load.
     */
    const SIZE = {
      _default: { minW: 2, minH: 2, w: 6, h: 4 },
      kpi: { minW: 2, minH: 2, w: 3, h: 2 },
      section: { minW: 3, minH: 1, w: 12, h: 1 },
      own: { minW: 3, minH: 2, w: 12, h: 4 },
      donut: { minW: 3, minH: 3, w: 4, h: 4 },
      table: { minW: 3, minH: 3, w: 6, h: 4 },
      matrix: { minW: 4, minH: 3, w: 8, h: 5 },
      heatmap: { minW: 4, minH: 3, w: 8, h: 5 },
      waterfall: { minW: 4, minH: 3, w: 8, h: 4 },
      combo: { minW: 4, minH: 3, w: 8, h: 4 },
      answer: { minW: 3, minH: 3, w: 6, h: 5 },
      bubble: { minW: 4, minH: 3, w: 8, h: 5 },
      treemap: { minW: 3, minH: 3, w: 6, h: 5 },
      range: { minW: 3, minH: 3, w: 6, h: 4 },
    };
    const sizeFor = (type) => SIZE[type] || SIZE._default;
    const minWidthFor = (w) => sizeFor(w && w.visual_type).minW;

    // ── Sections with nothing behind them ──────────────────────────────
    /**
     * A section marked `hide_empty` is on the board only while one of its
     * tiles has something to show, so a source nobody connected takes no
     * room. Judged on the rows and not on a connection list, which most
     * people may not read. A tile that failed or is still being computed
     * counts as something to show: hiding a fault would hide the fault.
     */
    function placeSections() {
      if (!grid || editable) return;
      const shown = [];
      for (const s of widgets) {
        if (s.visual_type !== 'section' || !(s.visual_config || {}).hide_empty || collapsed.has(s.id)) continue;
        const members = sectionMembers(s.id);
        const show = members.some((m) => hasContent.get(m.id)
          || (tileEl(m.id) && tileEl(m.id).querySelector('.tc-row-detail'))); // a record open in the table
        if (show === !absent.has(s.id)) continue;
        // Loading the next filter's rows: leave it as it is until they are in.
        if (!show && !members.every((m) => hasContent.has(m.id))) continue;
        for (const w of [s, ...members]) setPresent(w, show);
        if (show) shown.push(...members);
        settleLayout();
      }
      for (const w of shown) rerenderWidget(w.id);
    }

    function setPresent(w, on) {
      const item = gridItem(w.id);
      if (!item || on === !absent.has(w.id)) return;
      if (on) {
        absent.delete(w.id);
        item.hidden = false;
        grid.makeWidget(item);
      } else {
        absent.add(w.id);
        disposeChart(w.id);
        grid.removeWidget(item, false);
        item.hidden = true;
      }
    }

    /** Every tile on the board back at its own place, gaps closed. */
    function settleLayout() {
      const here = inReadingOrder().filter((w) => !absent.has(w.id));
      if (grid.getColumn() !== 12) { stackForNarrowScreen(here); return; }
      grid.batchUpdate();
      // Moving one tile can push another that was already home, so go round
      // again until all of them are. Gaps close at commit, not before.
      for (let pass = 0, moved = true; moved && pass < 5; pass += 1) {
        moved = false;
        for (const w of here) {
          const item = gridItem(w.id);
          const node = item && item.gridstackNode;
          const { x, y, w: wide, h } = w.layout || {};
          if (!node || (node.x === x && node.y === y && node.w === wide && node.h === h)) continue;
          grid.update(item, { x, y, w: wide, h });
          moved = true;
        }
      }
      grid.commit();
    }

    function inReadingOrder() {
      return widgets.slice().sort((a, b) => {
        const la = a.layout || {}; const lb = b.layout || {};
        return (la.y ?? 0) - (lb.y ?? 0) || (la.x ?? 0) - (lb.x ?? 0)
          || (a.sort_order || 0) - (b.sort_order || 0);
      });
    }

    function setWidgets(next) {
      if (!grid) initGrid();
      for (const id of Array.from(charts.keys())) disposeChart(id);
      if (resizeObserver) resizeObserver.disconnect();
      grid.removeAll();
      widgets = (next || []).slice().sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
      markArranged();

      /* DOM order is READING order -- top to bottom, then left to right --
         not sort_order. On the desktop it makes no difference: every item
         carries an explicit gs-x/gs-y. It decides two other things:
         GridStack's single-column collapse (layout:'list' above follows the
         DOM), and tab order, which should walk a board the way a person
         reads it. sort_order only tracks the order tiles were ADDED and
         drifts from the arrangement the moment anything is dragged. */
      const ordered = inReadingOrder();

      for (const w of ordered) {
        const lay = w.layout || {};
        const el = document.createElement('div');
        el.className = 'grid-stack-item';
        el.dataset.readerKind = w.visual_type;
        el.setAttribute('gs-id', w.id);
        el.setAttribute('gs-x', String(lay.x ?? 0));
        el.setAttribute('gs-y', String(lay.y ?? 0));
        el.setAttribute('gs-w', String(lay.w ?? 6));
        el.setAttribute('gs-h', String(lay.h ?? 4));
        el.setAttribute('gs-min-w', String(minWidthFor(w)));
        el.setAttribute('gs-min-h', String(minHeightFor(w)));
        el.innerHTML = `<div class="grid-stack-item-content">${tileShell(w, editable)}</div>`;
        gridEl.appendChild(el);
        grid.makeWidget(el);
      }
      collapsed.clear();
      preCollapseLayout = null;
      absent.clear();
      hasContent.clear();
      markFives();
      stackForNarrowScreen(ordered);
      if (!editable) {
        // Off the board until something arrives, so a source nobody connected
        // does not flash up and vanish.
        for (const s of widgets) {
          if (s.visual_type !== 'section' || !(s.visual_config || {}).hide_empty) continue;
          for (const w of [s, ...sectionMembers(s.id)]) setPresent(w, false);
        }
        if (absent.size) settleLayout();
      }
      return Promise.all(widgets.map(loadWidget));
    }

    /**
     * Put a collapsed (single-column) grid into reading order.
     *
     * GridStack's own breakpoint collapse cannot help here: it runs at init,
     * BEFORE any widget exists, so `columnChanged` returns early with no
     * nodes and `columnOpts.layout` never applies. Each tile is then simply
     * ADDED at its 12-column y, and every collision pushes the tile already
     * there downward -- which inverts the board. Measured on a real one:
     * a section, two KPIs and a chart on the same row came out section,
     * chart, KPI-2, KPI-1, so the phone read the row backwards.
     *
     * Placing them explicitly is safe because `layout()` refuses to
     * serialise a collapsed grid: this can move tiles on a phone and can
     * never write that arrangement back over the 12-column one.
     */
    function stackForNarrowScreen(ordered) {
      if (!grid || grid.getColumn() === 12) return;
      grid.batchUpdate();
      let y = 0;
      for (const w of ordered) {
        const item = gridItem(w.id);
        if (!item) continue;
        const h = Math.max((w.layout || {}).h ?? 4, minHeightFor(w));
        grid.update(item, { x: 0, y, w: 1, h });
        y += h;
      }
      grid.commit();
    }

    function addWidget(w) {
      widgets.push(w);
      const lay = w.layout || {};
      const el = document.createElement('div');
      el.className = 'grid-stack-item';
      el.dataset.readerKind = w.visual_type;
      el.setAttribute('gs-id', w.id);
      el.setAttribute('gs-w', String(lay.w ?? 6));
      el.setAttribute('gs-h', String(lay.h ?? 4));
      el.setAttribute('gs-min-w', '2');
      el.setAttribute('gs-min-h', String(minHeightFor(w)));
      if (lay.x !== undefined) el.setAttribute('gs-x', String(lay.x));
      if (lay.y !== undefined) el.setAttribute('gs-y', String(lay.y));
      el.innerHTML = `<div class="grid-stack-item-content">${tileShell(w, editable)}</div>`;
      gridEl.appendChild(el);
      grid.makeWidget(el);
      return loadWidget(w);
    }

    function removeWidget(id) {
      clearWarmPoll(id);
      disposeChart(id);
      pageState.delete(id);
      addedRows.delete(id);
      unmountTile(id);
      const item = gridItem(id);
      if (item) grid.removeWidget(item, true);
      widgets = widgets.filter((w) => w.id !== id);
    }

    /**
     * Push a widget's per-visual size constraints onto its grid item.
     *
     * Has to run on every visual-type change, not only at creation: the
     * minimums are a property of the VISUAL, and a tile added as a table
     * (min 3 rows) then switched to a KPI stayed unable to shrink below 3 --
     * GridStack silently grew every 2-row KPI back, which is the same
     * class of bug as save() omitting h.
     */
    function applyConstraints(w) {
      const item = gridItem(w.id);
      if (!item || !grid) return;
      const minW = minWidthFor(w);
      const minH = minHeightFor(w);
      item.setAttribute('gs-min-w', String(minW));
      item.setAttribute('gs-min-h', String(minH));
      // Current geometry is passed back explicitly. grid.update() treats an
      // omitted w/h as "unset it", not "leave it alone", so updating only
      // the minimums wiped every tile's size -- layout() then read null and
      // fell through to the 6x4 default on the next save.
      const n = item.gridstackNode || {};
      grid.update(item, {
        minW, minH,
        x: n.x, y: n.y,
        w: Math.max(n.w == null ? minW : n.w, minW),
        h: Math.max(n.h == null ? minH : n.h, minH),
      });
    }

    /** Re-draw one widget from cache after its visual_config changed. */
    function rerenderWidget(id) {
      const w = widgets.find((x) => x.id === id);
      if (!w) return Promise.resolve();
      applyConstraints(w);
      const item = gridItem(id);
      const el = tileEl(id);
      if (item) item.dataset.readerKind = w.visual_type;
      if (el) {
        const title = el.querySelector('.dw-title, .dw-section-title');
        if (title) title.textContent = w.title || w.report_title || 'Untitled';
        const badge = el.querySelector('.dw-type-badge');
        if (badge) badge.innerHTML = editable
          ? `${esc(w.visual_type)}<span class="dw-caret" aria-hidden="true">▾</span>`
          : esc(w.visual_type);
      }
      return loadWidget(w);
    }

    /** When the rows on screen were worked out, where that was earlier. */
    const asOf = (id) => workedOut.get(id) || null;

    /** Its next read asks the database, every page of it. */
    function forget(sql) {
      for (const m of [dataCache, inflight]) for (const k of Array.from(m.keys())) if (k === sql || k.startsWith(`${sql}\u0000`)) m.delete(k);
    }

    /** A tile's rows read again now and not drawn, as many pages as it had:
        { rows, sql, asOf } (asOf where the database only had an earlier answer to
        give), or { error }, or null for a tile that is not here. */
    async function readAgain(id) {
      const stored = widgets.find((x) => x.id === id);
      const w = stored && stored.query_sql ? viewOf(stored) : null, r = w && resolveSql(w);
      if (!w) return null;
      if (r.error) return { error: r.error };
      const had = pageState.get(id), pages = Math.max(1, Math.ceil(((had && had.rows.length) || 0) / PAGE_CAP)), rows = [];
      let asOf = null;
      forget(r.sql);
      for (let page = 0; page < pages; page += 1) {
        const got = await fetchQuery(r.sql, page * PAGE_CAP);
        if (got.error || !got.rows) return { error: got.error || 'It could not be read just now.' };
        rows.push(...got.rows);
        if (got.computedAt) asOf = got.computedAt;
        if (got.rows.length < PAGE_CAP) break;
      }
      return { rows: measured(w, rows), sql: r.sql, asOf };
    }

    /** Re-run one widget's query against live data, bypassing the cache. */
    function refreshWidget(id) {
      const w = widgets.find((x) => x.id === id);
      if (!w) return Promise.resolve();
      if (w.query_sql) {
        // Evict the key this widget will actually look up, which is the
        // RESOLVED sql -- deleting the stored sql would leave the resolved
        // entry cached and make "refresh" a no-op on any parameterised tile.
        const r = resolveSql(w);
        if (r.sql) forget(r.sql);
        const over = overOf(w), o = over && resolveSql(over);
        if (o && o.sql) forget(o.sql);
        for (const read of Added.reads([w]).slice(1)) { const a = resolveSql(read); if (a.sql) forget(a.sql); }
      }
      clearWarmPoll(id);
      return loadWidget(w);
    }

    /** Re-run every distinct query against live data. */
    async function refresh() {
      dataCache = new Map();
      inflight = new Map();
      hasContent.clear();
      // A tile's query error is rendered in place, not thrown. Count those
      // outcomes too so a resolved refresh is not mistaken for a clean run.
      const results = await Promise.allSettled(widgets.map(loadWidget));
      return {
        loaded: results.filter((r) => r.status === 'fulfilled' && r.value === 'loaded').length,
        failed: results.filter((r) => r.status === 'rejected' || r.value === 'failed').length,
        // Neither loaded nor failed: being computed, and the tile says so.
        // Counted so "no data queries to run" cannot be the answer to a
        // board that just ran several.
        warming: results.filter((r) => r.status === 'fulfilled' && r.value === 'warming').length,
      };
    }

    /**
     * Current grid geometry, keyed by widget id.
     *
     * Read from each item's live gridstackNode rather than grid.save():
     * save() OMITS a property that matches the item's min/default, so a
     * tile at h=2 with gs-min-h=2 comes back as {x,y,w} with no h at all.
     * That silently broke reload-identically -- the missing h fell through
     * to the renderer's `lay.h ?? 4` default, so every KPI shrunk to 3x2
     * came back 3x4 on the next load. The gs-* attributes are the
     * fallback, and they were correct throughout.
     */
    function layout() {
      const out = new Map();
      if (!grid) return out;
      // Never serialise a COLLAPSED grid. Below the breakpoint every tile is
      // 1 column wide; saving that would overwrite the real 12-column
      // layout with the phone's, for everyone. Hand back what the widgets
      // already carry instead, so a save from a narrow screen is a no-op
      // for geometry rather than a silent reflow.
      if (grid.getColumn() !== 12) {
        for (const w of widgets) if (w.layout) out.set(String(w.id), w.layout);
        return out;
      }
      const num = (node, key, attr, dflt) => {
        if (node && node[key] != null) return node[key];
        const v = Number(attr);
        return Number.isFinite(v) ? v : dflt;
      };
      for (const el of gridEl.querySelectorAll('.grid-stack-item')) {
        const id = el.getAttribute('gs-id');
        if (!id) continue;
        const n = el.gridstackNode;
        out.set(String(id), {
          x: num(n, 'x', el.getAttribute('gs-x'), 0),
          y: num(n, 'y', el.getAttribute('gs-y'), 0),
          w: num(n, 'w', el.getAttribute('gs-w'), 6),
          h: num(n, 'h', el.getAttribute('gs-h'), 4),
        });
      }
      return out;
    }

    function getWidgets() { return widgets; }

    // ── Arrangement ────────────────────────────────────────────────────
    /**
     * null for a board nobody has arranged: reading it re-flows the tiles
     * into halves and full rows. Once arranged ('lead', 'grid', 'story' or
     * 'custom') it reads at the sizes it was given. Kept on each tile's
     * visual_config, which copying a board already carries across.
     */
    function arrangement() {
      const w = widgets.find((x) => (x.visual_config || {}).arranged);
      return w ? w.visual_config.arranged : null;
    }

    function setArrangement(kind) {
      for (const w of widgets) {
        const cfg = Object.assign({}, w.visual_config || {});
        if (kind) cfg.arranged = kind; else delete cfg.arranged;
        w.visual_config = cfg;
      }
      markArranged();
      onArrangementChange(kind || null);
    }

    /**
     * Five headline numbers read as five equal ones, which twelve columns
     * cannot say. The saved widths stay as they are; reading gives each a
     * fifth of the row.
     */
    function markFives() {
      const rows = new Map();
      for (const w of widgets) {
        if (w.visual_type !== 'kpi') continue;
        const y = (w.layout || {}).y ?? 0;
        rows.set(y, (rows.get(y) || []).concat(w));
      }
      for (const [y, row] of rows) {
        const box = (w) => Object.assign({ y: 0, h: 1 }, w.layout);
        const beside = widgets.filter((w) => box(w).y < y + Math.max(...row.map((k) => box(k).h)) && box(w).y + box(w).h > y);
        const five = row.length === 5 && beside.length === 5;
        row.sort((a, b) => ((a.layout || {}).x ?? 0) - ((b.layout || {}).x ?? 0));
        row.forEach((w, i) => {
          const item = gridItem(w.id);
          if (!item) return;
          item.classList.toggle('dw-fifth', five);
          item.style.setProperty('--fifth', String(i));
        });
      }
    }

    function markArranged() {
      gridEl.classList.toggle('is-arranged', !!arrangement());
      gridEl.classList.toggle('is-compact', density === 'compact');
    }

    /** Put every tile at the given geometry. Redrawn from cache, no queries. */
    function applyArrangement(kind, geometry) {
      for (const w of widgets) {
        const geo = geometry.get(String(w.id));
        if (geo) w.layout = Object.assign({}, geo);
      }
      setArrangement(kind);
      return setWidgets(widgets);
    }

    // ── Table interaction ──────────────────────────────────────────────
    /**
     * Search / sort a table WITHOUT touching its config.
     *
     * Re-rendering from the rows already in memory, so neither costs a
     * query. `rowsFor` is the loaded set including every page the reader
     * pulled with Load more, which is what makes "search" mean "search what
     * I have" rather than "search the first page".
     */
    function setTableView(id, patch) {
      const w = widgets.find((x) => x.id === id);
      if (!w || w.visual_type !== 'table') return;
      const cur = tableView.get(id) || { search: '', sortCol: null, sortDir: 'desc' };
      tableView.set(id, Object.assign({}, cur, patch));
      const page = pageState.get(id);
      const rows = page ? page.rows : (rowsFor(id) || []);
      // Keep the caret where the reader left it: re-rendering the tile
      // replaces the input, and a search box that loses focus per keystroke
      // is unusable.
      const el = tileEl(id);
      const active = el && el.querySelector('[data-role="table-search"]');
      const hadFocus = active && document.activeElement === active;
      const caret = hadFocus ? active.selectionStart : null;
      renderBody(w, { rows });
      if (hadFocus) {
        const next = tileEl(id) && tileEl(id).querySelector('[data-role="table-search"]');
        if (next) { next.focus(); try { next.setSelectionRange(caret, caret); } catch (e) { /* number input */ } }
      }
    }

    function getTableView(id) {
      return Object.assign({ search: '', sortCol: null, sortDir: 'desc' }, tableView.get(id) || {});
    }

    /**
     * CSV of exactly what a table tile is showing.
     *
     * Deliberately NOT "the whole report": the tile has 1,000 rows because
     * that is what the runner returns per page, and an export that silently
     * covered a different set than the screen would be the worst of both.
     * The file's first line names the scope, and the caller is told whether
     * more rows exist so it can say so out loud too.
     */
    function tableCsvFor(id) {
      const w = widgets.find((x) => x.id === id);
      if (!w) return null;
      const page = pageState.get(id);
      const rows = page ? measured(w, page.rows) : (rowsFor(id) || []);
      if (!rows.length) return null;
      const view = getTableView(id);
      const csv = window.SiloChart.tableCsv(rows, shownAs(w, w.visual_config || {}), semanticsFor(w, rows), {
        search: view.search,
        sortCol: view.sortCol,
        sortDir: view.sortDir,
        totalRows: w.report_row_estimate || null,
        hasMore: !!(page && page.hasMore),
      });
      return {
        csv,
        filename: `${(w.title || w.report_title || 'widget').replace(/[^\w.-]+/g, '-').toLowerCase()}.csv`,
        loaded: Added.ownRows(rows).length,
        hasMore: !!(page && page.hasMore),
        estimate: w.report_row_estimate || null,
      };
    }

    /** Resize every live chart. Needed after a density change, a
        full-screen open/close, or anything else that moves a tile's box
        without GridStack noticing. */
    function resizeCharts() {
      for (const c of charts.values()) { try { c.resize(); } catch (e) { /* disposed */ } }
    }

    function setDensity(mode) {
      const next = mode === 'compact' ? 'compact' : 'comfortable';
      if (next === density) return;
      density = next;
      gridEl.classList.toggle('is-compact', next === 'compact');
      const d = DENSITY[density];
      if (grid) { grid.cellHeight(d.cellHeight); grid.margin(d.margin); }
      // The grid reflows on the next frame; charts have to be told after.
      requestAnimationFrame(resizeCharts);
    }

    /**
     * The tiles a section heading introduces: everything after it, in
     * sort order, up to the next heading.
     *
     * Membership is positional rather than stored, which is the only
     * definition that survives someone dragging a tile from under one
     * heading to under another -- a stored section_id would go stale the
     * moment the grid moved and would then collapse the wrong tiles.
     */
    function sectionMembers(id) {
      const order = widgets.slice().sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
      const at = order.findIndex((w) => w.id === id);
      if (at < 0) return [];
      const out = [];
      for (let i = at + 1; i < order.length; i += 1) {
        if (order[i].visual_type === 'section') break;
        out.push(order[i]);
      }
      return out;
    }

    function gridItem(id) {
      return gridEl.querySelector(`.grid-stack-item[gs-id="${CSS.escape(id)}"]`);
    }

    /**
     * Collapse or expand a section's tiles.
     *
     * A collapsed tile is DETACHED from the grid (not merely hidden), so the
     * board actually gets shorter rather than leaving a hole where the
     * section used to be. Expanding restores the exact geometry captured
     * before the first collapse -- GridStack compacts on removal, and
     * re-adding alone would leave that compaction in place, which is a
     * layout nobody arranged.
     *
     * View mode only. setEditable(true) expands everything first, so no
     * collapsed state can ever reach `layout()` and be saved.
     */
    function toggleSection(id) {
      const w = widgets.find((x) => x.id === id);
      if (!w || w.visual_type !== 'section' || !grid) return false;
      const members = sectionMembers(id);
      const isCollapsed = collapsed.has(id);
      if (!isCollapsed && !preCollapseLayout) preCollapseLayout = layout();
      for (const m of members) {
        const item = gridItem(m.id);
        if (!item) continue;
        if (isCollapsed) {
          item.hidden = false;
          grid.makeWidget(item);
        } else {
          grid.removeWidget(item, false);
          item.hidden = true;
        }
      }
      if (isCollapsed) collapsed.delete(id); else collapsed.add(id);
      if (!collapsed.size && preCollapseLayout) {
        for (const [wid, geo] of preCollapseLayout) {
          const item = gridItem(wid);
          if (item && item.gridstackNode) grid.update(item, geo);
        }
        preCollapseLayout = null;
      }
      const tile = tileEl(id);
      const btn = tile && tile.querySelector('[data-act="collapse"]');
      if (btn) {
        const nowCollapsed = collapsed.has(id);
        btn.setAttribute('aria-expanded', String(!nowCollapsed));
        btn.textContent = nowCollapsed ? '▸' : '▾';
        btn.title = nowCollapsed ? 'Expand this section' : 'Collapse this section';
      }
      if (tile) tile.classList.toggle('is-collapsed', collapsed.has(id));
      requestAnimationFrame(resizeCharts);
      return collapsed.has(id);
    }

    function expandAllSections() {
      for (const id of Array.from(collapsed)) toggleSection(id);
    }

    // Reader-only flow layout. GridStack's nodes remain the saved canvas;
    // CSS lays out their existing bodies so filters, paging and chart
    // instances keep one lifecycle. No queries and no geometry writes.
    function setReportLayout(enabled) {
      if (enabled) {
        expandAllSections();
        const positions = layout();
        widgets.slice().sort((a, b) => {
          const p = positions.get(a.id) || a.layout || {};
          const q = positions.get(b.id) || b.layout || {};
          return (p.y || 0) - (q.y || 0) || (p.x || 0) - (q.x || 0);
        }).forEach((w) => {
          const item = gridItem(w.id);
          if (!item) return;
          item.dataset.reportKind = w.visual_type;
          gridEl.appendChild(item);
        });
      }
      gridEl.classList.toggle('is-report-layout', !!enabled);
      requestAnimationFrame(resizeCharts);
    }

    /**
     * Swap between view and edit chrome in place. Only the head actions and
     * GridStack's drag/resize flags change -- the bodies (and their live
     * chart instances and cached rows) are left exactly as they are.
     */
    function setEditable(next) {
      if (!!next === editable) return;
      // Never enter edit mode with tiles detached from the grid: layout()
      // would read geometry GridStack compacted rather than geometry a
      // person arranged, and Save would write it.
      if (next) expandAllSections();
      // Set first: drawing the returning tiles would otherwise hide them again.
      editable = !!next;
      if (next && absent.size) {
        const back = widgets.filter((w) => absent.has(w.id));
        for (const w of back) setPresent(w, true);
        settleLayout();
        for (const w of back) rerenderWidget(w.id);
      }
      if (grid) { grid.enableMove(editable); grid.enableResize(editable); }
      gridEl.classList.toggle('is-editing', editable);
      for (const w of widgets) {
        const tile = tileEl(w.id);
        if (!tile) continue;
        const actions = tile.querySelector('.dw-head-actions');
        if (actions) actions.innerHTML = w.visual_type === 'section'
          ? sectionActionsHtml(w, editable) : headActionsHtml(w, editable);
      }
      markFives();
      placeSections();
    }

    /**
     * The rows currently cached for a widget's query, or null if it has not
     * loaded (or failed). The tile editor needs these to offer real
     * column names in its dimension/measure pickers -- it profiles the data
     * that actually came back rather than guessing from the SQL text.
     */
    function rowsFor(id) {
      const stored = widgets.find((x) => x.id === id);
      if (!stored || !stored.query_sql) return null;
      const w = viewOf(stored);
      const r = resolveSql(w);
      if (!r.sql) return null;
      const entry = dataCache.get(r.sql);
      const page = pageState.get(id);
      if (page && page.sql === r.sql) return measured(w, page.rows);
      return entry && entry.rows ? measured(w, entry.rows) : null;
    }

    /** Draw a tile again from the rows it already has, without a fetch. */
    function redraw(id) {
      const w = widgets.find((x) => x.id === id);
      const page = w && pageState.get(id);
      if (!page) return w ? loadWidget(w) : Promise.resolve();
      renderBody(w, Object.assign({}, dataCache.get(page.sql), { rows: page.rows }));
      return Promise.resolve();
    }

    /** Lift a tile out of the grid and into `host`, and put it back. The tile
        itself moves, so what is being edited is the real one. */
    function mountTile(id, host) {
      const item = gridItem(id);
      const tile = item && item.querySelector('.dw');
      if (!tile) return;
      host.appendChild(tile);
      hosts.set(id, host);
      resizeCharts();
    }
    function unmountTile(id) {
      const host = hosts.get(id);
      if (!host) return;
      const item = gridItem(id);
      const tile = host && host.querySelector('.dw');
      hosts.delete(id);
      if (item && tile) item.querySelector('.grid-stack-item-content').appendChild(tile);
      else if (tile) tile.remove();
      resizeCharts();
    }

    function updateWidget(id, patch) {
      const w = widgets.find((x) => x.id === id);
      if (w) Object.assign(w, patch);
      return w;
    }

    // Charts read theme colours at draw time, so a theme flip has to
    // redraw them. Cheap: the data is already cached.
    function retheme() {
      for (const w of widgets) {
        if (charts.has(w.id)) loadWidget(w);
      }
    }

    return {
      setWidgets, addWidget, removeWidget, rerenderWidget, refresh, refreshWidget, readAgain, asOf, loadMoreWidget,
      arrangement, applyArrangement,
      layout, getWidgets, updateWidget, retheme, rowsFor, setEditable, semanticsFor,
      redraw, setOverlay, mountTile, unmountTile, viewOf, metadataOf, fetchAll, fetchPages,
      catalogIndex: () => catalogIndex,
      parameterDeclarations, getParamValues, setParamValues, resolveSql,
      ensureParamDefaults, participationFor, widgetParamKeys,
      setDensity, resizeCharts, toggleSection, sectionMembers, expandAllSections, sizeFor, setReportLayout,
      setTableView, getTableView, tableCsvFor, applyConstraints, destroy,
      get grid() { return grid; },
    };
  }

  global.SiloDashboardRenderer = { createRuntime };
})(window);
