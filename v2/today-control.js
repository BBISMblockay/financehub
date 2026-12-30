/* The ring as SILO's control center on the canvas
 * (/v2/today.html?canvas=beacon). Two parts of one dialog:
 *   Business              the ring itself: what is watched, what broke
 *   My responsibilities   this person's own: what comes first and who said so,
 *                         what SILO suggests, what recurs, working while away
 * It stores nothing of its own. Every line is a row some part of SILO already
 * keeps and enforces (choices about areas, grants, build and review schedules,
 * report emails, routines, watch mutes) and every press goes through that row's own path.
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
    var head = map.dialog.querySelector('.tc-map-head'), shut = head.querySelector('[data-canvas-map-close]');
    shut.className = 'tc-control-close'; shut.setAttribute('aria-label', 'Close');
    shut.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    var tabs = el('div', 'bcn-tabs tc-control-tabs'); tabs.setAttribute('role', 'tablist');
    var business = el('section'), mine = el('section', 'tc-control-mine');
    // The home's own ring turns and names every reading; here it is small and still.
    map.modes.hidden = true; map.ring.remove();
    var ring = el('div', 'tr-compact'), focus = null;
    ring.setAttribute('role', 'group'); ring.setAttribute('aria-label', 'The business, in order');
    business.append(map.modes, ring);
    if (window.ResizeObserver) new ResizeObserver(drawRing).observe(ring);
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
      if (key === 'mine') void drawMine(); else drawRing();
    }
    function drawRing() {
      if (business.hidden || !map.dialog.open) return;
      var b = h.business();
      if (!b.areas.some(function (a) { return a.key === focus; })) focus = null;
      window.SiloTodayRing.compact(ring, { areas: b.areas, hands: b.hands, focus: focus || b.first, pick: function (k) { focus = k; drawRing(); } });
    }
    var trouble = el('p', 'tc-control-trouble'); trouble.setAttribute('role', 'status');
    business.prepend(trouble);
    /* On a phone the header is the ring alone, so what stood beside it is
     * here: the breaks, each opening where it is worked, and what was done. */
    var beside = el('div', 'tc-control-beside'), doneOpen = false;
    business.insertBefore(beside, map.modes);
    function drawBeside() {
      beside.replaceChildren();
      if (!h.phone()) return;
      var breaks = h.breaks(), broken = breaks.filter(function (b) { return b.broken; }).length, weak = breaks.length - broken;
      if (breaks.length) {
        var s = el('section'), words = [broken ? broken + (broken === 1 ? ' break' : ' breaks') : '', weak ? weak + (weak === 1 ? ' weak hand-off' : ' weak hand-offs') : ''].filter(Boolean).join(', ');
        s.append(el('h3', null, words));
        breaks.forEach(function (b) { s.append(h.sheetRow(b.title, b.note, function () { map.dialog.close(); b.open(); })); });
        beside.append(s);
      }
      var d = el('details'), sum = el('summary', null, 'Done this week '), list = el('div'), n = h.done(list);
      sum.append(el('i', 'bcn-num', n)); d.open = doneOpen; d.append(sum, list);
      list.addEventListener('click', function (e) { if (e.target.closest('button')) map.dialog.close(); });
      d.addEventListener('toggle', function () { doneOpen = d.open; });
      beside.append(d);
    }
    head.insertBefore(tabs, shut);
    map.dialog.append(business, mine);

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
      if (o.pill) acts.append(el('span', 'bcn-pill' + (o.bad ? ' bcn-pill--neg' : ''), o.pill));
      if (o.why) {
        var why = el('small', null, o.why), ask = button('Why', 'bcn-btn--ghost', function () { why.hidden = !why.hidden; ask.setAttribute('aria-expanded', String(!why.hidden)); });
        why.hidden = true; ask.setAttribute('aria-expanded', 'false'); words.append(why); acts.append(ask);
      }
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
    var run = 0, flow = null;   // the workflow whose steps are open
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
      var both = await Promise.all([h.recurring(), h.workflows()]), got = both[0];
      if (turn !== run) return;
      var g = h.grant();
      map.bg.className = 'bcn-btn';
      var held = mine.contains(document.activeElement) && document.activeElement.textContent;
      var bg = map.bg, desk = h.desk();
      var part = g && !h.checking();
      var away = [group('While you are away', [line({ title: part ? 'SILO is not checking the business' : g ? 'SILO is working' : 'SILO is not working',
        note: g ? (part ? 'Orders and tasks only, until ' : 'Until ') + h.day(g.expires_at) + (desk && desk.per_day ? ' · ' + Math.min(desk.used, desk.per_day) + ' of ' + desk.per_day + ' investigations used today' : ' · sees only what you can see') : 'Off', error: h.refused(),
        acts: part ? [button('Turn on', '', press(h.turnOn)), bg] : [bg] })])];
      bg.textContent = g ? 'Stop' : 'Turn on';
      bg.setAttribute('aria-label', g ? 'Stop working while you are away' : 'Work while you are away');
      var out = desk ? order(desk) : [];
      var offers = h.suggestions();
      if (offers.length || both[1]) out.push(group('Suggested', offers.map(suggestion), ''));
      if (both[1]) out[out.length - 1].append(el('p', 'tc-control-bad', both[1]));
      out.push(group('Recurring', got.rows.map(function (r) {
        var acts = [];
        if (r.pause) acts.push(button(r.paused ? 'Resume' : 'Pause', 'bcn-btn--ghost', press(r.pause)));
        if (r.stop) acts.push(button('Stop', 'bcn-btn--ghost', press(r.stop)));
        if (r.open) acts.push(button('Edit', 'bcn-btn--ghost', function () { map.dialog.close(); r.open(); }));
        if (r.href) { var a = el('a', 'bcn-btn bcn-btn--ghost', 'Open'); a.href = r.href; a.target = '_blank'; a.rel = 'noopener'; acts.push(a); }
        return line({ title: r.title, note: r.note, bad: r.bad, pill: r.pill, why: r.why, acts: acts });
      }), got.failed.length ? '' : 'Nothing runs on a schedule for you yet.'));
      if (got.failed.length) out[out.length - 1].append(el('p', 'tc-control-bad', 'Could not be read: ' + got.failed.join(', ')));
      out = out.concat(away);
      var told = h.choices();
      if (told.length) out.push(group('What you told SILO', told.map(function (c) { return line({ title: c.title, note: c.note, acts: [button('Undo', 'bcn-btn--ghost', press(c.undo))] }); })));
      var opened = flow && offers.filter(function (s) { return s.key === flow; })[0];
      if (!opened) flow = null;
      mine.classList.toggle('has-flow', !!opened);
      if (opened) { var rest = el('div', 'tc-control-rest'); rest.append.apply(rest, out); out = [rest, steps(opened)]; }
      mine.replaceChildren.apply(mine, out);
      if (held) { var again = Array.prototype.filter.call(mine.querySelectorAll('button'), function (b) { return b.textContent === held; })[0] || parts[1].tab; again.focus(); }
    }
    /* What they see first, line by line, with where each came from. An area
     * outside their access keeps its line and says nothing else. */
    function order(desk) {
      var said = function (a) {
        var d = new Date(a.since), today = !isNaN(d) && d.toDateString() === new Date().toDateString();
        return (a.open ? '' : 'Outside your access · ') + (a.origin === 'accepted' ? 'You accepted this ' : 'You chose this ') + (today ? 'today' : h.day(a.since));
      };
      var put = function (a, stance) { return press(function () { return h.prefer(a.area, stance); }); };
      var first = desk.areas.filter(function (a) { return a.stance === 'first'; }), fewer = desk.areas.filter(function (a) { return a.stance === 'fewer'; });
      var from = desk.areas.filter(function (a) { return !a.stance && a.department && a.open; });
      var remove = function (a) { return line({ title: h.short(a.area), note: said(a), acts: [button('Remove', 'bcn-btn--ghost', put(a, null))] }); };
      var rows = first.map(remove).concat(from.map(function (a) {
        return line({ title: h.short(a.area), note: 'From your department', acts: [button('Put first', 'bcn-btn--ghost', put(a, 'first')), button('Show fewer', 'bcn-btn--ghost', put(a, 'fewer'))] });
      }));
      var rest = desk.areas.filter(function (a) { return a.stance !== 'first' && !from.includes(a) && a.open; });
      if (rest.length) {
        var add = el('label', 'tc-control-add', 'Add'), pick = el('select', 'bcn-field');
        pick.append(new Option('Choose an area', ''));
        rest.forEach(function (a) { pick.append(new Option(h.short(a.area), a.area)); });
        pick.addEventListener('change', press(function () { return h.prefer(pick.value, 'first'); }));
        add.append(pick); rows.push(add);
      }
      var out = [group('What comes first', rows, 'Nothing chosen yet.')];
      if (fewer.length) out.push(group('Show fewer', fewer.map(remove)));
      return out;
    }
    /* What it does, step by step, and which of those are the person's press. */
    function steps(s) {
      var a = el('aside', 'bcn-card tc-control-flow'), top = el('header'), shut = button('×', 'bcn-btn--ghost', function () { show(null); });
      a.setAttribute('aria-label', s.title); shut.setAttribute('aria-label', 'Close steps');
      top.append(el('h3', null, s.title), shut);
      var ol = el('ol');
      s.flow.steps.forEach(function (x) { var li = el('li', null, x[0]); li.append(el('span', x[1] ? 'tc-control-you' : null, x[1] ? 'You press' : 'SILO')); ol.append(li); });
      a.append(top, el('p', 'tc-muted', s.when), ol, el('p', null, s.flow.stop),
        s.mail ? button('Turn on', 'bcn-btn--primary', press(function () { return h.turnOnWorkflow(s.flow.key); }))
          : button('Connect Gmail', 'bcn-btn--primary', function () { map.dialog.close(); h.connect(); }));
      return a;
    }
    async function show(key) {
      var was = flow; flow = key;
      await drawMine();
      var to = key ? mine.querySelector('.tc-control-flow header button') : mine.querySelector('[data-flow="' + was + '"]');
      if (to) to.focus({ preventScroll: true });
      if (key) map.dialog.scrollTop = 0;
    }
    function suggestion(s) {
      if (s.kind === 'workflow') {
        var see = button('See steps', '', function () { void show(s.key); }); see.dataset.flow = s.key; see.setAttribute('aria-expanded', String(flow === s.key));
        return line({ title: s.title, note: s.why, acts: [see, button('Not for me', 'bcn-btn--ghost', press(function () { return h.decline(s.key); }))] });
      }
      return line({ title: s.title, note: s.why + (s.kind === 'watch' ? ' · ' + s.offer.cadence + ', for the whole workspace' : ''), acts: [
        s.kind === 'prefer' ? button(s.stance === 'first' ? 'Put first' : 'Show fewer', '', press(function () { return h.prefer(s.area, s.stance, 'accepted'); }))
          : s.kind === 'watch' ? button('Start watching', '', press(function () { return h.startWatch(s.offer); }))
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
        if (!map.dialog.open || !beside.contains(document.activeElement)) drawBeside();
        if (map.dialog.open && !mine.hidden) void drawMine(); else drawRing();
      },
      /** How many breaks there are, on the ring itself. */
      count: function (n) {
        var mark = map.button.querySelector('.tc-ring-n'), say = 'What SILO watches and does';
        mark.textContent = n > 9 ? '9+' : String(n); mark.hidden = !n;
        map.button.setAttribute('aria-label', n && h.phone() ? say + ', ' + n + (n === 1 ? ' break' : ' breaks') : say);
      },
      open: function (key) { map.button.click(); choose(key); },
    };
    choose('business');
    return api;
  }

  window.SiloControl = Object.freeze({ mount: mount, suggest: suggest, habits: habits, SAID_NO: SAID_NO });
})();
