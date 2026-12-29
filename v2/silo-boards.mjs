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
 *  as this person: { [source id]: { rows } | { error } }. */
export function widgetsOf(build, data) {
  const T = window.SiloTodayTiles;
  const blocks = build.spec.blocks.filter((b) => ['kpi', 'line', 'bars', 'table'].includes(b.type));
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
    return widget('b' + i, b.title, b, T.visualType(b.type), config);
  });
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
  return out;
}

/** Draw a build's figures in `node` with the dashboard's own tiles. Returns
 *  { show(build, data), destroy }. */
export function tiles(node, o) {
  let runtime = null, closed = false, trying = null, seq = 0, reading = null;
  node.classList.add('v3-board-reader');
  const onClick = (e) => { const t = runtime && e.target.closest('.dw'); if (t) reading.click(e, t.dataset.widgetId); };
  node.addEventListener('click', onClick);
  node.addEventListener('input', (e) => reading && reading.input(e));
  return {
    async show(build, data) {
      const mine = ++seq;
      await parts();
      if (closed || mine !== seq) return;
      reading ||= window.SiloDashboardPage.tileReading(() => runtime, o.setStatus);
      // Just read for this build, so drawn once from there. A tile the person
      // reads again asks the database.
      const fresh = new Map(build.spec.sources.filter((s) => data[s.id] && data[s.id].rows).map((s) => [s.sql, data[s.id].rows]));
      const held = (sql) => { const rows = fresh.get(sql); fresh.delete(sql); return rows || null; };
      if (runtime) runtime.destroy();
      const L = window.SiloCanvasLook, look = o.look && L ? L.create({ ...o.look, answer: true }) : null;
      const grid = document.createElement('div');
      grid.className = 'grid-stack v3-tiles';
      node.replaceChildren(grid);
      runtime = window.SiloDashboardRenderer.createRuntime({ sb: o.db, gridEl: grid, readerPresentation: true, held, onTable: o.onTable, onPoint: o.onPoint, look });
      if (trying) runtime.setOverlay(trying);   // dates being tried outlive a refresh
      const drawn = widgetsOf(build, data);
      const rowsOf = (w) => { const s = build.spec.sources.find((x) => x.sql === w.query_sql); return (s && data[s.id] && data[s.id].rows) || []; };
      await runtime.setWidgets(look ? L.compose(drawn, rowsOf) : drawn);
    },
    tile(id) {
      const w = runtime && runtime.getWidgets().find((x) => x.id === id), rows = (w && runtime.rowsFor(id)) || [];
      return w ? { widget: w, rows, semantics: runtime.semanticsFor(w, rows) } : null;
    },
    refresh: () => runtime && runtime.refresh(),
    redraw: (id) => runtime && runtime.redraw(id),
    whatIf: (fn) => { trying = fn; if (runtime) runtime.setOverlay(fn); },
    view: (id, patch) => runtime && runtime.setTableView(id, patch),
    filters: () => [],
    destroy() { closed = true; if (runtime) runtime.destroy(); },
  };
}

if (typeof window !== 'undefined') window.SiloBoards = Object.freeze({ parts, mount, tiles, describe, hasOverlay, widgetsOf });
