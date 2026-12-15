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

  var B = { host: null, prev: null, company: '', moved: {}, onReveal: null };

  function bannersMount(host, company, onReveal) {
    B.host = host;
    B.onReveal = typeof onReveal === 'function' ? onReveal : null;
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
      b.addEventListener('click', function (ev) { if (ev.target !== x) { if (B.onReveal) B.onReveal(e.s.check.check_key); out(); } });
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
    bannersMount: bannersMount, observe: observe, show: show, isMoved: isMoved, showLive: showLive,
    _digest: digest
  };
})();
