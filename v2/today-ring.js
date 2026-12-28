/* /v2/today.html — the business as a cycle, drawn round the whole field.
 *
 * Blake, 2026-12-14: "my goal is keep the business gaps and breaks known where
 * to connect and fill a loop essentially". Mockup he signed off ("ship it"):
 * https://claude.ai/artifact/DKMKumnmXYUKBfRELj99pZ
 *
 * Every area of silo_board_areas sits on one faint ellipse, in slot order --
 * the order work moves through a business -- so each neighbouring pair is a
 * HAND-OFF. Each area is an icon; the workspace's logo is the centre. A hand-off is drawn only as what its declared query
 * (silo_area_handoffs) measured on this read:
 *   flow   moving dashes
 *   weak   amber, with its few words outside the ring
 *   break  a real GAP in the ring with a (+) marker and its words in red
 * A pair nobody declared a query for is a plain thin line, never "flowing";
 * one still reading is faint; one that could not be read is dotted grey. An
 * area with no check says "not watched yet": nothing here claims a watcher is
 * being written for it.
 *
 * The thing in focus (an area or a hand-off) turns to the top of the ring, so
 * the ring follows the centre of the page rather than the other way round.
 * Below 761px the ring is a list in the same order with the breaks between.
 *
 * Pure presentation: it takes a model from today-canvas.js and reads nothing.
 * Every word drawn comes from a table row, so it is set as text, never markup.
 */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var R = { host: null, svg: null, list: null, model: null, rot: 0, target: 0, raf: 0, ping: {}, opts: {} };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function sv(tag, attrs, text) {
    var e = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { if (attrs[k] !== null && attrs[k] !== undefined) e.setAttribute(k, attrs[k]); });
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  /* "Purchasing and orders" -> "Purchasing": the ring has room for the noun. */
  function shortLabel(s) {
    s = String(s || '');
    var cut = s.split(/\s+and\s+/i)[0];
    return cut.length > 22 ? cut.slice(0, 21) + '…' : cut;
  }

  /* Presentation only: an icon per shipped area key. A workspace's own area
   * gets the neutral mark, so a new area never renders blank. */
  var ICONS = {
    launches: 'M5 15c-1.5 1.5-2 4-2 6 2 0 4.5-.5 6-2M9 15l-3-3 4-6c3-4 7-4 11-4 0 4 0 8-4 11l-6 4zM14.5 9.5h.01',
    purchasing: 'M4 5h2l2.5 10h9L20 8H7M9 20h.01M17 20h.01',
    stock: 'M3 8 12 3l9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8',
    seo: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5',
    marketing: 'M4 10v4h3l6 4V6L7 10zM18 9a4 4 0 0 1 0 6',
    affiliates: 'm12 3 2.6 5.6 6 .8-4.4 4.2 1.1 6.1L12 16.8 6.7 19.7l1.1-6.1L3.4 9.4l6-.8z',
    sales: 'M3 17l6-6 4 4 8-8M15 7h6v6',
    stores: 'M4 10h16M5 10V20h14V10M3 10l2-6h14l2 6M10 20v-5h4v5',
    customers: 'M16 20v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 7.5a3 3 0 1 0 0 .01M21 20v-1a4 4 0 0 0-3-3.9',
    returns: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
    cash: 'M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7V6a2 2 0 0 1 2-2h11M16 13.5h.01',
    ap: 'M3 13h5l1 3h6l1-3h5M3 13 5.5 5h13L21 13v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
    cost: 'M3 12V4h8l9 9-8 8zM7.5 7.5h.01',
    close: 'M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2zM8 3v18',
    team: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1',
    _run: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
    _ask: 'M21 12a8 8 0 0 1-12 7l-5 1 1-4a8 8 0 1 1 16-4z'
  };
  var DOT = 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z';
  function hasIcon(k) { return Object.prototype.hasOwnProperty.call(ICONS, k); }
  function iconFor(k) { return hasIcon(k) ? ICONS[k] : DOT; }
  function clip(t, n) { t = String(t); return t.length > n ? t.slice(0, n - 1) + '…' : t; }

  function mount(host, opts) {
    R.host = host;
    R.opts = opts || {};
    host.textContent = '';
    R.svg = sv('svg', { 'class': 'tr-ring', 'aria-hidden': 'false', role: 'group', 'aria-label': 'The business, in order' });
    R.list = el('ol', 'tr-list');
    R.list.setAttribute('aria-label', 'The business, what needs you first');
    host.appendChild(R.svg);
    host.appendChild(R.list);
    // One listener each, on the containers: the ring is redrawn while it
    // turns, and a node pressed mid-turn must still answer.
    function press(ev) {
      var g = ev.target.closest && ev.target.closest('[data-gap],[data-area]');
      if (!g) return;
      if (g.hasAttribute('data-gap')) { if (R.opts.onGap) R.opts.onGap(g.getAttribute('data-gap')); }
      else if (R.opts.onArea) R.opts.onArea(g.getAttribute('data-area'));
    }
    R.svg.addEventListener('click', press);
    R.list.addEventListener('click', press);
    R.svg.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); press(ev); } });
    if (window.ResizeObserver) new ResizeObserver(function () { paint(); }).observe(host);
  }

  /* model = { areas: [{ key, label, kind, value, r, tone }], segs: { 'a>b': { state, label } },
   *           focus: { type: 'area'|'gap', key } | null } */
  function draw(model) {
    R.model = model;
    var n = model.areas.length;
    var j = -1;
    if (model.focus && model.focus.type === 'area') {
      model.areas.forEach(function (a, i) { if (a.key === model.focus.key) j = i; });
    } else if (model.focus && model.focus.type === 'gap') {
      model.areas.forEach(function (a, i) { if (segKey(i) === model.focus.key) j = i + 0.5; });
    }
    if (j >= 0 && n) {
      var want = j * 2 * Math.PI / n;
      // The short way round.
      var d = ((want - R.target) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
      R.target += d;
    }
    paintList();
    turn();
  }
  function turn() {
    cancelAnimationFrame(R.raf);
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (calm || Math.abs(R.target - R.rot) < 0.002) { R.rot = R.target; paint(); return; }
    var step = function () {
      var d = R.target - R.rot;
      if (Math.abs(d) < 0.002) { R.rot = R.target; paint(); return; }
      R.rot += d * 0.14;
      paint();
      R.raf = requestAnimationFrame(step);
    };
    R.raf = requestAnimationFrame(step);
  }
  function segKey(i) {
    var a = R.model.areas, n = a.length;
    return a[i].key + '>' + a[(i + 1) % n].key;
  }
  function segOf(i) {
    return R.model.segs[segKey(i)] || { state: 'none' };
  }

  function geo() {
    var w = R.host.clientWidth, h = R.host.clientHeight;
    // Room is kept outside the ring for the longest side label, and above
    // and below it for the heaviest node (r 21) and one line of text, so
    // nothing is clipped at the edge of even the shortest band.
    var g = { w: w, h: h, cx: w / 2, cy: h / 2, rx: Math.max(120, Math.min(w * 0.4, w / 2 - 190, 560)), ry: Math.max(44, Math.min(h / 2 - 46, 330)) };
    g.lut = arcTable(g);
    return g;
  }
  /* Areas are spaced by ANGLE around a wide, flat ring, so the ends bunched
   * up (labels printed over each other at the sides) while the top and bottom
   * had wide gaps. Each angle is moved most of the way to where equal spacing
   * ALONG the ring would put it. */
  var BLEND = 0.65, TAU = 2 * Math.PI;
  function arcTable(g) {
    var n = 360, L = [0], k, pa = [g.cx, g.cy - g.ry];
    for (k = 1; k <= n; k++) {
      var t = -Math.PI / 2 + TAU * k / n, pb = [g.cx + g.rx * Math.cos(t), g.cy + g.ry * Math.sin(t)];
      L.push(L[k - 1] + Math.hypot(pb[0] - pa[0], pb[1] - pa[1]));
      pa = pb;
    }
    return L;
  }
  function warp(g, u) {
    var L = g.lut, n = L.length - 1, f = (((u + Math.PI / 2) / TAU) % 1 + 1) % 1, want = f * L[n], lo = 0, hi = n;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (L[mid] < want) lo = mid; else hi = mid; }
    var span = L[hi] - L[lo] || 1, ta = TAU * (lo + (want - L[lo]) / span) / n;
    return u + BLEND * (ta - f * TAU);
  }
  var aspects = {};
  function logoAspect(url) {
    if (aspects[url] !== undefined) return aspects[url];
    aspects[url] = null;
    var im = new Image();
    im.onload = function () { if (im.naturalWidth && im.naturalHeight) { aspects[url] = im.naturalWidth / im.naturalHeight; paint(); } };
    im.src = url;
    return null;
  }
    function pt(g, t, dx, dy) { var w = warp(g, t); return [g.cx + (g.rx + (dx || 0)) * Math.cos(w), g.cy + (g.ry + (dy || 0)) * Math.sin(w)]; }
  function arc(g, a0, a1) {
    var d = '', k, steps = 20;
    for (k = 0; k <= steps; k++) {
      var p = pt(g, a0 + (a1 - a0) * k / steps);
      d += (k ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1);
    }
    return d;
  }
  function anchor(t) { var c = Math.cos(t); return Math.abs(c) < 0.12 ? 'middle' : c > 0 ? 'start' : 'end'; }

  /* An area's label sits outside the ring. A hand-off's label sits outside
   * on the sides, but INSIDE at the top and bottom, where area labels run
   * sideways along the ring and would cross it. */
  /* Two hand-off labels side by side on a flat ring would print over each
   * other: a label that lands on one already placed steps toward the centre. */
  /* Area labels are placed first, so a hand-off label steps away from them too. */
  var placed = [];
  function xSpan(x, anc, w) { return anc === 'start' ? [x, x + w] : anc === 'end' ? [x - w, x] : [x - w / 2, x + w / 2]; }
  function place(g, lp, text) {
    var w = String(text || '').length * 6.4, xs = xSpan(lp[0], lp[2], w);
    // Try the spot, then step toward the centre and away from it in turn.
    // With no free spot the words are left off the drawing: the marker stays,
    // and the break is still named in its aria-label and the breaks list.
    var dir = lp[1] < g.cy ? 1 : -1, steps = [0, 15, -15, 30, -30, 45], y = null;
    for (var k = 0; k < steps.length && y === null; k++) {
      var yy = lp[1] + dir * steps[k];
      if (!placed.some(function (b) { return yy + 6 > b.y0 && yy - 8 < b.y1 && xs[0] < b.x1 && xs[1] > b.x0; })) y = yy;
    }
    if (y === null) return null;
    placed.push({ x0: xs[0], x1: xs[1], y0: y - 8, y1: y + 6 });
    return [lp[0], y, lp[2]];
  }
  function gapLabelAt(g, m) {
    var wm = warp(g, m);
    // A flat ring (a band across the top of the page) crowds its top and
    // bottom sooner, so labels go inside over more of the arc.
    if (Math.abs(Math.sin(wm)) > (g.ry / g.rx < 0.5 ? 0.45 : 0.85)) {
      var p = pt(g, m, -24, -24), c = Math.cos(wm);
      return [p[0], p[1] + (Math.sin(wm) < 0 ? 6 : -2), Math.abs(c) < 0.2 ? 'middle' : c > 0 ? 'end' : 'start'];
    }
    var q = pt(g, m, 26, 22);
    return [q[0], q[1], anchor(wm)];
  }

  function paint() {
    if (!R.model || !R.svg) return;
    var g = geo();
    var s = R.svg;
    while (s.firstChild) s.removeChild(s.firstChild);
    if (g.w < 40 || g.h < 40) return;
    s.setAttribute('viewBox', '0 0 ' + Math.round(g.w) + ' ' + Math.round(g.h));
    // The caller sizes what sits inside the ring to the ring itself.
    var gk = g.w + 'x' + g.h;
    if (gk !== R.gk && R.opts.onGeo) { R.gk = gk; R.opts.onGeo({ rx: g.rx, ry: g.ry }); }
    var A = R.model.areas, n = A.length;
    if (n < 2) return;
    placed = [];
    var st = 2 * Math.PI / n, pad = Math.min(0.06, st * 0.22);
    var fk = R.model.focus || {};
    // Where every area and its label go, worked out before anything is drawn.
    // A reading goes on its own line under the name: a long one ("~$3,582 a
    // day of sales at risk") was cut off when it ran on beside the name.
    // Fixed things first: every node, every break's (+) marker and the logo.
    // Labels then take the first free spot of a short list, the heaviest
    // area first, so a reading never prints over a marker or a neighbour.
    var lw = Math.min(g.rx * 0.5, 220), lh = Math.min(g.ry * 0.8, 100);
    var base = A.map(function (a, i) {
      var t = -Math.PI / 2 + i * st - R.rot, tw = warp(g, t), p = pt(g, t);
      var r = 13 + Math.max(0, (a.r || 5) - 5) * 0.8;
      placed.push({ x0: p[0] - r - 3, x1: p[0] + r + 3, y0: p[1] - r - 3, y1: p[1] + r + 3 });
      if (segOf(i).state === 'break') {
        var m = t + st / 2, c = pt(g, m);
        placed.push({ x0: c[0] - 13, x1: c[0] + 13, y0: c[1] - 13, y1: c[1] + 13 });
      }
      return { t: t, tw: tw, p: p, r: r };
    });
    if (R.model.logo) placed.push({ x0: g.cx - lw / 2, x1: g.cx + lw / 2, y0: g.cy - lh / 2, y1: g.cy + lh / 2 });
    var free = function (b) {
      if (b.x0 < 2 || b.x1 > g.w - 2 || b.y0 < 0 || b.y1 > g.h) return false;
      return !placed.some(function (o) { return b.y1 > o.y0 && b.y0 < o.y1 && b.x0 < o.x1 && b.x1 > o.x0; });
    };
    var cover = function (b) {
      return placed.reduce(function (n, o) {
        return n + Math.max(0, Math.min(b.x1, o.x1) - Math.max(b.x0, o.x0)) * Math.max(0, Math.min(b.y1, o.y1) - Math.max(b.y0, o.y0));
      }, (b.x0 < 2 || b.x1 > g.w - 2 || b.y0 < 0 || b.y1 > g.h) ? 1e6 : 0);
    };
    var lay = A.map(function (a, i) {
      var B = base[i], p = B.p, r = B.r, tw = B.tw, anc = anchor(tw);
      var name = shortLabel(a.label);
      var full = a.value && a.kind !== 'blind' && a.kind !== 'reading' ? clip(a.value, 32) : '';
      var nw = name.length * 7.4 + (a.kept ? 14 : 0);
      var top = p[1] < g.cy;
      // A spot: where the text starts, how it is anchored, one line or two.
      var spot = function (lx, ly, an, one, val) {
        var vw = val.length * 6.9;
        var xs = xSpan(lx, an, one ? nw + (val ? 6 + vw : 0) : Math.max(nw, vw));
        return { lx: lx, ly: ly, anc: an, one: one || !val, val: val,
          box: { x0: xs[0], x1: xs[1], y0: ly - 12, y1: ly + (val && !one ? 18 : 4) } };
      };
      var sx = p[0] + Math.cos(tw) * 16 + (anc === 'start' ? r : anc === 'end' ? -r : 0);
      var sy = function (val) { return p[1] + Math.sin(tw) * 10 + (val ? -2 : 4); };
      // above the node, a two-line label's name sits one line higher
      var ay = function (two) { return top ? p[1] - r - 8 - (two ? 15 : 0) : p[1] + r + 16; };
      var tries = [];
      [full, ''].forEach(function (val) {
        if (val === '' && !full && tries.length) return;
        if (anc !== 'middle') {
          tries.push(spot(sx, sy(val), anc, false, val));
          tries.push(spot(sx, sy(val), anc, true, val));
          [12, -12, 24, -24].forEach(function (d) { tries.push(spot(sx, sy(val) + (top ? -d : d), anc, false, val)); });
        }
        var mid = [spot(p[0], ay(false), 'middle', true, val), spot(p[0], ay(true), 'middle', false, val)];
        // Along the flat top and bottom a label straight over its node reads
        // as that node's; at the sides it goes beside.
        if (Math.abs(Math.sin(tw)) > 0.8) tries.splice.apply(tries, [tries.length - (anc !== 'middle' ? 6 : 0), 0].concat(mid));
        else tries.push.apply(tries, mid);
      });
      return { a: a, i: i, p: p, r: r, t: B.t, tries: tries };
    });
    // The heaviest and the focused area choose first.
    var order = lay.slice().sort(function (x, y) {
      var fx = fk.type === 'area' && fk.key === x.a.key ? 1 : 0, fy = fk.type === 'area' && fk.key === y.a.key ? 1 : 0;
      return fy - fx || (y.a.kind === 'blind' ? 0 : 1) - (x.a.kind === 'blind' ? 0 : 1) || (y.a.r || 0) - (x.a.r || 0) || x.i - y.i;
    });
    // With no free spot, the one that covers least of what is already there.
    var best = function (list) { return list.filter(function (c) { return free(c.box); })[0] || list.slice().sort(function (x, y) { return cover(x.box) - cover(y.box); })[0]; };
    var set = function (L, c) { L.lx = c.lx; L.ly = c.ly; L.anc = c.anc; L.one = c.one; L.val = c.val; L.box = c.box; };
    // First every NAME gets a place, so a heavy reading can never take the
    // only spot a neighbour's name had; then each reading is added where it
    // still fits, and is left to the node's aria-label where it does not.
    order.forEach(function (L) {
      set(L, best(L.tries.filter(function (c) { return !c.val; })));
      placed.push(L.box);
      L.name = shortLabel(L.a.label);
    });
    order.forEach(function (L) {
      var withVal = L.tries.filter(function (c) { return c.val; });
      if (!withVal.length) return;
      var k = placed.indexOf(L.box);
      placed.splice(k, 1);
      var c = withVal.filter(function (x) { return free(x.box); })[0];
      if (c) set(L, c);
      placed.push(L.box);
    });
    s.appendChild(sv('ellipse', {
      cx: g.cx, cy: g.cy, rx: g.rx, ry: g.ry, class: 'tr-track', 'aria-hidden': 'true'
    }));
    var segs = sv('g', { 'class': 'tr-segs' });
    var nodes = sv('g', { 'class': 'tr-nodes' });
    s.appendChild(segs);
    s.appendChild(nodes);

    A.forEach(function (a, i) {
      var h = segOf(i);
      var a0 = -Math.PI / 2 + i * st - R.rot + pad, a1 = a0 + st - 2 * pad, m = (a0 + a1) / 2;
      var key = segKey(i);
      if (h.state === 'break') {
        var on = fk.type === 'gap' && fk.key === key;
        var gp = sv('g', { 'class': 'tr-gap' + (on ? ' tr-gap--on' : ''), 'data-gap': key, tabindex: '0', role: 'button',
          'aria-label': (h.label || 'Broken hand-off') + ': ' + shortLabel(a.label) + ' to ' + shortLabel(A[(i + 1) % n].label) });
        gp.appendChild(sv('path', { d: arc(g, a0, m - 0.06), 'class': 'tr-seg tr-seg--break' }));
        gp.appendChild(sv('path', { d: arc(g, m + 0.06, a1), 'class': 'tr-seg tr-seg--break' }));
        var c = pt(g, m), lp = place(g, gapLabelAt(g, m), h.label);
        gp.appendChild(sv('circle', { cx: c[0], cy: c[1], r: on ? 13 : 10, 'class': 'tr-plus' }));
        gp.appendChild(sv('path', { d: 'M' + (c[0] - 4) + ',' + c[1] + 'h8M' + c[0] + ',' + (c[1] - 4) + 'v8', 'class': 'tr-plus-x' }));
        if (h.label && lp) gp.appendChild(sv('text', { x: lp[0], y: lp[1] + 4, 'class': 'tr-gap-t', style: 'text-anchor:' + lp[2] }, h.label));
        segs.appendChild(gp);
        return;
      }
      var cls = 'tr-seg tr-seg--' + h.state;
      if (h.state === 'weak') {
        var on2 = fk.type === 'gap' && fk.key === key;
        var gw = sv('g', { 'class': 'tr-weak' + (on2 ? ' tr-gap--on' : ''), 'data-gap': key, tabindex: '0', role: 'button',
          'aria-label': (h.label || 'Weak hand-off') + ': ' + shortLabel(a.label) + ' to ' + shortLabel(A[(i + 1) % n].label) });
        gw.appendChild(sv('path', { d: arc(g, a0, a1), 'class': cls }));
        var wp = place(g, gapLabelAt(g, m), h.label);
        if (h.label && wp) gw.appendChild(sv('text', { x: wp[0], y: wp[1] + 4, 'class': 'tr-weak-t', style: 'text-anchor:' + wp[2] }, h.label));
        segs.appendChild(gw);
        return;
      }
      segs.appendChild(sv('path', { d: arc(g, a0, a1), 'class': cls }));
    });

    // The workspace's logo is the centre of its own cycle. Its box is
    // sized to the ring's inside, and a wide wordmark keeps its shape.
    if (R.model.logo) {
      // a badge, not a slab: a logo drawn on its own dark ground read as a black box
      var lgp = sv('g', { 'class': 'tr-logo', 'aria-label': (R.model.name || 'Workspace') + ' logo', role: 'img' });
      // A crisp rounded badge (Blake, 2026-12-15): the box takes the logo's
      // own shape, so the rounded corners are the logo's corners. Until the
      // image has been measured the box is the whole space; it repaints once.
      var ar = logoAspect(R.model.logo), bw = lw, bh = lh;
      if (ar) { if (lw / lh > ar) bw = lh * ar; else bh = lw / ar; }
      var cid = 'tr-logo-clip';
      var cp = sv('clipPath', { id: cid });
      cp.appendChild(sv('rect', { x: g.cx - bw / 2, y: g.cy - bh / 2, width: bw, height: bh, rx: Math.min(16, bh * 0.22) }));
      lgp.appendChild(cp);
      lgp.appendChild(sv('image', { href: R.model.logo, x: g.cx - bw / 2, y: g.cy - bh / 2, width: bw, height: bh,
        preserveAspectRatio: 'xMidYMid meet', 'clip-path': 'url(#' + cid + ')' }));
      nodes.appendChild(lgp);
    } else if (R.model.name) {
      nodes.appendChild(sv('text', { x: g.cx, y: g.cy + 7, 'class': 'tr-co', style: 'text-anchor:middle' }, clip(R.model.name, 28)));
    }

    A.forEach(function (a, i) {
      var L = lay[i], p = L.p, anc = L.anc, r = L.r;
      var on = fk.type === 'area' && fk.key === a.key;
      // Every area is an icon in a ring; a heavier story is a bigger ring.
      var node = sv('g', { 'class': 'tr-area tr-area--' + a.kind + (a.tone ? ' tr-tone--' + a.tone : '') + (on ? ' tr-area--on' : '')
        + (R.ping[a.key] && R.ping[a.key] > Date.now() ? ' tr-area--ping' : ''),
        'data-area': a.key, 'data-kind': a.kind, tabindex: '0', role: 'button',
        'aria-label': a.label + (a.value ? ': ' + a.value : '') });
      if (on) node.appendChild(sv('circle', { cx: p[0], cy: p[1], r: r + 9, 'class': 'tr-halo' }));
      node.appendChild(sv('circle', { cx: p[0], cy: p[1], r: r, 'class': 'tr-dot' }));
      var ic = r * 1.05, sc = ic / 24;
      node.appendChild(sv('path', { d: iconFor(a.key), 'class': 'tr-ic',
        transform: 'translate(' + (p[0] - ic / 2) + ',' + (p[1] - ic / 2) + ') scale(' + sc + ')' }));
      var tx = sv('text', { x: L.lx, y: L.ly, 'class': 'tr-label', style: 'text-anchor:' + anc });
      tx.appendChild(sv('tspan', { 'class': 'tr-name' }, L.name));
      // Something this person kept on Today is filed here.
      if (a.kept) tx.appendChild(sv('tspan', { 'class': 'tr-kept', dx: '6' }, '◆'));
      // An unwatched or still-reading area says so by its ring, not words.
      if (L.val) tx.appendChild(sv('tspan', L.one ? { 'class': 'tr-v', dx: '6' } : { 'class': 'tr-v', x: L.lx, dy: '15' }, L.val));
      node.appendChild(tx);
      nodes.appendChild(node);
    });
  }

  /* For a narrow screen: the areas as one strip, what needs someone first
   * (broken hand-offs, then the heaviest stories, then loops and the rest);
   * areas nothing watches yet fold into one count at the end. */
  var RANK = { story: 1, loop: 2, unread: 3, small: 4, left: 5, live: 6, clear: 7, reading: 8 };
  function paintList() {
    var L = R.list, A = R.model.areas, n = A.length;
    L.textContent = '';
    var breaks = [];
    if (n > 1) A.forEach(function (a, i) {
      var h = segOf(i);
      if (h.state === 'break' || h.state === 'weak') breaks.push({ i: i, h: h });
    });
    breaks.sort(function (x, y) { return (x.h.state === 'break' ? 0 : 1) - (y.h.state === 'break' ? 0 : 1); });
    breaks.forEach(function (b) {
      var hl = el('li', 'tr-li');
      var hb = el('button', 'tr-hand tr-hand--' + b.h.state, (b.h.state === 'break' ? '+ ' : '') + (b.h.label || 'hand-off'));
      hb.type = 'button';
      hb.setAttribute('data-gap', segKey(b.i));
      hl.appendChild(hb);
      L.appendChild(hl);
    });
    var shown = A.filter(function (a) { return a.kind !== 'blind' || a.kept; }).slice().sort(function (x, y) {
      var rx = x.tone === 'neg' ? 0 : RANK[x.kind] || 9, ry = y.tone === 'neg' ? 0 : RANK[y.kind] || 9;
      return rx - ry || (y.r || 0) - (x.r || 0);
    });
    shown.forEach(function (a) {
      var li = el('li', 'tr-li');
      var b = el('button', 'tr-row tr-area--' + a.kind + (a.tone ? ' tr-tone--' + a.tone : ''));
      b.type = 'button';
      b.setAttribute('data-area', a.key);
      b.appendChild(el('i', 'tr-row-dot'));
      b.appendChild(el('span', 'tr-row-l', shortLabel(a.label)));
      if (a.value) b.appendChild(el('span', 'tr-row-v bcn-mono', a.value));
      if (a.kept) b.appendChild(el('span', 'tr-row-k', '◆'));
      li.appendChild(b);
      L.appendChild(li);
    });
    var blind = A.length - A.filter(function (a) { return a.kind !== 'blind' || a.kept; }).length;
    if (blind) {
      var bl = el('li', 'tr-li');
      bl.appendChild(el('span', 'tr-row tr-row--n bcn-mono', '+' + blind + ' not watched yet'));
      L.appendChild(bl);
    }
  }

  /* The same ring, small, for the control center: icons in order, the picked
   * area in words in the middle. It never turns, so a press finds its icon.
   * o = { areas: [{ key, label, state: 'bad'|'mid'|'off'|'', lines, stake, stakeLabel, open }],
   *       hands: { 'a>b': { state: 'bad'|'mid', label } }, focus, pick(key) } */
  function compact(host, o) {
    var A = o.areas, n = A.length, W = host.clientWidth, H = host.clientHeight;
    var held = host.contains(document.activeElement) && document.activeElement.getAttribute('data-area');
    host.textContent = '';
    if (!W || !H || n < 2) return;
    var phone = W < 560, cx = W / 2, cy = H / 2, rx = phone ? W / 2 - 26 : Math.min(W / 2 - 112, 262), ry = H / 2 - (phone ? 26 : 42), step = 2 * Math.PI / n;
    var xy = function (t) { return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)]; };
    var svgEl = sv('svg', { 'aria-hidden': 'true' });
    host.appendChild(svgEl);
    A.forEach(function (a, i) {
      var h = o.hands[a.key + '>' + A[(i + 1) % n].key], t = -Math.PI / 2 + i * step, bad = h && h.state === 'bad';
      (bad ? [[0, 0.36], [0.64, 1]] : [[0, 1]]).forEach(function (f) {
        var p = xy(t + step * f[0]), q = xy(t + step * f[1]);
        svgEl.appendChild(sv('path', { d: 'M' + p + 'A' + rx + ' ' + ry + ' 0 0 1 ' + q, 'class': 'tr-c' + (h ? ' tr-c--' + h.state : '') }));
      });
      if (bad) { var m = xy(t + step / 2); svgEl.appendChild(sv('path', { d: 'M' + (m[0] - 4) + ' ' + (m[1] - 4) + 'l8 8m0-8l-8 8', 'class': 'tr-c tr-c--bad' })); }
    });
    A.forEach(function (a, i) {
      var t = -Math.PI / 2 + i * step, p = xy(t), c = Math.cos(t);
      var b = el('button', 'tr-nd' + (a.state ? ' tr-nd--' + a.state : ''));
      b.type = 'button'; b.style.left = p[0] + 'px'; b.style.top = p[1] + 'px';
      b.setAttribute('data-area', a.key); b.setAttribute('aria-pressed', String(a.key === o.focus));
      b.setAttribute('aria-label', a.label + (a.state === 'bad' || a.state === 'mid' ? ', needs attention' : ''));
      var ic = el('i'), s = sv('svg', { width: 16, height: 16, viewBox: '0 0 24 24', 'aria-hidden': 'true' });
      s.appendChild(sv('path', { d: iconFor(a.key) })); ic.appendChild(s); b.appendChild(ic);
      var name = el('span', null, shortLabel(a.label));
      if (Math.abs(c) < 0.5) { name.style.left = '50%'; name.style.transform = 'translateX(-50%)'; name.style[Math.sin(t) < 0 ? 'bottom' : 'top'] = '40px'; }
      else { name.style[c > 0 ? 'left' : 'right'] = '44px'; name.style.top = '12px'; }
      b.appendChild(name);
      b.addEventListener('click', function () { o.pick(a.key); });
      host.appendChild(b);
      if (held === a.key) b.focus({ preventScroll: true });
    });
    var at = A.filter(function (a) { return a.key === o.focus; })[0] || A[0], i = A.indexOf(at);
    var mid = el('div', 'tr-mid'); mid.setAttribute('aria-live', 'polite');
    mid.appendChild(el('h3', null, shortLabel(at.label)));
    (at.lines || []).forEach(function (l) { mid.appendChild(el('p', null, l)); });
    if (at.stake) { var sp = el('p'); sp.appendChild(el('b', null, at.stake)); if (at.stakeLabel) sp.appendChild(document.createTextNode(' ' + at.stakeLabel)); mid.appendChild(sp); }
    [[A[(i + n - 1) % n], at], [at, A[(i + 1) % n]]].forEach(function (x) {
      var h = o.hands[x[0].key + '>' + x[1].key];
      if (h && h.label) mid.appendChild(el('p', 'tr-hands' + (h.state === 'bad' ? ' tr-hands--bad' : ''), shortLabel(x[0].label) + ' → ' + shortLabel(x[1].label) + ': ' + h.label));
    });
    if (at.open) { var go = el('button', 'bcn-btn', 'Open'); go.type = 'button'; go.addEventListener('click', at.open); mid.appendChild(go); }
    host.appendChild(mid);
  }

  /* A live write in an area: its node pulses where it stands. */
  function ping(key) {
    if (!key) return;
    R.ping[key] = Date.now() + 2400;
    paint();
    setTimeout(paint, 2450);
  }

  window.SiloTodayRing = { mount: mount, draw: draw, compact: compact, ping: ping, shortLabel: shortLabel, iconFor: iconFor, hasIcon: hasIcon,
    _state: function () { return { rot: R.rot, target: R.target }; } };
})();
