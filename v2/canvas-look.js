/* How the SILO canvas draws the dashboard's own tiles (/v2/today.html?canvas=beacon).
 *
 * The tiles, their rows, clicks, sorting and full size stay the renderer's
 * (v3/js/dashboard-renderer.js); this only dresses what it drew, and only
 * where a runtime is given it: `createRuntime({ look: SiloCanvasLook.create() })`.
 * /v3/dashboard.html gives none, and neither editing nor full size is dressed.
 *
 *   option()   the chart, in the canvas's own terms: last year pale, what was
 *              added solid, what fell short dashed; a line with its week's peaks
 *   draw()     a ranking of products, each standing on its own bar
 *   drawn()    a number, a table: the lead number on blue, products beside
 *              their names, days late as boxes past a line
 *   compose()  an answer's tiles: the total on the chart it adds up to, the
 *              rest beside it
 *
 * Nothing here reads data except the product pictures it is handed, names a
 * company, or changes a stored tile.
 */
(function (global) {
  'use strict';
  var PRODUCT = /^(product|item|style)(_?(name|title|type|category))?$/i;
  var LATE = /(^|_)days?_(late|overdue|past(_\w+)?|behind)$/i;
  var PER_DOLLAR = /(^|_)(mer|roas)(_|$)/i;
  // A price or an average is not part of a whole, and an order's number is not a quantity.
  var NOT_PARTS = /(^|_)(price|rate|avg|average|mean|median|per|unit_cost|aov|cp[acmo]|msrp|limit|balance)(_|$)/i, A_NAME = /(^|_)(id|no|number|num|code|sku|upc|year)$/i;
  var ADDS_UP = { currency: 1, number: 1, count: 1, units: 1 };
  var SVG = 'http://www.w3.org/2000/svg';

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function num(v) { if (v === null || v === undefined || v === '') return null; var n = Number(v); return isFinite(n) ? n : null; }
  function P() { return global.SiloCanvasPictures; }
  function prior(col, of) { var T = global.SiloTodayTiles; return T && T.period ? T.period(col, of) : null; }

  /* The palette's tokens as plain colours, which is all a chart can take. */
  var ctx = null, inks = {};
  function colours() {
    var key = global.SiloChart.isDark() ? 'dark' : 'light';
    if (inks[key]) return inks[key];
    if (!ctx) { var c = document.createElement('canvas'); c.width = c.height = 1; ctx = c.getContext('2d', { willReadFrequently: true }); }
    var css = getComputedStyle(document.documentElement);
    var rgb = function (name) { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = css.getPropertyValue(name).trim() || '#000'; ctx.fillRect(0, 0, 1, 1); return Array.prototype.slice.call(ctx.getImageData(0, 0, 1, 1).data, 0, 3); };
    var out = function (a) { return 'rgb(' + a.join(',') + ')'; };
    var blue = rgb('--bcn-accent'), surface = rgb('--bcn-surface'), red = rgb('--bcn-neg');
    var mix = function (a, b, part) { return out(a.map(function (v, i) { return Math.round(v * part + b[i] * (1 - part)); })); };
    return (inks[key] = { blue: out(blue), pale: mix(blue, surface, 0.2), wash: 'rgba(' + blue.join(',') + ',0.09)', red: out(red), redWash: mix(red, surface, 0.07),
      surface: out(surface), ink: out(rgb('--bcn-ink')), ink3: out(rgb('--bcn-ink-3')), quiet: out(rgb('--bcn-ink-4')), rule: out(rgb('--bcn-border-strong')) });
  }

  function dates(shaped) { return shaped.points.map(function (p) { return P().dayOf(p.label); }); }
  function everyDay(ds) { return ds.length > 1 && ds.every(function (d, i) { return d && (!i || Math.round((d - ds[i - 1]) / 864e5) === 1); }); }
  function weekday(d) { return d.toLocaleDateString('en-US', { weekday: 'short' }); }
  function short(v) { return global.SiloChart.compact(v.value, v.semantic); }

  /** [what is measured, the same measure for an earlier period], or null. */
  function pairOf(shaped) {
    var s = shaped.series;
    if (!s || s.length !== 2 || shaped.hasSecondAxis || !prior(s[1].field, s[0].field)) return null;
    return s;
  }
  function lastWord(field, of) { return String(prior(field, of) || '').replace(/^(vs |the )/, ''); }

  function tooltip(option, shaped, was, value, semantic) {
    var say = function (v) { return v === null ? '—' : global.SiloChart.formatValue(v, semantic); }, esc = global.SiloChart.esc;
    return Object.assign({}, option.tooltip, { formatter: function (params) {
      var i = (Array.isArray(params) ? params[0] : params).dataIndex, p = shaped.points[i], d = P().dayOf(p.label);
      var a = num(value[i]), b = num(was[i]), line = function (k, v) { return '<div style="display:flex;gap:12px;justify-content:space-between"><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>'; };
      return '<div style="font-size:11px;opacity:.7">' + esc(d ? weekday(d) + ', ' + P().short(d) : p.label) + '</div>' + line(global.SiloChart.columnLabel(shaped.series[0].field), say(a))
        + line(cap(lastWord(shaped.series[1].field, shaped.series[0].field)), say(b)) + (a !== null && b !== null ? line(a < b ? 'Short' : 'Added', say(Math.abs(a - b))) : '');
    } });
  }
  function cap(t) { return t ? t.charAt(0).toUpperCase() + t.slice(1) : t; }

  /** Last year pale, what was added on top of it solid, what fell short of it dashed. */
  function gain(option, shaped, pair, size) {
    var c = colours(), now = pair[0].data.map(num), was = pair[1].data.map(num), n = now.length;
    if (n > 16 || now.concat(was).some(function (v) { return v !== null && v < 0; })) return null;
    var ds = dates(shaped), daily = everyDay(ds) && n <= 7, sem = pair[0].semantic || shaped.semantic;
    var narrow = size.w && size.w / n < 46;
    var gap = function (i) { return now[i] === null || was[i] === null ? 0 : now[i] - was[i]; };
    var label = function (i, sign) { return { show: !narrow && !!gap(i), position: 'top', distance: 5, formatter: function () { return sign + short({ value: Math.abs(gap(i)), semantic: sem }); }, color: sign === '+' ? c.ink : c.red, fontWeight: 700, fontSize: 12.5, fontFamily: option.xAxis.axisLabel.fontFamily }; };
    var bar = { type: 'bar', stack: 'of', barMaxWidth: 78, barCategoryGap: '34%', emphasis: { disabled: true } };
    var top = [3, 3, 0, 0];
    return Object.assign({}, option, {
      color: undefined, legend: undefined, siloSized: true,
      tooltip: tooltip(option, shaped, was, now, sem),
      grid: { left: 2, right: 2, top: 30, bottom: 2, containLabel: true },
      xAxis: Object.assign({}, option.xAxis, { axisLine: { show: true, lineStyle: { color: c.rule } }, axisLabel: Object.assign({}, option.xAxis.axisLabel, { fontSize: 12, color: c.ink3,
        formatter: function (v) { var d = P().dayOf(v); return !d ? option.xAxis.axisLabel.formatter(v) : daily ? weekday(d) : P().short(d); } }) }),
      yAxis: { type: 'value', show: false, axisLabel: { show: false }, min: 0, max: Math.max.apply(null, now.concat(was).map(function (v) { return v || 0; })) || 1 },
      series: [
        Object.assign({ name: pair[1].field, data: now.map(function (v, i) { return was[i] === null ? null : v === null ? was[i] : Math.min(v, was[i]); }), itemStyle: { color: c.pale } }, bar),
        Object.assign({ name: pair[0].field, data: now.map(function (v, i) { return was[i] === null ? { value: v, label: { show: false } } : { value: Math.max(0, gap(i)), label: gap(i) > 0 ? label(i, '+') : { show: false } }; }),
          itemStyle: { color: c.blue, borderRadius: top, borderColor: c.surface, borderWidth: 1 } }, bar),
        Object.assign({ name: 'short', data: now.map(function (v, i) { return { value: Math.max(0, -gap(i)), label: gap(i) < 0 ? label(i, '−') : { show: false }, itemStyle: { opacity: gap(i) < 0 ? 1 : 0 } }; }),
          itemStyle: { color: c.redWash, borderColor: c.red, borderWidth: 1.3, borderType: 'dashed' } }, bar),
      ],
    });
  }
  function gainKey(pair) {
    var k = el('div', 'cl-key');
    [['was', cap(lastWord(pair[1].field, pair[0].field))], ['added', 'Added'], ['short', 'Short']].forEach(function (x) { var s = el('span'); s.append(el('i', 'cl-key--' + x[0]), x[1]); k.append(s); });
    return k;
  }

  /** A line: the brand blue, the earlier period dashed behind it, each week's best day named. */
  function line(option, shaped, pair, size) {
    var c = colours(), one = shaped.series.length === 1;
    if (!pair && !one) return null;
    var now = shaped.series[0], data = now.data.map(num), ds = dates(shaped), daily = everyDay(ds) && ds.length >= 14 && ds.length <= 62;
    var sem = now.semantic || shaped.semantic, narrow = size.w && size.w < 460, marks = [];
    if (daily) {
      for (var end = data.length; end > 0; end -= 7) {
        var from = Math.max(0, end - 7), best = null;
        if (end - from < 4) break;
        for (var i = from; i < end; i++) if (data[i] !== null && (best === null || data[i] > data[best])) best = i;
        // The last point carries its own number.
        if (best !== null && best !== data.length - 1) marks.push(best);
      }
      if (narrow) marks = marks.slice(0, 2);
    }
    var font = option.xAxis.axisLabel.fontFamily;
    var first = Object.assign({}, option.series[0], { smooth: 0, itemStyle: { color: c.blue }, lineStyle: { width: 3, color: c.blue, join: 'round' }, areaStyle: { color: c.wash }, z: 4,
      showSymbol: true, showAllSymbol: true, symbol: function (v, p) { return p.dataIndex === data.length - 1 ? 'circle' : 'none'; }, symbolSize: 9,
      endLabel: { show: true, distance: 9, formatter: function (p) { return short({ value: p.value, semantic: sem }); }, color: c.ink, fontWeight: 700, fontSize: 13, fontFamily: font },
      markPoint: { silent: true, symbol: 'circle', symbolSize: 9, itemStyle: { color: c.surface, borderColor: c.blue, borderWidth: 2.5 }, animation: false,
        data: marks.map(function (i) { return { coord: [i, data[i]], label: { show: true, position: 'top', distance: 7, color: c.ink, fontWeight: 700, fontSize: 12.5, fontFamily: font,
          formatter: (narrow ? '' : weekday(ds[i]) + ' ') + short({ value: data[i], semantic: sem }) } }; }) } });
    var series = [first];
    if (pair) series.push(Object.assign({}, option.series[1], { smooth: 0, itemStyle: { color: c.quiet }, lineStyle: { width: 2, type: [4, 4], color: c.quiet }, areaStyle: undefined, z: 3, showSymbol: false,
      endLabel: { show: true, distance: 9, formatter: lastWord(pair[1].field, pair[0].field), color: c.ink3, fontSize: 12, fontFamily: font } }));
    return Object.assign({}, option, { series: series, legend: undefined, siloSized: true,
      tooltip: pair ? tooltip(option, shaped, pair[1].data, pair[0].data, sem) : option.tooltip,
      grid: { left: 2, right: pair ? 74 : 56, top: 30, bottom: 2, containLabel: true },
      xAxis: Object.assign({}, option.xAxis, { boundaryGap: false, axisLine: { show: true, lineStyle: { color: c.rule } }, axisLabel: Object.assign({}, option.xAxis.axisLabel, { fontSize: 12, color: c.ink3, alignMinLabel: 'left',
        interval: daily ? function (i) { return (data.length - 1 - i) % (narrow ? 14 : 7) === 0 || (i === 0 && (data.length - 1) % 7 > 3); } : undefined,
        formatter: function (v) { var d = P().dayOf(v); return d ? P().short(d) : option.xAxis.axisLabel.formatter(v); } }) }) });
  }

  function option(widget, shaped, made, size) {
    var pair = pairOf(shaped), plain = !(widget.visual_config || {}).target_field && !(widget.visual_config || {}).rules, out = null;
    if (!plain || !made.series || !made.series.length) return made;
    if (widget.visual_type === 'bar' && pair && made.xAxis && !Array.isArray(made.xAxis) && !(widget.visual_config || {}).stacked && ADDS_UP[pair[0].semantic || shaped.semantic || 'number']) out = gain(made, shaped, pair, size);
    if (widget.visual_type === 'line' && made.xAxis && !Array.isArray(made.xAxis)) out = line(made, shaped, pair, size);
    if (out) return out;
    // Any other single measure keeps its own chart, in the brand's blue.
    if (shaped.series.length === 1 && widget.visual_type === 'bar') return Object.assign({}, made, { color: [colours().blue], series: made.series.map(function (s, i) { return i ? s : Object.assign({}, s, { colorBy: 'series' }); }) });
    return made;
  }

  /* ------------------------------------------------------------- the tiles */

  function semanticIs(v, set) { return !!set[v]; }
  function sum(rows, col) { return rows.reduce(function (t, r) { return t + (num(r[col]) || 0); }, 0); }

  function create(o) {
    o = o || {};
    var tiles = {}, grid = null, redraw = null, order = null, gone = false;
    var asked = {}, found = {};

    /** Pictures known for these names, asking once for the ones that are not. */
    function pictures(widget, col, names) {
      if (!o.pictures || !PRODUCT.test(col)) return {};
      names = names.map(function (n) { return n === null || n === undefined ? '' : String(n); }).filter(Boolean);
      var kind = /type|category/i.test(col) ? 'type' : 'title', want = names.filter(function (n) { return !asked[kind + '|' + n]; }).slice(0, 40);
      want.forEach(function (n) { asked[kind + '|' + n] = true; });
      if (want.length) o.pictures(kind, want).then(function (got) {
        var any = false;
        Object.keys(got || {}).forEach(function (n) { if (/^https:\/\/[^\s"'<>\\]+$/.test(got[n])) { found[kind + '|' + n] = got[n]; any = true; } });
        if (any && !gone) Object.keys(tiles).forEach(function (id) { if (tiles[id].product) redraw(id); });
      }).catch(function () { /* the tile is whole without them */ });
      var out = {};
      names.forEach(function (n) { if (found[kind + '|' + n]) out[n] = found[kind + '|' + n]; });
      return out;
    }
    function thumb(src, cls) { var im = el('img', cls); im.src = src; im.alt = ''; im.loading = 'lazy'; im.referrerPolicy = 'no-referrer'; im.addEventListener('error', function () { im.remove(); }); return im; }

    /** Its own drawing instead of a chart. True when it drew. */
    function draw(x) {
      var cfg = x.widget.visual_config || {}, s = x.shaped, col = s.xField;
      if (x.widget.visual_type !== 'bar' || s.series.length !== 1 || cfg.cross_filter || cfg.drill_to || cfg.target_field || cfg.rules || cfg.stacked || !PRODUCT.test(col || '')) return false;
      var pts = s.points.filter(function (p) { return num(p.value) !== null; });
      keep(x).product = true;
      var pics = pictures(x.widget, col, pts.map(function (p) { return p.label; }));
      if (pts.length < 2 || pts.length > 8 || pts.length !== s.points.length || pts.some(function (p) { return num(p.value) < 0; })) return false;
      if (Object.keys(pics).length * 2 < pts.length || (x.body.clientWidth || 999) / pts.length < 44) return false;
      var max = Math.max.apply(null, pts.map(function (p) { return num(p.value); }));
      if (!(max > 0)) return false;
      var list = el('ul', 'cl-stand'), sem = s.series[0].semantic || s.semantic;
      pts.forEach(function (p) {
        var li = el('li'), v = num(p.value), top = el('span', 'cl-stand-top'), bar = el('i');
        li.title = p.label + ': ' + global.SiloChart.formatValue(v, sem);
        if (pics[p.label]) top.append(thumb(pics[p.label]));
        bar.style.height = Math.max(1, v / max * 100) + '%';
        top.append(bar);
        // The picture stands on the bar, so the bar's room is what is left under it.
        li.append(top, el('b', 'bcn-num', short({ value: v, semantic: sem })), el('small', null, p.label));
        // Pressed, it is what the next question is about.
        if (x.press) {
          li.classList.add('cl-press'); li.setAttribute('role', 'button'); li.tabIndex = 0; li.setAttribute('aria-label', li.title);
          li.addEventListener('click', function () { x.press(p.label); });
          li.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); x.press(p.label); } });
        }
        list.append(li);
      });
      x.body.replaceChildren(list);
      crown(x);
      return true;
    }

    /** What goes over a chart: its total, when the answer gave one that is the chart's own. */
    function head(x) {
      var pair = pairOf(x.shaped);
      if (x.widget.visual_type === 'bar' && x.option.siloSized && pair) x.el.querySelector('.dw-head-text').after(gainKey(pair));
      crown(x);
    }
    /** The number that goes over a tile, as its own query answered. */
    function crown(x) {
      if (!x.over) return null;
      var box = el('div', 'cl-total' + (x.widget.visual_type === 'table' ? ' cl-total--count' : '')), c = x.over.widget.visual_config || {};
      if (x.over.rows && x.over.rows.length) {
        var n = el('div');
        n.innerHTML = global.SiloChart.kpiHtml(x.over.rows, c, x.over.semantics);
        while (n.firstChild) box.append(n.firstChild);
        words(box);
      } else box.append(el('p', 'cl-of', x.over.rows ? 'No number' : 'The number could not be read just now'));
      x.body.prepend(box);
      if (x.widget.visual_type !== 'table') x.body.classList.add('cl-headed');
      return box;
    }
    function keepOver(x) { if (!x.body.querySelector('.cl-total')) crown(x); }

    /** "up vs last year ($293,000)" says it in three words. */
    function words(root) {
      var note = root.querySelector('.dw-kpi-delta-note'), m = note && /^(?:up|down|unchanged) vs (.+?) \((.+?)\)/.exec(note.textContent);
      if (m) note.textContent = m[2] + ' ' + m[1].replace(/^the /, '');
      var label = root.querySelector('.dw-kpi-label');
      // A plain total of its own column is what the title already says.
      if (label && (/^sum of .+ · \d+ rows$/.test(label.textContent) || !/ of .+ · \d+ rows$/.test(label.textContent))) { label.classList.add('cl-quiet'); }
    }

    function keep(x) { var t = tiles[x.widget.id] = tiles[x.widget.id] || {}; t.widget = x.widget; t.rows = x.rows; t.body = x.body; t.el = x.el; return t; }

    function drawn(x) {
      keep(x);
      // The report's own name under the tile's is not a second title.
      var sub = x.el.querySelector('.dw-sub');
      if (sub) sub.classList.toggle('cl-quiet', sub.textContent === x.widget.report_title);
      var type = x.widget.visual_type;
      if (type === 'kpi') number(x);
      if (type === 'table') table(x);
      if (type === 'kpi' || type === 'line') lead();
    }

    function number(x) {
      words(x.body);
      var cfg = x.widget.visual_config || {}, row = x.rows[0] || {}, box = x.body.querySelector('.dw-kpi');
      if (!box || x.rows.length !== 1 || !PER_DOLLAR.test(cfg.y_field || '') || !cfg.compare_field) return;
      var pic = P().coins(num(row[cfg.compare_field]), num(row[cfg.y_field]));
      if (pic) { box.classList.add('cl-coined'); box.append(pic); }
    }

    /** The board's first number leads it, on blue, with its own days behind it. */
    function lead() {
      if (o.answer || !order) return;
      var first = order().filter(function (w) { return w.visual_type === 'kpi'; })[0], t = first && tiles[first.id];
      if (!t || !t.body.isConnected) return;
      Array.prototype.forEach.call(grid.querySelectorAll('.cl-lead'), function (n) { if (n !== t.el) n.classList.remove('cl-lead'); });
      var ok = !!t.body.querySelector('.dw-kpi-value');
      t.el.classList.toggle('cl-lead', ok);
      var old = t.el.querySelector('.cl-wave'); if (old) old.remove();
      if (!ok) return;
      var field = (first.visual_config || {}).y_field;
      var days = Object.keys(tiles).map(function (id) { return tiles[id]; }).filter(function (x) { return x.widget.visual_type === 'line' && x.rows[0] && field in x.rows[0]; })[0];
      if (!days) return;
      var by = (days.widget.visual_config || {}).x_field, rows = days.rows.slice();
      if (by && rows.every(function (r) { return P().dayOf(r[by]); })) rows.sort(function (a, b) { return String(a[by]) < String(b[by]) ? -1 : 1; });
      var v = rows.map(function (r) { return num(r[field]); }).filter(function (n) { return n !== null; });
      if (v.length < 5) return;
      var lo = Math.min.apply(null, v), hi = Math.max.apply(null, v), path = v.map(function (n, i) { return (i ? 'L' : 'M') + (i / (v.length - 1) * 100).toFixed(2) + ' ' + (38 - (hi > lo ? (n - lo) / (hi - lo) : 0.5) * 32).toFixed(2); }).join('');
      var s = document.createElementNS(SVG, 'svg');
      s.setAttribute('class', 'cl-wave'); s.setAttribute('viewBox', '0 0 100 44'); s.setAttribute('preserveAspectRatio', 'none'); s.setAttribute('aria-hidden', 'true');
      [['cl-wave-under', path + 'L100 44L0 44z'], ['cl-wave-line', path]].forEach(function (p) { var n = document.createElementNS(SVG, 'path'); n.setAttribute('class', p[0]); n.setAttribute('d', p[1]); s.append(n); });
      t.el.querySelector('.dw').append(s);
    }

    function table(x) {
      var cfg = x.widget.visual_config || {}, grid = x.body.querySelector('table.dw-table');
      if (grid) statuses(grid);
      if (!grid || !x.rows.length || cfg.table_layout) return;
      var trs = Array.prototype.slice.call(grid.querySelectorAll('tbody tr')), heads = grid.querySelectorAll('thead th');
      var cell = function (tr, col) { return Array.prototype.filter.call(tr.children, function (c) { return c.dataset.col === col; })[0]; };
      var cols = trs[0] ? Array.prototype.map.call(trs[0].children, function (c) { return c.dataset.col; }) : [];
      // Its product, beside its name.
      if (PRODUCT.test(cols[0] || '') && !Object.keys(x.rows[0]).some(function (c) { return x.semantics[c] === 'image'; })) {
        tiles[x.widget.id].product = true;
        var pics = pictures(x.widget, cols[0], trs.map(function (tr) { return cell(tr, cols[0]).dataset.value; }));
        if (Object.keys(pics).length) {
          grid.classList.add('cl-pictured');
          trs.forEach(function (tr) { var td = cell(tr, cols[0]), src = pics[td.dataset.value]; if (src) td.style.backgroundImage = 'url("' + src + '")'; });
        }
        share(x, trs, heads, cols, cell);
      }
      late(x, grid, trs, cols, cell, crown(x));
    }

    /** "in_review" is "In review" to read; the value under it stays the record's. */
    function statuses(grid) {
      grid.querySelectorAll('tbody td[data-col$="status" i], tbody td[data-col$="stage" i]').forEach(function (td) {
        var v = td.textContent.trim();
        if (!td.firstElementChild && /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(v)) td.textContent = v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ');
      });
    }

    /** How much of the whole each line is, by the first money column. */
    function share(x, trs, heads, cols, cell) {
      var col = cols.filter(function (c) { return x.semantics[c] === 'currency' && !NOT_PARTS.test(c); })[0];
      if (!col || x.hasMore || x.rows.length < 3 || x.rows.length > 40 || trs.length > x.rows.length) return;
      var all = sum(x.rows, col);
      if (!(all > 0) || x.rows.some(function (r) { return (num(r[col]) || 0) < 0; })) return;
      var max = Math.max.apply(null, x.rows.map(function (r) { return num(r[col]) || 0; }));
      var th = el('th', 'cl-share', 'Share of ' + global.SiloChart.columnLabel(col, x.semantics).toLowerCase());
      heads[0].after(th);
      trs.forEach(function (tr) {
        var td = el('td', 'cl-share'), r = x.rows[Number(tr.dataset.row)], v = r ? num(r[col]) : null;
        if (v !== null) { var run = el('span', 'cl-run'), i = el('i'); i.style.width = v / max * 100 + '%'; run.append(i); td.append(run, el('b', 'bcn-num', Math.round(v / all * 100) + '%')); }
        cell(tr, cols[0]).after(td);
      });
      var foot = x.body.querySelector('tfoot tr'); if (foot) foot.firstElementChild.after(el('td', 'cl-share'));
      if (trs[0].querySelector('[data-col="' + col + '"]')) x.body.querySelector('table').classList.add('cl-shared');
    }

    /** Days past a date, as the box that is that far past the line. */
    function late(x, grid, trs, cols, cell, box) {
      var col = cols.filter(function (c) { return LATE.test(c || ''); })[0], rows = trs.map(function (tr) { return x.rows[Number(tr.dataset.row)]; });
      if (!col || !trs.length || trs.length > 12 || rows.some(function (r) { return !r || num(r[col]) < 0; })) return;
      var max = Math.max.apply(null, rows.map(function (r) { return num(r[col]); }));
      if (!(max > 0)) return;
      trs.forEach(function (tr, i) {
        var td = cell(tr, col), n = num(rows[i][col]), hold;
        // No date is not zero days: it stays as the table wrote it.
        if (n === null) return;
        hold = el('span', 'cl-late');
        hold.append(P().track(n, max), el('b', null, n.toLocaleString('en-US') + (n === 1 ? ' day' : ' days')));
        td.classList.add('cl-late-cell'); td.replaceChildren(hold);
      });
      grid.classList.add('cl-lates');
      if (!box) return;
      // One tile where there were two: how many, then each of them.
      var extra = cols.filter(function (c) { return c !== col && c !== cols[0]; }), units = extra.filter(function (c) { return !A_NAME.test(c) && !NOT_PARTS.test(c) && semanticIs(x.semantics[c] || 'number', ADDS_UP) && rows.every(function (r) { return typeof r[c] === 'number' || num(r[c]) !== null; }); })[0];
      // The units are this list's, so only where the list is all that was counted.
      var kpi = box.querySelector('.dw-kpi'), c = x.over.widget.visual_config || {}, all = !x.hasMore && !!kpi && num(x.over.rows[0][c.y_field]) === x.rows.length && trs.length === x.rows.length;
      if (units && all) kpi.append(el('div', 'cl-of', global.SiloChart.formatValue(sum(rows, units), x.semantics[units]) + ' ' + global.SiloChart.columnLabel(units, x.semantics).toLowerCase()));
      if (extra.length <= 2) {
        grid.classList.add('cl-lates--few');
        // With no heading over them, the units say what they are.
        if (units) trs.forEach(function (tr) { cell(tr, units).append(' ' + global.SiloChart.columnLabel(units, x.semantics).toLowerCase()); });
      }
      x.el.classList.add('cl-counted');
    }

    return {
      /** Given once by the runtime that uses it. */
      start: function (r) { grid = r.gridEl; redraw = r.redraw; order = r.order; },
      /** A tile is about to be drawn again. */
      clear: function (tile, body) { if (tile) { tile.classList.remove('cl-counted'); var k = tile.querySelector('.cl-key'); if (k) k.remove(); } body.classList.remove('cl-headed'); },
      option: option, draw: draw, head: head, drawn: drawn,
      /** The number tile compose() set over this one, still to be read by its own query. */
      over: function (widget) { return ((widget.visual_config || {}).look || {}).over || null; },
      keepOver: keepOver,
      destroy: function () { gone = true; tiles = {}; },
    };
  }

  /* ---------------------------------------------------------- an answer's tiles */

  function same(a, b) { return a !== null && b !== null && Math.abs(a - b) <= Math.max(0.011, Math.abs(a) * 1e-4); }
  function key(t) { return String(t || '').toLowerCase().replace(/\s*[·(|,-]\s*(\d+\s*d(ays?)?|this week|last 7 days).*$/, '').replace(/[^a-z0-9]+/g, ' ').trim(); }

  /* Two numbers being equal today does not make them one measure. A tile is put
   * on another only where both statements read the same records and work the
   * figure out the same way. Anything this cannot read for certain is "no",
   * and the tile keeps its own place. */

  /** The statement outside quotes in lower case, spaces as one; null if it holds a comment. */
  function flat(sql) {
    var parts = String(sql || '').trim().replace(/[\s;]+$/, '').split(/('(?:[^']|'')*'|"(?:[^"]|"")*")/), out = '';
    for (var i = 0; i < parts.length; i++) {
      // What is quoted is a value or a name, kept to the letter.
      if (i % 2) { out += parts[i]; continue; }
      if (/--|\/\*|\$|['"]|(^|\W)(e|u&)$/i.test(parts[i])) return null;
      out += parts[i].toLowerCase().replace(/\s+/g, ' ').replace(/ ?, ?/g, ',').replace(/\( /g, '(').replace(/ \)/g, ')');
    }
    return out;
  }
  /** Each character's depth in brackets, or null inside quotes. */
  function depths(s) {
    var d = 0, q = '', out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (q) { out.push(null); if (c === q) q = ''; continue; }
      if (c === "'" || c === '"') { q = c; out.push(null); continue; }
      if (c === ')') d--;
      out.push(d);
      if (c === '(') d++;
    }
    return out;
  }
  /** { list: { column: expression }, from, grouped, limit } of one plain select, or null. */
  function readSelect(sql) {
    var s = flat(sql);
    if (!s || !/^select (?!distinct)/.test(s)) return null;
    var at = depths(s), find = function (re, from) { re.lastIndex = from || 0; for (var m; (m = re.exec(s));) if (at[m.index] === 0) return m; return null; };
    if (find(/\b(union|intersect|except|having|offset|fetch|window|for)\b/g)) return null;
    var f = find(/\bfrom\b/g); if (!f) return null;
    var g = find(/\bgroup by\b/g, f.index), o = find(/\border by\b/g, f.index), l = find(/\blimit\b/g, f.index);
    var end = Math.min.apply(null, [g, o, l].map(function (m) { return m ? m.index : s.length; }));
    var cap = l && /^limit (\d+)$/.exec(s.slice(l.index));
    if (l && !cap) return null;
    var list = {}, start = 7;
    for (var i = 7; i <= f.index; i++) {
      if (i < f.index && !(s[i] === ',' && at[i] === 0)) continue;
      var item = s.slice(start, i).trim(), m = /^(.*\S) as "?([a-z_]\w*)"?$/.exec(item) || /^((?:[a-z_]\w*\.)?([a-z_]\w*))$/.exec(item);
      if (m) list[m[2]] = m[1];
      start = i + 1;
    }
    return { list: list, from: s.slice(f.index, end).trim(), grouped: !!g, limit: cap ? Number(cap[1]) : 0 };
  }
  /** The same value written plainly: brackets around it, and "nothing is 0". */
  function bare(e) {
    for (var was = null; e && e !== was;) {
      was = e;
      var m = /^(?:coalesce\((.*),0\)|\((.*)\))$/.exec(e), inner = m && (m[1] || m[2]);
      if (inner && whole(inner)) e = inner;
    }
    return e;
  }
  /** One expression, its own brackets closed, no comma of its own. */
  function whole(e) {
    var n = 0, d = depths(e);
    for (var i = 0; i < e.length; i++) {
      if (d[i] === null) continue;
      if (e[i] === '(') n++;
      if (e[i] === ')' && --n < 0) return false;
      if (e[i] === ',' && !n) return false;
    }
    return !!e && n === 0;
  }
  /** What a plain sum adds up, or null. A rounded or cast sum is not a plain one. */
  function added(e) { var m = /^sum\((.*)\)$/.exec(bare(e || '')); return m && whole(m[1]) && !/^distinct /.test(m[1]) ? bare(m[1]) : null; }

  /** The number is this chart's own total: same records, same measure, added up. */
  function totals(kpi, chart, of, by) {
    var a = readSelect(kpi.query_sql), b = readSelect(chart.query_sql);
    if (flat(kpi.query_sql) && flat(kpi.query_sql) === flat(chart.query_sql)) return of === by && (kpi.visual_config || {}).aggregate === 'sum';
    if (!a || !b || a.grouped || a.limit > 1 || a.from !== b.from) return false;
    var x = a.list[of], y = b.list[by];
    // Rounded the same way on both: the number shown is still the one its own query rounds.
    if (b.grouped && x && x === y && /^round\(sum\([^()]*\)(::numeric)?,\d\)$/.test(x)) return true;
    var all = added(x), part = b.grouped ? added(y) : bare(y || '');
    return !!all && all === part;
  }
  /** The number counts exactly the records this list shows. */
  function counts(kpi, list, of) {
    var a = readSelect(kpi.query_sql), b = readSelect(list.query_sql);
    return !!a && !!b && !a.grouped && !(a.limit > 1) && !b.grouped && a.from === b.from && /^count\((\*|1)\)$/.test(bare(a.list[of] || ''));
  }

  /**
   * An answer's widgets put together the way a person would read them out: the
   * total stands on the chart that adds up to it, a count on the list it
   * counts, and what is left sits beside. That number keeps its own query and
   * is read with the tile it stands on. A set it does not recognise comes
   * back exactly as it was.
   *
   * rowsOf(widget) -> the rows it will draw.
   */
  function compose(widgets, rowsOf) {
    var main = widgets.filter(function (w) { return w.visual_type === 'line' || w.visual_type === 'bar'; })[0];
    if (!main || widgets.length > 7) return widgets;
    var kpis = widgets.filter(function (w) { return w.visual_type === 'kpi'; }), rest = widgets.filter(function (w) { return w !== main && w.visual_type !== 'kpi'; });
    var taken = [], mc = main.visual_config || {}, rows = rowsOf(main);
    var measures = mc.measures || [mc.y_field];
    kpis.forEach(function (k) {
      var c = k.visual_config || {}, from = rowsOf(k), v = from.length ? (from.length === 1 || c.aggregate === 'first' ? num(from[0][c.y_field]) : sum(from, c.y_field)) : null;
      if (v === null) return;
      var pastOne = c.compare_field && from.length === 1 ? num(from[0][c.compare_field]) : null;
      if (!(mc.look || {}).over && rows.length > 1 && measures[0] && v !== 0 && totals(k, main, c.y_field, measures[0]) && same(v, sum(rows, measures[0]))
        && (!c.compare_field || (measures[1] && prior(measures[1], measures[0]) && totals(k, main, c.compare_field, measures[1]) && same(pastOne, sum(rows, measures[1]))))) {
        mc.look = { over: k };
        main.chart_title = main.title; main.title = k.title;
        taken.push(k); return;
      }
      if (c.compare_field) return;
      var list = rest.filter(function (w) { return w.visual_type === 'table' && !(w.visual_config.look || {}).over && rowsOf(w).length === v && v <= 12 && counts(k, w, c.y_field) && Object.keys(rowsOf(w)[0] || {}).some(function (n) { return LATE.test(n); }); })[0];
      if (list && key(list.title).split(' ').some(function (t) { return t.length > 3 && key(k.title).split(' ').indexOf(t) >= 0; })) { list.visual_config.look = { over: k }; list.title = k.title; taken.push(k); }
    });
    if (!taken.length) return widgets;
    var numbers = kpis.filter(function (k) { return taken.indexOf(k) < 0; });
    if (numbers.length > 3) return arranged(widgets, taken);
    var beside = numbers.slice(), below = [];
    rest.forEach(function (w) { if (beside.length === numbers.length && (w.visual_type !== 'table' || (w.visual_config.look || {}).over)) beside.push(w); else below.push(w); });
    var tall = 6, y = 0;
    if (beside.length) {
      var room = tall, own = beside.map(function (w) { return w.visual_type === 'kpi' ? 2 : 0; }), left = own.filter(function (h) { return !h; }).length;
      own = own.map(function (h) { return h || Math.max(3, room - own.reduce(function (a, b) { return a + b; }, 0)); });
      if (!left) own = own.map(function () { return Math.max(2, Math.floor(room / beside.length)); });
      beside.forEach(function (w, i) { w.layout = { x: 7, y: y, w: 5, h: own[i] }; y += own[i]; });
      main.layout = { x: 0, y: 0, w: 7, h: Math.max(tall, y) };
      y = main.layout.h;
    } else { main.layout = { x: 0, y: 0, w: 12, h: tall }; y = tall; }
    below.forEach(function (w) { w.layout = { x: 0, y: y, w: 12, h: 4 }; y += 4; });
    return [main].concat(beside, below).map(function (w, i) { w.sort_order = i; return w; });
  }
  function arranged(widgets, taken) {
    var left = widgets.filter(function (w) { return taken.indexOf(w) < 0; }), at = global.SiloDashboardLayouts.arrange(left, new Map(), 'lead');
    left.forEach(function (w) { w.layout = at.get(String(w.id)); });
    return left;
  }

  global.SiloCanvasLook = Object.freeze({ create: create, compose: compose, option: option });
})(window);
