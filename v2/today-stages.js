/* Today, loops inside loops: one business area drawn as its own loop of stages.
 *
 * Blake 2026-12-14: "Within major functions are mini loops of things needing
 * done and worked." The area's stages and its stuck records come from
 * public.silo_area_loops (two declared SELECTs a row, run as the reader by
 * today-canvas.js); this file only draws them. Nothing here names a company,
 * a status or a table: a stage is whatever the query answered.
 *
 * What a drawing may say, and only that:
 *   - size  = how many records sit at the stage now
 *   - red arc = the share of them past their date (the query's `late`)
 *   - dashed = nothing there now. Never "never used": a count of zero today
 *     proves nothing about yesterday.
 *   - done stages (the query's `done`) are drawn quiet and never count as stuck
 * Under 640px the oval becomes a vertical stepper: the same nodes, in order.
 */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';

  function svg(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function int(v) { var n = Number(v); return isFinite(n) && n > 0 ? Math.round(n) : 0; }

  /* "needs_info" -> "Needs info"; a name a company typed with capitals is kept. */
  function label(s) {
    var t = String(s == null ? '' : s).trim();
    if (!t) return 'No state';
    if (t === t.toLowerCase()) t = t.replace(/_/g, ' ').replace(/^./, function (c) { return c.toUpperCase(); });
    return t;
  }

  /* The rows the page read, made into the drawing's model. Rows missing a
   * stage are dropped and counted, so a broken loop is not a quiet one. */
  function model(stageRows, itemRows) {
    var bad = 0;
    var stages = [];
    (stageRows || []).forEach(function (r) {
      if (!r || r.stage === undefined || r.stage === null) { bad++; return; }
      stages.push({
        key: String(r.stage), label: label(r.stage), sort: Number(r.sort) || 0,
        n: int(r.n), late: Math.min(int(r.late), int(r.n)), done: r.done === true || r.done === 't',
        amount: r.amount === null || r.amount === undefined ? null : Number(r.amount)
      });
    });
    stages.sort(function (a, b) { return a.sort - b.sort; });
    var items = {};
    (itemRows || []).forEach(function (r) {
      if (!r || r.stage === undefined || r.stage === null || !r.title) { bad++; return; }
      var k = String(r.stage);
      (items[k] = items[k] || []).push({
        stage: k, title: String(r.title), detail: r.detail ? String(r.detail) : '',
        value: r.value_label ? String(r.value_label) : '', late: r.late === true || r.late === 't',
        type: r.record_type ? String(r.record_type) : null,
        key: r.record_key === null || r.record_key === undefined ? null : String(r.record_key)
      });
    });
    var open = stages.filter(function (s) { return !s.done; });
    var stuck = open.reduce(function (t, s) { return t + s.late; }, 0);
    var inflight = open.reduce(function (t, s) { return t + s.n; }, 0);
    var total = stages.reduce(function (t, s) { return t + s.n; }, 0);
    // The stage that stalls most: most late, then most held; a done stage never.
    var worst = open.slice().sort(function (a, b) { return (b.late - a.late) || (b.n - a.n); })[0] || null;
    return { stages: stages, items: items, stuck: stuck, inflight: inflight, total: total, worst: worst, bad: bad };
  }

  function radius(s, max, vertical, strip) {
    if (!s.n) return vertical || strip ? 7 : 11;
    var r = 20 + 30 * Math.sqrt(s.n / Math.max(1, max));
    return strip ? Math.min(17, r * 0.38) : vertical ? Math.min(28, r * 0.6) : r;
  }
  /* Two ovals: a wide one when the drawing has the room, and a rounder one
   * when it shares the stage with the list, so the nodes stay readable. */
  var WIDE = { w: 780, h: 430, cx: 390, cy: 205, rx: 310, ry: 150 };
  var ROUND = { w: 520, h: 440, cx: 260, cy: 220, rx: 140, ry: 140 };
  /* A strip: the same stages in a row, for a drawing that shares a small
   * stage with other things. Labels alternate above and below. */
  // Drawn at its own size (1 unit = 1px, never stretched to the column): a
  // strip stretched across a wide screen made 60px labels and 100px rings.
  var STRIP = { step: 104, pad: 72, h: 132, y: 66 };
  function place(i, n, vertical, G, strip) {
    if (strip) return { x: STRIP.pad + i * STRIP.step, y: STRIP.y };
    if (vertical) return { x: 64, y: 44 + i * 78 };
    var t = Math.PI + (i / n) * Math.PI * 2 + Math.PI / n;
    return { x: G.cx + G.rx * Math.cos(t), y: G.cy + G.ry * Math.sin(t) };
  }

  /* Draws the stage loop into host (an <svg> is made). opts.selected is the
   * stage key shown in the list; opts.onPick(key) is called on a press.
   * Returns { positions } so the caller can fly a token between stages. */
  function draw(host, m, opts) {
    opts = opts || {};
    host.textContent = '';
    var vertical = !!opts.vertical;
    var strip = !vertical && !!opts.strip;
    // In a strip the finished stages fold into one "Done" node at the end:
    // the row is for where work stands, and it has room for few labels.
    var stages = m.stages;
    if (strip) {
      var fin = m.stages.filter(function (x) { return x.done; });
      stages = m.stages.filter(function (x) { return !x.done; });
      if (fin.length) stages = stages.concat([{ key: '', label: 'Done', done: true, late: 0,
        n: fin.reduce(function (t, x) { return t + x.n; }, 0) }]);
    }
    var n = stages.length;
    var G = opts.round ? ROUND : WIDE;
    var H = vertical ? 44 + Math.max(0, n - 1) * 78 + 44 : G.h;
    var SW = 2 * STRIP.pad + Math.max(0, n - 1) * STRIP.step;
    var s = svg('svg', { viewBox: strip ? '0 0 ' + SW + ' ' + STRIP.h : vertical ? '0 0 340 ' + H : '0 0 ' + G.w + ' ' + G.h,
      class: 'ts-loop' + (strip ? ' ts-loop--strip' : vertical ? ' ts-loop--v' : opts.round ? ' ts-loop--round' : ''),
      role: 'group', 'aria-label': 'Stages' }, host);
    if (strip) { s.setAttribute('width', SW); s.setAttribute('height', STRIP.h); }
    if (strip) {
      svg('line', { x1: STRIP.pad, y1: STRIP.y, x2: SW - STRIP.pad, y2: STRIP.y, class: 'ts-track' }, s);
      svg('line', { x1: STRIP.pad, y1: STRIP.y, x2: SW - STRIP.pad, y2: STRIP.y, class: 'ts-flow' }, s);
    } else if (vertical) svg('line', { x1: 64, y1: 44, x2: 64, y2: H - 44, class: 'ts-track' }, s);
    else {
      svg('ellipse', { cx: G.cx, cy: G.cy, rx: G.rx, ry: G.ry, class: 'ts-track' }, s);
      svg('ellipse', { cx: G.cx, cy: G.cy, rx: G.rx, ry: G.ry, class: 'ts-flow' }, s);
    }
    var max = Math.max.apply(null, stages.map(function (x) { return x.n; }).concat([1]));
    var positions = {};
    stages.forEach(function (st, i) {
      var p = place(i, n, vertical, G, strip), r = radius(st, max, vertical, strip) * (opts.round && !vertical && !strip ? 0.65 : 1);
      positions[st.key] = { x: p.x, y: p.y, r: r };
      var cls = 'ts-st ' + (st.done ? 'ts-st--done' : st.n ? 'ts-st--has' : 'ts-st--none') + (st.key === opts.selected ? ' ts-st--sel' : '');
      var g = svg('g', { class: cls, tabindex: st.key ? '0' : '-1', role: st.key ? 'button' : 'img', 'data-stage': st.key,
        'aria-pressed': st.key === opts.selected ? 'true' : 'false',
        'aria-label': st.label + ', ' + st.n + (st.late ? ', ' + st.late + ' late' : '') }, s);
      svg('circle', { class: 'ts-dot', cx: p.x, cy: p.y, r: r }, g);
      if (st.late && !st.done) {
        var c = 2 * Math.PI * (r + 5);
        svg('circle', { class: 'ts-late', cx: p.x, cy: p.y, r: r + 5, 'stroke-dasharray': (c * st.late / st.n) + ' ' + c,
          transform: 'rotate(-90 ' + p.x + ' ' + p.y + ')' }, g);
      }
      var num = svg('text', { class: 'ts-n', x: p.x, y: p.y }, g);
      num.textContent = String(st.n);
      // Labels go outward: beside a node on the sides of the oval, above or
      // below it at the top and bottom, so neighbours do not collide.
      var side = vertical ? 1 : strip ? 0 : (p.x < G.cx - G.rx * 0.55 ? -1 : p.x > G.cx + G.rx * 0.55 ? 1 : 0);
      var below = strip ? i % 2 === 1 : p.y >= G.cy - 40;
      var lx = vertical ? p.x + r + 16 : side ? p.x + side * (r + 9) : p.x;
      var ly = vertical || side ? p.y - 1 : (below ? p.y + r + (strip ? 22 : 24) : p.y - r - (strip ? 22 : 30));
      var anchor = side > 0 ? 'start' : side < 0 ? 'end' : 'middle';
      var sub = st.done ? '' : st.late ? st.late + ' late' : st.n ? '' : 'none now';
      // Above a strip node the sub-line sits nearest the node and the label
      // over it, both clear of the late ring (r + 5) -- else "27 late" crossed it.
      var sy = ly + 15;
      if (strip && !below) { sy = p.y - r - 12; ly = sub ? sy - 15 : sy; }
      var l = svg('text', { class: 'ts-l', x: lx, y: ly, style: 'text-anchor:' + anchor }, g);
      l.textContent = st.label;
      if (sub) {
        var t = svg('text', { class: 'ts-s' + (st.late ? '' : ' ts-s--q'), x: lx, y: sy, style: 'text-anchor:' + anchor }, g);
        t.textContent = sub;
      }
      var pick = function () { if (opts.onPick && st.key) opts.onPick(st.key); };
      g.addEventListener('click', pick);
      g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    });
    if (!vertical && !strip) {
      var hub = svg('g', { class: 'ts-hub' }, s);
      svg('text', { class: 'ts-hub-n', x: G.cx, y: G.cy - 7 }, hub).textContent = String(m.stuck);
      svg('text', { class: 'ts-hub-l', x: G.cx, y: G.cy + 19 }, hub).textContent = 'stuck of ' + m.inflight + ' open';
    }
    return { svg: s, positions: positions };
  }

  /* A green token travels between two stages: something moved. */
  function fly(drawn, fromKey, toKey) {
    if (!drawn || !drawn.svg || !drawn.positions[fromKey] || !drawn.positions[toKey]) return;
    var a = drawn.positions[fromKey], b = drawn.positions[toKey];
    var t = svg('circle', { class: 'ts-token', cx: a.x, cy: a.y, r: 7 }, drawn.svg);
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (calm || !t.animate) { t.remove(); return; }
    var anim = t.animate([{ transform: 'translate(0,0)' }, { transform: 'translate(' + (b.x - a.x) + 'px,' + (b.y - a.y) + 'px)' }],
      { duration: 650, easing: 'cubic-bezier(.22,.8,.3,1)', fill: 'forwards' });
    anim.onfinish = function () { t.remove(); };
  }

  /* Which stages changed count between two reads of the same loop. */
  function diff(before, after) {
    if (!before || !after) return [];
    var was = {};
    before.stages.forEach(function (s) { was[s.key] = s.n; });
    return after.stages.filter(function (s) { return Object.prototype.hasOwnProperty.call(was, s.key) && was[s.key] !== s.n; })
      .map(function (s) { return { key: s.key, from: was[s.key], to: s.n }; });
  }

  window.SiloTodayStages = { model: model, draw: draw, fly: fly, diff: diff, label: label };
})();
