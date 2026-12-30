/* What the next question is about, on SILO's canvas (/v2/today.html?canvas=beacon).
 *
 * Blake, 2026-12-29: ask about the thing you are looking at. Plan and mockup:
 * https://claude.ai/artifact/UiKX8RD1pWYF2fENMD7WZM
 *
 * Tick rows of a board's or a build's table, or press a point on a chart, and
 * the chip over the question box says what is picked. Nothing picked, the
 * question is about the whole open board or build. Just before it is sent the
 * picked thing is read again as the person asking: what moved is said, and
 * what is gone (or could now be more than one row) is not asked about.
 *
 * Only this company's own switch turns it on: entities.meta.ask_about = 'on'.
 */
const MOST = 30;          // rows one question can be about
const FULL_MOST = 3;      // emails opened in full for a question
const NOT_OPENED = '(this message was not opened)';
const ID = /(^|_|\s)(id|no|number|num|code|sku|upc|key|email)$/i;
const CHANGES = /status|stage|state|date|_at$|day|note|comment|owner|assignee|updated/i;
const PRIVATE = /^_/;
// Where a row came with no id its key is only its place in the list, so the
// row is known by what is in it, as a tile's is.
const PLACE = /^#\d+$/;

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const blank = (v) => v === null || v === undefined || v === '';
const numeric = (v) => typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()));
const same = (a, b) => (blank(a) && blank(b)) || (numeric(a) && numeric(b) ? Number(a) === Number(b)
  : typeof a === 'object' || typeof b === 'object' ? JSON.stringify(a) === JSON.stringify(b) : String(a ?? '') === String(b ?? ''));
const words = (c) => String(c).replace(/_/g, ' ').trim();

/** Which row this is, by what names it and does not change: its own ids, else
 *  its words. A tile's rows carry no key, so the columns have to say. `wide`
 *  takes both, for a list that holds one id on several lines. */
export function nameOf(row, wide = false) {
  const cols = Object.keys(row).filter((c) => !PRIVATE.test(c) && !blank(row[c]) && typeof row[c] !== 'object');
  const ids = cols.filter((c) => ID.test(c));
  const said = cols.filter((c) => !numeric(row[c]) && !CHANGES.test(c));
  const by = wide ? cols.filter((c) => ids.includes(c) || said.includes(c)) : ids.length ? ids : said.length ? said : cols;
  return (wide ? '+' : '') + JSON.stringify(by.map((c) => [c, String(row[c])]));
}
/** { row } for the one row this names now; `why` where there is none, or where
 *  more than one could be it. */
export function findAgain(name, was, rows) {
  const like = rows.filter((r) => nameOf(r, name.startsWith('+')) === name);
  if (like.length === 1) return { row: like[0] };
  if (!like.length) return { why: 'gone' };
  const exact = like.filter((r) => Object.keys(was).every((c) => PRIVATE.test(c) || same(was[c], r[c])));
  return exact.length === 1 ? { row: exact[0] } : { why: 'unclear' };
}
/** The rows a pressed point stands for: its own panel's, on a split chart. */
// '01' and '1' are two names, as the chart draws them.
const called = (v) => (blank(v) ? '—' : String(v));
function at(rows, p) {
  const mine = p.panel ? rows.filter((r) => called(r[p.panel.field]) === called(p.panel.value)) : rows;
  const exact = mine.filter((r) => called(r[p.field]) === called(p.value));
  return exact.length ? exact : mine.filter((r) => same(r[p.field], p.value));
}
/** Is this column money, as the tiles say it is? */
const isMoney = (format, c) => { const T = globalThis.SiloTodayTiles, f = format ? format(c) : null; return !!T && f !== null && /^\$/.test(T.show(1, c, f || undefined)); };
/** What changed in a row since it was on screen: [{ what, was, now }]. */
export function movedIn(was, now, label, format) {
  return Object.keys(now).filter((c) => !PRIVATE.test(c) && c in was && !same(was[c], now[c]))
    .map((c) => ({ what: (label ? label + ', ' : '') + words(c), was: blank(was[c]) ? null : was[c], now: blank(now[c]) ? null : now[c], ...(numeric(now[c]) && isMoney(format, c) ? { money: true } : {}) }));
}
const labelOf = (row, cols) => { const c = cols.find((x) => !blank(row[x]) && !numeric(row[x]) && typeof row[x] !== 'object' && !/^[0-9a-f-]{36}$/i.test(row[x])); return c ? String(row[c]).slice(0, 60) : ''; };
/** The one figure worth adding up over what is picked, said short. */
export function totalOf(rows, cols, formatOf) {
  const T = globalThis.SiloTodayTiles;
  if (!T || !rows.length) return '';
  const col = cols.find((c) => !ID.test(c) && !/year|days?\b/i.test(words(c)) && T.additive(c) && formatOf(c) !== null && rows.every((r) => numeric(r[c])));
  if (!col) return '';
  const f = formatOf(col), sum = rows.reduce((t, r) => t + Number(r[col]), 0);
  return T.show(sum, col, f || undefined) + (f === 'money' ? '' : ' ' + words(col).toLowerCase());
}
const FORMAT = { currency: 'money', money: 'money', number: 'number', count: 'number', units: 'number', integer: 'number' };

