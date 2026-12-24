/* What SILO found while nobody was looking, on the canvas home
 * (/v2/today.html?canvas=beacon). Every row is one silo_findings row: the
 * database ranked it, says what moved and which steps may be offered. This
 * file draws it, opens each step's own review in place and hands back the
 * receipt. It knows no topic: what a finding is about is in its data.
 *
 *   SiloFindings.create(o) -> { el, update(data), busy() }
 *   data = { state, list, rest: [{ key, area, headline, open }], resume, ran, suggest, pending }
 *   o    = { db, say, area(key), draw(rows), record(rec), card(rec), openRecord(host, rec), control(), decline(key),
 *            review(host, rec, action, opts), mail: { prepare, send, draft }, journal(), work(), keepGoing(), reload() }
 */
(function () {
  'use strict';

  var DAY = 864e5;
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
  function list(v) { return Array.isArray(v) ? v : []; }
  function text(v) { return v === null || v === undefined || typeof v === 'object' ? '' : String(v); }
  function when(v) { var d = v ? new Date(v) : null; return d && !isNaN(d) ? d : null; }
  // A date with no time is that calendar day wherever the reader is.
  function dayOf(v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? when(v + 'T12:00:00') : when(v); }
  function shortDay(v) { var d = dayOf(v); return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''; }
  function clock(d) { return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }
  function sameDay(a, b) { return a.toDateString() === b.toDateString(); }
  /** "8:04 AM", "yesterday", "Mon" or "Dec 9": as much as tells it apart. */
  function moment(v) {
    var d = when(v), now = new Date();
    if (!d) return '';
    if (sameDay(d, now)) return clock(d);
    if (sameDay(d, new Date(now - DAY))) return 'yesterday';
    return Math.abs(d - now) < 6 * DAY ? d.toLocaleDateString('en-US', { weekday: 'short' }) : shortDay(d);
  }
  function ahead(v) {
    var d = when(v), now = new Date();
    if (!d) return '';
    if (sameDay(d, now)) return 'today';
    if (sameDay(d, new Date(+now + DAY))) return 'tomorrow';
    return moment(v);
  }
  function morning(days) { var d = new Date(); d.setDate(d.getDate() + days); d.setHours(8, 0, 0, 0); return d; }
  function dollars(n) { return '$' + Math.round(n).toLocaleString('en-US'); }

  /* What kind of step it is, in the words of its press. One table for every
   * finding; a step not named here is reviewed on its record. */
  var PRESS = {
    send_po_email: 'Review email…', create_silo_task: 'Review task…', set_po_arrival: 'Review new date…', set_bill_due_date: 'Review new date…',
    post_journal: 'Review entry…', draft_journal: 'Review entry…', approve_payment_request: 'Review bill…', note_payment_request: 'Add a note…',
  };

  /* --------------------------------------------------------------- pictures */

  var NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, words) {
    var n = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (words) n.textContent = words;
    return n;
  }
  var DRAW = {
    /** Stock running to zero, the days with none, and the day the next lands. */
    runway: function (p) {
      var start = dayOf(p.today), out = dayOf(p.out_on), lands = dayOf(p.lands_on);
      if (!start || !out) return null;
      var days = function (d) { return Math.round((d - start) / DAY); };
      var span = Math.max(7, days(out), lands ? days(lands) : 0);
      var x = function (n) { return 10 + Math.max(0, Math.min(1, n / span)) * 290; };
      var o = x(days(out)), end = lands ? x(days(lands)) : 310;
      var gap = end > o;
      var s = svg('svg', { viewBox: '0 0 320 132', role: 'img', class: 'sf-runway' });
      s.setAttribute('aria-label', (days(out) <= 0 ? 'Out of stock now' : 'Stock runs out ' + shortDay(out)) + (lands ? '; the next order lands ' + shortDay(lands) : '; no arrival date'));
      s.append(svg('line', { x1: 10, x2: 310, y1: 100, y2: 100, class: 'sf-base' }));
      if (o > 10) s.append(svg('path', { d: 'M10 26L' + o + ' 100L10 100z', class: 'sf-fill' }), svg('path', { d: 'M10 26L' + o + ' 100', class: 'sf-line' }));
      if (gap) s.append(svg('rect', { x: o, y: 93, width: end - o, height: 7, class: 'sf-gap' }));
      s.append(svg('text', { x: 14, y: 16 }, Number(p.on_hand || 0).toLocaleString('en-US') + ' left'));
      var close = lands && end - o < 90;
      var flip = o < 60;
      s.append(svg('text', { x: flip ? 10 : close ? o - 2 : o, y: 120, 'text-anchor': flip ? 'start' : close ? 'end' : 'middle', class: 'sf-out' }, days(out) <= 0 ? 'Out now' : 'Out ' + shortDay(out)));
      if (lands) {
        s.append(svg('line', { x1: end, x2: end, y1: 40, y2: 100, class: 'sf-lands' }));
        s.append(svg('text', { x: Math.min(end, 310), y: flip && end < 110 ? 34 : 120, 'text-anchor': end > 270 ? 'end' : close ? 'start' : 'middle' }, 'Lands ' + shortDay(lands)));
      }
      return s;
    },
    bars: function (p) {
      var rows = list(p.rows).filter(function (r) { return r && isFinite(Number(r.value)); }).slice(0, 8);
      if (!rows.length) return null;
      var max = Math.max.apply(null, rows.map(function (r) { return Math.abs(Number(r.value)); })) || 1;
      var box = el('div', 'sf-bars');
      rows.forEach(function (r) {
        var line = el('div', 'sf-bar');
        line.append(el('span', null, r.label));
        var track = el('i', r.tone === 'neg' ? 'sf-bad' : null);
        track.style.width = Math.abs(Number(r.value)) / max * 100 + '%';
        var hold = el('span', 'sf-track'); hold.append(track);
        line.append(hold, el('span', 'bcn-num' + (r.tone === 'neg' ? ' sf-neg' : ''), r.text === undefined ? r.value : r.text));
        box.append(line);
      });
      return box;
    },
    list: function (p) {
      var rows = list(p.rows).filter(Boolean).slice(0, 6);
      if (!rows.length) return null;
      var ul = el('ul', 'sf-facts');
      rows.forEach(function (r) {
        var li = el('li'), words = el('span', null, r.label);
        if (r.note) words.append(el('small', null, r.note));
        li.append(words, el('b', 'bcn-num' + (r.tone === 'neg' ? ' sf-neg' : ''), r.value));
        ul.append(li);
      });
      if (Number(p.more) > 0) ul.append(el('li', 'sf-more', 'and ' + Number(p.more).toLocaleString('en-US') + ' more'));
      return ul;
    },
  };

  /* A number SILO read is plain. One it worked out, one it could not get and
   * one that is days old each say so, beside the number. */
  function factLine(f) {
    var li = el('li'), words = el('span', null, f.label);
    var read = when(f.as_of), old = read && Date.now() - read > 1.5 * DAY;
    if (f.note) words.append(el('small', null, f.note));
    var value = el('b', 'bcn-num' + (f.kind === 'missing' ? ' sf-missing' : ''), f.value);
    var tag = f.kind === 'missing' ? 'Missing' : old ? 'From ' + shortDay(read) : f.kind === 'estimate' ? 'Estimate' : '';
    li.dataset.fact = f.kind === 'missing' ? 'missing' : old ? 'stale' : f.kind === 'estimate' ? 'estimate' : 'verified';
    if (tag) value.prepend(el('small', 'sf-tag' + (f.kind === 'missing' || old ? ' sf-tag--warn' : ''), tag));
    li.append(words, value);
    return li;
  }

  /** What happened to it, in the fewest words. */
  function movedWord(f) {
    var since = f.moved_from ? ' since ' + moment(f.moved_from) : '';
    switch (f.moved) {
      case 'worse': return ['Worse' + since, 'neg'];
      case 'changed': return ['Changed' + since, ''];
      case 'back': return ['Back again', 'neg'];
      case 'due': return ['You asked to see this again', ''];
      case 'no_answer': return [f.waiting_on && f.waiting_on !== 'you' ? 'Nothing yet from ' + f.waiting_on : 'Still not settled', 'neg'];
      default: return f.first_opened_at ? null : ['New', ''];
    }
  }

  function create(o) {
    var root = el('div', 'sf');
    var data = { state: {}, list: [], rest: [], pending: 0 };
    var openId = undefined;       // undefined: the first one opens itself
    var picked = {};              // finding id -> step index
    var menu = null;              // the finding whose "Not now" is open
    var review = null;            // { id, version, kind, sent }
    var waiting = false;          // something arrived while a review was open
    var done = {};               // done here, though the server was not told: id -> what it was at
    var opened = {}, all = {};

    function byId(id) { return data.list.filter(function (f) { return f.id === id; })[0] || null; }
    function stepsOf(f) { return list(f.steps).filter(function (s) { return s && s.capability; }); }
    function stepOf(f) {
      var s = stepsOf(f);
      if (picked[f.id] !== undefined && s[picked[f.id]]) return s[picked[f.id]];
      return s.filter(function (x) { return x.recommended; })[0] || s[0] || null;
    }

    async function rpc(name, args) {
      var r = await o.db.rpc(name, args);
      if (r.error) throw Error(r.error.message || 'That did not go through.');
      return r.data;
    }
    /** At the press: is this still the finding they looked at, and still theirs to do? */
    function guardOf(f, step) {
      var version = f.version;
      return async function () {
        if (await rpc('silo_finding_ready', { p_id: f.id, p_version: version, p_capability: step.capability }) !== true) {
          throw Error('This changed while it was open, so nothing was done. Go back to see it as it is now.');
        }
      };
    }
    function checkAt(step) { return new Date(Date.now() + (Number(step.check_days) > 0 ? Number(step.check_days) : 3) * DAY).toISOString(); }
    /** It went through: SILO follows it from here and reads the record again. */
    async function acted(f, step, receipt, who) {
      closeReview();
      openId = undefined;
      try {
        await rpc('silo_finding_acted', { p_id: f.id, p_capability: step.capability, p_receipt: receipt, p_waiting_on: who || step.waiting_on || null, p_check_at: checkAt(step) });
        o.say(receipt + '. SILO is following it up.', 'pos', 5000);
      } catch (e) {
        // The work itself is done: say so, and never offer it as undone.
        done[f.id] = { version: f.version, acted: { receipt: receipt }, at: new Date().toISOString() };
        settle();
        o.say(receipt + ', but SILO could not start following it up. ' + e.message, 'warn', 9000);
      }
      paint();
      o.reload();
    }

    /** A read that does not know yet what was done here must not offer it again. */
    function settle() {
      data.list.forEach(function (f) {
        var d = done[f.id];
        if (!d) return;
        if (f.status === 'open' && f.version === d.version) { f.status = 'waiting'; f.acted = d.acted; f.acted_at = d.at; } else if (f.acted !== d.acted) delete done[f.id];
      });
    }

    /* ---------------------------------------------------------- the reviews */

    function closeReview() {
      if (!review) return;
      review = null;
      o.work().close(false);
    }
    function leave(id) {
      closeReview();
      paint();
      var b = root.querySelector('[data-finding="' + id + '"] [data-review]') || root.querySelector('[data-finding="' + id + '"] .sf-row');
      if (b) b.focus({ preventScroll: true });
      if (waiting) { waiting = false; o.reload(); }
    }
    function backButton(f) { return button('Back', 'bcn-btn--ghost', function () { leave(f.id); }); }

    async function openReview(f, step) {
      var host = el('div', 'sf-review');
      review = { id: f.id, version: f.version, host: host };
      paint();
      host.append(el('p', 'sf-quiet', 'Opening…'));
      var mine = review;
      var here = function () { return review === mine; };
      try {
        if (!step) await o.openRecord(host, f.reviewRecord);
        else if (step.capability === 'send_po_email') await mailReview(f, step, host, here);
        else if (step.capability === 'post_journal' || step.capability === 'draft_journal') await journalReview(f, step, host, here);
        else {
          var fields = step.fields || {};
          var ok = await o.review(host, step.record || {}, step.capability, {
            hint: { title: fields.title, due: fields.due_date, date: fields.date },
            guard: guardOf(f, step),
            done: function (receipt, who) { return acted(f, step, receipt + ' ' + clock(new Date()), who); },
          });
          if (!ok) throw Error('This cannot be done here any more. The record may have moved on.');
        }
      } catch (e) {
        if (!here()) return;
        host.replaceChildren(el('p', 'sf-problem', e.message));
      }
      if (!here()) return;
      var foot = el('div', 'sf-back'); foot.append(backButton(f));
      host.append(foot);
      host.scrollIntoView({ block: 'nearest' });
    }

    /* An email is written on the person's own connection and shown whole. Words
     * changed here are saved first; only what comes back is sent. */
    async function mailReview(f, step, host, here) {
      var fields = step.fields || {};
      var already = await o.mail.queued(step.record);
      if (!here()) return;
      var guard = guardOf(f, step);
      var ask = already ? {} : { changes: { subject: fields.subject, body: fields.body } };
      var card = o.sheet({ kind: 'Email', title: 'Email ' + (step.waiting_on || 'the vendor') });
      var to = el('input'), subject = el('input'), body = el('textarea');
      to.maxLength = 320; subject.maxLength = 300; body.rows = 9;
      var send = button('Send email', 'bcn-btn--primary', press);
      [['To', to], ['Subject', subject], ['Message', body, true]].forEach(function (x) {
        x[1].classList.add('bcn-field');
        card.body.append(o.field({ label: x[0], control: x[1], wide: !!x[2] }).el);
      });
      card.actions.append(send);
      var ready = null, busy = false;
      function lock(on) { busy = on; send.disabled = on || !ready; [to, subject, body].forEach(function (n) { n.disabled = on; }); }
      function fill(a) {
        ready = a;
        to.value = text(a.to); subject.value = text(a.subject); body.value = text(a.body);
        card.setChips([step.record.label || step.record.key, a.cc && String(a.cc).trim() ? 'cc ' + a.cc : null, a.po_name ? 'Order attached' : null]);
        card.foot.firstElementChild.textContent = a.via ? 'From your ' + a.via : 'From your mailbox';
      }
      var same = function (a) { return text(a.to).trim() === to.value.trim() && text(a.subject).trim() === subject.value.trim() && text(a.body).trim() === body.value.trim(); };
      async function make(inputs) {
        lock(true);
        card.setNote('Preparing…');
        var d = await o.mail.prepare(f, step, inputs);
        if (!here()) return null;
        card.setNote('');
        if (d.state === 'needs') {
          var q = el('div', 'tc-choices');
          list(d.needs && (d.needs.choices || d.needs.options)).slice(0, 8).forEach(function (c) {
            var label = typeof c === 'string' ? c : c.label || c.value, value = typeof c === 'string' ? c : c.value || c.label;
            q.append(button(label, '', function () { q.remove(); var next = Object.assign({}, inputs); next[(d.needs.key || d.needs.name) || 'value'] = value; void make(next); }));
          });
          card.setNote((d.needs && d.needs.question) || 'SILO needs one answer.');
          card.note.append(q);
          return null;
        }
        lock(false);
        if (d.state !== 'ready') { send.disabled = !ready; throw Error(d.error || 'That email could not be prepared.'); }
        ask = inputs;
        return d.action;
      }
      async function press() {
        if (busy || !ready || !here()) return;
        card.clearOutcome();
        try {
          if (!same(ready)) {
            var changes = { to: to.value.trim(), subject: subject.value.trim(), body: body.value.trim() };
            var next = await make(Object.assign({}, ask, { changes: changes }));
            if (!next) return;
            var kept = same(next);
            fill(next);
            // SILO saved it differently: that is what they must look at first.
            if (!kept) { card.setNote('Check the email once more before it goes.'); return; }
          }
          lock(true);
          await guard();
          if (!here()) return;
          var d = await o.mail.send(f, step);
          if (d.state === 'done') return void await acted(f, step, 'Email sent ' + clock(new Date()));
          // Sent, or it may have been: never offered a second time.
          if (d.blocks) return void await acted(f, step, d.message);
          ready = null;
          throw Error(d.error || d.message || 'The email was not sent.');
        } catch (e) { lock(false); if (here()) card.problem(e.message); }
      }
      host.replaceChildren(card.el);
      lock(true);
      var first = await make(ask);
      if (!first || !here()) return;
      fill(first);
      lock(false);
      if (already) card.setNote('This email was already waiting on the order.');
    }

    /* The two-step journal composer Month End uses, in place. */
    async function journalReview(f, step, host, here) {
      var je = await o.journal();
      if (!here()) return;
      var fields = step.fields || {}, saved = false, ready = guardOf(f, step);
      var draft = step.capability === 'draft_journal';
      host.replaceChildren();
      var box = el('div', 'sf-je'); host.append(box);
      je.open({
        db: o.db, companyId: o.companyId, host: box, saveFirst: draft,
        context: 'today:' + f.issue_key.slice(0, 120),
        accountingSource: draft ? fields.source || null : undefined, accountingSourceRef: draft ? fields.source_ref || null : undefined,
        prefill: draft ? { entryDate: fields.entry_date, memo: fields.memo, lines: fields.lines } : undefined,
        adjustmentId: draft ? undefined : step.record && step.record.id, reviewOnly: !draft,
        // Its own first save settles the finding: that is not someone else's change.
        guard: async function () { if (!saved) await ready(); },
        onStaged: function () { saved = true; },
        onPosted: function (r) { saved = false; void acted(f, step, 'Posted to QuickBooks' + (r && r.doc_number ? ' as ' + r.doc_number : '') + ' ' + clock(new Date())); },
        onClose: function () {
          if (!here()) return;
          if (saved) void acted(f, step, 'Draft saved ' + clock(new Date()), 'approval');
          else leave(f.id);
        },
      });
    }

    /* ------------------------------------------------------------- the rows */

    function row(o1) {
      var b = el('button', 'sf-row');
      b.type = 'button';
      b.append(el('span', 'sf-area', o1.area));
      var head = el('span', 'sf-head', o1.headline);
      if (o1.word || o1.why) {
        var small = el('small');
        if (o1.word) small.append(el('em', o1.word[1] ? 'sf-' + o1.word[1] : null, o1.word[0]));
        if (o1.why) small.append((o1.word ? ' · ' : '') + o1.why);
        head.append(small);
      }
      b.append(head);
      var stake = el('span', 'sf-stake');
      if (o1.stake) stake.append(el('b', 'bcn-num', o1.stake));
      if (o1.label) stake.append(el('small', null, o1.label));
      b.append(stake);
      var chev = el('span', 'sf-chev', '›'); chev.setAttribute('aria-hidden', 'true');
      b.append(chev);
      return b;
    }
    function stakeOf(f) {
      var src = f.source || {}, usd = f.stake_usd === null || f.stake_usd === undefined ? null : Number(f.stake_usd);
      var label = text(src.stake_label);
      if (usd !== null && isFinite(usd) && usd > 0) {
        // Some checks already carry the figure in their words.
        return { stake: dollars(usd), label: [/\$/.test(label) ? '' : label, src.stake_kind === 'estimate' ? 'estimate' : ''].filter(Boolean).join(', ') };
      }
      return { stake: '', label: label };
    }

    function finding(f) {
      var item = el('article', 'sf-item');
      item.dataset.finding = f.id;
      var on = openId === f.id;
      var s = stakeOf(f);
      var top = row({ area: o.area(f.area_key), headline: f.headline, why: f.why, word: movedWord(f), stake: s.stake, label: s.label });
      top.setAttribute('aria-expanded', String(on));
      top.addEventListener('click', function () {
        openId = on ? null : f.id; menu = null; closeReview();
        paint();
        var again = root.querySelector('[data-finding="' + f.id + '"] .sf-row');
        if (again) again.focus({ preventScroll: true });
      });
      item.append(top);
      if (!on) return item;
      item.classList.add('sf-open');
      item.append(body(f));
      if (!opened[f.id + '|' + f.version]) {
        opened[f.id + '|' + f.version] = true;
        rpc('silo_finding_opened', { p_id: f.id }).catch(function () { /* it stays marked new */ });
      }
      return item;
    }

    function body(f) {
      var src = f.source || {};
      var box = el('div', 'sf-body');
      var left = el('div'), right = el('div');
      var pic = src.picture && DRAW[src.picture.kind] ? DRAW[src.picture.kind](src.picture) : list(src.rows).length ? o.draw(src.rows) : null;
      var photo = list(f.records).map(o.record).filter(function (c) { return c && c.image; })[0];
      if (photo) {
        var im = el('img', 'sf-photo'); im.src = photo.image; im.alt = photo.name || ''; im.loading = 'lazy'; im.referrerPolicy = 'no-referrer';
        im.addEventListener('error', function () { im.remove(); });
        left.append(im);
      }
      if (pic) { if (src.picture && src.picture.title) left.append(el('span', 'sf-lab', src.picture.title)); left.append(pic); }
      if (left.childElementCount) box.append(left); else right.classList.add('sf-wide');
      var changed = list(f.read_back && f.read_back.changed);
      var facts = list(src.facts).filter(Boolean);
      if (facts.length) {
        right.append(el('span', 'sf-lab', 'What SILO found'));
        var ul = el('ul', 'sf-facts');
        facts.slice(0, 7).forEach(function (x) { ul.append(factLine(x)); });
        right.append(ul);
      }
      if (changed.length) right.append(el('p', 'sf-quiet', 'Changed: ' + changed.map(changeWords).join(' · ')));
      list(f.also).forEach(function (a) { if (a && a.headline) right.append(el('p', 'sf-also', a.headline)); });
      var read = list(f.evidence).filter(function (e) { return e && e.label; });
      var asOf = when(f.read_at);
      right.append(el('p', 'sf-quiet', (read.length ? 'Checked ' + read.slice(0, 5).map(function (e) { return e.label; }).join(', ') + ' · ' : '') + 'Read ' + (asOf ? moment(asOf) : 'not known')));
      if (right.childElementCount) box.append(right);

      if (review && review.id === f.id) { review.host.classList.add('sf-wide'); box.append(review.host); return box; }

      var steps = stepsOf(f), step = stepOf(f);
      if (steps.length) {
        var opts = el('div', 'sf-wide sf-opts');
        if (steps.length > 1) { opts.setAttribute('role', 'radiogroup'); opts.setAttribute('aria-label', 'Next step'); }
        steps.forEach(function (s, i) {
          var l = el(steps.length > 1 ? 'label' : 'div', 'sf-opt');
          if (steps.length > 1) {
            var rd = el('input'); rd.type = 'radio'; rd.name = 'sf-' + f.id; rd.checked = s === step;
            rd.addEventListener('change', function () {
              picked[f.id] = i; paint();
              var again = root.querySelectorAll('[data-finding="' + f.id + '"] .sf-opt input')[i];
              if (again) again.focus({ preventScroll: true });
            });
            l.append(rd);
          }
          var name = el('b', null, s.label);
          if (s.recommended) name.append(el('em', 'sf-rec', 'Recommended'));
          l.append(name, el('span', null, s.tradeoff || ''));
          opts.append(l);
        });
        box.append(opts);
      }
      var acts = el('div', 'sf-wide sf-acts');
      var rec = !step && list(f.records).filter(function (r) { return o.reviewable(r); })[0];
      if (step) {
        var go = button(PRESS[step.capability] || 'Review…', 'bcn-btn--primary', function () { void openReview(f, step); });
        go.dataset.review = step.capability;
        acts.append(go);
      } else if (rec) {
        var see = button(o.reviewWords(rec), 'bcn-btn--primary', function () { f.reviewRecord = rec; void openReview(f, null); });
        see.dataset.review = 'record';
        acts.append(see);
      } else if (src.open_href && o.hrefOk(src.open_href)) {
        var a = el('a', 'bcn-btn bcn-btn--primary', 'Open ' + o.pageName(src.open_href));
        a.href = src.open_href; a.target = '_blank'; a.rel = 'noopener';
        acts.append(a);
      }
      var give = steps.filter(function (s) { return s.capability === 'create_silo_task'; })[0];
      if (give && give !== step) acts.append(button('Give to…', 'bcn-btn--ghost', function () { picked[f.id] = steps.indexOf(give); void openReview(f, give); }));
      var not = button('Not now', 'bcn-btn--ghost', function () {
        menu = menu === f.id ? null : f.id; paint();
        var again = root.querySelector('[data-finding="' + f.id + '"] [data-not-now]'); if (again) again.focus({ preventScroll: true });
      });
      not.dataset.notNow = ''; not.setAttribute('aria-expanded', String(menu === f.id));
      acts.append(not);
      if ((step || rec) && src.open_href && o.hrefOk(src.open_href)) {
        var open = el('a', 'bcn-btn bcn-btn--ghost', 'Open ' + o.pageName(src.open_href));
        open.href = src.open_href; open.target = '_blank'; open.rel = 'noopener';
        acts.append(open);
      }
      box.append(acts);
      if (menu === f.id) {
        var m = el('div', 'sf-wide sf-menu');
        var toMonday = (8 - new Date().getDay()) % 7 || 7;
        [['Tomorrow', morning(1)], toMonday > 1 ? ['Monday', morning(toMonday)] : null, ['Only if it gets worse', null]].filter(Boolean).forEach(function (c) {
          var b = button(c[0], '', async function () {
            b.disabled = true;
            try { await rpc('silo_finding_set_aside', { p_id: f.id, p_version: f.version, p_until: c[1] ? c[1].toISOString() : null }); }
            catch (e) { o.say(e.message, 'neg', 6000); o.reload(); return; }
            f.status = 'snoozed'; f.snooze_until = c[1] ? c[1].toISOString() : null; openId = undefined; menu = null;
            paint(); o.reload();
          });
          m.append(b);
        });
        box.append(m);
      }
      return box;
    }

    function changeWords(c) { return text(c.label) + ' ' + text(c.now) + (text(c.was) ? ', was ' + text(c.was) : ''); }
    function quiet(mark, title, note, act) {
      var li = el('div', 'sf-quietrow');
      var i = el('i', 'sf-' + mark, mark === 'tick' ? '✓' : ''); i.setAttribute('aria-hidden', 'true');
      var words = el('div', null, title);
      if (note) words.append(el('small', null, note));
      li.append(i, words);
      if (act) li.append(act);
      return li;
    }
    function back(f, label) {
      return button(label, 'bcn-btn--ghost', async function (ev) {
        ev.currentTarget.disabled = true;
        try { await rpc('silo_finding_bring_back', { p_id: f.id }); delete done[f.id]; f.status = 'open'; openId = f.id; paint(); }
        catch (e) { o.say(e.message, 'neg', 6000); }
        o.reload();
      });
    }
    function section(key, title, rows) {
      if (!rows.length) return null;
      var s = el('section', 'sf-sec'); s.dataset.section = key;
      var h = el('h2', null, title); h.append(el('i', 'bcn-num', rows.length));
      var card = el('div', 'sf-card'), most = key === 'need' ? 7 : 4;
      s.append(h, card);
      rows.slice(0, all[key] ? rows.length : most).forEach(function (r) { card.append(r); });
      if (rows.length > most && !all[key]) card.append(button((rows.length - most) + ' more', 'sf-all', function () { all[key] = true; paint(); }));
      return s;
    }

    function paint() {
      var held = root.contains(document.activeElement) ? document.activeElement : null;
      var home = held && held.closest('[data-finding]');
      var sel = home ? '[data-finding="' + home.dataset.finding + '"] ' : '';
      var word = held && held.textContent, tag = held && held.tagName;
      draw();
      if (!held || root.contains(document.activeElement)) return;
      var again = Array.prototype.filter.call(root.querySelectorAll(sel + tag), function (n) { return n.textContent === word; })[0]
        || (sel && root.querySelector(sel + '.sf-row')) || root.querySelector('h2');
      if (again) again.focus({ preventScroll: true });
    }
    function draw() {
      var st = data.state || {};
      var need = data.list.filter(function (f) { return f.status === 'open'; });
      if (openId === undefined || (openId && !need.some(function (f) { return f.id === openId; }) && !review)) openId = need[0] ? need[0].id : undefined;
      var rows = need.map(finding).concat(data.rest.map(function (r) {
        var b = row({ area: r.area, headline: r.headline, label: r.label });
        b.dataset.beaconQueueCheck = r.key;
        b.addEventListener('click', r.open);
        var item = el('article', 'sf-item'); item.append(b);
        return item;
      }));
      var out = [];
      var n = section('need', 'Needs you', rows);
      if (!n) {
        n = el('section', 'sf-sec'); n.dataset.section = 'need';
        var reading = Number(st.reading) > 0 || data.pending;
        n.append(el('h2', null, 'Needs you'));
        var none = el('div', 'sf-card sf-none', reading ? 'SILO is checking your business…' : list(st.unread).length ? 'Nothing else needs you.' : 'Nothing needs you.');
        n.append(none);
      } else if (Number(st.reading) > 0) n.append(el('p', 'sf-quiet', 'SILO is still checking the rest.'));
      n.querySelector('h2').id = 'tc-beacon-attention'; n.querySelector('h2').tabIndex = -1;
      if (list(st.unread).length) n.append(el('p', 'sf-problem', 'Could not be checked: ' + list(st.unread).slice(0, 4).join(', ') + (st.unread.length > 4 ? ' and ' + (st.unread.length - 4) + ' more' : '')));
      if (data.failed) n.append(el('p', 'sf-problem', 'What SILO found could not be read just now.'));
      if (st.live && st.checked_at) n.querySelector('h2').append(el('small', null, 'Checked ' + moment(st.checked_at)));
      out.push(n);
      out.push(section('resume', 'Pick up where you left off', list(data.resume).map(function (x) { return quiet('dot', x.title, x.note, button('Open', 'bcn-btn--ghost', x.open)); })));
      out.push(section('follow', 'SILO is following up', data.list.filter(function (f) { return f.status === 'waiting'; }).map(function (f) {
        var a = f.acted || {}, c = list(f.read_back && f.read_back.changed);
        return quiet('dot', f.headline, [text(a.receipt), f.waiting_on && f.waiting_on !== 'you' ? 'Waiting on ' + f.waiting_on : '',
          c.length ? 'Now ' + c.map(changeWords).join(', ') : f.read_back ? 'Checked again ' + moment(f.read_back.at) + ', no change yet' : 'SILO is reading it again',
          f.check_at ? 'Back here ' + ahead(f.check_at) + ' if it is not settled' : ''].filter(Boolean).join(' · '), back(f, 'Bring back'));
      })));
      out.push(section('aside', 'Not now', data.list.filter(function (f) { return f.status === 'snoozed'; }).map(function (f) {
        return quiet('off', f.headline, f.snooze_until ? 'Back ' + ahead(f.snooze_until) + ' ' + clock(when(f.snooze_until)) + ', sooner if it gets worse' : 'Back only if it gets worse', back(f, 'Bring back'));
      })));
      out.push(section('done', 'Done since yesterday', data.list.filter(function (f) { return f.status === 'resolved'; }).map(function (f) {
        var a = f.acted || {};
        return quiet('tick', f.done_headline || f.headline, (f.resolved_how !== 'acted' ? 'Settled without you, ' : a.receipt ? a.receipt + ' · settled ' : 'Settled ') + moment(f.resolved_at));
      }).concat(list(data.ran).map(function (x) { return quiet('tick', x.title, 'Ran by itself, ' + moment(x.at), button('Open', 'bcn-btn--ghost', x.open)); }))));
      out.push(section('suggest', 'Suggested', list(data.suggest).map(function (x) {
        var acts = el('div', 'sf-acts');
        acts.append(button('Review', '', function () { o.control(); }), button('Not for me', 'bcn-btn--ghost', function (ev) {
          ev.currentTarget.disabled = true;
          o.decline(x.key).catch(function (e) { o.say(e.message, 'neg', 6000); });
        }));
        return quiet('off', x.title, x.why, acts);
      })));
      var ends = when(st.expires_at);
      if (!st.live || (ends && ends - Date.now() < 2 * DAY)) {
        var k = el('section', 'sf-sec'), c = el('div', 'sf-card');
        c.append(quiet('off', st.live ? 'SILO stops checking ' + ahead(ends) : 'SILO is not checking while you are away', '', button(st.live ? 'Keep going' : 'Turn on', '', function (ev) { ev.currentTarget.disabled = true; o.keepGoing(); })));
        k.dataset.section = 'grant'; k.append(c);
        if (st.live) out.push(k); else out.splice(1, 0, k);
      }
      root.replaceChildren.apply(root, out.filter(Boolean));
    }

    return {
      el: root,
      /** New facts. An open review is never redrawn under someone's hands. */
      update: function (d) {
        var was = review;
        data = d;
        settle();
        if (was) { waiting = true; return; }
        paint();
      },
      busy: function () { return !!review; },
    };
  }

  window.SiloFindings = Object.freeze({ create: create, _factLine: factLine, _picture: DRAW });
})();
