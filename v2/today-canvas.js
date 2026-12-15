/* /v2/today.html — Today as one canvas where SILO and the team move the
 * business forward together.
 *
 * Blake, 2026-12-13: "this capability shouldn't all be trained skill for
 * skill. Be generative", "just cause silo has status on item etc doesn't make
 * it the Bible for reality", and "Just want agent and human working together
 * moving things forward". Plan: https://claude.ai/artifact/KGw7Ss4qPf71kYx4jNqhzr
 *
 * WHERE EVERY WORD COMES FROM. public.silo_today_checks (one declared SELECT a
 * check), public.silo_record_types (one declared card query a record type),
 * public.silo_today_marks (what people decided or set SILO watching), the
 * existing silo_action_capabilities and silo_action_history, and the existing
 * card path in the silo-action-run function. Migration 20261213090000. Every
 * read runs through chat_run_readonly_query as whoever opened the page, so RLS
 * is the tenant boundary and the page costs no model call.
 *
 * NOTHING HERE IS WRITTEN STORY BY STORY. A check answers with header columns
 * (headline, stake_usd, stake_label, forecast, as_of, records, watch,
 * open_href) and the columns of one picture SHAPE; the page picks the picture
 * from the columns. A record a story names gets its card from its type's own
 * query. What SILO can do about a record is whatever silo_action_capabilities
 * row acts on that record type's table. None of it knows a company.
 *
 * STAKE IS WHAT ACTING COULD SAVE IN THE NEXT 30 DAYS. A check with no stake
 * (a trend, a flow of bills) ranks after every check that has one. The lead is
 * the biggest stake, and nothing else.
 *
 * WHAT A PRESS DOES. "Prepare" asks silo-action-run for a draft card and
 * changes nothing. "Approve" approves and runs that card, exactly as Ask SILO
 * does. "Leave it" writes a decision mark: the story goes quiet until its
 * `watch` value moves, then comes back saying so. After an action is done the
 * page writes a watch mark, and In motion says whether the story has moved
 * since.
 */
