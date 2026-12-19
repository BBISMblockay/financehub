/* /v2/today.html — a dashboard answer drawn on the Beacon canvas.
 *
 * Blake, 2026-12-18: "make the reports and dashboards ... work with the user
 * don't direct them away", then on the mockup: "ensure its not chaotic and a
 * bit more organized and ratios accurately depicting". Signed-off mockup:
 * https://claude.ai/artifact/6RRg7Rbo1scnMYUxn5zZk2
 *
 * ONE LAYOUT, every time: a row of up to four KPIs, then each chart full
 * width, then each table. Charts are drawn at the pixel size they show at
 * (nothing stretched) and every axis starts at zero, so a bar twice as tall
 * is twice as much. Each tile is a statement the answer already ran,
 * re-read here as the reader (today-ask.js tilesOf).
 *
 * Pure helpers are exported for the unit suite; draw() needs a DOM.
 */
(function (global) {
  'use strict';

  function A() { return global.SiloTodayAsk; }
  var SVG = 'http://www.w3.org/2000/svg';
  var MAX_POINTS = 60;

  function cols(rows) { return rows && rows.length && rows[0] && typeof rows[0] === 'object' ? Object.keys(rows[0]) : []; }
  function numericCol(rows, skip) {
    return cols(rows).find(function (c) {
      return c !== skip && rows.some(function (r) { return A().num(r[c]) !== null; })
        && rows.every(function (r) { return r[c] === null || r[c] === undefined || A().num(r[c]) !== null; });
    }) || null;
  }
  function labelCol(rows, avoid) {
    return cols(rows).find(function (c) { return avoid.indexOf(c) < 0 && rows.some(function (r) { return typeof r[c] === 'string'; }); })
      || cols(rows).find(function (c) { return avoid.indexOf(c) < 0; }) || null;
  }
  function has(rows, c) { return !!c && cols(rows).indexOf(c) >= 0; }
  // What a comparison column is, in the words a person judges by -- but only
  // when it is an earlier period or a plan OF THE SAME MEASURE: its name with
  // the period words taken out must be the measure's own name (net_sales_ly
  // for net_sales). Otherwise it is a second measure and "up/down" against it
  // means nothing (online_net_sales_ly is not ad_spend's last year).
  var PERIODS = [
    ['last year', /(^|_)(ly|last_?year|prior_?year|yoy)(?=_|$)/ig],
    ['prior period', /(^|_)(prior|previous|prev|last_?week|lw|last_?period|before)(?=_|$)/ig],
    ['plan', /(^|_)(target|plan|budget|goal)(?=_|$)/ig],
  ];
  function stem(col) {
    var out = String(col || '').toLowerCase();
    PERIODS.forEach(function (p) { out = out.replace(p[1], ''); });
    return out.replace(/_+/g, '_').replace(/^_|_$/g, '');
  }
  function period(col, of) {
    if (!col || !of || col === of) return null;
    var hit = PERIODS.find(function (p) { p[1].lastIndex = 0; return p[1].test(col); });
    if (!hit) return null;
    var base = stem(col);
    return base && base === stem(of) ? hit[0] : null;
  }
  function against(col, of) { return period(col, of) || A().words(col); }

  /* How a figure reads. format is the tile's own word; without one the
   * column's name decides, as the rest of Today does. */
  function show(v, col, format) {
    var n = A().num(v);
    if (n === null) return '—';
    if (format === 'percent') return (Math.abs(n) <= 1.5 ? Math.round(n * 1000) / 10 : Math.round(n * 10) / 10) + '%';
    if (format === 'ratio') return (Math.round(n * 100) / 100).toFixed(2) + '×';
    if (format === 'money') return A().shortFmt(n, 'amount');
    if (format === 'number') return Math.abs(n) >= 1e4 ? A().shortFmt(n, 'n') : n.toLocaleString('en-US', { maximumFractionDigits: 1 });
    return A().shortFmt(n, col) || A().fmt(n, col);
  }

  /* A KPI: one figure, and against its comparison the change in the unit a
   * person judges it by -- percent for amounts, points for percentages, the
   * difference for ratios. */
  function kpi(rows, tile) {
    if (!Array.isArray(rows) || !rows.length) return { value: null, text: '—', delta: null };
    var row = rows[0];
    var vc = has(rows, tile.value) ? tile.value : numericCol(rows, null);
    var cc = has(rows, tile.compare) && period(tile.compare, vc) ? tile.compare : null;
    var v = vc ? A().num(row[vc]) : null, c = cc ? A().num(row[cc]) : null;
    var out = { value: v, text: show(v, vc || '', tile.format), delta: null, up: null };
    if (v === null || c === null) return out;
    var d = v - c;
    if (tile.format === 'percent') {
      var k = Math.abs(v) <= 1.5 && Math.abs(c) <= 1.5 ? 100 : 1;
      out.delta = (d >= 0 ? '+' : '−') + Math.abs(Math.round(d * k * 10) / 10) + ' pts';
    } else if (tile.format === 'ratio') {
      out.delta = (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(2);
    } else {
      if (c === 0) return out;
      out.delta = (d >= 0 ? '+' : '−') + Math.abs(Math.round(d / Math.abs(c) * 1000) / 10) + '%';
    }
    out.delta += ' vs ' + against(cc, vc);
    out.up = d >= 0;
    return out;
  }

  /* A chart's series, in order, at most MAX_POINTS (the latest ones). */
  function series(rows, tile) {
    if (!Array.isArray(rows) || rows.length < 1) return null;
    var vc = has(rows, tile.value) ? tile.value : numericCol(rows, tile.label);
    if (!vc) return null;
    var cc = has(rows, tile.compare) && tile.compare !== vc ? tile.compare : null;
    var lc = has(rows, tile.label) ? tile.label : labelCol(rows, [vc, cc]);
    var pts = rows.slice(-MAX_POINTS).map(function (r) {
      return { label: lc ? r[lc] : '', v: A().num(r[vc]), c: cc ? A().num(r[cc]) : null };
    });
    return { value: vc, compare: cc, label: lc, points: pts };
  }

  /* The axis: from zero always, up to a round number above the largest
   * value. Negative values extend it below zero. */
  function axis(points) {
    var hi = 0, lo = 0;
    points.forEach(function (p) {
      [p.v, p.c].forEach(function (x) { if (x !== null && x !== undefined) { hi = Math.max(hi, x); lo = Math.min(lo, x); } });
    });
    function nice(x) {
      if (x === 0) return 0;
      var e = Math.pow(10, Math.floor(Math.log10(Math.abs(x))));
      var f = Math.abs(x) / e, s = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
      return Math.sign(x) * s * e;
    }
    return { min: nice(lo), max: hi === 0 && lo === 0 ? 1 : nice(hi) };
  }

  /* ------------------------------------------------------------- drawing */
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function s(tag, attrs, text) {
    var e = document.createElementNS(SVG, tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function chart(ser, tile, width) {
    var W = Math.max(240, Math.floor(width)), H = 180, L = 44, R = 6, T = 8, B = 22;
    var ax = axis(ser.points);
    var y = function (v) { return T + (1 - (v - ax.min) / (ax.max - ax.min || 1)) * (H - T - B); };
    var n = ser.points.length, slot = (W - L - R) / Math.max(n, 1);
    var svg = s('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'img', class: 'tc-tile-chart',
      'aria-label': tile.title });
    [ax.min, (ax.min + ax.max) / 2, ax.max].forEach(function (v) {
      var yy = y(v).toFixed(1);
      svg.appendChild(s('line', { x1: L, x2: W - R, y1: yy, y2: yy, class: 'tc-tile-grid' }));
      svg.appendChild(s('text', { x: L - 6, y: (+yy + 3.5).toFixed(1), 'text-anchor': 'end', class: 'tc-tile-tick' }, show(v, ser.value, tile.format)));
    });
    var every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - L) / 64))));
    ser.points.forEach(function (p, i) {
      var cx = L + slot * i + slot / 2;
      if (i % every === 0) svg.appendChild(s('text', { x: cx.toFixed(1), y: H - 6, 'text-anchor': 'middle', class: 'tc-tile-tick' }, A().labelOf(p.label)));
    });
    if (tile.kind === 'bars') {
      var bw = Math.max(2, Math.min(18, slot * (ser.compare ? 0.36 : 0.6)));
      ser.points.forEach(function (p, i) {
        var cx = L + slot * i + slot / 2, base = y(Math.max(0, ax.min));
        function bar(v, x, cls) {
          if (v === null) return;
          var top = y(Math.max(v, 0)), bot = v < 0 ? y(v) : base;
          var r = s('rect', { x: x.toFixed(1), y: Math.min(top, bot).toFixed(1), width: bw.toFixed(1), height: Math.max(0.5, Math.abs(bot - top)).toFixed(1), rx: 1.5, class: cls });
          r.appendChild(s('title', {}, A().labelOf(p.label) + ': ' + show(v, ser.value, tile.format)));
          svg.appendChild(r);
        }
        if (ser.compare) { bar(p.c, cx - bw - 1, 'tc-tile-bar-c'); bar(p.v, cx + 1, period(ser.compare, ser.value) && p.c !== null && p.v < p.c ? 'tc-tile-bar tc-tile-bar--down' : 'tc-tile-bar'); }
        else bar(p.v, cx - bw / 2, 'tc-tile-bar');
      });
    } else {
      [['c', 'tc-tile-line-c'], ['v', 'tc-tile-line']].forEach(function (k) {
        if (k[0] === 'c' && !ser.compare) return;
        var d = ser.points.map(function (p, i) { var v = p[k[0]]; return v === null ? null : (L + slot * i + slot / 2).toFixed(1) + ',' + y(v).toFixed(1); }).filter(Boolean);
        if (d.length > 1) svg.appendChild(s('polyline', { points: d.join(' '), class: k[1] }));
      });
    }
    return svg;
  }
  function legend(ser) {
    if (!ser.compare) return null;
    var lg = el('span', 'tc-tile-legend bcn-mono');
    lg.appendChild(el('i', 'tc-tile-key'));
    var was = period(ser.compare, ser.value);
    lg.appendChild(document.createTextNode((was ? 'now' : A().words(ser.value)) + ' '));
    lg.appendChild(el('i', 'tc-tile-key tc-tile-key--c'));
    lg.appendChild(document.createTextNode(was || A().words(ser.compare)));
    return lg;
  }
  function table(rows, tile) {
    var cs = cols(rows).slice(0, 6);
    var t = el('table', 'bcn-table tc-tile-table');
    var hr = el('tr');
    cs.forEach(function (c) { hr.appendChild(el('th', A().num(rows[0][c]) !== null ? 'tc-n' : null, A().words(c))); });
    var th = el('thead'); th.appendChild(hr); t.appendChild(th);
    var tb = el('tbody');
    rows.slice(0, 12).forEach(function (r) {
      var tr = el('tr');
      cs.forEach(function (c) { tr.appendChild(el('td', A().num(r[c]) !== null ? 'bcn-mono tc-n' : null, A().fmt(r[c], c))); });
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    return t;
  }

  /* model: { title, tiles: [{ tile, rows, error }] }. width: the host's
   * content width in pixels. */
  function draw(model, width) {
    var root = el('div', 'tc-tiles');
    root.setAttribute('data-canvas-tiles', '');
    var kpis = model.tiles.filter(function (x) { return x.tile.kind === 'kpi'; });
    if (kpis.length) {
      var row = el('div', 'tc-tiles-kpis');
      row.style.gridTemplateColumns = 'repeat(' + kpis.length + ', minmax(0, 1fr))';
      var each = Math.max(60, Math.floor((width - 8 * (kpis.length - 1)) / kpis.length) - 26);
      kpis.forEach(function (x) {
        var card = el('div', 'tc-tile tc-tile--kpi');
        card.setAttribute('data-tile', 'kpi');
        card.appendChild(el('div', 'tc-tile-name', x.tile.title));
        if (x.error) { card.appendChild(el('div', 'tc-muted', 'Not read: ' + x.error)); row.appendChild(card); return; }
        var k = kpi(x.rows, x.tile);
        card.appendChild(el('div', 'tc-tile-kpi bcn-mono', k.text));
        if (k.delta) card.appendChild(el('div', 'tc-tile-delta bcn-mono ' + (k.up ? 'tc-pos' : 'tc-neg'), k.delta));
        row.appendChild(card);
      });
      root.appendChild(row);
    }
    model.tiles.filter(function (x) { return x.tile.kind !== 'kpi'; }).forEach(function (x) {
      var card = el('div', 'tc-tile');
      card.setAttribute('data-tile', x.tile.kind);
      var head = el('div', 'tc-tile-head');
      head.appendChild(el('span', 'tc-tile-name', x.tile.title));
      card.appendChild(head);
      if (x.error) { card.appendChild(el('div', 'tc-muted', 'Not read: ' + x.error)); root.appendChild(card); return; }
      if (!x.rows || !x.rows.length) { card.appendChild(el('div', 'tc-muted', 'No rows.')); root.appendChild(card); return; }
      if (x.tile.kind === 'table') card.appendChild(table(x.rows, x.tile));
      else {
        var ser = series(x.rows, x.tile);
        if (!ser) card.appendChild(table(x.rows, x.tile));
        else {
          var lg = legend(ser); if (lg) head.appendChild(lg);
          card.appendChild(chart(ser, x.tile, width - 26));
        }
      }
      root.appendChild(card);
    });
    return root;
  }

  /* Where each tile sits on a saved dashboard (dashboard_widgets.layout,
   * a 12-column grid): KPIs across the top, then charts, then tables. */
  function widgetLayout(tiles) {
    var kpis = tiles.filter(function (t) { return t.kind === 'kpi'; }).length;
    var w = kpis ? Math.floor(12 / kpis) : 12, x = 0, y = 0;
    return tiles.map(function (t) {
      if (t.kind === 'kpi') { var lay = { x: x, y: 0, w: w, h: 2 }; x += w; return lay; }
      if (!y) y = kpis ? 2 : 0;
      var out = { x: 0, y: y, w: 12, h: 5 };
      y += out.h;
      return out;
    });
  }
  var VISUAL = { kpi: 'kpi', line: 'line', bars: 'bar', table: 'table' };

  /* The saved widget's config, in the v3 renderer's own field names, naming
   * exactly the columns the canvas drew -- so the saved board shows the same
   * number, never the renderer's first-numeric-column guess. */
  function widgetConfig(tile, rows) {
    rows = Array.isArray(rows) ? rows : [];
    if (tile.kind === 'kpi') {
      var vc = has(rows, tile.value) ? tile.value : (rows.length ? numericCol(rows, null) : (tile.value || null));
      if (!vc) return {};
      var cfg = { y_field: vc, aggregate: 'first' };
      var cc = has(rows, tile.compare) ? tile.compare : (!rows.length && tile.compare ? tile.compare : null);
      if (cc && period(cc, vc)) cfg.compare_field = cc;
      return cfg;
    }
    if (tile.kind === 'line' || tile.kind === 'bars') {
      var sr = rows.length ? series(rows, tile) : (tile.value ? { value: tile.value, compare: tile.compare || null, label: tile.label || null } : null);
      if (!sr || !sr.value) return {};
      var out = { measures: sr.compare ? [sr.value, sr.compare] : [sr.value], y_field: sr.value, aggregate: 'none', sort: 'none', limit: 0 };
      if (sr.label) out.x_field = sr.label;
      return out;
    }
    return {};
  }

  global.SiloTodayTiles = { against: against, period: period, draw: draw, kpi: kpi, series: series, axis: axis, show: show, widgetLayout: widgetLayout, widgetConfig: widgetConfig, visualType: function (k) { return VISUAL[k] || 'table'; } };
})(typeof window !== 'undefined' ? window : globalThis);
