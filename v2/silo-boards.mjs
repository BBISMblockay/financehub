/* Boards on SILO's canvas (/v2/today.html?canvas=beacon&board=<id>).
 *
 * One kind of board. A saved dashboard opened here IS that dashboard: its own
 * page's markup, scripts and versions are taken from v3/dashboard.html and
 * started in place (v3/js/dashboard-page.js), so its tiles, filters, saved
 * views, tile editor, sharing and per-person access are the same code over the
 * same rows, never a copy. A build's figures draw through the same renderer
 * (drawTiles). Plan: https://claude.ai/artifact/6MamNdkGH3ScH24uaF8Trm
 *
 * None of it loads until a board or a build with figures is on screen: Today
 * itself draws no chart library.
 */

import * as V from './silo-build-views.mjs?v=3';

const PAGE = new URL('../v3/dashboard.html', import.meta.url);
// The canvas already has these, signed in and mounted.
const HERE_ALREADY = /\/(config|nav-config|avatar|silo-chrome|v2-shell)\.js$|supabase-js/;

let loading = null;

function addScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('A part of the board could not load. Check your connection and try again.'));
    document.head.appendChild(s);
  });
}

/** The dashboard page's parts: its stylesheets and scripts loaded once, and
 *  its markup to clone. A failed load is tried again on the next open. */
export function parts() {
  loading ||= (async () => {
    const res = await fetch(PAGE, { cache: 'no-cache' });
    if (!res.ok) throw new Error('The board could not load. Try again.');
    const page = new DOMParser().parseFromString(await res.text(), 'text/html');
    const have = new Set([...document.scripts].filter((s) => s.src).map((s) => new URL(s.src).pathname));
    const before = document.querySelector('link[href*="beacon-mirrors-unified"]');
    const sheets = new Set([...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => new URL(l.href).pathname));
    const styled = [...page.querySelectorAll('link[rel="stylesheet"]')].map((l) => new URL(l.getAttribute('href'), PAGE))
      .filter((u) => !sheets.has(u.pathname)).map((u) => new Promise((resolve) => {
        const l = document.createElement('link');
        l.rel = 'stylesheet'; l.href = u.href; l.onload = l.onerror = resolve;
        document.head.insertBefore(l, before);
      }));
    // In the page's own order: each file reads the globals of the ones above.
    for (const s of page.querySelectorAll('script[src]')) {
      const u = new URL(s.getAttribute('src'), PAGE);
      if (!HERE_ALREADY.test(u.pathname) && !have.has(u.pathname)) await addScript(u.href);
    }
    await Promise.all(styled);
    return {
      board: [...page.querySelector('.silo-main').children].filter((n) => n.id !== 'status'),
      over: [...page.body.children].filter((n) => n.tagName !== 'SCRIPT' && n.id !== 'silo-app'),
    };
  })().catch((e) => { loading = null; throw e; });
  return loading;
}

/* ------------------------------------------------------ a saved dashboard */

/**
 * Open a dashboard in `root`. o = { sb, params, open(id, params), reload(),
 * onLoad(dashboard), onTable, onPoint, setStatus }. Returns { isDirty, context, tile, refresh, redraw, whatIf, view, filters, filter, destroy }; the
 * board may still be loading.
 */
export function mount(root, o) {
  let page = null, closed = false;
  const over = [];
  root.replaceChildren();
  root.setAttribute('aria-busy', 'true');
  parts().then((p) => {
    if (closed) return;
    root.append(...p.board.map((n) => document.importNode(n, true)));
    for (const n of p.over) { const c = document.importNode(n, true); over.push(c); document.body.appendChild(c); }
    page = window.SiloDashboardPage.start(o);
    root.removeAttribute('aria-busy');
  }).catch((e) => {
    if (closed) return;
    root.removeAttribute('aria-busy');
    o.setStatus(String(e && e.message || e), 'neg');
  });
  return {
    isDirty: () => !!(page && page.isDirty()),
    context: () => page && page.context(),
    tile: (id) => (page ? page.tile(id) : null),
    refresh: () => page && page.refresh(),
    redraw: (id) => page && page.redraw(id),
    whatIf: (fn) => page && page.whatIf(fn),
    view: (id, patch) => page && page.view(id, patch),
    filters: () => (page ? page.filters() : []),
    filter: (key, value) => page.filter(key, value),
    destroy() {
      closed = true;
      if (page) page.destroy();
      over.forEach((n) => n.remove());
      root.replaceChildren();
    },
  };
}

