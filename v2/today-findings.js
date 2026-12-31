/* What SILO found while nobody was looking, on the canvas home
 * (/v2/today.html?canvas=beacon). Every row is one silo_findings row: the
 * database ranked it, says what moved and which steps may be offered. This
 * file draws it, opens each step's own review in place and hands back the
 * receipt. It knows no topic: what a finding is about is in its data.
 *
 *   SiloFindings.create(o) -> { el, update(data), busy() }
 *   data = { state, list, rest: [{ key, area, headline, open }], resume, ran, suggest, prefs, pending }
 *          a finding's place (1 to 3) and clears are the database's: what leads, and what may
 *   o    = { db, say, short(key), prefer(area, stance), draw(rows), record(rec), card(rec), openRecord(host, rec), control(), decline(key),
 *            review(host, rec, action, opts), mail: { prepare, send, draft }, journal(), work(), keepGoing(), reload(), host() }
 *
 * On a phone the same findings are up to three one-line rows, one open at a
 * time, and everything else is one press away in a sheet.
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
  function P() { return window.SiloCanvasPictures; }
  function dollars(n) { return '$' + Math.round(n).toLocaleString('en-US'); }

  /* What kind of step it is, in the words of its press. One table for every
   * finding; a step not named here is reviewed on its record. */
  var PRESS = {
    send_po_email: 'Review email', create_silo_task: 'Review task', set_po_arrival: 'Review new date', set_bill_due_date: 'Review new date',
    post_journal: 'Review entry', draft_journal: 'Review entry', approve_payment_request: 'Review bill', note_payment_request: 'Add a note',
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
    /** One square a day, the days with none, and the day the next lands. */
    runway: function (p, image) { return P().days(p, { image: image, short: PHONE.matches }); },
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
    if (f.changing) return ['Changed, SILO is reading it again', ''];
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

  /* A sheet from the bottom of a phone. The browser's own dialog: it holds
   * focus, Escape shuts it, and focus goes back to what opened it. */
  function sheet(title) {
    var d = el('dialog', 'tc-phone-sheet'), h = el('header'), body = el('div', 'tc-phone-sheet-body'), from = null;
    d.setAttribute('aria-label', title);
    var x = button('', 'bcn-btn--ghost', function () { d.close(); });
    x.setAttribute('aria-label', 'Close');
    x.append(svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' })); x.firstChild.append(svg('path', { d: 'M6 6l12 12M18 6 6 18' }));
    h.append(el('h2', null, title), x);
    d.append(h, body);
    d.addEventListener('click', function (ev) { if (ev.target === d) d.close(); });
    // A press works on the page, where its answer is said: the sheet is out of the way first.
    body.addEventListener('click', function (ev) { if (ev.target.closest('button, a')) { from = null; d.close(); } }, true);
    d.addEventListener('close', function () { var b = from && from(); from = null; if (b) b.focus({ preventScroll: true }); });
    return { el: d, body: body, open: function (host, opener) { if (d.open) return; from = opener; if (d.parentNode !== host) host.append(d); d.showModal(); body.scrollTop = 0; }, close: function () { from = null; if (d.open) d.close(); } };
  }
  /** One line in a sheet that goes somewhere. */
  function sheetRow(title, note, fn) {
    var b = el('button', 'sf-row'), head = el('span', 'sf-head', title), chev = el('span', 'sf-chev', '›');
    b.type = 'button'; chev.setAttribute('aria-hidden', 'true');
    if (note) head.append(el('small', null, note));
    b.append(head, chev);
    b.addEventListener('click', fn);
    return b;
  }
  var PHONE = window.SiloPhone ? window.SiloPhone.media() : window.matchMedia ? window.matchMedia('(max-width: 760px)') : { matches: false };

  function create(o) {
    var root = el('div', 'sf');
    var details = null, others = null;      // on a phone: whose numbers show, and the sheet of everything else
    var data = { state: {}, list: [], rest: [], pending: 0 };
    var openId = null;            // whose details are showing
    var picked = {};              // finding id -> step index
    var menu = null;              // the finding whose "More" is open
    var review = null;            // { id, version, kind, sent }
    var waiting = false, next = null;      // what arrived while a review was open: drawn when it shuts
    var done = {};               // done here, though the server was not told: id -> what it was at
    var opened = {}, all = false, shown = {};      // shown: which quiet rows are unfolded

    function byId(id) { return data.list.filter(function (f) { return f.id === id; })[0] || null; }
    function stepsOf(f) { return list(f.steps).filter(function (s) { return s && s.capability; }); }
    function bestOf(f) { var s = stepsOf(f); return s.filter(function (x) { return x.recommended; })[0] || s[0] || null; }
    function stepOf(f) { return stepsOf(f)[picked[f.id]] || bestOf(f); }
    /** What to do, then what is so. With no step there is only what is so. */
    function wordsOf(f) {
      var s = bestOf(f), fields = (s && s.fields) || {};
      var act = s ? text(s.do) || (s.capability === 'create_silo_task' && text(fields.title)) || text(s.label) : '';
      return act && act !== f.headline ? { title: act, fact: f.headline } : { title: f.headline, fact: text(f.why) };
    }
    /** They have seen this version: it is not new to them any more. */
    function seen(f) {
      if (opened[f.id + '|' + f.version]) return;
      opened[f.id + '|' + f.version] = true;
      rpc('silo_finding_opened', { p_id: f.id }).catch(function () { /* it stays marked new */ });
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
      openId = null;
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
      if (next) { data = next; next = null; settle(); }
      o.work().close(false);
    }
    function leave(id) {
      closeReview();
      paint();
      var b = root.querySelector('[data-finding="' + id + '"] [data-review]') || root.querySelector('[data-finding="' + id + '"] [data-open]');
      if (b) b.focus({ preventScroll: true });
      if (waiting) { waiting = false; o.reload(); }
    }
    function backButton(f) { var b = button('Back', 'bcn-btn--ghost', function () { leave(f.id); }); b.dataset.reviewBack = ''; return b; }

    async function openReview(f, step) {
      var host = el('div', 'sf-review');
      review = { id: f.id, version: f.version, host: host };
      menu = null; seen(f);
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

    function row(title, note, stake, mark, label) {
      var b = el('button', 'sf-row');
      b.type = 'button'; b.dataset.open = '';
      var head = el('span', 'sf-head', title), small = el('small'), worth = el('span', 'sf-stake bcn-num', stake || '');
      small.append.apply(small, note);
      if (note.length) head.append(small);
      if (stake && label) worth.append(' ', el('small', null, label));
      if (mark) b.append(mark);
      b.append(head, worth);
      var chev = el('span', 'sf-chev', '›'); chev.setAttribute('aria-hidden', 'true');
      b.append(chev);
      return b;
    }
    /** "Purchasing · Worse since Mon · …" */
    function noteOf(f, fact) {
      var word = movedWord(f), out = [o.short(f.area_key)];
      if (word) out.push(' · ', el('em', word[1] ? 'sf-' + word[1] : null, word[0]));
      if (fact) out.push(' · ' + fact);
      return out;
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

    function toggle(f) {
      var on = openId === f.id;
      openId = on ? null : f.id; menu = null; closeReview();
      if (!on) seen(f);
      paint();
      var again = root.querySelector('[data-finding="' + f.id + '"] [data-open]');
      if (again) again.focus({ preventScroll: true });
    }
    function under(f) { return review && review.id === f.id ? [review.host] : [presses(f), menu === f.id ? moreMenu(f) : null]; }
    function meta(f) {
      var p = el('p', 'sf-meta'), word = movedWord(f); p.append(el('b', null, o.short(f.area_key)));
      if (word) p.append(el('em', word[1] ? 'sf-' + word[1] : null, word[0]));
      return p;
    }
    /** The product it is about, when SILO holds its photo. */
    function photoOf(f) { return list(f.records).map(o.record).filter(function (c) { return c && c.image; })[0] || null; }
    function photo(c, cls) {
      var im = el('img', cls); im.src = c.image; im.alt = c.name || ''; im.referrerPolicy = 'no-referrer';
      im.addEventListener('error', function () { var hold = im.closest('.sf-photo-side'); (hold || im).remove(); });
      return im;
    }
    function photoSide(f) {
      var c = photoOf(f);
      if (!c) return null;
      var side = el('div', 'sf-photo-side'); side.append(photo(c, 'sf-photo'));
      return side;
    }
    /** The days its stock lasts, when that is what it is about. */
    function daysOf(f) {
      var p = (f.source || {}).picture, c = photoOf(f);
      return p && p.kind === 'runway' ? P().days(p, { image: c && c.image, short: PHONE.matches }) : null;
    }
    function bigStake(s) {
      var n = el('p', 'sf-big');
      n.append(el('b', 'bcn-num', s.stake));
      if (s.label) n.append(' ', el('span', null, s.label.replace(/^in /, '')));
      return n;
    }
    function factOf(w, s) {
      var fact = el('p', 'sf-impact', w.fact ? w.fact.replace(/[.\s]+$/, '') + '.' : '');
      if (!s.stake && s.label) fact.append((w.fact ? ' ' : '') + s.label + '.');
      return fact.textContent ? fact : null;
    }
    /** The one that matters most: what to do, what is at stake, one press. */
    function leadCard(f) {
      var item = el('article', 'sf-card sf-item sf-lead'), w = wordsOf(f), s = stakeOf(f);
      item.dataset.finding = f.id;
      var side = photoSide(f), main = el('div', 'sf-lead-main'), top = el('div', 'sf-lead-top'), words = el('div'), pic = daysOf(f);
      words.append(meta(f), el('h3', null, w.title));
      top.append(words); if (s.stake) top.append(bigStake(s));
      main.append(top);
      // The squares say what the sentence says; without them it is said in words.
      var fact = factOf(w, s);
      if (fact) { if (pic) fact.classList.add('sf-said'); main.append(fact); }
      if (pic) main.append(pic);
      if (openId === f.id) main.append(body(f, true));
      main.append.apply(main, under(f).filter(Boolean));
      if (side) item.append(side);
      item.append(main);
      return item;
    }
    /** What stands at the start of a line: its picture, or the photo, or its area. */
    function markOf(f) {
      var hold = el('span', 'sf-pic'), c = photoOf(f), pic = P().of(f.source, { short: PHONE.matches });
      hold.append(pic || (c ? photo(c, 'sf-thumb') : glyph(f.area_key, o.short(f.area_key))));
      return hold;
    }
    /** Its area's own icon, the one the ring uses; a letter where it has none. */
    function glyph(key, words) {
      var d = o.icon && o.icon(key), g = el('span', 'sf-glyph', d ? null : String(words || '').slice(0, 1).toUpperCase());
      if (d) { var s = svg('svg', { viewBox: '0 0 24 24' }); s.append(svg('path', { d: d })); g.append(s); }
      g.setAttribute('aria-hidden', 'true');
      return g;
    }
    function finding(f) {
      var item = el('article', 'sf-item'), on = openId === f.id || (review && review.id === f.id), w = wordsOf(f), s = stakeOf(f);
      item.dataset.finding = f.id;
      var top = row(w.title, noteOf(f, w.fact), s.stake, markOf(f), s.label);
      top.setAttribute('aria-expanded', String(!!on));
      top.addEventListener('click', function () { toggle(f); });
      item.append(top);
      if (!on) return item;
      item.classList.add('sf-open');
      var box = el('div', 'sf-in');
      box.append(body(f)); box.append.apply(box, under(f).filter(Boolean));
      item.append(box);
      return item;
    }

    /** On a phone: what to do and what is at stake. The rest is inside it. The
     *  first one also shows its days and its press. */
    function phoneRow(f, place) {
      var lead = place === 0;
      var item = el('article', 'sf-item'), w = wordsOf(f), s = stakeOf(f), on = openId === f.id || (review && review.id === f.id);
      item.dataset.finding = f.id;
      var shot = lead && photoOf(f), hold = el('span', 'sf-pic sf-pic--photo');
      if (shot) hold.append(photo(shot, 'sf-thumb'));
      var top = row(w.title, [], s.stake, shot ? hold : markOf(f), lead ? s.label.replace(/^in |, estimate$/g, '') : '');
      top.setAttribute('aria-expanded', String(!!on));
      top.addEventListener('click', function () { details = null; toggle(f); });
      item.append(top);
      if (lead) item.classList.add('sf-first');
      if (!on && !lead) return item;
      if (on) item.classList.add('sf-open');
      var box = el('div', 'sf-in'), fact = el('p', 'sf-impact', w.fact ? w.fact.replace(/[.\s]+$/, '') + '. ' : '');
      if (s.stake && s.label) fact.append(el('b', 'bcn-num', s.stake), ' ');
      if (s.label) fact.append(s.label + '.');
      if (on) box.append(meta(f), fact);
      var pic = daysOf(f); if (pic) box.append(pic);
      if (details === f.id) box.append(body(f, !!pic));
      box.append.apply(box, under(f).filter(Boolean));
      item.append(box);
      return item;
    }

    /** `drawn`: its days and photo already stand above. */
    function body(f, drawn) {
      var src = f.source || {};
      var box = el('div', 'sf-body');
      if (f.why && wordsOf(f).fact !== f.why) box.append(el('p', 'sf-wide sf-why', f.why));
      var left = el('div'), right = el('div');
      var c = photoOf(f);
      var pic = drawn ? null : src.picture && DRAW[src.picture.kind] ? DRAW[src.picture.kind](src.picture, c && c.image) : list(src.rows).length ? o.draw(src.rows) : null;
      if (c && !drawn) left.append(photo(c, 'sf-photo'));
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

      if (review && review.id === f.id) return box;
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
      return box;
    }
    function presses(f) {
      var src = f.source || {}, step = stepOf(f), acts = el('div', 'sf-acts');
      var rec = !step && list(f.records).filter(function (r) { return o.reviewable(r); })[0];
      if (f.changing) {
        // Its step is about what it said before.
        var held = button('Reading again…', '', function () {}); held.disabled = true; acts.append(held);
      } else if (step) {
        var go = button(PRESS[step.capability] || 'Review', 'bcn-btn--primary', function () { void openReview(f, step); });
        go.dataset.review = step.capability;
        acts.append(go);
      } else if (rec) {
        var see = button(o.reviewWords(rec), 'bcn-btn--primary', function () { f.reviewRecord = rec; void openReview(f, null); });
        see.dataset.review = 'record';
        acts.append(see);
      } else if (src.open_href && o.hrefOk(src.open_href)) acts.append(pageLink(src, 'bcn-btn bcn-btn--primary'));
      if (PHONE.matches) {
        var num = button(details === f.id ? 'Hide details' : 'Details', '', function () {
          details = details === f.id ? null : f.id;
          if (details) { if (openId !== f.id) closeReview(); openId = f.id; seen(f); }
          paint();
          var same = root.querySelector('[data-finding="' + f.id + '"] [data-details]'); if (same) same.focus({ preventScroll: true });
        });
        num.dataset.details = ''; num.setAttribute('aria-expanded', String(details === f.id));
        acts.append(num);
      } else if (f.place === 1) {
        var det = button(openId === f.id ? 'Hide details' : 'Details', '', function () { toggle(f); });
        det.dataset.open = ''; det.setAttribute('aria-expanded', String(openId === f.id));
        acts.append(det);
      }
      var more = button('More', 'bcn-btn--ghost sf-more-press', function () {
        menu = menu === f.id ? null : f.id; paint();
        var again = root.querySelector('[data-finding="' + f.id + '"] [data-more]'); if (again) again.focus({ preventScroll: true });
      });
      if (PHONE.matches && openId !== f.id) return acts;
      more.dataset.more = ''; more.setAttribute('aria-expanded', String(menu === f.id));
      acts.append(more);
      return acts;
    }
    function pageLink(src, cls) {
      var a = el('a', cls, 'Open ' + o.pageName(src.open_href));
      a.href = src.open_href; a.target = '_blank'; a.rel = 'noopener';
      return a;
    }
    /* What to see first is theirs to say, here, about the thing in front of
     * them. Nothing is learned from a press they did not make. */
    function moreMenu(f) {
      var m = el('div', 'sf-menu'), src = f.source || {}, p = data.prefs, name = o.short(f.area_key).toLowerCase();
      var say = function (label, fn) { var b = el('button', null, label); b.type = 'button'; b.addEventListener('click', function () { b.disabled = true; void fn(); }); m.append(b); };
      if (p) {
        var mine = list(p.areas).filter(function (a) { return a.area === f.area_key; })[0] || {};
        var choose = function (stance) { return async function () { menu = null; try { await o.prefer(f.area_key, stance); } catch (e) { o.say(e.message, 'neg', 6000); paint(); } }; };
        if (mine.tier !== 1) say('Put ' + name + ' first', choose('first'));
        if (mine.stance !== 'fewer') say('Show fewer ' + name + ' items', choose('fewer'));
      }
      [['Not now, back tomorrow', morning(1)], ['Not now, only if it gets worse', null]].forEach(function (c) {
        say(c[0], async function () {
          try { await rpc('silo_finding_set_aside', { p_id: f.id, p_version: f.version, p_until: c[1] ? c[1].toISOString() : null }); }
          catch (e) { menu = null; o.say(e.message, 'neg', 6000); o.reload(); return; }
          f.status = 'snoozed'; f.snooze_until = c[1] ? c[1].toISOString() : null; openId = menu = null;
          paint(); o.reload();
        });
      });
      if (stepOf(f) && src.open_href && o.hrefOk(src.open_href)) m.append(pageLink(src, ''));
      return m;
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
        try { await rpc('silo_finding_bring_back', { p_id: f.id }); delete done[f.id]; f.status = 'open'; all = true; openId = f.id; paint(); }
        catch (e) { o.say(e.message, 'neg', 6000); }
        o.reload();
      });
    }
    /** Quiet work: one line and how many, unfolded where it stands. */
    function fold(key, title, rows) {
      if (!rows.length) return null;
      if (PHONE.matches) return { title: title, rows: rows };
      var d = el('details'); d.dataset.section = key; d.open = !!shown[key];
      var h = el('summary', null, title + ' '); h.append(el('i', 'bcn-num', rows.length));
      d.addEventListener('toggle', function () { shown[key] = d.open; });
      var hold = el('div', 'sf-card sf-rest'); rows.forEach(function (r) { hold.append(r); }); d.append(h, hold);
      return d;
    }

    function paint() {
      var held = root.contains(document.activeElement) ? document.activeElement : null;
      var home = held && held.closest('[data-finding]');
      var sel = home ? '[data-finding="' + home.dataset.finding + '"] ' : '';
      var word = held && held.textContent, tag = held && held.tagName;
      draw();
      if (!held || root.contains(document.activeElement)) return;
      var again = Array.prototype.filter.call(root.querySelectorAll(sel + tag), function (n) { return n.textContent === word; })[0]
        || (sel && root.querySelector(sel + '[data-open]')) || root.querySelector('h2');
      if (again) again.focus({ preventScroll: true });
    }
    /** Their own work, straight under what needs them. */
    function pickUp() { return window.SiloPickup && window.SiloPickup.section(list(data.resume)); }
    /** Everything that is not asking for a decision now. */
    function quietWork(noticed) {
      return [
        fold('follow', 'SILO is following up', data.list.filter(function (f) { return f.status === 'waiting'; }).map(function (f) {
          var a = f.acted || {}, c = list(f.read_back && f.read_back.changed);
          return quiet('dot', f.headline, [text(a.receipt), f.waiting_on && f.waiting_on !== 'you' ? 'Waiting on ' + f.waiting_on : '',
            c.length ? 'Now ' + c.map(changeWords).join(', ') : f.read_back ? 'Checked again ' + moment(f.read_back.at) + ', no change yet' : 'SILO is reading it again',
            f.check_at ? 'Back here ' + ahead(f.check_at) + ' if it is not settled' : ''].filter(Boolean).join(' · '), back(f, 'Bring back'));
        })),
        fold('aside', 'Not now', data.list.filter(function (f) { return f.status === 'snoozed'; }).map(function (f) {
          return quiet('off', f.headline, f.snooze_until ? 'Back ' + ahead(f.snooze_until) + ' ' + clock(when(f.snooze_until)) + ', sooner if it gets worse' : 'Back only if it gets worse', back(f, 'Bring back'));
        })),
        fold('also', 'Also noticed', noticed),
        fold('done', 'Done since yesterday', data.list.filter(function (f) { return f.status === 'resolved'; }).map(function (f) {
          var a = f.acted || {};
          return quiet('tick', f.done_headline || f.headline, (f.resolved_how !== 'acted' ? 'Settled without you, ' : a.receipt ? a.receipt + ' · settled ' : 'Settled ') + moment(f.resolved_at));
        }).concat(list(data.ran).map(function (x) { return quiet('tick', x.title, 'Ran by itself, ' + moment(x.at), button('Open', 'bcn-btn--ghost', x.open)); }))),
        fold('suggest', 'Suggested', list(data.suggest).map(function (x) {
          var acts = el('div', 'sf-acts');
          acts.append(button('Review', '', function () { o.control(); }), button('Not for me', 'bcn-btn--ghost', function (ev) {
            ev.currentTarget.disabled = true;
            o.decline(x.key).catch(function (e) { o.say(e.message, 'neg', 6000); });
          }));
          return quiet('off', x.title, x.why, acts);
        })),
      ].filter(Boolean);
    }
    /* The phone's home: three lines at most, and one way to all the rest. */
    function drawPhone(st, top, after, small, own, also) {
      var n = el('section', 'sf-sec'), h = el('h2', null, 'Needs you'), out = [n], unread = list(st.unread);
      n.dataset.section = 'need'; h.id = 'tc-beacon-attention'; h.tabIndex = -1;
      var rows = top.map(function (f, i) { return phoneRow(f, i); }).concat(own.map(plainRow)), over = rows.splice(3), on = openId || (review && review.id);
      // One opened from the sheet or the ring stands with the three until it is shut.
      var extra = after.concat(small).filter(function (f) { return f.id === on; })[0];
      if (extra) rows.push(phoneRow(extra));
      var ends = when(st.expires_at), soon = st.live && ends && ends - Date.now() < 2 * DAY;
      var head = el('small', unread.length || data.failed ? 'sf-neg' : null, !st.live ? 'Not checking' : data.failed ? 'Could not be read just now' : unread.length ? unread.length + ' could not be checked'
        : soon ? 'Stops checking ' + ahead(ends) : Number(st.reading) > 0 ? 'Still checking' : st.checked_at ? 'Checked ' + moment(st.checked_at) : '');
      h.append(head);
      var top3 = el('div', 'sf-top'); top3.append(h);
      if (!st.live || soon) top3.append(button(st.live ? 'Keep going' : 'Turn on', 'sf-turn', function (ev) { ev.currentTarget.disabled = true; o.keepGoing(); }));
      n.append(top3);
      if (!rows.length) n.append(el('p', 'sf-clear', Number(st.reading) > 0 || data.pending ? 'SILO is checking your business…' : unread.length || data.failed || after.length ? 'Nothing else needs you.' : 'Nothing needs you.'));
      rows.forEach(function (r) { n.append(r); });
      var open = function (f) { return sheetRow(wordsOf(f).title, [o.short(f.area_key), stakeOf(f).stake].filter(Boolean).join(' · '), function () { api.show(f.id); }); };
      var groups = [{ title: 'Also needs you', rows: after.filter(function (f) { return f !== extra; }).map(open).concat(over) }]
        .concat(list(data.ready).length ? [{ title: 'Prepared for you', rows: data.ready.map(function (x) { return sheetRow(x.title, x.note, x.open); }) }] : [])
        .concat(quietWork(small.filter(function (f) { return f !== extra; }).map(open).concat(also.map(plainRow))))
        .concat([{ title: 'Could not be checked', rows: unread.map(function (x) { return el('p', 'sf-problem', x); }) }]).filter(function (g) { return g.rows.length; });
      var count = groups.reduce(function (t, g) { return t + g.rows.length; }, 0), notes = list(data.notes);
      if (count || notes.length) {
        var b = el('button', 'sf-else', 'Everything else'); b.type = 'button'; b.setAttribute('aria-haspopup', 'dialog');
        if (count) b.append(el('i', 'bcn-num', count));
        var chev = el('span', 'sf-chev', '›'); chev.setAttribute('aria-hidden', 'true'); b.append(chev);
        b.addEventListener('click', function () { others.open(o.host(), function () { return root.querySelector('.sf-else'); }); });
        n.append(b);
      }
      others = others || sheet('Everything else');
      var inside = others.body.contains(document.activeElement);
      others.body.replaceChildren.apply(others.body, groups.map(function (g) {
        var s = el('section'); s.append(el('h3', null, g.title)); g.rows.forEach(function (r) { s.append(r); }); return s;
      }).concat(notes.map(function (x) { return el('p', 'sf-quiet', x); })));
      if (inside) others.el.querySelector('header button').focus();
      var mine = pickUp(); if (mine) out.push(mine);
      root.replaceChildren.apply(root, out);
    }
    /** A check the page runs itself, or a run that did not finish. */
    function plainRow(r) {
      var mark = el('span', 'sf-pic'); mark.append(glyph(r.icon, r.area));
      var b = row(r.headline, [r.area + (r.label ? ' · ' + r.label : '')], '', mark);
      b.dataset.beaconQueueCheck = r.key;
      b.addEventListener('click', r.open);
      var item = el('article', 'sf-item'); item.append(b);
      return item;
    }
    function draw() {
      var st = data.state || {};
      var need = data.list.filter(function (f) { return f.status === 'open'; });
      var top = need.filter(function (f) { return f.place; }).sort(function (a, b) { return a.place - b.place; });
      var after = need.filter(function (f) { return !f.place && f.clears !== false; });
      // What has no step, or is too small to raise, is said once and counted.
      var small = need.filter(function (f) { return f.clears === false; });
      // While the background is off the page's own checks are all there is.
      var own = data.rest.filter(function (r) { return r.first || !st.live; }), also = data.rest.filter(function (r) { return !r.first && st.live; });
      if (openId && !need.some(function (f) { return f.id === openId; }) && !review) openId = null;
      if (PHONE.matches) return drawPhone(st, top, after, small, own, also);
      if (others) others.close();
      var out = [], n = el('section', 'sf-sec'), h = el('h2', null, 'Needs you');
      n.dataset.section = 'need'; h.id = 'tc-beacon-attention'; h.tabIndex = -1;
      if (st.live && st.checked_at) h.append(el('small', null, 'Checked ' + moment(st.checked_at)));
      n.append(h);
      var rows = top.slice(1).map(finding).concat(own.map(plainRow));
      if (top.length) n.append(leadCard(top[0]));
      else if (!rows.length) {
        var reading = Number(st.reading) > 0 || data.pending;
        n.append(el('div', 'sf-card sf-none', reading ? 'SILO is checking your business…' : list(st.unread).length || after.length ? 'Nothing else needs you.' : 'Nothing needs you.'));
      }
      if (rows.length || after.length) {
        var card = el('div', 'sf-card sf-rest');
        rows.concat(all ? after.map(finding) : []).forEach(function (r) { card.append(r); });
        if (after.length) {
          var b = el('button', 'sf-all', all ? 'Show the top three' : after.length + ' more'); b.type = 'button';
          b.setAttribute('aria-expanded', String(all));
          b.addEventListener('click', function () { all = !all; if (!all && after.some(function (f) { return f.id === openId; })) openId = null; paint(); var a = root.querySelector('.sf-all'); if (a) a.focus({ preventScroll: true }); });
          card.append(b);
        }
        n.append(card);
      }
      if (Number(st.reading) > 0 && (top.length || rows.length)) n.append(el('p', 'sf-quiet', 'SILO is still checking the rest.'));
      if (list(st.unread).length) n.append(el('p', 'sf-problem', 'Could not be checked: ' + list(st.unread).slice(0, 4).join(', ') + (st.unread.length > 4 ? ' and ' + (st.unread.length - 4) + ' more' : '')));
      if (data.failed) n.append(el('p', 'sf-problem', 'What SILO found could not be read just now.'));
      out.push(n);
      var mine = pickUp(); if (mine) out.push(mine);
      var ends = when(st.expires_at);
      if (!st.live || (ends && ends - Date.now() < 2 * DAY)) {
        var k = el('section', 'sf-sec'), c = el('div', 'sf-card');
        c.append(quiet('off', st.live ? 'SILO stops checking ' + ahead(ends) : 'SILO is not checking while you are away', '', button(st.live ? 'Keep going' : 'Turn on', '', function (ev) { ev.currentTarget.disabled = true; o.keepGoing(); })));
        k.dataset.section = 'grant'; k.append(c);
        out.push(k);
      }
      var folds = quietWork(small.map(finding).concat(also.map(plainRow)));
      if (folds.length) { var q = el('div', 'sf-card sf-folds'); q.append.apply(q, folds); out.push(q); }
      root.replaceChildren.apply(root, out);
    }

    // Turned, or the window narrowed: the same item stays open on the other
    // layout, and a review in progress moves there with what was typed in it.
    if (PHONE.addEventListener) PHONE.addEventListener('change', function () {
      var f = byId(review ? review.id : openId), held = document.activeElement;
      if (f && !f.place) { if (f.clears === false) shown.also = true; else all = true; }
      if (f && !review) { if (PHONE.matches) details = f.id; else if (details !== f.id && f.place === 1) openId = null; }
      paint();
      if (held && held !== document.activeElement && root.contains(held)) held.focus({ preventScroll: true });
    });
    var api = {
      el: root,
      /** New facts. An open review is never redrawn under someone's hands. */
      update: function (d) {
        if (review) { next = d; waiting = true; return; }
        data = d;
        settle();
        paint();
      },
      busy: function () { return !!review; },
      /** From the ring: this one, open, wherever it was folded. */
      show: function (id) {
        var f = byId(id); if (!f || review) return;
        if (!f.place && !PHONE.matches) { if (f.clears === false) shown.also = true; else all = true; }
        openId = details = id; seen(f); paint();
        var it = root.querySelector('[data-finding="' + id + '"]');
        if (it) { it.scrollIntoView({ block: 'nearest' }); it.querySelector('[data-open]').focus({ preventScroll: true }); }
      },
    };
    return api;
  }

  window.SiloFindings = Object.freeze({ create: create, sheet: sheet, sheetRow: sheetRow, _factLine: factLine, _picture: DRAW });
})();