/** What is picked, in the chip's words. */
function wordsOf(s, rows) {
  const total = totalOf(rows, s.cols, s.format);
  if (s.what === 'rows') return rows.length + ' selected' + (total ? ' · ' + total : '');
  const day = globalThis.SiloCanvasPictures && globalThis.SiloCanvasPictures.dayOf(s.point.value);
  return (day ? globalThis.SiloCanvasPictures.short(day) : String(s.point.value)).slice(0, 60) + (s.point.panel ? ', ' + called(s.point.panel.value).slice(0, 40) : '') + (total ? ' · ' + total : '');
}

/** o = { open() -> { place, kind, name, tile(id), board | build } | null, changed() } */
export function create(o) {
  // { place, block, what: 'rows' | 'point', rows: Map(name -> { row, key }), cols, format, point }
  let sel = null;
  const here = () => { const open = o.open(); return open && sel && sel.place === open.place ? sel : null; };

  function set(next) {
    const was = sel; sel = next;
    for (const s of [was, next]) if (s && s.paint) s.paint();
    o.changed();
  }
  const ticked = (place, id, name) => !!sel && sel.place === place && sel.block.id === id && sel.what === 'rows' && sel.rows.has(name);

  /** A tick beside each row of a drawn table. */
  function ticks(place, block, rows, cols, format, table, keyed) {
    if (!table || !rows.length || table.querySelector('.tc-askrow')) return;
    const trs = [...table.querySelectorAll('tbody > tr[data-row]')];
    const head = table.querySelector('thead > tr');
    if (!trs.length || !head) return;
    // Two rows nothing tells apart cannot be asked about one at a time.
    const names = new Map();
    for (const r of rows) for (const n of [nameOf(r), nameOf(r, true)]) names.set(n, (names.get(n) || 0) + 1);
    const only = (r) => [nameOf(r), nameOf(r, true)].find((n) => names.get(n) === 1);
    const th = el('th', 'tc-askrow'); th.setAttribute('aria-label', 'Ask about'); head.prepend(th);
    for (const tr of trs) {
      const td = el('td', 'tc-askrow'), row = rows[Number(tr.dataset.at ?? tr.dataset.row)];
      tr.prepend(td);
      if (!row) continue;
      if (block.byPlace && PLACE.test(String(row._key))) continue;
      const key = keyed && !PLACE.test(String(row._key)) ? String(row._key) : null, name = key || only(row);
      if (!name) continue;
      const box = el('input'), hit = el('label');
      box.type = 'checkbox'; box.checked = ticked(place, block.id, name); box.dataset.askRow = name;
      box.setAttribute('aria-label', 'Ask about ' + (labelOf(row, cols) || 'this row'));
      tr.classList.toggle('is-asked', box.checked);
      box.addEventListener('change', () => {
        const mine = sel && sel.place === place && sel.block.id === block.id && sel.what === 'rows' ? sel : null;
        const picked = new Map(mine ? mine.rows : []);
        if (box.checked && picked.size >= MOST) { box.checked = false; o.say(MOST + ' rows at most'); return; }
        if (box.checked) picked.set(name, { row: { ...row }, key }); else picked.delete(name);
        const paint = () => { for (const b of table.querySelectorAll('input[data-ask-row]')) { b.checked = ticked(place, block.id, b.dataset.askRow); b.closest('tr').classList.toggle('is-asked', b.checked); } };
        set(picked.size ? { place, block, what: 'rows', rows: picked, cols, format, keyed, paint } : null);
        paint();
      });
      hit.append(box); td.append(hit);
    }
    for (const tr of table.querySelectorAll('tfoot > tr')) tr.prepend(el('td', 'tc-askrow'));
    for (const td of table.querySelectorAll('.tc-row-cell')) td.colSpan += 1;
    // Drawn again, it is the new table that shows what is picked.
    if (sel && sel.place === place && sel.block.id === block.id && sel.what === 'rows') {
      sel.paint = () => { for (const b of table.querySelectorAll('input[data-ask-row]')) { b.checked = ticked(place, block.id, b.dataset.askRow); b.closest('tr').classList.toggle('is-asked', b.checked); } };
    }
  }

  const formats = (semantics) => (c) => (semantics && semantics[c] ? FORMAT[semantics[c]] || null : '');

  return {
    /** A tile's table was drawn (the renderer's onTable). After what draws on
     *  top of it, which counts its columns. */
    table(place, widget, rows, body, semantics) {
      queueMicrotask(() => { if (body.isConnected) ticks(place, { id: widget.id, title: widget.title || widget.report_title || 'Table', type: 'table' }, rows, Object.keys(rows[0] || {}), formats(semantics), body.querySelector('table'), false); });
    },
    grid(place, block, rows, columns, card) {
      const type = new Map(columns.map((c) => [c.name, c.type]));
      ticks(place, { ...block, type: 'grid' }, rows, columns.map((c) => c.name), (c) => (type.get(c) === 'money' ? 'money' : type.get(c) === 'number' ? 'number' : null), card && card.querySelector('table'), true);
    },
    /** A chart's point was pressed; pressed again, it is let go. */
    point(place, widget, p) {
      const open = o.open(), t = open && open.place === place && open.tile(widget.id);
      if (!t || document.body.classList.contains('is-editing-dashboard')) return;
      const spot = { field: p.field, value: p.value, panel: p.panel || null, measure: p.measure || null }, rows = at(t.rows, spot);
      if (!rows.length) return;
      if (here() && sel.what === 'point' && sel.block.id === widget.id && JSON.stringify(sel.point) === JSON.stringify(spot)) return set(null);
      const cfg = widget.visual_config || {}, cols = p.measure ? [p.measure] : [cfg.y_field, ...(cfg.measures || []), ...Object.keys(rows[0])].filter((c, i, all) => c && all.indexOf(c) === i && c !== p.field && c in rows[0]);
      set({ place, block: { id: widget.id, title: widget.title || widget.report_title || 'Chart', type: widget.visual_type }, what: 'point', point: spot, drawn: rows.map((r) => ({ ...r })), cols, format: formats(t.semantics),
        paint() { const tile = document.querySelector('.dw[data-widget-id="' + CSS.escape(widget.id) + '"]'); if (tile) tile.classList.toggle('is-asked', !!sel && sel.what === 'point' && sel.block.id === widget.id); } });
    },
    clear() { if (sel) set(null); },
    /** The chip's words, or '' where nothing is picked on what is open. */
    said() {
      const s = here();
      return s ? wordsOf(s, s.what === 'rows' ? [...s.rows.values()].map((r) => r.row) : s.drawn) : '';
    },
    /** What a question asked now is about, held as it is on screen. `read`
     *  reads it again: { item } to send, or { stop } with why it is not. */
    take() {
      const open = o.open();
      if (!open) return null;
      const s = here(), held = s && { ...s, rows: s.rows && new Map(s.rows), drawn: s.drawn };
      return { place: open.place, kind: open.kind, name: open.name, said: s ? this.said() : '', async read() {
        const got = await (open.kind === 'board' ? readBoard(open, held) : readBuild(open, held));
        // The line over the answer is of what was sent, whatever is picked since.
        if (held && got.now) got.said = wordsOf(held, got.now);
        if (sel !== s || !s) return got;
        // Gone, it is let go; moved, what is picked is what it is now.
        if (got.stop && !got.again) set(null);
        else if (got.now) { if (s.what === 'point') s.drawn = got.now; else [...s.rows.values()].forEach((r, i) => { r.row = { ...got.now[i] }; }); o.changed(); }
        return got;
      } };
    },
  };
}

