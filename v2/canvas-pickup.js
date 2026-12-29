/* What this person was last working on, for the canvas home.
 *
 * SILO keeps no record of what someone last opened, so this is what they last
 * WORKED on: a chat by its last question, a dashboard by its last change, and
 * a build by the last version they made themselves. silo_builds.updated_at is
 * not used for the date: a scheduled run moves it, and a run is not the person.
 *
 *   load(db, companyId, userId) -> [{ kind, id, title, at }], newest first
 *   merge(open, chats, saved)   -> the three to show: what is not saved, then the newest
 *   section(items)              -> its element, or null when there is nothing */
(function () {
  'use strict';
  var SHOWN = 3;
  var WORDS = { chat: 'Chat', board: 'Board', tracker: 'Tracker' };
  var ICON = {
    chat: 'M4 5h16v11H10l-5 4v-4H4z',
    board: 'M4 4h16v16H4zM4 9h16M10 9v11',
    tracker: 'M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1',
  };
  var newest = function (a, b) { return String(b.at) > String(a.at) ? 1 : String(b.at) < String(a.at) ? -1 : 0; };
  var iso = function (v) { var d = new Date(v); return isNaN(d) ? '' : d.toISOString(); };

  async function load(db, companyId, userId) {
    var mine = function (table, cols) { return db.from(table).select(cols).eq('company_entity_id', companyId).eq('created_by', userId); };
    var got = await Promise.all([
      mine('silo_builds', 'id, title, created_at').order('updated_at', { ascending: false }).limit(100),
      // A version made by a scheduled run carries nobody's name.
      mine('silo_build_versions', 'build_id, created_at').order('created_at', { ascending: false }).limit(200),
      mine('dashboards_v', 'id, name, updated_at').order('updated_at', { ascending: false }).limit(SHOWN),
    ]);
    // Without its versions a build's date would be a guess, so none is shown.
    var bad = got.filter(function (r) { return r.error; })[0];
    if (bad) throw bad.error;
    var last = {};
    (got[1].data || []).forEach(function (v) { if (!last[v.build_id] || iso(v.created_at) > last[v.build_id]) last[v.build_id] = iso(v.created_at); });
    var builds = (got[0].data || []).map(function (b) { return { kind: 'board', id: b.id, title: b.title, at: last[b.id] || iso(b.created_at), build: true }; }).sort(newest).slice(0, SHOWN);
    if (builds.length) {
      var kinds = await mine('silo_builds', 'id, spec').in('id', builds.map(function (b) { return b.id; }));
      (kinds.data || []).forEach(function (k) {
        if (!((k.spec && k.spec.blocks) || []).some(function (x) { return x && x.type === 'grid'; })) return;
        builds.forEach(function (b) { if (b.id === k.id) b.kind = 'tracker'; });
      });
    }
    return builds.concat((got[2].data || []).map(function (d) { return { kind: 'board', id: d.id, title: d.name, at: iso(d.updated_at) }; })).sort(newest);
  }

  function dayOf(at) {
    var d = new Date(at), now = new Date();
    if (isNaN(d)) return '';
    if (d.toDateString() === now.toDateString()) return 'Today';
    return d.toLocaleDateString('en-US', d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
  }
  /** `open`: what is in front of them now, in order; each may name the saved
   *  item it is a copy of (`of`), which is then not said twice. */
  function merge(open, chats, saved) {
    var held = open.map(function (x) { return x.of; }).filter(Boolean);
    var rest = (chats || []).map(function (c) { return { kind: 'chat', id: c.id, title: c.title, at: iso(c.updated_at) }; }).concat(saved || [])
      .filter(function (x) { return held.indexOf(x.id) < 0; }).sort(newest);
    return open.concat(rest).slice(0, SHOWN).map(function (x) {
      return { key: x.key || x.kind + ':' + x.id, kind: x.kind, id: x.id, build: x.build, title: x.title || 'Untitled', note: WORDS[x.kind] + (x.note || dayOf(x.at) ? ' · ' + (x.note || dayOf(x.at)) : ''), open: x.open };
    });
  }

  function section(items) {
    if (!items || !items.length) return null;
    var el = function (tag, cls, words) { var n = document.createElement(tag); if (cls) n.className = cls; if (words) n.textContent = words; return n; };
    var s = el('section', 'sf-sec tc-pickup'), h = el('h2', null, 'Pick up where you left off'), card = el('div', 'tc-pickup-card');
    s.dataset.section = 'resume'; h.id = 'tc-pickup-title'; s.setAttribute('aria-labelledby', h.id);
    items.forEach(function (x) {
      var b = el('button', 'tc-pickup-row'), mark = el('span', 'tc-pickup-mark'), words = el('span', 'tc-pickup-words', x.title), go = el('span', 'sf-chev', '›');
      b.type = 'button'; b.dataset.pickup = x.key;
      mark.setAttribute('aria-hidden', 'true'); go.setAttribute('aria-hidden', 'true');
      var NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
      svg.setAttribute('viewBox', '0 0 24 24'); path.setAttribute('d', ICON[x.kind] || ICON.board); svg.append(path); mark.append(svg);
      words.append(el('small', null, x.note));
      b.append(mark, words, go);
      b.addEventListener('click', x.open);
      card.append(b);
    });
    s.append(h, card);
    return s;
  }

  window.SiloPickup = Object.freeze({ load: load, merge: merge, section: section });
})();
