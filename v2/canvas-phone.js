/* The canvas on a phone: keeps the phone layout when the phone is turned, keeps
 * Ask above the keyboard, and reads a tracker's rows as cards. It draws nothing
 * of its own from the database: every press here presses the control that is
 * already on the page. Off unless the workspace's `canvas_phone` switch is on;
 * its looks are canvas-phone.css, all under html.silo-phone. */
(function () {
  'use strict';
  var html = document.documentElement;
  var WIDTH = 760;                 // where the phone layout begins, in every stylesheet
  var started = false, turned = false, typing = false, root = null, watch = null, heard = [];
  var tallest = {};                // page width -> its height with no keyboard
  var rules = [];                  // media rules answered as though the page were 760 wide
  var moreUi = null;

  function el(tag, cls, words) { var n = document.createElement(tag); if (cls) n.className = cls; if (words != null) n.textContent = words; return n; }
  function mq(q) { return !!window.matchMedia && window.matchMedia(q).matches; }
  function narrow() { return mq('(max-width: ' + WIDTH + 'px)'); }
  function is() { return started && (turned || narrow()); }
  function app() { return document.getElementById('silo-app'); }
  function scroller() { return document.querySelector('#silo-app > .silo-main'); }
  function seen(n) { return !!n && n.isConnected && n.getClientRects().length > 0; }
  function field(n) { return !!n && n.matches && n.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, select, [contenteditable=true]'); }

  /* ------------------------------------------------------------ turning */
  /** A width condition, answered for a page 760 wide. */
  function asNarrow(text) {
    return text.replace(/\(\s*(max|min)-width\s*:\s*([\d.]+)(px|em|rem)\s*\)/g, function (_, side, n, unit) {
      var at = Number(n) * (unit === 'px' ? 1 : 16), yes = side === 'max' ? WIDTH <= at : WIDTH >= at;
      return yes ? '(min-width: 0px)' : '(max-width: 0px)';
    });
  }
  function eachMedia(list, fn) {
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.media && r.cssRules) fn(r);
      var inner = r.cssRules || (r.styleSheet && sheetRules(r.styleSheet));
      if (inner) eachMedia(inner, fn);
    }
  }
  function sheetRules(s) { try { return s.cssRules; } catch (e) { return null; /* another site's stylesheet */ } }
  function restyle() {
    if (!turned) { rules.splice(0).forEach(function (r) { r.rule.media.mediaText = r.was; }); return; }
    for (var i = 0; i < document.styleSheets.length; i++) {
      var list = sheetRules(document.styleSheets[i]);
      if (list) eachMedia(list, function (r) {
        var was = r.media.mediaText, now = asNarrow(was);
        if (now !== was) { rules.push({ rule: r, was: was }); r.media.mediaText = now; }
      });
    }
  }
  function layout() {
    if (!started) return;
    // A keyboard makes some pages short: that is not a turn, so the height that counts is the tallest seen this wide.
    var w = window.innerWidth;
    tallest[w] = Math.max(tallest[w] || 0, window.innerHeight);
    var now = !narrow() && mq('(pointer: coarse)') && tallest[w] < 700;
    var was = is.was;
    if (now !== turned) { turned = now; restyle(); }
    is.was = is();
    html.classList.toggle('silo-phone', is());
    html.classList.toggle('silo-phone-turned', turned);
    keyboard();
    if (was !== is.was) { heard.slice().forEach(function (fn) { fn({ matches: is.was }); }); if (!is.was) undo(); }
    sync();
  }

  /* ----------------------------------------------------------- keyboard */
  function keyboard() {
    var v = window.visualViewport, a = app(), w = window.innerWidth;
    if (!v || !a) return;
    var tall = v.height * v.scale, at = document.activeElement;
    tallest[w] = Math.max(tallest[w] || 0, window.innerHeight);
    var up = is() && Math.abs(v.scale - 1) < 0.05 && field(at) && a.contains(at) && tallest[w] - tall > 120;
    html.classList.toggle('silo-phone-ask', up && !!at.closest('.tc-bottom'));
    if (up) {
      a.style.position = 'fixed'; a.style.left = '0'; a.style.right = '0';
      a.style.top = v.offsetTop + 'px'; a.style.height = v.height + 'px'; a.style.minHeight = '0';
    } else if (typing) ['position', 'left', 'right', 'top', 'height', 'min-height'].forEach(function (k) { a.style.removeProperty(k); });
    var opens = up && !typing;
    typing = up;
    html.classList.toggle('silo-phone-typing', up);
    if (opens && !at.closest('.tc-bottom')) at.scrollIntoView({ block: 'center' });
  }

  /* ------------------------------------------------- what is on screen */
  function tracker() { var b = root && root.querySelector('.sb-build'); return seen(b) ? b : null; }
  function rowOf(b, key) { return [].find.call(b.querySelectorAll('[data-build-grid] tr[data-row]'), function (tr) { return tr.dataset.row === key; }) || null; }
  function press(n) { if (n) n.click(); }
  function top() { var m = scroller(); if (m) m.scrollTop = 0; }

  function openRow(b, key, asked) {
    var m = scroller();
    if (!('phoneRow' in b.dataset)) b.phoneAt = m ? m.scrollTop : 0;
    b.dataset.phoneRow = key; b.phoneSide = false;
    var tr = rowOf(b, key);
    // What the table itself opens a row for comes with it: its message, its checks.
    if (asked && tr && !b.querySelector('.sb-side')) tr.click();
    sync(); top();
    var x = root.querySelector('.tc-phone-back'); if (asked && x) x.focus({ preventScroll: true });
  }
  function closeRow(b) {
    var key = b.dataset.phoneRow, m = scroller();
    delete b.dataset.phoneRow; b.phoneSide = false;
    // A record opened under its row closes by its own press, or its row would open again, and before
    // the side panel's, which draws the table afresh.
    press(b.querySelector('tr:has(+ tr.tc-row-work) .tc-row-open[aria-expanded="true"]'));
    press(b.querySelector('[data-side-close]'));
    sync();
    if (m) m.scrollTop = b.phoneAt || 0;
    var tr = key && rowOf(b, key), x = tr && tr.querySelector('.tc-phone-open'); if (x) x.focus({ preventScroll: true });
  }
  function review() { var r = root.querySelector('.sf .sf-review'); return seen(r) ? r : null; }

  /** What the header says, and what its arrow goes back to. */
  function place() {
    var b = tracker();
    if (b && 'phoneRow' in b.dataset) return { title: b.dataset.phoneRowName || 'Row', back: function () { closeRow(b); } };
    if (b && b.dataset.phonePanel === 'columns') return { title: 'Columns', back: function () { delete b.dataset.phonePanel; sync(); } };
    var native = [].filter.call(root.querySelectorAll('.tc-field :is(.tc-back, .tc-beacon-story-back), .tc-board-nav .tc-back'), function (x) { return x.isConnected && !x.closest('[hidden]'); });
    // An earlier answer keeps its own press: the arrow is the way out of what is open.
    var ways = native.filter(function (x) { return !x.hasAttribute('data-ask-prior'); }), from = ways[ways.length - 1];
    native.forEach(function (x) { x.classList.toggle('is-phone-from', x === from && !root.classList.contains('tc-beacon-at-home')); });
    var r = !b && review(); if (r && !r.querySelector('[data-review-back]')) r = null;
    var said = r && r.querySelector('.tc-review-title, h2, h3');
    if (r) return { title: said ? said.textContent : 'Review', back: function () { press(r.querySelector('[data-review-back]')); } };
    if (!from || root.classList.contains('tc-beacon-at-home')) return null;
    var n = root.querySelector('.sb-title') || root.querySelector('.tc-board #headerName') || root.querySelector('.tc-field [data-asked]');
    return { title: n ? n.dataset.asked || n.textContent : (root.querySelector('.tc-field .tc-ctx span') || root.querySelector('.tc-field h2') || from).textContent.replace(/^←\s*/, ''), back: function () { from.click(); } };
  }
  function header() {
    var who = root.querySelector('.tc-bar-top .tc-header-identity'); if (!who) return;
    var x = who.querySelector('.tc-phone-back'), t = who.querySelector('.tc-phone-title'), at = is() && place();
    if (!at) { if (x) { x.remove(); t.remove(); } root.classList.remove('tc-phone-in'); return; }
    if (!x) {
      x = el('button', 'tc-phone-back'); x.type = 'button'; x.setAttribute('aria-label', 'Back');
      x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
      x.addEventListener('click', function () { var p = place(); if (p) p.back(); });
      t = el('div', 'tc-phone-title'); t.setAttribute('role', 'heading'); t.setAttribute('aria-level', '2');
      who.prepend(x, t);
    }
    if (t.textContent !== at.title) { t.textContent = at.title; t.title = at.title; }
    root.classList.add('tc-phone-in');
  }

  /* ------------------------------------------------------ tracker cards */
  function valueOf(td) {
    var f = td.querySelector('input:not([type=checkbox]), textarea, select');
    return (f ? (f.tagName === 'SELECT' ? (f.selectedOptions[0] || {}).textContent : f.value) : td.textContent || '').trim();
  }
  function put(n, k, v) { if (v == null) { if (k in n.dataset) delete n.dataset[k]; } else if (n.dataset[k] !== v) n.dataset[k] = v; }
  function cards(b) {
    var grid = b.querySelector('[data-build-grid]'), table = grid && grid.querySelector('table.sb-table'); if (!table) return;
    // The tick that asks about a row is put in after the table is drawn: it is no column.
    var own = function (tr) { return [].filter.call(tr.cells, function (c) { return !c.classList.contains('tc-askrow'); }); };
    var heads = own(table.tHead.rows[0]);
    var cols = heads.map(function (th, i) { return { i: i, name: th.dataset.col || '', type: th.dataset.type || '', on: 'col' in th.dataset }; });
    var real = cols.filter(function (c) { return c.on; });
    var first = function (types, not) { return real.find(function (c) { return types.indexOf(c.type) >= 0 && not.indexOf(c) < 0; }); };
    var name = real[0], date = first(['date'], [name]), sum = first(['money'], [name]) || first(['number', 'percent'], [name]), state = first(['choice'], [name]), sub = first(['text', 'link'], [name]);
    var used = [name, date, sum, state, sub], key = b.dataset.phoneRow, there = false;
    [].forEach.call(table.tBodies[0].rows, function (tr) {
      if (!('row' in tr.dataset)) return;
      var on = tr.dataset.row === key, words = null, cells = own(tr); there = there || on;
      tr.classList.toggle('is-phone-open', on);
      cols.forEach(function (c) {
        var td = cells[c.i]; if (!td) return;
        if (!c.on) { td.inert = false; return; }
        var part = c === name ? 'name' : c === sum ? 'sum' : c === sub ? 'sub' : c === date ? 'date' : c === state ? 'state' : null;
        var typed = !!td.querySelector('input:not([type=checkbox]), textarea, select'), said = typed || !part ? valueOf(td) : '';
        // The first written thing no other part of the card says.
        if (!part && !words && c.type === 'text' && said && said !== '—' && used.indexOf(c) < 0) { words = said; part = 'words'; }
        put(td, 'phLabel', c.name); put(td, 'phPart', part || 'rest');
        put(td, 'phSays', typed ? (part === 'words' ? '“' + said + '”' : said) : null);
        put(td, 'phTyped', td.querySelector('input, textarea, select') ? '1' : null);
        if (c !== name) td.inert = !on;
        else { td.inert = false; [].forEach.call(td.children, function (n) { if (!n.classList.contains('tc-phone-open')) n.inert = !on; }); }
      });
      if (!name || !cells[name.i]) return;
      var x = tr.querySelector('.tc-phone-open'), called = valueOf(cells[name.i]).replace(/^—$/, '') || 'New row';
      if (!x) {
        x = el('button', 'tc-phone-open'); x.type = 'button';
        x.addEventListener('click', function (e) { e.stopPropagation(); openRow(b, tr.dataset.row, true); });
      }
      // A record's own press is put around what the cell holds: this one stays beside it.
      if (x.parentNode !== cells[name.i]) { x.inert = false; cells[name.i].append(x); }
      if (x.getAttribute('aria-label') !== 'Open ' + called) x.setAttribute('aria-label', 'Open ' + called);
      if (on) put(b, 'phoneRowName', called);
    });
    // The row went, or was never here.
    if (key != null && !there) { delete b.dataset.phoneRow; b.phoneSide = false; }
  }
  function followTable(b) {
    // A row opened by anything else on the page (a notice, a brief, a card) is this row's page too.
    var side = b.querySelector('.sb-side'), work = b.querySelector('tr.tc-row-work'), key = b.dataset.phoneRow;
    var over = work && work.previousElementSibling && work.previousElementSibling.dataset.row;
    if (side && side.dataset.rowSide !== key && side !== b.phoneSaw) { b.phoneSaw = side; openRow(b, side.dataset.rowSide); return; }
    if (side) { b.phoneSaw = side; b.phoneSide = true; } else if (b.phoneSide) { b.phoneSide = false; delete b.dataset.phoneRow; }
    if (over && over !== b.dataset.phoneRow && work !== b.phoneWork) { b.phoneWork = work; openRow(b, over); }
    if (!work) b.phoneWork = null;
  }

  /* --------------------------------------------------- More, and folds */
  function sheetOf(title, make, opener) {
    if (!moreUi || moreUi.el.getAttribute('aria-label') !== title) { if (moreUi) moreUi.el.remove(); moreUi = window.SiloFindings.sheet(title); }
    moreUi.body.replaceChildren.apply(moreUi.body, make());
    moreUi.open(root, function () { return opener.isConnected ? opener : root.querySelector('.tc-phone-more'); });
  }
  function line(words, fn) { return window.SiloFindings.sheetRow(words, '', fn); }
  function moreButton(fn) { var x = el('button', 'bcn-btn tc-phone-more', 'More'); x.type = 'button'; x.setAttribute('aria-haspopup', 'dialog'); x.addEventListener('click', function () { fn(x); }); return x; }
  function show(b, what) { b.dataset.phonePanel = what; sync(); }
  function moreOfTracker(b) {
    var out = [], q = function (s) { return b.querySelector(s); };
    if (q('[data-row-add]')) out.push(line('Add a row', function () {
      var had = [].map.call(b.querySelectorAll('tr[data-row]'), function (r) { return r.dataset.row; });
      press(q('[data-row-add]'));
      var made = [].find.call(b.querySelectorAll('tr[data-row]'), function (r) { return had.indexOf(r.dataset.row) < 0; });
      if (made) openRow(b, made.dataset.row, true);
    }));
    if (q('[data-build-grid] thead [data-col-sort]')) out.push(line('Columns', function () { show(b, 'columns'); top(); }));
    if (q('[data-col-add]')) out.push(line('Add a column', function () { press(q('[data-col-add]')); top(); }));
    if (q('form[data-build-revise]')) out.push(line((q('form[data-build-revise] input') || {}).placeholder || 'Change this build', function () { show(b, 'change'); var i = q('form[data-build-revise] input'); if (i) i.focus(); }));
    if (q('[data-build-title][tabindex]')) out.push(line('Rename', function () { press(q('[data-build-title]')); }));
    if (q('.ci-when')) out.push(line('Tell me when', function () { show(b, 'when'); var s = q('.ci-when select'); if (s) s.focus(); }));
    [].forEach.call(b.querySelectorAll('.sb-actions button'), function (x) {
      if (x.matches('[data-build-save], [data-build-run], [data-build-more], .tc-phone-more') || x.closest('.sb-actions > .sb-once')) return;
      // What is asked twice is asked where it always was: in the tracker's own menu.
      var asks = x.closest('.sb-once'), inMenu = x.closest('.sb-more-menu');
      out.push(line(x.textContent.trim(), function () {
        if (asks && inMenu && inMenu.hidden) press(q('[data-build-more]'));
        x.click();
      }));
    });
    return out;
  }
  function trackerHead(b) {
    var acts = b.querySelector('.sb-actions'), pills = b.querySelector('.sb-pills'), count = b.querySelector('.sb-grid-head .bcn-pill.bcn-mono');
    if (pills && count) put(pills, 'phRows', count.textContent);
    if (acts && !acts.querySelector('.tc-phone-more') && !b.classList.contains('is-arranging')) acts.append(moreButton(function (x) { sheetOf('This tracker', function () { return moreOfTracker(b); }, x); }));
  }
  function foldNotices() {
    [].forEach.call(root.querySelectorAll('.tc-onyou[data-board-needs]'), function (s) {
      var x = s.querySelector(':scope > .tc-phone-fold'), ul = s.querySelector('[data-group="needs"], [data-group="waits"], [data-group="done"]'), h = ul && ul.previousElementSibling;
      if (!x) { x = el('button', 'tc-phone-fold'); x.type = 'button'; x.append(el('span'), el('b', 'bcn-num'), el('i', null, '›')); x.lastChild.setAttribute('aria-hidden', 'true');
        x.addEventListener('click', function () { s.classList.toggle('is-phone-open'); sync(); }); s.prepend(x); }
      var n = h && h.querySelector('.bcn-num'), said = h ? h.firstChild.textContent : 'Notices', num = n ? n.textContent : '', open = String(s.classList.contains('is-phone-open'));
      if (x.children[0].textContent !== said) x.children[0].textContent = said;
      if (x.children[1].textContent !== num) x.children[1].textContent = num;
      if (x.getAttribute('aria-expanded') !== open) x.setAttribute('aria-expanded', open);
    });
  }
  /** A board's own buttons go under More, and its filters into one line. */
  function board() {
    var host = root.querySelector('.tc-board-host'), acts = host && host.querySelector('.bcn-header-actions'); if (!acts) return;
    if (!acts.querySelector('.tc-phone-more')) acts.append(moreButton(function (x) {
      sheetOf('This board', function () {
        return [].filter.call(acts.querySelectorAll('button, a'), function (n) { return n !== x && !n.closest('[hidden]') && !n.disabled; })
          .map(function (n) { return line(n.textContent.trim() || n.getAttribute('aria-label'), function () { n.click(); }); });
      }, x);
    }));
    var bar = host.querySelector('#slicerBar'); if (!bar) return;
    var line1 = bar.querySelector('.tc-phone-fold');
    if (!line1) {
      line1 = el('button', 'tc-phone-fold'); line1.type = 'button'; line1.append(el('span'), el('b'), el('i', null, '›')); line1.lastChild.setAttribute('aria-hidden', 'true');
      line1.addEventListener('click', function () {
        bar.classList.toggle('is-phone-open');
        var f = bar.querySelector('#slicerFields'); if (bar.classList.contains('is-phone-open') && f && f.hidden) press(bar.querySelector('#btnFilters'));
        sync();
      });
      bar.prepend(line1);
    }
    var said = [].map.call(bar.querySelectorAll('#slicerFields .v3-slicer-field'), function (n) {
      var s = n.querySelector('select, input'), l = n.querySelector('label, .v3-slicer-label'), v = s ? (s.tagName === 'SELECT' ? (s.selectedOptions[0] || {}).textContent : s.value) || '' : '';
      return v.trim() && ((l ? l.textContent.trim() + ' ' : '') + v.trim());
    }).filter(Boolean).join(' · ') || 'Filters', open = String(bar.classList.contains('is-phone-open'));
    if (line1.children[0].textContent !== said) line1.children[0].textContent = said;
    if (line1.getAttribute('aria-expanded') !== open) line1.setAttribute('aria-expanded', open);
  }

  /** A table wider than the screen says that there is more of it. */
  var WIDE = '.tc-beacon-answer table, .dw-body, .dw-table-wrap, .dw-matrix-wrap';
  function edge(n) { var more = n.scrollWidth - n.clientWidth - n.scrollLeft > 4 && /auto|scroll/.test(getComputedStyle(n).overflowX); put(n, 'phMore', more ? '1' : null); }
  function edges() { [].forEach.call(root.querySelectorAll(WIDE), edge); }

  /** Today's sales stay on the home, under what needs you and out of the header. */
  function pulses() {
    var p = root.querySelector('[data-pulse]'), bar = root.querySelector('.tc-bar-top'); if (!p || !bar) return;
    if (is()) { if (p.parentNode === bar) { p.phoneNext = p.nextSibling; root.insertBefore(p, root.querySelector('.tc-field').nextSibling); } }
    else if (p.parentNode === root) bar.insertBefore(p, p.phoneNext && p.phoneNext.parentNode === bar ? p.phoneNext : null);
  }

  /** Ask grows when it holds what was picked: an open review's send stays over it. */
  function feet() {
    var a = root.querySelector('.tc-bottom'), h = a && a.offsetHeight; if (!h) return;
    [].forEach.call(root.querySelectorAll('.tc-review-foot'), function (f) { if (f.style.bottom !== h + 'px') f.style.bottom = h + 'px'; });
  }

  function sync() {
    if (!started || !root || sync.busy) return;
    sync.busy = true;
    try {
      pulses();
      if (is()) {
        var b = tracker();
        if (b) { trackerHead(b); followTable(b); cards(b); }
        foldNotices(); board(); edges(); feet();
        html.classList.toggle('silo-phone-review', !!(root.querySelector('.tc-review, .tc-native-work') && field(document.activeElement) && document.activeElement.closest('.tc-review, .tc-native-work')));
      }
      header();
    } finally { sync.busy = false; if (watch) watch.takeRecords(); }
  }
  /** Back on a wide screen the page is as it was. */
  function undo() {
    if (!root) return;
    [].forEach.call(root.querySelectorAll('.tc-phone-open, .tc-phone-more, .tc-phone-fold'), function (n) { n.remove(); });
    [].forEach.call(root.querySelectorAll('[data-build-grid] [inert]'), function (n) { n.inert = false; });
    [].forEach.call(root.querySelectorAll('[data-ph-more]'), function (n) { delete n.dataset.phMore; });
    [].forEach.call(root.querySelectorAll('.tc-review-foot'), function (n) { n.style.removeProperty('bottom'); });
    if (moreUi) moreUi.close();
  }

  /** Is this page laid out for a phone? Asked and listened to like a media query. */
  function media() {
    var real = window.matchMedia ? window.matchMedia('(max-width: ' + WIDTH + 'px)') : { matches: false };
    return { get matches() { return turned ? true : real.matches; },
      addEventListener: function (_, fn) { heard.push(fn); if (real.addEventListener) real.addEventListener('change', function (e) { if (!started) fn(e); }); } };
  }

  /** `turn` is told when the page changes to or from the phone layout. */
  function start(at, turn) {
    root = at;
    if (turn && heard.indexOf(turn) < 0) heard.push(turn);
    if (started) { layout(); return; }
    started = true;
    var meta = document.querySelector('meta[name="viewport"]');
    if (meta && !/viewport-fit/.test(meta.content)) meta.content += ',viewport-fit=cover';
    window.addEventListener('resize', layout);
    document.addEventListener('focusin', function () { keyboard(); sync(); });
    document.addEventListener('focusout', function () { setTimeout(function () { layout(); }, 60); });
    document.addEventListener('scroll', function (e) { if (is() && e.target.matches && e.target.matches(WIDE)) edge(e.target); }, true);
    if (window.visualViewport) { window.visualViewport.addEventListener('resize', keyboard); window.visualViewport.addEventListener('scroll', keyboard); }
    // A stylesheet a board brings with it later is answered the same way.
    new MutationObserver(function (list) {
      list.forEach(function (m) { [].forEach.call(m.addedNodes, function (n) { if (n.tagName === 'LINK') n.addEventListener('load', function () { if (turned) restyle(); edges(); }); else if (n.tagName === 'STYLE' && turned) restyle(); }); });
    }).observe(document.head, { childList: true });
    watch = new MutationObserver(sync);
    watch.observe(root, { childList: true, subtree: true });
    layout();
  }

  window.SiloPhone = Object.freeze({ start: start, is: is, media: media });
})();