const GONE = { board: 'This board is no longer there for you, so the question was not sent.', build: 'This build is no longer there for you, so the question was not sent.' };
const stopRow = (why, n) => ({ stop: why === 'unclear' ? 'More than one row could be the one you picked now, so the question was not sent.' : (n > 1 ? 'A row you picked' : 'The row you picked') + ' is no longer there, so the question was not sent.' });
const LOST = 'What you picked is no longer there, so the question was not sent.';

/** The picked rows or point, against the rows as they are now. */
function pickedNow(s, rows, keyOf) {
  if (s.what === 'point') {
    const now = at(rows, s.point);
    if (!now.length) return { stop: LOST };
    const one = now.length === 1 && s.drawn.length === 1;
    const moved = one ? movedIn(s.drawn[0], now[0], '', s.format) : now.length !== s.drawn.length || now.some((r, i) => movedIn(s.drawn[i], r).length)
      ? s.cols.filter((c) => now.concat(s.drawn).every((r) => numeric(r[c])) && globalThis.SiloTodayTiles.additive(c)).map((c) => { const sum = (list) => Math.round(list.reduce((t, r) => t + Number(r[c]), 0) * 1e6) / 1e6; return { what: words(c), was: sum(s.drawn), now: sum(now), ...(isMoney(s.format, c) ? { money: true } : {}) }; }).filter((m) => m.was !== m.now) : [];
    return { rows: now, moved, extra: { ...s.point } };
  }
  const out = [], moved = [];
  for (const [name, had] of s.rows) {
    const found = keyOf && had.key ? { row: rows.find((r) => keyOf(r) === had.key), why: 'gone' } : findAgain(name, had.row, rows);
    if (!found.row) return stopRow(found.why, s.rows.size);
    out.push(found.row);
    moved.push(...movedIn(had.row, found.row, s.rows.size > 1 ? labelOf(found.row, s.cols) : '', s.format));
  }
  return { rows: out, moved, extra: { picked: out.length } };
}
const capped = (rows) => rows.slice(0, MOST);

