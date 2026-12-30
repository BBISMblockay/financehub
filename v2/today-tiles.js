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

  /* What a person reads for a stored word. A column name or a value written
   * snake_case ("meta_ads", "claimed_roas") reads as words with a capital; a
   * long run of digits is an id nobody named, so it says so instead of
   * printing the id ("2944129761...") as though it were a channel. */
  var SNAKE = /^[a-z0-9]+(?:_[a-z0-9]+)+$/;
  var RAW_ID = /^\d{8,}$/;
  function cap(t) { return t ? t.charAt(0).toUpperCase() + t.slice(1) : t; }
  function heading(col) { return cap(A().words(col)); }
  function display(v) {
    if (typeof v === 'number') v = String(v);
    if (typeof v !== 'string') return v;
    var t = v.trim();
    if (RAW_ID.test(t)) return 'Unnamed …' + t.slice(-4);
    if (SNAKE.test(t)) return cap(t.replace(/_/g, ' '));
    return v;
  }
  function tick(v) { var d = display(v); return A().labelOf(d); }

  /* Many categories, or long names, cannot sit side by side under vertical
   * bars without colliding. Those read as horizontal bars: the largest
   * TOP_N, then the rest summed as "Other". */
  var TOP_N = 8;
  function sideways(ser) {
    if (!ser || ser.compare) return false;
    var long = ser.points.some(function (p) { return String(display(p.label) || '').length > 10; });
    return ser.points.length > TOP_N || (ser.points.length > 4 && long);
  }
  function topN(ser) {
    var pts = ser.points.slice().sort(function (a, b) { return (b.v || 0) - (a.v || 0); });
    if (pts.length <= TOP_N) return pts;
    var rest = pts.slice(TOP_N - 1).reduce(function (a, p) { return a + (p.v || 0); }, 0);
    return pts.slice(0, TOP_N - 1).concat([{ label: 'Other', v: rest, c: null, other: true }]);
  }

  /* A figure that may be added up across rows. Rates, ratios, averages and
   * per-unit figures may not: a total ROAS is not a number. */
  var NOT_ADDITIVE = /(roas|rate|ratio|pct|percent|share|margin|avg|average|mean|median|per_|_per|price|cost_per|cpa|cpc|cpm|ctr|aov)/i;
  function additive(col) { return !!col && !NOT_ADDITIVE.test(col); }

  /* The KPI row when the answer named none (the signed-off layout is a KPI
   * row, one main chart, one table): the main chart's total and its largest
   * share, then the table's additive totals. Read from the rows on screen;
   * nothing new is queried. */
  function derivedKpis(main, tableX) {
    var out = [];
    if (main && main.rows && main.rows.length) {
      var ser = series(main.rows, main.tile);
      if (ser && additive(ser.value)) {
        var total = ser.points.reduce(function (a, p) { return a + (p.v || 0); }, 0);
        out.push({ title: 'Total ' + A().words(ser.value), text: show(total, ser.value, main.tile.format) });
        if (main.tile.kind === 'bars' && total > 0 && ser.points.length > 1) {
          var top = ser.points.reduce(function (a, p) { return (p.v || 0) > (a.v || 0) ? p : a; }, ser.points[0]);
          out.push({ title: 'Largest: ' + display(top.label), text: Math.round((top.v || 0) / total * 1000) / 10 + '%' });
        }
      }
    }
    if (tableX && tableX.rows && tableX.rows.length > 1) {
      cols(tableX.rows).forEach(function (c) {
        if (out.length >= 4 || !additive(c) || A().num(tableX.rows[0][c]) === null) return;
        if (out.some(function (k) { return k.col === c; })) return;
        var sum = tableX.rows.reduce(function (a, r) { return a + (A().num(r[c]) || 0); }, 0);
        out.push({ title: 'Total ' + A().words(c), text: show(sum, c), col: c });
      });
    }
    return out.slice(0, 4);
  }

  /* The columns those derived totals add up, for a board whose tiles work
   * their own figures out: { title, col, from: 'chart' | 'table' }. */
  function totals(main, tableX) {
    var out = [];
    var ser = main && main.rows && main.rows.length ? series(main.rows, main.tile) : null;
    if (ser && additive(ser.value)) out.push({ title: cap('total ' + A().words(ser.value)), col: ser.value, from: 'chart' });
    if (tableX && tableX.rows && tableX.rows.length > 1) {
      cols(tableX.rows).forEach(function (c) {
        if (out.length >= 4 || !additive(c)) return;
        if (!tableX.rows.some(function (r) { return A().num(r[c]) !== null; }) || out.some(function (k) { return k.col === c; })) return;
        if (tableX.rows.some(function (r) { return r[c] != null && A().num(r[c]) === null; })) return;
        out.push({ title: cap('total ' + A().words(c)), col: c, from: 'table' });
      });
    }
    return out;
  }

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
      if (i % every === 0) svg.appendChild(s('text', { x: cx.toFixed(1), y: H - 6, 'text-anchor': 'middle', class: 'tc-tile-tick' }, tick(p.label)));
    });
    if (tile.kind === 'bars') {
      var bw = Math.max(2, Math.min(18, slot * (ser.compare ? 0.36 : 0.6)));
      ser.points.forEach(function (p, i) {
        var cx = L + slot * i + slot / 2, base = y(Math.max(0, ax.min));
        function bar(v, x, cls) {
          if (v === null) return;
          var top = y(Math.max(v, 0)), bot = v < 0 ? y(v) : base;
          var r = s('rect', { x: x.toFixed(1), y: Math.min(top, bot).toFixed(1), width: bw.toFixed(1), height: Math.max(0.5, Math.abs(bot - top)).toFixed(1), rx: 1.5, class: cls });
          r.appendChild(s('title', {}, display(p.label) + ': ' + show(v, ser.value, tile.format)));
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
  function hbars(ser, tile, width) {
    var pts = topN(ser), W = Math.max(240, Math.floor(width)), row = 20, L = Math.min(150, Math.floor(W * 0.32)), R = 64;
    var H = pts.length * row + 4, max = pts.reduce(function (a, p) { return Math.max(a, p.v || 0); }, 0) || 1;
    var svg = s('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'img', class: 'tc-tile-chart tc-tile-chart--h',
      'aria-label': tile.title });
    pts.forEach(function (p, i) {
      var y = i * row + 2, w = Math.max(0.5, (Math.max(0, p.v || 0) / max) * (W - L - R));
      var name = String(display(p.label) || '—');
      svg.appendChild(s('text', { x: L - 6, y: y + 13, 'text-anchor': 'end', class: 'tc-tile-tick' }, name.length > 22 ? name.slice(0, 21) + '…' : name));
      var r = s('rect', { x: L, y: y + 3, width: w.toFixed(1), height: row - 8, rx: 1.5, class: p.other ? 'tc-tile-bar-c' : 'tc-tile-bar' });
      r.appendChild(s('title', {}, name + ': ' + show(p.v, ser.value, tile.format)));
      svg.appendChild(r);
      svg.appendChild(s('text', { x: (L + w + 4).toFixed(1), y: y + 13, class: 'tc-tile-tick' }, show(p.v, ser.value, tile.format)));
    });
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
  var STATUS = /(^|_)(status|state|stage)$/i;
  var DONE = /^(confirmed|approved|paid|done|complete|completed|received|delivered|active|live|sent|closed|shipped)$/i;
  var WAIT = /(pending|waiting|draft|review|sent to|in transit|open|due|overdue|hold|late|new)/i;
  function table(rows, tile) {
    var cs = cols(rows).slice(0, 6);
    var t = el('table', 'bcn-table tc-tile-table');
    var hr = el('tr');
    cs.forEach(function (c) { hr.appendChild(el('th', A().num(rows[0][c]) !== null ? 'tc-n' : null, heading(c))); });
    var th = el('thead'); th.appendChild(hr); t.appendChild(th);
    var tb = el('tbody');
    rows.slice(0, 12).forEach(function (r) {
      var tr = el('tr');
      cs.forEach(function (c) {
        var n = A().num(r[c]) !== null;
        var td = el('td', n ? 'bcn-mono tc-n' : null, n ? A().fmt(r[c], c) : String(display(A().fmt(r[c], c))));
        // A status reads as a status: a dot before its word.
        if (!n && STATUS.test(c) && r[c] != null && r[c] !== '') {
          td.textContent = '';
          var st = el('span', 'tc-tile-status' + (DONE.test(String(r[c])) ? ' is-ok' : WAIT.test(String(r[c])) ? ' is-wait' : ''));
          st.appendChild(el('i'));
          st.appendChild(document.createTextNode(String(display(r[c]))));
          td.appendChild(st);
        }
        tr.appendChild(td);
      });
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
    var charts = model.tiles.filter(function (x) { return x.tile.kind === 'line' || x.tile.kind === 'bars'; });
    var tables = model.tiles.filter(function (x) { return x.tile.kind === 'table'; });
    var readable = function (x) { return !x.error && x.rows && x.rows.length; };
    // THE SIGNED-OFF LAYOUT: a KPI row, ONE main chart, then the table. A
    // second chart sits beside the main one, narrow, never stacked under it.
    var main = charts.filter(readable)[0] || charts[0] || null;
    var side = charts.filter(function (x) { return x !== main; });
    var made = kpis.length ? [] : derivedKpis(main && readable(main) ? main : null, tables.filter(readable)[0] || null);
    var cards = kpis.length || made.length;
    if (cards) {
      var row = el('div', 'tc-tiles-kpis');
      row.style.gridTemplateColumns = 'repeat(' + cards + ', minmax(0, 1fr))';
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
      made.forEach(function (k) {
        var card = el('div', 'tc-tile tc-tile--kpi');
        card.setAttribute('data-tile', 'kpi');
        card.setAttribute('data-derived', '');
        card.appendChild(el('div', 'tc-tile-name', cap(k.title)));
        card.appendChild(el('div', 'tc-tile-kpi bcn-mono', k.text));
        row.appendChild(card);
      });
      root.appendChild(row);
    }
    function tileCard(x, w, compact) {
      var card = el('div', 'tc-tile');
      card.setAttribute('data-tile', x.tile.kind);
      var head = el('div', 'tc-tile-head');
      head.appendChild(el('span', 'tc-tile-name', x.tile.title));
      card.appendChild(head);
      if (x.error) { card.appendChild(el('div', 'tc-muted', 'Not read: ' + x.error)); return card; }
      if (!x.rows || !x.rows.length) { card.appendChild(el('div', 'tc-muted', 'No rows.')); return card; }
      if (x.tile.kind === 'table') { card.appendChild(table(x.rows, x.tile)); return card; }
      var ser = series(x.rows, x.tile);
      if (!ser) { card.appendChild(table(x.rows, x.tile)); return card; }
      var lg = legend(ser); if (lg) head.appendChild(lg);
      var flat = x.tile.kind === 'bars' && (compact || sideways(ser));
      if (flat) card.setAttribute('data-orient', 'horizontal');
      card.appendChild(flat ? hbars(ser, x.tile, w - 26) : chart(ser, x.tile, w - 26));
      return card;
    }
    // One chart and a table: the table leads, the chart beside it.
    // Only a chart of categories pairs up; a trend keeps the full width.
    var categories = function (x) {
      if (!x || x.tile.kind !== 'bars' || !readable(x)) return false;
      var ser = series(x.rows, x.tile);
      return !!ser && !ser.points.some(function (p) { return /^\d{4}-\d{2}-\d{2}/.test(String(p.label)); });
    };
    var pair = categories(main) && !side.length && tables.length && width >= 900 ? tables.shift() : null;
    if (pair) {
      var duo = el('div', 'tc-tiles-band tc-tiles-band--pair');
      var tW = Math.floor((width - 12) * 0.58), cW = width - 12 - tW;
      duo.style.gridTemplateColumns = tW + 'px ' + cW + 'px';
      duo.appendChild(tileCard(pair, tW, false));
      duo.appendChild(tileCard(main, cW, true));
      root.appendChild(duo);
      main = null;
    }
    if (main) {
      if (side.length && width >= 640) {
        var band = el('div', 'tc-tiles-band');
        var mainW = Math.floor((width - 8) * 0.64), sideW = width - 8 - mainW;
        band.style.gridTemplateColumns = mainW + 'px ' + sideW + 'px';
        band.appendChild(tileCard(main, mainW, false));
        var col = el('div', 'tc-tiles-side');
        side.forEach(function (x) { col.appendChild(tileCard(x, sideW, true)); });
        band.appendChild(col);
        root.appendChild(band);
      } else {
        root.appendChild(tileCard(main, width, false));
        side.forEach(function (x) { root.appendChild(tileCard(x, width, true)); });
      }
    }
    tables.forEach(function (x) { root.appendChild(tileCard(x, width, false)); });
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
      var cfg = { y_field: vc, aggregate: tile.sum ? 'sum' : 'first' };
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

  global.SiloTodayTiles = { display: display, heading: heading, sideways: sideways, topN: topN, derivedKpis: derivedKpis, totals: totals, additive: additive, against: against, period: period, draw: draw, kpi: kpi, series: series, axis: axis, show: show, widgetLayout: widgetLayout, widgetConfig: widgetConfig, visualType: function (k) { return VISUAL[k] || 'table'; } };
})(typeof window !== 'undefined' ? window : globalThis);
