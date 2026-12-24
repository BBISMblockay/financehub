/* The ring as SILO's control center on the canvas
 * (/v2/today.html?canvas=beacon). Two parts of one dialog:
 *   Business              the ring itself: what is watched, what broke
 *   My responsibilities   this person's own: working while away, what recurs,
 *                         what SILO suggests, what they told it not to bring
 * It stores nothing of its own. Every line is a row some part of SILO already
 * keeps and enforces (grants, build and review schedules, report emails,
 * routines, watch mutes) and every press goes through that row's own path.
 * Nothing starts without a press on the exact thing that will run.
 */
(function () {
  'use strict';

  var SAID_NO = 'suggest.';     // a declined suggestion, kept with the person's other "not for me" choices
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function button(label, cls, fn) {
    var b = el('button', 'bcn-btn' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }
  function plain(q) { return String(q || '').toLowerCase().replace(/[^a-z0-9% ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function hash(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(16); }

  /** Questions this person asked, in the same words, on three or more days. */
  function habits(asked, now) {
    var by = {};
    (asked || []).forEach(function (a) {
      var q = plain(a.question), at = new Date(a.created_at);
      if (isNaN(at) || q.length > 160 || q.split(' ').length < 3 || now - at > 30 * 864e5) return;
      var x = by[q] = by[q] || { words: String(a.question).trim(), days: {}, last: at };
      x.days[at.toDateString()] = true;
      if (at >= x.last) { x.last = at; x.words = String(a.question).trim(); }
    });
    return Object.keys(by).map(function (q) { return { key: SAID_NO + 'ask.' + hash(q), words: by[q].words, days: Object.keys(by[q].days).length, last: by[q].last }; })
      .filter(function (x) { return x.days >= 3 && now - x.last < 14 * 864e5; })
      .sort(function (a, b) { return b.days - a.days || b.last - a.last; }).slice(0, 3);
  }

  /** What could become this person's, from what they did. Never what they declined. */
  function suggest(o) {
    var no = {};
    (o.mutes || []).forEach(function (m) { no[m.check_key] = true; });
    var out = [];
    (o.offers || []).forEach(function (x) {
      out.push({ key: SAID_NO + 'watch.' + hash(x.offer.offer_key), kind: 'watch', offer: x.offer, title: x.offer.rule,
        why: 'You just handled one of these' });
    });
    habits(o.asked, o.now || Date.now()).forEach(function (h) {
      out.push({ key: h.key, kind: 'ask', question: h.words, title: h.words, why: 'You asked this on ' + h.days + ' days' });
    });
    return out.filter(function (x) { return !no[x.key]; });
  }

  /** h: the canvas's own dialogs and presses. Called once, when it is on. */
  function mount(h) {
    var map = h.map, lib = h.library;
    map.title.textContent = 'What SILO does';
    map.button.setAttribute('aria-label', 'What SILO watches and does');
    map.button.title = 'What SILO watches and does';
    map.dialog.classList.add('tc-control');
    if (map.help) map.help.remove();
    var tabs = el('div', 'bcn-tabs tc-control-tabs'); tabs.setAttribute('role', 'tablist');
    var business = el('section'), mine = el('section', 'tc-control-mine');
    business.append(map.modes, map.ring);
    var parts = [['business', 'Business', business], ['mine', 'My responsibilities', mine]].map(function (p) {
      p[2].id = 'tc-control-' + p[0]; p[2].setAttribute('role', 'tabpanel');
      var b = el('button', 'bcn-tab', p[1]); b.type = 'button'; b.id = p[2].id + '-tab';
      b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', p[2].id); p[2].setAttribute('aria-labelledby', b.id);
      b.addEventListener('click', function () { choose(p[0]); });
      tabs.append(b);
      return { key: p[0], tab: b, panel: p[2] };
    });
    tabs.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); e.stopPropagation();
      var on = parts.filter(function (p) { return p.tab.getAttribute('aria-selected') !== 'true'; })[0];
      choose(on.key); on.tab.focus();
    });
    function choose(key) {
      parts.forEach(function (p) {
        var on = p.key === key;
        p.tab.setAttribute('aria-selected', String(on)); p.tab.tabIndex = on ? 0 : -1;
        p.tab.classList.toggle('bcn-tab--active', on);
        p.panel.hidden = !on;
      });
      if (key === 'mine') void drawMine(); else h.drawRing();
    }
    var trouble = el('p', 'tc-control-trouble'); trouble.setAttribute('role', 'status');
    business.prepend(trouble);
    map.dialog.append(tabs, business, mine);

    // Saved work is a library of its own: reports and boards, nothing running.
    lib.title.textContent = 'Library';
    lib.button.setAttribute('aria-label', 'Library'); lib.button.title = 'Library';
    if (lib.intro) lib.intro.remove();
    lib.views.forEach(function (v) { if (v.key === 'recurring' || v.key === 'suggested') { v.button.remove(); v.panel.remove(); } });
    lib.nav.setAttribute('aria-label', 'Saved work');

    function line(o) {
      var li = el('div', 'tc-control-row'), words = el('div', null, o.title);
      if (o.note) words.append(el('small', o.bad ? 'tc-control-bad' : null, o.note));
      if (o.error) { var e = el('small', 'tc-control-bad', o.error); e.setAttribute('role', 'alert'); words.append(e); }
      var acts = el('div', 'tc-control-acts');
      (o.acts || []).forEach(function (a) { acts.append(a); });
      li.append(words, acts);
      return li;
    }
    function group(title, rows, none) {
      var s = el('section', 'tc-control-group'); s.append(el('h3', null, title));
      if (rows.length) { var box = el('div', 'tc-control-list'); rows.forEach(function (r) { box.append(r); }); s.append(box); }
      else s.append(el('p', 'tc-muted', none));
      s.dataset.group = title;
      return s;
    }
    var run = 0;
    /** One press, once, and the list read again: what it says is what is saved. */
    function press(fn) {
      return async function (ev) {
        var b = ev.currentTarget; b.disabled = true;
        try { await fn(); } catch (e) { h.say(String((e && e.message) || e), 'neg', 6000); }
        await drawMine();
      };
    }
    async function drawMine() {
      var turn = ++run;
      if (!mine.childElementCount) mine.append(el('p', 'tc-muted', 'Reading…'));
      var got = await h.recurring();
      if (turn !== run) return;
      var g = h.grant();
      map.bg.className = 'bcn-btn';
      var held = mine.contains(document.activeElement) && document.activeElement.textContent;
      var bg = map.bg;
      var part = g && !h.checking();
      var out = [group('While you are away', [line({ title: part ? 'SILO is not checking the business' : g ? 'SILO is working' : 'SILO is not working',
        note: g ? (part ? 'Orders and tasks only, until ' : 'Until ') + h.day(g.expires_at) + ' · sees only what you can see' : 'Off', error: h.refused(),
        acts: part ? [button('Turn on', '', press(h.turnOn)), bg] : [bg] })])];
      bg.textContent = g ? 'Stop' : 'Turn on';
      bg.setAttribute('aria-label', g ? 'Stop working while you are away' : 'Work while you are away');
      out.push(group('Recurring', got.rows.map(function (r) {
        var acts = [];
        if (r.pause) acts.push(button(r.paused ? 'Resume' : 'Pause', 'bcn-btn--ghost', press(r.pause)));
        if (r.open) acts.push(button('Edit', 'bcn-btn--ghost', function () { map.dialog.close(); r.open(); }));
        if (r.href) { var a = el('a', 'bcn-btn bcn-btn--ghost', 'Open'); a.href = r.href; a.target = '_blank'; a.rel = 'noopener'; acts.push(a); }
        return line({ title: r.title, note: r.note, bad: r.bad, acts: acts });
      }), got.failed.length ? '' : 'Nothing runs on a schedule for you yet.'));
      if (got.failed.length) out[out.length - 1].append(el('p', 'tc-control-bad', 'Could not be read: ' + got.failed.join(', ')));
      var offers = h.suggestions();
      if (offers.length) out.push(group('Suggested', offers.map(suggestion)));
      out.push(group('What you told SILO', h.choices().map(function (c) { return line({ title: c.title, note: c.note, acts: [button('Undo', 'bcn-btn--ghost', press(c.undo))] }); }),
        'You have not paused or turned down anything.'));
      mine.replaceChildren.apply(mine, out);
      if (held) { var again = Array.prototype.filter.call(mine.querySelectorAll('button'), function (b) { return b.textContent === held; })[0] || parts[1].tab; again.focus(); }
    }
    function suggestion(s) {
      return line({ title: s.title, note: s.why + (s.kind === 'watch' ? ' · ' + s.offer.cadence + ', for the whole workspace' : ''), acts: [
        s.kind === 'watch' ? button('Start watching', '', press(function () { return h.startWatch(s.offer); }))
          : button('Ask and schedule', '', function () { map.dialog.close(); h.ask(s.question); }),
        button('Not for me', 'bcn-btn--ghost', press(function () { return h.decline(s.key); }))] });
    }

    map.button.addEventListener('click', function () { api.refresh(); });
    var api = {
      choose: choose,
      /** Drawn again only while it is on screen. */
      refresh: function () {
        var bad = h.unread();
        trouble.textContent = bad.length ? 'Could not be checked: ' + bad.slice(0, 5).join(', ') + (bad.length > 5 ? ' and ' + (bad.length - 5) + ' more' : '') : '';
        trouble.hidden = !bad.length;
        if (map.dialog.open && !mine.hidden) void drawMine();
      },
      open: function (key) { map.button.click(); choose(key); },
    };
    choose('business');
    return api;
  }

  window.SiloControl = Object.freeze({ mount: mount, suggest: suggest, habits: habits, SAID_NO: SAID_NO });
})();