async function readBoard(open, s) {
  const live = await open.tilesNow();
  if (!live) return { stop: GONE.board };
  const c = open.context();
  if (!c) return { stop: 'The board is still opening. Ask again in a moment.', again: true };
  const base = { kind: 'board', id: open.id, version: c.updated_at, title: c.name, filters: c.filters };
  if (!s) return { item: { ...base, what: 'whole', as_shown: true, blocks: c.tiles.map((t) => {
    const rows = live.get(t.id) === t.sql && t.rows;
    return { title: t.title, type: t.visual, rows: (rows || []).slice(0, 5), total_rows: rows ? rows.length : null, as_of: t.as_of, unread: !rows };
  }) } };
  const t = open.tile(s.block.id);
  if (!t || !live.has(s.block.id)) return { stop: LOST };
  if (!live.get(s.block.id) || live.get(s.block.id) !== t.widget.query_sql) return { stop: 'This tile changed since you opened the board, so the question was not sent. Open the board again.' };
  const got = await t.again();
  if (!got) return { stop: LOST };
  if (got.error) throw new Error(got.error);
  const now = pickedNow(s, got.rows, null);
  if (now.stop) { void t.draw(); return now; }
  if (now.moved.length) void t.draw();
  return { item: { ...base, what: s.what, block: s.block, rows: capped(now.rows), total_rows: now.extra.field ? now.rows.length : null, sql: got.sql, as_of: got.asOf || null, moved: now.moved, ...now.extra }, now: now.rows };
}