/** Something is open over the board: Escape belongs to it. */
export function hasOverlay() {
  return !!document.querySelector('.v3-inspector.open, .v3-backdrop.open, .v3-fs:not([hidden])') ||
    document.body.classList.contains('is-editing-dashboard');
}

/** The open board in words, for a question asked over it. */
export function describe(c) {
  if (!c) return '';
  const lines = ['The person has the dashboard "' + c.name + '" open.'];
  if (c.filters.length) lines.push('Filters: ' + c.filters.map((f) => f.label + ' = ' + f.value).join('; '));
  lines.push('Its tiles, with the first rows each one shows this person:');
  for (const t of c.tiles) {
    const rows = (t.rows || []).slice(0, 3);
    lines.push('- ' + t.title + ' (' + t.visual + ')' + (rows.length ? ': ' + JSON.stringify(rows).slice(0, 260) : ''));
  }
  return lines.join('\n').slice(0, 2400);
}

/* ------------------------------------------------------ a build's figures */

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SEMANTIC = { money: 'currency', number: 'number', ratio: 'number' };

/** A build's figure blocks as dashboard tiles. `data` is what was just read
 *  as this person: { [source id]: { rows } | { error } }. `figure(block)` works
 *  out a block made from the build's own rows, or is null where they are not
 *  this person's to see: then the block is left out, never drawn as nothing. */
export function widgetsOf(build, data, figure = () => null) {
  const T = window.SiloTodayTiles;
  const blocks = build.spec.blocks.filter((b) => ['kpi', 'line', 'bars', 'table'].includes(b.type) && !b.view);
  const sqlOf = (b) => build.spec.sources.find((s) => s.id === b.source).sql;
  const rowsOf = (b) => (data[b.source] && data[b.source].rows) || [];
  const widget = (id, title, b, visual, config) => ({
    id, title, report_id: id, visual_type: visual, visual_config: config, query_sql: sqlOf(b), layout: {}, sort_order: 0,
  });
  const out = blocks.map((b, i) => {
    const rows = rowsOf(b);
    const config = T.widgetConfig({ ...b, kind: b.type }, rows);
    const measures = config.measures || (config.y_field ? [config.y_field] : []);
    if (b.format && measures.length) {
      const top = Math.max(...rows.map((r) => Math.abs(Number(r[config.y_field])) || 0), 0);
      const semantic = b.format === 'percent' ? (top <= 1.5 ? 'fraction' : 'percent') : SEMANTIC[b.format];
      if (semantic) config.field_semantics = Object.fromEntries([...measures, config.compare_field].filter(Boolean).map((m) => [m, semantic]));
    }
    // A record's id opens its row; nobody reads one.
    if (b.type === 'table' && rows.length) {
      const cols = config.columns || Object.keys(rows[0]);
      const read = cols.filter((c) => !rows.every((r) => UUID.test(r[c])));
      if (read.length && read.length < cols.length) config.columns = read;
    }
    if (config.compare_field) config.compare_label = T.against(config.compare_field, config.y_field);
    return widget(b.id || 'b' + (i + 1), b.title, b, T.visualType(b.type), config);
  });
  // Made from the build's rows: named by the person, so no total is added for them.
  const own = build.spec.blocks.flatMap((b) => { const f = b.view && ['kpi', 'line', 'bars', 'table'].includes(b.type) ? figure(b) : null; return f ? [viewWidget(b, f)] : []; });
  out.push(...own);
  // Placed by hand: every block has its spot, and nothing is added or moved.
  if (V.isArranged(build)) {
    const at = V.placed(build.spec.blocks), types = new Set(['kpi', 'line', 'bars', 'table']);
    for (const b of build.spec.blocks) if (!types.has(b.type)) out.push({ id: b.id, title: b.title || b.type.replace(/_/g, ' '), visual_type: 'own', own: true, visual_config: {}, query_sql: '', layout: {}, sort_order: 0 });
    out.forEach((w) => { w.layout = at.get(w.id); w.visual_config.arranged = 'custom'; });
    out.sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x).forEach((w, i) => { w.sort_order = i; });
    return out;
  }
  // No figure named: the totals of what is drawn lead, as they did before.
  if (!out.some((w) => w.visual_type === 'kpi')) {
    const readable = (b) => rowsOf(b).length > 0;
    const chart = blocks.find((b) => (b.type === 'line' || b.type === 'bars') && readable(b));
    const table = blocks.find((b) => b.type === 'table' && rowsOf(b).length > 1);
    T.totals(chart && { tile: { ...chart, kind: chart.type }, rows: rowsOf(chart) }, table && { tile: table, rows: rowsOf(table) })
      .reverse().forEach((t, i) => out.unshift(widget('t' + i, t.title, t.from === 'chart' ? chart : table, 'kpi', { y_field: t.col, aggregate: 'sum' })));
  }
  out.sort((a, b) => (b.visual_type === 'kpi') - (a.visual_type === 'kpi'));
  out.forEach((w, i) => { w.sort_order = i; w.layout = { x: 0, y: i, w: 12, h: 4 }; w.visual_config.arranged = 'lead'; });
  const at = window.SiloDashboardLayouts.arrange(out, new Map(), 'lead');
  out.forEach((w) => { w.layout = at.get(w.id); });
  // Over the rows they come from, charts stand two abreast so the rows are near.
  if (own.length) {
    const big = out.filter((w) => w.visual_type !== 'kpi'), top = Math.max(0, ...out.filter((w) => w.visual_type === 'kpi').map((w) => w.layout.y + w.layout.h));
    big.forEach((w, i) => { w.layout = { x: (i % 2) * 6, y: top + Math.floor(i / 2) * 4, w: i === big.length - 1 && i % 2 === 0 && i ? 12 : 6, h: 4 }; });
    if (big.length === 1) big[0].layout.w = 12;
  }
  return out;
}