(function () {
  'use strict';

  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // One of SILO's own v2 pages, in a folder or not, and nothing else.
  var HREF_OK = /^\/v2\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.html(\?[A-Za-z0-9=&_.%-]*)?$/;
  var IMG_OK = /^https:\/\/[A-Za-z0-9.-]+\/[^\s"'<>]*$/;
  var KEY_CAP = 20;         // record keys a card query is handed per type
  var NS = 'http://www.w3.org/2000/svg';

  // The header every check answers with. A check missing one is COUNTED as
  // broken, never drawn with blanks.
  var HEADER = ['headline', 'watch'];

  // Picture by the shape of the answer. First match wins; the columns are the
  // whole contract, so a new check needs no new code to be drawn.
  var SHAPES = [
    { name: 'runway', cols: ['day', 'units', 'stock_left'] },
    { name: 'depth', cols: ['day', 'pct', 'last_year_pct'] },
    { name: 'pace', cols: ['day', 'value', 'last_year'] },
    { name: 'calendar', cols: ['day', 'amount'] },
    { name: 'match', cols: ['left_label', 'right_label', 'value'] },
    { name: 'compare', cols: ['label', 'value', 'last_year'] },
    { name: 'cover', cols: ['label', 'days_left'] }
  ];

  var S = {
    db: null, company: null, root: null, functionsUrl: '',
    checks: [], entries: {}, types: {}, caps: [], marks: [], cards: {},
    history: [], drafts: {}, userId: null, anonKey: '', readAt: null, linking: false,
    areas: [], focus: null, mode: 'story', cur: null, gap: null, lastId: null, lastLive: null,
    handoffs: {}, hand: {}, pick: {},
    loops: {}, loopData: {}, loopSel: {}, loopActs: {}, loopMoved: {},
    pulses: {}, pulseData: {},
    workHref: null
  };
  var LOOP = function () { return window.SiloTodayLoop || null; };
  var STAGES = function () { return window.SiloTodayStages || null; };
  var RING = function () { return window.SiloTodayRing || null; };

  /* ------------------------------------------------------------------ util */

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
  function has(row, col) { return !!row && Object.prototype.hasOwnProperty.call(row, col); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
  function money(v) {
    var n = num(v);
    return n === null ? '' : '$' + Math.round(n).toLocaleString('en-US');
  }
  function short(v) {
    var n = num(v);
    if (n === null) return '';
    var a = Math.abs(n);
    if (a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (a >= 1e3) return Math.round(n / 1e3) + 'k';
    return String(Math.round(n));
  }
  function hrefOk(href) {
    return typeof href === 'string' && HREF_OK.test(href) && href.indexOf('..') < 0;
  }
  function embedSrc(href) {
    if (window.__SILO_EMBED__ && typeof window.__SILO_EMBED__.appendEmbedParam === 'function') {
      return window.__SILO_EMBED__.appendEmbedParam(href);
    }
    try {
      var u = new URL(href, window.location.origin);
      if (u.origin !== window.location.origin) return href;
      u.searchParams.set('embed', '1');
      return u.pathname + u.search + u.hash;
    } catch (e) { return href; }
  }
  function openWork(href) {
    if (!hrefOk(href)) return;
    S.workHref = href;
    var go = function () { render(); };
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (document.startViewTransition && !calm) {
      var t = document.startViewTransition(go);
      if (t && t.ready) t.ready.catch(function () {});
    } else go();
  }
  function closeWork() {
    if (!S.workHref) return;
    S.workHref = null;
    var go = function () { render(); };
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (document.startViewTransition && !calm) {
      var t = document.startViewTransition(go);
      if (t && t.ready) t.ready.catch(function () {});
    } else go();
  }
  function dayLabel(d) {
    var t = new Date(String(d).slice(0, 10) + 'T12:00:00');
    return isNaN(t) ? String(d) : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  function ago(ts) {
    var t = new Date(ts).getTime();
    if (!isFinite(t)) return '';
    var m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60);
    if (h < 48) return h + (h === 1 ? ' hour ago' : ' hours ago');
    return Math.round(h / 24) + ' days ago';
  }
  /* The page's own name, as the sidebar and "Jump to" say it; the file name
   * only when the nav does not know the page. */
  function pageName(href) {
    var path = String(href).split('?')[0];
    var nav = window.SiloNav || {};
    var lists = Object.keys(nav).map(function (k) { return nav[k]; }).filter(Array.isArray);
    for (var l = 0; l < lists.length; l++) {
      for (var i = 0; i < lists[l].length; i++) {
        var it = lists[l][i];
        if (it && it.href === path && (it.label || it.title)) return it.label || it.title;
      }
    }
    var f = path.split('/').pop().replace(/\.html$/, '');
    return f.replace(/[-_]+/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  /* ------------------------------------------------------------------- SQL */

  function companyLiteral() {
    var id = S.company && S.company.id;
    if (!id || !UUID.test(String(id))) throw new Error('No active company');
    return "'" + id + "'::uuid";
  }
  function fill(query) {
    return String(query).split('{{company}}').join(companyLiteral());
  }
  /* The keys a card query reads, as one text[] literal. Every quote doubled,
   * no backslash escapes (standard_conforming_strings), capped in count and
   * length: the value is a record's NAME, which a person typed somewhere. */
  function keysLiteral(keys) {
    var list = keys.slice(0, KEY_CAP).map(function (k) {
      return "'" + String(k).slice(0, 200).split("'").join("''") + "'";
    });
    return 'array[' + list.join(', ') + ']::text[]';
  }
  async function run(query) {
    var r = await S.db.rpc('chat_run_readonly_query', { query: query, p_offset: 0 });
    if (r.error) throw new Error(r.error.message || 'Query failed');
    if (!Array.isArray(r.data)) throw new Error('Unexpected response');
    // A full page is a TRUNCATED answer, and a truncated story is a wrong one.
    if (r.data.length >= 1000) throw new Error('Check returned a full page');
    return r.data;
  }

  /* ---------------------------------------------------------- the contract */

  function shapeOf(row) {
    for (var i = 0; i < SHAPES.length; i++) {
      var ok = SHAPES[i].cols.every(function (c) { return has(row, c); });
      if (ok) return SHAPES[i].name;
    }
    return 'table';
  }
  function keeps(rows) {
    if (!rows.length) return true;              // nothing to say: it drops off
    return HEADER.every(function (c) { return has(rows[0], c) && rows[0][c] !== null && rows[0][c] !== ''; });
  }
  function recordsOf(row) {
    var r = row && row.records;
    if (typeof r === 'string') { try { r = JSON.parse(r); } catch (e) { r = null; } }
    if (!Array.isArray(r)) return [];
    return r.filter(function (x) { return x && typeof x.type === 'string' && x.key !== null && x.key !== undefined && String(x.key) !== ''; })
      .map(function (x) { return { type: x.type, key: String(x.key) }; });
  }

  /* ----------------------------------------------------------------- marks */

  function openMark(checkKey, kind) {
    for (var i = 0; i < S.marks.length; i++) {
      var m = S.marks[i];
      if (m.check_key === checkKey && m.kind === kind && !m.cleared_at) return m;
    }
    return null;
  }
  /* A decision holds while the check's own `watch` value is the one it was
   * made against. Once that value moves the story comes back -- reopened, and
   * saying so -- because the facts it was decided on are no longer the facts. */
  function decisionState(entry) {
    var m = openMark(entry.check.check_key, 'decision');
    if (!m) return null;
    var now = String(entry.rows[0].watch);
    return { mark: m, holds: m.watch_value === now };
  }

  /* ---------------------------------------------------------------- loading */

  async function loadAll() {
    var res = await Promise.all([
      S.db.from('silo_today_checks').select('check_key, area_key, title, slot, origin, query').eq('active', true).order('slot'),
      S.db.from('silo_record_types').select('record_type, company_entity_id, label, target_table, card_query').eq('active', true),
      S.db.from('silo_action_capabilities').select('capability, noun, target_table, record_write, active').eq('active', true),
      S.db.from('silo_today_marks').select('id, check_key, kind, watch_value, note, action_id, created_by, created_at, cleared_at')
        .is('cleared_at', null).order('created_at', { ascending: false }).limit(200),
      S.db.from('silo_board_areas').select('area_key, label, open_href, slot').eq('active', true).order('slot'),
      S.db.from('silo_today_event_sources').select('table_name, area_key, noun, nouns').eq('active', true),
      S.db.from('silo_area_loops').select('area_key, company_entity_id, stages_query, items_query').eq('active', true),
      S.db.from('silo_today_pulses').select('area_key, company_entity_id, query, slot').eq('active', true).order('slot'),
      S.db.from('silo_area_handoffs').select('from_area, to_area, company_entity_id, query').eq('active', true),
      S.company && S.company.id
        ? S.db.from('company_settings').select('logo_url').eq('company_entity_id', S.company.id).maybeSingle()
        : Promise.resolve({ data: null })
    ]);
    if (res[0].error) throw new Error(res[0].error.message || 'Checks could not be read');
    S.checks = res[0].data || [];
    // A workspace's own type overrides the shipped one of the same name.
    S.types = {};
    (res[1].data || []).forEach(function (t) {
      var cur = S.types[t.record_type];
      if (!cur || (t.company_entity_id && !cur.company_entity_id)) S.types[t.record_type] = t;
    });
    S.caps = (res[2].data || []).filter(function (c) { return c && c.target_table; });
    S.marks = res[3].data || [];
    // The areas only name and place the loop; without them every story is
    // still drawn, filed under Other.
    S.areas = (res[4] && !res[4].error ? (res[4].data || []) : []).slice()
      .sort(function (a, b) { return (a.slot || 0) - (b.slot || 0); });
    // What a live event's table is called; an unknown table is never announced.
    S.sources = {};
    ((res[5] && !res[5].error && res[5].data) || []).forEach(function (r) { if (r && r.table_name) S.sources[r.table_name] = r; });
    // An area's own loop of stages; a workspace's row overrides the shipped one.
    // Before the table exists (between a merge and its apply) there are none,
    // and pressing an area does what it did before.
    S.loops = {};
    ((res[6] && !res[6].error && res[6].data) || []).forEach(function (r) {
      if (!r || !r.area_key) return;
      var cur = S.loops[r.area_key];
      if (!cur || (r.company_entity_id && !cur.company_entity_id)) S.loops[r.area_key] = r;
    });
    // Live figures (today's sales); a workspace's row overrides the shipped
    // one. None before the table exists: the band is simply not drawn.
    S.pulses = {};
    ((res[7] && !res[7].error && res[7].data) || []).forEach(function (r) {
      if (!r || !r.area_key) return;
      var cur = S.pulses[r.area_key];
      if (!cur || (r.company_entity_id && !cur.company_entity_id)) S.pulses[r.area_key] = r;
    });
    // The cycle's hand-offs; a workspace's row overrides the shipped one. None
    // before the table exists: every pair is then a plain line.
    S.handoffs = {};
    S.hand = {};
    ((res[8] && !res[8].error && res[8].data) || []).forEach(function (r) {
      if (!r || !r.from_area || !r.to_area) return;
      var k = r.from_area + '>' + r.to_area;
      var cur = S.handoffs[k];
      if (!cur || (r.company_entity_id && !cur.company_entity_id)) S.handoffs[k] = r;
    });
    // The workspace's own logo (Workspace Settings) marks where its cycle
    // starts. Only an https address is drawn.
    var lg = res[9] && !res[9].error && res[9].data && res[9].data.logo_url;
    S.logo = typeof lg === 'string' && /^https:\/\/[^\s"'<>]+$/.test(lg) ? lg : null;
    try {
      var h = await S.db.rpc('silo_action_history', { p_since: new Date(Date.now() - 7 * 864e5).toISOString(), p_limit: 8 });
      S.history = Array.isArray(h.data) ? h.data : [];
    } catch (e) { S.history = []; }
  }

  function runChecks() {
    S.entries = {};
    S.readAt = new Date();
    return Promise.all(S.checks.map(runOne));
  }
  function runOne(check) {
    {
      var entry = { check: check, rows: [], pending: true, failed: false, broken: false, shape: null };
      S.entries[check.check_key] = entry;
      var q;
      try { q = fill(check.query); } catch (e) { entry.pending = false; entry.failed = true; return null; }
      return run(q).then(function (rows) {
        entry.pending = false;
        if (!keeps(rows)) { entry.broken = true; return; }
        entry.rows = rows;
        entry.shape = rows.length ? shapeOf(rows[0]) : null;
        render();
      }, function () {
        // One check that cannot run never takes the page down with it.
        entry.pending = false;
        entry.failed = true;
        render();
      });
    }
  }

  /* ------------------------------------------------------------------ live */

  /* SILO writes land here as they happen (silo_today_events, one content-free
   * row per write statement on a watched table). Each burst becomes ONE banner
   * per table and writer, the area's node pulses, and only that area's checks
   * re-read: as the reader, so what the page then shows is still RLS's. */
  var LIVE_MS = 1500;
  function subscribeLive() {
    if (!S.db || typeof S.db.channel !== 'function' || !S.company) return;
    try {
      S.channel = S.db.channel('silo-today-' + S.company.id)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'silo_today_events',
          filter: 'company_entity_id=eq.' + S.company.id }, function (msg) { onEvent(msg && msg.new); })
        .subscribe(function (status) {
          S.live = status === 'SUBSCRIBED';
          renderClock();
        });
    } catch (e) { S.live = false; }
  }
  function onEvent(ev) {
    if (!ev || String(ev.company_entity_id) !== String(S.company.id)) return;
    var src = S.sources[ev.table_name];
    var n = Number(ev.row_count);
    if (!src || !(n > 0)) return;
    var k = ev.table_name + '|' + ev.op + '|' + (ev.by_person ? 1 : 0);
    var q = S.liveQ || (S.liveQ = {});
    var cur = q[k] || (q[k] = { src: src, op: ev.op, person: !!ev.by_person, n: 0, area: ev.area_key || src.area_key });
    cur.n += n;
    if (RING()) RING().ping(cur.area);
    clearTimeout(S.liveT);
    S.liveT = setTimeout(flushLive, LIVE_MS);
  }
  function liveText(b) {
    var n = b.n.toLocaleString('en-US'), what = b.n === 1 ? b.src.noun : b.src.nouns;
    if (b.person) return n + ' ' + what + (b.op === 'insert' ? ' added' : ' updated');
    return b.op === 'insert' ? 'A sync brought in ' + n + ' ' + what : 'A sync updated ' + n + ' ' + what;
  }
  function flushLive() {
    var q = S.liveQ || {};
    S.liveQ = {};
    var areas = {};
    Object.keys(q).forEach(function (k) {
      var b = q[k];
      areas[b.area] = true;
      S.lastLive = { text: liveText(b), at: Date.now() };
      // An area with live figures announces what moved in them instead
      // ("+3 orders · +$214 net sales"), once its pulse has re-read.
      if (S.pulses[b.area]) return;
      if (LOOP() && LOOP().showLive) {
        LOOP().showLive({ title: isArea(b.area) ? areaLabel(b.area) : 'SILO', text: liveText(b),
          go: isArea(b.area) ? function () { go('area', b.area); } : null });
      }
    });
    rerunAreas(areas);
  }
  async function rerunAreas(areas) {
    Object.keys(areas).forEach(function (a) { if (S.loopData[a]) runLoop(a); });
    Object.keys(areas).forEach(function (a) { if (S.pulses[a]) runPulse(a, true); });
    Object.keys(S.handoffs).forEach(function (k) {
      var d = S.handoffs[k];
      if (areas[d.from_area] || areas[d.to_area]) runHandoff(k);
    });
    renderClock();
    var list = S.checks.filter(function (c) { return areas[c.area_key]; });
    if (!list.length) return;
    // Never on top of a read already running: try again once it is done.
    if (S.reading) { setTimeout(function () { rerunAreas(areas); }, 1000); return; }
    S.reading = true;
    try {
      await Promise.all(list.map(runOne));
      announce();
      render();
      await loadCards();
    } finally {
      S.reading = false;
    }
  }

  /* ------------------------------------------------------- live figures */

  /* A pulse is a declared SELECT whose rows are figures (label, value,
   * format, note, at, banner_word). It re-reads when a live event lands in
   * its area; a figure that moved ticks in place, and with a banner_word the
   * move is announced. The first read announces nothing: a page opening is
   * not news. A read that fails keeps the last figures and says so. */
  function pulseOrder() {
    return Object.keys(S.pulses).sort(function (a, b) { return (S.pulses[a].slot || 0) - (S.pulses[b].slot || 0); });
  }
  // num(null) is 0: a figure nobody read must never become one.
  function fig(v) { return v === null || v === undefined || v === '' ? null : num(v); }
  function fmtFigure(v, format) {
    var n = fig(v);
    if (n === null) return '—';
    return format === 'usd' ? money(n) : Math.round(n).toLocaleString('en-US');
  }
  function fmtDelta(d, format) {
    var sign = d > 0 ? '+' : '−', a = Math.abs(d);
    return sign + (format === 'usd' ? '$' + Math.round(a).toLocaleString('en-US') : Math.round(a).toLocaleString('en-US'));
  }
  function runPulse(area, announceIt) {
    var def = S.pulses[area];
    if (!def) return null;
    var prev = S.pulseData[area];
    var q;
    try { q = fill(def.query); } catch (e) { return null; }
    var d = { rows: prev ? prev.rows : [], ticks: {}, failed: false, pending: !prev };
    S.pulseData[area] = d;
    return run(q).then(function (rows) {
      if (S.pulseData[area] !== d) return;
      rows = (rows || []).filter(function (r) { return r && r.label; });
      var was = {};
      ((prev && prev.rows) || []).forEach(function (r) { was[r.label] = r; });
      var said = [];
      rows.forEach(function (r) {
        var o = was[r.label], a = fig(r.value), b = o ? fig(o.value) : null;
        if (!o || a === null || b === null || Math.abs(a - b) < 0.5) return;
        d.ticks[r.label] = fmtDelta(a - b, r.format);
        if (r.banner_word) said.push(d.ticks[r.label] + ' ' + r.banner_word);
      });
      d.rows = rows;
      d.pending = false;
      d.at = new Date();
      if (announceIt && prev && said.length) S.lastLive = { text: (isArea(area) ? areaLabel(area) + ': ' : '') + said.join(' · '), at: Date.now() };
      if (announceIt && prev && said.length && LOOP() && LOOP().showLive) {
        LOOP().showLive({ title: isArea(area) ? areaLabel(area) : 'SILO', text: said.join(' · '),
          go: isArea(area) ? function () { go('area', area); } : null });
      }
      renderPulse();
      render();
    }, function () {
      if (S.pulseData[area] !== d) return;
      d.failed = true;
      d.pending = false;
      renderPulse();
    });
  }
  function runPulses() { return Promise.all(pulseOrder().map(function (a) { return runPulse(a, false); })); }
  // The figure an area's node carries on the loop: its pulse's first row.
  function figureOf(area) {
    var d = S.pulseData[area];
    var r = d && !d.failed && d.rows[0];
    return r && fig(r.value) !== null ? fmtFigure(r.value, r.format) : null;
  }
  function renderPulse() {
    var host = S.root && S.root.querySelector('[data-pulse]');
    if (!host) return;
    host.textContent = '';
    var anyStale = pulseOrder().some(function (a) { var d = S.pulseData[a]; return d && d.failed; });
    host.className = 'bcn-kpi-band tc-pulse' + (anyStale ? ' tc-pulse--stale' : '');
    var areas = pulseOrder().filter(function (a) { var d = S.pulseData[a]; return d && (d.rows.length || d.failed); });
    host.hidden = !areas.length;
    areas.forEach(function (area) {
      var d = S.pulseData[area];
      d.rows.forEach(function (r) {
        var note = r.note ? String(r.note) : '';
        if (r.at && r.banner_word && !note) note = 'updated ' + ago(r.at);
        var kpi = el('div', 'bcn-kpi' + (d.failed ? ' tc-kpi--stale' : ''));
        kpi.setAttribute('data-pulse-area', area);
        kpi.appendChild(el('div', 'bcn-kpi-label', (isArea(area) ? areaLabel(area) + ' · ' : '') + r.label));
        kpi.appendChild(el('div', 'bcn-kpi-value bcn-mono', fmtFigure(r.value, r.format)));
        var t = d.ticks[r.label];
        if (t) {
          var del = el('div', 'bcn-kpi-delta bcn-mono tc-tick' + (t.charAt(0) === '+' ? ' bcn-kpi-delta--pos' : ' bcn-kpi-delta--neg tc-tick--neg'), t);
          kpi.appendChild(del);
        } else if (d.failed) {
          kpi.appendChild(el('div', 'bcn-kpi-delta bcn-mono', 'stale'));
        }
        if (note) kpi.appendChild(el('div', 'tc-fig-n', note));
        host.appendChild(kpi);
      });
      if (d.failed && !d.rows.length) {
        host.appendChild(el('div', 'tc-fig-n tc-fig-n--bad', 'Could not be read just now.'));
      } else if (d.failed && d.rows.length) {
        host.appendChild(el('div', 'tc-fig-n tc-fig-n--bad', 'Could not be read just now; these are the last figures read.'));
      }
    });
    fit();
  }

  /* ------------------------------------------------- loops inside loops */

  /* An area's own loop: its stages and its stuck records, read as the reader
   * from the area's silo_area_loops row. A second read of the same loop is
   * compared with the first, and a stage whose count moved pulses: that is
   * the work moving, live. */
  function runLoop(area) {
    var def = S.loops[area];
    if (!def || !STAGES()) return null;
    var prev = S.loopData[area];
    var d = S.loopData[area] = { model: prev && prev.model, pending: true, failed: false, moved: [], at: null };
    var q1, q2;
    try { q1 = fill(def.stages_query); q2 = fill(def.items_query); } catch (e) { d.pending = false; d.failed = true; render(); return null; }
    return Promise.all([run(q1), run(q2)]).then(function (out) {
      if (S.loopData[area] !== d) return;            // a newer read took over
      var m = STAGES().model(out[0], out[1]);
      d.moved = prev && prev.model ? STAGES().diff(prev.model, m) : [];
      // A move stays marked for a few seconds, whatever re-reads follow it.
      if (d.moved.length) S.loopMoved[area] = { list: d.moved, until: Date.now() + 6000 };
      d.model = m;
      d.pending = false;
      d.at = new Date();
      // A record acted on in place leaves its row once the read shows it moved.
      Object.keys(S.loopActs).forEach(function (k) {
        var a = S.loopActs[k];
        if (a.area === area && a.state === 'done') delete S.loopActs[k];
      });
      render();
    }, function () {
      if (S.loopData[area] !== d) return;
      d.pending = false;
      d.failed = true;
      render();
    });
  }

  function loopEntry(area, item) {
    return { check: { check_key: 'loop.' + String(area).replace(/[^a-z0-9_.]/g, '_').slice(0, 50), title: areaLabel(area) },
      rows: [{ watch: item.stage + '|' + item.key }] };
  }

  /* What can be done to one stuck record, right where it is listed: whatever
   * silo_action_capabilities can do to its record type's table. The draft and
   * the approval are the same card path as In motion. */
  function itemActions(area, item) {
    var box = el('div', 'ts-acts');
    if (!item.type || item.key === null) return box;
    capsFor({ type: item.type, key: item.key }).slice(0, 3).forEach(function (cap, i) {
      var k = cap.capability + '|' + item.key;
      var offer = S.loopActs[k];
      var d = offer && S.drafts[offer.key];
      if (!d) {
        var b = el('button', 'bcn-btn' + (i === 0 ? ' bcn-btn--primary' : ''), itemVerb(cap));
        b.type = 'button';
        b.addEventListener('click', function () {
          var o = S.loopActs[k] = { cap: cap, rec: { type: item.type, key: item.key, label: item.title }, entry: loopEntry(area, item),
            key: 'loop|' + k, area: area, state: 'open' };
          prepare(o).then(function () { render(); });
        });
        box.appendChild(b);
        return;
      }
      var line = el('div', 'ts-act-state');
      if (d.state === 'preparing' || d.state === 'running') line.appendChild(el('span', 'tc-muted', d.state === 'preparing' ? 'Preparing…' : 'Carrying it out…'));
      else if (d.state === 'needs') {
        line.appendChild(el('span', null, (d.needs && d.needs.question) || 'SILO needs one answer'));
        var opts = (d.needs && (d.needs.choices || d.needs.options)) || [];
        opts.slice(0, 8).forEach(function (opt) {
          var lab = typeof opt === 'string' ? opt : (opt.label || opt.value);
          var val = typeof opt === 'string' ? opt : (opt.value || opt.label);
          var ob = el('button', 'bcn-btn', lab);
          ob.type = 'button';
          ob.addEventListener('click', function () {
            var inputs = Object.assign({}, d.inputs || {});
            inputs[(d.needs && (d.needs.key || d.needs.name)) || 'value'] = val;
            prepare(offer, inputs).then(function () { render(); });
          });
          line.appendChild(ob);
        });
      } else if (d.state === 'ready') {
        line.appendChild(el('span', null, d.action.title || verb(cap)));
        var ab = el('button', 'bcn-btn bcn-btn--primary', 'Approve');
        ab.type = 'button';
        ab.addEventListener('click', function () {
          offer.state = 'running';
          approve(offer).then(function () { offer.state = d.state === 'done' ? 'done' : 'open'; runLoop(area); });
        });
        line.appendChild(ab);
      } else if (d.state === 'done') line.appendChild(el('span', 'ts-done', 'Done · ' + (d.message || 'reading it again')));
      else line.appendChild(el('span', 'ts-fail', 'Not done: ' + (d.error || '')));
      box.appendChild(line);
    });
    return box;
  }

  /* On a record's own row the record is already named: the verb alone. */
  function itemVerb(cap) {
    if (cap.record_write) return (cap.record_write.ask || 'Move it') + '…';
    var v = verb(cap);
    return v.replace(/ (the|a) [^ ].*$/, '');
  }

  function loopPanel(area) {
    var d = S.loopData[area];
    var wrap = el('section', 'ts-area');
    wrap.setAttribute('data-loop', area);
    if (!d || (!d.model && d.pending)) { wrap.appendChild(el('div', 'tc-empty tc-empty--area', 'Reading ' + areaLabel(area) + '…')); return wrap; }
    if (!d.model) { wrap.appendChild(el('div', 'tc-empty tc-empty--bad', areaLabel(area) + ' could not be read.')); return wrap; }
    var m = d.model;
    var head = el('div', 'ts-head');
    var words = el('div', 'ts-words');
    words.appendChild(el('div', 'ts-kick bcn-mono', areaLabel(area) + ' · ' + m.total.toLocaleString('en-US') + ' on the loop'));
    words.appendChild(el('h2', 'ts-h', !m.stages.length ? 'Nothing on ' + areaLabel(area) + '’s loop yet.'
      : m.stuck ? m.stuck.toLocaleString('en-US') + ' of ' + m.inflight.toLocaleString('en-US') + ' open are past their date'
      : 'Nothing open is past its date'));
    if (m.worst && m.worst.late) {
      words.appendChild(el('p', 'ts-why', m.worst.label + ' holds the most: ' + m.worst.late + ' of its ' + m.worst.n + ' are late.'));
    }
    head.appendChild(words);
    var def = S.areas.filter(function (a) { return a.area_key === area; })[0];
    if (def && hrefOk(def.open_href)) {
      var full = el('a', 'ts-full', 'Open full page ↗');
      full.href = def.open_href;
      full.addEventListener('click', function (ev) { ev.preventDefault(); openWork(def.open_href); });
      head.appendChild(full);
    }
    wrap.appendChild(head);
    if (m.bad) wrap.appendChild(el('div', 'tc-quiet bcn-mono', m.bad + (m.bad === 1 ? ' row' : ' rows') + ' of this loop could not be drawn.'));

    var sel = S.loopSel[area];
    if (!sel || !m.stages.some(function (x) { return x.key === sel; })) sel = S.loopSel[area] = m.worst ? m.worst.key : (m.stages[0] && m.stages[0].key);
    var body = el('div', 'ts-body');
    var pic = el('div', 'ts-pic');
    body.appendChild(pic);
    var drawn = STAGES().draw(pic, m, { selected: sel, vertical: window.innerWidth < 640, strip: true,
      onPick: function (k) { S.loopSel[area] = k; render(); } });
    var lm = S.loopMoved[area];
    (lm && lm.until > Date.now() ? lm.list : []).forEach(function (mv) {
      var g = pic.querySelector('[data-stage="' + (window.CSS && CSS.escape ? CSS.escape(mv.key) : mv.key) + '"]');
      if (g) g.classList.add('ts-st--moved');
    });
    // A count that fell at one stage and rose at another: draw the move.
    var down = (d.moved || []).filter(function (x) { return x.to < x.from; })[0];
    var up = (d.moved || []).filter(function (x) { return x.to > x.from; })[0];
    if (down && up) STAGES().fly(drawn, down.key, up.key);
    d.moved = [];

    var st = m.stages.filter(function (x) { return x.key === sel; })[0];
    var list = el('div', 'ts-list');
    if (st) {
      var lh = el('div', 'ts-list-h');
      lh.appendChild(el('b', null, st.label + ' · ' + st.n.toLocaleString('en-US')));
      lh.appendChild(el('span', 'tc-muted', st.done ? 'Finished work' : st.late ? st.late + ' past their date, worst first' : 'Nothing here is late'));
      list.appendChild(lh);
      var items = m.items[st.key] || [];
      if (!items.length) list.appendChild(el('p', 'tc-muted ts-none', st.done || !st.late ? 'Nothing here needs anyone.' : 'None of these can be listed here; the full page has them.'));
      items.forEach(function (it) {
        var row = el('div', 'ts-item' + (it.late ? ' ts-item--late' : ''));
        var top = el('div', 'ts-item-top');
        top.appendChild(el('b', null, it.title));
        if (it.value) top.appendChild(el('span', 'ts-item-v bcn-mono', it.value));
        row.appendChild(top);
        if (it.detail) row.appendChild(el('div', 'ts-item-d', it.detail));
        row.appendChild(itemActions(area, it));
        list.appendChild(row);
      });
      if (st.late > items.length && items.length) list.appendChild(el('p', 'tc-muted ts-more', 'The worst ' + items.length + ' of ' + st.late + '.'));
    }
    body.appendChild(list);
    wrap.appendChild(body);
    return wrap;
  }

  async function loadCards() {
    var want = {};
    ranked().forEach(function (e) {
      recordsOf(e.rows[0]).forEach(function (r) {
        if (!S.types[r.type]) return;
        (want[r.type] = want[r.type] || {})[r.key] = true;
      });
    });
    await Promise.all(Object.keys(want).map(async function (type) {
      var keys = Object.keys(want[type]).filter(function (k) { return !S.cards[type + '|' + k]; });
      if (!keys.length) return;
      try {
        var q = fill(S.types[type].card_query).split('{{keys}}').join(keysLiteral(keys));
        var rows = await run(q);
        rows.forEach(function (row) { if (row && row.key !== undefined) S.cards[type + '|' + row.key] = row; });
      } catch (e) { /* a card that cannot be read is a story without its card */ }
    }));
    render();
  }

  /* --------------------------------------------------------------- ranking */

  function drawn() {
    return S.checks.map(function (c) { return S.entries[c.check_key]; })
      .filter(function (e) { return e && !e.pending && !e.failed && !e.broken && e.rows.length; });
  }
  /* Biggest stake first; a check with no stake after every check with one,
   * in the order its slot gives. No weight, no hand tuning. */
  function ranked() {
    return drawn().slice().sort(function (a, b) {
      var sa = num(a.rows[0].stake_usd), sb = num(b.rows[0].stake_usd);
      if (sa !== null && sb !== null && sa !== sb) return sb - sa;
      if (sa !== null && sb === null) return -1;
      if (sa === null && sb !== null) return 1;
      return (a.check.slot || 0) - (b.check.slot || 0);
    });
  }
  function areaOf(e) {
    var k = e.check.area_key;
    return k && S.areas.some(function (a) { return a.area_key === k; }) ? k : '_other';
  }
  /* An area's name, or -- for a hand-off naming an area this workspace does
   * not draw -- its own key, never "Other". */
  function nameOf(k) { return isArea(k) ? areaLabel(k) : String(k); }
  function isArea(k) { return !!k && S.areas.some(function (a) { return a.area_key === k; }); }
  function areaLabel(k) {
    var a = S.areas.filter(function (x) { return x.area_key === k; })[0];
    return a ? String(a.label || k) : 'Other';
  }
  /* What each area's checks did on this read, so an area with no story says
   * only what is true of it: clear, left, reading, not read, or watched by
   * nothing. */
  function watchByArea() {
    var out = {};
    S.checks.forEach(function (c) {
      if (!isArea(c.area_key)) return;
      var w = out[c.area_key] || (out[c.area_key] = { checks: 0, failed: 0, pending: 0, left: 0 });
      var e = S.entries[c.check_key];
      w.checks++;
      if (!e || e.pending) w.pending++;
      else if (e.failed || e.broken) w.failed++;
      // It raised something and a person left it: not the same as clear.
      else if (e.rows.length) { var d = decisionState(e); if (d && d.holds) w.left++; }
    });
    Object.keys(S.pulses).forEach(function (a) {
      var f = isArea(a) ? figureOf(a) : null;
      if (!f) return;
      (out[a] || (out[a] = { checks: 0, failed: 0, pending: 0, left: 0 })).figure = f;
    });
    return out;
  }
  function live() {
    return ranked().filter(function (e) { var d = decisionState(e); return !(d && d.holds); });
  }

  /* -------------------------------------------------------------- pictures */

  /* Pictures are drawn in a viewBox as wide as the card they sit in (the lead
   * spans the stage, the rest are half), so text stays legible at either. */
  var W = 640;
  function frame(h, label) {
    return svg('svg', { viewBox: '0 0 ' + W + ' ' + h, role: 'img', 'aria-label': label || 'Chart', class: 'tc-viz' });
  }
  function text(s, x, y, t, cls, anchor) {
    var e = svg('text', { x: x, y: y, class: cls || 'tc-t', 'text-anchor': anchor || 'start' });
    e.textContent = t;
    s.appendChild(e);
    return e;
  }
  /* The scale a day-by-day picture is drawn to. One holiday spike would
   * otherwise flatten every other day into a sliver, so the top is held at
   * three times the median and a day above it is drawn to the top with its
   * own number on it. */
  function scaleOf(vals) {
    var v = vals.filter(function (x) { return x !== null && x > 0; }).sort(function (a, b) { return a - b; });
    if (!v.length) return 1;
    var top = v[v.length - 1], med = v[Math.floor(v.length / 2)];
    return v.length >= 5 && top > med * 3 ? med * 3 : top;
  }
  function bars(s, rows, key, x0, x1, y0, y1, max, cls, lyKey) {
    var n = rows.length, bw = (x1 - x0) / n, lastTag = -1e9;
    rows.forEach(function (r, i) {
      var v = num(r[key]) || 0, over = v > max;
      var h = max ? Math.max(1, (Math.min(v, max) / max) * (y1 - y0)) : 1;
      var behind = lyKey && num(r[lyKey]) !== null && v < num(r[lyKey]);
      s.appendChild(svg('rect', { x: x0 + i * bw + bw * 0.18, y: y1 - h, width: bw * 0.64, height: h, rx: 3,
        class: cls + (lyKey ? (behind ? ' tc-neg' : ' tc-pos') : '') }));
      var cx = x0 + i * bw + bw / 2;
      if (over && cx - lastTag > 44) { text(s, cx, y0 - 4, '▲' + short(v), 'tc-ax', 'middle'); lastTag = cx; }
    });
  }
  function line(s, rows, key, x0, x1, y0, y1, max, cls) {
    var n = rows.length, bw = (x1 - x0) / n, pts = [];
    rows.forEach(function (r, i) {
      var v = num(r[key]);
      if (v === null) return;
      pts.push((x0 + i * bw + bw / 2).toFixed(1) + ',' + (y1 - (Math.min(v, max) / (max || 1)) * (y1 - y0)).toFixed(1));
    });
    if (pts.length > 1) s.appendChild(svg('polyline', { points: pts.join(' '), class: cls, fill: 'none' }));
  }
  function axis(s, rows, x0, x1, y) {
    var n = rows.length, bw = (x1 - x0) / n, every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((x1 - x0) / 70))));
    rows.forEach(function (r, i) {
      if (i % every) return;
      text(s, x0 + i * bw + bw / 2, y, dayLabel(r.day), 'tc-ax', 'middle');
    });
  }

  var DRAW = {
    runway: function (rows) {
      var s = frame(250, 'Units sold a day, and the stock left running out');
      var max = Math.max.apply(null, rows.map(function (r) { return num(r.units) || 0; }).concat([1]));
      var x1 = W * 0.62, xo = W * 0.84;
      bars(s, rows, 'units', 10, x1, 30, 210, max, 'tc-bar');
      axis(s, rows, 10, x1, 232);
      var r0 = rows[0], left = num(r0.stock_left);
      var y0 = 210 - Math.min(1, (left || 0) / (max * 2 || 1)) * 180;
      s.appendChild(svg('line', { x1: x1 + 10, y1: y0, x2: xo, y2: 210, class: 'tc-drain' }));
      s.appendChild(svg('circle', { cx: xo, cy: 210, r: 5, class: 'tc-dot-neg' }));
      text(s, x1 + 16, y0 - 8, (left === null ? '?' : left.toLocaleString('en-US')) + ' left', 'tc-t');
      if (r0.out_on) text(s, xo, 232, 'out ' + dayLabel(r0.out_on), 'tc-t tc-neg-t', 'middle');
      s.appendChild(svg('rect', { x: xo + 8, y: 30, width: W - xo - 16, height: 180, class: 'tc-gap' }));
      if (r0.arrival_label) {
        String(r0.arrival_label).split(' · ').slice(0, 4).forEach(function (part, i) {
          text(s, W - 12, 46 + i * 15, part, 'tc-t tc-warn-t', 'end');
        });
      }
      return s;
    },
    pace: function (rows) {
      var s = frame(230, 'Sales a day against the same day last year');
      var max = scaleOf(rows.map(function (r) { return num(r.value); }).concat(rows.map(function (r) { return num(r.last_year); })));
      bars(s, rows, 'value', 10, W - 10, 26, 196, max, 'tc-bar', 'last_year');
      line(s, rows, 'last_year', 10, W - 10, 26, 196, max, 'tc-ly');
      axis(s, rows, 10, W - 10, 216);
      text(s, W - 10, 12, 'dashed = last year', 'tc-ax', 'end');
      return s;
    },
    depth: function (rows) {
      var s = frame(230, 'Discount as a share of gross, this year against last');
      var vals = [];
      rows.forEach(function (r) { [num(r.pct), num(r.last_year_pct)].forEach(function (v) { if (v !== null) vals.push(v); }); });
      var max = Math.max.apply(null, vals.concat([1])) * 1.1;
      line(s, rows, 'last_year_pct', 10, W - 10, 20, 196, max, 'tc-ly');
      line(s, rows, 'pct', 10, W - 10, 20, 196, max, 'tc-line');
      axis(s, rows, 10, W - 10, 216);
      text(s, W - 10, 12, 'dashed = last year', 'tc-ax', 'end');
      return s;
    },
    calendar: function (rows) {
      var s = frame(230, 'Amounts falling due by day');
      var max = Math.max.apply(null, rows.map(function (r) { return num(r.amount) || 0; }).concat([1]));
      bars(s, rows, 'amount', 10, W - 10, 26, 196, max, 'tc-bar tc-warn');
      var n = rows.length, bw = (W - 20) / n;
      rows.forEach(function (r, i) {
        var v = num(r.amount) || 0;
        if (v >= max * 0.6) text(s, 10 + i * bw + bw / 2, 196 - (v / max) * 170 - 6, '$' + short(v), 'tc-t', 'middle');
      });
      axis(s, rows, 10, W - 10, 216);
      return s;
    },
    compare: function (rows) {
      var h = rows.length * 24 + 16, s = frame(h, 'This period against last year');
      var max = Math.max.apply(null, rows.map(function (r) { return Math.max(num(r.value) || 0, num(r.last_year) || 0); }).concat([1]));
      var lx = Math.round(W * 0.3), span = W - lx - 60;
      rows.forEach(function (r, i) {
        var y = 6 + i * 24, v = num(r.value) || 0, ly = num(r.last_year);
        text(s, lx - 8, y + 13, String(r.label), 'tc-l', 'end');
        s.appendChild(svg('rect', { x: lx, y: y + 2, width: Math.max(2, v / max * span), height: 14, rx: 3,
          class: 'tc-bar ' + (ly !== null && v < ly ? 'tc-neg' : 'tc-pos') }));
        if (ly !== null) s.appendChild(svg('line', { x1: lx + ly / max * span, x2: lx + ly / max * span, y1: y, y2: y + 18, class: 'tc-tick' }));
        text(s, lx + Math.max(2, v / max * span) + 6, y + 13, '$' + short(v), 'tc-t');
      });
      return s;
    },
    cover: function (rows) {
      var h = rows.length * 24 + 26, s = frame(h, 'Days of stock left');
      var line0 = num(rows[0].line_days) || 14;
      var max = Math.max.apply(null, rows.map(function (r) { return num(r.days_left) || 0; }).concat([line0 * 2]));
      var lx = Math.round(W * 0.38), span = W - lx - 50;
      rows.forEach(function (r, i) {
        var y = 4 + i * 24, v = num(r.days_left) || 0;
        text(s, lx - 8, y + 13, String(r.label), 'tc-l', 'end');
        s.appendChild(svg('rect', { x: lx, y: y + 2, width: Math.max(2, Math.max(0, v) / max * span), height: 14, rx: 3,
          class: 'tc-bar ' + (v <= 0 ? 'tc-neg' : v < line0 ? 'tc-warn' : 'tc-pos') }));
        text(s, lx + 6 + Math.max(2, Math.max(0, v) / max * span), y + 13, v <= 0 ? 'out' : Math.round(v) + 'd', 'tc-t');
      });
      var tx = lx + line0 / max * span;
      s.appendChild(svg('line', { x1: tx, x2: tx, y1: 0, y2: h - 14, class: 'tc-tick' }));
      return s;
    },
    match: function (rows) {
      var box = el('ol', 'tc-match');
      rows.slice(0, 12).forEach(function (r) {
        var li = el('li');
        li.appendChild(el('span', 'tc-match-l', r.left_label));
        li.appendChild(el('span', 'tc-match-to', '→'));
        li.appendChild(el('span', 'tc-match-r', r.right_label));
        li.appendChild(el('span', 'tc-match-n bcn-num', (num(r.value) || 0).toLocaleString('en-US')));
        if (Number(r.others) > 0) li.appendChild(el('span', 'tc-tag', 'tie'));
        box.appendChild(li);
      });
      if (rows.length > 12) box.appendChild(el('li', 'tc-more', rows.length - 12 + ' more'));
      return box;
    },
    table: function (rows) {
      // An answer of no known shape is still an answer: its first columns,
      // as text, rather than nothing.
      var skip = { headline: 1, stake_usd: 1, stake_label: 1, forecast: 1, as_of: 1, records: 1, watch: 1, open_href: 1 };
      var cols = Object.keys(rows[0]).filter(function (c) { return !skip[c]; }).slice(0, 4);
      if (!cols.length) return null;
      var t = el('table', 'bcn-table tc-table');
      var hr = el('tr');
      cols.forEach(function (c) { hr.appendChild(el('th', null, c.replace(/_/g, ' '))); });
      t.appendChild(hr);
      rows.slice(0, 8).forEach(function (r) {
        var tr = el('tr');
        cols.forEach(function (c) { tr.appendChild(el('td', null, r[c] === null ? '' : String(r[c]))); });
        t.appendChild(tr);
      });
      return t;
    }
  };

  /* ---------------------------------------------------------- record cards */

  function card(rec) {
    var c = S.cards[rec.type + '|' + rec.key];
    var type = S.types[rec.type];
    var box = el('div', 'tc-rec' + (c ? '' : ' tc-rec--bare'));
    var img = c && typeof c.image_url === 'string' && IMG_OK.test(c.image_url) ? c.image_url : null;
    if (img) {
      var i = el('img', 'tc-rec-img');
      i.src = img;
      i.alt = String((c && c.name) || rec.key);
      i.loading = 'lazy';
      i.referrerPolicy = 'no-referrer';
      box.appendChild(i);
    } else {
      var words = String(type ? type.label : rec.type).split(/\s+/).filter(Boolean);
      var mark = words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
      box.appendChild(el('span', 'tc-rec-glyph', mark.toUpperCase()));
    }
    var body = el('div', 'tc-rec-body');
    body.appendChild(el('b', null, (c && c.name) || rec.key));
    body.appendChild(el('div', 'tc-rec-type', type ? type.label : rec.type));
    var facts = c && c.facts;
    if (typeof facts === 'string') { try { facts = JSON.parse(facts); } catch (e) { facts = null; } }
    if (Array.isArray(facts) && facts.length) {
      var f = el('div', 'tc-facts');
      facts.slice(0, 6).forEach(function (x) {
        if (!x || x.text === undefined || x.text === null) return;
        var tone = x.tone === 'neg' || x.tone === 'claim' || x.tone === 'pos' ? x.tone : '';
        f.appendChild(el('span', 'tc-fact' + (tone ? ' tc-fact--' + tone : ''), x.text));
      });
      body.appendChild(f);
    }
    box.appendChild(body);
    return box;
  }

  /* ---------------------------------------------------------- the launch match */

  /* The launch listing match, carried over from the old board with its two
   * review rules: a tie is never confirmed, and a press capped at N says N. */
  var MATCH_CAP = 50;
  function matchAction(entry) {
    var ready = entry.rows.filter(function (r) { return !(Number(r.others) > 0) && !!r.readiness_id && !!r.right_label; });
    var wrap = el('div', 'tc-match-act');
    if (!ready.length) { wrap.appendChild(el('span', 'tc-muted', 'Every match here has a tie, so none is confirmed for you.')); return wrap; }
    var b = el('button', 'bcn-btn bcn-btn--primary',
      ready.length === 1 ? 'Confirm this listing'
        : ready.length > MATCH_CAP ? 'Confirm the first ' + MATCH_CAP : 'Confirm all ' + ready.length);
    b.type = 'button';
    b.addEventListener('click', async function () {
      if (S.linking) return;
      S.linking = true;
      b.disabled = true;
      try {
        var pairs = ready.slice(0, MATCH_CAP).map(function (r) { return { readiness_id: r.readiness_id, listing_title: r.right_label }; });
        var res = await S.db.rpc('silo_confirm_launch_listings', { p_pairs: pairs });
        if (!res || res.error) throw (res && res.error) || new Error('no answer');
        status('Linked. Reading it again.', 'pos');
      } catch (e) {
        status('Those listings were not linked: ' + String((e && e.message) || e), 'neg');
      }
      S.linking = false;
      await refresh();
    });
    wrap.appendChild(b);
    return wrap;
  }

  /* ------------------------------------------------------------- actions */

  function capsFor(rec) {
    var t = S.types[rec.type];
    if (!t || !t.target_table) return [];
    return S.caps.filter(function (c) { return c.target_table === t.target_table; });
  }
  function verb(cap) {
    var noun = cap.noun || 'record';
    if (cap.record_write) return 'Move the ' + noun;
    if (/^send_/.test(cap.capability)) return 'Send the ' + noun;
    if (/^create_/.test(cap.capability)) return 'Create a ' + noun;
    return cap.capability.replace(/_/g, ' ');
  }

  async function callRun(payload) {
    var s = await S.db.auth.getSession();
    var token = s && s.data && s.data.session && s.data.session.access_token;
    if (!token) throw new Error('Your session expired. Reload the page.');
    var res = await fetch(S.functionsUrl + '/silo-action-run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: S.anonKey, Authorization: 'Bearer ' + token },
      body: JSON.stringify(payload)
    });
    var out = {};
    try { out = await res.json(); } catch (e) { out = {}; }
    return { ok: res.ok && out.ok !== false, status: res.status, out: out };
  }

  async function prepare(offer, inputs) {
    var d = S.drafts[offer.key] = { state: 'preparing' };
    render();
    try {
      var r = await callRun({ mode: 'draft', capability: offer.cap.capability, target: offer.rec.key, inputs: inputs || {} });
      // A refusal that IS a choice (two mailboxes can send this) carries the
      // connection labels; the answer goes back as inputs.connection.
      if (!r.ok && r.out && Array.isArray(r.out.choices) && r.out.choices.length) {
        d.state = 'needs';
        d.inputs = inputs || {};
        d.needs = { key: 'connection', question: r.out.error || 'Which connection should SILO use?', choices: r.out.choices };
        render();
        return;
      }
      if (!r.ok) throw new Error((r.out && r.out.error) || ('SILO answered ' + r.status));
      if (Array.isArray(r.out.needs_input) && r.out.needs_input.length) {
        d.state = 'needs';
        d.inputs = inputs || {};
        d.needs = r.out.needs_input[0];
      } else if (r.out.action && r.out.action.id) {
        d.state = 'ready';
        d.action = r.out.action;
      } else throw new Error('SILO could not prepare that.');
    } catch (e) {
      d.state = 'failed';
      d.error = String((e && e.message) || e);
    }
    render();
  }

  async function approve(offer) {
    var d = S.drafts[offer.key];
    if (!d || !d.action) return;
    d.state = 'running';
    render();
    try {
      var r = await callRun({ action_id: d.action.id });
      if (!r.ok) throw new Error((r.out && (r.out.message || r.out.error)) || ('SILO answered ' + r.status));
      d.state = 'done';
      d.message = r.out.message || null;
    } catch (e) {
      d.state = 'failed';
      d.error = String((e && e.message) || e);
      render();
      return;
    }
    render();
    // Done is not the end: the story it was about is now watched. The action
    // HAS run, so a watch that cannot be saved is said separately and never
    // turns the card back into "Not done" -- that would invite a second send.
    try {
      await mark(offer.entry, 'watch', (d.action.title || verb(offer.cap)) + ' · ' + (offer.rec.label || offer.rec.key), d.action.id);
    } catch (e) {
      d.watchError = 'Done, but SILO could not start watching the outcome.';
    }
    // Read the outcome: the checks again, and the card of the record that was
    // acted on, so "watching" compares against what is true now.
    delete S.cards[offer.rec.type + '|' + offer.rec.key];
    await refresh();
  }

  async function mark(entry, kind, note, actionId) {
    var payload = {
      company_entity_id: S.company.id,
      check_key: entry.check.check_key,
      kind: kind,
      watch_value: String(entry.rows[0].watch).slice(0, 500),
      note: note ? String(note).slice(0, 300) : null,
      action_id: actionId || null
    };
    var r = await S.db.from('silo_today_marks').insert(payload).select('id, check_key, kind, watch_value, note, action_id, created_by, created_at, cleared_at');
    if (r.error) throw new Error(r.error.message || 'Not saved');
    var got = Array.isArray(r.data) ? r.data[0] : r.data;
    var row = Object.assign({ created_at: new Date().toISOString(), created_by: S.userId, cleared_at: null }, payload, got || {});
    S.marks.unshift(row);
    return row;
  }

  async function decide(entry, btn) {
    btn.disabled = true;
    try {
      await mark(entry, 'decision', entry.rows[0].headline, null);
      status('Left. It comes back if it moves.', 'pos');
    } catch (e) {
      btn.disabled = false;
      status('That could not be saved: ' + String((e && e.message) || e), 'neg');
    }
    render();
  }

  async function reopen(m) {
    var r = await S.db.from('silo_today_marks').update({ cleared_at: new Date().toISOString() }).eq('id', m.id).select('id');
    if (r.error || !r.data || !r.data.length) {
      status('Only the person who left it can bring it back.', 'warn');
      return;
    }
    m.cleared_at = new Date().toISOString();
    render();
  }

  /* ---------------------------------------------------- the cycle's hand-offs */

  /* A hand-off is a declared SELECT (silo_area_handoffs) between two
   * neighbouring areas, run as the reader. Its one row is drawn on the ring;
   * nothing else decides whether the business is broken there. */
  function runHandoff(key) {
    var def = S.handoffs[key];
    if (!def) return null;
    var prev = S.hand[key];
    var h = S.hand[key] = { pending: true, failed: false, row: prev && prev.row };
    var q;
    try { q = fill(def.query); } catch (e) { h.pending = false; h.failed = true; h.row = null; return null; }
    return run(q).then(function (rows) {
      if (S.hand[key] !== h) return;
      var r = rows && rows[0];
      h.pending = false;
      if (!r || ['flow', 'weak', 'break'].indexOf(String(r.state)) < 0) { h.failed = true; h.row = null; }
      else h.row = r;
      render();
    }, function () {
      if (S.hand[key] !== h) return;
      h.pending = false;
      h.failed = true;
      h.row = null;
      render();
    });
  }
  function runHandoffs() { return Promise.all(Object.keys(S.handoffs).map(runHandoff)); }
  function handState(key) {
    var h = S.hand[key];
    if (!S.handoffs[key]) return { state: 'none' };
    if (!h || (h.pending && !h.row)) return { state: 'pending' };
    if (h.failed || !h.row) return { state: 'unread' };
    return { state: String(h.row.state), label: h.row.label ? String(h.row.label) : null };
  }
  /* Every declared hand-off that is not flowing, breaks first, in cycle
   * order. A pair that is not drawn as neighbours (an area switched off)
   * is still in this list, so a break is never hidden by the drawing. */
  function trouble() {
    var order = {};
    S.areas.forEach(function (a, i) { order[a.area_key] = i; });
    return Object.keys(S.handoffs).map(function (k) { return { key: k, s: handState(k) }; })
      .filter(function (x) { return x.s.state === 'break' || x.s.state === 'weak'; })
      .sort(function (a, b) {
        if (a.s.state !== b.s.state) return a.s.state === 'break' ? -1 : 1;
        return (order[S.handoffs[a.key].from_area] || 0) - (order[S.handoffs[b.key].from_area] || 0);
      });
  }

  /* ------------------------------------------------------------- the ring */

  var SMALL = 2500;
  function ringModel() {
    var w = watchByArea();
    var list = live();
    var by = {};
    list.forEach(function (e, rank) {
      var k = areaOf(e);
      if (k === '_other') return;
      var a = by[k] || (by[k] = { stake: 0, unknown: false, top: e, rank: rank });
      // Number(null) is 0: a story with no figure is unknown, never $0.
      var st = e.rows[0].stake_usd === null || e.rows[0].stake_usd === undefined || e.rows[0].stake_usd === '' ? null : num(e.rows[0].stake_usd);
      if (st === null) a.unknown = true; else a.stake += Math.max(0, st);
    });
    var max = Object.keys(by).reduce(function (m, k) { return Math.max(m, by[k].stake); }, 0);
    var lead = list[0] ? areaOf(list[0]) : null;
    var areas = S.areas.map(function (row) {
      var k = row.area_key, a = by[k], ww = w[k] || { checks: 0, failed: 0, pending: 0, left: 0 };
      var out = { key: k, label: row.label || k };
      if (a) {
        var small = !a.unknown && a.stake < SMALL;
        out.kind = small ? 'small' : 'story';
        out.tone = k === lead ? 'neg' : 'warn';
        out.value = a.top.rows[0].stake_label ? String(a.top.rows[0].stake_label) : a.stake ? money(a.stake) : null;
        out.r = small ? 5 : max > 0 && a.stake > 0 ? 6 + 9 * Math.sqrt(a.stake / max) : 7;
      } else {
        out.kind = !ww.checks ? (ww.figure ? 'live' : 'blind') : ww.pending ? 'reading' : ww.failed ? 'unread' : ww.left ? 'left' : 'clear';
        out.value = ww.figure && out.kind !== 'reading' && out.kind !== 'unread' ? ww.figure
          : { blind: 'not watched yet', reading: 'reading', unread: 'not read', left: 'left', clear: null, live: null }[out.kind];
        out.r = out.kind === 'blind' ? 5 : 4.5;
        // An area with a declared loop of its own is watched by that loop:
        // what it holds past its date is its reading.
        var ld = S.loops[k] && S.loopData[k];
        if (S.loops[k] && (out.kind === 'blind' || out.kind === 'clear')) {
          if (ld && ld.model && ld.model.stuck > 0) {
            out.kind = 'loop'; out.tone = 'warn';
            out.value = ld.model.stuck.toLocaleString('en-US') + ' past date';
          } else if (ld && ld.model) { out.kind = 'clear'; out.value = null; }
          else if (out.kind === 'blind') {
            out.kind = !ld || ld.pending ? 'reading' : 'unread';
            out.value = out.kind === 'reading' ? 'reading' : 'not read';
          }
        }
      }
      return out;
    });
    var segs = {};
    areas.forEach(function (a, i) {
      var k = a.key + '>' + areas[(i + 1) % areas.length].key;
      segs[k] = handState(k);
    });
    var focus = S.mode === 'gap' && S.gap ? { type: 'gap', key: S.gap }
      : S.mode === 'area' && S.focus ? { type: 'area', key: S.focus }
      : S.mode === 'story' && current() ? { type: 'area', key: areaOf(current()) } : null;
    return { areas: areas, segs: segs, focus: focus, logo: S.logo || null, name: (S.company && (S.company.title || S.company.name)) || '' };
  }

  /* ------------------------------------------------------------- the focus */

  function current() {
    var list = live();
    if (!list.length) return null;
    var hit = S.cur ? list.filter(function (e) { return e.check.check_key === S.cur; })[0] : null;
    return hit || list[0];
  }
  function offersFor(entry) {
    var out = [], seen = {};
    recordsOf(entry.rows[0]).forEach(function (rec) {
      capsFor(rec).forEach(function (c) {
        var k = c.capability + '|' + rec.key;
        if (seen[k]) return;
        seen[k] = true;
        out.push({ cap: c, rec: rec, entry: entry, key: k });
      });
    });
    return out.slice(0, 3);
  }

  function back() {
    var b = el('button', 'tc-back', '← Today');
    b.type = 'button';
    b.addEventListener('click', function () { go('story', null); });
    return b;
  }
  function ctx(tone, words) {
    var c = el('div', 'tc-ctx');
    c.appendChild(el('i', 'tc-ctx-dot tc-ctx-dot--' + tone));
    c.appendChild(el('span', null, words));
    return c;
  }
  function headline(text, trade) {
    var h = el('h2', 'tc-headline', text);
    if (trade) { h.appendChild(document.createTextNode(' ')); h.appendChild(el('span', 'tc-trade', trade)); }
    return h;
  }
  function primary(label, fn, href) {
    var b = href ? el('a', 'bcn-btn tc-pri', label) : el('button', 'bcn-btn tc-pri', label);
    if (href) {
      b.href = href;
      b.addEventListener('click', function (ev) { ev.preventDefault(); openWork(href); });
    } else { b.type = 'button'; b.addEventListener('click', fn); }
    b.setAttribute('data-primary', '');
    return b;
  }
  function ghost(label, fn, href) {
    var b = href ? el('a', 'bcn-btn tc-gh', label) : el('button', 'bcn-btn tc-gh', label);
    if (href) {
      b.href = href;
      b.addEventListener('click', function (ev) { ev.preventDefault(); openWork(href); });
    } else { b.type = 'button'; b.addEventListener('click', fn); }
    return b;
  }

  /* What a prepared card will do, shown in full before anyone presses. */
  function draftSheet(a) {
    var sh = el('div', 'tc-sheet tc-sheet--draft');
    var hd = el('div', 'tc-sheet-hd');
    var l = el('span');
    if (a.to) { l.appendChild(document.createTextNode('To ')); l.appendChild(el('b', null, a.to)); }
    else if (a.kind === 'record_write') { l.appendChild(document.createTextNode('Set to ')); l.appendChild(el('b', null, a.value_label || a.value)); }
    else l.appendChild(el('b', null, a.what || a.title || ''));
    hd.appendChild(l);
    hd.appendChild(el('span', null, a.subject || (a.via ? 'via ' + a.via : '')));
    sh.appendChild(hd);
    if (a.cc && String(a.cc).trim()) sh.appendChild(el('div', 'tc-sheet-meta bcn-mono', 'cc ' + a.cc));
    if (typeof a.body === 'string' && a.body.trim()) {
      a.body.split(/\n{2,}/).slice(0, 8).forEach(function (p) { sh.appendChild(el('p', null, p)); });
    }
    if (Array.isArray(a.records) && a.records.length) {
      var t = el('div', 'tc-sheet-rows');
      a.records.slice(0, 8).forEach(function (r) {
        var row = el('div', 'tc-sheet-row');
        row.appendChild(el('b', null, r.record));
        row.appendChild(el('span', 'bcn-mono', (r.now || '—') + ' → ' + (a.value_label || a.value)));
        t.appendChild(row);
      });
      if (a.records.length > 8) t.appendChild(el('div', 'tc-muted', 'and ' + (a.records.length - 8) + ' more'));
      sh.appendChild(t);
    }
    if (a.arguments && typeof a.arguments === 'object') {
      var g = el('div', 'tc-sheet-rows');
      Object.keys(a.arguments).slice(0, 8).forEach(function (k) {
        var v = a.arguments[k];
        var row = el('div', 'tc-sheet-row');
        row.appendChild(el('b', null, k.replace(/_/g, ' ')));
        row.appendChild(el('span', null, typeof v === 'string' ? v : JSON.stringify(v)));
        g.appendChild(row);
      });
      sh.appendChild(g);
    }
    if (a.po_name) sh.appendChild(el('div', 'tc-sheet-meta bcn-mono', a.po_name + ' · attached as a PDF'));
    return sh;
  }

  function chipRail(entries, currentKey) {
    var r = el('nav', 'tc-rail');
    r.setAttribute('aria-label', 'Stories');
    entries.forEach(function (e, i) {
      var row = e.rows[0];
      var b = el('button', 'tc-chip' + (e.check.check_key === currentKey ? ' tc-chip--on' : ''));
      b.type = 'button';
      b.setAttribute('data-open', e.check.check_key);
      b.setAttribute('aria-pressed', e.check.check_key === currentKey ? 'true' : 'false');
      var stake = num(row.stake_usd);
      b.appendChild(el('i', 'tc-dot ' + (stake === null ? '' : i === 0 && S.mode === 'story' ? 'tc-dot--neg' : 'tc-dot--warn')));
      b.appendChild(el('span', 'tc-chip-t', e.check.title));
      if (row.stake_label) b.appendChild(el('span', 'tc-chip-v bcn-mono', row.stake_label));
      if (LOOP() && LOOP().isMoved(e.check.check_key)) b.appendChild(el('span', 'tc-moved bcn-mono', 'Moved'));
      b.addEventListener('click', function () { stepToStory(e.check.check_key); });
      r.appendChild(b);
    });
    return r;
  }
  function stepToStory(key) {
    if (S.mode !== 'story') go('story', key);
    else {
      S.cur = key;
      render();
    }
  }

  function renderRail(list, entry) {
    var morph = S.root && S.root.querySelector('[data-stage]');
    var host = morph && morph.querySelector('[data-rail]');
    if (!host) return;
    host.textContent = '';
    var show = !S.workHref && S.mode === 'story' && list.length > 1 && entry;
    host.hidden = !show;
    host.classList.toggle('tc-morph-bar--on', show);
    if (!show) return;
    var bar = el('div', 'tc-story-bar tc-morph-bar');
    bar.appendChild(chipRail(list, entry.check.check_key));
    host.appendChild(bar);
  }

  function focusStory(entry, list) {
    var row = entry.rows[0];
    var box = el('div', 'tc-focus-story');
    box.setAttribute('data-check', entry.check.check_key);
    var body = el('div', 'tc-focus-body');
    box.appendChild(body);
    var k = areaOf(entry);
    var words = (k === '_other' ? '' : areaLabel(k) + ' · ') + entry.check.title;
    var c = ctx(list[0] === entry ? 'neg' : 'warn', words);
    if (LOOP() && LOOP().isMoved(entry.check.check_key)) c.appendChild(el('span', 'tc-moved bcn-mono', 'Moved'));
    body.appendChild(c);
    var d = decisionState(entry);
    if (d && !d.holds) body.appendChild(el('div', 'tc-reopened', 'Reopened: this has moved since it was left on ' + dayLabel(d.mark.created_at) + '.'));
    var top = el('div', 'tc-focus-top');
    top.appendChild(headline(row.headline, row.forecast || null));
    var hero = recordsOf(row).map(function (r) { return S.cards[r.type + '|' + r.key]; })
      .filter(function (x) { return x && typeof x.image_url === 'string' && IMG_OK.test(x.image_url); })[0];
    if (hero) {
      var hi = el('img', 'tc-hero');
      hi.src = hero.image_url;
      hi.alt = String(hero.name || '');
      hi.referrerPolicy = 'no-referrer';
      top.appendChild(hi);
    }
    body.appendChild(top);

    // The press SILO offers is the first thing the records' own capabilities
    // allow; once one is pressed, that one is the story's card.
    var all = offersFor(entry);
    var picked = all.filter(function (o) { return o.key === S.pick[entry.check.check_key]; })[0];
    var offer = picked || all[0] || null;
    var dr = offer ? S.drafts[offer.key] : null;
    var pick = function (o, inputs) { S.pick[entry.check.check_key] = o.key; prepare(o, inputs); };
    var actions = el('div', 'tc-row');
    if (dr && dr.state === 'ready') {
      body.appendChild(draftSheet(dr.action));
      var lab = dr.action.to && dr.action.via ? 'Send from ' + dr.action.via : 'Approve';
      var p = primary(lab, function () { approve(offer).then(render); });
      p.appendChild(el('kbd', null, '↵'));
      actions.appendChild(p);
    } else if (dr && (dr.state === 'preparing' || dr.state === 'running')) {
      var sh = el('div', 'tc-sheet tc-sheet--busy');
      sh.appendChild(el('span', 'tc-spin'));
      sh.appendChild(el('span', 'tc-shimmer', dr.state === 'preparing' ? 'SILO is drafting ' + verb(offer.cap).toLowerCase() + '…' : 'Carrying it out…'));
      body.appendChild(sh);
    } else if (dr && dr.state === 'needs') {
      var q = el('div', 'tc-sheet');
      q.appendChild(el('p', null, (dr.needs && dr.needs.question) || 'SILO needs one answer.'));
      var opts = (dr.needs && (dr.needs.choices || dr.needs.options)) || [];
      var ch = el('div', 'tc-choices');
      opts.slice(0, 8).forEach(function (opt) {
        var label = typeof opt === 'string' ? opt : (opt.label || opt.value);
        var value = typeof opt === 'string' ? opt : (opt.value || opt.label);
        var ob = el('button', 'bcn-btn', label);
        ob.type = 'button';
        ob.addEventListener('click', function () {
          var inputs = Object.assign({}, dr.inputs || {});
          inputs[(dr.needs && (dr.needs.key || dr.needs.name)) || 'value'] = value;
          pick(offer, inputs);
        });
        ch.appendChild(ob);
      });
      if (!opts.length) ch.appendChild(el('span', 'tc-muted', 'Answer it in Ask SILO.'));
      q.appendChild(ch);
      body.appendChild(q);
    } else if (dr && dr.state === 'done') {
      body.appendChild(el('div', 'tc-done-state', '✓ ' + (dr.message || 'Done.') + (dr.watchError ? ' ' + dr.watchError : ' SILO is watching what happens next.')));
    } else {
      if (dr && dr.state === 'failed') body.appendChild(el('div', 'tc-reopened tc-reopened--bad', 'Not done: ' + dr.error));
      // The evidence: the records it names and the picture its rows make.
      var ev = el('div', 'tc-sheet tc-sheet--story');
      var recs = recordsOf(row);
      if (recs.length) {
        var rl = el('div', 'tc-recs');
        recs.slice(0, 2).forEach(function (r) { rl.appendChild(card(r)); });
        ev.appendChild(rl);
      }
      W = window.innerWidth > 760 ? 560 : 380;
      var pic = (DRAW[entry.shape] || DRAW.table)(entry.rows);
      if (pic) ev.appendChild(pic);
      if (entry.shape === 'match') ev.appendChild(matchAction(entry));
      body.appendChild(ev);
      if (offer) {
        all.forEach(function (o, i) {
          var label = verb(o.cap) + ' · ' + (o.rec.label || o.rec.key);
          actions.appendChild(i === 0 ? primary(label, function () { pick(o); }) : ghost(label, function () { pick(o); }));
        });
      } else if (hrefOk(row.open_href)) {
        actions.appendChild(primary('Open in ' + pageName(row.open_href) + ' →', null, row.open_href));
      }
    }
    var leave = ghost('Leave it', function () { decide(entry, leave); });
    actions.appendChild(leave);
    if ((offer || dr) && hrefOk(row.open_href)) actions.appendChild(ghost('Open in ' + pageName(row.open_href) + ' →', null, row.open_href));
    if (row.stake_label) actions.appendChild(el('span', 'tc-gain bcn-mono', String(row.stake_label)));
    var actBar = el('div', 'tc-morph-actions');
    actBar.appendChild(actions);
    box.appendChild(actBar);

    if (list.length > 1) {
      var i = list.indexOf(entry);
      var nav = el('div', 'tc-nav');
      var pv = ghost('←', function () { step(-1); });
      pv.setAttribute('aria-label', 'Previous');
      var nx = ghost('→', function () { step(1); });
      nx.setAttribute('aria-label', 'Next');
      nav.appendChild(pv);
      nav.appendChild(el('span', 'bcn-mono', (i + 1) + ' of ' + list.length + ' need you'));
      nav.appendChild(nx);
      actBar.appendChild(nav);
    }
    return box;
  }

  function focusArea(area) {
    var box = el('div', 'tc-focus-area');
    box.setAttribute('data-area-focus', area);
    box.appendChild(back());
    if (S.loops[area] && STAGES()) {
      if (!S.loopData[area]) runLoop(area);
      box.appendChild(loopPanel(area));
      return box;
    }
    var w = watchByArea()[area] || { checks: 0, failed: 0, pending: 0, left: 0 };
    var name = areaLabel(area);
    var mine = live().filter(function (e) { return areaOf(e) === area; });
    box.appendChild(ctx(mine.length ? 'warn' : w.checks ? 'pos' : 'quiet', name));
    box.appendChild(headline(w.pending ? 'Reading ' + name + '…'
      : !w.checks && !w.figure ? 'Nothing watches ' + name + ' yet.'
      : w.failed ? name + ' could not be read.'
      : mine.length ? (mine.length === 1 ? 'One thing in ' + name + ' needs you.' : mine.length + ' things in ' + name + ' need you.')
      : w.left ? 'What ' + name + ' raised has been left, and has not moved since.'
      : 'Nothing in ' + name + ' needs you right now.', null));
    if (mine.length) {
      var sh = el('div', 'tc-sheet tc-sheet--list');
      mine.forEach(function (e) {
        var b = el('button', 'tc-sheet-pick');
        b.type = 'button';
        b.setAttribute('data-open', e.check.check_key);
        b.appendChild(el('b', null, e.rows[0].headline));
        if (e.rows[0].stake_label) b.appendChild(el('span', 'bcn-mono', e.rows[0].stake_label));
        b.addEventListener('click', function () { go('story', e.check.check_key); });
        sh.appendChild(b);
      });
      box.appendChild(sh);
    }
    var def = S.areas.filter(function (a) { return a.area_key === area; })[0];
    var row = el('div', 'tc-row');
    if (!w.checks && !w.figure) {
      var p = primary('Ask SILO to watch ' + name, function () { ask('Watch ' + name + ' for me: what should I know about it every day?'); });
      row.appendChild(p);
    }
    if (def && hrefOk(def.open_href)) row.appendChild(ghost('Open ' + pageName(def.open_href) + ' →', null, def.open_href));
    box.appendChild(row);
    return box;
  }

  function focusWork(href) {
    var box = el('section', 'tc-work');
    box.setAttribute('data-work', '');
    var head = el('div', 'tc-work-head');
    var back = el('button', 'tc-back tc-back--pill', '← Story');
    back.type = 'button';
    back.addEventListener('click', function () { closeWork(); });
    head.appendChild(back);
    head.appendChild(el('h3', 'tc-work-title', pageName(href)));
    var pop = el('a', 'bcn-btn bcn-btn--ghost bcn-btn--sm', 'Pop out ↗');
    pop.href = href;
    pop.target = '_blank';
    pop.rel = 'noopener';
    head.appendChild(pop);
    box.appendChild(head);
  var frame = el('iframe', 'tc-work-frame');
    frame.setAttribute('title', pageName(href));
    frame.setAttribute('src', embedSrc(href));
    frame.setAttribute('loading', 'lazy');
    box.appendChild(frame);
    return box;
  }

  function motionCard(cls, st, title, detail) {
    var c = el('article', 'tc-card ' + cls);
    var hd = el('header', 'tc-card-st');
    hd.appendChild(el('i'));
    hd.appendChild(el('span', null, st));
    c.appendChild(hd);
    c.appendChild(el('p', null, title));
    if (detail) c.appendChild(el('small', null, detail));
    return c;
  }
  function offers() {
    var out = [], seen = {};
    live().slice(0, 4).forEach(function (e) {
      recordsOf(e.rows[0]).forEach(function (rec) {
        capsFor(rec).forEach(function (c) {
          var k = c.capability + '|' + rec.key;
          if (seen[k]) return;
          seen[k] = true;
          out.push({ cap: c, rec: rec, entry: e, key: k });
        });
      });
    });
    return out.slice(0, 6);
  }
  function renderMotion() {
    var pane = S.root && S.root.querySelector('[data-motion]');
    if (!pane) return;
    pane.textContent = '';
    var cardHdr = el('div', 'bcn-card-header bcn-card-header--dark');
    cardHdr.appendChild(el('h2', null, 'In motion'));
    cardHdr.appendChild(el('span', 'bcn-card-meta', 'SILO and you'));
    pane.appendChild(cardHdr);
    var body = el('div', 'bcn-card-body tc-pane-body');
    pane.appendChild(body);
    var list = offers();
    list.forEach(function (o) {
      var d = S.drafts[o.key];
      var what = verb(o.cap) + ' · ' + (o.rec.label || o.rec.key);
      if (!d) {
        var c = motionCard('tc-card--offer', 'SILO can', what, o.entry.check.title);
        var b = el('button', 'bcn-btn bcn-btn--sm', 'Prepare');
        b.type = 'button';
        b.addEventListener('click', function () { S.pick[o.entry.check.check_key] = o.key; prepare(o).then(render); });
        c.appendChild(b);
        body.appendChild(c);
      } else if (d.state === 'preparing' || d.state === 'running') {
        body.appendChild(motionCard('tc-card--busy', d.state === 'preparing' ? 'Preparing…' : 'Carrying it out…', what));
      } else if (d.state === 'needs') {
        var n = motionCard('tc-card--ready', 'SILO needs one answer', (d.needs && d.needs.question) || what);
        var opts = (d.needs && (d.needs.choices || d.needs.options)) || [];
        var row = el('div', 'tc-choices');
        opts.slice(0, 8).forEach(function (opt) {
          var label = typeof opt === 'string' ? opt : (opt.label || opt.value);
          var value = typeof opt === 'string' ? opt : (opt.value || opt.label);
          var ob = el('button', 'bcn-btn bcn-btn--sm', label);
          ob.type = 'button';
          ob.addEventListener('click', function () {
            var inputs = Object.assign({}, d.inputs || {});
            inputs[(d.needs && (d.needs.key || d.needs.name)) || 'value'] = value;
            S.pick[o.entry.check.check_key] = o.key;
            prepare(o, inputs).then(render);
          });
          row.appendChild(ob);
        });
        if (!opts.length) row.appendChild(el('span', 'tc-muted', 'Answer it in Ask SILO.'));
        n.appendChild(row);
        body.appendChild(n);
      } else if (d.state === 'ready') {
        var offer = { cap: o.cap, rec: o.rec, entry: o.entry, key: o.key };
        var r = motionCard('tc-card--ready', 'Ready for you', d.action.title || what, 'Nothing changes until you press');
        var ab = el('button', 'bcn-btn bcn-btn--primary bcn-btn--sm', 'Approve');
        ab.type = 'button';
        ab.addEventListener('click', function () { approve(offer).then(render); });
        r.appendChild(ab);
        body.appendChild(r);
      } else if (d.state === 'done') {
        body.appendChild(motionCard('tc-card--done', d.watchError ? 'Done' : 'Done · watching the outcome',
          d.message || (d.action && d.action.title) || what, d.watchError || null));
      } else {
        body.appendChild(motionCard('tc-card--failed', 'Not done', d.error || what));
      }
    });
    S.marks.filter(function (m) { return m.kind === 'watch' && !m.cleared_at; }).slice(0, 4).forEach(function (m) {
      var e = S.entries[m.check_key];
      var now = e && e.rows && e.rows[0] ? String(e.rows[0].watch) : null;
      var moved = now !== null && now !== m.watch_value;
      var gone = e && !e.pending && !e.failed && !e.broken && !e.rows.length;
      var st = gone ? 'Watching · nothing to say now' : moved ? 'Watching · it has moved' : 'Watching · no change yet';
      body.appendChild(motionCard('tc-card--watch' + (moved || gone ? ' tc-card--moved' : ''), st, m.note, 'since ' + ago(m.created_at)));
    });
    S.marks.filter(function (m) { return m.kind === 'decision' && !m.cleared_at; }).slice(0, 4).forEach(function (m) {
      var e = S.entries[m.check_key];
      var holds = e && e.rows && e.rows[0] && String(e.rows[0].watch) === m.watch_value;
      var c = motionCard('tc-card--decided', holds ? 'Left · remembered' : 'Left · it has moved since', m.note,
        (m.created_by === S.userId ? 'by you' : 'by a teammate') + ' · ' + ago(m.created_at));
      if (m.created_by === S.userId) {
        var b = el('button', 'bcn-btn bcn-btn--sm', 'Bring it back');
        b.type = 'button';
        b.addEventListener('click', function () { reopen(m); });
        c.appendChild(b);
      }
      body.appendChild(c);
    });
    S.history.slice(0, 4).forEach(function (h) {
      body.appendChild(motionCard('tc-card--past', h.status === 'done' ? 'Done' : String(h.status || ''),
        h.title || h.what || h.capability, ago(h.settled_at || h.approved_at)));
    });
    if (!body.querySelector('.tc-card')) body.appendChild(el('p', 'tc-muted', 'Nothing in motion yet.'));
    body.appendChild(el('div', 'tc-pane-foot bcn-mono', 'Drafts only. Nothing is sent, spent or changed until you press.'));
  }

  function renderFilter() {
    var bar = S.root && S.root.querySelector('[data-filter]');
    if (!bar) return;
    bar.textContent = '';
    var w = watchByArea();
    var need = live().length;
    var watched = S.areas.filter(function (a) {
      var x = w[a.area_key];
      return (x && (x.checks || x.figure)) || !!S.loops[a.area_key];
    }).length;
    bar.appendChild(el('span', 'bcn-filter', ''));
    var k = bar.lastChild;
    k.appendChild(el('span', 'bcn-filter-k', 'Loops'));
    k.appendChild(document.createTextNode(' '));
    k.appendChild(el('span', 'bcn-filter-v', S.areas.length + ' areas'));
    if (need) {
      var m = el('span', 'bcn-filter-meta');
      var mb = el('b');
      mb.style.color = 'var(--bcn-neg)';
      mb.textContent = String(need);
      m.appendChild(mb);
      m.appendChild(document.createTextNode(' need you'));
      bar.appendChild(m);
    }
    bar.appendChild(el('span', 'bcn-filter-meta', 'Watching ' + watched + ' of ' + S.areas.length));
  }

  function focusGap(key) {
    var def = S.handoffs[key];
    var h = S.hand[key];
    var box = el('div', 'tc-focus-gap');
    box.setAttribute('data-gap-focus', key);
    box.appendChild(back());
    var st = handState(key);
    box.appendChild(ctx(st.state === 'break' ? 'neg' : st.state === 'weak' ? 'warn' : 'quiet',
      nameOf(def.from_area) + ' → ' + nameOf(def.to_area) + ' · '
      + (st.state === 'break' ? 'broken hand-off' : st.state === 'weak' ? 'weak hand-off' : st.state === 'flow' ? 'flowing' : 'not read')));
    // A read that failed says so: an older answer and its fix are never
    // shown as current. A re-read still running keeps the last answer.
    var r = h && !h.failed ? h.row : null;
    box.appendChild(headline(r ? r.headline : h && h.failed ? 'This hand-off could not be read.' : 'Reading this hand-off…', null));
    // The from-area's own loop is where the stuck records are.
    if (S.loops[def.from_area] && STAGES() && st.state !== 'flow') {
      if (!S.loopData[def.from_area]) runLoop(def.from_area);
      var lp = loopPanel(def.from_area);
      lp.classList.add('ts-area--in-gap');
      box.appendChild(lp);
    }
    var row = el('div', 'tc-row');
    if (r && hrefOk(r.open_href)) row.appendChild(primary('Open ' + pageName(r.open_href) + ' →', null, r.open_href));
    [def.from_area, def.to_area].forEach(function (a) {
      if (live().some(function (e) { return areaOf(e) === a; })) row.appendChild(ghost('See ' + areaLabel(a), function () { pressArea(a); }));
    });
    if (r && num(r.n) !== null && num(r.n) > 0) row.appendChild(el('span', 'tc-gain bcn-mono', num(r.n).toLocaleString('en-US') + ' stuck here'));
    box.appendChild(row);
    return box;
  }

  /* ------------------------------------------------------- done since */

  function renderDone() {
    var btn = S.root && S.root.querySelector('[data-done]');
    var pop = S.root && S.root.querySelector('[data-donepop]');
    if (!btn || !pop) return;
    var done = S.history.filter(function (h) { return h.status === 'done'; });
    var watches = S.marks.filter(function (m) { return m.kind === 'watch' && !m.cleared_at; });
    var decisions = S.marks.filter(function (m) { return m.kind === 'decision' && !m.cleared_at; });
    btn.textContent = '';
    btn.appendChild(el('span', 'tc-done-n', '✓ ' + done.length));
    btn.appendChild(document.createTextNode(' done this week'));
    pop.textContent = '';
    function item(title, small, extra) {
      var d = el('div', 'tc-pop-i');
      d.appendChild(el('div', null, title));
      if (small) d.appendChild(el('small', null, small));
      if (extra) d.appendChild(extra);
      pop.appendChild(d);
    }
    done.slice(0, 6).forEach(function (h) { item(h.title || h.what || h.capability, ago(h.settled_at || h.approved_at)); });
    watches.slice(0, 4).forEach(function (m) {
      var e = S.entries[m.check_key];
      var now = e && e.rows && e.rows[0] ? String(e.rows[0].watch) : null;
      var gone = e && !e.pending && !e.failed && !e.broken && !e.rows.length;
      item(m.note, (gone ? 'Watching · nothing to say now' : now !== null && now !== m.watch_value ? 'Watching · it has moved' : 'Watching · no change yet') + ' · since ' + ago(m.created_at));
    });
    decisions.slice(0, 4).forEach(function (m) {
      var e = S.entries[m.check_key];
      var holds = e && e.rows && e.rows[0] && String(e.rows[0].watch) === m.watch_value;
      var extra = null;
      if (m.created_by === S.userId) {
        extra = ghost('Bring it back', function () { reopen(m); });
      }
      item(m.note, (holds ? 'Left · remembered' : 'Left · it has moved since') + ' · ' + (m.created_by === S.userId ? 'by you' : 'by a teammate'), extra);
    });
    if (!pop.children.length) pop.appendChild(el('div', 'tc-pop-i tc-muted', 'Nothing carried out this week yet.'));
    pop.appendChild(el('div', 'tc-pop-foot bcn-mono', 'Drafts only. Nothing is sent, spent or changed until someone presses.'));
  }

  /* ----------------------------------------------------------------- page */

  function status(msg, type) {
    var s = document.getElementById('status');
    if (!s) return;
    s.className = 'bcn-status bcn-status--' + (type || 'info');
    s.textContent = msg;
    s.hidden = false;
    setTimeout(function () { s.hidden = true; }, 4000);
  }

  function renderClock() {
    var clock = S.root && S.root.querySelector('[data-clock]');
    if (!clock) return;
    var all = S.checks.map(function (c) { return S.entries[c.check_key]; }).filter(Boolean);
    var pending = all.filter(function (e) { return e.pending; }).length;
    var broke = all.filter(function (e) { return e.failed || e.broken; }).length;
    clock.textContent = (pending ? 'Reading ' + (all.length - pending) + ' of ' + all.length + ' checks'
        : 'Read ' + (S.readAt ? S.readAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '') + ' · ' + all.length + ' checks')
      + (broke ? ' · ' + broke + ' could not be read' : '')
      + (S.live ? ' · live' : '');
    clock.parentNode.classList.toggle('tc-live--busy', pending > 0);
    clock.parentNode.classList.toggle('tc-live--on', !!S.live);
    renderNow(pending, all.length);
  }

  /* The line under the field: what SILO is doing now, or the last thing it
   * saw happen. Never invented: a read in progress, a live write, or how much
   * of the business is watched. */
  function renderNow(pending, total) {
    var now = S.root && S.root.querySelector('[data-now]');
    if (!now) return;
    now.textContent = '';
    if (pending) {
      now.appendChild(el('span', 'tc-spin'));
      now.appendChild(el('span', 'tc-shimmer', 'Reading the business · ' + (total - pending) + ' of ' + total + ' checks in'));
      return;
    }
    if (S.lastLive && Date.now() - S.lastLive.at < 15 * 60 * 1000) {
      now.appendChild(el('i', 'tc-now-dot'));
      now.appendChild(el('span', null, S.lastLive.text + ' · ' + new Date(S.lastLive.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })));
      return;
    }
    var w = watchByArea();
    var watched = S.areas.filter(function (a) { var x = w[a.area_key]; return (x && (x.checks || x.figure)) || !!S.loops[a.area_key]; }).length;
    now.appendChild(el('i', 'tc-now-dot' + (S.live ? ' tc-now-dot--on' : '')));
    now.appendChild(el('span', null, 'Watching ' + watched + ' of ' + S.areas.length + ' areas' + (S.live ? ', live' : '')));
  }

  function renderBreaks() {
    var b = S.root && S.root.querySelector('[data-breaks]');
    if (!b) return;
    var t = trouble();
    var breaks = t.filter(function (x) { return x.s.state === 'break'; }).length;
    b.hidden = !t.length;
    b.textContent = breaks ? breaks + (breaks === 1 ? ' break' : ' breaks') + ' in the loop'
      : t.length + (t.length === 1 ? ' weak hand-off' : ' weak hand-offs');
    b.classList.toggle('tc-breaks--weak', !breaks);
  }

  function render() {
    if (!S.root) return;
    var morph = S.root.querySelector('[data-stage]');
    var stage = morph && morph.querySelector('.tc-field');
    var head = stage && stage.querySelector('[data-head]');
    if (!head) return;
    var all = S.checks.map(function (c) { return S.entries[c.check_key]; }).filter(Boolean);
    var pending = all.filter(function (e) { return e.pending; }).length;
    var broke = all.filter(function (e) { return e.failed || e.broken; }).length;
    renderClock();
    renderBreaks();
    renderDone();
    renderFilter();
    var list = live();
    if (S.mode === 'gap' && !S.handoffs[S.gap]) S.mode = 'story';
    if (S.mode === 'area' && !isArea(S.focus)) S.mode = 'story';
    if (S.workHref && !hrefOk(S.workHref)) S.workHref = null;
    var hold = S.mode === 'story' && S.cur && pending && !list.some(function (e) { return e.check.check_key === S.cur; });
    if (RING()) RING().draw(ringModel());
    morph.classList.toggle('tc-stage--work', !!S.workHref);
    morph.classList.toggle('tc-stage--area', !S.workHref && S.mode === 'area');
    morph.classList.toggle('tc-stage--story', !S.workHref && S.mode === 'story' && !!list.length);
    morph.classList.toggle('tc-stage--locator', !S.workHref && S.mode !== 'area');
    var mstate = S.workHref ? 'work' : S.mode === 'area' ? 'focus' : (S.mode === 'story' && list.length ? 'story' : 'rest');
    morph.setAttribute('data-state', mstate);
    if (hold && !S.workHref) {
      renderMotion();
      return;
    }

    var id, node, storyEntry = null;
    if (S.workHref) {
      id = 'work:' + S.workHref;
      if (head.getAttribute('data-id') === id && head.querySelector('.tc-work-frame')) {
        S.lastId = id;
        renderRail(list, storyEntry);
        renderLoopFoot(list);
        renderMotion();
        return;
      }
      node = focusWork(S.workHref);
    } else if (S.mode === 'gap') { id = 'gap:' + S.gap; node = focusGap(S.gap); }
    else if (S.mode === 'area') { id = 'area:' + S.focus; node = focusArea(S.focus); }
    else if (list.length) {
      var e = current();
      if (S.cur && e.check.check_key !== S.cur && !pending) S.cur = null;
      storyEntry = e;
      id = 'story:' + e.check.check_key;
      node = focusStory(e, list);
    } else {
      id = 'empty';
      node = el('div', 'tc-focus-empty');
      var quiet = ranked().length - list.length;
      node.appendChild(headline(pending ? 'Reading the business…'
        : broke && broke === all.length ? 'None of the checks could be read, so this page cannot say what needs you.'
        : quiet ? 'Everything here has been left, and nothing has moved since.'
        : 'Nothing these checks watch needs you right now.', null));
      if (broke && broke === all.length) node.classList.add('tc-focus-empty--bad');
      var tr = trouble();
      if (!pending && tr.length) {
        var row = el('div', 'tc-row');
        row.appendChild(primary('See the ' + (tr[0].s.state === 'break' ? 'break' : 'weak hand-off'), function () { go('gap', tr[0].key); }));
        node.appendChild(row);
      }
    }
    var keepScroll = head.firstChild && head.getAttribute('data-id') === id ? head.scrollTop : 0;
    head.textContent = '';
    if (S.lastId !== id) node.classList.add('tc-swap');
    S.lastId = id;
    head.setAttribute('data-id', id);
    head.appendChild(node);
    if (keepScroll) head.scrollTop = keepScroll;
    var foot = stage.querySelector('[data-rest]');
    foot.textContent = '';
    var left = ranked().length - list.length;
    if (left) foot.appendChild(el('div', 'tc-quiet bcn-mono', left + (left === 1 ? ' story is' : ' stories are') + ' left until it moves.'));
    if (broke && broke < all.length) foot.appendChild(el('div', 'tc-quiet bcn-mono', broke + (broke === 1 ? ' check' : ' checks') + ' could not be read and ' + (broke === 1 ? 'is' : 'are') + ' not on this page.'));
    renderRail(list, storyEntry);
    renderLoopFoot(list);
    renderMotion();
  }

  function renderLoopFoot(list) {
    var foot = S.root && S.root.querySelector('[data-loop-foot]');
    if (!foot) return;
    var need = list.length;
    var t = trouble();
    foot.textContent = '';
    if (need) {
      foot.appendChild(el('span', null, need + ' need you'));
      foot.appendChild(document.createTextNode(' · '));
    }
    foot.appendChild(el('span', null, 'press an area to zoom'));
    if (t.length) {
      foot.appendChild(document.createTextNode(' · '));
      foot.appendChild(el('span', null, t.length + ' hand-off' + (t.length === 1 ? '' : 's')));
    }
  }

  /* Every press lands here: the centre changes and the ring turns to it. */
  function go(mode, key) {
    S.workHref = null;
    S.mode = mode;
    if (mode === 'story') S.cur = key || null;
    if (mode === 'area') S.focus = key;
    if (mode === 'gap') S.gap = key;
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (document.startViewTransition && !calm) {
      // A press that lands before the last cross-over ends skips it; that is
      // not an error, the new view simply arrives without the fade.
      var t = document.startViewTransition(render);
      if (t && t.ready) t.ready.catch(function () {});
    } else render();
  }
  /* An area with its own loop zooms into it; one with stories brings its
   * biggest into the centre; one with neither says what is true of it. */
  function pressArea(k) {
    if (S.loops[k] && STAGES()) return go('area', k);
    var mine = live().filter(function (e) { return areaOf(e) === k; });
    if (mine.length) return go('story', mine[0].check.check_key);
    go('area', k);
  }
  function step(d) {
    var list = live();
    if (list.length < 2) return;
    var i = Math.max(0, list.indexOf(current()));
    go('story', list[(i + d + list.length) % list.length].check.check_key);
  }
  function ask(q) {
    window.location.href = '/v2/silo-chat.html?q=' + encodeURIComponent(String(q).slice(0, 500));
  }

  /* On a wide screen the canvas is exactly the window below the header. */
  function fit() {
    var wrap = S.root && S.root.closest('.tc-wrap');
    if (!wrap) return;
    if (window.innerWidth <= 760) { wrap.style.minHeight = ''; return; }
    var top = wrap.getBoundingClientRect().top;
    wrap.style.minHeight = Math.max(520, window.innerHeight - top - 8) + 'px';
  }

  function shell(root) {
    root.textContent = '';
    var bar = el('div', 'tc-bar-top');
    var left = el('div', 'tc-bar-l');
    var liveEl = el('div', 'tc-live');
    liveEl.appendChild(el('i'));
    var c = el('span', 'bcn-mono');
    c.setAttribute('data-clock', '');
    liveEl.appendChild(c);
    left.appendChild(liveEl);
    bar.appendChild(left);
    var right = el('div', 'tc-bar-r');
    var br = el('button', 'tc-breaks');
    br.type = 'button';
    br.hidden = true;
    br.setAttribute('data-breaks', '');
    br.addEventListener('click', function () {
      var t = trouble();
      if (!t.length) return;
      var i = S.mode === 'gap' ? t.map(function (x) { return x.key; }).indexOf(S.gap) : -1;
      go('gap', t[(i + 1) % t.length].key);
    });
    right.appendChild(br);
    var db = el('button', 'tc-donebtn');
    db.type = 'button';
    db.setAttribute('data-done', '');
    db.setAttribute('aria-expanded', 'false');
    var pop = el('div', 'tc-pop');
    pop.setAttribute('data-donepop', '');
    pop.hidden = true;
    db.addEventListener('click', function (ev) {
      ev.stopPropagation();
      pop.hidden = !pop.hidden;
      db.setAttribute('aria-expanded', pop.hidden ? 'false' : 'true');
    });
    document.addEventListener('click', function (ev) {
      if (!pop.hidden && !pop.contains(ev.target)) { pop.hidden = true; db.setAttribute('aria-expanded', 'false'); }
    });
    right.appendChild(db);
    right.appendChild(pop);
    bar.appendChild(right);
    root.appendChild(bar);

    var pulse = el('div', 'bcn-kpi-band');
    pulse.setAttribute('data-pulse', '');
    pulse.hidden = true;
    root.appendChild(pulse);

    var filt = el('div', 'bcn-filter-bar');
    filt.setAttribute('data-filter', '');
    root.appendChild(filt);

    var canvas = el('div', 'tc-canvas');
    var morph = el('main', 'tc-morph bcn-card');
    morph.setAttribute('data-stage', '');
    morph.classList.add('tc-stage');
    var morphTop = el('div', 'tc-morph-top');
    morphTop.setAttribute('data-rail', '');
    morphTop.hidden = true;
    morph.appendChild(morphTop);
    var field = el('div', 'tc-field tc-morph-mid');
    var focus = el('div', 'tc-focus');
    focus.setAttribute('data-head', '');
    focus.setAttribute('aria-live', 'polite');
    field.appendChild(focus);
    var loopFoot = el('div', 'tc-morph-foot');
    var loopLbl = el('p', 'tc-loop-label');
    loopLbl.appendChild(document.createTextNode('The business '));
    loopLbl.appendChild(el('span', 'bcn-card-meta', '— press an area to zoom'));
    loopFoot.appendChild(loopLbl);
    var loopWrap = el('div', 'tc-loop-wrap');
    var ring = el('div', 'tc-ringhost');
    ring.setAttribute('data-ring', '');
    loopWrap.appendChild(ring);
    loopFoot.appendChild(loopWrap);
    var loopMeta = el('p', 'tc-loop-foot bcn-mono');
    loopMeta.setAttribute('data-loop-foot', '');
    loopFoot.appendChild(loopMeta);
    field.appendChild(loopFoot);
    var rest = el('div', 'tc-field-foot');
    rest.setAttribute('data-rest', '');
    field.appendChild(rest);
    morph.appendChild(field);
    var pane = el('aside', 'tc-pane bcn-card');
    pane.setAttribute('data-motion', '');
    pane.setAttribute('aria-live', 'polite');
    canvas.appendChild(morph);
    canvas.appendChild(pane);
    root.appendChild(canvas);

    var bottom = el('div', 'tc-bottom tc-ask');
    var now = el('div', 'tc-now');
    now.setAttribute('data-now', '');
    bottom.appendChild(now);
    bottom.appendChild(el('span', 'bcn-mono tc-ask-tag', '✦ Ask'));
    var form = el('form', 'tc-cmd');
    form.setAttribute('role', 'search');
    var input = el('input', 'bcn-field');
    input.type = 'text';
    input.name = 'q';
    input.placeholder = 'Ask SILO or tell it what to do';
    input.setAttribute('aria-label', 'Ask SILO');
    input.autocomplete = 'off';
    var send = el('button', 'bcn-btn bcn-btn--dark', 'Send');
    send.type = 'submit';
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var v = input.value.trim();
      if (v) ask(v);
    });
    form.appendChild(input);
    form.appendChild(send);
    bottom.appendChild(form);
    root.appendChild(bottom);

    var banners = el('div');
    root.appendChild(banners);
    if (RING()) {
      RING().mount(ring, {
        onArea: pressArea,
        onGap: function (k) { go('gap', k); },
        // The focus is the rectangle that fits inside the ring, so its
        // corners never sit on an area's label.
        onGeo: function () { /* ring is a locator strip; focus fills the card */ }
      });
    }
    if (LOOP()) LOOP().bannersMount(banners, S.company && S.company.id, function (key) { go('story', key); });

    document.addEventListener('keydown', function (ev) {
      if ((ev.metaKey || ev.ctrlKey) && String(ev.key).toLowerCase() === 'k') { ev.preventDefault(); input.focus(); return; }
      var t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (ev.key === 'ArrowRight' && S.mode === 'story') step(1);
      else if (ev.key === 'ArrowLeft' && S.mode === 'story') step(-1);
      else if (ev.key === 'Escape' && S.workHref) closeWork();
      else if (ev.key === 'Escape' && S.mode !== 'story') go('story', null);
      else if (ev.key === 'Enter' && (t === document.body || !t)) {
        var p = S.root.querySelector('[data-head] [data-primary]');
        if (p) { ev.preventDefault(); p.click(); }
      }
    });
  }

  /* What changed since the last read: every check that answered (a story left
   * until it moves still answered), and the ones that failed, which are never
   * announced as having gone quiet. */
  function announce() {
    if (!LOOP()) return;
    var answered = [], failed = {};
    S.checks.forEach(function (c) {
      var e = S.entries[c.check_key];
      if (!e || e.pending) return;
      if (e.failed || e.broken) failed[c.check_key] = true;
      else if (e.rows.length) answered.push({ check: e.check, rows: e.rows });
    });
    var result = LOOP().observe(answered, failed);
    LOOP().show(result, function (key) {
      var c = S.checks.filter(function (x) { return x.check_key === key; })[0];
      return c ? c.title : null;
    });
  }

  async function refresh() {
    if (S.reading) return;
    S.reading = true;
    try {
      await Promise.all([runChecks(), runPulses(), runHandoffs()].concat(Object.keys(S.loops || {}).map(runLoop)));
      announce();
      render();
      await loadCards();
    } finally {
      S.reading = false;
    }
  }

  async function boot(opts) {
    S.db = opts.db;
    S.company = opts.company;
    S.functionsUrl = String(opts.functionsUrl || '').replace(/\/$/, '');
    S.anonKey = String(opts.anonKey || '');
    S.root = document.getElementById('tc-root');
    try {
      var u = await S.db.auth.getUser();
      S.userId = u && u.data && u.data.user ? u.data.user.id : null;
    } catch (e) { S.userId = null; }
    shell(S.root);
    fit();
    window.addEventListener('resize', fit);
    try {
      await loadAll();
    } catch (e) {
      var dh = S.root.querySelector('[data-head]');
      if (dh) dh.appendChild(el('div', 'tc-focus-empty tc-focus-empty--bad', 'Today could not be read: ' + String((e && e.message) || e)));
      return;
    }
    render();
    await refresh();
    subscribeLive();
    // Outcomes arrive later than the press (a ship date, a status someone
    // else changes), so the page reads again every five minutes -- never
    // while the tab is hidden, and never on top of a read already running.
    setInterval(function () {
      if (document.hidden || S.reading) return;
      refresh();
    }, 5 * 60 * 1000);
  }

  window.SiloToday = { boot: boot, refresh: function () { return refresh(); }, openWork: openWork, closeWork: closeWork,
    _shapeOf: shapeOf, _keysLiteral: keysLiteral };
})();
