/* One tile, open full size.
 *
 * The tile itself is lifted out of the board and into this page, so what is
 * being edited is the real one on its real data, over the rows it is drawn
 * from. A column heading puts that column on the chart. A measure is one more
 * column, built between the chart and the rows.
 *
 * Every control writes config and draws again at once. Cancel puts back what
 * was there when the tile was opened; Done keeps it, and the board's own Save
 * writes it. Two things are saved the moment they are made, because they
 * belong to the report and not to this tile: a measure, and what a column
 * means.
 */
(function (global) {
  'use strict';

  const esc = (s) => window.SiloChart.esc(s);
  const el = (id) => document.getElementById(id);
  const C = window.SiloChart;
  const Steps = window.SiloMeasureSteps;
  const Added = window.SiloAddedData;

  /* Picked by picture. Each icon is a 62x38 drawing in the button's own ink. */
  const VISUALS = [
    { id: 'table', label: 'Table', icon: '<path d="M4 4h54v6H4zM4 14h54v2H4zM4 21h54v2H4zM4 28h54v2H4z"/>' },
    { id: 'kpi', label: 'KPI', icon: '<path d="M8 12h30v14H8zM8 30h18v3H8z"/>' },
    { id: 'bar', label: 'Bar', icon: '<path d="M6 20h9v16H6zM20 10h9v26h-9zM34 15h9v21h-9zM48 4h9v32h-9z"/>' },
    { id: 'line', label: 'Line', icon: '<path d="M4 30L20 16l14 8L58 4v5L34 29 20 21 4 35z"/>' },
    { id: 'combo', label: 'Combo', icon: '<path opacity=".45" d="M6 20h9v16H6zM20 14h9v22h-9zM34 18h9v18h-9zM48 10h9v26h-9z"/><path d="M4 16L20 7l14 4L58 3v3L34 14 20 10 4 19z"/>' },
    { id: 'donut', label: 'Donut', icon: '<path fill-rule="evenodd" d="M31 2a17 17 0 100 34 17 17 0 000-34zm0 9a8 8 0 110 16 8 8 0 010-16z"/>' },
    { id: 'matrix', label: 'Matrix', icon: '<path d="M4 4h12v7H4zM19 4h12v7H19zM34 4h12v7H34zM4 14h12v7H4zM4 24h12v7H4z"/><path opacity=".35" d="M19 14h12v7H19zM34 14h12v7H34zM19 24h12v7H19zM34 24h12v7H34z"/>' },
    { id: 'heatmap', label: 'Heatmap', icon: '<path d="M4 4h12v9H4zM34 15h12v9H34zM19 26h12v9H19z"/><path opacity=".5" d="M19 4h12v9H19zM4 15h12v9H4zM34 26h12v9H34z"/><path opacity=".25" d="M34 4h12v9H34zM19 15h12v9H19zM4 26h12v9H4z"/>' },
    { id: 'waterfall', label: 'Waterfall', icon: '<path d="M4 12h9v24H4zM49 6h9v30h-9z"/><path opacity=".5" d="M19 6h9v8h-9zM34 6h9v5h-9z"/>' },
    { id: 'bubble', label: 'Bubble', icon: '<circle cx="16" cy="25" r="9"/><circle cx="37" cy="13" r="11" opacity=".6"/><circle cx="53" cy="28" r="5"/>' },
    { id: 'treemap', label: 'Treemap', icon: '<path d="M4 3h26v32H4zM32 3h26v17H32zM32 22h12v13H32zM46 22h12v13H46z"/>' },
    { id: 'range', label: 'Range', icon: '<path opacity=".5" d="M10 5h34v6H10zM20 16h34v6H20zM6 27h28v6H6z"/><path d="M24 2h3v12h-3zM38 13h3v12h-3zM16 24h3v12h-3z"/>' },
  ];

  // Offered only when the tile's report has answer text to show.
  const ANSWER_VISUAL = { id: 'answer', label: 'Answer', icon: '<path d="M6 6h50v3H6zM6 14h50v3H6zM6 22h50v3H6zM6 30h30v3H6z"/>' };

  /* Small on purpose: a table where six colours mean six things has no
     highlights at all. */
  const RULE_OPS = {
    gt: 'greater than', lt: 'less than', gte: 'at least', lte: 'at most',
    between: 'between', negative: 'is negative', positive: 'is positive',
    empty: 'is empty', contains: 'contains',
    lt_col: 'is below column', gt_col: 'is above column',
  };
  const AGG_LABEL = { sum: 'Total', avg: 'Average', min: 'Lowest', max: 'Highest', count: 'Count', none: 'Every row' };
  const SEMANTIC_LABEL = {
    currency: 'Money', count: 'Whole number', number: 'Number', percent: 'Percent', fraction: 'Percent, stored as 0 to 1',
    date: 'Date', category: 'Category', boolean: 'True or false', link: 'Link', image: 'Image',
  };
  const FORMATS = [['fraction', 'Percent'], ['number', 'Number'], ['count', 'Whole number'], ['currency', 'Money']];
  const TABS = [{ id: 'build', label: 'Build' }, { id: 'format', label: 'Format' }, { id: 'interactions', label: 'Interactions' }];

  /** Charts that draw several columns at once, and tiles that draw one. */
  const MANY = ['bar', 'line', 'combo'];
  const ONE = ['kpi', 'donut', 'treemap', 'matrix', 'heatmap', 'waterfall'];
  const ACROSS = { bar: 'Across', line: 'Across', combo: 'Across', donut: 'Slices', waterfall: 'Steps', bubble: 'One bubble per', range: 'One row per', treemap: 'Boxes', matrix: 'Across', heatmap: 'Across' };
  const ROWS_SHOWN = 200;
  const DRAFT = ' draft';

  /**
   * @param ctx { sb, runtime, setStatus, markDirty, isDirty, onWidgetsChange,
   *   resizeTile, pickReport, closePicker, saveToReport, drillTargets }
   */
  function create(ctx) {
    const { sb, runtime, setStatus, markDirty, onWidgetsChange } = ctx;
    let openId = null;
    let before = null;        // the tile as it was when it was opened
    let activeTab = 'build';
    let hadRows = false;
    const board = el('status').parentNode;
    let statusHome = null;    // where the page's message line goes back to
    /* The measure being written:
       { key, label, semantic, formatPicked, mode: 'steps'|'formula', steps, formula, inputs, edited } */
    let draft = null;
    let matching = null;      // the report being lined up with this tile

    const tile = () => runtime.getWidgets().find((x) => x.id === openId);
    const cfgOf = (w) => w.visual_config || {};
    const isAnswer = (w) => w.visual_type === 'answer';
    const isSection = (w) => w.visual_type === 'section';
    const labelOf = (w, name) => (runtime.metadataOf(w)[name] || {}).label || C.columnLabel(name, {});

    // ── Open and close ───────────────────────────────────────────────────
    function open(id) {
      if (openId) done();
      const w = runtime.getWidgets().find((x) => x.id === id);
      if (!w) return;
      openId = id;
      activeTab = 'build';
      const geo = runtime.layout().get(id) || {};
      before = {
        dirty: ctx.isDirty(), w: geo.w, h: geo.h,
        tile: { title: w.title, visual_type: w.visual_type, query_index: w.query_index, query_sql: w.query_sql,
          visual_config: JSON.parse(JSON.stringify(cfgOf(w))) },
      };
      el('inspector').classList.add('open');
      // The board behind takes no focus, and its messages are read up here.
      statusHome = el('status').nextSibling;
      el('inspector').querySelector('.v3-inspector-head').after(el('status'));
      el('silo-app').inert = true;
      if (!isSection(w)) runtime.mountTile(id, el('inspStage'));
      render();
      runtime.redraw(id);
      el('inspector').scrollTop = 0;
      el(isSection(w) ? 'inspTitle' : 'inspector').focus({ preventScroll: true });
    }

    function shut() {
      const id = openId;
      if (!id) return;
      dropDraft();
      openId = null;
      before = null;
      matching = null;
      runtime.unmountTile(id);
      el('silo-app').inert = false;
      board.insertBefore(el('status'), statusHome);
      el('inspector').classList.remove('open');
      const back = el('grid').querySelector(`.dw[data-widget-id="${CSS.escape(id)}"] [data-act="configure"]`);
      if (back) back.focus({ preventScroll: true });
    }

    function done() {
      if (!openId) return;
      const w = tile();
      const drafting = !!draft;
      shut();
      // Put back on the board at its own size, without the unfinished column.
      if (w && drafting) runtime.redraw(w.id);
    }

    async function cancel() {
      const w = tile();
      if (!w) { shut(); return; }
      const was = before;
      shut();
      runtime.updateWidget(w.id, was.tile);
      runtime.applyConstraints(w);
      if (was.w && was.h) ctx.resizeTile(w.id, was.w, was.h);
      onWidgetsChange();
      await runtime.rerenderWidget(w.id);
      if (!was.dirty) markDirty(false);
    }

    /** Escape leaves whatever is on top. True when there was something. */
    function escape() {
      if (!openId) return false;
      if (el('readyBackdrop').classList.contains('open')) { closeReady(); return true; }
      // Unfinished work is not thrown away by a stray key.
      if (!draft) done();
      return true;
    }

    /** The tile finished loading while its page was open. */
    function drawn(id) {
      if (id !== openId) return;
      const rows = runtime.rowsFor(id);
      if (!!(rows && rows.length) !== hadRows) render(); else renderRows();
    }

    function patch(change) {
      const w = tile();
      if (!w) return;
      runtime.updateWidget(w.id, { visual_config: { ...cfgOf(w), ...change } });
      markDirty();
      // Drawing a measure can bring the numbers it asks for on to the board.
      if (Object.keys(window.SiloMetrics.measuresFor(w)).length) { runtime.ensureParamDefaults(); onWidgetsChange(); }
      if (draft) showDraft(); else runtime.rerenderWidget(w.id);
      render();
    }

    // ── What the tile is drawing ─────────────────────────────────────────
    function reading(w) {
      const rows = runtime.rowsFor(w.id) || [];
      const view = runtime.viewOf(w);
      const prof = C.profileColumns(rows);
      const dims = C.dimensionsOf(prof);
      const meas = C.measuresOf(prof);
      const semantics = rows.length ? runtime.semanticsFor(view, rows) : {};
      const cfg = cfgOf(view);
      const names = prof.map((c) => c.name);
      const grid2d = ['matrix', 'heatmap'].includes(view.visual_type);
      const row = grid2d ? (names.includes(cfg.row_field) ? cfg.row_field : (dims[0] || {}).name) : null;
      const across = grid2d ? row
        : names.includes(cfg.x_field) && dims.some((d) => d.name === cfg.x_field) ? cfg.x_field : (dims[0] || {}).name || null;
      let active = [];
      if (MANY.includes(view.visual_type)) active = (Array.isArray(cfg.measures) && cfg.measures.length ? cfg.measures : [cfg.y_field]).filter((n) => names.includes(n));
      else if (view.visual_type === 'kpi') active = [cfg.y_field || (meas.length === 1 ? meas[0].name : null)].filter((n) => names.includes(n));
      else if (ONE.includes(view.visual_type)) active = [cfg.y_field].filter((n) => names.includes(n));
      if (!active.length && view.visual_type !== 'kpi' && (MANY.includes(view.visual_type) || ONE.includes(view.visual_type)) && meas.length) active = [meas[0].name];
      return { rows, view, cfg, prof, dims, meas, semantics, across, active };
    }

    // ── Page ─────────────────────────────────────────────────────────────
    function render() {
      const w = tile();
      if (!w) { shut(); return; }
      const page = el('inspector');
      const focused = page.contains(document.activeElement) ? document.activeElement.id : null;
      if (document.activeElement !== el('inspTitle')) el('inspTitle').value = w.title || '';
      el('inspTitle').placeholder = w.report_title || (isSection(w) ? 'Section' : 'Untitled');

      const tabs = isSection(w) ? ['build'] : isAnswer(w) ? ['build', 'interactions'] : TABS.map((t) => t.id);
      if (!tabs.includes(activeTab)) activeTab = 'build';
      el('inspectorTabs').hidden = tabs.length < 2;
      el('inspectorTabs').innerHTML = TABS.filter((t) => tabs.includes(t.id)).map((t) => `
        <button type="button" role="tab" class="rb-segmented-btn v3-insp-tab${t.id === activeTab ? ' is-active' : ''}"
                data-tab="${t.id}" aria-selected="${t.id === activeTab}">${t.label}</button>`).join('');

      const r = reading(w);
      hadRows = !!r.rows.length;
      page.dataset.kind = r.view.visual_type;
      page.classList.toggle('is-drafting', !!draft);
      el('btnCloseInspector').disabled = !!draft;
      el('inspStage').hidden = isSection(w);
      el('inspectorBody').innerHTML = activeTab === 'format' ? formatTab(w, r)
        : activeTab === 'interactions' ? interactionsTab(w) : buildTab(w, r);
      renderMeasure(w);
      renderRows();
      if (focused && el(focused) && document.activeElement !== el(focused)) el(focused).focus({ preventScroll: true });
    }

    const field = (label, inner) => `<label class="v3-fld"><span>${label}</span>${inner}</label>`;
    const choice = (id, options, attrs = '') => `<select class="bcn-field" id="${id}" ${attrs}>${options}</select>`;
    const opt = (value, label, selected) => `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
    const check = (id, label, on) => `<label class="rb-col${on ? ' is-on' : ''}"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} />${label}</label>`;
    const group = (label, inner) => `<div class="bcn-field-group v3-fmt"><span class="bcn-label">${label}</span>${inner}</div>`;

    function buildTab(w, r) {
      const { cfg, dims, meas, prof, across, active, semantics } = r;
      const type = w.visual_type;
      const pick = (id, label, list, selected, none) => field(label, choice(id,
        (none ? opt('', none, !selected) : '') + list.map((c) => opt(c.name, labelOf(w, c.name), c.name === selected)).join('')));
      const source = isSection(w) ? '' : `<span class="v3-source">${esc(w.report_title || 'Report unavailable')}${w.report_id
        ? ` <a class="v3-insp-source-edit" href="/v3/report-builder.html?id=${esc(w.report_id)}">Edit report</a>` : ''}</span>`;
      if (isSection(w)) {
        return field('Line under the heading', `<input class="bcn-field" id="inspNote" type="text" value="${esc(cfg.note || '')}" />`);
      }

      // A visual that cannot draw this result is shown, off, with the reason:
      // "needs two dimensions" on the tile is a worse place to learn it.
      const visuals = VISUALS.concat(w.report_answer ? [ANSWER_VISUAL] : []).map((v) => {
        const can = v.id === 'answer' || !r.rows.length ? { ok: true } : C.validateVisual(v.id, r.rows, cfgOf(w), semantics);
        const why = can.ok ? v.label : `${v.label}: ${can.reason}`;
        return `<label class="v3-visual-opt${type === v.id ? ' is-active' : ''}${can.ok ? '' : ' is-disabled'}" title="${esc(why)}">
          <input type="radio" name="visualType" value="${v.id}" ${type === v.id ? 'checked' : ''} ${can.ok ? '' : 'disabled'} />
          <svg viewBox="0 0 62 38" aria-hidden="true">${v.icon}</svg><span class="dw-sr-only">${esc(why)}</span></label>`;
      }).join('');
      const picker = `<div class="v3-visual-opts" role="radiogroup" aria-label="Visual">${visuals}</div>`;
      if (isAnswer(w)) return picker + source;

      const query = w.report_query_count > 1 ? field('Query', choice('inspQueryIndex',
        Array.from({ length: w.report_query_count }, (_, i) => opt(i, `${i + 1} of ${w.report_query_count}`, i === w.query_index)).join(''))) : '';
      if (!r.rows.length) return picker + query + source;

      const parts = [];
      const bubble = type === 'bubble' ? C.bubbleFields(prof, cfg) : null;
      const range = type === 'range' ? C.rangeFields(prof, cfg, semantics) : null;
      const grid2d = type === 'matrix' || type === 'heatmap';
      if (grid2d) {
        parts.push(pick('inspRow', 'Down', dims, across));
        const second = dims.some((d) => d.name === cfg.x_field) && cfg.x_field !== across ? cfg.x_field : (dims.find((d) => d.name !== across) || {}).name;
        parts.push(pick('inspX', 'Across', dims, second));
      } else if (ACROSS[type]) parts.push(pick('inspX', ACROSS[type], dims.length ? dims : prof, across));
      if (type === 'treemap') parts.push(pick('inspGroup', 'Group by', dims.filter((d) => d.name !== across), cfg.group_field, 'None'));
      if (bubble) {
        parts.push(pick('inspBubbleX', 'Left to right', meas, bubble.x), pick('inspBubbleY', 'Up', meas, bubble.y),
          pick('inspBubbleSize', 'Size', meas.filter((c) => c.name !== bubble.x && c.name !== bubble.y), bubble.size, 'All the same'));
      }
      if (range) {
        const names = { change: ['Before', 'After'], range: ['Low', 'High'] }[cfg.range_mode] || ['First value', 'Second value'];
        const ends = meas.filter((c) => range.eligible.includes(c.name));
        parts.push(field('Show', choice('inspRangeMode', opt('gap', 'Two values and the gap', true)
          + opt('change', 'Before and after', cfg.range_mode === 'change') + opt('range', 'Low, typical, high', cfg.range_mode === 'range'))));
        parts.push(pick('inspRangeFrom', names[0], meas, range.from), pick('inspRangeTo', names[1], ends, range.to));
        if (cfg.range_mode === 'range') parts.push(pick('inspRangeMid', 'Typical', ends.filter((c) => c.name !== range.to), range.mid, 'None'));
      }
      if (type === 'bar' && active.length === 1) {
        const sem = (n) => C.semanticOf(n, semantics, prof);
        const targets = meas.filter((c) => c.name !== active[0] && C.sameScale(sem(c.name), sem(active[0])));
        if (targets.length) parts.push(pick('inspTarget', 'Target', targets, targets.some((c) => c.name === cfg.target_field) ? cfg.target_field : '', 'None'));
        if (targets.some((c) => c.name === cfg.target_field)) {
          parts.push(field('Mark red', choice('inspTargetFlag', opt('', 'Below target', !cfg.target_flag)
            + opt('above', 'Above target', cfg.target_flag === 'above') + opt('none', 'Neither', cfg.target_flag === 'none'))));
        }
      }
      if (type === 'table') parts.push(pick('inspY', 'Sort by', meas, cfg.y_field, 'Nothing'));
      if (!['kpi', 'waterfall', 'bubble', 'treemap'].includes(type)) {
        const time = (dims.find((d) => d.name === across) || {}).type === 'date';
        const now = cfg.sort || 'desc';
        parts.push(field(type === 'table' ? 'Order' : 'Sort', choice('inspSort', [['none', 'In order'], ['desc', 'Highest first'], ['asc', 'Lowest first']]
          .concat(type === 'table' ? [] : [['x_asc', time ? 'Oldest first' : 'A to Z'], ['x_desc', time ? 'Newest first' : 'Z to A']])
          .map(([id, name]) => opt(id, name, now === id)).join(''))));
      }
      if (type !== 'table' && type !== 'bubble' && type !== 'range') {
        const agg = C.AGGREGATES.includes(cfg.aggregate) ? cfg.aggregate : C.defaultAggregate(active[0] ? semantics[active[0]] : null);
        parts.push(field('Combine rows', choice('inspAgg', C.AGGREGATES.map((a) => opt(a, AGG_LABEL[a], a === agg)).join(''))));
      }
      if (type !== 'kpi') parts.push(field('Show top', `<input class="bcn-field bcn-field--mono v3-short" id="inspLimit" type="number" min="0" step="1" placeholder="All" value="${Number(cfg.limit) || ''}" />`));

      const sets = Added.setsOf(w).map((s, i) => {
        const user = measureUsing(w, s.columns.map((c) => c.as));
        const by = s.on.map((p) => labelOf(w, p.base)).join(' and ');
        return `<span class="v3-set">${esc(s.title)}<small>by ${esc(by)}</small><button type="button" class="v3-x" data-set-remove="${i}"
          aria-label="Remove ${esc(s.title)}" ${user || draft ? `disabled title="${user ? `${esc(user)} uses it` : 'Save or cancel the measure first'}"` : ''}>×</button></span>`;
      }).join('');
      return picker + query + parts.join('')
        + `<button type="button" class="bcn-btn" id="btnAddData">+ Add data</button>${sets}${source}`;
    }

    function formatTab(w, r) {
      const { cfg, prof, dims, meas, semantics, across, active } = r;
      const type = w.visual_type;
      const name = (n) => esc(labelOf(w, n));
      const cols = (list, selected) => list.map((c) => opt(c.name, labelOf(w, c.name), c.name === selected)).join('');
      const out = [];
      const chart = ['bar', 'line', 'combo', 'donut'].includes(type);
      const grid2d = type === 'matrix' || type === 'heatmap';
      const lead = active[0] || (type === 'table' && meas[0] && meas[0].name);
      if (lead && !window.SiloMetrics.isMeasure(r.rows, lead)) {
        out.push(field(`${name(lead)} is`, choice('inspSemantic', window.SiloFieldSemantics.SEMANTICS.map((s) =>
          opt(s, SEMANTIC_LABEL[s] || s, semantics[lead] === s)).join(''), `data-field="${esc(lead)}"`)));
      }

      if ((chart || type === 'waterfall') && type !== 'donut') {
        // The box says what the chart is doing: a short single series prints
        // its values unless it is told not to.
        const shaped = r.rows.length ? C.shape(r.rows, cfg, semantics) : null;
        const on = C.valuesOnMarks(cfg, shaped, type);
        out.push(check('inspShowValues', 'Values on the chart', on));
      }
      if (type === 'bar') out.push(check('inspStacked', 'Stacked', !!cfg.stacked));
      if (type === 'kpi') {
        out.push(check('inspSpark', 'Trend line', !!cfg.sparkline), check('inspAbbrev', 'Shorten the number', !!cfg.abbreviate));
        out.push(field('Compare with', choice('inspCompare', opt('', 'Nothing', !cfg.compare && !cfg.compare_field)
          + opt('__prev', 'The row before', cfg.compare === 'previous_row') + cols(meas.filter((c) => c.name !== active[0]), cfg.compare_field))));
        out.push(field('Comparison label', `<input class="bcn-field" id="inspCompareLabel" value="${esc(cfg.compare_label || '')}" />`));
      }
      if (type === 'line' || type === 'bar') {
        out.push(field('Small charts', choice('inspSplit', opt('', 'No', !cfg.split)
          + (active.length > 1 ? opt('measures', 'One per measure', cfg.split === 'measures') : '')
          + dims.filter((d) => d.name !== across).map((d) => opt(d.name, `One per ${labelOf(w, d.name)}`, cfg.split === d.name)).join(''))));
      }
      if (chart || type === 'waterfall' || grid2d) out.push(field('Axis label', `<input class="bcn-field" id="inspAxisLabel" type="text" value="${esc(cfg.axis_label || '')}" />`));
      if (chart && active.length > 1) {
        const lines = type === 'line' || (type === 'combo' && (cfg.line_measures || []).length && active.every((m) => cfg.line_measures.includes(m)));
        out.push(field('Legend', choice('inspLegend', opt('', lines ? 'Names at the line ends' : 'Above the chart', !cfg.legend)
          + (lines ? opt('on', 'Above the chart', cfg.legend === 'on') : '') + opt('off', 'Off', cfg.legend === 'off'))));
      }
      if (type === 'combo' && active.length > 1) {
        const named = (cfg.line_measures || []).filter((m) => active.includes(m));
        const isLine = (m, i) => (named.length ? named.includes(m) : i > 0);
        out.push(group('Drawn as a line', `<div class="v3-measures">${active.map((m, i) => `
          <label class="rb-col${isLine(m, i) ? ' is-on' : ''}"><input type="checkbox" data-line-measure="${esc(m)}" ${isLine(m, i) ? 'checked' : ''} />${name(m)}</label>`).join('')}</div>`));
      }
      if (type === 'bubble') {
        const f = C.bubbleFields(prof, cfg);
        const area = cfg.area || {};
        out.push(group('Shaded area', `<input class="bcn-field" type="text" data-area="label" value="${esc(area.label || '')}" placeholder="Label" aria-label="Shaded area label" />
          ${[['x', f.x], ['y', f.y]].map(([k, n]) => `<div class="v3-area-row"><span>${n ? name(n) : ''}</span>${['min', 'max'].map((end) =>
            `<input class="bcn-field bcn-field--mono" type="number" step="any" data-area="${k}_${end}" value="${esc(area[`${k}_${end}`] ?? '')}"
              placeholder="${end}" aria-label="${n ? name(n) : ''} ${end}" />`).join('')}</div>`).join('')}`));
      }
      if (type === 'table' || grid2d) {
        out.push(field('Totals', choice('inspTotals', opt('', 'None', !cfg.totals) + opt('row', type === 'table' ? 'Bottom row' : 'Row', cfg.totals === 'row')
          + (grid2d ? opt('column', 'Column', cfg.totals === 'column') + opt('both', 'Both', cfg.totals === 'both') : ''))));
      }
      if (type === 'table') out.push(tableFormat(w, r, cols, name));
      return out.join('');
    }

    function tableFormat(w, r, cols, name) {
      const { cfg, prof, meas } = r;
      const summary = cfg.table_layout === 'summary';
      const bars = Array.isArray(cfg.bar_columns) ? cfg.bar_columns : [];
      const rules = Array.isArray(cfg.rules) ? cfg.rules : [];
      const order = Array.isArray(cfg.columns) && cfg.columns.length > 1 ? cfg.columns.filter((n) => prof.some((c) => c.name === n)) : [];
      return field('Show as', choice('inspTableLayout', opt('', 'Table', !summary) + opt('summary', 'Cards', summary)))
        + (summary ? field('Card heading', choice('inspSummaryHeading', opt('', 'First column', !cfg.summary_heading) + cols(prof, cfg.summary_heading))) : '')
        + (!summary && meas.length ? group('Bars in cells', `<div class="v3-measures">${meas.map((c) => `
            <label class="rb-col${bars.includes(c.name) ? ' is-on' : ''}"><input type="checkbox" data-col-bar="${esc(c.name)}" ${bars.includes(c.name) ? 'checked' : ''} />${name(c.name)}</label>`).join('')}</div>`) : '')
        + (!summary && bars.length > 1 ? field('Bar scale', choice('inspBarScale', opt('', 'Shared', cfg.bar_scale !== 'own') + opt('own', 'One per column', cfg.bar_scale === 'own'))) : '')
        + (order.length ? group('Column order', `<div class="v3-col-order">${order.map((n, i) => `<span class="v3-col-chip">
            <button type="button" class="v3-col-move" data-col-move="${esc(n)}" data-dir="-1" ${i ? '' : 'disabled'} aria-label="Move ${name(n)} left">◀</button>${name(n)}
            <button type="button" class="v3-col-move" data-col-move="${esc(n)}" data-dir="1" ${i < order.length - 1 ? '' : 'disabled'} aria-label="Move ${name(n)} right">▶</button></span>`).join('')}</div>`) : '')
        + group('Color a cell when', `${rules.length ? `<div class="v3-rules">${rules.map((x, i) => `<div class="v3-rule" data-rule="${i}">
              <span class="v3-rule-text">${name(x.col)} ${esc(RULE_OPS[x.op] || x.op)}${x.op === 'between' ? ` ${esc(x.value)}–${esc(x.value2)}`
                : /_col$/.test(x.op) ? ` ${name(x.value)}` : (x.value !== undefined && x.value !== '' ? ` ${esc(x.value)}` : '')} → ${esc({ pos: 'green', warn: 'amber', neg: 'red' }[x.tone] || x.tone)}</span>
              <button type="button" class="dw-icon-btn" data-rule-remove="${i}" aria-label="Remove rule">✕</button></div>`).join('')}</div>` : ''}
            <div class="v3-rule-add">
              ${choice('ruleCol', cols(prof), 'aria-label="Column"')}
              ${choice('ruleOp', Object.entries(RULE_OPS).map(([k, v]) => opt(k, v)).join(''), 'aria-label="Test"')}
              <input class="bcn-field bcn-field--mono" id="ruleValue" type="text" placeholder="Value" aria-label="Value" />
              ${choice('ruleValueCol', cols(meas, (meas[1] || meas[0] || {}).name), 'aria-label="Compare with column" hidden')}
              ${choice('ruleTone', opt('pos', 'green') + opt('warn', 'amber') + opt('neg', 'red'), 'aria-label="Color"')}
              <button type="button" class="bcn-btn bcn-btn--ghost" id="btnAddRule">Add</button>
            </div>`);
    }

    function interactionsTab(w) {
      const cfg = cfgOf(w);
      const mine = runtime.widgetParamKeys(w.id);
      const board = runtime.parameterDeclarations().filter((d) => !d.conflict);
      const follows = board.filter((d) => mine.includes(d.key));
      const not = board.filter((d) => !mine.includes(d.key) && d.filters !== false);
      const names = (list) => list.map((d) => esc(d.label)).join(', ');
      const filters = group('Dashboard filters', `<div class="v3-follows">${follows.length ? `<span>Follows ${names(follows)}</span>` : ''}
        ${not.length ? `<span class="v3-insp-hint--warn">Not filtered by ${names(not)}</span>` : ''}${board.length ? '' : '<span>None on this dashboard</span>'}</div>`);
      if (isAnswer(w)) return filters;
      return field('Clicking a value filters', choice('inspCrossFilter', opt('', 'Nothing', !cfg.cross_filter)
          + board.map((d) => opt(d.key, d.label, cfg.cross_filter === d.key)).join('')))
        + field('and opens', choice('inspDrillTo', opt('', 'Nothing', !cfg.drill_to)
          + ctx.drillTargets().map((d) => opt(d.id, d.name, cfg.drill_to === d.id)).join('')))
        + (cfg.drill_to ? field('filtered by', choice('inspDrillKey', opt('', 'The current filters', !cfg.drill_key)
          + board.map((d) => opt(d.key, d.label, cfg.drill_key === d.key)).join(''))) : '')
        + filters;
    }

    // ── Rows ─────────────────────────────────────────────────────────────
    const print = (v, semantic) => (v === null || v === undefined ? '–' : C.formatValue(v, semantic));

    /** The rows under the chart, rolled up the way the chart rolls them up. */
    function grouped(r) {
      const { rows, view, cfg, meas, semantics, across, active } = r;
      const names = active.concat(meas.map((c) => c.name).filter((n) => !active.includes(n)));
      const single = active.length === 1 && C.AGGREGATES.includes(cfg.aggregate) && cfg.aggregate !== 'none' ? cfg.aggregate : null;
      const M = window.SiloMetrics;
      const totals = Object.fromEntries(names.map((n) => [n, M.aggregate(rows, n, semantics[n], { aggregate: n === active[0] && single ? single : 'sum' }).value]));
      if (!across || !names.length) return { points: [], totals };
      const sort = MANY.includes(view.visual_type) || ['donut', 'range'].includes(view.visual_type) ? cfg.sort : view.visual_type === 'treemap' ? 'desc' : 'none';
      const base = { x_field: across, sort, limit: 0, aggregate: cfg.aggregate === 'none' ? 'none' : undefined };
      const placed = Added.placeable(rows, [across]);
      const one = single ? C.shape(placed, { ...base, measures: active, aggregate: single }, semantics) : null;
      const all = C.shape(placed, { ...base, measures: names, sort: one ? 'none' : sort }, semantics);
      if (!all) return { points: [], totals };
      if (!one) return { points: all.points, totals };
      const at = new Map(all.points.map((p) => [String(p.label), p]));
      return { totals, points: one.points.map((p) => ({ label: p.label, values: { ...(at.get(String(p.label)) || {}).values, ...p.values } })) };
    }

    function renderRows() {
      const w = tile();
      const box = el('inspRows');
      if (!w) return;
      const r = reading(w);
      const type = w.visual_type;
      box.hidden = !r.rows.length || isAnswer(w) || isSection(w);
      if (box.hidden) { box.innerHTML = ''; return; }
      const formulas = window.SiloMetrics.measuresFor(w);
      const draftKey = draft ? draft.key || DRAFT : null;
      const editable = (n) => !draft && formulas[n] && formulas[n].source === 'measure';
      const name = (n) => esc(n === draftKey ? draft.label.trim() || 'New measure' : labelOf(w, n));
      const edit = (n) => (editable(n) ? `<button type="button" class="v3-edit" data-ms-edit="${esc(n)}" aria-label="Edit ${name(n)}">Edit</button>` : '');
      const add = '<button type="button" class="v3-new" data-ms-new>+ New measure</button>';

      // A table is its own rows, so what is under it is only which columns show.
      if (type === 'table') {
        const chosen = Array.isArray(r.cfg.columns) && r.cfg.columns.length ? r.cfg.columns : r.prof.map((c) => c.name);
        box.innerHTML = `<div class="v3-cols">${r.prof.filter((c) => c.name !== DRAFT).map((c) => `<span class="v3-col">
          <button type="button" class="v3-tog" data-col-show="${esc(c.name)}" aria-pressed="${chosen.includes(c.name)}" ${draft ? 'disabled' : ''}><i></i>${name(c.name)}</button>${edit(c.name)}</span>`).join('')}${draft ? '' : add}</div>`;
        return;
      }

      const palette = C.theme().palette;
      const cols = r.meas.map((c) => c.name).filter((n) => n !== draftKey).concat(draftKey ? [draftKey] : []);
      const toggles = !draft && (MANY.includes(type) || ONE.includes(type));
      const { points, totals } = grouped(r);
      const head = cols.map((n) => {
        const at = r.active.indexOf(n);
        const swatch = `<i${at >= 0 ? ` style="background:${palette[at % palette.length]};border-color:${palette[at % palette.length]}"` : ''}></i>`;
        const label = toggles ? `<button type="button" class="v3-tog" data-measure="${esc(n)}" aria-pressed="${at >= 0}">${swatch}${name(n)}</button>`
          : `<span class="v3-tog">${MANY.includes(type) || ONE.includes(type) || draft ? swatch : ''}${name(n)}</span>`;
        return `<th class="${n === draftKey ? 'is-draft' : ''}" scope="col"><span class="v3-col">${label}${edit(n)}</span></th>`;
      }).join('');
      const cells = (values) => cols.map((n) => `<td class="${n === draftKey ? 'is-draft' : ''}">${esc(print(values[n], r.semantics[n]))}</td>`).join('');
      box.innerHTML = `<table><thead><tr><th scope="col">${r.across ? name(r.across) : ''}</th>${head}<th class="v3-add">${draft ? '' : add}</th></tr></thead>
        <tbody>${points.slice(0, ROWS_SHOWN).map((p) => `<tr><th scope="row">${p.label === null || p.label === undefined || p.label === '' ? '—' : esc(p.label)}</th>${cells(p.values)}<td></td></tr>`).join('')}</tbody>
        <tfoot><tr><th scope="row">Total</th>${cells(totals)}<td></td></tr></tfoot></table>
        ${points.length > ROWS_SHOWN ? `<p class="v3-rows-more">First ${ROWS_SHOWN} of ${points.length.toLocaleString()}</p>` : ''}`;
    }

    function toggleColumn(n) {
      const w = tile();
      const { active } = reading(w);
      if (ONE.includes(w.visual_type)) { patch({ y_field: n }); return; }
      const next = active.includes(n) ? active.filter((x) => x !== n) : active.concat(n);
      // A chart always draws something. y_field follows the first measure so a
      // KPI or a donut picks up where the chart left off.
      if (!next.length) return;
      patch({ measures: next, y_field: next[0] });
    }

    function toggleTableColumn(n) {
      const { cfg, prof } = reading(tile());
      const every = prof.map((c) => c.name);
      // From what shows now, so hiding one never reorders or drops the rest.
      const now = Array.isArray(cfg.columns) && cfg.columns.length ? cfg.columns.slice() : every;
      const next = now.includes(n) ? now.filter((x) => x !== n)
        : Array.isArray(cfg.columns) && cfg.columns.length ? now.concat(n) : every;
      if (next.length) patch({ columns: next });
    }

    // ── Measures ─────────────────────────────────────────────────────────
    function measureContext(w) {
      const rows = runtime.rowsFor(w.id) || [];
      const formulas = window.SiloMetrics.measuresFor(w);
      const written = (n) => formulas[n] && formulas[n].source === 'measure';
      return {
        rows, formulas, semantics: runtime.semanticsFor(w, rows),
        columns: C.profileColumns(rows).filter((c) => c.name !== DRAFT && !written(c.name)),
        mine: Object.keys(formulas).filter(written),
        inputs: window.SiloReportParams.declarationsOf(w).filter((d) => d.type === 'number'),
      };
    }

    /** The first measure that reads one of these columns, by name. */
    function measureUsing(w, names) {
      const formulas = window.SiloMetrics.measuresFor(w);
      const hit = Object.keys(formulas).find((k) => readsColumn(formulas, formulas[k].formula, names));
      return hit ? formulas[hit].label || hit : null;
    }
    function readsColumn(formulas, formula, names, seen = []) {
      const f = window.SiloFormula.parse(formula);
      return !f.error && f.names.some((n) => {
        if (names.includes(n)) return true;
        const k = window.SiloMetrics.keyNamed(formulas, n);
        return k && !seen.includes(k) && readsColumn(formulas, formulas[k].formula, names, seen.concat(k));
      });
    }

    /** The inputs a draft brings with it: its own numbers that are used. */
    function newInputs() {
      if (!draft) return [];
      const steps = draft.mode === 'steps' ? draft.steps.filter((s) => s.isNew).map((s) => ({ key: s.input, label: s.label.trim(), type: 'number', default: String(s.value) })) : [];
      return draft.inputs.filter((i) => !steps.some((s) => s.key === i.key)).concat(steps);
    }

    /** Give each new number a name of its own, taken from what it is called. */
    function nameInputs(w) {
      const taken = window.SiloReportParams.declarationsOf(w).concat(draft.inputs).map((d) => d.key);
      for (const s of draft.steps || []) {
        if (!s.isNew) continue;
        s.input = freeKey(s.label.trim() || 'number', taken);
        taken.push(s.input);
      }
    }

    /** What the draft says, and the one thing it still needs. */
    function readDraft(w) {
      const c = measureContext(w);
      const inputs = newInputs();
      if (draft.mode === 'steps') {
        const gap = draft.steps.find((s) => !Steps.filled(s));
        if (gap) return { c, inputs, need: gap.field !== undefined ? 'Pick a column' : 'Type the number' };
        const unnamed = draft.steps.find((s) => s.isNew && !s.label.trim());
        if (unnamed) return { c, inputs, need: 'Name the number' };
        draft.formula = Steps.toFormula(draft.steps);
      }
      const checked = window.SiloMetrics.checkFormula(draft.formula, { key: draft.key || undefined, columns: c.columns, measures: c.formulas,
        semantics: c.semantics, inputs: c.inputs.concat(inputs).map((i) => i.key) });
      if (checked.error) return { c, inputs, need: checked.error };
      const label = draft.label.trim();
      const same = (n) => String(n).toLowerCase() === label.toLowerCase();
      const taken = c.columns.some((x) => same(x.name) || same(labelOf(w, x.name))) || c.mine.some((k) => k !== draft.key && same(c.formulas[k].label || k));
      return { c, inputs, checked, need: !label ? 'Name the measure' : taken ? 'That name is already used here' : null };
    }

    /** Draw the tile with the draft in it, over whatever it is set to show. */
    function showDraft() {
      const w = tile();
      const state = readDraft(w);
      const key = draft.key || DRAFT;
      if (state.checked) {
        if (!draft.formatPicked) draft.semantic = FORMATS.some(([id]) => id === state.checked.semantic) ? state.checked.semantic : 'number';
        draft.drawn = { parameters: state.inputs, measures: { [key]: { semantic: draft.semantic, source: 'measure', label: draft.label.trim() || 'New measure', formula: draft.formula.trim() } } };
      }
      // While a step is unfinished the last answer stays up, on the tile as it is set now.
      if (!draft.drawn) return state;
      const cfg = cfgOf(w);
      // Read without the last look, or a control moved since stays where it was.
      runtime.updateWidget(w.id, { preview: undefined });
      const { across } = reading(w);
      const many = MANY.includes(w.visual_type);
      let look;
      if (w.visual_type === 'kpi') look = { config: { y_field: key, compare: undefined, compare_field: undefined } };
      else if (w.visual_type === 'table') look = { config: Array.isArray(cfg.columns) && cfg.columns.length ? { columns: cfg.columns.filter((n) => n !== key).concat(key) } : {} };
      else {
        look = { visual_type: many ? undefined : 'bar',
          config: { x_field: across, measures: [key], y_field: key, split: undefined, target_field: undefined, line_measures: undefined, axis_label: undefined, limit: 0,
            ...(many ? null : { sort: 'none', aggregate: undefined }) } };
      }
      runtime.updateWidget(w.id, { preview: { ...look, ...draft.drawn } });
      runtime.redraw(w.id);
      return state;
    }

    function dropDraft() {
      draft = null;
      const w = tile();
      if (w && w.preview) runtime.updateWidget(w.id, { preview: undefined });
    }

    function startDraft(d) {
      const w = tile();
      draft = { key: null, label: '', semantic: 'number', formatPicked: false, mode: 'steps', steps: [{ agg: 'sum', field: '', where: null }], formula: '', inputs: [], ...d };
      if (draft.mode === 'steps') nameInputs(w);
      showDraft();
      render();
      const name = el('msName');
      if (name) { name.focus({ preventScroll: true }); name.select(); }
      el('inspMeasure').scrollIntoView({ block: 'nearest' });
    }

    function endDraft() {
      const w = tile();
      dropDraft();
      runtime.redraw(w.id);
      render();
    }

    /** The draft changed: draw it, and repaint everything but the boxes being typed in. */
    function draftChanged({ whole } = {}) {
      const w = tile();
      if (draft.mode === 'steps') nameInputs(w);
      const state = showDraft();
      if (whole) renderMeasure(w, state);
      paintNeed(state);
      renderRows();
    }

    function paintNeed(state) {
      const need = el('msNeed');
      if (!need) return;
      need.textContent = state.need || '';
      document.querySelector('[data-ms-save]').disabled = !!state.need;
      el('msFormat').value = draft.semantic;
    }

    function renderMeasure(w, known) {
      const box = el('inspMeasure');
      box.hidden = !draft;
      if (!draft) { box.innerHTML = ''; return; }
      const focused = box.contains(document.activeElement) ? document.activeElement.id : null;
      const state = known || readDraft(w);
      const asSteps = draft.mode === 'steps' || Steps.fromFormula(draft.formula) || !draft.formula.trim();
      box.innerHTML = `
        <div class="v3-maker-head">
          <input class="bcn-field v3-maker-name" id="msName" type="text" maxlength="60" value="${esc(draft.label)}" placeholder="Name" aria-label="Measure name" />
          <span class="v3-need" id="msNeed" role="status" aria-live="polite"></span>
          ${choice('msFormat', FORMATS.map(([id, label]) => opt(id, label, id === draft.semantic)).join(''), 'aria-label="Show as"')}
          <div class="rb-segmented">
            <button type="button" class="rb-segmented-btn${draft.mode === 'steps' ? ' is-active' : ''}" data-ms-mode="steps" aria-pressed="${draft.mode === 'steps'}"
              ${asSteps ? '' : 'disabled title="This formula does more than steps can show"'}>Steps</button>
            <button type="button" class="rb-segmented-btn${draft.mode === 'formula' ? ' is-active' : ''}" data-ms-mode="formula" aria-pressed="${draft.mode === 'formula'}">Formula</button>
          </div>
          ${draft.key ? '<button type="button" class="bcn-btn bcn-btn--ghost" data-ms-delete>Delete</button>' : ''}
          <button type="button" class="bcn-btn bcn-btn--ghost" data-ms-cancel>Cancel</button>
          <button type="button" class="bcn-btn bcn-btn--primary" data-ms-save>Save measure</button>
        </div>
        ${draft.mode === 'steps' ? stepsHtml(w, state.c) : formulaHtml(w, state.c)}`;
      paintNeed(state);
      if (focused && el(focused)) el(focused).focus({ preventScroll: true });
    }

    function stepsHtml(w, c) {
      const numbers = c.columns.filter((x) => x.type === 'number').map((x) => [x.name, labelOf(w, x.name)])
        .concat(c.mine.filter((k) => k !== draft.key).map((k) => [c.formulas[k].label || k, c.formulas[k].label || k]));
      const isColumn = (n) => c.columns.some((x) => x.name === n);
      const splits = splitsOf(c);
      const inputLabel = (k) => (c.inputs.concat(draft.inputs).find((i) => i.key === k) || {}).label || k;
      const gap = draft.steps.findIndex((s) => !Steps.filled(s));
      const step = (s, i) => {
        const op = i ? choice(`st-${i}-op`, Steps.OPS.map(([id, label]) => opt(id, label, id === s.op)).join(''), 'data-st="op" aria-label="Then"') : '';
        let inner;
        if (s.input !== undefined) {
          inner = s.isNew ? `<input class="bcn-field" id="st-${i}-label" data-st="label" type="text" maxlength="40" value="${esc(s.label)}" aria-label="What the number is" />
              <input class="bcn-field bcn-field--mono v3-short" id="st-${i}-value" data-st="value" type="number" step="any" value="${esc(s.value)}" aria-label="Number" />`
            : `<b class="v3-word">${esc(inputLabel(s.input))}</b>`;
        } else if (s.field === undefined) {
          inner = `<input class="bcn-field bcn-field--mono v3-short" id="st-${i}-number" data-st="number" type="number" step="any" value="${esc(s.number)}" aria-label="Number" />`;
        } else {
          // A measure already says how it is worked out for a group.
          const aggs = !s.field || isColumn(s.field) ? Steps.AGGS : Steps.AGGS.filter(([id]) => id === 'sum' || id === 'total');
          inner = choice(`st-${i}-agg`, aggs.map(([id, label]) => opt(id, !s.field || isColumn(s.field) || id !== 'sum' ? label : 'Value', id === s.agg)).join(''), 'data-st="agg" aria-label="How to combine"')
            + choice(`st-${i}-field`, (s.field ? '' : opt('', 'Pick a column', true)) + numbers.map(([id, label]) => opt(id, label, id === s.field)).join(''), `data-st="field" aria-label="Column" class="bcn-field${s.field ? '' : ' is-empty'}"`);
          const dims = s.field && Added.isAddedColumn(c.rows, s.field) ? [] : splits;
          if (s.where) {
            const values = (splits.find((d) => d.name === s.where.field) || {}).values || [];
            inner += `<span class="v3-word">where</span>${choice(`st-${i}-wfield`, dims.map((d) => opt(d.name, labelOf(w, d.name), d.name === s.where.field)).join(''), 'data-st="wfield" aria-label="Where column"')}
              <span class="v3-word">is</span>${choice(`st-${i}-wvalue`, (values.includes(s.where.value) ? values : [s.where.value].concat(values)).map((v) => opt(v, v, v === s.where.value)).join(''), 'data-st="wvalue" aria-label="Where value"')}
              <button type="button" class="v3-x" data-st-unwhere aria-label="Remove where">×</button>`;
          } else if (dims.length) inner += '<button type="button" class="v3-link" data-st-where>+ where</button>';
        }
        const drop = draft.steps.length > 1 ? `<button type="button" class="v3-x v3-x--step" data-st-remove aria-label="Remove step ${i + 1}">×</button>` : '';
        return `<div class="v3-step-row" data-step="${i}">${op}<div class="v3-step${i === gap ? ' is-gap' : ''}">${inner}${drop}</div></div>`;
      };
      return `<div class="v3-steps">${draft.steps.map(step).join('')}
        <button type="button" class="v3-link" data-st-add="column">+ Column</button><button type="button" class="v3-link" data-st-add="number">+ Number</button></div>`;
    }

    /** Text columns a step can be narrowed by, with the values they hold. */
    function splitsOf(c) {
      const own = Added.ownRows(c.rows);
      return c.columns.filter((x) => x.type === 'string' && x.distinct > 1 && !Added.isAddedColumn(c.rows, x.name)).map((x) => ({ name: x.name,
        // A quote cannot be written inside a formula's own quotes.
        values: Array.from(new Set(own.map((r) => r[x.name]).filter((v) => typeof v === 'string' && v.trim() && !v.includes('"')))).sort().slice(0, 500) }))
        .filter((d) => d.values.length > 1);
    }

    function formulaHtml(w, c) {
      const F = window.SiloFormula;
      const chip = (text, insert) => `<button type="button" class="v3-chip" data-ms-insert="${esc(insert)}">${esc(text)}</button>`;
      return `<div class="v3-formula">
          <textarea class="bcn-field bcn-field--mono" id="msFormula" rows="2" spellcheck="false" aria-label="Formula">${esc(draft.formula)}</textarea>
          <div class="v3-chips" aria-label="Insert">
            ${c.columns.filter((x) => x.type === 'number').map((x) => chip(labelOf(w, x.name), F.nameIn(x.name))).join('')}
            ${c.mine.filter((k) => k !== draft.key).map((k) => chip(c.formulas[k].label || k, F.nameIn(c.formulas[k].label || k))).join('')}
            ${c.inputs.concat(draft.inputs).map((i) => chip(i.label, `{{${i.key}}}`)).join('')}
          </div>
          <div class="v3-chips" aria-label="Functions">
            ${['sum', 'average', 'min', 'max', 'count', 'total', 'if', 'round'].map((f) => chip(`${f}( )`, `${f}(`)).join('')}
            ${splitsOf(c).slice(0, 4).map((d) => chip(`where ${labelOf(w, d.name)}`, `, ${F.nameIn(d.name)} = "`)).join('')}
          </div>
          <div class="v3-measure-input">
            <input class="bcn-field" id="msInputName" type="text" maxlength="40" placeholder="New number" aria-label="Number name" />
            <input class="bcn-field bcn-field--mono" id="msInputValue" type="number" step="any" placeholder="Value" aria-label="Starting value" />
            <button type="button" class="bcn-btn bcn-btn--ghost" data-ms-input>Add</button>
          </div></div>`;
    }

    // ── Ready-made ───────────────────────────────────────────────────────
    function readyMeasures(w) {
      const c = measureContext(w);
      const M = window.SiloMetrics;
      const sets = Added.setsOf(w);
      const groupOf = (n) => { const i = sets.findIndex((s) => s.columns.some((x) => x.as === n)); return i < 0 ? 'own' : `set${i}`; };
      const columns = c.columns.filter((x) => x.type === 'number' && ['currency', 'count'].includes(c.semantics[x.name]) && !M.isRatio(x.name, c.semantics[x.name]))
        .map((x) => ({ name: x.name, label: labelOf(w, x.name), semantic: c.semantics[x.name], group: groupOf(x.name) }));
      const { active, across } = reading(w);
      const main = (columns.find((x) => active.includes(x.name) && x.semantic === 'currency') || {}).name;
      const lead = columns.find((x) => x.name === main) || columns.find((x) => x.semantic === 'currency') || columns[0];
      const own = Added.ownRows(c.rows);
      let split = null;
      const text = lead && lead.group === 'own' ? splitsOf(c).find((d) => d.values.length <= 8) : null;
      if (text) {
        const totals = text.values.map((v) => [v, M.aggregate(own.filter((r) => r[text.name] === v), lead.name, lead.semantic).value || 0]).sort((a, b) => b[1] - a[1]);
        split = { field: text.name, value: totals[0][0], label: totals[0][0] };
      }
      const list = Steps.readyMade({ columns, main, split });
      const rows = M.withMeasures(c.rows, Object.fromEntries(list.map((m, i) => [` ready${i}`, { formula: Steps.toFormula(m.steps) }])), { columns: c.columns, semantics: c.semantics });
      // A share of the total is 100% of everything, so it is shown for one group.
      let top = null;
      if (across && lead) {
        const groups = new Map();
        for (const r of Added.placeable(rows, [across])) { const k = r[across]; groups.set(k, (groups.get(k) || []).concat(r)); }
        for (const [k, rs] of groups) { const v = M.aggregate(rs, lead.name, lead.semantic).value; if (v !== null && (!top || v > top.v)) top = { label: k, rows: rs, v }; }
      }
      return list.map((m, i) => {
        const share = m.steps.some((s) => s.agg === 'total');
        if (share && !top) return null;
        const v = M.aggregate(share ? top.rows : rows, ` ready${i}`, m.semantic).value;
        return v === null ? null : { ...m, answer: print(v, m.semantic), of: share ? String(top.label) : '' };
      }).filter(Boolean);
    }

    let ready = [];
    function openReady() {
      const w = tile();
      ready = readyMeasures(w);
      if (!ready.length) { startDraft({}); return; }
      el('readyBody').innerHTML = `<div class="v3-ready">${ready.map((m, i) => `
        <button type="button" data-ready="${i}"><span>${esc(m.label)}</span><b>${esc(m.answer)}</b>${m.of ? `<small>${esc(m.of)}</small>` : ''}</button>`).join('')}
        <button type="button" data-ready="blank"><span>Start blank</span><b>+</b></button></div>`;
      el('readyBackdrop').classList.add('open');
      el('readyBody').querySelector('button').focus();
    }
    function closeReady() { el('readyBackdrop').classList.remove('open'); }

    // ── Saving a measure ─────────────────────────────────────────────────
    async function saveMeasure() {
      const w = tile();
      const d = draft;
      const state = readDraft(w);
      if (state.need) { paintNeed(state); return; }
      const { c, checked } = state;
      const label = d.label.trim();
      // The key never changes after this: tiles point at it.
      const key = d.key || freeKey(label, c.columns.map((x) => x.name).concat(Object.keys(c.formulas)));
      const old = d.key ? c.formulas[d.key].label : null;
      const entry = { semantic: d.semantic, source: 'measure', label, formula: d.formula.trim() };
      const inputs = state.inputs.filter((i) => checked.inputs.includes(i.key));
      const write = (md, params) => {
        md[key] = entry;
        // Measures that name this one by its old name follow the new one.
        if (old && old !== label) {
          for (const m of Object.values(md)) if (m && m.source === 'measure' && m !== entry) m.formula = window.SiloFormula.rename(m.formula, old, label);
        }
        for (const i of inputs) if (!params.some((p) => p.key === i.key)) params.push(i);
      };
      // A column from another report exists on this tile only, and so does a
      // measure that reads one.
      const local = readsColumn(c.formulas, entry.formula, Added.setsOf(w).flatMap((s) => s.columns.map((x) => x.as)));
      await applyMeasure(w, d, write, { local, done: `${label} saved.`, show: d.key ? null : key, renamed: old && old !== label ? [old, label] : null });
    }

    async function deleteMeasure() {
      const w = tile();
      const c = measureContext(w);
      const user = c.mine.find((k) => k !== draft.key && (window.SiloFormula.parse(c.formulas[k].formula).names || [])
        .some((n) => window.SiloMetrics.keyNamed(c.formulas, n) === draft.key));
      if (user) { setStatus(`${c.formulas[user].label} uses this measure.`, 'neg', 5000); return; }
      const key = draft.key;
      await applyMeasure(w, draft, (md) => { delete md[key]; }, { done: 'Measure deleted.', gone: key });
    }

    /** Save to the report, or to this tile where the report is not theirs. */
    async function applyMeasure(w, d, write, { local, done: said, show, renamed, gone }) {
      for (const b of el('inspMeasure').querySelectorAll('button')) b.disabled = true;
      const mine = cfgOf(w).local_measures || {};
      const own = d.key && Object.prototype.hasOwnProperty.call(mine, d.key);
      const onReport = !own && !local && await ctx.saveToReport(w, write);
      // The page may have been closed while the report was being saved.
      const still = tile() === w && draft === d;
      if (!onReport) {
        const md = JSON.parse(JSON.stringify(mine));
        const params = (cfgOf(w).local_parameters || []).slice();
        write(md, params);
        runtime.updateWidget(w.id, { visual_config: { ...cfgOf(w), local_measures: md, local_parameters: params } });
        markDirty();
      }
      // Measures kept on a tile read the report's by name, and tiles by key.
      for (const x of runtime.getWidgets().filter((y) => y.id === w.id || (onReport && y.report_id === w.report_id))) {
        const cfg = cfgOf(x);
        const change = gone && !window.SiloMetrics.measuresFor(x)[gone] ? without(cfg, [gone]) : {};
        if (renamed && onReport && cfg.local_measures) {
          change.local_measures = Object.fromEntries(Object.entries(cfg.local_measures).map(([k, m]) => [k, { ...m, formula: window.SiloFormula.rename(m.formula, ...renamed) }]));
        }
        if (Object.keys(change).length) { runtime.updateWidget(x.id, { visual_config: { ...cfg, ...change } }); markDirty(); }
      }
      if (still) dropDraft();
      if (show && still) showColumn(w, show);
      runtime.ensureParamDefaults();
      onWidgetsChange();
      setStatus(onReport || local ? said : `${said} On this tile only, because the report is not yours to edit.`, 'pos', 4000);
      await Promise.all(runtime.getWidgets().filter((x) => x.id === w.id || (onReport && x.report_id === w.report_id)).map((x) => runtime.rerenderWidget(x.id)));
      if (openId === w.id) render();
    }

    /** Put a new column on the tile, where the tile can draw it. */
    function showColumn(w, key) {
      const cfg = cfgOf(w);
      let change = null;
      if (MANY.includes(w.visual_type)) change = { measures: [key], y_field: key };
      else if (w.visual_type === 'table') change = Array.isArray(cfg.columns) && cfg.columns.length ? { columns: cfg.columns.concat(key) } : null;
      else if (ONE.includes(w.visual_type)) {
        const rows = runtime.rowsFor(w.id);
        const next = { ...cfg, y_field: key };
        if (C.validateVisual(w.visual_type, rows, next, runtime.semanticsFor(w, rows)).ok) change = { y_field: key };
      }
      if (!change) return;
      runtime.updateWidget(w.id, { visual_config: { ...cfg, ...change } });
      markDirty();
    }

    function freeKey(label, taken) {
      let base = label.toLowerCase().replace(/%/g, ' pct ').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'measure';
      if (/^\d/.test(base)) base = `m_${base}`;
      let key = base;
      for (let n = 2; taken.includes(key); n += 1) key = `${base}_${n}`;
      return key;
    }

    function setMode(mode) {
      if (mode === draft.mode) return;
      if (mode === 'steps') {
        const steps = draft.formula.trim() ? Steps.fromFormula(draft.formula) : [{ agg: 'sum', field: '', where: null }];
        if (!steps) return;
        // A number typed as formula text goes back to being a step's own.
        for (const s of steps) {
          const mine = s.input !== undefined && draft.inputs.find((i) => i.key === s.input);
          if (mine) Object.assign(s, { isNew: true, label: mine.label, value: mine.default });
        }
        draft.inputs = draft.inputs.filter((i) => !steps.some((s) => s.isNew && s.input === i.key));
        draft.steps = steps;
      } else {
        const text = Steps.toFormula(draft.steps);
        draft.inputs = newInputs();
        if (text) draft.formula = text;
      }
      draft.mode = mode;
      draftChanged({ whole: true });
    }

    function changeStep(target) {
      const row = target.closest('[data-step]');
      const s = draft.steps[Number(row.dataset.step)];
      const c = measureContext(tile());
      const what = target.dataset.st;
      if (what === 'op') s.op = target.value;
      else if (what === 'agg') s.agg = target.value;
      else if (what === 'field') {
        s.field = target.value;
        if (Added.isAddedColumn(c.rows, s.field)) s.where = null;
        if (!c.columns.some((x) => x.name === s.field) && !['sum', 'total'].includes(s.agg)) s.agg = 'sum';
      } else if (what === 'wfield') s.where = { field: target.value, value: splitsOf(c).find((d) => d.name === target.value).values[0] };
      else if (what === 'wvalue') s.where = { ...s.where, value: target.value };
      else s[what] = target.value;
      // Typing keeps the box it is typed in; a choice can change what is offered.
      draftChanged({ whole: target.tagName === 'SELECT' });
      if (target.tagName !== 'SELECT') row.querySelector('.v3-step').classList.toggle('is-gap', !Steps.filled(s));
    }

    function measureClick(target) {
      const t = target.closest('[data-ms-new],[data-ms-edit],[data-ms-insert],[data-ms-input],[data-ms-save],[data-ms-cancel],[data-ms-delete],[data-ms-mode],[data-st-add],[data-st-remove],[data-st-where],[data-st-unwhere]');
      if (!t) return false;
      const d = t.dataset;
      if (d.msNew !== undefined) { openReady(); return true; }
      if (d.msEdit !== undefined) {
        const m = window.SiloMetrics.measuresFor(tile())[d.msEdit];
        const steps = Steps.fromFormula(m.formula);
        startDraft({ key: d.msEdit, label: m.label || d.msEdit, formula: m.formula, semantic: m.semantic, formatPicked: true, steps: steps || [], mode: steps ? 'steps' : 'formula' });
        return true;
      }
      if (!draft) return true;
      if (d.msCancel !== undefined) endDraft();
      else if (d.msSave !== undefined) saveMeasure();
      else if (d.msDelete !== undefined) deleteMeasure();
      else if (d.msMode !== undefined) setMode(d.msMode);
      else if (d.stAdd !== undefined) {
        draft.steps.push(d.stAdd === 'column' ? { op: '/', agg: 'sum', field: '', where: null } : { op: '*', input: '', label: 'Number', value: '', isNew: true });
        draftChanged({ whole: true });
        const box = el(`st-${draft.steps.length - 1}-${d.stAdd === 'column' ? 'field' : 'label'}`);
        box.focus();
        if (box.select) box.select();
      } else if (d.stRemove !== undefined || d.stWhere !== undefined || d.stUnwhere !== undefined) {
        const i = Number(t.closest('[data-step]').dataset.step);
        if (d.stRemove !== undefined) {
          draft.steps.splice(i, 1);
          delete draft.steps[0].op;
        } else if (d.stUnwhere !== undefined) draft.steps[i].where = null;
        else { const first = splitsOf(measureContext(tile()))[0]; draft.steps[i].where = { field: first.name, value: first.values[0] }; }
        draftChanged({ whole: true });
      } else insert(d);
      return true;
    }

    /** Drop a column, a function or a new number where the cursor is. */
    function insert(d) {
      let text = d.msInsert;
      let whole = false;
      if (d.msInput !== undefined) {
        const label = el('msInputName').value.trim();
        const value = el('msInputValue').value;
        if (!label || value === '') { setStatus('Name the number and give it a value.', 'neg', 4000); return; }
        const key = freeKey(label, window.SiloReportParams.declarationsOf(tile()).concat(draft.inputs).map((i) => i.key));
        draft.inputs.push({ key, label, type: 'number', default: value });
        text = `{{${key}}}`;
        whole = true;
      }
      const box = el('msFormula');
      const lead = box.value.slice(0, box.selectionStart);
      const gap = lead && !/[\s(]$/.test(lead) && !text.startsWith(',') ? ' ' : '';
      const at = (lead + gap + text).length;
      draft.formula = lead + gap + text + box.value.slice(box.selectionEnd);
      box.value = draft.formula;
      draftChanged({ whole });
      el('msFormula').focus();
      el('msFormula').setSelectionRange(at, at);
    }

    // ── Add data ─────────────────────────────────────────────────────────
    const nameOfWay = (w, way) => way.on.map((p) => labelOf(w, p.base)).join(' and ');

    /** Reports that name a column the way this tile does come first. */
    function shares(w) {
      const { dims } = reading(w);
      const plain = (n) => String(n).toLowerCase().replace(/[^a-z0-9]/g, '');
      const mine = new Map(dims.map((c) => [plain(c.name), labelOf(w, c.name)]));
      return (report) => { const hit = Object.keys(report.columns_metadata || {}).find((n) => mine.has(plain(n))); return hit ? mine.get(plain(hit)) : ''; };
    }

    function openAddData() {
      const w = tile();
      ctx.pickReport({ title: 'Add data', shares: shares(w), choose: lineUp, leave: () => { matching = null; }, skip: { report_id: w.report_id, query_index: w.query_index } });
    }

    /** Read the picked report and find what it has in common with this tile. */
    async function lineUp(report, index) {
      const w = tile();
      if (!w) return;
      const mine = {};
      matching = mine;
      const here = () => matching === mine && openId === w.id;
      const back = '<button type="button" class="v3-back" data-act="back">← All reports</button>';
      const say = (html) => { el('addTitle').textContent = report.title; el('addBody').innerHTML = back + html; };
      say('<div class="v3-empty" role="status">Reading…</div>');
      const read = window.SiloReportParams.substitute((report.queries_run || [])[index], report.parameters, runtime.getParamValues());
      const got = read.error ? { rows: [], why: `could not be read: ${read.error}` } : await runtime.fetchPages(read.sql);
      if (!here()) return;
      const { rows, across } = reading(w);
      const ways = got.rows.length ? Added.waysToMatch(rows, got.rows, { across }) : [];
      // Only a report read to its end can be said to share nothing.
      if (!ways.length && !got.all) {
        say(`<div class="v3-empty">${got.tooMany ? `Nothing in common in this report's first ${got.rows.length.toLocaleString()} rows.` : `This report ${esc(got.why)}.`}</div>`);
        return;
      }
      const columns = Added.addable(got.rows, report.columns_metadata, runtime.catalogIndex());
      if (!ways.length || !columns.length) {
        say(`<div class="v3-empty">${!got.rows.length ? 'This report has no rows right now.' : ways.length ? 'Nothing in this report adds up to a total.' : 'Nothing in common with this tile.'}</div>`);
        return;
      }
      Object.assign(mine, { report, index, ways, columns, on: 0, picked: new Set(columns.slice(0, columns.length > 4 ? 2 : 4).map((c) => c.from)), sql: read.sql, say, here });
      await showMatch();
    }

    /** How much lines up, and each column's total over what does. */
    async function showMatch() {
      const m = matching;
      const w = tile();
      const way = m.ways[m.on];
      if (!m.totals) m.totals = new Map();
      if (!m.totals.has(way)) {
        m.say('<div class="v3-empty" role="status">Lining up…</div>');
        const got = await runtime.fetchAll(Added.totalSql(m.sql, { on: way.on, columns: m.columns }));
        if (!m.here()) return;
        m.totals.set(way, got);
      }
      const got = m.totals.get(way);
      const rows = Added.ownRows(runtime.rowsFor(w.id) || []);
      const hit = got.rows ? Added.matchOf(rows, got.rows, way.on) : { hit: 0, of: 0 };
      const stacked = got.rows ? Added.stack(rows, [{ on: way.on, columns: m.columns.map((c) => ({ ...c, as: ` ${c.from}` })), rows: got.rows }]) : [];
      m.ready = !!got.rows && hit.hit > 0;
      const what = way.on.length > 1 ? 'rows' : `${labelOf(w, way.on[0].base).toLowerCase()} values`;
      m.say(`
        ${field('Line up on', choice('addOn', m.ways.map((x, i) => opt(i, nameOfWay(w, x), i === m.on)).join('')))}
        ${got.rows ? `<div class="v3-match"><b>${hit.hit.toLocaleString()} of ${hit.of.toLocaleString()}</b> ${esc(what)} match
            <div class="v3-match-bar"><i style="width:${hit.of ? Math.round((hit.hit / hit.of) * 100) : 0}%"></i></div></div>
          <div class="v3-ticks">${m.columns.map((c) => `<label><input type="checkbox" data-add-col="${esc(c.from)}" ${m.picked.has(c.from) ? 'checked' : ''} />${esc(c.label)}
            <span>${esc(print(window.SiloMetrics.aggregate(stacked, ` ${c.from}`, c.semantic).value, c.semantic))}</span></label>`).join('')}</div>`
          : `<div class="v3-empty">This report ${esc(got.why)}.</div>`}
        <div class="v3-add-foot"><button type="button" class="bcn-btn bcn-btn--primary" id="btnAddColumns" ${m.ready && m.picked.size ? '' : 'disabled'}>Add columns</button></div>`);
    }

    async function addColumns() {
      const m = matching;
      const w = tile();
      if (!m || !w || !m.ready || !m.picked.size) return;
      const { prof, active } = reading(w);
      const taken = prof.map((c) => c.name).concat(Object.keys(window.SiloMetrics.measuresFor(w)));
      const columns = Added.named(m.columns.filter((c) => m.picked.has(c.from)), taken, m.report.title);
      const set = { report_id: m.report.id, query_index: m.index, title: m.report.title, on: m.ways[m.on].on, columns };
      const cfg = cfgOf(w);
      const change = { added: Added.setsOf(w).concat(set) };
      if (MANY.includes(w.visual_type)) {
        change.measures = active.concat(columns[0].as);
        change.y_field = change.measures[0];
      } else if (w.visual_type === 'table' && Array.isArray(cfg.columns) && cfg.columns.length) change.columns = cfg.columns.concat(columns.map((c) => c.as));
      runtime.updateWidget(w.id, { visual_config: { ...cfg, ...change }, added_reports: { ...w.added_reports, [m.report.id]: m.report } });
      ctx.closePicker();
      markDirty();
      runtime.ensureParamDefaults();
      onWidgetsChange();
      await runtime.rerenderWidget(w.id);
      if (draft && tile() === w) showDraft();
      if (tile() === w) render();
    }

    /** What to change so a tile stops pointing at columns that are gone. */
    function without(cfg, names) {
      const change = {};
      for (const k of ['measures', 'columns', 'line_measures', 'bar_columns']) {
        if (!Array.isArray(cfg[k]) || !cfg[k].some((n) => names.includes(n))) continue;
        const left = cfg[k].filter((n) => !names.includes(n));
        change[k] = left.length ? left : undefined;
      }
      const cut = (x) => names.includes(x.col) || (/_col$/.test(x.op) && names.includes(x.value));
      if (Array.isArray(cfg.rules) && cfg.rules.some(cut)) change.rules = cfg.rules.filter((x) => !cut(x));
      for (const k of ['y_field', 'target_field', 'compare_field', 'bubble_x', 'bubble_y', 'bubble_size', 'range_from', 'range_to', 'range_mid']) if (names.includes(cfg[k])) change[k] = undefined;
      if (change.measures) change.y_field = change.measures[0];
      return change;
    }

    async function removeSet(i) {
      const w = tile();
      const cfg = cfgOf(w);
      const gone = Added.setsOf(w)[i];
      const names = gone.columns.map((c) => c.as);
      const left = Added.setsOf(w).filter((s) => s !== gone);
      const change = { ...without(cfg, names), added: left.length ? left : undefined };
      runtime.updateWidget(w.id, { visual_config: { ...cfg, ...change } });
      markDirty();
      onWidgetsChange();
      await runtime.rerenderWidget(w.id);
      if (tile() === w) render();
    }

    // ── What a column means ──────────────────────────────────────────────
    /** Saved on the report, so `net_sales` means the same everywhere it is used. */
    async function setFieldSemantic(w, name, semantic) {
      const onSet = Added.setsOf(w).some((s) => s.columns.some((c) => c.as === name));
      const saved = !onSet && await ctx.saveToReport(w, (md) => {
        // Only the type is being corrected: a label stays.
        const was = md[name] && typeof md[name] === 'object' ? md[name] : {};
        md[name] = { ...was, semantic, source: was.formula ? was.source : 'human' };
      });
      if (!saved) {
        runtime.updateWidget(w.id, { visual_config: { ...cfgOf(w), field_semantics: { ...(cfgOf(w).field_semantics || {}), [name]: semantic } } });
        markDirty();
      }
      const what = (SEMANTIC_LABEL[semantic] || semantic).toLowerCase();
      setStatus(saved ? `${labelOf(w, name)} is ${what} everywhere this report is used.` : `${labelOf(w, name)} is ${what} on this tile.`, 'pos', 4000);
      await runtime.rerenderWidget(w.id);
      if (tile() === w) render();
    }

    async function changeQuery(w, index) {
      const { data } = await sb.from('silo_chat_saved_reports_v').select('queries_run').eq('id', w.report_id).maybeSingle();
      // Another query's columns have other names, so nothing chosen carries over.
      runtime.updateWidget(w.id, { query_index: index, query_sql: (data?.queries_run || [])[index] || null, visual_config: {} });
      markDirty();
      await runtime.rerenderWidget(w.id);
      if (tile() === w) render();
    }

    function changeVisual(w, type) {
      // The dataset and the columns carry over; only what the new visual needs
      // and the tile never said is filled in.
      const rows = runtime.rowsFor(w.id);
      const rec = rows && rows.length ? C.recommend(rows, runtime.semanticsFor(w, rows)) : { visual_config: {} };
      const merged = { ...rec.visual_config, ...cfgOf(w) };
      // A KPI never takes its number from a recommendation: under a title
      // someone wrote, a guess is wrong in the one place nobody checks.
      if (type === 'kpi' && !cfgOf(w).y_field) delete merged.y_field;
      if ((type === 'matrix' || type === 'heatmap') && rows) {
        const dims = C.dimensionsOf(C.profileColumns(rows));
        if (!merged.row_field) merged.row_field = (dims[0] || {}).name;
        if (!merged.x_field || merged.x_field === merged.row_field) merged.x_field = (dims.find((d) => d.name !== merged.row_field) || {}).name;
      }
      // A treemap says most as boxes inside groups. Where there is a finer
      // dimension under the one being shown, what was shown becomes the group.
      if (type === 'treemap' && rows && merged.group_field === undefined) {
        const text = C.dimensionsOf(C.profileColumns(rows)).filter((d) => d.type !== 'date' && d.distinct > 1);
        const now = text.find((d) => d.name === merged.x_field) || text[0];
        const finer = now && text.filter((d) => d.distinct > now.distinct).sort((a, b) => b.distinct - a.distinct)[0];
        const coarser = now && text.filter((d) => d.distinct < now.distinct).sort((a, b) => a.distinct - b.distinct)[0];
        if (finer) { merged.group_field = now.name; merged.x_field = finer.name; }
        else if (coarser) { merged.group_field = coarser.name; merged.x_field = now.name; }
      }
      runtime.updateWidget(w.id, { visual_type: type, visual_config: merged });
      // Constraints follow the visual, so they come before the resize: a tile
      // still carrying a table's 3-row minimum cannot shrink to a KPI's 2.
      runtime.applyConstraints(tile());
      if (type === 'kpi') {
        const geo = runtime.layout().get(w.id) || w.layout || {};
        if ((geo.w || 6) > 4 || (geo.h || 4) > 3) ctx.resizeTile(w.id, 3, 2);
      }
      markDirty();
      if (draft) showDraft(); else runtime.rerenderWidget(w.id);
      render();
    }

    // ── Wiring ───────────────────────────────────────────────────────────
    /** Selects and boxes that write one setting as it stands. */
    const SETS = {
      inspTarget: 'target_field', inspTargetFlag: 'target_flag', inspSplit: 'split', inspBarScale: 'bar_scale',
      inspGroup: 'group_field', inspBubbleX: 'bubble_x', inspBubbleY: 'bubble_y', inspRangeMode: 'range_mode',
      inspRangeFrom: 'range_from', inspRangeTo: 'range_to', inspNote: 'note', inspTableLayout: 'table_layout',
      inspSummaryHeading: 'summary_heading', inspCompareLabel: 'compare_label', inspAxisLabel: 'axis_label', inspLegend: 'legend',
      inspCrossFilter: 'cross_filter', inspDrillTo: 'drill_to', inspDrillKey: 'drill_key', inspTotals: 'totals',
      inspRow: 'row_field', inspX: 'x_field', inspY: 'y_field', inspAgg: 'aggregate', inspSort: 'sort',
    };

    function onChange(e) {
      const w = tile();
      const t = e.target;
      if (!w || t.closest('.dw')) return;
      const cfg = cfgOf(w);
      const toggled = (list, n) => { const now = Array.isArray(list) ? list : []; const next = now.includes(n) ? now.filter((x) => x !== n) : now.concat(n); return next.length ? next : undefined; };
      if (t.id === 'msFormat') { draft.semantic = t.value; draft.formatPicked = true; draftChanged(); return; }
      if (t.dataset.st !== undefined) { if (t.tagName === 'SELECT') changeStep(t); return; }
      if (String(t.id).startsWith('ms')) return;
      if (t.name === 'visualType') { changeVisual(w, t.value); return; }
      if (t.dataset.lineMeasure !== undefined) {
        const { active } = reading(w);
        const named = (cfg.line_measures || []).filter((m) => active.includes(m));
        patch({ line_measures: toggled(named.length ? named : active.slice(1), t.dataset.lineMeasure) });
        return;
      }
      if (t.dataset.colBar !== undefined) { patch({ bar_columns: toggled(cfg.bar_columns, t.dataset.colBar) }); return; }
      if (t.dataset.area !== undefined) {
        const area = { ...(cfg.area || {}) };
        if (t.value === '') delete area[t.dataset.area];
        else area[t.dataset.area] = t.dataset.area === 'label' ? t.value : Number(t.value);
        patch({ area: Object.keys(area).length ? area : undefined });
        return;
      }
      if (t.id === 'ruleOp') { const col = /_col$/.test(t.value); el('ruleValue').hidden = col; el('ruleValueCol').hidden = !col; return; }
      if (SETS[t.id]) patch({ [SETS[t.id]]: t.value || undefined });
      // '' is a choice here ("none"); unset is the automatic pick.
      else if (t.id === 'inspBubbleSize') patch({ bubble_size: t.value });
      else if (t.id === 'inspRangeMid') patch({ range_mid: t.value });
      else if (t.id === 'inspSpark') patch({ sparkline: t.checked || undefined });
      else if (t.id === 'inspStacked') patch({ stacked: t.checked || undefined });
      else if (t.id === 'inspAbbrev') patch({ abbreviate: t.checked || undefined });
      // false, not unset: a short series prints its values unless told not to.
      else if (t.id === 'inspShowValues') patch({ show_values: t.checked });
      else if (t.id === 'inspCompare') patch(t.value === '__prev' ? { compare: 'previous_row', compare_field: undefined } : { compare: undefined, compare_field: t.value || undefined });
      else if (t.id === 'inspLimit') patch({ limit: Math.max(0, Number(t.value) || 0) });
      else if (t.id === 'inspSemantic') setFieldSemantic(w, t.dataset.field, t.value);
      else if (t.id === 'inspQueryIndex') { if (draft) dropDraft(); changeQuery(w, Number(t.value)); }
    }

    function addRule(w) {
      const op = el('ruleOp').value;
      const raw = (el(/_col$/.test(op) ? 'ruleValueCol' : 'ruleValue').value || '').trim();
      // Without its value a rule would match every row or none of them.
      if (!['negative', 'positive', 'empty'].includes(op) && raw === '') { setStatus('That rule needs a value to compare against.', 'neg', 4000); return; }
      const parts = raw.split(/\s*[-–,]\s*/);
      const rule = { col: el('ruleCol').value, op, value: op === 'between' ? parts[0] : raw, tone: el('ruleTone').value };
      if (op === 'between') rule.value2 = parts[1];
      patch({ rules: (Array.isArray(cfgOf(w).rules) ? cfgOf(w).rules : []).concat(rule) });
    }

    function onClick(e) {
      if (e.target.closest('#btnCloseInspector')) { done(); return; }
      if (e.target.closest('#btnCancelInspector')) { cancel(); return; }
      const w = tile();
      if (!w || e.target.closest('.dw')) return;
      const tab = e.target.closest('[data-tab]');
      if (tab) { activeTab = tab.dataset.tab; render(); return; }
      if (measureClick(e.target)) return;
      const hit = (sel) => e.target.closest(sel);
      let t;
      if ((t = hit('[data-measure]'))) toggleColumn(t.dataset.measure);
      else if ((t = hit('[data-col-show]'))) toggleTableColumn(t.dataset.colShow);
      else if (hit('#btnAddData')) openAddData();
      else if ((t = hit('[data-set-remove]'))) removeSet(Number(t.dataset.setRemove));
      else if (hit('#btnAddRule')) addRule(w);
      else if ((t = hit('[data-rule-remove]'))) {
        const rules = cfgOf(w).rules.filter((_, i) => i !== Number(t.dataset.ruleRemove));
        patch({ rules: rules.length ? rules : undefined });
      } else if ((t = hit('[data-col-move]'))) {
        const cols = cfgOf(w).columns.slice();
        const from = cols.indexOf(t.dataset.colMove);
        const to = from + Number(t.dataset.dir);
        if (from < 0 || to < 0 || to >= cols.length) return;
        cols.splice(to, 0, cols.splice(from, 1)[0]);
        patch({ columns: cols });
      }
    }

    function onInput(e) {
      const t = e.target;
      const w = tile();
      if (!w || t.closest('.dw')) return;
      if (t.id === 'inspTitle') {
        runtime.updateWidget(w.id, { title: t.value });
        markDirty();
        const at = document.querySelector(`.dw[data-widget-id="${CSS.escape(w.id)}"] :is(.dw-title, .dw-section-title)`);
        if (at) at.textContent = t.value || w.report_title || 'Untitled';
      } else if (draft && t.id === 'msName') { draft.label = t.value; draftChanged(); }
      else if (draft && t.id === 'msFormula') { draft.formula = t.value; draftChanged(); }
      else if (draft && t.dataset.st !== undefined && t.tagName === 'INPUT') changeStep(t);
    }

    el('inspector').addEventListener('click', onClick);
    el('inspector').addEventListener('change', onChange);
    el('inspector').addEventListener('input', onInput);
    el('readyBackdrop').addEventListener('click', (e) => {
      const t = e.target.closest('[data-ready]');
      if (t) {
        const m = ready[Number(t.dataset.ready)];
        closeReady();
        startDraft(m ? { label: m.label, semantic: m.semantic, formatPicked: true, steps: m.steps.map((s) => ({ ...s })) } : {});
      } else if (e.target.id === 'readyBackdrop' || e.target.closest('#btnCloseReady')) closeReady();
    });
    el('addBackdrop').addEventListener('change', (e) => {
      if (!matching || !matching.ways) return;
      if (e.target.id === 'addOn') { matching.on = Number(e.target.value); showMatch(); return; }
      const c = e.target.dataset.addCol;
      if (c === undefined) return;
      if (e.target.checked) matching.picked.add(c); else matching.picked.delete(c);
      el('btnAddColumns').disabled = !matching.ready || !matching.picked.size;
    });
    el('addBackdrop').addEventListener('click', (e) => { if (e.target.closest('#btnAddColumns')) { e.target.closest('button').disabled = true; addColumns(); } });

    return { open, close: done, cancel, escape, drawn, get openId() { return openId; } };
  }

  global.SiloTileEditor = { create };
})(window);