/** A block made from the tracker's own rows, as a tile. Its statement is only a
 *  name for those rows, held by the page and never sent to be read. */
export const viewSql = (b) => 'view:' + b.id;
function viewWidget(b, f) {
  const semantic = { money: 'currency', percent: 'percent' }[f.format] || 'number';
  return { id: b.id, title: b.title, report_id: b.id, visual_type: window.SiloTodayTiles.visualType(b.type), view: true, query_sql: viewSql(b), layout: {}, sort_order: 0,
    visual_config: { y_field: f.value, field_semantics: { [f.value]: semantic }, empty_message: 'No rows',
      ...(b.type === 'kpi' ? { aggregate: 'first' } : b.type === 'table' ? {} : { x_field: f.label, measures: [f.value], aggregate: 'none', sort: 'none', limit: 0 }) } };
}

/** Draw a build's figures in `node` with the dashboard's own tiles. Returns
 *  { show(build, data), rows(build), destroy }. A figure made from the build's
 *  rows is worked out by o.figure(build, block); pressed, o.onPick(id, value). */
export function tiles(node, o) {
  let runtime = null, closed = false, trying = null, seq = 0, reading = null, latest = null, ready = false, picked = null;
  const views = new Map();   // block id -> { rows, note, label } as drawn
  let arranging = null;      // while its blocks are being moved: { moved(at), act(what, id) }
  node.classList.add('v3-board-reader');
  const isView = (id) => views.has(id);
  /** What was pressed on a figure made from rows: the figure, or one line of it. */
  function pressed(target, id) {
    if (!isView(id) || !o.onPick || target.closest('[data-act], [data-sort-col], input, a')) return false;
    if (target.closest('.dw-kpi')) { o.onPick(id, null); return true; }
    const tr = target.closest('tbody tr');
    if (!tr || !views.get(id).label) return false;
    o.onPick(id, lineOf(tr));
    return true;
  }
  const lineOf = (tr) => { const td = tr.querySelector('td'); return td ? (td.dataset.value !== undefined ? td.dataset.value : td.textContent) : null; };
  const onClick = (e) => {
    const t = runtime && e.target.closest('.dw'), act = t && e.target.closest('[data-tile-do]');
    if (act) { if (act.dataset.tileDo !== 'move') step(t.dataset.widgetId, act.dataset.tileDo); return; }
    if (t && !arranging && !t.classList.contains('dw--own') && !pressed(e.target, t.dataset.widgetId)) reading.click(e, t.dataset.widgetId);
  };
  node.addEventListener('click', onClick);
  node.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.dw-kpi[role="button"], tbody tr[role="button"]')) { e.preventDefault(); e.target.click(); } });
  /** What a figure leaves out, under it, and that it can be pressed. */
  function dress(id) {
    const v = views.get(id), t = v && node.querySelector('.dw[data-widget-id="' + CSS.escape(id) + '"]');
    if (!t) return;
    t.classList.add('sv-view');
    const old = t.querySelector('.sv-note'); if (old) old.remove();
    if (v.note) { const p = document.createElement('p'); p.className = 'sv-note'; p.textContent = v.note; (t.querySelector('.dw-body') || t.lastElementChild).after(p); }
    for (const n of o.onPick ? t.querySelectorAll('.dw-kpi, tbody tr') : []) { n.tabIndex = 0; n.setAttribute('role', 'button'); }
    mark(t, id);
  }
  function mark(t, id) {
    const on = !!picked && picked.id === id;
    t.classList.toggle('is-picked', on);
    const k = t.querySelector('.dw-kpi[role="button"]'); if (k) k.setAttribute('aria-pressed', String(on));
    for (const r of t.querySelectorAll('tbody tr')) r.classList.toggle('is-picked', on && lineOf(r) === picked.value);
  }
  /** The controls each block has while it is being placed. */
  function tools() {
    for (const w of runtime.getWidgets()) {
      const box = node.querySelector('.dw[data-widget-id="' + CSS.escape(w.id) + '"] .dw-head-actions'); if (!box) continue;
      box.replaceChildren(...[['move', '✥', 'Move', 'Arrow keys move it, Shift and arrow keys size it'], ['narrow', '−', 'Narrower'], ['wide', '+', 'Wider'], ...(o.fixed(w.id) ? [] : [['copy', '⧉', 'Copy'], ['remove', '×', 'Remove']])].map(([k, sign, word, tip]) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'dw-icon-btn'; b.dataset.tileDo = k; b.textContent = sign; b.setAttribute('aria-label', word + ': ' + w.title); b.title = tip || word; return b;
      }));
    }
  }
  const itemOf = (id) => node.querySelector('.grid-stack-item[gs-id="' + CSS.escape(id) + '"]');
  function step(id, what) {
    if (what === 'copy' || what === 'remove') { arranging.act(what, id); return; }
    const item = itemOf(id), n = item && item.gridstackNode; if (!n) return;
    const near = (up) => [...node.querySelectorAll('.grid-stack-item')].map((e) => e.gridstackNode).filter((m) => m && m !== n && m.x < n.x + n.w && n.x < m.x + m.w && (up ? m.y + m.h <= n.y : m.y >= n.y + n.h)).sort((a, b) => (up ? b.y - a.y : a.y - b.y))[0];
    const min = [n.minW || 2, n.minH || 2];
    const to = { narrow: () => ({ w: Math.max(min[0], n.w - 1) }), wide: () => (n.x + n.w < 12 ? { w: n.w + 1 } : { x: Math.max(0, n.x - 1), w: Math.min(12, n.w + 1) }),
      ArrowLeft: () => ({ x: Math.max(0, n.x - 1) }), ArrowRight: () => ({ x: Math.min(12 - n.w, n.x + 1) }),
      // Past the next block, not into it: a gap would close up again.
      ArrowUp: () => { const m = near(true); return m ? { y: m.y } : {}; }, ArrowDown: () => { const m = near(false); return m ? { y: m.y + m.h } : {}; },
      shorter: () => ({ h: Math.max(min[1], n.h - 1) }), taller: () => ({ h: Math.min(30, n.h + 1) }) }[what]();
    if (!Object.keys(to).length || Object.entries(to).every(([k, v]) => n[k] === v)) return;
    // Wider takes the room from the block beside it, not the row below.
    const beside = to.w > n.w && to.x === undefined && [...node.querySelectorAll('.grid-stack-item')].find((x) => { const m = x.gridstackNode; return m && m.y === n.y && m.x === n.x + n.w && m.w > (m.minW || 2); });
    if (beside) { const m = beside.gridstackNode; runtime.grid.batchUpdate(); runtime.grid.update(beside, { x: m.x + 1, w: m.w - 1 }); runtime.grid.update(item, to); runtime.grid.commit(); } else runtime.grid.update(item, to);
    if (arranging.said) arranging.said(id, { x: n.x, y: n.y, w: n.w, h: n.h });
  }
  node.addEventListener('keydown', (e) => {
    const b = arranging && e.key.startsWith('Arrow') && e.target.closest('[data-tile-do="move"]'); if (!b) return;
    e.preventDefault();
    step(b.closest('.dw').dataset.widgetId, e.shiftKey ? { ArrowLeft: 'narrow', ArrowRight: 'wide', ArrowUp: 'shorter', ArrowDown: 'taller' }[e.key] : e.key);
  });
  /** What the page draws itself, put in the tiles that hold it. */
  function fill() {
    for (const t of node.querySelectorAll('.dw--own')) { const s = o.own && o.own(t.dataset.widgetId); if (s) t.querySelector('.dw-body').replaceChildren(s); }
  }
  const editNow = () => { const on = !!arranging && runtime.grid.getColumn() === 12; runtime.setEditable(on); if (on) tools(); };
  const ownFigure = (build) => (b) => (o.figure ? o.figure(build, b) : null);
  node.addEventListener('input', (e) => reading && !e.target.closest('.dw--own') && reading.input(e));
  return {
    async show(build, data) {
      const mine = ++seq;
      latest = build; ready = false;
      await parts();
      if (closed || mine !== seq) return;
      reading ||= window.SiloDashboardPage.tileReading(() => runtime, o.setStatus);
      // Just read for this build, so drawn once from there. A tile the person
      // reads again asks the database.
      const fresh = new Map(build.spec.sources.filter((s) => data[s.id] && data[s.id].rows).map((s) => [s.sql, data[s.id].rows]));
      views.clear();
      const figure = (b) => { const f = ownFigure(build)(b); if (f) views.set(b.id, f); return f; };
      // Rows on this page are always here to draw from, so they are never asked for.
      const held = (sql) => { const v = sql.startsWith('view:') && views.get(sql.slice(5)); if (v) return v.rows; const rows = fresh.get(sql); fresh.delete(sql); return rows || null; };
      if (runtime) runtime.destroy();
      const L = window.SiloCanvasLook, look = o.look && L ? L.create({ ...o.look, answer: true }) : null;
      const grid = document.createElement('div');
      grid.className = 'grid-stack v3-tiles';
      node.replaceChildren(grid);
      runtime = window.SiloDashboardRenderer.createRuntime({ sb: o.db, gridEl: grid, readerPresentation: true, held, look, onDrawn: dress,
        onLayoutChange: () => {
          if (!arranging || runtime.grid.getColumn() !== 12) return;
          const at = runtime.layout(); for (const w of runtime.getWidgets()) w.layout = at.get(w.id) || w.layout;
          arranging.moved(at);
        },
        // A line made from the tracker is no record of its own.
        onTable: o.onTable && ((w, ...rest) => (w.view ? undefined : o.onTable(w, ...rest))),
        onPoint: (o.onPoint || o.onPick) && ((w, p) => { if (w.view) { if (o.onPick) o.onPick(w.id, p.value); } else if (o.onPoint) o.onPoint(w, p); }) });
      if (trying) runtime.setOverlay(trying);   // dates being tried outlive a refresh
      const drawn = widgetsOf(build, data, figure);
      const rowsOf = (w) => { if (w.view) return views.get(w.id).rows; const s = build.spec.sources.find((x) => x.sql === w.query_sql); return (s && data[s.id] && data[s.id].rows) || []; };
      // A figure of the rows is pressed on its own, so none is folded into a chart.
      const drawing = runtime.setWidgets(look && !views.size && !V.isArranged(build) ? L.compose(drawn, rowsOf) : drawn);
      fill();
      if (arranging) editNow();
      await drawing;
      if (closed || mine !== seq) return;
      ready = true;
      // Changed while it was being drawn.
      this.rows(latest);
    },
    /** The build's rows changed: what is made from them is worked out again,
     *  and only what came out different is drawn again. */
    rows(build) {
      latest = build;
      if (!ready || !runtime) return;
      for (const b of build.spec.blocks) {
        const was = views.get(b.id), now = was && b.view && ownFigure(build)(b);
        if (!now || JSON.stringify([was.rows, was.note]) === JSON.stringify([now.rows, now.note])) continue;
        views.set(b.id, now);
        void runtime.refreshWidget(b.id);
      }
    },
    /** Which figure the rows below are filtered by: { id, value } or null. */
    pick(p) { picked = p; for (const id of views.keys()) { const t = node.querySelector('.dw[data-widget-id="' + CSS.escape(id) + '"]'); if (t) mark(t, id); } },
    tile(id) {
      const w = runtime && runtime.getWidgets().find((x) => x.id === id), rows = (w && runtime.rowsFor(id)) || [];
      return w ? { widget: w, rows, semantics: runtime.semanticsFor(w, rows) } : null;
    },
    refresh: () => runtime && runtime.refresh(),
    redraw: (id) => runtime && runtime.redraw(id),
    whatIf: (fn) => { trying = fn; if (runtime) runtime.setOverlay(fn); },
    view: (id, patch) => runtime && runtime.setTableView(id, patch),
    filters: () => [],
    /** Its blocks can be moved and sized until this is called with nothing. */
    arrange(by) { arranging = by || null; if (ready && runtime) editNow(); },
    destroy() { closed = true; if (runtime) runtime.destroy(); },
  };
}

if (typeof window !== 'undefined') window.SiloBoards = Object.freeze({ parts, mount, tiles, describe, hasOverlay, widgetsOf });
