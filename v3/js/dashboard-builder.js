/* ==========================================================================
   SILO v3 — dashboard builder
   --------------------------------------------------------------------------
   Edit mode. Layers interaction on top of SiloDashboardRenderer; it never
   draws a widget itself, so view mode and edit mode can never drift apart.

   Editing is buffered, not live: adding, configuring and removing widgets
   change local state and mark the dashboard dirty, and one Save writes the
   whole set. Widget ids are minted client-side (crypto.randomUUID) precisely
   so that buffered set can go back as a single upsert keyed on ids that
   already exist locally -- no insert-then-collect-ids round trip, and a
   re-Save after a failure is idempotent rather than duplicating tiles.
   ========================================================================== */
(function (global) {
  'use strict';

  const esc = (s) => window.SiloChart.esc(s);
  const el = (id) => document.getElementById(id);

  // How each authoring surface is named in the picker. The renderer never
  // branches on these -- they are labels, not behaviour.
  const SOURCE_LABEL = { ask_silo: 'Ask SILO', system: 'SILO report', manual: 'Manual' };

  /* Everything a widget needs to render BEFORE the dashboard has been saved
     and reloaded through dashboard_widgets_v.

     This list exists because it kept getting short. The picker used to
     select nine columns and `parameters` was not among them, so a widget
     built on a parameterised report was handed report_parameters=undefined
     -- and substitute() correctly refuses a {{token}} nothing declares.
     The tile therefore read "this report's SQL uses {{report_date}}, which
     is not a declared parameter" on a report that declares it perfectly
     well, and healed itself on the next reload because the VIEW supplies
     the column. columns_metadata and answer had the same shape of bug,
     quieter: a freshly added tile formatted its numbers by profiling and
     reformatted them after a reload, and the Answer visual was missing
     from the visual picker until then.

     One list, used by every read, so the next column added to the view is
     added here once rather than in three places. */
  const REPORT_FIELDS = [
    'id', 'title', 'description', 'question', 'answer', 'queries_run',
    'visibility', 'source', 'company_entity_id', 'created_by_name', 'created_at',
    'row_estimate', 'parameters', 'columns_metadata', 'archived_at',
  ].join(', ');

  /**
   * The denormalised half of a widget row: the columns dashboard_widgets_v
   * joins in from the report. Built in ONE place so a locally created
   * widget is indistinguishable from a reloaded one -- which is the whole
   * property "add a report and it works immediately" depends on.
   */
  function reportFieldsFor(report, queryIndex) {
    const queries = (report && report.queries_run) || [];
    return {
      report_title: report.title,
      report_question: report.question,
      report_description: report.description,
      report_source: report.source,
      report_visibility: report.visibility,
      report_columns_metadata: report.columns_metadata || null,
      report_parameters: report.parameters || null,
      report_answer: report.answer || null,
      report_query_count: queries.length,
      query_sql: queries[queryIndex] || null,
    };
  }

  // A system/manual report has a description; an Ask SILO save has the
  // question that produced it. Same slot, different provenance.
  const reportSubtitle = (r) => r.description || r.question || '';

  // A system definition is global (company_entity_id null) and reusable
  // across tenants, so "Company"/"Only you" would be a lie for it.
  /**
   * Flag a report whose result does not fit one page, at the moment someone
   * is choosing it for a tile.
   *
   * The runner returns 1000 rows per page. A TABLE tile can page through the
   * rest, so this is a heads-up there; on a chart or KPI it is the whole
   * story, because those are computed from the first page and do not page.
   * Either way the person picking is the last one who can cheaply choose a
   * different report.
   *
   * A null estimate means never measured, NOT small -- every report saved
   * before 20260907140000 is null -- so an unmeasured report shows nothing
   * rather than a reassuring badge it has not earned.
   */
  function sizePill(r) {
    const n = Number(r.row_estimate);
    if (!Number.isFinite(n) || n <= 1000) return '';
    return `<span class="bcn-pill bcn-pill--neg" title="This report returns ${n.toLocaleString()} rows. A tile shows 1,000 at a time -- a table can page through the rest, a chart is drawn from the first page alone.">${n.toLocaleString()} rows</span>`;
  }

  function scopePill(r) {
    if (r.source === 'system' || r.company_entity_id == null) {
      return '<span class="bcn-pill bcn-pill--accent">Global</span>';
    }
    return `<span class="bcn-pill${r.visibility === 'private' ? '' : ' bcn-pill--accent'}">${r.visibility === 'private' ? 'Only you' : 'Company'}</span>`;
  }

  function create(options) {
    const sb = options.sb;
    const runtime = options.runtime;
    const dashboard = options.dashboard;
    const setStatus = options.setStatus;
    const onDirtyChange = options.onDirtyChange || function () {};
    const onWidgetsChange = options.onWidgetsChange || function () {};

    let dirty = false;
    const deletedIds = new Set();
    let reportsCache = [];
    let reportFilter = '';
    let activeReportTab = 'overview';
    let pickedReport = null;      // report awaiting a query choice
    /* Who the picker is choosing for. null adds a tile to the board;
       otherwise { title, shares(report), choose(report, index), leave, skip }. */
    let picking = null;
    /* Dashboards this user can OPEN, for the drill-through target list.
       Read through dashboards_v, so RLS decides what is offered -- a board
       the user cannot see is simply not in the list, and following a link
       to one still goes through the destination's own policy. Hiding an
       unavailable destination is a UX courtesy, never the authorization. */
    let dashboardsForDrill = [];
    let uid = () => (crypto.randomUUID ? crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = Math.random() * 16 | 0;
          return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
        }));

    function markDirty(v) {
      const next = v !== false;
      if (next === dirty) return;
      dirty = next;
      onDirtyChange(dirty);
    }
    function isDirty() { return dirty; }

    // ── Add-widget modal: pick a saved report, then which of its queries ──
    async function openAddWidget(pick) {
      picking = pick || null;
      reportFilter = '';
      activeReportTab = 'overview';
      pickedReport = null;
      el('addBackdrop').classList.add('open');
      el('addTitle').textContent = picking ? picking.title : 'Add insight';
      el('addBody').innerHTML = '<div class="v3-empty">Loading saved reports…</div>';
      // Deliberately NOT filtered by source. A dashboard widget does not
      // care where its dataset was authored -- an Ask SILO save, a central
      // system definition and a hand-defined report are all just "a report
      // with SQL and column metadata" to the renderer. Ask SILO's own modal
      // filters to source='ask_silo'; this one must not.
      const { data, error } = await sb
        .from('silo_chat_saved_reports_v')
        .select(REPORT_FIELDS)
        .is('archived_at', null)
        .order('created_at', { ascending: false });
      if (error) {
        el('addBody').innerHTML = `<div class="v3-empty">Couldn't load reports: ${esc(error.message)}</div>`;
        return;
      }
      reportsCache = data || [];
      renderReportList();
    }
    function closeAddWidget() {
      el('addBackdrop').classList.remove('open');
      pickedReport = null;
      if (picking) picking.leave();
      picking = null;
    }

    function renderReportList() {
      if (picking) { picking.leave(); el('addTitle').textContent = picking.title; }
      const catalog = global.SiloReportCatalog;
      const q = reportFilter.trim();
      const usable = reportsCache.filter((r) => (r.queries_run || []).length > 0
        // A tile has nothing to gain from the query it already draws.
        && !(picking && r.id === picking.skip.report_id && r.queries_run.length === 1));
      const by = new Map(picking ? usable.map((r) => [r.id, picking.shares(r)]) : []);
      // Choosing data for a tile, what lines up matters more than its topic.
      const found = picking && !q ? usable : catalog.visibleReports(usable, activeReportTab, q);
      const visible = picking ? found.filter((r) => by.get(r.id)).concat(found.filter((r) => !by.get(r.id))) : found;
      const counts = catalog.tabCounts(usable);

      const skipped = reportsCache.filter((r) => !(r.queries_run || []).length).length;
      const toolbar = `
        <div class="v3-picker-toolbar">
          <input type="search" class="bcn-field" id="reportSearch" placeholder="Search every insight…" aria-label="Search every insight" value="${esc(reportFilter)}" />
          <span class="v3-picker-count">${q ? `${visible.length} found` : `${visible.length} shown`}</span>
          <a class="bcn-btn bcn-btn--ghost" href="/v3/report-builder.html">+ New report</a>
        </div>
        ${picking ? '' : `<div class="v3-catalog-tabs" role="tablist" aria-label="Insight categories">
          ${catalog.TABS.map((tab) => `<button type="button"
            class="v3-catalog-tab${!q && tab.id === activeReportTab ? ' is-active' : ''}"
            role="tab" data-report-tab="${tab.id}"
            aria-selected="${!q && tab.id === activeReportTab}">
              <span>${esc(tab.label)}</span><span class="v3-catalog-tab-count">${counts[tab.id]}</span>
          </button>`).join('')}
        </div>`}`;

      if (!usable.length) {
        el('addBody').innerHTML = toolbar + `<div class="v3-empty">
          No insights are available yet. Ask a question in <a href="/v2/silo-chat.html">Ask SILO</a>,
          then save the answer to use it here.
        </div>`;
        return;
      }

      const cards = visible.map((r) => {
        const n = (r.queries_run || []).length;
        const system = r.source === 'system';
        return `<button type="button" class="v3-report-card" data-report="${esc(r.id)}">
          <span class="v3-report-title">${esc(catalog.displayTitle(r))}</span>
          <span class="v3-report-question">${esc(reportSubtitle(r))}</span>
          <span class="v3-report-foot">
            <span class="bcn-pill bcn-pill--dark">${system ? 'SILO' : esc(SOURCE_LABEL[r.source] || r.source || 'Saved')}</span>
            ${by.get(r.id) ? `<span class="bcn-pill bcn-pill--accent">by ${esc(by.get(r.id))}</span>` : ''}
            ${system ? '' : scopePill(r)}
            ${!system && n > 1 ? `<span class="bcn-pill">${n} views</span>` : ''}
            ${sizePill(r)}
            ${r.created_by_name ? `<span class="v3-report-meta">${esc(r.created_by_name)}</span>` : ''}
          </span>
        </button>`;
      }).join('');

      // A private report on a company dashboard renders blank for everyone
      // else -- the RLS that hides the report hides its SQL too. Say so at
      // the point of choosing rather than letting someone discover it from
      // a colleague's screenshot.
      const liveVisibility = el('dashVisibility') ? el('dashVisibility').value : dashboard.visibility;
      const privacyNote = !picking && liveVisibility === 'company'
        && visible.some((r) => r.visibility === 'private' && r.source !== 'system')
        ? `<div class="v3-picker-note">A report marked <strong>Only you</strong> stays private: on this company dashboard its tile will be blank for everyone else.</div>`
        : '';

      const skipNote = skipped
        ? `<div class="v3-picker-note">${skipped} saved report${skipped === 1 ? '' : 's'} not shown because ${skipped === 1 ? 'it has' : 'they have'} no usable data view.</div>`
        : '';

      el('addBody').innerHTML = toolbar + privacyNote + skipNote
        + (visible.length ? `<div class="v3-report-grid">${cards}</div>`
          : `<div class="v3-empty">${q
            ? `Nothing matches “${esc(reportFilter)}”.`
            : `No ${esc(catalog.TABS.find((tab) => tab.id === activeReportTab)?.label || '')} insights yet.`}</div>`);

      const input = el('reportSearch');
      if (input && reportFilter) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    }

    // A saved answer often ran several queries to get where it got. The
    // widget draws exactly one dataset, so when there is a choice the user
    // makes it -- silently taking queries_run[0] is wrong roughly as often
    // as it is right.
    //
    // Showing raw SQL made that choice unmakeable for anyone who does not
    // read SQL, which is most of the people this is for. So each query can
    // be RUN here, in place: you pick by the columns and rows it actually
    // returns. Lazily, one at a time -- a report with five queries should
    // not fire five 30-second statements the moment a modal opens.
    function queryHeadline(sql) {
      const from = /\bfrom\s+([a-z0-9_."]+)/i.exec(sql);
      const cols = /select\s+([\s\S]*?)\s+from\b/i.exec(sql);
      const list = cols ? cols[1].replace(/\s+/g, ' ').trim() : '';
      return {
        from: from ? from[1].replace(/"/g, '') : '(subquery)',
        cols: list.length > 90 ? list.slice(0, 88) + '…' : (list || '…'),
      };
    }

    function renderQueryPicker(report) {
      pickedReport = report;
      const queries = report.queries_run || [];
      const suggested = window.SiloReportBuilder.defaultQueryIndex(queries);
      const items = queries.map((sql, i) => {
        if (picking && report.id === picking.skip.report_id && i === picking.skip.query_index) return '';
        const h = queryHeadline(sql);
        const probe = window.SiloReportBuilder.isSchemaProbe(sql);
        return `
        <div class="v3-query-card v3-query-card--static${probe ? ' v3-query-card--probe' : ''}" data-qi="${i}">
          <div class="v3-query-head">
            <span class="v3-query-label">Query ${i + 1}</span>
            <span class="v3-query-from">from ${esc(h.from)}</span>
            ${probe ? '<span class="v3-query-badge v3-query-badge--probe">schema lookup — not an answer</span>'
                    : (i === suggested && queries.length > 1
                       ? '<span class="v3-query-badge">likely the answer</span>' : '')}
          </div>
          <div class="v3-query-cols">${esc(h.cols)}</div>
          <div class="v3-query-result" data-result="${i}"></div>
          <div class="v3-query-actions">
            <button type="button" class="bcn-btn bcn-btn--ghost" data-run="${i}">Preview</button>
            <button type="button" class="bcn-btn bcn-btn--primary" data-query-index="${i}">Use this one</button>
            <button type="button" class="bcn-btn bcn-btn--ghost" data-refine="${i}">Refine in report builder</button>
          </div>
          <details class="v3-query-sql-wrap"><summary>SQL</summary><pre class="v3-query-sql">${esc(sql)}</pre></details>
        </div>`;
      }).join('');
      // Offered whenever the report has answer text, but pitched hardest for
      // a many-query analysis: that is exactly the case where no single
      // query below reproduces what was asked, because the actual answer is
      // the synthesis across all of them, not any one dataset.
      const answerCta = report.answer && !picking ? `
        <div class="v3-answer-cta">
          <div class="v3-answer-cta-text">
            <strong>${queries.length > 3 ? 'Show the written answer instead' : 'Or show the written answer'}</strong>
            <p>Renders the synthesis Ask SILO wrote, as text — no query, no rows, nothing to pick.</p>
          </div>
          <button type="button" class="bcn-btn bcn-btn--primary" data-act="use-answer">Add as Answer widget</button>
        </div>` : '';

      el('addBody').innerHTML = `
        <button type="button" class="v3-back" data-act="back">← All reports</button>
        <div class="v3-picker-head">
          <div class="v3-report-title">${esc(report.title)}</div>
          <div class="v3-report-question">${esc(reportSubtitle(report))}</div>
        </div>
        ${picking ? '' : `<div class="v3-picker-note">${queries.length > 3 ? `
          <strong>This answer was an analysis, not a dataset.</strong> It took ${queries.length} queries, and the
          written answer is a synthesis across all of them — so no single query reproduces it, and a table widget
          can only ever draw one. <strong>Preview</strong> below to find the query carrying one number you want to
          track on its own, <strong>Refine in report builder</strong> to turn it into a clean report, or use the
          written answer as-is.` : `
          This report ran ${queries.length} queries. A widget draws one dataset — <strong>Preview</strong> them to
          see what each returns, then pick. If none is right on its own, <strong>Refine in report builder</strong>
          opens it as editable SQL you can save as its own report.`}
        </div>`}
        ${answerCta}
        <div class="v3-query-list">${items}</div>`;
    }

    /** Run one of a report's queries in place, so the choice is informed. */
    async function previewQuery(index) {
      const sql = (pickedReport.queries_run || [])[index];
      const out = el('addBody').querySelector(`[data-result="${index}"]`);
      if (!sql || !out) return;
      out.innerHTML = `<span class="v3-query-running">Running…</span>`;
      const { data, error } = await sb.rpc('chat_run_readonly_query', { query: sql });
      if (error) {
        out.innerHTML = `<span class="v3-query-err">Failed: ${esc(error.message)}</span>`;
        return;
      }
      const rows = Array.isArray(data) ? data : [];
      if (!rows.length) { out.innerHTML = `<span class="v3-query-err">Ran fine — 0 rows, so it would draw an empty tile.</span>`; return; }
      const cols = Object.keys(rows[0]);
      out.innerHTML = `
        <div class="v3-query-meta">${rows.length} row${rows.length === 1 ? '' : 's'} · ${cols.length} column${cols.length === 1 ? '' : 's'}</div>
        <div class="v3-query-chips">${cols.map((c) => `<span class="bcn-pill">${esc(c)}</span>`).join('')}</div>
        ${window.SiloChart.tableHtml(rows.slice(0, 3), {})}`;
    }

    /** A heading tile. No report, no query -- it just groups what follows. */
    function addSection() {
      const widget = {
        id: uid(),
        dashboard_id: dashboard.id,
        report_id: null,
        query_index: 0,
        title: 'New section',
        visual_type: 'section',
        visual_config: {},
        // Full width and short: a heading spans the row it introduces.
        layout: { w: 12, h: 1 },
        sort_order: runtime.getWidgets().length,
        report_title: null, report_question: null, report_visibility: null,
        report_source: null, report_columns_metadata: null, report_parameters: null,
        query_sql: null, report_query_count: 0,
        _new: true,
      };
      runtime.addWidget(widget);
      markDirty();
      onWidgetsChange();
      editor.open(widget.id);
    }

    async function addWidgetFromReport(report, queryIndex, options = {}) {
      closeAddWidget();
      const widget = {
        id: uid(),
        dashboard_id: dashboard.id,
        report_id: report.id,
        query_index: queryIndex,
        title: options.title || report.title,
        visual_type: 'table',
        visual_config: {},
        layout: { w: 6, h: 4 },
        sort_order: runtime.getWidgets().length,
        // Denormalised for the renderer; dashboard_widgets_v supplies these
        // on reload, they are not columns on the table. Built through the
        // shared helper so a just-added widget carries EVERY field a
        // reloaded one does -- parameters above all, without which a
        // parameterised report renders "not a declared parameter" until
        // the page is saved and reloaded.
        ...reportFieldsFor(report, queryIndex),
        _new: true,
      };
      markDirty();
      await runtime.addWidget(widget);
      onWidgetsChange();

      // Deterministic auto-suggest: profile what the query actually
      // returned and pick a visual from the shape of the data. No LLM call
      // -- the columns are right there.
      const rows = runtime.rowsFor(widget.id);
      if (rows && rows.length && options.chart !== false) {
        const semantics = runtime.semanticsFor(widget, rows);
        const rec = window.SiloChart.recommend(rows, semantics);
        runtime.updateWidget(widget.id, { visual_type: rec.visual_type, visual_config: rec.visual_config });
        if (rec.visual_type === 'kpi') runtime.updateWidget(widget.id, { layout: { ...widget.layout, w: 3, h: 2 } });
        await runtime.rerenderWidget(widget.id);
        seedReportSemantics(widget, rows);
        setStatus(`Added "${report.title}" as a ${rec.visual_type}.`, 'info', 5000);
      } else {
        setStatus(`Added "${report.title}".`, 'info', 4000);
      }
      // A hand-off from Ask SILO asked for the board, not for one tile.
      if (options.open !== false) editor.open(widget.id);
    }

    /**
     * The other door onto a saved report: no query, no rows, just the
     * written synthesis rendered as text. Exists because a genuinely
     * open-ended Ask SILO question -- "tell me about the business and
     * suggest action items" -- can take 20+ queries and never reduce to one
     * dataset; the answer text is the actual deliverable, and until this
     * widget existed the only way onto a dashboard was picking one of those
     * queries and hoping it stood on its own.
     */
    async function addAnswerWidgetFromReport(report) {
      closeAddWidget();
      // An answer widget ignores query_sql entirely while it IS an answer
      // widget (see loadWidget's answer branch) -- but the Visualization
      // picker still offers Table/Bar/etc, and switching to one of those
      // needs a real dataset underneath, not null. Populate it the same way
      // addWidgetFromReport does, using the same "last non-probe query"
      // heuristic the picker already uses to suggest one -- so switching
      // away from Answer lands on a sensible query rather than a blank tile.
      const queries = report.queries_run || [];
      const queryIndex = queries.length ? window.SiloReportBuilder.defaultQueryIndex(queries) : 0;
      const widget = {
        id: uid(),
        dashboard_id: dashboard.id,
        report_id: report.id,
        query_index: queryIndex,
        title: report.title,
        visual_type: 'answer',
        visual_config: {},
        layout: { w: 6, h: 5 },
        sort_order: runtime.getWidgets().length,
        ...reportFieldsFor(report, queryIndex),
        _new: true,
      };
      markDirty();
      await runtime.addWidget(widget);
      onWidgetsChange();
      setStatus(`Added "${report.title}" as the written answer.`, 'info', 4000);
      editor.open(widget.id);
    }

    // ── Column semantics ─────────────────────────────────────────────────
    /**
     * First time a widget is built on a report, write the grounded column
     * semantics back onto the REPORT so every future widget on it starts
     * from the same answer -- and so a human correcting one column fixes
     * them all.
     *
     * Only grounded answers are seeded (see seedableMetadata): writing a
     * pure name guess into columns_metadata would launder a guess into an
     * authoritative record, and the next reader could no longer tell the
     * difference between "we know" and "we guessed".
     *
     * Skipped for system reports -- those are service-role-owned by design
     * (20260828130000) and the write would just be denied. Failure is
     * ignored either way: this is an optimisation, not a requirement, and
     * the four-layer fallback means nothing breaks without it.
     */
    async function seedReportSemantics(widget, rows) {
      if (!widget.report_id || widget.report_source === 'system') return;
      if (widget.report_columns_metadata) return;
      const resolved = window.SiloFieldSemantics.resolveAll(
        window.SiloChart.profileColumns(rows),
        { reportMetadata: null, catalogIndex: undefined, overrides: (widget.visual_config || {}).field_semantics },
      );
      const seed = window.SiloFieldSemantics.seedableMetadata(resolved);
      if (!Object.keys(seed).length) return;
      const { error } = await sb.from('silo_chat_saved_reports')
        .update({ columns_metadata: seed }).eq('id', widget.report_id);
      if (!error) runtime.updateWidget(widget.id, { report_columns_metadata: seed });
    }

    /**
     * Change the facts saved on a tile's report, and every tile here that
     * uses it. Reads the report first, because someone else may have added
     * to it since this board was opened.
     *
     * @returns {boolean} false when the report is not this person's to edit.
     *   RLS refuses that by matching no row, not by an error.
     */
    async function saveToReport(widget, change) {
      if (!widget.report_id || widget.report_source === 'system') return false;
      const table = () => sb.from('silo_chat_saved_reports');
      const { data: now, error: readError } = await table().select('columns_metadata, parameters').eq('id', widget.report_id).maybeSingle();
      if (readError || !now) return false;
      const copy = (v) => (v ? JSON.parse(JSON.stringify(v)) : v);
      const metadata = copy(now.columns_metadata) || {};
      const parameters = copy(now.parameters) || [];
      const before = JSON.stringify(parameters);
      change(metadata, parameters);
      const patch = { columns_metadata: metadata };
      if (JSON.stringify(parameters) !== before) patch.parameters = parameters;
      const { data, error } = await table().update(patch).eq('id', widget.report_id).select('id');
      if (error || !data || !data.length) return false;
      for (const w of runtime.getWidgets().filter((x) => x.report_id === widget.report_id)) {
        runtime.updateWidget(w.id, { report_columns_metadata: metadata, report_parameters: patch.parameters || w.report_parameters });
      }
      return true;
    }

    /**
     * Copy a widget, config and all, and drop it beside the original.
     *
     * The common case this exists for is "the same table, one column
     * different" and "this KPI, but for the other measure" -- both of which
     * were previously a re-add from the picker plus retyping every setting.
     * A new id is minted so the buffered upsert treats it as a new row; the
     * copy is NOT saved until Save, exactly like every other edit.
     */
    function duplicateWidget(id) {
      const w = runtime.getWidgets().find((x) => x.id === id);
      if (!w) return;
      const geo = runtime.layout().get(id) || w.layout || {};
      const copy = Object.assign({}, w, {
        id: uid(),
        // Deep-copied: the two widgets must not share a config object, or
        // editing one would silently change the other.
        visual_config: JSON.parse(JSON.stringify(w.visual_config || {})),
        title: w.title ? `${w.title} (copy)` : w.title,
        // Directly below, full width of the original: GridStack finds it a
        // real slot from there, and "below" is where a person looks for
        // something they just duplicated.
        layout: { x: geo.x || 0, y: (geo.y || 0) + (geo.h || 4), w: geo.w || 6, h: geo.h || 4 },
        sort_order: runtime.getWidgets().length,
        _new: true,
      });
      delete copy.created_at;
      delete copy.updated_at;
      markDirty();
      runtime.addWidget(copy).then(() => {
        onWidgetsChange();
        editor.open(copy.id);
        setStatus(`Duplicated "${w.title || w.report_title || 'widget'}". It is not saved until you Save.`, 'info', 5000);
      });
    }

    /** Dashboards offered as drill-through destinations. RLS-scoped. */
    async function loadDrillTargets() {
      const { data } = await sb.from('dashboards_v').select('id, name').order('name');
      dashboardsForDrill = (data || []).filter((d) => d.id !== dashboard.id);
    }

    // ── Layouts ──────────────────────────────────────────────────────────
    let beforeLayout = null;

    function renderLayouts() {
      const now = runtime.arrangement();
      el('layoutPicker').innerHTML = window.SiloDashboardLayouts.LAYOUTS.map((l) => `
        <button type="button" class="rb-segmented-btn v3-layout-btn" data-layout="${l.id}" aria-pressed="${now === l.id}">
          <svg viewBox="0 0 20 15" aria-hidden="true">${l.icon}</svg>${l.label}</button>`).join('')
        + (beforeLayout ? '<button type="button" class="rb-segmented-btn" data-layout="undo">Undo</button>' : '');
    }

    /** A table left on "every column" is as wide as its rows are.
     *  With none loaded nothing is said, and the layout leaves it room. */
    function withColumnCount(w) {
      if (w.visual_type !== 'table') return w;
      const row = (runtime.rowsFor(w.id) || [])[0];
      return row ? Object.assign({}, w, { column_count: Object.keys(row).length }) : w;
    }

    async function applyLayout(kind) {
      const widgets = runtime.getWidgets();
      if (!widgets.length) return;
      const geometry = runtime.layout();
      if (kind === 'undo') {
        const back = beforeLayout;
        beforeLayout = null;
        await runtime.applyArrangement(back.kind, back.geometry);
      } else {
        // The first press remembers where the person's own arrangement was;
        // trying a second layout still undoes to that.
        if (!beforeLayout) beforeLayout = { kind: runtime.arrangement(), geometry };
        await runtime.applyArrangement(kind, window.SiloDashboardLayouts.arrange(widgets.map(withColumnCount), geometry, kind));
      }
      markDirty();
      renderLayouts();
    }

    function resizeTile(id, w, h) {
      const grid = runtime.grid;
      const el = grid && grid.el.querySelector(`.grid-stack-item[gs-id="${CSS.escape(id)}"]`);
      if (grid && el) grid.update(el, { w, h });
    }

    const editor = window.SiloTileEditor.create({
      sb, runtime, setStatus, markDirty, isDirty, onWidgetsChange, resizeTile, saveToReport,
      pickReport: openAddWidget, closePicker: closeAddWidget, drillTargets: () => dashboardsForDrill,
    });

    /** Escape closes the picker, then whatever the open tile has on top. */
    function escape() {
      if (el('addBackdrop').classList.contains('open')) { closeAddWidget(); return true; }
      return editor.escape();
    }

    // ── Persistence ──────────────────────────────────────────────────────
    async function save() {
      const widgets = runtime.getWidgets();
      const geometry = runtime.layout();
      // Every tile carries the board's arrangement, including one added since.
      const arranged = runtime.arrangement();

      const name = (el('dashName').value || '').trim();
      if (!name) { setStatus('Give the dashboard a name before saving.', 'neg', 4000); el('dashName').focus(); return false; }

      // The slicer values in the header become the dashboard's saved
      // position. Only an EDITOR's save writes them: a viewer moving a
      // slicer changes their own session and nobody else's, which is why
      // this is read here rather than persisted on every change.
      // Narrowed to declared keys so a parameter removed from a report does
      // not leave a value behind that nothing reads.
      const declared = new Set(runtime.parameterDeclarations().map((d) => d.key));
      const live = runtime.getParamValues();
      const filterState = {};
      for (const [k, v] of Object.entries(live)) {
        if (declared.has(k) && v !== '' && v != null) filterState[k] = String(v);
      }

      const { error: dashErr } = await sb.from('dashboards').update({
        name,
        description: (el('dashDescription').value || '').trim() || null,
        visibility: el('dashVisibility').value,
        filter_state: filterState,
      }).eq('id', dashboard.id);
      if (dashErr) { setStatus('Could not save the dashboard: ' + dashErr.message, 'neg', 6000); return false; }
      dashboard.name = name;
      dashboard.visibility = el('dashVisibility').value;
      dashboard.filter_state = filterState;

      if (deletedIds.size) {
        const { error } = await sb.from('dashboard_widgets').delete().in('id', Array.from(deletedIds));
        if (error) { setStatus('Could not remove deleted widgets: ' + error.message, 'neg', 6000); return false; }
        deletedIds.clear();
      }

      if (widgets.length) {
        // Only the table's own columns go back -- report_title/query_sql and
        // friends are view-supplied and would be rejected as unknown columns.
        const payload = widgets.map((w, i) => ({
          id: w.id,
          dashboard_id: dashboard.id,
          report_id: w.report_id,
          query_index: w.query_index,
          title: w.title || null,
          visual_type: w.visual_type,
          visual_config: arranged ? { ...(w.visual_config || {}), arranged } : (w.visual_config || {}),
          layout: geometry.get(w.id) || w.layout || {},
          sort_order: i,
        }));
        // Stamp the company explicitly rather than leaning on the BEFORE
        // INSERT trigger. The trigger is still the backstop, but this write
        // is an UPSERT: on the conflict-update path the row does not take
        // the insert path's stamp, and dashboard_widgets_insert's WITH CHECK
        // tests company_entity_id. Passing it removes the ambiguity entirely,
        // and withCompanyRows() is the documented helper for exactly this.
        const stamped = window.__SILO_CONFIG__?.withCompanyRows?.(payload) || payload;
        const { error } = await sb.from('dashboard_widgets').upsert(stamped, { onConflict: 'id' });
        if (error) { setStatus('Could not save widgets: ' + error.message, 'neg', 6000); return false; }
        for (const w of widgets) { delete w._new; w.layout = geometry.get(w.id) || w.layout; }
      }

      // ── Publishing a board has to publish what it shows ───────────────
      // A COMPANY dashboard whose reports are PRIVATE renders blank tiles for
      // everyone else -- dashboard_widgets_v is security_invoker, so a report
      // the viewer cannot see yields a null query_sql. That is not a
      // theoretical failure: a board was shared and the recipient got nine
      // empty tiles, because sharing the arrangement is not sharing the data.
      //
      // So making a board company-visible promotes its private reports too.
      // NOT silently: the count is reported, because this widens who can read
      // those reports. And only the ones this user is allowed to update --
      // the RLS policy is creator-or-exec, so someone else's private report
      // simply is not returned, and we say that instead of pretending.
      if (el('dashVisibility').value === 'company') {
        const added = (w) => Object.values(w.added_reports || {}).filter((r) => window.SiloAddedData.setsOf(w).some((s) => s.report_id === r.id));
        const privateIds = Array.from(new Set(widgets.flatMap((w) => (w.report_id && w.report_visibility === 'private' ? [w.report_id] : [])
          .concat(added(w).filter((r) => r.visibility === 'private').map((r) => r.id)))));
        if (privateIds.length) {
          const { data: promoted, error: promoteErr } = await sb
            .from('silo_chat_saved_reports')
            .update({ visibility: 'company' })
            .in('id', privateIds)
            .eq('visibility', 'private')
            .select('id, title');
          if (promoteErr) {
            setStatus('Dashboard saved, but its private reports could not be shared: '
              + promoteErr.message, 'neg', 8000);
            markDirty(false);
            return true;
          }
          const done = (promoted || []).length;
          const blocked = privateIds.length - done;
          // Keep the local copies in step so a second Save does not retry.
          for (const w of widgets) {
            if (privateIds.includes(w.report_id) && (promoted || []).some((r) => r.id === w.report_id)) {
              w.report_visibility = 'company';
            }
            for (const r of added(w)) if ((promoted || []).some((x) => x.id === r.id)) r.visibility = 'company';
          }
          markDirty(false);
          setStatus(
            `Dashboard saved. ${done} report${done === 1 ? '' : 's'} made company-visible so the tiles are not blank for others.`
            + (blocked
              ? ` ${blocked} belong${blocked === 1 ? 's' : ''} to someone else and stayed private — those tiles will be blank for everyone but the owner.`
              : ''),
            blocked ? 'neg' : 'pos', blocked ? 10000 : 6000);
          return true;
        }
      }

      beforeLayout = null;
      renderLayouts();
      markDirty(false);
      setStatus('Dashboard saved.', 'pos', 3000);
      return true;
    }

    // ── Wiring ───────────────────────────────────────────────────────────
    function bind() {
      el('btnAddWidget').addEventListener('click', () => openAddWidget());
      el('layoutPicker').addEventListener('click', (e) => {
        const b = e.target.closest('[data-layout]');
        if (b) applyLayout(b.dataset.layout);
      });

      el('addBackdrop').addEventListener('click', (e) => {
        if (e.target.id === 'addBackdrop' || e.target.closest('#btnCloseAdd')) { closeAddWidget(); return; }
        if (e.target.closest('[data-act="back"]')) { renderReportList(); return; }
        const tab = e.target.closest('[data-report-tab]');
        if (tab) {
          activeReportTab = tab.dataset.reportTab;
          reportFilter = '';
          renderReportList();
          return;
        }
        const card = e.target.closest('[data-report]');
        if (card) {
          const report = reportsCache.find((r) => r.id === card.dataset.report);
          if (!report) return;
          if (picking && report.queries_run.length === 1) picking.choose(report, 0);
          else if ((report.queries_run || []).length === 1) addWidgetFromReport(report, 0);
          else renderQueryPicker(report);
          return;
        }
        const run = e.target.closest('[data-run]');
        if (run && pickedReport) { previewQuery(Number(run.dataset.run)); return; }
        const refine = e.target.closest('[data-refine]');
        if (refine && pickedReport) {
          const sql = (pickedReport.queries_run || [])[Number(refine.dataset.refine)] || '';
          window.location.href = '/v3/report-builder.html?sql=' + encodeURIComponent(sql)
            + '&from=' + encodeURIComponent(pickedReport.title);
          return;
        }
        const q = e.target.closest('[data-query-index]');
        if (q && pickedReport && picking) { picking.choose(pickedReport, Number(q.dataset.queryIndex)); return; }
        if (q && pickedReport) addWidgetFromReport(pickedReport, Number(q.dataset.queryIndex));
        const useAnswer = e.target.closest('[data-act="use-answer"]');
        if (useAnswer && pickedReport) addAnswerWidgetFromReport(pickedReport);
      });
      el('addBackdrop').addEventListener('input', (e) => {
        if (e.target.id !== 'reportSearch') return;
        reportFilter = e.target.value;
        renderReportList();
      });

      // Tile buttons are delegated off the grid: tiles are created and
      // destroyed by the renderer, so nothing can be bound to them directly.
      el('grid').addEventListener('click', (e) => {
        const tile = e.target.closest('.dw');
        if (!tile) return;
        const id = tile.dataset.widgetId;
        if (e.target.closest('[data-act="configure"]')) editor.open(id);
        else if (e.target.closest('[data-act="duplicate"]')) duplicateWidget(id);
        else if (e.target.closest('[data-act="remove"]')) removeWidget(id);
      });

      for (const id of ['dashName', 'dashDescription']) {
        el(id).addEventListener('input', () => markDirty());
      }
      el('dashVisibility').addEventListener('change', () => markDirty());
    }

    function removeWidget(id) {
      const w = runtime.getWidgets().find((x) => x.id === id);
      if (!w) return;
      if (!confirm(`Remove "${w.title || w.report_title || 'this widget'}" from the dashboard?`)) return;
      if (!w._new) deletedIds.add(id);
      runtime.removeWidget(id);
      markDirty();
      onWidgetsChange();
    }

    /**
     * Arrived from Ask SILO's "Save & open dashboard". The report already
     * exists; this adds it, recommends a visual from what the query actually
     * returns, and SAVES immediately -- the user came from another page and
     * has no reason to expect a Save button is still waiting on them.
     *
     * A declared multi-part report publishes one tile per named dataset.
     * A legacy SQL transcript still publishes only the suggested query.
     */
    async function addReportById(reportId) {
      const { data: report, error } = await sb.from('silo_chat_saved_reports_v')
        .select(REPORT_FIELDS)
        .eq('id', reportId).maybeSingle();
      if (error || !report) {
        setStatus('That report could not be found — it may have been deleted, or it is private to someone else.', 'neg', 6000);
        return false;
      }
      if (report.archived_at) {
        setStatus('This report is archived. Its creator can restore it from Reports → Archived before adding it to a dashboard.', 'neg', 6000);
        return false;
      }
      if (!(report.queries_run || []).length) {
        setStatus(`"${report.title}" has no stored SQL, so there is nothing for a widget to run.`, 'neg', 6000);
        return false;
      }
      const parts = window.SiloReportPreview?.declaredQueries(report);
      if (parts) {
        for (const part of parts) await addWidgetFromReport(report, part.index, { ...part, open: false });
      } else {
        await addWidgetFromReport(report, window.SiloReportBuilder.defaultQueryIndex(report.queries_run), { open: false });
      }
      const saved = await save();
      if (saved && parts) {
        setStatus(`Added "${report.title}" and saved all ${parts.length} results.`, 'pos', 9000);
      } else if (saved && report.queries_run.length > 1) {
        const shown = window.SiloReportBuilder.defaultQueryIndex(report.queries_run) + 1;
        setStatus(`Added "${report.title}" and saved. Query ${shown} is showing; open the tile to switch.`, 'info', 9000);
      }
      return saved;
    }

    bind();
    renderLayouts();
    // Fire and forget: the drill-through list is only read when someone
    // opens the Interactions tab, and a dashboard that fails to load its
    // sibling list should still be editable.
    loadDrillTargets().catch(() => {});
    return {
      save, isDirty, openAddWidget: () => openAddWidget(), closeTile: editor.close, tileDrawn: editor.drawn, escape, addReportById, addSection,
      duplicateWidget,
      /** A tile was dragged or resized: the arrangement is the person's own now. */
      arrangementChanged: (kind) => { if (kind === 'custom') beforeLayout = null; renderLayouts(); },
      renderLayouts,
      /** GridStack moved or resized something -- geometry is read at save
          time from grid.save(), so this only has to flip the dirty flag. */
      markLayoutDirty: () => markDirty(),
      /** A slicer moved while editing. Same deal: values are read from the
          runtime at save time, so this only flips the flag. */
      markFiltersDirty: () => markDirty(),
    };
  }

  // reportFieldsFor/REPORT_FIELDS are shared with the report preview
  // (?report=<id>) so a previewed tile is shaped exactly like an added one.
  global.SiloDashboardBuilder = { create, reportFieldsFor, REPORT_FIELDS };
})(window);
