/* /v2/today.html — the business loop and the activity banners.
 *
 * Blake, 2026-12-13: "loop within loops like finance loop … not making small
 * stuff that doesn't matter big either" and "Morphing by importance. Activity
 * banners sliding in out". Plan: https://claude.ai/artifact/KGw7Ss4qPf71kYx4jNqhzr
 *
 * THE WHOLE BUSINESS, EVERY TIME. Every silo_board_areas row is on the loop.
 * An area a live story is filed under (silo_today_checks.area_key) is sized
 * by the square root of the dollars its stories say are at stake, so a $2,600
 * problem never draws as big as an $80,000 one; an area whose every story is
 * under $2,500 is drawn small and named in one quiet line. Every other area is
 * one small node that says only what its checks proved on this read: clear,
 * left (it raised something a person chose to leave), reading, not read, or -- no check at all -- not watched yet. A story with no
 * dollar figure is not "small"; its area is drawn at the smallest story size. A line between two areas is drawn only
 * where two of their stories NAME THE SAME RECORD, so a hand-off between
 * loops is a fact, not a diagram somebody imagined.
 *
 * WHY THE PARTS TRAVEL. Each area is one persistent <g>, keyed by area_key,
 * that is never re-attached; its position is a CSS transform, so when the
 * ranking changes it slides to its new place instead of the page redrawing.
 * (CSS transitions do not run on an SVG node re-attached in the same task.)
 *
 * BANNERS say what changed since the last read: a story whose `watch` value
 * moved, one that appeared, one that went quiet. The first read compares with
 * the last visit through a DIGEST in localStorage -- never the values, which
 * would leave a balance readable by the next person at a shared machine.
 *
 * Pure presentation: the module takes the ranked stories from today-canvas.js
 * and reads nothing itself.
 */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var VB = [0, 0, 1000, 560];
  var CX = 500, CY = 280, RX = 350, RY = 190;
  var SMALL = 2500;              // below this, an area's story is drawn small
  var SMALL_R = 30, CALM_R = 22, BLIND_R = 20, GAP = 12;
  var SEEN_KEY = 'silo.today.canvas.seen.v1';
  var BANNER_MS = 9000;
  var BANNER_MAX = 3;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function svg(tag, attrs) {
    var e = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    return e;
  }
  function num(v) { if (v === null || v === undefined || v === '') return null; var n = Number(v); return isFinite(n) ? n : null; }
  function money(v) {
    var n = Math.abs(v);
    if (n >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + Math.round(v / 1e3) + 'k';
    return '$' + Math.round(v);
  }

  /* ------------------------------------------------------------ the model */

  /* Every area of the business, and the live stories in it. `stories` is
   * today-canvas's ranked live list: [{ check, rows, records }]. `areas` is
   * silo_board_areas rows. `watch` says, per area_key, what its checks did on
   * this read: { checks, failed, pending }. An area with no story is still on
   * the loop, small, saying only what is TRUE of it: clear, still reading,
   * could not be read, or not watched by anything yet. */
  function model(stories, areas, watch) {
    watch = watch || {};
    var meta = {};
    (areas || []).forEach(function (a) { if (a && a.area_key) meta[a.area_key] = a; });
    var by = {};
    stories.forEach(function (s, rank) {
      var key = s.check.area_key && meta[s.check.area_key] ? s.check.area_key : '_other';
      var a = by[key] || (by[key] = {
        key: key,
        label: key === '_other' ? 'Other' : meta[key].label,
        href: key === '_other' ? null : meta[key].open_href || null,
        slot: key === '_other' ? 999 : (meta[key].slot || 0),
        stake: 0, unknown: false, stories: [], best: rank
      });
      var st = num(s.rows[0].stake_usd);
      if (st === null) a.unknown = true; else a.stake += Math.max(0, st);
      a.stories.push({ s: s, rank: rank, stake: st });
    });
    var all = Object.keys(by).map(function (k) { return by[k]; });
    // Small = every story it holds states a figure, and together they are
    // under the line. A story with no figure is never called small.
    var drawn = all.filter(function (a) { return a.unknown || a.stake >= SMALL; });
    var quiet = all.filter(function (a) { return !(a.unknown || a.stake >= SMALL); });
    drawn.sort(function (x, y) { return (y.stake - x.stake) || (x.best - y.best) || (x.slot - y.slot); });
    quiet.sort(function (x, y) { return x.slot - y.slot; });
    drawn.forEach(function (a) { a.kind = 'story'; });
    quiet.forEach(function (a) { a.kind = 'small'; });

    // The rest of the business: every area no live story is filed under.
    var calm = [];
    (areas || []).forEach(function (row) {
      if (!row || !row.area_key || by[row.area_key]) return;
      var w = watch[row.area_key] || { checks: 0, failed: 0, pending: 0 };
      calm.push({
        key: row.area_key, label: row.label || row.area_key, href: row.open_href || null, slot: row.slot || 0,
        stake: 0, unknown: false, stories: [], best: 1e9, watch: w,
        // An area with a live figure is watched, by its figure, even with no check.
        kind: !w.checks ? (w.figure ? 'live' : 'blind') : w.pending ? 'reading' : w.failed ? 'unread' : w.left ? 'left' : 'clear'
      });
    });
    calm.sort(function (x, y) { return x.slot - y.slot; });

    // Square root of stake, so area on the page is proportional to dollars.
    // Anything without a story worth drawing is one small fixed size.
    var maxStake = drawn.reduce(function (m, a) { return Math.max(m, a.stake); }, 0);
    drawn.forEach(function (a) { a.r = maxStake > 0 && a.stake > 0 ? 48 + 54 * Math.sqrt(a.stake / maxStake) : 48; });
    quiet.forEach(function (a) { a.r = SMALL_R; });
    calm.forEach(function (a) { a.r = a.kind === 'blind' ? BLIND_R : CALM_R; });

    // Places on the business loop: the heaviest story at the top left, then
    // clockwise by weight, then every other area in its own order. Each takes
    // a stretch of the ring as wide as it is, so fourteen areas fit without
    // touching; if the stories alone would crowd it, they shrink together.
    var all2 = drawn.concat(quiet).concat(calm);
    place(all2, drawn);

    // Hand-offs: two stories in DIFFERENT drawn areas naming the same record.
    var where = {};
    drawn.forEach(function (a) {
      a.stories.forEach(function (it, i) {
        (it.s.records || []).forEach(function (r) {
          var k = r.type + '|' + r.key;
          (where[k] = where[k] || []).push({ area: a, i: i, rec: r });
        });
      });
    });
    var seen = {}, wires = [];
    Object.keys(where).forEach(function (k) {
      var list = where[k];
      for (var p = 0; p < list.length; p++) {
        for (var q = p + 1; q < list.length; q++) {
          if (list[p].area === list[q].area) continue;
          var id = [list[p].area.key, list[p].i, list[q].area.key, list[q].i].join(':');
          if (seen[id]) continue;
          seen[id] = true;
          wires.push({ a: list[p], b: list[q], rec: list[p].rec });
        }
      }
    });
    return { drawn: drawn, quiet: quiet, calm: calm, all: all2, wires: wires };
  }

  // Ellipse arc length, sampled once: angle for a distance along the ring.
  var ARC = (function () {
    var N = 720, a0 = -Math.PI * 0.75, pts = [0], px = CX + RX * Math.cos(a0), py = CY + RY * Math.sin(a0);
    for (var i = 1; i <= N; i++) {
      var t = a0 + i * 2 * Math.PI / N, x = CX + RX * Math.cos(t), y = CY + RY * Math.sin(t);
      pts.push(pts[i - 1] + Math.hypot(x - px, y - py));
      px = x; py = y;
    }
    return { a0: a0, n: N, len: pts[N], at: function (d) {
      d = ((d % pts[N]) + pts[N]) % pts[N];
      var lo = 0, hi = N;
      while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (pts[mid] <= d) lo = mid; else hi = mid; }
      var f = (d - pts[lo]) / Math.max(pts[hi] - pts[lo], 1e-9);
      return a0 + (lo + f) * 2 * Math.PI / N;
    } };
  })();

  function place(list, big) {
    var n = list.length;
    if (!n) return;
    if (n === 1) { list[0].x = CX; list[0].y = CY; list[0].ang = Math.PI / 2; return; }
    var room = ARC.len - n * GAP;
    var fixed = 0, grow = 0;
    list.forEach(function (a) { if (big.indexOf(a) >= 0) grow += 2 * a.r; else fixed += 2 * a.r; });
    if (grow && fixed + grow > room) {
      var k = Math.max(0.4, (room - fixed) / grow);
      big.forEach(function (a) { a.r = Math.max(SMALL_R, a.r * k); });
    }
    var used = list.reduce(function (s, a) { return s + 2 * a.r; }, 0);
    var gap = Math.max(0, (ARC.len - used) / n);
    var d = 0;
    list.forEach(function (a) {
      var ang = a.ang = ARC.at(d + a.r);
      a.x = CX + RX * Math.cos(ang);
      a.y = CY + RY * Math.sin(ang);
      d += 2 * a.r + gap;
    });
  }

  /* What an area reads as: its dollars at stake, or, where its stories state
   * none, the first story's own label ("−20% vs last year"). */
  function reading(a) {
    if (a.stake) return money(a.stake) + ' at stake';
    var lab = a.stories.map(function (it) { return it.s.rows[0].stake_label; }).filter(Boolean)[0];
    return lab ? String(lab) : a.stories.length + (a.stories.length === 1 ? ' story' : ' stories');
  }
  // What an area with no story worth drawing says of itself, in two words.
  var STATE = { live: 'live', clear: 'clear', left: 'left', reading: 'reading', unread: 'not read', blind: 'not watched yet' };
  function stateOf(a) {
    if (a.kind === 'story') return reading(a);
    if (a.kind === 'small') return a.stake ? money(a.stake) : reading(a);
    // A live figure (today's sales) says more than "clear".
    if (a.watch && a.watch.figure && a.kind !== 'reading' && a.kind !== 'unread') return a.watch.figure;
    return STATE[a.kind];
  }
  function clip(t, n) { t = String(t); return t.length > n ? t.slice(0, n - 1) + '…' : t; }

  /* Where a story sits on its area's own inner loop. */
  function inner(a, i) {
    var r = a.r * 0.62, ang = -Math.PI / 2 + i * 2 * Math.PI / Math.max(a.stories.length, 1);
    return [r * Math.cos(ang), r * Math.sin(ang)];
  }
  function nodeR(stake) { return stake === null ? 6 : Math.max(5, Math.min(16, Math.sqrt(Math.max(stake, 0)) / 18)); }
  function tone(stake, rank) { return stake === null ? 'quiet' : rank === 0 ? 'neg' : 'warn'; }

  /* ------------------------------------------------------------ the drawing */

  var L = { host: null, svgEl: null, layerX: null, layerA: null, side: null, list: null, back: null,
            vb: VB.slice(), focus: null, onFocus: null, nameOf: null, last: null };

  function mount(host, opts) {
    L.host = host;
    L.onFocus = opts.onFocus;
    L.onOpen = opts.onOpen || null;
    L.nameOf = opts.nameOf || function () { return null; };
    host.textContent = '';
    host.className = 'tc-map';
    host.hidden = true;
    var stageBox = L.stageBox = el('div', 'tc-map-stage');
    L.svgEl = svg('svg', { viewBox: VB.join(' '), role: 'img', 'aria-label': 'The business as loops within one loop', class: 'tc-map-svg' });
    L.ring = svg('ellipse', { cx: CX, cy: CY, rx: RX, ry: RY, class: 'tc-map-ring' });
    L.svgEl.appendChild(L.ring);
    L.layerA = svg('g', { class: 'tc-map-areas' });
    L.layerX = svg('g', { class: 'tc-map-wires' });
    L.hub = svg('g', { class: 'tc-map-hub' });
    L.svgEl.appendChild(L.layerA);
    L.svgEl.appendChild(L.layerX);
    L.svgEl.appendChild(L.hub);
    stageBox.appendChild(L.svgEl);
    L.back = el('button', 'tc-map-back', '← Whole business');
    L.back.type = 'button';
    L.back.hidden = true;
    L.back.addEventListener('click', function () { focus(null); });
    stageBox.appendChild(L.back);
    stageBox.appendChild(el('div', 'tc-map-legend bcn-mono', 'size = what is at stake · ○ clear · ◌ not watched yet'));
    host.appendChild(stageBox);
    L.list = el('div', 'tc-map-list');
    host.appendChild(L.list);
    L.side = el('div', 'tc-map-side');
    host.appendChild(L.side);
    L.svgEl.addEventListener('click', function (e) {
      // A story's own dot opens that story; anywhere else on an area zooms.
      var dot = e.target.closest && e.target.closest('[data-check]');
      if (dot && L.onOpen) { L.onOpen(dot.getAttribute('data-check')); return; }
      var g = e.target.closest && e.target.closest('[data-area]');
      if (g) focus(g.getAttribute('data-area'));
    });
  }

  function areaNode(a) {
    var g = L.layerA.querySelector('[data-area="' + CSS.escape(a.key) + '"]');
    var fresh = !g;
    if (fresh) {
      g = svg('g', { 'data-area': a.key, class: 'tc-area-g', tabindex: '0', role: 'button' });
      g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); focus(a.key); } });
      // Born at the hub and travels out, so an area joining is seen to join.
      g.style.transform = 'translate(' + CX + 'px,' + CY + 'px) scale(.2)';
      g.style.opacity = '0';
      L.layerA.appendChild(g);
    }
    g.setAttribute('aria-label', a.label + ', ' + (a.kind === 'story' ? reading(a) : stateOf(a)));
    g.setAttribute('data-kind', a.kind);
    g.setAttribute('class', 'tc-area-g tc-area-g--' + a.kind + ' tc-area-g--' + (a.kind === 'story'
      ? tone(a.unknown && !a.stake ? null : a.stake, a.rankOf) : a.kind));
    while (g.firstChild) g.removeChild(g.firstChild);
    g.appendChild(svg('circle', { class: 'tc-area-ring', r: a.r.toFixed(1) }));
    if (a.kind !== 'story') {
      // Small: a dot for each story it holds, the name under it, never inside.
      a.stories.forEach(function (it, i) {
        var c = svg('circle', { 'data-check': it.s.check.check_key, class: 'tc-node tc-node--quiet',
          cx: ((i - (a.stories.length - 1) / 2) * 12).toFixed(1), cy: 0, r: 5 });
        var tt = svg('title', {});
        tt.textContent = it.s.check.title;
        c.appendChild(tt);
        g.appendChild(c);
      });
      // Outside the ring, away from the hub, so the name never crosses it.
      var cx = Math.cos(a.ang), cy = Math.sin(a.ang);
      var anchor = cx > 0.4 ? 'start' : cx < -0.4 ? 'end' : 'middle';
      var lx = anchor === 'middle' ? 0 : (cx > 0 ? 1 : -1) * (a.r + 8);
      var ly = anchor !== 'middle' ? 6 : cy > 0 ? a.r + 20 : -a.r - (a.kind === 'small' ? 26 : 9);
      var n1 = svg('text', { class: 'tc-area-t tc-area-t--sm', x: lx.toFixed(1), y: ly.toFixed(1), 'text-anchor': anchor });
      var nm = String(a.label).split(' and ')[0], sp = nm.indexOf(' ');
      if (anchor !== 'middle' && nm.length > 10 && sp > 0) {
        // Beside the ring there is room for a short line, not a long one.
        [nm.slice(0, sp), nm.slice(sp + 1)].forEach(function (part, i) {
          var ts = svg('tspan', { x: lx.toFixed(1), dy: i ? '19' : '-3' });
          ts.textContent = part;
          n1.appendChild(ts);
        });
      } else {
        n1.textContent = nm;
      }
      g.appendChild(n1);
      if (a.kind === 'small' || (a.watch && a.watch.figure)) {
        var n2 = svg('text', { class: 'tc-area-v tc-area-v--sm', x: lx.toFixed(1), y: (ly + 18).toFixed(1), 'text-anchor': anchor });
        n2.textContent = clip(stateOf(a), 14);
        g.appendChild(n2);
      }
      placeNode(g, a, fresh);
      return g;
    }
    g.appendChild(svg('circle', { class: 'tc-area-inner', r: a.r * 0.62 }));
    a.stories.forEach(function (it, i) {
      var p = inner(a, i);
      var c = svg('circle', { 'data-check': it.s.check.check_key, class: 'tc-node tc-node--' + tone(it.stake, it.rank), cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: nodeR(it.stake).toFixed(1) });
      var t = svg('title', {});
      t.textContent = it.s.check.title;
      c.appendChild(t);
      g.appendChild(c);
    });
    var t1 = svg('text', { class: 'tc-area-t', y: -4, 'text-anchor': 'middle' });
    // The loop shows the short name; the side and the aria label carry the whole.
    t1.textContent = String(a.label).split(' and ')[0];
    g.appendChild(t1);
    var t2 = svg('text', { class: 'tc-area-v', y: 20, 'text-anchor': 'middle' });
    t2.textContent = clip(reading(a), 22);
    g.appendChild(t2);
    placeNode(g, a, fresh);
    return g;
  }

  function placeNode(g, a, fresh) {
    // Next frame, so a new node transitions from the hub rather than appearing.
    // The rAF reads the LATEST target: several reads can land before it fires,
    // and a stale closure would pin the area where it was first placed.
    g.__to = 'translate(' + a.x.toFixed(1) + 'px,' + a.y.toFixed(1) + 'px)';
    if (fresh) {
      g.__born = true;
      requestAnimationFrame(function () { requestAnimationFrame(function () { g.__born = false; g.style.transform = g.__to; g.style.opacity = ''; }); });
    } else if (!g.__born) {
      g.style.transform = g.__to;
    }
  }

  function draw(stories, areas, watch) {
    if (!L.host) return;
    var m = model(stories, areas, watch);
    m.drawn.forEach(function (a, i) { a.rankOf = i; });
    L.last = m;
    // The whole business is drawn every time, a quiet day included: what is
    // clear and what nothing watches yet are part of the answer.
    L.host.hidden = !m.all.length;
    L.stageBox.hidden = !m.all.length;
    // Areas that left the loop fade out where they stand, then go.
    var keep = {};
    m.all.forEach(function (a) { keep[a.key] = true; });
    Array.prototype.slice.call(L.layerA.querySelectorAll('[data-area]')).forEach(function (g) {
      if (keep[g.getAttribute('data-area')] || g.getAttribute('data-leaving')) return;
      g.setAttribute('data-leaving', '1');
      g.style.opacity = '0';
      setTimeout(function () { if (g.parentNode && g.getAttribute('data-leaving')) g.parentNode.removeChild(g); }, 600);
    });
    m.all.forEach(function (a) {
      var g = areaNode(a);
      g.removeAttribute('data-leaving');
    });

    while (L.layerX.firstChild) L.layerX.removeChild(L.layerX.firstChild);
    m.wires.forEach(function (w) {
      var pa = inner(w.a.area, w.a.i), pb = inner(w.b.area, w.b.i);
      var ax = w.a.area.x + pa[0], ay = w.a.area.y + pa[1], bx = w.b.area.x + pb[0], by = w.b.area.y + pb[1];
      var mx = (ax + bx) / 2, my = (ay + by) / 2, cx = mx + (mx - CX) * -0.3, cy = my + (my - CY) * -0.3;
      L.layerX.appendChild(svg('path', { class: 'tc-wire', d: 'M' + ax.toFixed(1) + ' ' + ay.toFixed(1) + ' Q' + cx.toFixed(1) + ' ' + cy.toFixed(1) + ' ' + bx.toFixed(1) + ' ' + by.toFixed(1) }));
      var name = L.nameOf(w.rec) || w.rec.key;
      if (name) {
        var t = svg('text', { class: 'tc-wire-t', x: ((ax + 2 * cx + bx) / 4).toFixed(1), y: ((ay + 2 * cy + by) / 4).toFixed(1), 'text-anchor': 'middle' });
        t.textContent = String(name).length > 28 ? String(name).slice(0, 27) + '…' : String(name);
        L.layerX.appendChild(t);
      }
    });

    while (L.hub.firstChild) L.hub.removeChild(L.hub.firstChild);
    var h1 = svg('text', { class: 'tc-hub-t', x: CX, y: CY - 2, 'text-anchor': 'middle' });
    h1.textContent = 'The business';
    L.hub.appendChild(h1);
    var h2 = svg('text', { class: 'tc-hub-v', x: CX, y: CY + 16, 'text-anchor': 'middle' });
    var need = m.drawn.length + m.quiet.length;
    h2.textContent = m.all.length + (m.all.length === 1 ? ' loop' : ' loops') + ' · ' + need + ' need you' + (m.wires.length ? ' · ' + m.wires.length + (m.wires.length === 1 ? ' shared record' : ' shared records') : '');
    L.hub.appendChild(h2);

    // The phone draws the same areas as a list; the loop's text would be
    // unreadably small at that width.
    L.list.textContent = '';
    m.all.forEach(function (a) {
      var b = el('button', 'tc-map-row tc-map-row--' + a.kind + (L.focus === a.key ? ' tc-map-row--on' : ''));
      b.type = 'button';
      b.setAttribute('aria-pressed', L.focus === a.key ? 'true' : 'false');
      b.appendChild(el('span', 'tc-dot tc-dot--' + (a.kind === 'story' ? tone(a.unknown && !a.stake ? null : a.stake, a.rankOf) : a.kind)));
      b.appendChild(el('span', 'tc-map-row-l', a.label));
      b.appendChild(el('span', 'tc-map-row-v bcn-mono', a.kind === 'story' && a.stake ? money(a.stake) : clip(stateOf(a), 22)));
      b.addEventListener('click', function () { focus(L.focus === a.key ? null : a.key); });
      L.list.appendChild(b);
    });

    // Focus is the canvas's to clear: a read still landing may not have
    // brought the focused area's story yet, so its absence here proves nothing.
    applyFocus(false);
  }

  // Set without telling the canvas: the canvas itself is clearing it.
  function setFocus(key) { L.focus = key; applyFocus(true); }
  function focus(key) {
    L.focus = key;
    applyFocus(true);
    if (L.onFocus) L.onFocus(key);
  }

  function zoomTo(t, animate) {
    if (!animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      L.vb = t.slice();
      L.svgEl.setAttribute('viewBox', L.vb.join(' '));
      return;
    }
    var s = L.vb.slice(), t0 = performance.now(), d = 650;
    function f(now) {
      var k = Math.min(1, (now - t0) / d), e = 1 - Math.pow(1 - k, 3);
      L.vb = s.map(function (v, i) { return v + (t[i] - v) * e; });
      L.svgEl.setAttribute('viewBox', L.vb.map(function (v) { return v.toFixed(1); }).join(' '));
      if (k < 1) requestAnimationFrame(f);
    }
    requestAnimationFrame(f);
  }

  function applyFocus(animate) {
    var m = L.last;
    if (!m) return;
    var a = L.focus ? m.all.filter(function (x) { return x.key === L.focus; })[0] : null;
    Array.prototype.slice.call(L.layerA.querySelectorAll('[data-area]')).forEach(function (g) {
      g.classList.toggle('tc-area-g--dim', !!a && g.getAttribute('data-area') !== a.key);
    });
    L.layerX.classList.toggle('tc-map-wires--dim', !!a);
    L.hub.classList.toggle('tc-map-hub--dim', !!a);
    L.back.hidden = !L.focus;
    Array.prototype.slice.call(L.list.querySelectorAll('.tc-map-row')).forEach(function (b, i) {
      var on = !!a && m.all[i] && m.all[i].key === a.key;
      b.classList.toggle('tc-map-row--on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    // A small area is not magnified: it stays in place, the rest dimmed.
    if (a && a.kind === 'story') {
      var r = a.r * 2.4;
      zoomTo([a.x - r * 1.6, a.y - r, r * 3.2, r * 2], animate);
    } else {
      zoomTo(VB, animate);
    }
    side(m, a);
  }

  function side(m, a) {
    L.side.textContent = '';
    L.side.classList.toggle('tc-map-side--whole', !a);
    // The whole business is already on the loop and the row of stories; the
    // side has something of its own to say only when zoomed or when a small
    // area is named.
    L.side.hidden = !a && !m.quiet.length;
    if (!a) {
      L.side.appendChild(el('h3', 'tc-side-h', 'On the business now'));
      var ul = el('ul', 'tc-side-list');
      m.drawn.forEach(function (x) {
        var li = el('li');
        li.appendChild(el('span', 'tc-dot tc-dot--' + tone(x.unknown && !x.stake ? null : x.stake, x.rankOf)));
        li.appendChild(el('span', 'tc-side-l', x.label));
        li.appendChild(el('b', 'bcn-mono', x.stake ? money(x.stake) : clip(reading(x), 24)));
        ul.appendChild(li);
      });
      L.side.appendChild(ul);
      if (m.quiet.length) {
        L.side.appendChild(el('div', 'tc-side-quiet', 'Under $' + SMALL.toLocaleString('en-US') + ': ' + m.quiet.map(function (q) { return q.label + ' ' + money(q.stake); }).join(' · ')));
      }
      return;
    }
    L.side.appendChild(el('h3', 'tc-side-h', a.label + ' loop'));
    if (!a.stories.length) {
      var w = a.watch, n = w.checks;
      L.side.appendChild(el('div', 'tc-side-state tc-side-state--' + a.kind,
        a.kind === 'blind' ? 'Nothing watches this yet.'
        : a.kind === 'reading' ? 'Reading ' + n + (n === 1 ? ' check' : ' checks') + '…'
        : a.kind === 'unread' ? w.failed + ' of ' + n + (n === 1 ? ' check' : ' checks') + ' could not be read.'
        : a.kind === 'left' ? w.left + (w.left === 1 ? ' story' : ' stories') + ' left until it moves · ' + n + (n === 1 ? ' check watching' : ' checks watching')
        : 'Nothing here needs you · ' + n + (n === 1 ? ' check watching' : ' checks watching')));
    }
    var ul2 = el('ul', 'tc-side-list');
    a.stories.forEach(function (it) {
      var li = el('li', 'tc-side-story');
      li.appendChild(el('span', 'tc-dot tc-dot--' + tone(it.stake, it.rank)));
      var b = el('button', 'tc-side-l tc-side-go', it.s.check.title);
      b.type = 'button';
      b.addEventListener('click', function () { reveal(it.s.check.check_key); });
      li.appendChild(b);
      li.appendChild(el('b', 'bcn-mono', it.stake !== null ? money(it.stake) : clip(it.s.rows[0].stake_label || '', 24)));
      ul2.appendChild(li);
    });
    if (a.stories.length) L.side.appendChild(ul2);
    var cross = m.wires.filter(function (w) { return w.a.area === a || w.b.area === a; });
    if (cross.length) {
      L.side.appendChild(el('div', 'tc-side-quiet', 'Shares a record with ' + uniq(cross.map(function (w) { return (w.a.area === a ? w.b.area : w.a.area).label; })).join(', ')));
    }
    if (a.href && /^\/v2\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.html$/.test(a.href)) {
      var go = el('a', 'tc-open', 'Open ' + a.label + ' →');
      go.href = a.href;
      L.side.appendChild(go);
    }
  }
  function uniq(xs) { return xs.filter(function (x, i) { return xs.indexOf(x) === i; }); }

  function reveal(checkKey) {
    if (L.onOpen) { L.onOpen(checkKey); return; }
    var node = document.querySelector('.tc-story[data-check="' + CSS.escape(checkKey) + '"]');
    if (!node) return;
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    node.classList.remove('tc-story--flash');
    void node.offsetWidth;
    node.classList.add('tc-story--flash');
  }

  /* ------------------------------------------------------------- banners */

  // Two 32-bit mixes -> 16 hex. A digest, never the value itself.
  function digest(s) {
    s = String(s);
    var h1 = 0x811c9dc5, h2 = 0x9747b28c;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
      h2 = (h2 << 13 | h2 >>> 19) >>> 0;
    }
    return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + h2.toString(16)).slice(-8);
  }

  var B = { host: null, prev: null, company: '', moved: {} };

  function bannersMount(host, company) {
    B.host = host;
    B.company = String(company || '');
    host.className = 'tc-banners';
    host.setAttribute('aria-live', 'polite');
  }

  function readSeen() {
    try {
      var all = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}');
      return all && typeof all === 'object' && all[B.company] && typeof all[B.company] === 'object' ? all[B.company] : null;
    } catch (e) { return null; }
  }
  function writeSeen(map) {
    try {
      var all = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}');
      if (!all || typeof all !== 'object') all = {};
      all[B.company] = map;
      localStorage.setItem(SEEN_KEY, JSON.stringify(all));
    } catch (e) { /* private mode: banners only cover this visit */ }
  }

  /* `stories` = every check that answered on this read (live or left), as
   * [{ check, rows }]. `complete` is false while any check failed: a check
   * that could not be read is never announced as having gone quiet. */
  function observe(stories, failedKeys) {
    var now = {};
    stories.forEach(function (s) { now[s.check.check_key] = digest(s.rows[0].watch); });
    var firstRead = B.prev === null;
    var before = firstRead ? readSeen() : B.prev;
    var events = [];
    if (before) {
      stories.forEach(function (s) {
        var k = s.check.check_key;
        if (!(k in before)) events.push({ kind: 'new', s: s });
        else if (before[k] !== now[k]) events.push({ kind: 'moved', s: s });
      });
      Object.keys(before).forEach(function (k) {
        if (k in now || failedKeys[k]) return;
        events.push({ kind: 'gone', key: k });
      });
    }
    events.forEach(function (e) { if (e.s && e.kind !== 'gone') B.moved[e.s.check.check_key] = true; });
    // Keep the last answer of a check that failed this time, so it is not
    // reported as new when it answers again.
    var keep = {};
    Object.keys(now).forEach(function (k) { keep[k] = now[k]; });
    if (before) Object.keys(failedKeys).forEach(function (k) { if (k in before) keep[k] = before[k]; });
    B.prev = keep;
    writeSeen(keep);
    return { events: events, sinceLastVisit: firstRead };
  }

  function isMoved(checkKey) { return !!B.moved[checkKey]; }

  function show(result, titleOf) {
    if (!B.host || !result.events.length) return;
    var evs = result.events.slice();
    var shown = evs.slice(0, BANNER_MAX);
    shown.forEach(function (e, i) {
      setTimeout(function () { banner(e, result.sinceLastVisit, titleOf); }, i * 450);
    });
    if (evs.length > BANNER_MAX) {
      setTimeout(function () {
        banner({ kind: 'more', n: evs.length - BANNER_MAX }, result.sinceLastVisit, titleOf);
      }, BANNER_MAX * 450);
    }
  }

  /* Something just happened in SILO: the area it touched, what happened. */
  function showLive(e) {
    if (!B.host) return;
    banner({ kind: 'live', title: e.title, text: e.text, go: e.go }, false, null);
  }

  /* The area a live event touched pulses where it stands on the loop. */
  function ping(key) {
    if (!L.layerA || !key) return;
    var g = L.layerA.querySelector('[data-area="' + CSS.escape(key) + '"]');
    if (!g) return;
    g.classList.remove('tc-area-g--ping');
    void g.getBoundingClientRect();
    g.classList.add('tc-area-g--ping');
    clearTimeout(g.__ping);
    g.__ping = setTimeout(function () { g.classList.remove('tc-area-g--ping'); }, 2400);
  }

  function banner(e, since, titleOf) {
    var b = el('div', 'tc-banner tc-banner--' + e.kind);
    var tag = e.kind === 'moved' ? 'Moved' : e.kind === 'new' ? 'New' : e.kind === 'gone' ? 'Quiet now' : e.kind === 'live' ? 'Just now' : 'And';
    var top = el('div', 'tc-banner-top');
    top.appendChild(el('span', 'tc-banner-tag bcn-mono', tag + (since && e.kind !== 'more' ? ' since you last looked' : '')));
    var x = el('button', 'tc-banner-x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Dismiss');
    top.appendChild(x);
    b.appendChild(top);
    if (e.kind === 'live') {
      b.appendChild(el('div', 'tc-banner-t', e.title));
      b.appendChild(el('div', 'tc-banner-h', e.text));
      if (e.go) {
        b.classList.add('tc-banner--go');
        b.addEventListener('click', function (ev) { if (ev.target !== x) { e.go(); out(); } });
      }
    } else if (e.kind === 'more') {
      b.appendChild(el('div', 'tc-banner-h', e.n + ' more ' + (e.n === 1 ? 'story' : 'stories') + ' changed'));
    } else if (e.kind === 'gone') {
      b.appendChild(el('div', 'tc-banner-t', titleOf(e.key) || 'A check'));
      b.appendChild(el('div', 'tc-banner-h', 'Has nothing to raise on this read.'));
    } else {
      b.appendChild(el('div', 'tc-banner-t', e.s.check.title));
      b.appendChild(el('div', 'tc-banner-h', e.s.rows[0].headline));
      b.classList.add('tc-banner--go');
      b.addEventListener('click', function (ev) { if (ev.target !== x) { reveal(e.s.check.check_key); out(); } });
    }
    var gone = false;
    function out() {
      if (gone) return;
      gone = true;
      b.classList.add('tc-banner--out');
      setTimeout(function () { if (b.parentNode) b.parentNode.removeChild(b); }, 400);
    }
    x.addEventListener('click', out);
    var timer = setTimeout(out, BANNER_MS);
    b.addEventListener('mouseenter', function () { clearTimeout(timer); });
    b.addEventListener('mouseleave', function () { timer = setTimeout(out, BANNER_MS / 2); });
    B.host.appendChild(b);
    while (B.host.children.length > BANNER_MAX + 1) B.host.removeChild(B.host.firstChild);
  }

  window.SiloTodayLoop = {
    mount: mount, draw: draw, focus: focus, setFocus: setFocus, current: function () { return L.focus; },
    bannersMount: bannersMount, observe: observe, show: show, isMoved: isMoved, showLive: showLive, ping: ping,
    stateOf: function (key) {
      var a = L.last ? L.last.all.filter(function (x) { return x.key === key; })[0] : null;
      return a ? { kind: a.kind, label: a.label } : null;
    },
    _model: model, _digest: digest
  };
})();
