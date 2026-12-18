/* /v2/today.html — the activity banners.
 *
 * Blake, 2026-12-13: "Morphing by importance. Activity banners sliding in out".
 *
 * BANNERS say what changed since the last read: a story whose `watch` value
 * moved, one that appeared, one that went quiet, and (showLive) what SILO
 * just wrote. The first read compares with the last visit through a DIGEST in
 * localStorage -- never the values, which would leave a balance readable by
 * the next person at a shared machine.
 *
 * The business loop this file used to draw is today-ring.js now (the cycle,
 * 2026-12-14). Pure presentation: it reads nothing itself.
 */
(function () {
  'use strict';

  var SEEN_KEY = 'silo.today.canvas.seen.v1';
  var FRESH_MS = 12 * 3600 * 1000;   // seen within this long: still today's news
  var BANNER_MS = 9000;
  var BANNER_MAX = 3;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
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

  var B = { host: null, prev: null, start: undefined, company: '', moved: {}, onReveal: null, live: {} };

  function bannersMount(host, company, onReveal) {
    B.host = host;
    B.live = {};
    B.onReveal = typeof onReveal === 'function' ? onReveal : null;
    B.company = String(company || '');
    host.className = 'tc-banners';
    host.setAttribute('aria-live', 'polite');
  }

  /* Per check: d = digest of its `watch` value, t = when this person first
   * saw that value, l = days it has led Today with that value, ld = the last
   * such day. A bare string is the older form: a value seen long ago. */
  function rec(v) {
    if (typeof v === 'string') return { d: v, t: 0, l: 0, ld: '' };
    if (!v || typeof v !== 'object' || typeof v.d !== 'string') return null;
    return { d: v.d, t: Number(v.t) || 0, l: Math.max(0, Number(v.l) || 0), ld: typeof v.ld === 'string' ? v.ld : '' };
  }
  function readSeen() {
    try {
      var all = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}');
      var mine = all && typeof all === 'object' && all[B.company] && typeof all[B.company] === 'object' ? all[B.company] : null;
      if (!mine) return null;
      var out = {};
      Object.keys(mine).forEach(function (k) { var r = rec(mine[k]); if (r) out[k] = r; });
      return out;
    } catch (e) { return null; }
  }
  function today() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function visitStart() {
    if (B.start === undefined) { if (!B.company) return null; B.start = readSeen(); }
    return B.start;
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
    var before = firstRead ? visitStart() : B.prev;
    var events = [];
    if (before) {
      stories.forEach(function (s) {
        var k = s.check.check_key;
        if (!(k in before)) events.push({ kind: 'new', s: s });
        else if (before[k].d !== now[k]) events.push({ kind: 'moved', s: s });
      });
      Object.keys(before).forEach(function (k) {
        if (k in now || failedKeys[k]) return;
        events.push({ kind: 'gone', key: k });
      });
    }
    events.forEach(function (e) { if (e.s && e.kind !== 'gone') B.moved[e.s.check.check_key] = true; });
    // Keep the last answer of a check that failed this time, so it is not
    // reported as new when it answers again.
    var keep = {}, at = Date.now();
    Object.keys(now).forEach(function (k) {
      var b = before && before[k];
      keep[k] = b && b.d === now[k] ? b : { d: now[k], t: at, l: 0, ld: '' };
    });
    if (before) Object.keys(failedKeys).forEach(function (k) { if (k in before) keep[k] = before[k]; });
    B.prev = keep;
    writeSeen(keep);
    return { events: events, sinceLastVisit: firstRead };
  }

  function isMoved(checkKey) { return !!B.moved[checkKey]; }

  /* Whether the banner for this key is still on screen. A run's total is only
   * carried forward while the card saying it is there to be ticked: once it
   * has gone, or the person has dismissed it, the next batch starts over
   * rather than re-announcing rows they have already seen or sent away. */
  function hasLive(key) {
    var h = key ? B.live[key] : null;
    return !!h && h.node.parentNode === B.host;
  }

  /* How new a story is to this person, against what they had seen when this
   * visit began: new 1.0, moved 0.8, seen within 12 hours 0.8, seen before
   * and unchanged 0.3 -- halved for every earlier day it led Today with that
   * same value, so an unchanged story hands the lead on. */
  function novelty(checkKey, watch) {
    var start = visitStart();
    var r = start && start[checkKey];
    if (!r) return 1;
    if (r.d !== digest(watch)) return 0.8;
    if (Date.now() - r.t < FRESH_MS) return 0.8;
    var cur = (B.prev && B.prev[checkKey]) || r;
    var led = Math.max(0, cur.l - (cur.ld === today() ? 1 : 0));
    return 0.3 * Math.pow(0.5, led);
  }
  /* When this person first saw this story's present value, if it was before
   * this visit and has not changed since; otherwise null. */
  function unchangedSince(checkKey, watch) {
    var start = visitStart();
    var r = start && start[checkKey];
    if (!r || !r.t || r.d !== digest(watch) || Date.now() - r.t < FRESH_MS) return null;
    return new Date(r.t);
  }
  /* The story Today led with on this visit: counted once a day. */
  function markLead(checkKey) {
    var r = B.prev && B.prev[checkKey];
    if (!r || r.ld === today()) return;
    r.l = (r.l || 0) + 1;
    r.ld = today();
    writeSeen(B.prev);
  }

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

  /* Something just happened in SILO: the area it touched, what happened.
   * A sync writes in batches, so the same thing lands again seconds later --
   * with a `key` (the table and writer it came from) that lands in the banner
   * ALREADY on screen, whose figure ticks up and whose life starts over,
   * instead of a second card saying almost the same. */
  function showLive(e) {
    if (!B.host) return;
    var cur = e.key ? B.live[e.key] : null;
    if (cur && cur.node.parentNode !== B.host) { forget(cur.node); cur = null; }
    if (cur && cur.update(e)) return;
    banner({ kind: 'live', key: e.key, title: e.title, text: e.text, go: e.go }, false, null);
  }

  function banner(e, since, titleOf) {
    var b = el('div', 'tc-banner tc-banner--' + e.kind);
    var handle = null, tNode = null, hNode = null, goFn = e.go || null;
    var tag = e.kind === 'moved' ? 'Moved' : e.kind === 'new' ? 'New' : e.kind === 'gone' ? 'Quiet now' : e.kind === 'live' ? 'Just now' : 'And';
    var top = el('div', 'tc-banner-top');
    top.appendChild(el('span', 'tc-banner-tag bcn-mono', tag + (since && e.kind !== 'more' ? ' since you last looked' : '')));
    var x = el('button', 'tc-banner-x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Dismiss');
    top.appendChild(x);
    b.appendChild(top);
    if (e.kind === 'live') {
      tNode = el('div', 'tc-banner-t', e.title);
      hNode = el('div', 'tc-banner-h', e.text);
      b.appendChild(tNode);
      b.appendChild(hNode);
      if (goFn) b.classList.add('tc-banner--go');
      b.addEventListener('click', function (ev) { if (ev.target !== x && goFn) { goFn(); out(); } });
    } else if (e.kind === 'more') {
      b.appendChild(el('div', 'tc-banner-h', e.n + ' more ' + (e.n === 1 ? 'story' : 'stories') + ' changed'));
    } else if (e.kind === 'gone') {
      b.appendChild(el('div', 'tc-banner-t', titleOf(e.key) || 'A check'));
      b.appendChild(el('div', 'tc-banner-h', 'Has nothing to raise on this read.'));
    } else {
      b.appendChild(el('div', 'tc-banner-t', e.s.check.title));
      b.appendChild(el('div', 'tc-banner-h', e.s.rows[0].headline));
      b.classList.add('tc-banner--go');
      b.addEventListener('click', function (ev) { if (ev.target !== x) { if (B.onReveal) B.onReveal(e.s.check.check_key); out(); } });
    }
    var gone = false;
    function out() {
      if (gone) return;
      gone = true;
      forget(b);
      b.classList.remove('tc-banner--tick');
      b.classList.add('tc-banner--out');
      setTimeout(function () { if (b.parentNode) b.parentNode.removeChild(b); }, 400);
    }
    x.addEventListener('click', out);
    var timer = setTimeout(out, BANNER_MS), held = false;
    b.addEventListener('mouseenter', function () { held = true; clearTimeout(timer); });
    b.addEventListener('mouseleave', function () { held = false; timer = setTimeout(out, BANNER_MS / 2); });
    handle = {
      node: b,
      // Says what it is saying now and lives its full life again. False once
      // it is on its way out, so the caller raises a fresh one.
      update: function (ev) {
        if (gone) return false;
        if (tNode && ev.title) tNode.textContent = String(ev.title);
        if (hNode) hNode.textContent = String(ev.text);
        goFn = ev.go || null;
        b.classList[goFn ? 'add' : 'remove']('tc-banner--go');
        b.classList.remove('tc-banner--tick');
        void b.offsetWidth;
        b.classList.add('tc-banner--tick');
        // Someone reading it keeps it: a batch landing never pulls it away.
        clearTimeout(timer);
        if (!held) timer = setTimeout(out, BANNER_MS);
        return true;
      }
    };
    if (e.kind === 'live' && e.key) {
      b.__liveKey = e.key;
      B.live[e.key] = handle;
    }
    B.host.appendChild(b);
    while (B.host.children.length > BANNER_MAX + 1) forget(B.host.removeChild(B.host.firstChild));
    return handle;
  }

  // A banner that has left is no longer the one a repeat should land in.
  function forget(node) {
    var k = node && node.__liveKey;
    if (k && B.live[k] && B.live[k].node === node) delete B.live[k];
    return node;
  }

  window.SiloTodayLoop = {
    bannersMount: bannersMount, observe: observe, show: show, isMoved: isMoved, showLive: showLive, hasLive: hasLive,
    novelty: novelty, unchangedSince: unchangedSince, markLead: markLead,
    _digest: digest
  };
})();
