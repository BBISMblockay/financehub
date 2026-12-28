/* Small pictures of what a number is about, on the SILO canvas: a square for
 * each day of stock, a calendar leaf for each day something is due, a coin for
 * each dollar an ad dollar brings back, a box for each order past its date.
 *
 * Each takes plain values and returns a node, or null when the values cannot
 * be drawn that way, so the caller keeps its words. They know no company and
 * no topic. Colours are classes (canvas-design.css), so dark mode follows.
 *
 *   SiloCanvasPictures.days({ today, out_on, lands_on, on_hand, lands_label }, { image, mini, short })
 *     .leaves([{ day, amount }])  .coins(was, now, { words })  .late([{ label, days, note }], { labels })
 *     .columns([{ label, value, text, tone }])  .square(day, today)  .of(source, { image, short })
 */
(function (global) {
  'use strict';
  var DAY = 864e5, NS = 'http://www.w3.org/2000/svg', MOST_CELLS = 24;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function svg(tag, attrs, kids) {
    var n = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    (kids || []).forEach(function (k) { n.append(k); });
    return n;
  }
  function list(v) { return Array.isArray(v) ? v.filter(Boolean) : []; }
  /** A stored day is that calendar day wherever the reader is. */
  function dayOf(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
    var d = m ? new Date(+m[1], +m[2] - 1, +m[3], 12) : null;
    return d && !isNaN(d) ? d : null;
  }
  function apart(a, b) { return Math.round((b - a) / DAY); }
  function short(d) { return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); }
  function count(n, one) { return n.toLocaleString('en-US') + ' ' + one + (n === 1 ? '' : 's'); }
  function dollars(n) {
    var a = Math.abs(n);
    if (a >= 999500) return '$' + (Math.round(n / 1e5) / 10) + 'M';
    if (a >= 1000) return '$' + (a >= 99950 ? Math.round(n / 1e3) : Math.round(n / 100) / 10) + 'k';
    return '$' + Math.round(n);
  }
  /** What a picture shows, for someone who cannot see it. */
  function said(node, words) { node.setAttribute('role', 'img'); node.setAttribute('aria-label', words); return node; }
  function box(cls) {
    return svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', class: cls }, [
      svg('path', { d: 'M10 1.500l7.500 4v9L10 18.500l-7.500-4v-9z' }), svg('path', { d: 'M2.500 5.500l7.500 4 7.500-4M10 9.500v9', class: 'cp-seam' })]);
  }

  /** One square a day: the product while it lasts, empty while there is none,
   *  a solid box on the day the next order lands. Past 24 days a square is
   *  several days; the words above always carry the real numbers. */
  function days(p, o) {
    o = o || {};
    var start = dayOf(p && p.today), out = dayOf(p && p.out_on), lands = dayOf(p && p.lands_on);
    if (!start || !out) return null;
    var left = Math.max(0, apart(start, out)), till = lands ? Math.max(0, apart(start, lands)) : null;
    var gap = till === null ? null : Math.max(0, till - left);
    var have = till === null ? left : Math.min(left, till), none = gap === null ? Math.max(5, Math.min(12, have)) : gap;
    var per = Math.max(1, Math.ceil((have + none) / MOST_CELLS));
    var a = have ? Math.max(1, Math.round(have / per)) : 0, b = none ? Math.max(1, Math.round(none / per)) : 0;
    var cells = a + b + (lands ? 1 : 0);
    var root = el('div', 'cp-days' + (o.mini ? ' cp-days--mini' : '')), strip = el('div', 'cp-days-strip');
    strip.style.gridTemplateColumns = 'repeat(' + cells + ', minmax(0, 1fr))'; strip.style.maxWidth = cells * 48 + 'px'; root.style.maxWidth = Math.max(420, cells * 48) + 'px';
    for (var i = 0; i < cells; i++) {
      var c = el('i', i < a ? 'cp-day' : i < a + b ? 'cp-day cp-day--none' : 'cp-day cp-day--lands');
      if (i < a && o.image) {
        var im = el('img'); im.src = o.image; im.alt = ''; im.referrerPolicy = 'no-referrer';
        im.addEventListener('error', function () { this.remove(); });
        c.append(im);
      }
      if (i >= a + b) c.append(box('cp-box'));
      strip.append(c);
    }
    var held = p.on_hand === undefined || p.on_hand === null ? '' : Number(p.on_hand).toLocaleString('en-US') + ' left';
    var lasts = have ? (held ? held + ', ' : '') + count(left, 'day') : 'Out now';
    var empty = gap === null ? 'then none to sell' : gap ? count(gap, 'day') + (o.short ? ' empty' : ' with none to sell') : '';
    var next = lands ? (p.lands_label ? p.lands_label + ', ' : 'Lands ') + short(lands) : 'No arrival date';
    said(root, [lasts, empty, lands ? 'next order ' + next : 'no arrival date'].filter(Boolean).join('; '));
    if (o.mini) { root.append(strip); return root; }
    // The words stand over the squares they are about; where one run is too
    // short to hold its own, they share the line instead.
    var line = function (cls, first, second, third) {
      var row = el('div', 'cp-days-words ' + cls), tight = a / cells < 0.3 || b / cells < 0.3;
      var one = el('span', 'cp-have', first), two = el('span', cls === 'cp-days-top' ? 'cp-none' : '', second);
      if (!tight && second) one.style.flex = '0 0 ' + (a / cells * 100) + '%';
      row.append(one);
      if (second) row.append(two);
      if (third) row.append(el('span', 'cp-lands', third));
      return row;
    };
    root.append(line('cp-days-top', lasts, empty, ''), strip, line('cp-days-foot', have ? 'Today' : 'Now', have && empty ? short(out) : '', next));
    return root;
  }

  /** A leaf for each day something falls due; the soonest is solid. */
  function leaves(items, o) {
    var by = {};
    list(items).forEach(function (x) { var d = dayOf(x.day), n = Number(x.amount); if (d && n > 0) { var k = +d; by[k] = (by[k] || 0) + n; } });
    var got = Object.keys(by).map(Number).sort(function (a, b) { return a - b; }).slice(0, 3);
    if (!got.length) return null;
    var root = el('div', 'cp-leaves');
    got.forEach(function (k, i) {
      var d = new Date(k), leaf = el('span', 'cp-leaf' + (i ? '' : ' cp-leaf--first'));
      leaf.append(el('small', null, d.toLocaleDateString('en-US', { month: 'short' })), el('b', null, d.getDate()));
      if (!(o && o.short)) leaf.append(el('em', null, dollars(by[k])));
      root.append(leaf);
    });
    return said(root, 'Due ' + got.map(function (k) { return short(new Date(k)) + ' ' + dollars(by[k]); }).join(', '));
  }

  /** One leaf as a mark beside a line: solid when it is due, dashed when no
   *  date is known. */
  function square(day, today) {
    var d = dayOf(day), now = dayOf(today) || new Date();
    var due = d && apart(now, d), n = el('span', 'cp-square', d ? d.getDate() : '?');
    n.classList.add(!d ? 'cp-square--none' : due < 0 ? 'cp-square--past' : due <= 1 ? 'cp-square--due' : 'cp-square--later');
    return said(n, d ? short(d) : 'No date');
  }

  /** What one dollar brought back, before and now, in coins. */
  var coinSeq = 0;
  function coins(was, now, o) {
    o = o || {};
    if (!(was > 0) || !(now >= 0) || Math.max(was, now) > 6) return null;
    var r = 11, step = 2 * r + 4, full = Math.max(1, Math.ceil(Math.max(was, now))), W = full * step, id = 'cp-coin-' + (coinSeq += 1);
    var pic = svg('svg', { viewBox: '-1 -1 ' + (W + 2) + ' ' + (4 * r + 10), 'aria-hidden': 'true', class: 'cp-coins' });
    [['was', was, 0], ['now', now, 2 * r + 8]].forEach(function (x) {
      for (var i = 0; i < full; i++) {
        var part = Math.max(0, Math.min(1, x[1] - i)), cx = i * step + r, cy = x[2] + r;
        if (x[0] === 'now' && part < 1 && was - i > part) pic.append(svg('circle', { cx: cx, cy: cy, r: r - 0.7, class: 'cp-coin--gone' }));
        if (part < 0.02) continue;
        var coin = svg('circle', { cx: cx, cy: cy, r: r, class: 'cp-coin--' + x[0] });
        if (part < 0.98) {
          var clip = svg('clipPath', { id: id + x[0] + i }, [svg('rect', { x: cx - r, y: cy - r, width: 2 * r * part, height: 2 * r })]);
          coin.setAttribute('clip-path', 'url(#' + id + x[0] + i + ')');
          pic.append(clip);
        }
        pic.append(coin);
        if (part >= 0.98) { var t = svg('text', { x: cx, y: cy + 4.2, class: 'cp-coin-mark cp-coin-mark--' + x[0] }); t.textContent = '$'; pic.append(t); }
      }
    });
    var money = function (n) { return '$' + n.toFixed(2); };
    var root = el('div', 'cp-coins-box');
    root.append(pic);
    if (o.words !== false) { var w = el('span', 'cp-coins-words'); w.append(el('span', null, money(was) + ' was'), el('b', null, money(now) + ' now')); root.append(w); }
    return said(root, 'Each dollar brings back ' + money(now) + ', it was ' + money(was));
  }

  /** Orders that crossed their date, each a box as far past the line as it is late. */
  function late(rows, o) {
    rows = list(rows).filter(function (r) { return Number(r.days) > 0; }).slice(0, (o && o.most) || 3);
    if (!rows.length) return null;
    var max = Math.max.apply(null, rows.map(function (r) { return Number(r.days); }));
    var root = el('div', 'cp-late');
    rows.forEach(function (r) { root.append(track(Number(r.days), max)); });
    return said(root, rows.map(function (r) { return r.label + ' ' + count(Number(r.days), 'day') + ' late'; }).join(', '));
  }
  function track(n, max) {
    var t = el('span', 'cp-track'), run = el('i');
    run.style.width = 'calc((100% - 16px) * ' + Math.max(0.03, n / (max || 1)).toFixed(3) + ')';
    t.append(run, box('cp-box cp-box--late'));
    return t;
  }

  /** A few values side by side; one that should be there and is not stays an outline. */
  function columns(rows) {
    rows = list(rows).filter(function (r) { return isFinite(Number(r.value)); }).slice(0, 8);
    if (rows.length < 2) return null;
    var max = Math.max.apply(null, rows.map(function (r) { return Math.abs(Number(r.value)); }));
    if (!(max > 0)) return null;
    var root = el('div', 'cp-cols');
    rows.forEach(function (r) {
      var v = Math.abs(Number(r.value)), c = el('span'), bar = el('i', v ? (r.tone === 'neg' ? 'cp-bad' : null) : 'cp-gone');
      bar.style.height = (v ? Math.max(8, v / max * 100) : 100) + '%';
      c.append(bar); root.append(c);
    });
    return said(root, rows.map(function (r) { return r.label + ' ' + (r.text === undefined ? r.value : r.text); }).join(', '));
  }

  function amount(v) { var m = /^\s*[−-]?\$\s?([\d,]+(?:\.\d+)?)\s*$/.exec(String(v === undefined || v === null ? '' : v)); return m ? Number(m[1].replace(/,/g, '')) : null; }
  function daysLate(v) { var m = /^\s*([\d,]+)\s+days?\s+(?:late|past|over)/i.exec(String(v || '')); return m ? Number(m[1].replace(/,/g, '')) : null; }

  /** The small picture of a finding, read from what its check already carries. */
  function of(src, o) {
    o = o || {};
    var p = (src && src.picture) || null, rows = list(p && p.rows);
    if (p && p.kind === 'runway') return days(p, { mini: true });
    if (p && p.kind === 'bars') {
      if (/\bper \$1\b/i.test(p.title || '') && rows.length === 2) {
        var pair = coins(amount(rows[0].text), amount(rows[1].text), { words: !o.short });
        if (pair) return pair;
      }
      return columns(rows);
    }
    if (p && p.kind === 'list') {
      var over = rows.map(function (r) { return { label: r.label, days: daysLate(r.value) }; });
      if (over.length && over.every(function (r) { return r.days > 0; })) return late(over);
      var paid = rows.map(function (r) { return { label: r.label, value: amount(r.value), text: r.value, tone: r.tone }; });
      // Two amounts with no names under them say less than the line beside them.
      return paid.length > 2 && paid.every(function (r) { return r.value !== null; }) ? columns(paid) : null;
    }
    var dated = list(src && src.rows);
    if (!p && dated.length && dated.every(function (r) { return dayOf(r.day); })) return leaves(dated, o);
    return null;
  }

  global.SiloCanvasPictures = Object.freeze({ days: days, leaves: leaves, square: square, coins: coins, late: late, track: track, columns: columns, of: of,
    dayOf: dayOf, short: short, dollars: dollars });
})(typeof window !== 'undefined' ? window : globalThis);