async function readBuild(open, s) {
  if (s && s.keyed) for (const r of [...s.rows.values()].filter((x) => x.key).slice(0, FULL_MOST)) await open.build.full(r.key);
  const now = await open.build.again();
  if (!now) return { stop: GONE.build };
  const b = now.build, base = { kind: 'build', id: b.id || null, version: b.version ?? null, title: b.title };
  const plain = (r) => { const out = {}; for (const [k, v] of Object.entries(r)) if (k === '_full' || !PRIVATE.test(k)) out[k] = v; return out; };
  if (!s) {
    return { item: { ...base, what: 'whole', blocks: b.spec.blocks.map((x) => {
      if (x.type === 'grid') return { title: x.title || b.title, type: 'grid', rows: (b.rows || []).slice(0, MOST).map(({ _full, ...r }) => plain(r)), total_rows: (b.rows || []).length, as_saved: now.asSaved, unread: !!now.gridError };
      if (x.type === 'checklist') return { title: x.title || 'Checklist', type: x.type, rows: x.items.slice(0, MOST).map((i) => ({ item: i.text ?? i.label ?? i.item, done: !!i.done })), total_rows: x.items.length };
      if (x.type === 'notes') return { title: x.title || 'Notes', type: x.type, text: x.text };
      if (x.type === 'what_if') return { title: x.title || 'What if', type: x.type, text: JSON.stringify(x.calculation) };
      // Made from the tracker's rows, which go once, in the tracker itself.
      if (x.view && ['kpi', 'line', 'bars', 'table', 'cards'].includes(x.type)) {
        const here = (b.rows || []).length > 0, f = globalThis.SiloBuilds.figure(b, x), rows = x.type === 'cards' || !here ? [] : f.rows;
        return { title: x.title || 'Cards', type: x.type, rows: rows.slice(0, 12), total_rows: x.type === 'cards' ? f.keys.length : rows.length, as_saved: now.asSaved, unread: !here, ...(f.note ? { text: f.note } : {}) };
      }
      const read = now.data[x.source] || {};
      return { title: x.title, type: x.type, rows: (read.rows || []).slice(0, 12), total_rows: (read.rows || []).length, unread: !read.rows };
    }) } };
  }
  if (s.keyed) {
    if (now.gridError) throw new Error(now.gridError);
    const rows = b.rows || [], got = pickedNow(s, rows, (r) => String(r._key));
    if (got.stop) return got;
    const g = b.spec.blocks.find((x) => x.type === 'grid'), src = g && b.spec.sources.find((x) => x.id === g.source);
    return { item: { ...base, what: 'rows', block: s.block, rows: capped(got.rows).map((r) => plain(g && g.detail && !r._manual && !r._full ? { ...r, _full: NOT_OPENED } : r)), as_saved: now.asSaved, sql: src && src.kind === 'sql' ? src.sql : '', moved: got.moved, ...got.extra }, now: got.rows };
  }
  const t = open.tile(s.block.id), src = t && b.spec.sources.find((x) => x.kind === 'sql' && x.sql === t.widget.query_sql);
  if (!src) return { stop: LOST };
  const read = now.data[src.id] || {};
  if (!read.rows) throw new Error(read.error || 'It could not be read just now.');
  const got = pickedNow(s, read.rows, null);
  if (got.stop) return got;
  return { item: { ...base, what: s.what, block: s.block, rows: capped(got.rows), total_rows: got.extra.field ? got.rows.length : null, sql: src.sql, moved: got.moved, ...got.extra }, now: got.rows };
}

if (typeof window !== 'undefined') window.SiloAskAbout = Object.freeze({ create, nameOf, findAgain, movedIn, totalOf, at });
