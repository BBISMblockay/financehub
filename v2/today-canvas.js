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
  var INTEGRATION_SPRITE = '/assets/landing/integration-icons.svg?v=20261216a';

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

  var S = { moves: 0, reads: {}, autoRead: false, follow: null,
    prep: [], steps: [], prepSel: null, grant: null, prepOff: true, bgSources: {},
    db: null, company: null, root: null, functionsUrl: '',
    checks: [], checksAll: [], offers: [], mutes: [], watch: {}, menu: null, entries: {}, types: {}, caps: [], marks: [], cards: {},
    history: [], drafts: {}, userId: null, anonKey: '', readAt: null, linking: false,
    areas: [], focus: null, mode: 'story', cur: null, gap: null, lastId: null, lastLive: null,
    handoffs: {}, hand: {}, pick: {},
    loops: {}, loopData: {}, loopSel: {}, loopActs: {}, loopMoved: {},
    pulses: {}, pulseData: {},
    found: null, storyWork: null,
    ask: null, askLog: [], kept: [], keptData: {}, palItems: []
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
  function keysLiteral(keys, cap) {
    var list = keys.slice(0, cap || KEY_CAP).map(function (k) {
      return "'" + String(k).slice(0, 200).split("'").join("''") + "'";
    });
    return 'array[' + list.join(', ') + ']::text[]';
  }
  /* One read. A statement timeout is tried ONCE more: the first, cancelled
   * read has pulled the table's pages into cache, so a cold first visit is
   * not reported as a check that "could not be read". */
  /* Worth one more try: a read the server gave up on or never carried. A
   * refusal (RLS, a column that is not there) is the same on the second go, so
   * only these are tried again. */
  function transient(err) {
    var m = String((err && err.message) || '');
    return /statement timeout|canceling statement|connection terminated|failed to fetch|networkerror|network request failed|load failed|\b(502|503|504)\b/i.test(m);
  }
  async function readOnly(query) {
    var r = await S.db.rpc('chat_run_readonly_query', { query: query, p_offset: 0 });
    if (r.error && transient(r.error)) r = await S.db.rpc('chat_run_readonly_query', { query: query, p_offset: 0 });
    return r;
  }
  async function run(query) {
    var r = await readOnly(query);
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
        : Promise.resolve({ data: null }),
      // Its own read: between a merge and its apply the columns do not
      // exist, and every check must still be drawn.
      S.db.from('silo_today_checks').select('check_key, drill_by, drill_query').eq('active', true).not('drill_query', 'is', null),
      // Watchers SILO offers for an area, and what this person paused. Both
      // their own reads: before the tables exist there are none of either.
      // '*': what an offer needs (ready_query, connect_*) arrived later, and
      // naming a column that is not there yet would lose every offer.
      S.db.from('silo_today_watch_offers').select('*').eq('active', true),
      S.db.from('silo_today_watch_mutes').select('*'),
      // What a board's row is and can do. Its own read for the same reason.
      S.db.from('silo_record_types').select('*').eq('active', true),
      // Who may start a watch; the database decides again when they press.
      S.company && S.company.id && S.userId
        ? S.db.from('entity_memberships').select('role').eq('entity_id', S.company.id).eq('user_id', S.userId).maybeSingle()
        : Promise.resolve({ data: null })
    ]);
    S.isAdmin = /^(owner_)?admin$/.test((res[14] && res[14].data && res[14].data.role) || '');
    if (res[0].error) throw new Error(res[0].error.message || 'Checks could not be read');
    // A check this person paused (until a date) or stopped just for them is
    // not run for them: its area reads as unwatched, with a way back.
    S.mutes = ((res[12] && !res[12].error && res[12].data) || []).filter(function (m) { return m && m.check_key && m.check_key.indexOf('area.') !== 0 && muteEnd(m) > Date.now(); });
    var muted = {};
    S.mutes.forEach(function (m) { muted[m.check_key] = m; });
    S.checksAll = res[0].data || [];
    S.checks = S.checksAll.filter(function (c) { return !muted[c.check_key]; });
    // A workspace's own offer overrides the shipped one of the same key.
    var offers = {};
    ((res[11] && !res[11].error && res[11].data) || []).forEach(function (o) {
      if (!o || !o.offer_key || !isAreaKey(o.area_key)) return;
      var cur = offers[o.offer_key];
      if (!cur || (o.company_entity_id && !cur.company_entity_id)) offers[o.offer_key] = o;
    });
    S.offers = Object.keys(offers).map(function (k) { return offers[k]; });
    // A workspace's own type overrides the shipped one of the same name.
    S.types = {};
    (res[1].data || []).forEach(function (t) {
      var cur = S.types[t.record_type];
      if (!cur || (t.company_entity_id && !cur.company_entity_id)) S.types[t.record_type] = t;
    });
    // A workspace's own type that says nothing about rows keeps the shipped answer.
    var says = function (w) { return (w.key_columns || []).length + (w.alias_columns || []).length + (w.row_actions || []).length > 0; };
    ((res[13] && !res[13].error && res[13].data) || []).slice().sort(function (a, b) { return !!a.company_entity_id - !!b.company_entity_id; })
      .forEach(function (w) { if (S.types[w.record_type] && says(w)) Object.assign(S.types[w.record_type], { key_columns: w.key_columns, alias_columns: w.alias_columns, alias_query: w.alias_query, row_actions: w.row_actions, needs_query: w.needs_query, date_columns: w.date_columns, date_action: w.date_action, waiting_query: w.waiting_query, next_offer: w.next_offer }); });
    works().forEach(function (w) { w.again(); });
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
    S.drills = {};
    ((res[10] && !res[10].error && res[10].data) || []).forEach(function (r) {
      if (r && r.check_key && r.drill_by && r.drill_query) S.drills[r.check_key] = r;
    });
    var lg = res[9] && !res[9].error && res[9].data && res[9].data.logo_url;
    S.logo = typeof lg === 'string' && /^https:\/\/[^\s"'<>]+$/.test(lg) ? lg : null;
    try {
      var h = await S.db.rpc('silo_action_history', { p_since: new Date(Date.now() - 7 * 864e5).toISOString(), p_limit: 8 });
      S.history = Array.isArray(h.data) ? h.data : [];
    } catch (e) { S.history = []; }
  }

  // A re-read reads the checks one at a time and renders as each answers, so
  // what a check already told us has to survive its own next read. It used to
  // not: S.entries was emptied first, so the renders in between drew a page
  // that shrank to one story and grew back. The attention queue's focused row
  // went with it, and because the row to return to is read off
  // document.activeElement, one render without it moved focus to the heading
  // and the key was gone for good -- the row never came back when it did.
  function runChecks() {
    var prev = S.entries || {};
    S.entries = {};
    S.readAt = new Date();
    return Promise.all(S.checks.map(function (c) { return runOne(c, prev[c.check_key]); }));
  }
  function runOne(check, prev) {
    {
      // Pending keeps the last answer; only a new answer, or a read that could
      // not be made at all, replaces it.
      var entry = { check: check, rows: (prev && prev.rows) || [], pending: true, failed: false, broken: false,
        shape: (prev && prev.shape) || null };
      S.entries[check.check_key] = entry;
      var q;
      try {
        q = fill(check.query);
      } catch (e) {
        entry.pending = false; entry.rows = []; entry.shape = null; entry.failed = true; return null;
      }
      return run(q).then(function (rows) {
        entry.pending = false;
        if (!keeps(rows)) { entry.rows = []; entry.shape = null; entry.broken = true; render(); return; }
        entry.rows = rows;
        entry.shape = rows.length ? shapeOf(rows[0]) : null;
        render();
      }, function () {
        // One check that cannot run never takes the page down with it.
        entry.pending = false;
        entry.rows = [];
        entry.shape = null;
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
    var areas = {}, runs = S.liveRuns || (S.liveRuns = {}), now = Date.now();
    Object.keys(q).forEach(function (k) {
      // A sync writes its rows in batches, each its own event. While the
      // banner from the last batch is still on screen they are ONE run and
      // its figure is the run's total; once it has gone, or the person has
      // dismissed it, the next batch starts over rather than counting again
      // what they have already read.
      var b = q[k], held = LOOP() && LOOP().hasLive && LOOP().hasLive('live:' + k);
      if (held && runs[k]) b.n += runs[k].n;
      runs[k] = { n: b.n, at: now };
      areas[b.area] = true;
      S.lastLive = { text: liveText(b), at: now };
      // An area with live figures announces what moved in them instead
      // ("+3 orders · +$214 net sales"), once its pulse has re-read.
      if (S.pulses[b.area]) return;
      if (LOOP() && LOOP().showLive) {
        LOOP().showLive({ key: 'live:' + k, title: isArea(b.area) ? areaLabel(b.area) : 'SILO', text: liveText(b),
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
      await Promise.all(list.map(function (c) { return runOne(c, S.entries[c.check_key]); }));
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
  function shopifyPulseMark() {
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'tc-pulse-mark');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    var use = document.createElementNS(NS, 'use');
    use.setAttributeNS('http://www.w3.org/1999/xlink', 'href', INTEGRATION_SPRITE + '#icon-shopify');
    use.setAttribute('href', INTEGRATION_SPRITE + '#icon-shopify');
    svg.appendChild(use);
    return svg;
  }
  function shopifyFigHint(label) {
    var l = String(label || '').trim().toLowerCase();
    if (l.indexOf('net sales') !== -1) return 'Today';
    if (l === 'orders') return 'Orders';
    if (l.indexOf('last year') !== -1) return 'LY';
    if (l === 'yesterday') return 'Prior day';
    return String(label || '').trim();
  }
  function shopifyFigShortNote(r) {
    var hint = shopifyFigHint(r.label);
    var note = r.note ? String(r.note).trim() : '';
    var full = note;
    if (!note && r.at && r.banner_word) full = 'Updated ' + ago(r.at);
    if (!note) return { text: '', title: full };
    var m = note.match(/^(\d+)% past all of the same day last year/);
    if (m) return { text: '+' + m[1] + '% vs LY', title: note };
    m = note.match(/^\$([0-9,]+) to match the same day last year/);
    if (m) {
      var gap = num(m[1].replace(/,/g, ''));
      var short = gap !== null && gap >= 1000 ? '−$' + Math.round(gap / 1000) + 'k vs LY' : '−$' + m[1] + ' vs LY';
      return { text: short, title: note };
    }
    if (note === 'Not read yet today') return { text: 'Not read', title: note };
    if (hint === 'LY' || hint === 'Prior day') {
      var d = note.replace(/\s*·\s*whole day\s*$/i, '').replace(/,\s*\d{4}$/, '').trim();
      var dm = d.match(/\b([A-Z][a-z]{2})\s+(\d{1,2})\b/);
      if (dm) return { text: dm[1] + ' ' + dm[2], title: note };
    }
    return { text: note.length > 20 ? note.slice(0, 18) + '…' : note, title: note };
  }
  function renderPulse() {
    var host = S.root && S.root.querySelector('[data-pulse]');
    if (!host) return;
    host.textContent = '';
    // A first read that failed still draws its band, saying so: a band that
    // silently never appears reads as a feature that is not there.
    var areas = pulseOrder().filter(function (a) { var d = S.pulseData[a]; return d && (d.rows.length || d.failed); });
    host.hidden = !areas.length;
    // Nothing sold and nothing read is a row of dashes: a phone leaves it out.
    host.classList.toggle('tc-pulses--none', !areas.some(function (a) { var d = S.pulseData[a]; return d.failed || d.rows.some(function (r) { return !!fig(r.value); }); }));
    areas.forEach(function (area) {
      var d = S.pulseData[area];
      var shopifyStrip = S.preview && area === 'sales';
      var band = el('section', 'tc-pulse' + (d.failed ? ' tc-pulse--stale' : '') + (shopifyStrip ? ' tc-pulse--shopify' : ''));
      band.setAttribute('data-pulse-area', area);
      band.setAttribute('aria-label', shopifyStrip ? 'Shopify sales' : (isArea(area) ? areaLabel(area) : area));
      if (shopifyStrip && d.rows.length) band.appendChild(shopifyPulseMark());
      d.rows.forEach(function (r) {
        var f = el('div', 'tc-fig' + (shopifyStrip ? ' tc-fig--shopify' : ''));
        if (!shopifyStrip) {
          f.appendChild(el('div', 'tc-fig-l bcn-mono', r.label));
        } else {
          f.appendChild(el('span', 'tc-fig-hint bcn-mono', shopifyFigHint(r.label)));
          f.setAttribute('title', r.label);
        }
        var v = el('div', 'tc-fig-v bcn-mono', fmtFigure(r.value, r.format));
        var t = d.ticks[r.label];
        if (t) {
          v.appendChild(el('span', 'tc-tick bcn-mono' + (t.charAt(0) === '+' ? '' : ' tc-tick--neg'), t));
          f.classList.add('tc-fig--moved');
        }
        f.appendChild(v);
        var short = shopifyStrip ? shopifyFigShortNote(r) : null;
        var note = shopifyStrip ? (short && short.title) : (r.note ? String(r.note) : '');
        // How fresh a moving figure is, where its note leaves room for it.
        if (!shopifyStrip && r.at && r.banner_word && !note) note = 'updated ' + ago(r.at);
        if (!shopifyStrip && note) f.appendChild(el('div', 'tc-fig-n', note));
        else if (shopifyStrip && short && short.text) {
          var cmp = el('span', 'tc-fig-compare bcn-mono', short.text);
          if (short.title) cmp.setAttribute('title', short.title);
          f.appendChild(cmp);
        }
        if (shopifyStrip) {
          f.setAttribute('aria-label', r.label + (short && short.title ? '. ' + short.title : ''));
        }
        band.appendChild(f);
      });
      if (d.failed) band.appendChild(el('div', 'tc-fig-n tc-fig-n--bad', d.rows.length ? 'Could not be read just now; these are the last figures read.' : 'Could not be read just now.'));
      host.appendChild(band);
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
    // The stages are the loop; the items only fill its list. One of the two
    // failing used to take the whole panel down to "could not be read", so
    // each is taken on its own and the picture is drawn on the stages alone.
    var settle = function (p) { return p.then(function (ok) { return { ok: ok }; }, function (e) { return { err: e }; }); };
    return Promise.all([settle(run(q1)), settle(run(q2))]).then(function (out) {
      if (S.loopData[area] !== d) return;            // a newer read took over
      if (!out[0].ok) { d.pending = false; d.failed = true; render(); return; }
      d.itemsFailed = !out[1].ok;
      var m = STAGES().model(out[0].ok, out[1].ok || []);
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
  function itemActions(area, item, row) {
    var box = el('div', 'ts-acts');
    if (!item.type || item.key === null) return box;
    // An open board row names its own actions; a loop item offers up to three.
    var caps = capsFor({ type: item.type, key: item.key });
    (row ? caps.filter(function (c) { return row.actions.indexOf(c.capability) >= 0; }) : caps.slice(0, 3)).forEach(function (cap, i) {
      var k = cap.capability + '|' + item.key;
      var offer = S.loopActs[k];
      var d = offer && S.drafts[offer.key];
      if (!d) {
        var b = el('button', 'bcn-btn' + (i === 0 && !row ? ' bcn-btn--primary' : ''), row && !cap.record_write ? verb(cap) + '…' : itemVerb(cap));
        b.type = 'button'; b.dataset.step = cap.capability;
        b.addEventListener('click', function () {
          var o = S.loopActs[k] = { cap: cap, rec: { type: item.type, key: item.key, label: item.title }, entry: row ? null : loopEntry(area, item),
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
        (isPurchaseStep(offer) ? opts : opts.slice(0, 8)).forEach(function (opt) {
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
          var scope = S.preview ? captureBeaconApprovalScope() : null;
          approve(offer).then(async function () {
            if (scope && !await verifiedBeaconApprovalScope(scope)) return;
            offer.state = d.state === 'done' ? 'done' : 'open';
            if (row) { if (d.state === 'done') row.done(); } else runLoop(area);
          });
        });
        line.appendChild(ab);
      } else if (d.state === 'done') {
        if (S.preview) appendBeaconReceipt(line, d, 'ts-done', 'Done · ');
        else line.appendChild(el('span', 'ts-done', 'Done · ' + (d.message || 'reading it again')));
      } else if (S.preview && beaconReceiptBlocksRepeat(d.state)) appendBeaconReceipt(line, d, 'ts-act-state');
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
    // A re-read that failed keeps the last answer rather than emptying the
    // panel, so it has to say that is what these figures are.
    if (d.failed) wrap.appendChild(el('div', 'tc-quiet bcn-mono', 'Could not be read just now; these are the last figures read.'));
    var m = d.model;
    var head = el('div', 'ts-head');
    var words = el('div', 'ts-words');
    words.appendChild(el('div', 'ts-kick bcn-mono', areaLabel(area) + ' · ' + m.total.toLocaleString('en-US') + ' in progress'));
    words.appendChild(el('h2', 'ts-h', !m.stages.length ? 'Nothing on ' + areaLabel(area) + ' yet.'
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
      full.target = '_blank'; full.rel = 'noopener';
      head.appendChild(full);
    }
    wrap.appendChild(head);
    if (m.bad) wrap.appendChild(el('div', 'tc-quiet bcn-mono', m.bad + (m.bad === 1 ? ' row' : ' rows') + ' could not be displayed.'));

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
      // The stages answered and the records did not: never "nothing here
      // needs anyone" over a list nobody managed to read.
      if (!items.length && d.itemsFailed) list.appendChild(el('p', 'tc-muted ts-none', 'These records could not be read just now.'));
      else if (!items.length) list.appendChild(el('p', 'tc-muted ts-none', st.done || !st.late ? 'Nothing here needs anyone.' : 'None of these can be listed here; the full page has them.'));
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
    (findingsOn() ? S.found.list : []).forEach(function (f) {
      recordsOf(f).forEach(function (r) { if (S.types[r.type]) (want[r.type] = want[r.type] || {})[r.key] = true; });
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

  // A check that has answered stays drawn while it reads again: `rows.length`
  // already means it answered at least once, and dropping a pending check made
  // the page shrink and grow on every refresh, one story at a time.
  function drawn() {
    return S.checks.map(function (c) { return S.entries[c.check_key]; })
      .filter(function (e) { return e && !e.failed && !e.broken && e.rows.length; });
  }
  /* Stake times how new it is to this person (today-loop's novelty: new 1,
   * moved 0.8, seen and unchanged 0.3, less for each day it already led), so
   * a story that led yesterday unchanged hands the lead on. A check with no
   * stake comes after every check with one, by novelty, then slot. */
  function fresh(e) {
    var n = LOOP() && LOOP().novelty ? LOOP().novelty(e.check.check_key, e.rows[0].watch) : 1;
    return typeof n === 'number' && isFinite(n) ? n : 1;
  }
  function ranked() {
    return drawn().slice().sort(function (a, b) {
      var sa = num(a.rows[0].stake_usd), sb = num(b.rows[0].stake_usd);
      var na = fresh(a), nb = fresh(b);
      if (sa !== null && sb !== null && sa * na !== sb * nb) return sb * nb - sa * na;
      if (sa !== null && sb === null) return -1;
      if (sa === null && sb !== null) return 1;
      if (na !== nb) return nb - na;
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
  function isAreaKey(k) { return typeof k === 'string' && /^[a-z][a-z0-9_]{0,40}$/.test(k); }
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
        class: cls + (lyKey ? (behind ? ' tc-neg' : ' tc-pos') : ''), 'data-i': i }));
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

  /* A picture is drawn to the shape of the room it lands in: as wide as the
   * evidence column, and no taller than the space under the ring, so it
   * never has to scroll and its words stay a readable size. */
  function vizWidth(withRecs) {
    if (window.innerWidth <= 760) return 380;
    var head = S.root && S.root.querySelector('[data-head]');
    var fw = head ? head.clientWidth : 0, fh = head ? head.clientHeight : 0;
    if (!fw || !fh) return 560;
    var colW = (fw - 44 - 32) * 1.2 / 2.2, room = fh - 40 - (withRecs ? 70 : 0);
    var want = colW * 250 / Math.max(120, room);
    return Math.round(Math.max(380, Math.min(colW * 1.35, Math.max(colW * 0.75, want))));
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
      var skip = { headline: 1, stake_usd: 1, stake_label: 1, forecast: 1, as_of: 1, records: 1, watch: 1, open_href: 1, basis: 1, done_headline: 1 };
      var cols = Object.keys(rows[0]).filter(function (c) { return !skip[c]; }).slice(0, 4);
      if (!cols.length) return null;
      var t = el('table', 'bcn-table tc-table');
      var hr = el('tr');
      cols.forEach(function (c) { hr.appendChild(el('th', null, c.replace(/_/g, ' '))); });
      t.appendChild(hr);
      rows.slice(0, 8).forEach(function (r) {
        var tr = el('tr');
        cols.forEach(function (c) {
          var v = r[c] === null ? '' : String(r[c]);
          var td = el('td', typeof r[c] === 'number' ? 'bcn-num' : null, v);
          td.title = v;
          tr.appendChild(td);
        });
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

  function callRun(payload) { return callFn('silo-action-run', payload); }
  async function callFn(name, payload) {
    var s = await S.db.auth.getSession();
    var token = s && s.data && s.data.session && s.data.session.access_token;
    if (!token) throw new Error('Your session expired. Reload the page.');
    var res = await fetch(S.functionsUrl + '/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: S.anonKey, Authorization: 'Bearer ' + token },
      body: JSON.stringify(payload)
    });
    var out = {};
    try { out = await res.json(); } catch (e) { out = {}; }
    return { ok: res.ok && out.ok !== false, status: res.status, out: out };
  }

  // Bind the exact PO shown by the evidence to one workspace and the existing
  // approval card. Do not use the story card's latest-by-name lookup for a write.
  function isPurchaseStep(offer) {
    return S.preview && offer.cap.capability === 'set_po_status' && offer.cap.target_table === 'po_headers';
  }

  async function purchaseStepWorkspace() {
    var session = await S.db.auth.getSession();
    var actor = session?.data?.session?.user?.id;
    if (session?.error || !actor || actor !== S.userId) return null;
    var result = await S.db.from('profiles').select('active_company_id').eq('id', actor).maybeSingle();
    return !result.error && result.data?.active_company_id === S.company?.id && S.userId === actor ? { id: S.company.id } : null;
  }

  async function preparePurchaseStep(offer, inputs, prior, draft) {
    if (inputs && Object.hasOwn(inputs, 'value')) {
      if (prior?.state !== 'needs' || !prior.purchaseStep || !prior.picker) throw new Error('Choose a step from this purchase order first.');
      draft.purchaseStep = prior.purchaseStep;
      draft.purchaseScope = prior.purchaseScope;
      draft.action = await draft.purchaseStep.prepare(prior.picker, inputs.value);
      draft.state = 'ready';
      return;
    }
    var requestedActor = S.userId;
    var workspace = await purchaseStepWorkspace();
    if (!workspace) throw new Error('Current workspace could not be verified.');
    var key = String(offer.rec.key);
    var uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    var record = await S.db.from('po_headers').select('id')
      .eq('company_entity_id', workspace.id).eq(uuid.test(key) ? 'id' : 'po_name', key).maybeSingle();
    if (record.error || !uuid.test(record.data?.id || '') || (await purchaseStepWorkspace())?.id !== workspace.id) {
      throw new Error('Could not identify one exact purchase order. Open Purchasing to verify it.');
    }
    var module = await import('./beacon-purchase-step-review.mjs');
    draft.purchaseScope = { company: workspace.id, actor: requestedActor };
    draft.purchaseStep = module.createPurchaseStepReview({
      getWorkspace: async function () {
        var currentScope = await purchaseStepWorkspace();
        return currentScope?.id === workspace.id && S.userId === requestedActor ? currentScope : null;
      },
      invokeDraft: async function (payload) {
        var r = await callRun(payload);
        if (!r.ok) throw new Error(r.out?.error || ('SILO answered ' + r.status));
        return r.out;
      }
    });
    draft.picker = await draft.purchaseStep.load(record.data.id);
    draft.needs = { key: 'value', question: 'Choose the next step for ' + draft.picker.record + '.', choices: draft.picker.choices };
    draft.state = 'needs';
  }

  async function prepare(offer, inputs) {
    var prior = S.drafts[offer.key];
    if (isPurchaseStep(offer) && ['preparing', 'ready', 'running', 'done'].includes(prior?.state)) return;
    var d = S.drafts[offer.key] = { state: 'preparing' };
    render();
    try {
      if (isPurchaseStep(offer)) {
        await preparePurchaseStep(offer, inputs, prior, d);
        render();
        return;
      }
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
    var beacon = S.preview;
    if (!d || !d.action || ((beacon || d.purchaseScope) && d.state !== 'ready')) return;
    var approvalScope = beacon ? captureBeaconApprovalScope() : null;
    d.state = 'running';
    render();
    try {
      if (beacon && !await verifiedBeaconApprovalScope(approvalScope)) return unusableBeaconApprovalScope(approvalScope, d);
      if (d.purchaseScope) {
        var scope = await purchaseStepWorkspace();
        if (scope?.id !== d.purchaseScope.company || S.userId !== d.purchaseScope.actor) throw new Error('Workspace changed. Refresh before approving.');
      }
      var r = await callRun({ action_id: d.action.id });
      if (beacon) {
        if (!await verifiedBeaconApprovalScope(approvalScope)) return unusableBeaconApprovalScope(approvalScope, d);
        Object.assign(d, beaconCardOutcome(d.action, r));
        if (d.state !== 'done') { render(); return; }
      } else {
        if (!r.ok) throw new Error((r.out && (r.out.message || r.out.error)) || ('SILO answered ' + r.status));
        d.state = 'done';
        d.message = r.out.message || null;
      }
    } catch (e) {
      if (beacon) {
        if (!await verifiedBeaconApprovalScope(approvalScope)) return unusableBeaconApprovalScope(approvalScope, d);
        Object.assign(d, beaconCardOutcome(d.action, null));
      } else {
        d.state = 'failed';
        d.error = String((e && e.message) || e);
      }
      render();
      return;
    }
    render();
    // Done is not the end: the story it was about is now watched. The action
    // HAS run, so a watch that cannot be saved is said separately and never
    // turns the card back into "Not done" -- that would invite a second send.
    // A prepared move has no story to watch: its outcome is the record itself.
    if (offer.entry) try {
      await mark(offer.entry, 'watch', (d.action.title || verb(offer.cap)) + ' · ' + (offer.rec.label || offer.rec.key), d.action.id);
    } catch (e) {
      d.watchError = 'Done, but SILO could not start watching the outcome.';
    }
    if (beacon && !await verifiedBeaconApprovalScope(approvalScope)) return;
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
  function ringModel(whole) {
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
        out.top = { key: a.top.check.check_key, headline: beaconStoryHeadline(a.top) || a.top.check.title };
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
      var kn = keptIn(k).length;
      if (kn) out.kept = kn;
      return out;
    });
    // "Show unwatched" off: the areas nothing watches leave the ring (the one
    // in focus stays), and the line under it says how many left.
    // A ring needs two areas to be a ring: with fewer left, nothing is hidden.
    var fk = S.mode === 'area' ? S.focus : null;
    var kept = areas.filter(function (a) { return a.kind !== 'blind' || a.key === fk; });
    if (!whole && !showBlind() && kept.length >= 2) areas = kept;
    var segs = {};
    areas.forEach(function (a, i) {
      var k = a.key + '>' + areas[(i + 1) % areas.length].key;
      segs[k] = handState(k);
    });
    var keptSel = S.mode === 'kept' ? S.kept.filter(function (x) { return x.id === S.keptSel; })[0] : null;
    var focus = S.mode === 'gap' && S.gap ? { type: 'gap', key: S.gap }
      : S.mode === 'ask' && S.ask && S.ask.lit.length ? { type: 'area', key: S.ask.lit[0] }
      : keptSel && isArea(keptSel.area_key) ? { type: 'area', key: keptSel.area_key }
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
    // An answer asked over a board goes back to that board.
    var board = S.mode === 'ask' && S.ask && S.ask.board && S.board && S.ask.board === S.board.id;
    var setup = !board && S.mode === 'ask' && S.ask && S.ask.setup && !!S.setup && S.setup.unfinished();
    var b = el('button', 'tc-back', '← ' + (board ? S.board.name : setup ? 'Setup' : 'Today'));
    b.type = 'button';
    b.addEventListener('click', function () { if (setup) S.setup.open(); else go(board ? 'board' : 'story', null); });
    return b;
  }
  /* ------------------------------------------ asking about what is open
   * What is picked on the open board or build is ask-about.mjs; the answer
   * opens beside it. Off unless this workspace's own switch is on. */
  function buildOpen() {
    var s = S.mode === 'silo-build' ? S.siloBuild : S.mode === 'ask' && S.ask && S.ask.phase === 'done' && !S.ask.beside ? S.ask : null;
    return s && s.buildCtl && s.buildCtl.root.isConnected ? s : null;
  }
  function placeOf(s) { if (!s.key) s.key = 'answer:' + s.at; return 'build:' + s.key; }
  /** The board or build a question asked now is about, or null. */
  function aboutOpen() {
    if (!S.about) return null;
    if (S.mode === 'board' && S.board) {
      var b = S.board;
      return { place: 'board:' + b.id, kind: 'board', id: b.id, name: b.name, tile: function (id) { return b.ctl.tile(id); }, context: function () { return b.ctl.context(); },
        // Taken away or no longer shared since it was opened, it is not asked about.
        // Its tiles as they are now: a report that was edited, or is no longer
        // this person's to read, is not the one on screen.
        tilesNow: async function () {
          var reads = await Promise.all([S.db.from('dashboards_v').select('id').eq('id', b.id).maybeSingle(),
            S.db.from('dashboard_widgets_v').select('id, query_sql').eq('dashboard_id', b.id)]);
          if (reads[0].error || reads[1].error) throw new Error('The board could not be read just now.');
          return reads[0].data ? new Map((reads[1].data || []).map(function (w) { return [w.id, w.query_sql]; })) : null;
        } };
    }
    var s = buildOpen();
    return s ? { place: placeOf(s), kind: 'build', name: buildOf(s).title, tile: function (id) { return s.buildCtl.tile(id); }, build: s.buildCtl } : null;
  }
  /** What a table, a grid and a chart press tell the picker, for one place. */
  function pickable(placeNow, table) {
    return { table: function (widget, rows, body, meta, semantics) {
      if (S.about) S.about.table(placeNow(), widget, rows, body, semantics);
      return table(widget, rows, body, meta, semantics);
    }, point: S.about ? function (widget, p) { S.about.point(placeNow(), widget, p); } : null,
    grid: S.about ? function (block, rows, columns, card) { S.about.grid(placeNow(), block, rows, columns, card); } : null };
  }
  function paintAbout() {
    var form = S.root && S.root.querySelector('.tc-cmd');
    if (!form || !S.about) return;
    var said = S.about.said(), chip = form.querySelector('[data-about-chip]');
    form.elements.q.placeholder = aboutOpen() ? 'Ask about this' : ASK_ANYTHING;
    form.classList.toggle('tc-cmd--about', !!said);
    if (!chip) {
      chip = el('span', 'tc-about');
      chip.setAttribute('data-about-chip', '');
      chip.appendChild(el('span', null, ''));
      var x = el('button', null, '×');
      x.type = 'button';
      x.setAttribute('aria-label', 'Ask without this');
      x.addEventListener('click', function () { S.about.clear(); form.elements.q.focus({ preventScroll: true }); });
      chip.appendChild(x);
      form.insertBefore(chip, form.firstChild);
    }
    chip.hidden = !said;
    if (chip.firstChild.textContent !== said) chip.firstChild.textContent = said;
  }
  /** The answer beside what it is about, where that is still what is open. */
  function besideNow() {
    var open = S.side && aboutOpen();
    return open && open.place === S.side.place ? S.side.a : null;
  }
  function closeBeside() { var a = S.side && S.side.a; S.side = null; if (a && S.ask === a) S.ask = null; render(); }
  function drawBeside() {
    if (!S.about) return;
    var a = besideNow();
    S.root.querySelectorAll('[data-beside]').forEach(function (aside) {
      var here = a && aside.getAttribute('data-beside') === (S.mode === 'board' ? 'board' : 'build');
      aside.parentNode.classList.toggle('tc-beside-on', !!here);
      aside.hidden = !here;
      if (!here) { aside.textContent = ''; return; }
      // A draft being filled in there is left alone while the page reads.
      var held = aside.contains(document.activeElement) && document.activeElement.matches('input, textarea, select');
      var key = a.at + ':' + a.phase;
      if (held && aside.dataset.key === key) return;
      var top = aside.dataset.key === key ? aside.scrollTop : 0;
      aside.dataset.key = key;
      aside.replaceChildren(focusAsk(a, true));
      aside.scrollTop = top;
    });
  }
  function besideHost(place) {
    var aside = el('aside', 'tc-beside');
    aside.setAttribute('data-beside', place);
    aside.setAttribute('aria-label', 'Answer');
    aside.setAttribute('aria-live', 'polite');
    aside.hidden = true;
    return aside;
  }
  function ctx(tone, words) {
    var c = el('div', 'tc-ctx');
    c.appendChild(el('i', 'tc-ctx-dot tc-ctx-dot--' + tone));
    c.appendChild(el('span', null, words));
    return c;
  }
  function headline(text, trade) {
    var h = el('h2', 'tc-headline', text);
    // A long sentence steps down a size, so the evidence under it keeps room.
    if (String(text || '').length > 70) h.classList.add('tc-headline--long');
    if (trade) { h.appendChild(document.createTextNode(' ')); h.appendChild(el('span', 'tc-trade', trade)); }
    return h;
  }
  function primary(label, fn, href) {
    var b = href ? el('a', 'bcn-btn tc-pri', label) : el('button', 'bcn-btn tc-pri', label);
    // The owning page opens in a NEW tab: the work stays on Today.
    if (href) { b.href = href; b.target = '_blank'; b.rel = 'noopener'; } else { b.type = 'button'; b.addEventListener('click', fn); }
    b.setAttribute('data-primary', '');
    return b;
  }
  function ghost(label, fn, href) {
    var b = href ? el('a', 'bcn-btn tc-gh', label) : el('button', 'bcn-btn tc-gh', label);
    // The owning page opens in a NEW tab: the work stays on Today.
    if (href) { b.href = href; b.target = '_blank'; b.rel = 'noopener'; } else { b.type = 'button'; b.addEventListener('click', fn); }
    return b;
  }

  /* What a prepared card will do, shown in full before anyone presses. */
  function beaconGmailDraft(a) {
    var args = a.arguments;
    if (!S.preview || a.kind !== 'tool_call' || a.tool !== 'send_message'
      || !/^gmail$/i.test(String(a.via || '').trim()) || !args || typeof args !== 'object' || Array.isArray(args)) return null;
    // The plain preview must not hide a send option, HTML alternative or attachment.
    var known = ['to', 'subject', 'cc', 'bcc', 'body', 'htmlBody', 'attachments'];
    if (Object.keys(args).some(function (key) { return known.indexOf(key) < 0; })
      || (args.htmlBody != null && args.htmlBody !== '')
      || (args.attachments != null && !(Array.isArray(args.attachments) && !args.attachments.length))) return null;
    function recipient(value) {
      if (typeof value === 'string') return value;
      if (Array.isArray(value) && value.every(function (v) { return typeof v === 'string'; })) return value.join(', ');
      return value == null ? '' : null;
    }
    var to = recipient(args.to), cc = recipient(args.cc), bcc = recipient(args.bcc);
    if (!to || !to.trim() || cc === null || bcc === null
      || typeof args.body !== 'string' || !args.body.trim()
      || (args.subject != null && typeof args.subject !== 'string')) return null;
    var sh = el('section', 'tc-sheet tc-sheet--draft tc-email-draft');
    sh.setAttribute('aria-label', 'Gmail email preview');
    var hd = el('dl', 'tc-email-head');
    function field(label, value) {
      if (!value.trim()) return;
      hd.appendChild(el('dt', null, label));
      hd.appendChild(el('dd', null, value));
    }
    field('To', to);
    field('Subject', args.subject || '(No subject)');
    field('Cc', cc);
    field('Bcc', bcc);
    sh.appendChild(hd);
    sh.appendChild(el('div', 'tc-email-body', args.body));
    return sh;
  }
  // Preserve every argument on connected email fallbacks. Rich/alternate
  // payloads are displayed as text, never rendered or rewritten for Gmail.
  function beaconMailFields(a) {
    var args = a.arguments;
    if (!S.preview || a.kind !== 'tool_call' || !args || typeof args !== 'object' || Array.isArray(args)) return null;
    var gmail = /^gmail$/i.test(String(a.via || '').trim());
    var sends = gmail && a.tool === 'send_message';
    var drafts = gmail && (a.tool === 'create_draft' || a.tool === 'update_draft');
    var mailShape = Object.hasOwn(args, 'subject') && (Object.hasOwn(args, 'to') || Object.hasOwn(args, 'recipient'))
      && (Object.hasOwn(args, 'body') || Object.hasOwn(args, 'htmlBody') || Object.hasOwn(args, 'html_body'));
    if (!sends && !drafts && !mailShape) return null;
    var sh = el('section', 'tc-sheet tc-sheet--draft tc-email-draft tc-email-fallback');
    sh.setAttribute('aria-label', 'Review email fields');
    var heading = sends ? 'Review Gmail send' : drafts ? 'Review Gmail draft' : 'Review email action';
    sh.appendChild(el('h3', 'tc-email-fallback-title', heading));
    var hd = el('dl', 'tc-email-head'), bodies = [];
    var order = ['to','recipient','subject','cc','bcc'];
    var labels = { to: 'To', recipient: 'Recipient', subject: 'Subject', cc: 'Cc', bcc: 'Bcc' };
    var keys = Object.keys(args);
    order.filter(function (k) { return keys.includes(k); }).concat(keys.filter(function (k) { return !order.includes(k); })).forEach(function (k) {
      var v = args[k];
      var value = typeof v === 'string' ? v : JSON.stringify(v);
      if (k === 'body' || k === 'htmlBody' || k === 'html_body') {
        var section = el('div', 'tc-email-payload');
        section.appendChild(el('b', null, k === 'body' ? 'Message' : 'HTML source'));
        section.appendChild(el('div', 'tc-email-body', value));
        bodies.push(section);
      } else {
        hd.appendChild(el('dt', null, Object.hasOwn(labels, k) ? labels[k] : k.replace(/_/g, ' ')));
        hd.appendChild(el('dd', null, value));
      }
    });
    if (hd.children.length) sh.appendChild(hd);
    bodies.forEach(function (b) { sh.appendChild(b); });
    return { node: sh, label: sends ? 'Send from Gmail' : drafts ? (a.tool === 'create_draft' ? 'Save Gmail draft' : 'Update Gmail draft') : 'Approve email action' };
  }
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

  /* ------------------------------------------------------------ the drill
   * A check that declares drill_by/drill_query makes each part of its picture
   * a press: that part's records open HERE, in the work panel, and can carry
   * one batch action. The receipt is the drill re-read: a record counts as
   * done only when its own status came back ok (20261215060000). */
  var BATCH = {
    // The bill joins the Approved queue another finance member pays from.
    // One database call: the guarded move (only from an open state, under the
    // table's own RLS) and its activity row commit together or not at all
    // (silo_today_approve_payment_request, 20261215060000).
    approve_for_payment: async function (id) {
      var r = await S.db.rpc('silo_today_approve_payment_request', { p_id: id });
      if (r.error) throw new Error(r.error.message || 'Approve failed');
      return r.data;
    },
    // The company's own bill-pay inbox, through the existing forward (its own
    // gate: current_user_can_manage_payment_requests). One request a call,
    // and `once`: the function claims the bill before it sends and refuses a
    // bill already forwarded or being forwarded, so two people pressing the
    // same day cannot send it twice.
    forward_to_bill_pay: async function (id) {
      var r = await callFn('payment-request-forward-melio', { payment_request_id: id, once: true });
      // The function says why in its body ("No submitted document…").
      if (!r.ok) throw new Error(String((r.out && r.out.error) || 'Forward failed (' + r.status + ')'));
      return r.out;
    }
  };
  var BATCH_CAP = 25;
  function keyLit(v) { return "'" + String(v).slice(0, 200).split("'").join("''") + "'"; }
  function partLabel(v) {
    var t = /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? new Date(String(v).slice(0, 10) + 'T12:00:00') : null;
    return t && !isNaN(t) ? t.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : String(v);
  }
  // A bill with no amount is NOT a $0 bill: Number(null) is 0, so test first.
  function amt(v) { return v === null || v === undefined || v === '' ? null : num(v); }
  function cents(v) {
    var n = amt(v);
    return n === null ? '' : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function wireDrill(entry, pic) {
    var dr = S.drills && S.drills[entry.check.check_key];
    if (!dr) return;
    Array.prototype.forEach.call(pic.querySelectorAll('rect[data-i]'), function (r) {
      var row = entry.rows[+r.getAttribute('data-i')];
      var v = row && row[dr.drill_by];
      if (v === null || v === undefined || v === '') return;
      r.setAttribute('role', 'button');
      r.setAttribute('tabindex', '0');
      r.setAttribute('data-part', String(v));
      r.setAttribute('aria-label', 'Open ' + partLabel(v));
      r.classList.add('tc-part');
      r.addEventListener('click', function () { openDrill(entry, v); });
      r.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openDrill(entry, v); } });
    });
  }
  function openDrill(entry, v) {
    var dr = S.drills[entry.check.check_key];
    var k = areaOf(entry);
    S.drill = { check: entry.check.check_key, key: String(v), title: (k === '_other' ? '' : areaLabel(k) + ' · ') + partLabel(v),
      rows: null, error: null, phase: 'list', filter: null, sel: {}, done: null, action: null };
    go('story', entry.check.check_key);
    readDrill(S.drill, dr);
  }
  function readDrill(d, dr) {
    var q = fill(dr.drill_query).split('{{key}}').join(keyLit(d.key));
    return run(q).then(function (rows) {
      if (S.drill !== d) return;
      d.rows = rows; d.error = null;
      render();
    }, function (e) {
      if (S.drill !== d) return;
      d.error = String((e && e.message) || e);
      render();
    });
  }
  /* The actions this reader may run on these rows, each with the status that
   * proves it done. Only names the page knows how to run. */
  function batchesOf(rows) {
    var b = rows.length && Array.isArray(rows[0].batch) ? rows[0].batch : [];
    return b.filter(function (x) { return x && BATCH[x.action] && x.label && x.done; });
  }
  function canDo(r, action) { return Array.isArray(r.can) && r.can.indexOf(action) >= 0; }
  function drillView(entry) {
    var d = S.drill;
    var box = el('div', 'tc-focus-story tc-drill');
    box.setAttribute('data-check', d.check);
    box.setAttribute('data-drill', d.key);
    // A question asked about this list narrows it to the records the answer
    // names (narrowOf); everything below then counts only those.
    var rows = (d.rows || []).filter(function (r) { return !d.narrow || d.narrow[String(r.record_id)]; });
    var acts = batchesOf(rows);
    var act = d.action ? acts.filter(function (x) { return x.action === d.action; })[0] || null : null;
    var elig = act ? rows.filter(function (r) { return canDo(r, act.action); }) : [];
    // The ticked rows ARE the batch: the cap is held when ticking, never by
    // dropping rows here, so what is shown checked is what is sent.
    var picked = elig.filter(function (r) { return d.sel[r.record_id]; });
    var sum = function (l) { return l.reduce(function (t, r) { return t + (num(r.amount) || 0); }, 0); };
    var labels = rows.map(function (r) { return r.label; }).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
    box.appendChild(ctx(d.phase === 'receipt' && d.done && d.done.ok === d.done.tried ? 'pos' : 'neg', d.title));
    if (d.ask) box.appendChild(askedLine(d));
    var actions = el('div', 'tc-row');
    if (d.error) {
      box.appendChild(headline('These records could not be read: ' + d.error, null));
    } else if (!d.rows) {
      box.appendChild(headline('Reading ' + partLabel(d.key) + '…', null));
    } else if (d.phase === 'running' && act) {
      box.appendChild(headline(act.label + ': ' + d.run.n + ' of ' + d.run.of + '…', null));
    } else if (d.phase === 'receipt' && d.done) {
      var ok = d.done.ok, of = d.done.tried;
      box.appendChild(headline((ok === of ? '✓ ' : '') + d.done.label + ': ' + ok + ' of ' + of + ' done, ' + cents(d.done.okSum) + '.',
        ok === of ? 'Read back from SILO after the press.' : 'The rest did not come back done; each says why below.'));
      actions.appendChild(ghost('← ' + partLabel(d.key), function () { d.phase = 'list'; d.done = null; d.action = null; render(); }));
    } else if (d.phase === 'batch' && act) {
      box.appendChild(headline(act.label + ': ' + picked.length + ' of ' + rows.length + ', ' + cents(sum(picked)) + '.',
        elig.length > BATCH_CAP ? BATCH_CAP + ' at a time; the rest wait for the next press.' : 'Untick any to leave it out. SILO moves no money.'));
      var go1 = primary(act.label + ' · ' + picked.length + ' · ' + cents(sum(picked)), function () { runBatch(d, act, picked); });
      go1.appendChild(el('kbd', null, '↵'));
      if (!picked.length) go1.disabled = true;
      actions.appendChild(go1);
      actions.appendChild(ghost('Cancel', function () { d.phase = 'list'; d.action = null; render(); }));
    } else {
      box.appendChild(headline(rows.length
        ? rows.length + ' ' + (rows.length === 1 ? (rows[0].noun_one || 'record') : (rows[0].noun || 'records')) + ', ' + cents(sum(rows)) + ', ' + partLabel(d.key)
          + (labels.length === 1 ? ', all ' + labels[0] : '') + '.'
        : 'Nothing open on ' + partLabel(d.key) + '.',
        (function (k) { return k ? k + ' with no amount, not in the total.' : null; })(rows.filter(function (r) { return amt(r.amount) === null; }).length)));
      // What to do with them: each action this reader may run, with how many
      // rows it can take. The first is the press; the rest sit beside it.
      var first = true;
      acts.forEach(function (x) {
        var n = rows.filter(function (r) { return canDo(r, x.action); }).length;
        if (!n) return;
        var open = function () {
          d.action = x.action; d.phase = 'batch'; d.sel = {};
          rows.filter(function (r) { return canDo(r, x.action); }).slice(0, BATCH_CAP)
            .forEach(function (r) { d.sel[r.record_id] = true; });
          render();
        };
        var b = first ? primary(x.label + ' · ' + n, open) : ghost(x.label + ' · ' + n, open);
        b.setAttribute('data-batch', x.action);
        if (first) b.appendChild(el('kbd', null, '↵'));
        first = false;
        actions.appendChild(b);
      });
      var bk = ghost('← All days', function () { S.drill = null; render(); });
      bk.setAttribute('data-drill-back', '');
      actions.appendChild(bk);
    }
    box.appendChild(actions);
    if (d.rows) box.appendChild(drillSheet(d, rows, d.phase === 'batch' && act ? act.action : null));
    return box;
  }
  /* The question asked about an open list, and SILO's answer to it, in place. */
  function askedLine(d) {
    var a = d.ask;
    var line = el('div', 'tc-asked');
    line.setAttribute('data-asked', a.phase);
    line.appendChild(el('span', 'tc-asked-q bcn-mono', '“' + a.q + '”'));
    var lead = a.phase === 'reading' ? 'SILO is reading…' : a.phase === 'failed'
      ? 'Could not be answered: ' + ((a.res && a.res.error) || 'unknown error')
      : (ASK() ? ASK().split(a.res.answer).lead : '') || 'SILO answered.';
    line.appendChild(el('span', 'tc-asked-a' + (a.phase === 'reading' ? ' tc-shimmer' : ''), lead));
    if (S.preview && a.phase === 'done' && a.res.signIn) line.appendChild(ghost('Sign in to ' + a.res.signIn.label, function () { void startAppSignIn(a); }));
    if (d.narrow) line.appendChild(el('span', 'tc-asked-n bcn-mono', 'showing the ' + Object.keys(d.narrow).length + ' it names'));
    var x = el('button', 'tc-asked-x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Clear the question');
    x.setAttribute('data-asked-clear', '');
    x.addEventListener('click', function () { d.ask = null; d.narrow = null; if (S.ask === a) S.ask = null; render(); });
    line.appendChild(x);
    return line;
  }
  function drillSheet(d, rows, choose) {
    var sh = el('div', 'tc-sheet tc-sheet--drill');
    var counts = {};
    rows.forEach(function (r) { var k = String(r.status || ''); counts[k] = (counts[k] || 0) + 1; });
    var chips = el('div', 'tc-scope');
    chips.appendChild(el('span', 'tc-scope-k bcn-mono', partLabel(d.key)));
    Object.keys(counts).forEach(function (k) {
      if (!k) return;
      var b = el('button', 'tc-scope-f bcn-mono' + (d.filter === k ? ' tc-scope-f--on' : ''), k + ' · ' + counts[k]);
      b.type = 'button';
      b.setAttribute('data-filter', k);
      b.addEventListener('click', function () { d.filter = d.filter === k ? null : k; render(); });
      chips.appendChild(b);
    });
    sh.appendChild(chips);
    var t = el('table', 'bcn-table tc-table tc-drill-t');
    var shown = rows.filter(function (r) { return !d.filter || String(r.status || '') === d.filter; });
    var hd = el('tr');
    if (choose) hd.appendChild(el('th'));
    ['', '', 'Amount', ''].forEach(function (h, i) { var th = el('th', i === 2 ? 'tc-n' : null, h); hd.appendChild(th); });
    var thead = el('thead'); thead.appendChild(hd); t.appendChild(thead);
    var tb = el('tbody');
    shown.forEach(function (r) {
      var tr = el('tr');
      tr.setAttribute('data-record', String(r.record_id));
      if (choose) {
        var td0 = el('td');
        if (canDo(r, choose)) {
          var cb = el('input');
          cb.type = 'checkbox';
          cb.checked = !!d.sel[r.record_id];
          // At the cap, an unticked row cannot be added: it waits for the next batch.
          if (!cb.checked && Object.keys(d.sel).filter(function (k) { return d.sel[k]; }).length >= BATCH_CAP) cb.disabled = true;
          cb.setAttribute('aria-label', 'Include ' + (r.label || '') + ' ' + (r.detail || ''));
          cb.addEventListener('change', function () { d.sel[r.record_id] = cb.checked; render(); });
          td0.appendChild(cb);
        }
        tr.appendChild(td0);
      }
      tr.appendChild(el('td', null, r.label || ''));
      tr.appendChild(el('td', 'bcn-mono tc-muted', r.detail || ''));
      tr.appendChild(el('td', 'bcn-mono tc-n' + (amt(r.amount) === null ? ' tc-muted' : ''), amt(r.amount) === null ? 'no amount' : cents(r.amount)));
      var st = el('td');
      var why = d.done && d.done.errors[r.record_id];
      st.appendChild(el('span', 'tc-tag tc-tag--' + (why ? 'bad' : r.status_tone === 'ok' ? 'ok' : 'un') + ' bcn-mono',
        why ? 'not done: ' + why : (r.status || '') + (r.status_tone === 'ok' && r.status_at ? ' · ' + dayLabel(r.status_at) : '')));
      tr.appendChild(st);
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    sh.appendChild(t);
    return sh;
  }
  /* One press runs the batch: one call a record, in order, then the drill is
   * re-read and only rows whose own status came back ok are counted. */
  async function runBatch(d, act, picked) {
    var fn = BATCH[act.action];
    if (!fn || d.phase === 'running') return;
    var ids = picked.map(function (r) { return String(r.record_id); });
    d.phase = 'running';
    d.run = { n: 0, of: ids.length };
    var errors = {};
    render();
    for (var i = 0; i < ids.length; i++) {
      d.run.n = i + 1;
      render();
      try { await fn(ids[i]); } catch (e) { errors[ids[i]] = String((e && e.message) || e).slice(0, 120); }
    }
    if (S.drill !== d) return;
    await readDrill(d, S.drills[d.check]);
    var back = {};
    (d.rows || []).forEach(function (r) { back[String(r.record_id)] = r; });
    var ok = 0, okSum = 0;
    ids.forEach(function (id) {
      var r = back[id];
      if (r && String(r.status) === String(act.done) && !errors[id]) { ok++; okSum += num(r.amount) || 0; }
      else if (!errors[id]) errors[id] = r ? 'not ' + act.done + ' when read back' : 'no longer listed';
    });
    d.done = { label: act.label, tried: ids.length, ok: ok, okSum: okSum, errors: errors };
    d.phase = 'receipt';
    render();
    refresh();
  }

  /* A record a story or a finding names, opened where it is named: the same
   * card, review and receipt a board's row has (board-work.mjs). Only a record
   * this person's own read answered for, of a type that says what can be done
   * to it. */
  function canReview(rec) {
    var t = S.types[rec.type];
    return !!(S.preview && window.SiloBoardWork && t && (t.row_actions || []).length && S.cards[rec.type + '|' + rec.key]);
  }
  function reviewWords(rec) {
    var name = String(S.cards[rec.type + '|' + rec.key].name || rec.key), kind = String(S.types[rec.type].label || '').toLowerCase();
    return 'Review ' + clip(name, 40) + (name.toLowerCase().indexOf(kind) < 0 ? ' ' + kind : '');
  }
  function recordWork(refuses) {
    return rowWork(S.root, function () { return { refresh: function () { void refresh(); } }; }, refuses);
  }
  function openStoryRecord(entry, rec) {
    closeStoryRecord();
    var host = el('div', 'tc-story-record');
    host.setAttribute('data-story-record', rec.type);
    var w = S.storyWork = { check: entry.check.check_key, host: host, work: recordWork() };
    render();
    w.work.openIn(host, rec).then(function () { if (S.storyWork === w) host.scrollIntoView({ block: 'nearest' }); });
  }
  function closeStoryRecord() {
    if (S.storyWork) S.storyWork.work.destroy();
    S.storyWork = null;
  }

  function focusStory(entry, list) {
    if (S.drill && S.drill.check === entry.check.check_key) return drillView(entry);
    var row = entry.rows[0];
    var box = el('div', 'tc-focus-story');
    box.setAttribute('data-check', entry.check.check_key);
    if (S.preview) {
      var back = ghost('← Needs your attention', function () {
        S.beaconReturnCheck = entry.check.check_key;
        go('story', null);
      });
      back.classList.add('tc-beacon-story-back');
      box.appendChild(back);
    }
    var k = areaOf(entry);
    var words = (k === '_other' ? '' : areaLabel(k) + ' · ') + entry.check.title;
    if (list[0] === entry) { var fu = followPart(); if (fu) box.appendChild(fu); }
    var c = ctx(list[0] === entry ? 'neg' : 'warn', words);
    if (LOOP() && LOOP().isMoved(entry.check.check_key)) c.appendChild(el('span', 'tc-moved bcn-mono', 'Moved'));
    else {
      var was = LOOP() && LOOP().unchangedSince ? LOOP().unchangedSince(entry.check.check_key, row.watch) : null;
      if (was) {
        var u = el('span', 'tc-moved tc-moved--same bcn-mono', 'Unchanged since ' + was.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }));
        u.setAttribute('data-unchanged', '');
        c.appendChild(u);
      }
    }
    box.appendChild(c);
    var d = decisionState(entry);
    if (d && !d.holds) box.appendChild(el('div', 'tc-reopened', 'Reopened: this has moved since it was left on ' + dayLabel(d.mark.created_at) + '.'));
    var top = el('div', 'tc-focus-top');
    top.appendChild(headline(beaconStoryHeadline(entry), row.forecast || null));
    var hero = recordsOf(row).map(function (r) { return S.cards[r.type + '|' + r.key]; })
      .filter(function (x) { return x && typeof x.image_url === 'string' && IMG_OK.test(x.image_url); })[0];
    if (hero) {
      var hi = el('img', 'tc-hero');
      hi.src = hero.image_url;
      hi.alt = String(hero.name || '');
      hi.referrerPolicy = 'no-referrer';
      top.appendChild(hi);
    }
    box.appendChild(top);
    var rp = readPart(entry, list);
    if (rp) box.appendChild(rp);

    // The press SILO offers is the first thing the records' own capabilities
    // allow; once one is pressed, that one is the story's card.
    var all = offersFor(entry);
    var picked = all.filter(function (o) { return o.key === S.pick[entry.check.check_key]; })[0];
    var offer = picked || all[0] || null;
    var dr = offer ? S.drafts[offer.key] : null;
    var pick = function (o, inputs) { S.pick[entry.check.check_key] = o.key; prepare(o, inputs); };
    var actions = el('div', 'tc-row');
    if (dr && dr.state === 'ready') {
      box.appendChild(draftSheet(dr.action));
      var lab = dr.action.to && dr.action.via ? 'Send from ' + dr.action.via : 'Approve';
      var p = primary(lab, function () { approve(offer).then(render); });
      if (S.preview && (S.actionChoiceReviewKey === offer.key || isPurchaseStep(offer))) p.setAttribute('data-explicit-confirmation', '');
      else p.appendChild(el('kbd', null, '↵'));
      actions.appendChild(p);
    } else if (dr && (dr.state === 'preparing' || dr.state === 'running')) {
      var sh = el('div', 'tc-sheet tc-sheet--busy');
      sh.appendChild(el('span', 'tc-spin'));
      sh.appendChild(el('span', 'tc-shimmer', dr.state === 'preparing' ? 'SILO is drafting ' + verb(offer.cap).toLowerCase() + '…' : 'Carrying it out…'));
      box.appendChild(sh);
    } else if (dr && dr.state === 'needs') {
      var q = el('div', 'tc-sheet');
      q.appendChild(el('p', null, (dr.needs && dr.needs.question) || 'SILO needs one answer.'));
      var opts = (dr.needs && (dr.needs.choices || dr.needs.options)) || [];
      var ch = el('div', 'tc-choices');
      (isPurchaseStep(offer) ? opts : opts.slice(0, 8)).forEach(function (opt) {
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
      box.appendChild(q);
    } else if (dr && dr.state === 'done' && S.preview) {
      appendBeaconReceipt(box, dr, 'tc-done-state', '✓ ', dr.watchError ? ' ' + dr.watchError : ' SILO is watching what happens next.');
    } else if (dr && S.preview && beaconReceiptBlocksRepeat(dr.state)) {
      appendBeaconReceipt(box, dr, 'tc-reopened');
    } else if (dr && dr.state === 'done') {
      box.appendChild(el('div', 'tc-done-state', '✓ ' + (dr.message || 'Done.') + (dr.watchError ? ' ' + dr.watchError : ' SILO is watching what happens next.')));
    } else {
      if (dr && dr.state === 'failed') box.appendChild(el('div', 'tc-reopened tc-reopened--bad', 'Not done: ' + dr.error));
      // The evidence: the records it names and the picture its rows make.
      var ev = el('div', 'tc-sheet tc-sheet--story');
      var recs = recordsOf(row);
      if (recs.length) {
        var rl = el('div', 'tc-recs');
        recs.slice(0, 2).forEach(function (r) { rl.appendChild(card(r)); });
        ev.appendChild(rl);
      }
      W = vizWidth(recs.length);
      var pic = (DRAW[entry.shape] || DRAW.table)(entry.rows);
      if (pic) { ev.appendChild(pic); wireDrill(entry, pic); }
      if (entry.shape === 'match') ev.appendChild(matchAction(entry));
      box.appendChild(ev);
      if (offer) {
        all.forEach(function (o, i) {
          var label = verb(o.cap) + ' · ' + (o.rec.label || o.rec.key);
          actions.appendChild(i === 0 ? primary(label, function () { pick(o); }) : ghost(label, function () { pick(o); }));
        });
      } else if (S.storyWork && S.storyWork.check === entry.check.check_key) {
        box.appendChild(S.storyWork.host);
        actions.appendChild(ghost('Close', function () { closeStoryRecord(); render(); }));
      } else if (recs.some(canReview)) {
        // The record itself, here: what it says now and what this person may
        // do to it. Opening it changes nothing. The page is beside it.
        recs.filter(canReview).slice(0, 2).forEach(function (r, i) {
          actions.appendChild((i ? ghost : primary)(reviewWords(r), function () { openStoryRecord(entry, r); }));
        });
      } else if (hrefOk(row.open_href)) {
        actions.appendChild(primary('Open in ' + pageName(row.open_href) + ' →', null, row.open_href));
      }
    }
    var leave = ghost('Leave it', function () { decide(entry, leave); });
    actions.appendChild(leave);
    if ((offer || dr || (recordsOf(row).some(canReview))) && hrefOk(row.open_href)) actions.appendChild(ghost('Open in ' + pageName(row.open_href) + ' →', null, row.open_href));
    if (row.stake_label) actions.appendChild(el('span', 'tc-gain bcn-mono', String(row.stake_label)));
    box.appendChild(actions);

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
      box.appendChild(nav);
    }
    var sa = areaOf(entry);
    if (isArea(sa) && checksOf(sa).length) watchMenu(box, sa);
    return box;
  }

  /* ------------------------------------------------------- SILO's read */

  /* One Ask SILO answer about a story (today-read.js): kept per person and
   * per story value, so it is read once and opened free after. The lead is
   * read on its own on the first open of a visit; any other story when its
   * press is pressed. */
  function readKey(entry) {
    var d = LOOP() && LOOP()._digest ? LOOP()._digest(entry.rows[0].watch) : null;
    return d ? { key: entry.check.check_key + '|' + d, digest: d } : null;
  }
  function readPart(entry, list) {
    if (!READ() || !ASK()) return null;
    var k = readKey(entry);
    if (!k) return null;
    var st = S.reads[k.key] || (S.reads[k.key] = { state: 'idle' });
    if (st.state === 'idle' && list[0] === entry && !S.autoRead) { S.autoRead = true; startRead(entry, k); }
    if (st.state === 'off') return null;
    var box = el('div', 'tc-read');
    box.setAttribute('data-read', st.state);
    if (st.state === 'idle') {
      var go1 = ghost('SILO\'s read', function () { startRead(entry, k); });
      go1.setAttribute('data-read-go', '');
      box.appendChild(go1);
      return box;
    }
    if (st.state === 'claiming' || st.state === 'reading') {
      var w = el('div', 'tc-read-who bcn-mono');
      w.appendChild(el('i'));
      w.appendChild(el('span', 'tc-shimmer', 'SILO is reading ' + (isArea(areaOf(entry)) ? areaLabel(areaOf(entry)) : 'this') + '…'));
      box.appendChild(w);
      return box;
    }
    if (st.state === 'capped') {
      box.appendChild(el('div', 'tc-muted', 'SILO has read ' + (st.cap || 'its') + ' stories here today. The next read is tomorrow.'));
      return box;
    }
    if (st.state === 'failed') {
      box.appendChild(el('div', 'tc-muted', 'SILO\'s read could not be finished' + (st.error ? ': ' + String(st.error).slice(0, 160) : '.')));
      var again = ghost('Read again', function () { st.state = 'idle'; startRead(entry, k); });
      again.setAttribute('data-read-go', '');
      box.appendChild(again);
      return box;
    }
    var row = st.row;
    var tr = READ().trace(row.queries);
    if (tr.length) {
      var t = el('div', 'tc-trace bcn-mono' + (st.fresh ? ' tc-trace--live' : ''));
      tr.forEach(function (line, i) {
        var d = el('div', null, '› read ' + line);
        if (st.fresh) d.style.animationDelay = (0.15 + i * 0.45) + 's';
        t.appendChild(d);
      });
      box.appendChild(t);
    }
    var card = el('div', 'tc-read-card' + (st.fresh ? ' tc-read-card--live' : ''));
    if (st.fresh) card.style.animationDelay = (0.2 + tr.length * 0.45) + 's';
    var who = el('div', 'tc-read-who bcn-mono');
    who.appendChild(el('i'));
    who.appendChild(el('span', null, 'SILO\'S READ'));
    card.appendChild(who);
    var parts = ASK().split(row.answer);
    [parts.lead].concat(parts.rest.slice(0, 2)).filter(Boolean).forEach(function (p) { card.appendChild(el('p', null, p)); });
    var act = (Array.isArray(row.actions) ? row.actions : []).filter(function (a) { return a && a.id; })[0];
    if (act) {
      var as = st.act || {};
      if (as.state === 'done') {
        if (S.preview) appendBeaconReceipt(card, as, 'tc-done-state', '✓ ');
        else card.appendChild(el('div', 'tc-done-state', '✓ ' + (as.message || 'Done.')));
        if (as.unnoted) {
          var nr = el('div', 'tc-row');
          nr.appendChild(el('span', 'tc-reopened tc-reopened--bad', 'Not kept for tomorrow\'s follow-up'));
          var nb = ghost('Keep it', async function () { nb.disabled = true; await noteMove(st); render(); });
          nb.setAttribute('data-read-note', '');
          nr.appendChild(nb);
          card.appendChild(nr);
        }
      }
      else if (S.preview && beaconReceiptBlocksRepeat(as.state)) appendBeaconReceipt(card, as, 'tc-reopened');
      else {
        if (as.state === 'failed') card.appendChild(el('div', 'tc-reopened tc-reopened--bad', 'Not done: ' + as.error));
        card.appendChild(draftSheet(act));
        var mv = el('div', 'tc-row');
        var lab = act.to && act.via ? 'Send from ' + act.via : 'Approve';
        var p = primary(as.state === 'running' ? 'Carrying it out…' : lab, function () { readMove(st, act); });
        p.setAttribute('data-read-move', '');
        if (as.state === 'running') p.disabled = true;
        mv.appendChild(p);
        card.appendChild(mv);
      }
    }
    card.appendChild(el('div', 'tc-read-src bcn-mono', (tr.length ? tr.length + (tr.length === 1 ? ' read' : ' reads') + ' · ' : '') + 'as you · ' + (st.saved ? 'saved ' + ago(row.created_at) : 'just now')));
    box.appendChild(card);
    return box;
  }
  async function startRead(entry, k) {
    var st = S.reads[k.key];
    if (!st || st.state === 'claiming' || st.state === 'reading') return;
    st.state = 'claiming';
    render();
    var row0 = entry.rows[0];
    var cl = await S.db.rpc('silo_today_read_claim', { p_check: entry.check.check_key, p_digest: k.digest, p_headline: String(row0.headline || '').slice(0, 400) });
    // Before 20261217010000 is applied there is no claim to make: Today is
    // drawn as before, with no read and no error.
    if (cl.error && /PGRST202|42883|does not exist|schema cache/i.test((cl.error.code || '') + ' ' + (cl.error.message || ''))) { st.state = 'off'; render(); return; }
    if (cl.error) { st.state = 'failed'; st.error = cl.error.message || 'not started'; render(); return; }
    var c = cl.data;
    if (!c || typeof c !== 'object' || !/^(go|saved|reading|capped)$/.test(String(c.state))) { st.state = 'off'; render(); return; }
    if (c.state === 'capped') { st.state = 'capped'; st.cap = c.cap; render(); return; }
    if (c.state === 'saved') { st.saved = true; return finishRead(st, c.id); }
    st.state = 'reading';
    render();
    if (c.state === 'reading') return waitRead(st, c.id);
    var area = areaOf(entry);
    var before = Object.keys(S.reads).map(function (x) { return S.reads[x]; })
      .filter(function (x) { return x.row && x.row.check_key === entry.check.check_key && x.row.answer; })[0];
    var q = READ().question({ area: isArea(area) ? areaLabel(area) : null, title: entry.check.title, headline: row0.headline,
      stake: row0.stake_label, records: recordsOf(row0), rows: entry.rows,
      before: before ? ASK().split(before.row.answer).lead : null });
    if (RING() && isArea(area)) { var n = 0, t = setInterval(function () { if (st.state !== 'reading' || n++ > 40) { clearInterval(t); return; } RING().ping(area); }, 900); }
    var res;
    try {
      res = await ASK().send({ db: S.db, functionsUrl: S.functionsUrl, anonKey: S.anonKey, companyId: S.company && S.company.id,
        question: q, history: [], canvas: S.preview, cancelled: function () { return false; } });
    } catch (e) { res = null; }
    var fin = await S.db.rpc('silo_today_read_finish', { p_id: c.id, p_request: res && res.requestId ? res.requestId : '00000000-0000-0000-0000-000000000000' });
    if (fin.error) { st.state = 'failed'; st.error = (res && res.error) || fin.error.message; render(); return; }
    st.fresh = true;
    return finishRead(st, c.id, res);
  }
  async function finishRead(st, id, res) {
    var r = await S.db.from('silo_today_reads').select('id, check_key, headline, status, answer, queries, actions, error, created_at, acted_at').eq('id', id).maybeSingle();
    var row = r && r.data;
    if (!row || row.status !== 'done') { st.state = 'failed'; st.error = (row && row.error) || (res && res.error) || 'no answer'; render(); return; }
    st.row = row;
    st.state = 'done';
    if (row.acted_at) st.act = { state: 'done' };
    render();
  }
  async function waitRead(st, id) {
    for (var i = 0; i < 90; i++) {
      await new Promise(function (r) { setTimeout(r, 4000); });
      var r = await S.db.from('silo_today_reads').select('status').eq('id', id).maybeSingle();
      var s0 = r && r.data && r.data.status;
      if (s0 && s0 !== 'pending') { st.saved = true; return finishRead(st, id); }
    }
    st.state = 'failed'; st.error = 'it is taking longer than expected'; render();
  }
  async function readMove(st, act) {
    var beacon = S.preview;
    if (st.act && (st.act.state === 'running' || st.act.state === 'done' ||
        (beacon && beaconReceiptBlocksRepeat(st.act.state)))) return;
    var approvalScope = beacon ? captureBeaconApprovalScope() : null;
    st.act = { state: 'running' };
    render();
    try {
      if (beacon && !await verifiedBeaconApprovalScope(approvalScope)) return unusableBeaconApprovalScope(approvalScope, st.act);
      var r = await callRun({ action_id: act.id });
      var label = String(act.title || act.label || 'the move').slice(0, 200);
      if (beacon) {
        if (!await verifiedBeaconApprovalScope(approvalScope)) return unusableBeaconApprovalScope(approvalScope, st.act);
        st.act = Object.assign(beaconCardOutcome(act, r), { label: label, approvalScope: approvalScope });
        if (st.act.state !== 'done') { render(); return; }
      } else {
        if (!r.ok) throw new Error((r.out && (r.out.message || r.out.error)) || ('SILO answered ' + r.status));
        st.act = { state: 'done', message: r.out.message || null, label: label };
      }
      // A historical receipt or partial/unknown write never creates a new note.
      await noteMove(st);
    } catch (e) {
      if (beacon) {
        if (!await verifiedBeaconApprovalScope(approvalScope)) return unusableBeaconApprovalScope(approvalScope, st.act);
        st.act = beaconCardOutcome(act, null);
      } else st.act = { state: 'failed', error: String((e && e.message) || e) };
    }
    if (beacon && !await verifiedBeaconApprovalScope(approvalScope)) return;
    render();
    refresh();
  }
  async function noteMove(st) {
    if (S.preview && (st.act?.state !== 'done' || !await verifiedBeaconApprovalScope(st.act.approvalScope))) return false;
    for (var i = 0; i < 2; i++) {
      if (S.preview && !await verifiedBeaconApprovalScope(st.act.approvalScope)) return false;
      var n = null;
      try { n = await S.db.rpc('silo_today_read_acted', { p_id: st.row.id, p_label: st.act.label }); } catch (e) { n = { error: e }; }
      if (n && !n.error) { st.act.unnoted = false; return true; }
    }
    st.act.unnoted = true;
    return false;
  }
  /* The next day: the last move taken from a read before today, what its
   * story said then and says now. Shown at the top of the lead until closed. */
  async function loadFollow() {
    var start = new Date(); start.setHours(0, 0, 0, 0);
    var r = await S.db.from('silo_today_reads').select('id, check_key, headline, acted_at, acted_label')
      .not('acted_at', 'is', null).lt('acted_at', start.toISOString())
      .gte('acted_at', new Date(start.getTime() - 3 * 864e5).toISOString())
      .order('acted_at', { ascending: false }).limit(1);
    S.follow = r && !r.error && Array.isArray(r.data) && r.data[0] ? r.data[0] : null;
  }
  function followPart() {
    var f = S.follow;
    if (!f || !READ()) return null;
    try { if (localStorage.getItem('silo.today.follow.v1') === f.id) return null; } catch (e) { /* shown */ }
    var e = S.entries[f.check_key];
    if (!e || e.pending) return null;
    var nowH = !e.failed && !e.broken && e.rows.length ? e.rows[0].headline : null;
    var w = READ().followWords(f, nowH);
    if (!w) return null;
    var box = el('div', 'tc-follow');
    box.setAttribute('data-follow', f.id);
    var top = el('div', 'tc-read-who bcn-mono tc-follow-who');
    top.appendChild(el('span', null, '✓ YOUR LAST MOVE · ' + w.did));
    var x = el('button', 'tc-banner-x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Dismiss');
    x.addEventListener('click', function () { try { localStorage.setItem('silo.today.follow.v1', f.id); } catch (err) { /* this visit */ } S.follow = null; render(); });
    top.appendChild(x);
    box.appendChild(top);
    if (w.then) box.appendChild(el('div', 'tc-follow-l', 'Then: ' + w.then));
    box.appendChild(el('div', 'tc-follow-l tc-follow-now', 'Now: ' + (w.now || (e.failed || e.broken ? 'its check could not be read' : 'quiet, nothing to raise'))));
    return box;
  }

  function focusArea(area) {
    var box = el('div', 'tc-focus-area');
    box.setAttribute('data-area-focus', area);
    box.appendChild(back());
    if (S.loops[area] && STAGES()) {
      if (!S.loopData[area]) runLoop(area);
      // the loop is the whole desk: it takes the full width, not the right half
      box.classList.add('tc-focus-area--loop');
      box.appendChild(loopPanel(area));
      var kl0 = keptList(area);
      if (kl0) box.appendChild(kl0);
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
    watchPart(box, area, w);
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
    // No "watch this" press until SILO can save a watcher (PR 2b): a press
    // that only opens a chat promises something nothing keeps.
    if (def && hrefOk(def.open_href)) row.appendChild(ghost('Open ' + pageName(def.open_href) + ' →', null, def.open_href));
    box.appendChild(row);
    var kl = keptList(area);
    if (kl) box.appendChild(kl);
    return box;
  }

  /* --------------------------------------------------- watch, or not */

  /* The checks of an area, whether or not this person paused them. */
  function checksOf(area) { return S.checksAll.filter(function (c) { return c.area_key === area; }); }
  function muteOf(key) { return S.mutes.filter(function (m) { return m.check_key === key; })[0] || null; }
  /* An offer not yet started for this workspace (a started one is a check). */
  function offerFor(area) { return S.offers.filter(function (o) { return o.area_key === area && !started(o); })[0] || null; }
  function started(o) { return S.checksAll.some(function (c) { return c.check_key.indexOf(o.offer_key + '.w') === 0; }); }
  /* The watcher that brings the next ones like a record just worked on: only
   * for someone who may start one, and only until it is running. */
  function nextOffer(type) {
    var key = S.isAdmin && S.types[type] && S.types[type].next_offer;
    return key && S.offers.filter(function (o) { return o.offer_key === key && !started(o); })[0] || null;
  }
  // Postgres sends a stop "just for me" as the text 'infinity', which Date
  // cannot read (NaN): it is the one mute that never ends.
  function muteEnd(m) {
    var u = m && m.until;
    if (typeof u === 'string' && /^\+?infinity$/i.test(u.trim())) return Infinity;
    var t = new Date(u).getTime();
    return isNaN(t) ? -Infinity : t;
  }
  function untilWords(m) {
    var end = muteEnd(m), d = new Date(end);
    return end === Infinity || d.getFullYear() > 9000 ? 'Stopped for you' : 'Paused for you until ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  function watchPart(box, area, w) {
    var name = areaLabel(area);
    var paused = checksOf(area).filter(function (c) { return muteOf(c.check_key); });
    if (!w.checks && paused.length) {
      var m = muteOf(paused[0].check_key);
      var row = el('div', 'tc-row');
      row.setAttribute('data-paused', area);
      row.appendChild(el('span', 'tc-muted', untilWords(m) + '.'));
      row.appendChild(primary('Watch ' + name + ' again', function () { unmute(paused); }));
      box.appendChild(row);
      return;
    }
    if (!w.checks && !w.figure) {
      var o = offerFor(area);
      if (!o) return;
      var st = S.watch[o.offer_key] || (S.watch[o.offer_key] = { phase: 'testing' });
      // Offered only where this reader's workspace has the data: otherwise
      // the one step that brings it, and no watcher that could only be wrong.
      if (o.ready_query && st.ready === undefined) { st.ready = 'checking'; ready(o); }
      if (st.ready === 'checking') {
        var ck = el('div', 'tc-chips');
        ck.appendChild(el('span', 'tc-chip bcn-mono tc-shimmer', 'Checking your data…'));
        box.appendChild(ck);
        return;
      }
      if (st.ready === 'no') {
        var need = el('div', 'tc-row tc-needs');
        need.setAttribute('data-needs', o.offer_key);
        need.appendChild(el('span', 'tc-muted', String(o.connect_label || 'Nothing here to watch yet.')));
        if (hrefOk(o.connect_href)) need.appendChild(ghost('Open ' + pageName(o.connect_href) + ' →', null, o.connect_href));
        box.appendChild(need);
        return;
      }
      if (st.phase === 'testing' && !st.started) { st.started = true; backtest(o); }
      var rule = el('div', 'tc-rule');
      rule.setAttribute('data-offer', o.offer_key);
      rule.appendChild(el('b', null, o.rule));
      rule.appendChild(el('small', 'bcn-mono', o.cadence));
      box.appendChild(rule);
      var acts = el('div', 'tc-row');
      var go = primary(st.busy ? 'Starting…' : 'Watch ' + name, function () { startWatch(o); });
      go.setAttribute('data-watch', o.offer_key);
      if (st.busy) go.disabled = true;
      acts.appendChild(go);
      var nf = ghost('Not for me', function () { setShowBlind(false); go2home(); });
      nf.setAttribute('data-notforme', '');
      acts.appendChild(nf);
      box.appendChild(acts);
      if (st.error) box.appendChild(el('div', 'tc-muted tc-bad', st.error));
      box.appendChild(backtestSheet(o, st));
      return;
    }
    if (w.checks) watchMenu(box, area);
  }
  /* "Watching ▾" on a watched area, and on any story of one. */
  function watchMenu(box, area) {
    var mineOn = checksOf(area).filter(function (c) { return !muteOf(c.check_key); });
    var wrap = el('div', 'tc-row tc-watching');
    var tog = ghost('✓ Watching ▾', function () { S.menu = S.menu === area ? null : area; render(); });
    tog.setAttribute('data-watching', area);
    wrap.appendChild(tog);
    box.appendChild(wrap);
    if (S.menu !== area) return;
    var menu = el('div', 'tc-menu');
    menu.setAttribute('data-watch-menu', area);
    var item = function (label, small, fn, key) {
      var b = el('button', 'tc-menu-i');
      b.type = 'button';
      b.setAttribute('data-' + key, '');
      b.appendChild(el('span', null, label));
      b.appendChild(el('small', null, small));
      b.addEventListener('click', fn);
      menu.appendChild(b);
    };
    item('Pause for 30 days', 'Comes back on its own', function () { mute(mineOn, new Date(Date.now() + 30 * 864e5).toISOString()); }, 'pause');
    item('Stop watching, just for me', 'Others still see it', function () { mute(mineOn, 'infinity'); }, 'mute');
    var started = mineOn.filter(function (c) { return c.origin === 'person'; });
    if (started.length) item('Stop for the workspace', 'Admins only · the area goes back to unwatched', function () { stopWatch(started); }, 'stopall');
    box.appendChild(menu);
  }
  function go2home() { S.focus = null; go('story'); }
  async function ready(o) {
    var st = S.watch[o.offer_key];
    try {
      var rows = await runAny(fill(o.ready_query));
      st.ready = rows && rows.length ? 'yes' : 'no';
    } catch (e) { st.ready = 'yes'; }   // could not tell: offer it, and let its own test speak
    render();
  }
  async function backtest(o) {
    var st = S.watch[o.offer_key];
    try {
      var rows = await runAny(fill(o.backtest_query));
      st.rows = rows; st.phase = 'ready';
    } catch (e) { st.phase = 'failed'; }
    render();
  }
  function backtestSheet(o, st) {
    var sh = el('div', 'tc-sheet tc-sheet--test');
    sh.setAttribute('data-backtest', o.offer_key);
    var chips = el('div', 'tc-chips');
    if (st.phase === 'testing') { chips.appendChild(el('span', 'tc-chip bcn-mono tc-shimmer', 'Testing on your history…')); sh.appendChild(chips); return sh; }
    if (st.phase === 'failed' || !st.rows) { sh.appendChild(el('div', 'tc-muted', 'Its test on your history could not be read just now.')); return sh; }
    var rows = st.rows, fired = rows.filter(function (r) { return r.fired === true || r.fired === 't'; });
    // A rule over state SILO keeps no history of is read NOW, and says so.
    var now = rows.length === 1;
    var base = (rows.filter(function (r) { return r.base_label; })[0] || {}).base_label || 'same week last year';
    chips.appendChild(el('span', 'tc-chip bcn-mono', now ? 'Read on your data now' : 'Tested on the last ' + rows.length + ' weeks'));
    chips.appendChild(el('span', 'tc-chip bcn-mono' + (fired.length ? ' tc-chip--neg' : ''),
      now ? (fired.length ? 'would tell you now' : 'quiet now')
        : fired.length ? 'would have told you ' + (fired.length === 1 ? 'once' : fired.length + ' times') : 'would have stayed quiet'));
    if (now && rows[0].note) chips.appendChild(el('span', 'tc-chip bcn-mono', String(rows[0].note)));
    sh.appendChild(chips);
    var vals = [];
    rows.forEach(function (r) { [r.value, r.last_year].forEach(function (v) { if (num(v) !== null) vals.push(num(v)); }); });
    var max = Math.max.apply(null, vals.concat([1]));
    var h = 220, svgEl = frame(h, 'Weekly test of the rule');
    var put = function (tag, attrs) { var e = svg(tag, attrs); svgEl.appendChild(e); return e; };
    var x0 = 8, x1 = W - 8, y0 = 24, y1 = h - 26, bw = (x1 - x0) / Math.max(1, rows.length);
    rows.forEach(function (r, i) {
      var v = num(r.value) || 0, ly = num(r.last_year), f = r.fired === true || r.fired === 't';
      var bh = (y1 - y0) * v / max, x = x0 + i * bw + bw * 0.18, w = bw * 0.64;
      put('rect', { x: x, y: y1 - bh, width: w, height: Math.max(0, bh), rx: 2, class: f ? 'tc-bt-bar tc-bt-bar--fired' : 'tc-bt-bar' });
      if (ly !== null && ly > 0) put('line', { x1: x - 2, x2: x + w + 2, y1: y1 - (y1 - y0) * ly / max, y2: y1 - (y1 - y0) * ly / max, class: 'tc-bt-ly' });
      if (f && ly && !now) {
        var pct = Math.round((v / ly - 1) * 100);
        put('text', { x: x + w / 2, y: y1 - bh - 6, class: 'tc-bt-pct', style: 'text-anchor:middle' }).textContent = (pct > 0 ? '+' : '') + pct + '%';
      }
      put('text', { x: x + w / 2, y: h - 8, class: 'tc-ax', style: 'text-anchor:middle' }).textContent = String(r.label || '');
    });
    sh.appendChild(svgEl);
    var lg = el('div', 'tc-legend bcn-mono');
    lg.appendChild(el('span', null, now ? 'now' : 'each week'));
    if (rows.some(function (r) { return num(r.last_year) !== null; })) lg.appendChild(el('span', 'tc-legend-ly', base));
    if (fired.length) lg.appendChild(el('span', 'tc-legend-fired', 'would have told you'));
    sh.appendChild(lg);
    return sh;
  }
  async function startWatch(o) {
    var st = S.watch[o.offer_key];
    if (st.busy) return;
    st.busy = true; st.error = null; render();
    var r = await S.db.rpc('silo_today_watch_start', { p_offer: o.offer_key });
    st.busy = false;
    if (r.error) {
      st.error = /admin/i.test(r.error.message || '') ? 'Only a workspace admin can start a watch.' : 'It could not be started: ' + (r.error.message || 'error');
      render();
      return;
    }
    status(areaLabel(o.area_key) + ' is watched now.', 'success');
    await reload();
  }
  async function stopWatch(checks) {
    S.menu = null;
    for (var i = 0; i < checks.length; i++) {
      var r = await S.db.rpc('silo_today_watch_stop', { p_check: checks[i].check_key });
      if (r.error) { status(/admin/i.test(r.error.message || '') ? 'Only a workspace admin can stop a watch for everyone.' : (r.error.message || 'Not stopped'), 'error'); render(); return; }
    }
    await reload();
  }
  async function mute(checks, until) {
    S.menu = null;
    for (var i = 0; i < checks.length; i++) {
      var key = checks[i].check_key, cur = muteOf(key);
      var r = cur
        ? await S.db.from('silo_today_watch_mutes').update({ until: until }).eq('id', cur.id).select('id')
        : await S.db.from('silo_today_watch_mutes').insert({ company_entity_id: S.company.id, check_key: key, until: until }).select('id');
      if (r.error) { status(r.error.message || 'Not saved', 'error'); render(); return; }
    }
    await reload();
  }
  async function unmute(checks) {
    for (var i = 0; i < checks.length; i++) {
      var m = muteOf(checks[i].check_key);
      if (!m) continue;
      var r = await S.db.from('silo_today_watch_mutes').delete().eq('id', m.id).select('id');
      if (r.error) { status(r.error.message || 'Not saved', 'error'); return; }
    }
    await reload();
  }
  /* After a watch starts, stops or pauses: read the checks again and run them. */
  async function reload() {
    try { await loadAll(); } catch (e) { status(String((e && e.message) || e), 'error'); }
    S.watch = {};
    render();
    await refresh();
  }

  /* Show or hide the areas nothing watches, per workspace, on this device. */
  function blindKey() { return 'silo.today.showblind.v1.' + ((S.company && S.company.id) || ''); }
  function showBlind() { try { return localStorage.getItem(blindKey()) !== 'off'; } catch (e) { return true; } }
  function setShowBlind(on) { try { localStorage.setItem(blindKey(), on ? 'on' : 'off'); } catch (e) { /* private mode */ } render(); }

  /* ------------------------------------------- prepared while you were away
   * What SILO looked into while Today was closed, for the person who turned
   * it on: the change, what it read (as them), what it found, and the one
   * move when SILO has one. Shown only while their access is live (RLS). */
  function prepSeenKey() { return 'silo.today.prepseen.v1.' + ((S.company && S.company.id) || ''); }
  async function loadPrep() {
    var g = await S.db.from('silo_delegate_grants').select('id, expires_at')
      .is('revoked_at', null).gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(1);
    // Before 20261217040000 there is no switch and nothing prepared.
    if (g.error) { S.prepOff = true; S.grant = null; S.prep = []; return; }
    S.prepOff = false;
    S.grant = Array.isArray(g.data) && g.data[0] ? g.data[0] : null;
    if (!Object.keys(S.bgSources).length) {
      var src = await S.db.from('silo_bg_sources').select('source_key, label, open_href');
      (src && !src.error && Array.isArray(src.data) ? src.data : []).forEach(function (x) { S.bgSources[x.source_key] = x; });
    }
    var w = await S.db.from('silo_bg_work').select('id, source_key, record_id, headline, answer, evidence, action, created_at')
      .eq('status', 'ready').order('created_at', { ascending: false }).limit(8);
    S.prep = !w.error && Array.isArray(w.data) ? w.data : [];
  }
  /* A quiet Today's next steps from the workspace's own records: each declared
   * read returns a row or nothing, so no row means no step. */
  async function loadSteps() {
    var d = await S.db.from('silo_today_next_steps').select('step_key, company_entity_id, area_key, query, slot').eq('active', true);
    if (d.error || !Array.isArray(d.data)) { S.steps = []; return; }
    var by = {};
    d.data.forEach(function (x) { if (!by[x.step_key] || x.company_entity_id) by[x.step_key] = x; });
    var list = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return (a.slot || 0) - (b.slot || 0); });
    var got = await Promise.all(list.map(function (x) {
      return readOnly(fill(x.query)).then(function (r) {
        var row = !r.error && Array.isArray(r.data) ? r.data[0] : null;
        return row && row.title && row.question ? { key: x.step_key, title: String(row.title), question: String(row.question) } : null;
      }).catch(function () { return null; });
    }));
    S.steps = got.filter(Boolean);
  }
  function prepById(id) { return S.prep.filter(function (w) { return w.id === id; })[0] || null; }
  function prepHref(w) {
    var src = S.bgSources[w.source_key];
    var h = src && src.open_href ? String(src.open_href).replace('{{id}}', encodeURIComponent(w.record_id)) : null;
    return h && hrefOk(h) ? h : null;
  }
  /* SILO'S MOVE runs on the same card path as every other press: Prepare asks
   * silo-action-run for a card, Approve approves and runs it as this person.
   * The background prepares; it never approves. */
  function prepOffer(w) {
    return { key: 'prep:' + w.id, cap: { capability: w.action.capability },
      rec: { key: w.action.target_id || w.record_id, type: w.source_key, label: w.headline } };
  }
  function prepMove(w) {
    var offer = prepOffer(w);
    var d = S.drafts[offer.key];
    var mv = el('div', 'tc-prep-move');
    mv.setAttribute('data-prep-move', w.action.capability);
    mv.appendChild(el('div', 'tc-prep-who bcn-mono', "SILO'S MOVE"));
    mv.appendChild(draftSheet(d && d.action ? d.action : { kind: 'record_write', value: w.action.value || '', subject: w.action.title || '' }));
    var row = el('div', 'tc-row');
    var start = function (inputs) { prepare(offer, inputs).then(render); };
    if (d && d.state === 'failed' && d.action) {
      // It failed AFTER a card was approved: it may have run (an unknown or
      // unrecorded outcome). Never offer a second card for the same move.
      mv.appendChild(el('div', 'tc-reopened tc-reopened--bad', d.error || 'SILO could not confirm this ran.'));
    } else if (!d || d.state === 'failed') {
      if (d) mv.appendChild(el('div', 'tc-reopened tc-reopened--bad', 'Not done: ' + d.error));
      var p = primary('Prepare', function () { start(w.action.value ? { value: w.action.value } : {}); });
      p.setAttribute('data-prep-prepare', '');
      row.appendChild(p);
    } else if (d.state === 'ready') {
      var a = primary(d.action.to && d.action.via ? 'Send from ' + d.action.via : 'Approve', function () { approve(offer).then(render); });
      a.setAttribute('data-prep-approve', '');
      row.appendChild(a);
    } else if (d.state === 'preparing' || d.state === 'running') {
      row.appendChild(el('span', 'tc-spin'));
      row.appendChild(el('span', 'tc-shimmer', d.state === 'preparing' ? 'SILO is drafting…' : 'Carrying it out…'));
    } else if (d.state === 'needs') {
      mv.appendChild(el('p', null, (d.needs && d.needs.question) || 'SILO needs one answer.'));
      ((d.needs && (d.needs.choices || d.needs.options)) || []).slice(0, 8).forEach(function (opt) {
        var label = typeof opt === 'string' ? opt : (opt.label || opt.value);
        var value = typeof opt === 'string' ? opt : (opt.value || opt.label);
        var b = el('button', 'bcn-btn', label);
        b.type = 'button';
        b.addEventListener('click', function () {
          var inputs = Object.assign({}, d.inputs || {});
          inputs[(d.needs && (d.needs.key || d.needs.name)) || 'value'] = value;
          start(inputs);
        });
        row.appendChild(b);
      });
    } else {
      mv.appendChild(el('div', d.state === 'done' ? 'tc-done-state' : 'tc-reopened', (d.state === 'done' ? '✓ ' : '') + (d.message || (d.state === 'done' ? 'Done.' : d.state))));
    }
    mv.appendChild(row);
    return mv;
  }
  function clip(t, n) { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function focusPrep(w) {
    var box = el('div', 'tc-focus-prep');
    box.setAttribute('data-prep-focus', w.id);
    box.appendChild(back());
    var src = S.bgSources[w.source_key] || {};
    box.appendChild(ctx('warn', (src.label || 'Change') + ' · SILO looked ' + ago(w.created_at)));
    box.appendChild(headline(w.headline, null));
    if (w.answer) box.appendChild(el('p', 'tc-prep-why', w.answer));
    var ev = Array.isArray(w.evidence) ? w.evidence : [];
    if (ev.length) {
      var tr = el('div', 'tc-prep-trace bcn-mono');
      tr.setAttribute('data-prep-trace', '');
      ev.forEach(function (e) {
        var n = Number(e.count) || 0;
        tr.appendChild(el('div', null, '› read ' + (e.label || e.tool) + ' · ' + n + (n === 1 ? ' row' : ' rows')));
      });
      box.appendChild(tr);
      var first = ev.filter(function (e) { return Array.isArray(e.rows) && e.rows.length; })[0];
      if (first) { var t = DRAW.table(first.rows); if (t) box.appendChild(t); }
    }
    if (w.action && w.action.capability) box.appendChild(prepMove(w));
    var row = el('div', 'tc-row');
    var href = prepHref(w);
    if (href) row.appendChild(primary('Open ' + pageName(href) + ' →', null, href));
    box.appendChild(row);
    return box;
  }
  /* A quiet Today offers one or two of these as next steps: what SILO found,
   * each opening its evidence here and its record in a new tab. */
  function prepNext() {
    if (!S.prep.length && !S.steps.length) return null;
    var box = el('div', 'tc-prep-next');
    box.setAttribute('data-prep-next', '');
    S.prep.slice(0, 2).forEach(function (w) {
      var r = el('div', 'tc-prep-step');
      var b = el('button', 'tc-prep-step-h', w.headline);
      b.type = 'button';
      b.setAttribute('data-prep-key', w.id);
      b.addEventListener('click', function () { go('prep', w.id); });
      r.appendChild(b);
      var href = prepHref(w);
      if (href) r.appendChild(ghost('Open ' + pageName(href) + ' →', null, href));
      box.appendChild(r);
    });
    // Room left: a step from the records themselves. Pressing it asks SILO,
    // here; it writes nothing.
    S.steps.slice(0, Math.max(0, 2 - Math.min(2, S.prep.length))).forEach(function (x) {
      var r = el('div', 'tc-prep-step');
      var b = el('button', 'tc-prep-step-h', x.title);
      b.type = 'button';
      b.setAttribute('data-next-step', x.key);
      b.addEventListener('click', function () { ask(x.question); });
      r.appendChild(b);
      box.appendChild(r);
    });
    return box;
  }
  function renderWorkflows() {
    var saved = S.root.querySelector('[data-workflows-saved]');
    var suggested = S.root.querySelector('[data-workflows-suggested]');
    if (!saved || !suggested) return;
    saved.textContent = '';
    suggested.textContent = '';
    if (!S.kept.length) saved.appendChild(el('p', 'tc-muted', 'Nothing kept on Today yet.'));
    S.kept.forEach(function (k) {
      var b = el('button', 'bcn-btn tc-gh', k.title);
      b.type = 'button';
      b.addEventListener('click', function () {
        saved.closest('dialog').close();
        go('kept', k.id);
      });
      saved.appendChild(b);
    });
    var next = prepNext();
    if (!next) suggested.appendChild(el('p', 'tc-muted', 'No suggested work right now.'));
    else {
      // Reuse personal prepared work and tenant-scoped, read-backed suggestions.
      // Opening one never dispatches a write or promises a connected action.
      next.addEventListener('click', function (ev) {
        if (ev.target.closest('button')) suggested.closest('dialog').close();
      }, true);
      suggested.appendChild(next);
    }
  }
  function readyWork() {
    var about = {};
    (findingsOn() ? S.found.list : []).forEach(function (f) { recordsOf(f).concat((f.records || [])).forEach(function (r) { if (r && r.id) about[r.id] = true; }); });
    return S.prep.filter(function (w) { return !about[w.record_id]; });
  }
  function leftWords(n) { return n + (n === 1 ? ' story is' : ' stories are') + ' left until it moves.'; }
  function brokeWords(n) { return n + (n === 1 ? ' check' : ' checks') + ' could not be read and ' + (n === 1 ? 'is' : 'are') + ' not on this page.'; }
  function prepChips() {
    var prep = readyWork();
    if (!prep.length) return null;
    var row = el('div', 'tc-since tc-chips');
    row.setAttribute('data-prep-chips', '');
    prep.slice(0, 3).forEach(function (w) {
      var src = S.bgSources[w.source_key] || {};
      var b = el('button', 'tc-chip bcn-mono', '◆ ' + (src.label || 'Change') + ': ' + clip(w.headline, 44));
      b.type = 'button';
      b.setAttribute('data-prep-key', w.id);
      b.addEventListener('click', function () { go('prep', w.id); });
      row.appendChild(b);
    });
    return row;
  }
  function renderBgToggle() {
    var nodes = S.root ? S.root.querySelectorAll('[data-bg-toggle]') : [];
    Array.prototype.forEach.call(nodes, function (t) {
      t.hidden = S.prepOff;
      var on = !!S.grant;
      t.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (S.control) return;      // drawn with the rest of what is this person's
      t.textContent = '';
      if (S.preview) {
        t.className = 'tc-mode-chip' + (on ? ' tc-mode-chip--on' : '');
        t.appendChild(document.createTextNode('Working'));
      } else {
        t.className = 'tc-blind-tog';
        t.appendChild(el('i', 'tc-sw' + (on ? ' tc-sw--on' : '')));
        t.appendChild(document.createTextNode(on ? 'Away · ' + dayLabel(S.grant.expires_at) : 'Away'));
      }
      t.setAttribute('aria-label', on ? 'Working while you\'re away, until ' + dayLabel(S.grant.expires_at) + '. Press to stop.' : 'Work while I\'m away');
      if (S.bgErr) t.title = S.bgErr; else t.removeAttribute('title');
    });
  }
  async function setBg(on) {
    var r = on ? await S.db.rpc('silo_delegate_grant_start', { p_days: 14 }) : await S.db.rpc('silo_delegate_grant_stop');
    S.bgErr = r && r.error ? 'Could not ' + (on ? 'turn it on' : 'turn it off') + ': ' + r.error.message : null;
    if (S.bgErr && findingsOn()) status(S.bgErr, 'neg', 6000);
    try { await loadPrep(); } catch (e) { /* drawn as it was */ }
    if (S.mode === 'prep' && !prepById(S.prepSel)) S.mode = 'story';
    render();
  }

  /* A break pressed on the ring opens WHAT IS STUCK AT IT, not a sentence
   * about it: the from-area's own loop with its records and the press each one
   * allows, and failing that (an area with no loop declared, or a loop that
   * could not be read) the stories Today already holds for the two areas, each
   * opening with its own actions. */
  function focusGap(key) {
    var def = S.handoffs[key];
    var h = S.hand[key];
    var box = el('div', 'tc-focus-gap');
    box.setAttribute('data-gap-focus', key);
    box.appendChild(back());
    var st = handState(key);
    // A read that failed says so: an older answer and its fix are never
    // shown as current. A re-read still running keeps the last answer.
    var r = h && !h.failed ? h.row : null;
    var n = r && num(r.n) !== null && num(r.n) > 0 ? num(r.n) : null;
    box.appendChild(ctx(st.state === 'break' ? 'neg' : st.state === 'weak' ? 'warn' : 'quiet',
      nameOf(def.from_area) + ' → ' + nameOf(def.to_area) + ' · '
      + (st.state === 'break' ? 'broken hand-off' : st.state === 'weak' ? 'weak hand-off' : st.state === 'flow' ? 'flowing' : 'not read')
      + (n ? ' · ' + n.toLocaleString('en-US') + ' stuck here' : '')));
    box.appendChild(headline(r ? r.headline : h && h.failed ? 'This hand-off could not be read.' : 'Reading this hand-off…', null));
    var row = el('div', 'tc-row');
    if (r && hrefOk(r.open_href)) row.appendChild(primary('Open ' + pageName(r.open_href) + ' →', null, r.open_href));
    [def.from_area, def.to_area].forEach(function (a) {
      if (live().some(function (e) { return areaOf(e) === a; })) row.appendChild(ghost('See ' + areaLabel(a), function () { pressArea(a); }));
    });
    if (row.children.length) box.appendChild(row);
    // The from-area's own loop is where the stuck records are.
    var loop = null;
    if (S.loops[def.from_area] && STAGES() && st.state !== 'flow') {
      if (!S.loopData[def.from_area]) runLoop(def.from_area);
      var ld = S.loopData[def.from_area];
      if (!ld || ld.model || ld.pending) {
        loop = loopPanel(def.from_area);
        loop.classList.add('ts-area--in-gap');
        box.classList.add('tc-focus-gap--loop');
        box.appendChild(loop);
      }
    }
    // No loop for this area, or its read failed: what Today already knows
    // about either side of the hand-off, each story with its own actions.
    if (!loop) {
      var mine = live().filter(function (e) { return areaOf(e) === def.from_area || areaOf(e) === def.to_area; });
      if (mine.length) {
        var sh = el('div', 'tc-sheet tc-sheet--list');
        mine.forEach(function (e) {
          var b = el('button', 'tc-sheet-pick');
          b.type = 'button';
          b.setAttribute('data-open', e.check.check_key);
          b.appendChild(el('b', null, e.rows[0].headline));
          b.appendChild(el('span', 'bcn-mono', e.rows[0].stake_label || areaLabel(areaOf(e))));
          b.addEventListener('click', function () { go('story', e.check.check_key); });
          sh.appendChild(b);
        });
        box.appendChild(sh);
      }
    }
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
    if (S.preview) {
      var check = el('span', 'tc-done-n', '✓');
      check.setAttribute('aria-hidden', 'true');
      btn.appendChild(check);
      btn.appendChild(document.createTextNode(done.length + ' done'));
      btn.setAttribute('aria-label', done.length + ' done this week');
      btn.title = 'Done this week';
    } else {
      btn.appendChild(el('span', 'tc-done-n', '✓ ' + done.length));
      btn.appendChild(document.createTextNode(' done this week'));
    }
    pop.textContent = '';
    fillDone(pop);
  }
  /** What was done, watched and left: in its popover, and in the ring on a phone. */
  function fillDone(pop) {
    var done = S.history.filter(function (h) { return h.status === 'done'; });
    var watches = S.marks.filter(function (m) { return m.kind === 'watch' && !m.cleared_at; });
    var decisions = S.marks.filter(function (m) { return m.kind === 'decision' && !m.cleared_at; });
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
    return done.length;
  }

  /* ----------------------------------------------------------------- page */

  function status(msg, type, ms) {
    var s = document.getElementById('status');
    if (!s) return;
    s.className = 'bcn-status bcn-status--' + (type || 'info');
    s.textContent = msg;
    s.hidden = false;
    clearTimeout(S.statusTimer);
    S.statusTimer = setTimeout(function () { s.hidden = true; }, ms || 4000);
  }

  function readStatusLine(pending, total, broke) {
    return (pending ? 'Reading ' + (total - pending) + ' of ' + total + ' checks'
        : 'Read ' + (S.readAt ? S.readAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '') + ' · ' + total + ' checks')
      + (broke ? ' · ' + broke + ' could not be read' : '');
  }
  function renderClock() {
    var clock = S.root && S.root.querySelector('[data-clock]');
    if (!clock) return;
    var all = S.checks.map(function (c) { return S.entries[c.check_key]; }).filter(Boolean);
    var pending = all.filter(function (e) { return e.pending; }).length;
    var broke = all.filter(function (e) { return e.failed || e.broken; }).length;
    var line = readStatusLine(pending, all.length, broke);
    clock.textContent = S.preview ? line : line + (S.live ? ' · live' : '');
    if (S.preview) {
      var mapRead = S.root.querySelector('[data-map-read-note]');
      if (mapRead) mapRead.textContent = line;
    }
    clock.parentNode.classList.toggle('tc-live--busy', pending > 0);
    if (!S.preview) clock.parentNode.classList.toggle('tc-live--on', !!S.live);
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
    now.appendChild(el('i', 'tc-now-dot' + (!S.preview && S.live ? ' tc-now-dot--on' : '')));
    now.appendChild(el('span', null, 'Watching ' + watched + ' of ' + S.areas.length + ' areas'));
  }
  /* The "Show unwatched" switch: only while some area is unwatched. */
  function renderBlindToggle() {
    var nodes = S.root ? S.root.querySelectorAll('[data-blind-toggle]') : [];
    var w = watchByArea();
    var blind = S.areas.filter(function (a) { var x = w[a.area_key]; return !((x && (x.checks || x.figure)) || S.loops[a.area_key]); }).length;
    Array.prototype.forEach.call(nodes, function (t) {
      t.hidden = !blind;
      var showAll = showBlind();
      var on = S.preview ? !showAll : showAll;
      t.setAttribute('aria-pressed', on ? 'true' : 'false');
      t.textContent = '';
      if (S.preview) {
        t.className = 'tc-mode-chip' + (on ? ' tc-mode-chip--on' : '');
        t.appendChild(document.createTextNode('Watched only'));
        t.setAttribute('aria-label', 'Show watched areas only on the business map');
        t.title = 'Show watched areas only';
      } else {
        t.className = 'tc-blind-tog';
        t.appendChild(el('i', 'tc-sw' + (on ? ' tc-sw--on' : '')));
        t.appendChild(document.createTextNode(on ? 'Unwatched shown' : blind + ' unwatched hidden'));
      }
    });
  }
  function renderWorkingBadge() {
    var b = S.root && S.root.querySelector('[data-map-working]');
    if (!b) return;
    if (!S.preview || S.prepOff || !S.grant) { b.hidden = true; return; }
    b.hidden = false;
    b.textContent = 'Working until ' + dayLabel(S.grant.expires_at);
    b.setAttribute('title', 'SILO is working while you are away until ' + dayLabel(S.grant.expires_at));
  }
  function renderMapWatchNote() {
    var n = S.root && S.root.querySelector('[data-map-watch-note]');
    if (!n) return;
    var w = watchByArea();
    var watched = S.areas.filter(function (a) { var x = w[a.area_key]; return (x && (x.checks || x.figure)) || !!S.loops[a.area_key]; }).length;
    n.textContent = 'Watching ' + watched + ' of ' + S.areas.length + ' areas';
  }

  function renderBreaks() {
    var b = S.root && S.root.querySelector('[data-breaks]');
    if (!b) return;
    var t = trouble();
    var breaks = t.filter(function (x) { return x.s.state === 'break'; }).length;
    b.hidden = !t.length;
    b.textContent = breaks ? breaks + (breaks === 1 ? ' break' : ' breaks') + (S.preview ? '' : ' in the loop')
      : t.length + (t.length === 1 ? ' weak hand-off' : ' weak hand-offs');
    b.classList.toggle('tc-breaks--weak', !breaks);
    if (S.control) S.control.count(breaks);
  }
  /* Where findings are on, a phone's home keeps one status control: the ring.
   * What the header held besides it moves to the ring, the bar's own "…" and
   * the menu; every one of them still answers from there. */
  function onPhone() { return (S.phone && window.SiloPhone.is()) || (findingsOn() && !!window.matchMedia && window.matchMedia('(max-width: 760px)').matches); }
  /** The phone was turned, or the window made wide: the greeting and the header go where they belong. */
  function phoneTurned() {
    if (!S.root || !S.root.querySelector('[data-pal-open]')) return;
    greet(beaconLanding()); phoneHome();
  }
  function greet(landing) {
    var greeting = S.root.querySelector('[data-canvas-greeting]');
    var slot = landing && !onPhone() ? S.root.querySelector('.tc-beacon-intro') : S.root.querySelector('.tc-header-identity');
    if (greeting && slot && greeting.parentNode !== slot) slot.appendChild(greeting);
  }
  function phoneHome() {
    var on = findingsOn() || onPhone();
    S.root.classList.toggle('tc-calm', on);
    S.root.querySelector('[data-pal-open]').setAttribute('aria-label', onPhone() ? 'Chats, Library and more' : 'Do anything here');
    var side = document.querySelector('.silo-sidebar'), box = side && side.querySelector('[data-canvas-account]');
    if (on && side && !box) {
      box = el('div', 'tc-menu-account');
      box.setAttribute('data-canvas-account', '');
      [['theme', 'Dark or light'], ['signout', 'Sign out']].forEach(function (x) {
        box.appendChild(ghost(x[1], function () { var b = document.querySelector('.silo-utility [data-silo-action="' + x[0] + '"]'); if (b) b.click(); }));
      });
      side.appendChild(box);
    } else if (!on && box) box.remove();
  }
  function moreSheet() {
    if (!S.moreUi) {
      S.moreUi = window.SiloFindings.sheet('Ask SILO');
      var press = function (q) { return function () { S.root.querySelector(q).click(); }; };
      S.moreUi.body.append(window.SiloFindings.sheetRow('Chats', '', press('[data-chats-toggle]')), window.SiloFindings.sheetRow('Library', '', press('.tc-workflows-open')),
        window.SiloFindings.sheetRow('All actions', '', function () { palOpen(true); }));
    }
    // Where no control panel holds them, what the header held is here.
    S.moreUi.body.querySelectorAll('[data-was-header]').forEach(function (n) { n.remove(); });
    if (!S.control) [['[data-breaks]', 'Breaks'], ['[data-done]', 'Done']].forEach(function (x) {
      var b = S.root.querySelector(x[0]); if (!b || b.hidden) return;
      var line = window.SiloFindings.sheetRow(b.textContent.trim() || x[1], '', function () { setTimeout(function () { b.click(); }); });
      line.setAttribute('data-was-header', ''); S.moreUi.body.append(line);
    });
    S.moreUi.open(S.root, function () { return S.root.querySelector('[data-pal-open]'); });
  }


  function beaconLanding() {
    return S.preview && S.mode === 'story' && !S.cur && !S.drill;
  }

  function beaconStoryHeadline(entry) {
    return entry.rows[0].headline;
  }

  /* -------------------------------------------- what SILO found by itself
   * silo_findings (20261224010000): the checks run on the background clock and
   * kept as one item each. Where it is off, or the database does not know it
   * yet, the home is the list it always was. */
  function findingsOn() { return !!(S.preview && S.found && S.found.state && window.SiloFindings && window.SiloBoardWork); }
  async function loadFindings() {
    if (!S.preview) return;
    var st = await S.db.rpc('silo_findings_state');
    if (st.error || !st.data || st.data.on !== true) {
      // Not there, or not on. A read that failed after it was on keeps what it had, and says so.
      if (st.error && S.found) S.found.failed = true; else S.found = null;
      return;
    }
    var got = await Promise.all([st.data.live ? S.db.rpc('silo_findings_list') : { data: [] }, S.db.rpc('silo_today_desk')]);
    var l = got[0], failed = !!l.error || !Array.isArray(l.data);
    if (!failed) l = await stillSo(l);
    S.found = { state: st.data, list: failed ? (S.found && S.found.list) || [] : l.data, failed: failed, desk: got[1].error ? null : got[1].data || null };
    if (!S.asked) { S.asked = []; await loadAsked().catch(function () {}); }
    await loadScheduled().catch(function () { S.scheduledBad = true; });
    // Something was just done: its answer comes from the background read, so look again shortly.
    clearTimeout(S.foundSoon);
    if (S.found.list.some(function (f) { return f.changing || f.status === 'waiting' && !f.read_back && Date.now() - new Date(f.acted_at) < 10 * 60 * 1000; })) {
      S.foundSoon = setTimeout(function () { if (!document.hidden && !S.reading) reloadFindings(); }, 45 * 1000);
    }
  }
  /* What is about to lead the page is read once more, as this person. One that
   * is over gives its place to the next. One that says something else now keeps
   * its place and its old words, but cannot be acted on until every check it
   * stands on agrees with it again: a newer time on it, or a read that failed,
   * does not say so. One never found changed that could not be read stands. */
  async function stillSo(l) {
    var asked = {}, over = [], until = Date.now() + 4000, changing = S.changing = S.changing || {};
    var late = function (p) { return Promise.race([p, new Promise(function (ok) { setTimeout(function () { ok({ error: true }); }, Math.max(0, until - Date.now())); })]); };
    for (var turn = 0; turn < 4; turn++) {
      var ids = l.data.filter(function (f) { return f.status === 'open' && (f.place || changing[f.id]) && !asked[f.id]; }).map(function (f) { return f.id; }).slice(0, 3);
      if (!ids.length) break;
      ids.forEach(function (id) { asked[id] = true; });
      var r = await late(S.db.rpc('silo_findings_still', { p_ids: ids }));
      if (r.error || !Array.isArray(r.data)) break;
      var had = over.length;
      r.data.forEach(function (x) {
        if (!x.still) over.push(x.id);
        if (!x.still || x.same) delete changing[x.id]; else changing[x.id] = true;
      });
      if (over.length === had) continue;
      var next = await S.db.rpc('silo_findings_list', { p_settled: over });
      if (next.error || !Array.isArray(next.data)) { l.data = l.data.filter(function (f) { return over.indexOf(f.id) < 0; }); break; }
      l = next;
    }
    l.data.forEach(function (f) { f.changing = !!changing[f.id]; });
    var again = l.data.filter(function (f) { return f.changing; }).map(function (f) { return f.id; }).concat(over);
    if (again.length) S.db.rpc('silo_findings_reread', { p_ids: again.slice(0, 3) }).then(function () {}, function () {});
    return l;
  }
  function deskAreas() { return (S.found && S.found.desk && S.found.desk.areas) || []; }
  function areaClosed(k) { return deskAreas().some(function (a) { return a.area === k && a.open === false; }); }
  function shortArea(k) { var a = areaLabel(k); return RING() ? RING().shortLabel(a) : a; }
  async function prefer(area, stance, origin) {
    var r = await S.db.rpc('silo_today_prefer', { p_area: area, p_stance: stance, p_origin: origin || 'said' });
    if (r.error) throw new Error('That was not saved. ' + r.error.message);
    var name = shortArea(area);
    status(stance === 'first' ? name + ' comes first' : stance ? 'Fewer ' + name.toLowerCase() + ' items' : name + ' removed', 'pos');
    await reloadFindings();
    render();
  }
  function reloadFindings() { return loadFindings().catch(function () { if (S.found) S.found.failed = true; }).then(loadCards); }
  /* ------------------------------------------------- the control center
   * Where SILO keeps findings, the ring's dialog also holds what is this
   * person's own (today-control.js); saved work keeps its own dialog. */
  function controlCenter() {
    if (S.control || !findingsOn() || !S.mapUi || !S.libraryUi || !window.SiloControl) return S.control || null;
    S.control = window.SiloControl.mount({
      map: S.mapUi, library: S.libraryUi, say: status, day: dayLabel,
      business: businessModel, desk: function () { return S.found && S.found.desk; }, prefer: prefer, short: shortArea,
      grant: function () { return S.grant; },
      // A grant from before the checks covers what it named and not them.
      checking: function () { return !(S.found && S.found.state && S.found.state.live === false); },
      turnOn: function () { return setBg(true).then(reloadFindings); },
      refused: function () { return S.bgErr; },
      phone: onPhone, sheetRow: window.SiloFindings.sheetRow, done: fillDone,
      breaks: function () {
        return trouble().map(function (t) {
          var d = S.handoffs[t.key], row = (S.hand[t.key] || {}).row;
          return { broken: t.s.state === 'break', title: nameOf(d.from_area) + ' to ' + nameOf(d.to_area), note: (row && row.headline) || '', open: function () { go('gap', t.key); } };
        });
      },
      unread: function () { return S.checks.filter(function (c) { var e = S.entries[c.check_key]; return e && (e.failed || e.broken) && !areaClosed(c.area_key); }).map(function (c) { return c.title; })
        .concat((S.found && S.found.state && S.found.state.unread) || []).filter(function (t, i, all) { return all.indexOf(t) === i; }); },
      recurring: readRecurring,
      suggestions: function () { return (S.flows ? S.flows.offers(muteOf) : []).concat(suggestions()); },
      // Read again each time they are listed: turned on or off in another tab.
      workflows: async function () {
        if (!S.flows) return '';
        try { await S.flows.load(); return ''; } catch (e) { return e.message; }
      },
      turnOnWorkflow: async function (key) {
        var made = await S.flows.turnOn(key);
        heldSchedule(made.id, made.schedule, made.next_run_at);
        status('Turned on' + (made.next_run_at ? '. First run ' + new Date(made.next_run_at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''), 'pos', 5000);
      },
      connect: function () { openBeaconTools(true); },
      choices: function () {
        return S.mutes.filter(function (m) { return m.origin !== 'accepted'; }).map(function (m) {
          var no = m.check_key.indexOf(window.SiloControl.SAID_NO) === 0;
          var p = no && /^suggest\.(first|fewer)\.(.+)$/.exec(m.check_key);
          var c = S.checksAll.filter(function (x) { return x.check_key === m.check_key; })[0];
          var h = no && window.SiloControl.habits(S.asked, Date.now()).filter(function (x) { return x.key === m.check_key; })[0];
          return { title: p ? preferWords(p[1], p[2]) : no ? h ? h.words : (S.flows && S.flows.named(m.check_key)) || 'An earlier suggestion' : c ? c.title : 'A watch that is no longer here', note: no ? 'You said not for me' : untilWords(m),
            undo: async function () {
              var r = await S.db.from('silo_today_watch_mutes').delete().eq('id', m.id).select('id');
              if (r.error || !r.data || !r.data.length) throw new Error('That was not changed.');
              await reload();
            } };
        });
      },
      startWatch: async function (o) {
        S.watch[o.offer_key] = S.watch[o.offer_key] || { phase: 'ready' };
        await startWatch(o);
        var st = S.watch[o.offer_key];
        if (st && st.error) throw new Error(st.error);
      },
      ask: function (q) { submitCanvasQuestion(q); },
      decline: decline,
    });
    return S.control;
  }
  function suggestions() {
    if (!findingsOn() || !window.SiloControl) return [];
    var types = {};
    var order = ((S.found.desk && S.found.desk.suggest) || []).map(function (x) {
      return { key: window.SiloControl.SAID_NO + x.stance + '.' + x.area, kind: 'prefer', area: x.area, stance: x.stance, title: preferWords(x.stance, x.area) + '?',
        why: 'You ' + (x.stance === 'first' ? 'handled ' + shortArea(x.area).toLowerCase() : 'set ' + shortArea(x.area).toLowerCase() + ' aside') + ' on ' + x.days + ' days' };
    }).filter(function (x) { return !muteOf(x.key); });
    S.found.list.forEach(function (f) { if (f.acted) recordsOf(f).forEach(function (r) { types[r.type] = true; }); });
    return order.concat(window.SiloControl.suggest({ mutes: S.mutes, asked: S.asked,
      offers: Object.keys(types).map(function (t) { var o = nextOffer(t); return o && { type: t, offer: o }; }).filter(Boolean) }));
  }
  /** A build open on this page is saved whole, so it is told its clock changed. */
  function heldSchedule(id, schedule, next) {
    (S.unsavedBuilds || []).concat([S.siloBuild, S.ask]).forEach(function (s) {
      if (buildOf(s).id !== id) return;
      if (s.buildCtl) s.buildCtl.clock(schedule, next);
      if (s.build) Object.assign(s.build, { schedule: schedule, next_run_at: next || null });
    });
  }
  function preferWords(stance, area) { var a = shortArea(area).toLowerCase(); return stance === 'first' ? 'Put ' + a + ' first' : 'Show fewer ' + a + ' items'; }
  /* The ring for the control center: every area in order, each with what needs
   * this person there. An area outside their access says only that. */
  function businessModel() {
    var full = ringModel(true), open = S.found.list.filter(function (f) { return f.status === 'open' && f.clears !== false; }), lead = open.filter(function (f) { return f.place === 1; })[0];
    var to = function (fn) { return function () { S.mapUi.dialog.close(); fn(); }; };
    var areas = full.areas.map(function (a) {
      var out = { key: a.key, label: a.label, state: '', lines: ['Nothing needs you here'] };
      if (areaClosed(a.key)) { out.closed = true; out.lines = ['Outside your access']; return out; }
      var mine = open.filter(function (f) { return f.area_key === a.key; }), f = mine[0];
      if (f) {
        var src = f.source || {}, usd = Number(f.stake_usd), label = src.stake_label ? String(src.stake_label) : '';
        out.state = f === lead || f.moved === 'worse' ? 'bad' : 'mid';
        out.lines = [f.headline + (mine.length > 1 ? ', and ' + (mine.length - 1) + ' more' : '')];
        if (f.stake_usd !== null && usd > 0) { out.stake = '$' + Math.round(usd).toLocaleString('en-US'); out.stakeLabel = /\$/.test(label) ? '' : label; }
        out.open = to(function () { go2home(); findingsView().show(f.id); });
        return out;
      }
      if (a.kind === 'blind') { out.state = 'off'; out.lines = ['Not watched yet']; }
      else if (a.kind === 'reading') out.lines = ['SILO is reading this'];
      else if (a.kind === 'unread') out.lines = ['Could not be read'];
      else if (a.kind === 'loop' && a.value) out.lines = [a.value];
      else if (a.top) { out.lines = [a.top.headline]; out.open = to(function () { go('story', a.top.key); }); }
      return out;
    });
    var hands = {};
    areas.forEach(function (a, i) {
      var b = areas[(i + 1) % areas.length], k = a.key + '>' + b.key, h = full.segs[k];
      if (!a.closed && !b.closed && h && (h.state === 'break' || h.state === 'weak')) hands[k] = { state: h.state === 'break' ? 'bad' : 'mid', label: h.label };
    });
    return { areas: areas, hands: hands, first: lead ? lead.area_key : areas[0] && areas[0].key };
  }
  async function decline(key) {
    var r = await S.db.from('silo_today_watch_mutes').insert({ company_entity_id: S.company.id, check_key: key, until: 'infinity' }).select('id, check_key, until');
    if (r.error) throw new Error('That was not saved. ' + r.error.message);
    S.mutes.push((r.data && r.data[0]) || { check_key: key, until: 'infinity' });
    render();
  }
  /* Everything that runs on a clock because this person set it up, from the
   * tables that run it. A list that could not be read is named, never empty. */
  async function readRecurring() {
    var E = window.SiloReportEmailSchedule, core = window.SiloBuilds && window.SiloBuilds.core;
    var failed = [], rows = [];
    var at = function (v) { return v ? ' · next ' + new Date(v).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''; };
    var read = async function (name, q) {
      try { var r = await q; if (r.error) throw r.error; return r.data || []; } catch (e) { failed.push(name); return []; }
    };
    var got = await Promise.all([
      loadScheduled().then(function () { if (S.scheduledBad) failed.push('boards'); return S.scheduled; }),
      read('reviews', S.db.from('beacon_review_schedules').select('id, source_id, cadence, is_active, next_due_at').eq('company_entity_id', S.company.id).eq('created_by', S.userId)),
      // Admins only, by their own policy: for anyone else there are none to show.
      S.isAdmin ? read('report emails', S.db.from('report_email_schedules_v').select('id, name, cadence_preset, is_active, is_paused, next_run_at, last_error').eq('company_entity_id', S.company.id).eq('created_by', S.userId)) : [],
      read('routines', S.db.from('silo_routines').select('id, name, is_paused, paused_reason, next_run_at').eq('company_entity_id', S.company.id).eq('created_by', S.userId)),
      S.flows ? S.flows.known() : null,
    ]);
    got[0].forEach(function (b) {
      var bad = !!window.SiloBuilds.runTrouble(b);
      var stop = S.flows && S.flows.of(b.id) ? async function () {
        await S.flows.stop(b.id); heldSchedule(b.id, null, null);
        status('Stopped. What it found is kept.', 'pos', 5000);
      } : null;
      if (S.on.notices) {
        var w = window.SiloItems.runWords(b, window.SiloBuilds.runTrouble(b));
        return rows.push({ title: b.title, note: w.line, bad: w.bad, pill: w.word, why: w.why, stop: stop, open: function () { openSavedBuild(b.id); } });
      }
      rows.push({ title: b.title, note: core.scheduleLabel(core.cleanSchedule(b.schedule)) + (bad ? ' · last run did not finish' : at(b.next_run_at)), bad: bad, stop: stop, open: function () { openSavedBuild(b.id); } });
    });
    var names = {};
    if (got[1].length) (await read('review names', S.db.from('beacon_private_trackers').select('id, title').in('id', got[1].map(function (x) { return x.source_id; })))).forEach(function (x) { names[x.id] = x; });
    got[1].forEach(function (x) {
      if (names[x.source_id]) rows.push({ title: names[x.source_id].title, note: x.is_active ? (x.cadence === 'daily' ? 'Review every day' : 'Review every week') + at(x.next_due_at) : 'Review paused', open: function () { openReview(names[x.source_id]); } });
    });
    got[2].forEach(function (x) {
      if (!x.is_active) return;
      rows.push({ title: x.name, note: 'Emailed · ' + (E ? E.cadenceLabel(x.cadence_preset) : 'on a schedule') + (x.is_paused ? ' · paused' + (x.last_error ? ' after an error' : '') : at(x.next_run_at)), bad: x.is_paused && !!x.last_error,
        paused: x.is_paused, pause: E && function () { return E.setSchedulePaused(S.db, x.id, !x.is_paused); } });
    });
    got[3].forEach(function (x) { rows.push({ title: x.name, note: x.is_paused ? 'Paused' : 'Routine' + at(x.next_run_at), href: '/v2/routines.html' }); });
    return { rows: rows, failed: failed };
  }
  function openSavedBuild(id) {
    var here = unsavedBuilds().filter(function (s) { return s.buildCtl.build.id === id; })[0];
    if (here) return resumeBuild(here);
    var was = S.opening && S.opening.id === id && S.opening.latest() ? S.opening : null;
    // Another is opened first: what was typed for that one goes back unsent.
    if (S.opening && !was) S.opening.back();
    var latest = isLatest(), opening = S.opening = { id: id, latest: latest, q: was ? was.q : [] };
    opening.said = function () { return opening.q.map(function (x, i) { return i < opening.q.length - 1 && !/[.!?]$/.test(x) ? x + '.' : x; }).join(' '); };
    opening.back = function () {
      if (!opening.q.length) return;
      var said = opening.said(), line = S.root.querySelector('.tc-cmd input');
      if (line && !line.value) line.value = said;
      status('That build did not open, so this was not sent: “' + clip(said, 60) + '”', 'warn', 6000);
    };
    // What was typed meanwhile is about the build being opened: it goes to it
    // as one change once it is there, and back to the line if it does not come.
    var typed = function (there) {
      if (S.opening !== opening) return;
      S.opening = null;
      if (!there) opening.back();
      else if (opening.q.length) submitCanvasQuestion(opening.said());
    };
    // The copy already on screen, opened or in an answer, can be typed in while
    // it is read again: that is saved first and read after, and a read older
    // than what is on screen never takes its place.
    var shown = function () { return [S.siloBuild, S.ask].filter(function (s, i, all) { return s && all.indexOf(s) === i && s.buildCtl && s.buildCtl.root.isConnected && s.buildCtl.build.id === id; }); };
    var ahead = function (m) { return shown().filter(function (s) { return (s.buildCtl.build.version || 0) > (m.version || 0); })[0]; };
    var fetched = async function () {
      for (var tries = 0; ; tries++) {
        var m = await window.SiloBuilds.load({ db: S.db, companyId: S.company.id, userId: S.userId }, id);
        if (!latest() || !m) return m;
        var at = document.activeElement, going = shown();
        if (at && at.blur && going.some(function (s) { return s.buildCtl.root.contains(at); })) at.blur();
        going = going.filter(function (s) { return s.buildCtl.saving; });
        await Promise.all(going.map(function (s) { return s.buildCtl.settle(); }));
        if (tries > 4 || (!going.length && !ahead(m))) return m;
      }
    };
    void fetched().catch(function () { return null; }).then(function (m) {
      var kept = m && latest() && (unsavedBuilds().filter(function (s) { return s.buildCtl.build.id === id; })[0] || ahead(m));
      if (kept) { resumeBuild(kept); typed(true); return; }
      if (!latest() || !m) { if (latest()) status('That build could not be opened.', 'error'); typed(false); return; }
      openSiloBuild(m);
      // It is drawn a moment after it is opened, and takes a line only then.
      var move = S.moves, state = S.siloBuild;
      opening.latest = function () { return S.moves === move; };
      (function drawn() {
        if (S.opening !== opening) return;
        if (!opening.latest()) return typed(false);
        if (state.buildCtl && state.buildCtl.root.isConnected) return typed(true);
        setTimeout(drawn, 30);
      })();
    });
  }
  async function loadScheduled() {
    var r = await S.db.from('silo_builds').select('id, title, spec, schedule, next_run_at, last_run_at, last_run_outcome, last_run_added, last_run_note').eq('company_entity_id', S.company.id).eq('created_by', S.userId).not('schedule', 'is', null).limit(100);
    S.scheduledBad = !!r.error;
    if (!r.error) S.scheduled = (r.data || []).filter(function (b) { return b.schedule; });
    if (r.error || !S.on.notices || !S.scheduled.length) return;
    // The last run that worked, beside the last run.
    var ok = await S.db.from('silo_builds').select('id, last_ok_at, last_ok_added').in('id', S.scheduled.map(function (b) { return b.id; }));
    (ok.data || []).forEach(function (x) { S.scheduled.forEach(function (b) { if (b.id === x.id) { b.last_ok_at = x.last_ok_at; b.last_ok_added = x.last_ok_added; } }); });
  }
  async function loadAsked() {
    var r = await S.db.from('silo_chat_audit_log').select('question, created_at').eq('company_entity_id', S.company.id).eq('created_by', S.userId)
      .gte('created_at', new Date(Date.now() - 30 * 864e5).toISOString()).order('created_at', { ascending: false }).limit(300);
    S.asked = r.error ? [] : r.data || [];
  }

  function mailOffer(f, step) {
    var rec = step.record || {};
    return { key: 'finding|' + f.id + '|' + f.version + '|' + step.capability, cap: { capability: step.capability, noun: 'PO email' },
      rec: { type: rec.type, key: rec.id || rec.key, label: rec.label || rec.key }, entry: null };
  }
  function findingsView() {
    if (S.findingsUi && S.findingsUi.scope === choicesScope()) return S.findingsUi.ui;
    var work = recordWork(), je = null;
    var ui = window.SiloFindings.create({
      db: S.db, companyId: S.company.id, say: status, hrefOk: hrefOk, pageName: pageName,
      short: function (k) { return isArea(k) ? shortArea(k) : k.replace(/_/g, ' '); }, prefer: prefer, icon: function (k) { return RING() && RING().hasIcon(k) ? RING().iconFor(k) : ''; },
      draw: function (rows) { W = vizWidth(true); return (DRAW[shapeOf(rows[0])] || DRAW.table)(rows); },
      record: function (r) {
        var c = S.cards[r.type + '|' + r.key];
        return c && { name: c.name, image: typeof c.image_url === 'string' && IMG_OK.test(c.image_url) ? c.image_url : null };
      },
      reviewable: canReview, reviewWords: reviewWords,
      work: function () { return work; },
      openRecord: function (host, rec) { return work.openIn(host, rec); },
      review: function (host, rec, action, opts) { return work.openIn(host, rec, action, opts); },
      control: function () { var c = controlCenter(); if (c) c.open('mine'); },
      decline: decline,
      sheet: function (x) { return window.SiloBoardWork.reviewCard(document, x); },
      field: function (x) { return window.SiloBoardWork.changeRow(document, x); },
      mail: {
        queued: async function (rec) {
          var r = await S.db.from('po_vendor_emails').select('id').eq('company_entity_id', S.company.id).eq('po_header_id', rec.id).eq('status', 'queued').limit(1);
          if (r.error) throw new Error('The emails on this order could not be read, so none was written.');
          return !!(r.data && r.data.length);
        },
        prepare: async function (f, step, inputs) { var o = mailOffer(f, step); await prepare(o, inputs); return S.drafts[o.key]; },
        send: async function (f, step) {
          var o = mailOffer(f, step);
          await approve(o);
          var d = S.drafts[o.key];
          return Object.assign({}, d, { blocks: beaconReceiptBlocksRepeat(d.state) });
        },
      },
      journal: function () {
        if (window.SiloJE) return Promise.resolve(window.SiloJE);
        je = je || new Promise(function (ok, no) {
          var tag = document.createElement('script');
          tag.src = 'je-composer.js?v=inline';
          tag.onload = function () { ok(window.SiloJE); };
          tag.onerror = function () { je = null; no(new Error('The entry could not be opened. Try again.')); };
          document.head.appendChild(tag);
        });
        return je;
      },
      keepGoing: function () { setBg(true).then(reloadFindings); },
      reload: function () { void reloadFindings(); }, host: function () { return S.root; },
    });
    S.findingsUi = { scope: choicesScope(), ui: ui };
    return ui;
  }
  /** What they were on: this page's unfinished work, then the newest of their own. */
  async function loadPickups() {
    if (!S.preview || !window.SiloPickup || !S.userId || !S.company || !S.company.id) return;
    var co = S.company.id, turn = S.pickupTurn = (S.pickupTurn || 0) + 1, got = await window.SiloPickup.load(S.db, co, S.userId);
    // Only the last asked for: an older read may still hold what has since gone.
    if (S.pickupTurn !== turn || !S.company || S.company.id !== co) return;
    var changed = JSON.stringify(got) !== JSON.stringify(S.pickups || []);
    S.pickups = got;
    if (changed && beaconLanding()) render();
  }
  function pickUps() {
    if (!window.SiloPickup) return [];
    var open = [];
    unsavedBuilds().forEach(function (s) {
      var b = s.buildCtl.build;
      open.push({ key: 'build:' + s.key, of: b.id, kind: ((b.spec && b.spec.blocks) || []).some(function (x) { return x.type === 'grid'; }) ? 'tracker' : 'board', title: b.title || 'A new board', note: 'Not saved', open: function () { resumeBuild(s); } });
    });
    if (S.ask && (S.ask.phase === 'reading' || (S.ask.picturePending && !S.ask.shown) || S.ask.unseen)) open.push({ key: 'ask', of: S.askConversationId, kind: 'chat', title: clip(S.ask.q, 90), note: !S.ask.unseen ? 'SILO is working on this' : S.ask.phase === 'failed' ? 'Could not be answered' : 'Answered', open: function () { go('ask'); } });
    return window.SiloPickup.merge(open, S.chats, S.pickups).map(function (x) {
      if (!x.open) x.open = function () { if (x.kind === 'chat') void openChat(x.id); else if (x.build) openSavedBuild(x.id); else openBoard(x.id); };
      return x;
    });
  }
  function findingsPane(list, pending) {
    var ui = findingsView(), covers = S.found.state.covers || [];
    // Work this person left open, and what ran for them on its own clock.
    var day = Date.now() - 864e5, ran = [], failed = [];
    (S.scheduled || []).forEach(function (b) {
      // Its own notice above already says it.
      if (S.items && S.items.telling(b.id)) return;
      var open = function () { openSavedBuild(b.id); };
      if (window.SiloBuilds.runTrouble(b)) failed.push({ key: 'run:' + b.id, icon: '_run', area: 'Scheduled', headline: b.title + ' did not run', label: '', first: true, open: open });
      else if (b.last_run_outcome === 'ok' && Number(b.last_run_added) > 0 && new Date(b.last_run_at) > day) ran.push({ key: b.id, title: b.title + ': ' + b.last_run_added + ' new', at: b.last_run_at, open: open });
    });
    var left = ranked().length - live().length, broke = S.checks.filter(function (c) { var e = S.entries[c.check_key]; return e && (e.failed || e.broken); }).length;
    var next = { ready: readyWork().map(function (w) { return { key: w.id, title: w.headline, note: (S.bgSources[w.source_key] || {}).label || 'Change', open: function () { go('prep', w.id); } }; }),
      notes: [left ? leftWords(left) : '', broke ? brokeWords(broke) : ''].filter(Boolean), state: S.found.state, prefs: S.found.desk, resume: pickUps(), ran: ran, suggest: suggestions().slice(0, 3), list: S.found.list, failed: S.found.failed, pending: pending > 0,
      cards: S.found.list.map(function (f) { return recordsOf(f).map(function (r) { return !!S.cards[r.type + '|' + r.key]; }); }),
      rest: list.filter(function (e) { return covers.indexOf(e.check.check_key) < 0 && !areaClosed(areaOf(e)); }).map(function (e) {
        var area = areaOf(e);
        return { key: e.check.check_key, icon: area, area: area === '_other' ? e.check.title : areaLabel(area), headline: beaconStoryHeadline(e) || e.check.title, label: e.rows[0].stake_label || '', open: function () { go('story', e.check.check_key); } };
      }).concat(failed) };
    var is = JSON.stringify(next);
    if (S.findingsUi.drawn !== is) { S.findingsUi.drawn = is; ui.update(next); }
    if (!S.findingsUi.pane) {
      var pane = S.findingsUi.pane = el('section', 'tc-beacon-landing sf-home');
      pane.setAttribute('aria-labelledby', 'tc-beacon-attention');
      pane.appendChild(ui.el);
    }
    return S.findingsUi.pane;
  }

  /** Setup still to finish leads the home, whichever home it is. */
  function withSetup(pane) {
    if (S.items && !(S.items.home.parentNode === pane && !S.setup)) pane.prepend(S.items.home);
    if (S.setup && pane.firstChild !== S.setup.row) pane.prepend(S.setup.row);
    return pane;
  }
  function focusBeaconLanding(list, pending, broke, total) {
    if (findingsOn()) { controlCenter(); return withSetup(findingsPane(list, pending)); }
    var pane = withSetup(el('section', 'tc-beacon-landing'));
    pane.setAttribute('aria-labelledby', 'tc-beacon-attention');
    var title = el('h2', null, 'Needs your attention');
    title.id = 'tc-beacon-attention';
    title.tabIndex = -1;
    pane.appendChild(title);
    if (!list.length) {
      pane.appendChild(el('p', 'tc-muted', pending ? 'Checking what needs you…'
        : broke && broke === total ? 'SILO couldn’t read these checks.'
        : 'Nothing needs your attention right now.'));
    } else {
      var queue = el('ul', 'tc-beacon-queue');
      var extra = el('ul', 'tc-beacon-queue');
      list.forEach(function (entry, i) {
        var item = el('li');
        var area = areaOf(entry);
        var row = el('button', 'tc-beacon-queue-row');
        row.dataset.beaconQueueCheck = entry.check.check_key;
        row.type = 'button';
        row.appendChild(el('span', 'tc-beacon-queue-area', area === '_other' ? entry.check.title : areaLabel(area)));
        row.appendChild(el('span', 'tc-beacon-queue-title', beaconStoryHeadline(entry) || entry.check.title));
        var arrow = el('span', 'tc-beacon-queue-arrow', '→');
        arrow.setAttribute('aria-hidden', 'true');
        row.appendChild(arrow);
        row.addEventListener('click', function () { go('story', entry.check.check_key); });
        item.appendChild(row);
        (i < 5 ? queue : extra).appendChild(item);
      });
      pane.appendChild(queue);
      if (extra.childElementCount) {
        var more = el('details', 'tc-beacon-queue-more');
        more.open = !!S.beaconQueueExpanded;
        more.appendChild(el('summary', null, '+' + extra.childElementCount + ' more'));
        more.appendChild(extra);
        more.addEventListener('toggle', function () { S.beaconQueueExpanded = more.open; });
        pane.appendChild(more);
      }
    }
    var mine = window.SiloPickup && window.SiloPickup.section(pickUps());
    if (mine) pane.appendChild(mine);
    return pane;
  }

  function render() {
    if (!S.root) return;
    var stage = S.root.querySelector('[data-stage]');
    var head = stage.querySelector('[data-head]');
    var all = S.checks.map(function (c) { return S.entries[c.check_key]; }).filter(Boolean);
    var pending = all.filter(function (e) { return e.pending; }).length;
    var broke = all.filter(function (e) { return e.failed || e.broken; }).length;
    renderClock();
    if (S.preview) phoneHome();
    renderBreaks();
    renderBlindToggle();
    renderBgToggle();
    renderWorkingBadge();
    if (S.control) S.control.refresh();
    renderMapWatchNote();
    renderDone();
    var boardOn = S.mode === 'board' && !!S.board;
    S.root.classList.toggle('tc-board-on', boardOn);
    // Today's own watching line belongs to Today, not under work being done.
    S.root.classList.toggle('tc-at-work', !!S.preview && /^(ask|setup|private-build|silo-build|native-work|review)$/.test(S.mode));
    if (S.preview && S.addressed !== (boardOn ? S.board : null)) { S.addressed = boardOn ? S.board : null; boardAddress(boardOn && S.board.id, boardOn && S.board.params); }
    var list = live();
    if (S.mode === 'gap' && !S.handoffs[S.gap]) S.mode = 'story';
    if (S.mode === 'prep' && !prepById(S.prepSel)) S.mode = 'story';
    if (S.mode === 'area' && !isArea(S.focus)) S.mode = 'story';
    if (RING()) RING().draw(ringModel());
    if (S.preview) {
      var busy = !!(S.ask && S.ask.phase === 'reading');
      var mark = S.root.querySelector('[data-canvas-map] .tc-mini-ring');
      if (mark) {
        mark.classList.toggle('tc-mini-ring--busy', busy);
        if (S.logo && !mark.querySelector('img')) {
          var logo = el('img');
          logo.alt = '';
          logo.referrerPolicy = 'no-referrer';
          logo.src = S.logo;
          mark.textContent = '';
          mark.appendChild(logo);
          logo.addEventListener('error', function () { mark.textContent = 'S'; }, { once: true });
        }
      }
      var cmdMark = S.root.querySelector('.tc-cmd .tc-mini-ring');
      if (cmdMark) cmdMark.classList.toggle('tc-mini-ring--busy', busy);
    }
    // An open story used to need the whole redraw skipped while its own check
    // re-read, because the check left the list until it answered again. It no
    // longer leaves it -- a check keeps its last answer while pending -- so
    // there is nothing to hold back and the page redraws normally.
    // Never move an active editor out of the DOM during background reads.
    var edited = head.querySelector('[data-canvas-build]:focus-within, [data-report-rename]:focus-within, [data-canvas-review]:focus-within, [data-native-work]:focus-within, [data-story-record]:focus-within, [data-my-items]:focus-within');
    if (edited && ((S.mode === 'ask' && S.ask?.editorRoot && edited.contains(S.ask.editorRoot))
        || (S.mode === 'private-build' && S.privateBuild?.editorRoot && edited.contains(S.privateBuild.editorRoot))
        || (S.mode === 'silo-build' && S.siloBuild?.editorRoot && edited.contains(S.siloBuild.editorRoot))
        || (S.mode === 'kept' && edited.dataset.reportRename === S.keptSel)
        || (S.mode === 'review' && S.review?.root && edited.contains(S.review.root))
        || (S.mode === 'story' && edited === S.storyWork?.host)
        || (S.mode === 'items' && edited === S.items?.page)
        || (S.mode === 'native-work' && edited.contains(S.nativeWork?.root)))) return;

    if (S.preview && S.mode === 'story' && S.cur && !pending &&
        !list.some(function (entry) { return entry.check.check_key === S.cur; })) {
      S.cur = null;
      S.drill = null;
    }
    paintAbout();
    drawBeside();
    // A board is drawn by its own page's code beside this one's.
    works().forEach(function (w) { w.repaint(); });
    if (boardOn) {
      S.root.classList.remove('tc-beacon-at-home');
      var bar = S.root.querySelector('.tc-bottom');
      if (bar.previousElementSibling !== stage) stage.after(bar);
      return;
    }
    var landing = beaconLanding();
    if (S.preview) {
      var bottom = S.root.querySelector('.tc-bottom');
      S.root.classList.toggle('tc-beacon-at-home', landing);
      greet(landing);
      if (landing && bottom && bottom.nextElementSibling !== stage) S.root.insertBefore(bottom, stage);
      if (!landing && bottom && S.root.lastElementChild !== bottom && bottom.nextElementSibling === stage) stage.after(bottom);
    }
    var id, node;
    if (landing) { id = 'beacon-home'; node = focusBeaconLanding(list, pending, broke, all.length); }
    else if (S.mode === 'gap') { id = 'gap:' + S.gap; node = focusGap(S.gap); }
    else if (S.mode === 'items' && S.items) { id = 'items'; node = focusItems(); }
    else if (S.mode === 'setup' && S.setup) { id = 'setup'; node = S.setup.host; }
    else if (S.mode === 'ask' && S.ask) { id = 'ask:' + S.ask.at + ':' + S.ask.phase; node = focusAsk(S.ask); }
    else if (S.mode === 'kept') { id = 'kept:' + S.keptSel; node = focusKept(S.keptSel); }
    else if (S.mode === 'private-build' && S.privateBuild) { id = 'build:' + S.privateBuild.key; node = focusPrivateBuild(); }
    else if (S.mode === 'silo-build' && S.siloBuild) { id = 'silo-build:' + S.siloBuild.key; node = focusSiloBuild(); }
    else if (S.mode === 'native-work' && S.nativeWork) { id = 'native:' + S.nativeWork.key; node = focusNativeWork(); }
    else if (S.mode === 'review' && S.review) { id = 'review:' + S.review.artifact.id; node = focusReview(); }
    else if (S.mode === 'prep') { id = 'prep:' + S.prepSel; node = focusPrep(prepById(S.prepSel)); }
    else if (S.mode === 'area') { id = 'area:' + S.focus; node = focusArea(S.focus); }
    else if (list.length) {
      var e = current();
      if (S.cur && e.check.check_key !== S.cur && !pending) S.cur = null;   // left, or gone quiet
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
      var nx = !pending && prepNext();
      if (nx) node.appendChild(nx);
      var tr = trouble();
      if (!pending && tr.length) {
        var row = el('div', 'tc-row');
        row.appendChild(primary('See the ' + (tr[0].s.state === 'break' ? 'break' : 'weak hand-off'), function () { go('gap', tr[0].key); }));
        node.appendChild(row);
      }
    }
    // The split between the ring and the work moves with what is shown: a
    // story's evidence takes room from the ring, a hand-off gives it back.
    stage.setAttribute('data-weight', /^(gap|empty)/.test(id) ? 'map' : /^area:/.test(id) ? 'even' : 'work');
    var choiceSlot = S.preview && S.actionChoices;
    var oldFocus = document.activeElement;
    var wasInChoices = oldFocus?.closest('[data-beacon-action-choices]');
    var priorFocusKey = wasInChoices && oldFocus.getAttribute('data-action-choice-focus');
    var actionChoices = choiceSlot && addActionChoices(node);
    var priorId = head.getAttribute('data-id') || '';
    var queueFocus = landing && (S.beaconReturnCheck || oldFocus?.dataset.beaconQueueCheck);
    var moreFocus = landing && oldFocus?.matches('.tc-beacon-queue-more > summary');
    var attentionHeadingFocus = landing && oldFocus?.id === 'tc-beacon-attention';
    var askKey = S.preview && S.mode === 'ask' && S.ask ? 'ask:' + S.ask.at + ':' : '';
    var sameAsk = askKey && priorId.indexOf(askKey) === 0;
    var keepScroll = head.firstChild && (priorId === id || sameAsk) ? head.scrollTop : 0;
    if (S.lastId !== id) node.classList.add('tc-swap');
    S.lastId = id;
    head.setAttribute('data-id', id);
    // A home that is already here stays where it is, with whatever is open in it.
    if (head.firstChild !== node || head.childNodes.length !== 1) {
      head.textContent = '';
      head.appendChild(node);
    }
    fitRows(head);
    fitViz(head);
    if (keepScroll) head.scrollTop = keepScroll;
    // Restore the old viewport first, then let native focus reveal the moved row.
    if (queueFocus || moreFocus || attentionHeadingFocus) {
      S.beaconReturnCheck = null;
      var moreButton = node.querySelector('.tc-beacon-queue-more > summary');
      var queueRow = Array.from(node.querySelectorAll('[data-beacon-queue-check]')).find(function (row) {
        return row.dataset.beaconQueueCheck === queueFocus && !row.closest('details:not([open])');
      });
      var attentionHeading = node.querySelector('#tc-beacon-attention');
      (queueRow || (!attentionHeadingFocus && moreButton) || attentionHeading)?.focus();
    }
    if (actionChoices && (choiceSlot.reveal || wasInChoices)) {
      window.SiloBeaconAvailableActions.restoreFocus(actionChoices, priorFocusKey, choiceSlot.reveal);
      choiceSlot.reveal = false;
    }
    if (askKey && !sameAsk) {
      var newest = node.querySelector('[data-current-question]');
      if (newest) window.requestAnimationFrame(function () {
        var current = head.querySelector('[data-current-question]');
        if (current && (head.getAttribute('data-id') || '').indexOf(askKey) === 0) {
          current.scrollIntoView({ block: 'start', inline: 'nearest' });
        }
      });
    }
    var foot = stage.querySelector('[data-rest]');
    foot.textContent = '';
    var since = !(landing && findingsOn()) && sinceChips();
    if (since) foot.appendChild(since);
    // Prepared work belongs to Today's own stories, never under an answer,
    // a build or a review, where it reads as part of what was asked.
    var pc = /^(beacon-home|story:|area:)/.test(id) && prepChips();
    if (pc) foot.appendChild(pc);
    var left = ranked().length - list.length;
    if (left) foot.appendChild(el('div', 'tc-quiet bcn-mono', leftWords(left)));
    if (broke && broke < all.length) foot.appendChild(el('div', 'tc-quiet bcn-mono', brokeWords(broke)));
  }

  /* Since you were here: what fired, moved or went quiet before this visit,
   * up to three. A press brings it to the centre. */
  function sinceChips() {
    if (!S.since || !S.since.length) return null;
    var row = el('div', 'tc-since tc-chips');
    row.setAttribute('data-since', '');
    S.since.forEach(function (x) {
      var c = S.checks.filter(function (k) { return k.check_key === x.key; })[0];
      if (!c) return;
      var area = isArea(c.area_key) ? c.area_key : null;
      var mark = x.kind === 'new' ? '↑ ' : x.kind === 'moved' ? '● ' : '✓ ';
      var word = x.kind === 'new' ? ' fired' : x.kind === 'moved' ? ' moved' : ' went quiet';
      var b = el('button', 'tc-chip bcn-mono tc-since-' + x.kind, mark + (area ? areaLabel(area) : c.title) + word);
      b.type = 'button';
      b.setAttribute('data-since-key', x.key);
      b.addEventListener('click', function () {
        var on = live().some(function (e) { return e.check.check_key === x.key; });
        if (x.kind !== 'gone' && on) go('story', x.key);
        else if (area) pressArea(area);
      });
      row.appendChild(b);
    });
    return row.children.length ? row : null;
  }

  /* Every press lands here: the centre changes and the ring turns to it. A
   * press is a move, and a board still being found gives way to it; an answer
   * that simply arrives is not one. */
  function go(mode, key, arrived) {
    var left = S.mode !== mode && (S.mode === 'silo-build' ? S.siloBuild : S.mode === 'ask' ? S.ask : null);
    // A change asked for carries what is not saved with it.
    var carried = mode === 'ask' && S.ask && S.ask.buildRevision;
    if (left && left.buildCtl && left.buildCtl.saving) void left.buildCtl.settle();
    if (left && !carried && left.buildCtl && left.buildCtl.unsaved && unsavedBuilds().indexOf(left) >= 0) status('“' + clip(buildOf(left).title, 60) + '” is not saved. Its changes are in Boards while this page is open.', 'warn', 8000);
    if (!arrived) S.moves += 1;
    S.actionChoices = null;
    if (S.drill && !(mode === 'story' && key === S.drill.check)) S.drill = null;
    var wasAsk = S.mode === 'ask', wasHome = beaconLanding();
    S.mode = mode;
    if (mode !== 'items' && S.items) { S.items.leave(); if (S.itemWork) S.itemWork.destroy(); S.itemWork = null; }
    if (!arrived && S.cameBy && S.cameBy !== mode) leaveAddress();
    if (mode === 'ask' && S.ask) S.ask.unseen = false;
    if (S.preview && ((wasAsk && mode !== 'ask') || (!wasAsk && mode === 'ask' && S.ask && S.ask.phase === 'done'))) saveBeaconThread();
    if (S.storyWork && !(mode === 'story' && key === S.storyWork.check)) closeStoryRecord();
    if (mode === 'story') S.cur = key || null;
    if (mode === 'area') S.focus = key;
    if (mode === 'gap') S.gap = key;
    if (mode === 'kept') S.keptSel = key;
    if (mode === 'prep') S.prepSel = key;
    // Back home: what they just worked on is what they left off.
    if (!wasHome && beaconLanding()) void loadPickups().catch(function () {});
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
  /* ------------------------------------------------- asked, answered here
   * A typed question is answered by Ask SILO's own engine (today-ask.js) and
   * drawn HERE: its sentence, its picture re-read as the reader, and what can
   * be done with it. Nothing opens another page (Blake 2026-12-15: "not about
   * linking to it, it's about bringing generative and actions and data to
   * this page"). An action is offered only when the engine drafted a card a
   * connected tool or SILO itself can carry out; otherwise the answer can be
   * kept, sent every Monday, pinned to Reports or sent to someone (Blake:
   * "if can't post to meta in user toolings don't offer something"). */
  var ASK = function () { return window.SiloTodayAsk || null; };
  var READ = function () { return window.SiloTodayRead || null; };
  var ASK_ANYTHING = 'Ask SILO or tell it what to do';
  var ASK_TURNS = 6; // Model context only; this limit does not control what is visible.
  var BEACON_HISTORY_MESSAGES = 48; // 24 completed exchanges in this tab.
  var BEACON_PROMPT_MAX = 900;
  var BEACON_REPLY_MAX = 4000;
  var formattedPriorAnswers = new WeakMap();
  var BEACON_ACTION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

  function beaconStoredHistory(history) {
    return history.slice(-BEACON_HISTORY_MESSAGES).filter(function (m) {
      return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string';
    }).map(function (m) {
      var clean = { role: m.role, content: m.content.slice(0, m.role === 'user' ? BEACON_PROMPT_MAX : BEACON_REPLY_MAX) };
      if (m.private === true) clean.private = true;
      if (m.role === 'assistant' && BEACON_ACTION_ID.test(m.action_id || '')) {
        clean.action_id = m.action_id;
        if (typeof m.proposal === 'string') clean.proposal = m.proposal.slice(0, BEACON_REPLY_MAX);
      }
      var app = m.role === 'assistant' ? m.sign_in : null;
      if (app && typeof app.connection_id === 'string' && typeof app.label === 'string') {
        clean.sign_in = { connection_id: app.connection_id, label: app.label, only: app.only === true, answered: app.answered === true, stay: app.stay === true, pressed: Number(app.pressed) || 0 };
      }
      return clean;
    });
  }

  // Same-tab continuity in Beacon only. Never store runnable actions, raw
  // records or attachments here, and never share this history across identities.
  function beaconThreadKey() {
    return S.preview && S.userId && S.company && S.company.id
      ? 'silo_beacon_thread_v1:' + S.userId + ':' + S.company.id : null;
  }
  function loadBeaconThread() {
    var key = beaconThreadKey();
    if (!key) return;
    try {
      var saved = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (saved && saved.user === S.userId && saved.company === S.company.id
        && typeof saved.id === 'string' && Array.isArray(saved.history)) {
        S.askConversationId = saved.id;
        S.askLog = beaconStoredHistory(saved.history);
        // Restore only the last answer's text; a reload never rebuilds approval
        // cards, reads their raw evidence again, or replays an earlier tool.
        var last = S.askLog.slice(-2);
        if (saved.showAnswer === true && last.length === 2 && last[0].role === 'user' && last[1].role === 'assistant') {
          S.ask = { q: last[0].content, phase: 'done', res: { answer: last[1].content, queries: [], signIn: last[1].sign_in || null },
            previous: S.askLog.slice(0, -2), at: Date.now(), lit: [], saved: {}, acts: {}, restored: true, replyTurn: last[1] };
          S.mode = 'ask';
        }
      }
    } catch (e) { /* storage can be unavailable */ }
    if (!S.askConversationId && ASK()) S.askConversationId = ASK().newConversationId();
  }
  // ── Chats: a person's own conversations, found again after a reload, in
  // another tab or on another device (beacon_chats, 20261221040000). A chat
  // keeps each question and its answer's request id; the answer is read back
  // from silo_chat_responses, which only its author can read.
  var CHAT_TURNS = 60, CHATS_SHOWN = 30, CHAT_RESTORE = 12;
  var CHAT_COLS = 'id,title,turns,updated_at';
  function chatOf(id) { return (S.chats || []).filter(function (c) { return c.id === id; })[0] || null; }
  function chatTitle(q) { var t = String(q || '').replace(/\s+/g, ' ').trim(); return (t.length > 80 ? t.slice(0, 79) + '…' : t) || 'Chat'; }
  async function loadChats() {
    if (!S.preview || !S.db || !S.userId || !S.company || !S.company.id) return;
    var co = S.company.id;
    var r = await S.db.from('beacon_chats').select(CHAT_COLS).eq('company_entity_id', co).eq('created_by', S.userId)
      .is('archived_at', null).order('updated_at', { ascending: false }).limit(CHATS_SHOWN);
    if (r.error || !S.company || S.company.id !== co) return;
    S.chats = r.data || [];
    renderChats();
  }
  async function recordChatTurn(q, requestId, alone, own) {
    if (!S.preview || !S.db || !S.userId || !S.company || !S.company.id || !S.askConversationId || !requestId) return;
    var id = S.askConversationId, co = S.company.id;
    var turn = { q: String(q || '').slice(0, 600), request_id: String(requestId), at: new Date().toISOString() };
    // A question held for a sign-in that means the same asked on its own.
    if (alone && String(q || '').length <= 600) turn.alone = true;
    if (own) turn.private = true;
    var have = chatOf(id), r;
    if (!have) {
      r = await S.db.from('beacon_chats').insert({ id: id, company_entity_id: co, title: chatTitle(q), turns: [turn] }).select(CHAT_COLS).single();
      // Saved from another tab already: add to it instead.
      if (r.error && /duplicate|23505/i.test(String(r.error.code || '') + ' ' + String(r.error.message || ''))) {
        var cur = await S.db.from('beacon_chats').select(CHAT_COLS).eq('id', id).maybeSingle();
        have = cur.data || null;
      }
    }
    // Compare-and-set on updated_at: a turn written meanwhile from another
    // tab or device is read back and kept, never overwritten.
    for (var tries = 0; have && tries < 3; tries++) {
      var prior = Array.isArray(have.turns) ? have.turns : [];
      if (prior.some(function (t) { return t && t.request_id === turn.request_id; })) { r = { data: have, error: null }; break; }
      var turns = prior.concat([turn]).slice(-CHAT_TURNS);
      r = await S.db.from('beacon_chats').update({ turns: turns }).eq('id', id).eq('updated_at', have.updated_at)
        .select(CHAT_COLS).maybeSingle();
      if (r.error || r.data) break;
      var fresh = await S.db.from('beacon_chats').select(CHAT_COLS).eq('id', id).maybeSingle();
      have = fresh.data || null;
    }
    if (!r || r.error || !r.data || !S.company || S.company.id !== co) return;
    S.chats = [r.data].concat((S.chats || []).filter(function (c) { return c.id !== id; })).slice(0, CHATS_SHOWN);
    renderChats();
  }
  function newChat() {
    unsavedBuilds();
    S.askConversationId = ASK() ? ASK().newConversationId() : null;
    S.askLog = [];
    S.ask = S.side = null;
    S.chatsOpen = false;
    saveBeaconThread();
    go('story', null);
    renderChats();
    var inp = S.root && S.root.querySelector('.tc-cmd input');
    if (inp) inp.focus({ preventScroll: true });
  }
  /* A past chat, whole: every question and answer, and the last answer drawn
   * as it was (its board, its pick list, its review), from what was stored. An
   * approval that was offered is never offered again from history. */
  async function openChat(id) {
    var chat = chatOf(id);
    if (!chat || !S.db || !ASK()) return;
    var turns = (Array.isArray(chat.turns) ? chat.turns : []).filter(function (t) {
      return t && typeof t.q === 'string' && typeof t.request_id === 'string';
    }).slice(-CHAT_RESTORE);
    if (!turns.length) return;
    S.chatOpening = id;
    S.chatsOpen = false;
    var latest = isLatest(), press = S.chatPress = {};
    // Pressed twice, only the later press may say it is no longer opening.
    var given = function () {
      if (S.chatOpening === id && latest()) return false;
      if (S.chatPress === press) { S.chatOpening = null; renderChats(); }
      return true;
    };
    renderChats();
    var r = await S.db.from('silo_chat_responses').select('request_id,http_status,response')
      .in('request_id', turns.map(function (t) { return t.request_id; }));
    if (given()) return;
    var by = {};
    (r.data || []).forEach(function (x) { by[x.request_id] = x; });
    var gone = 'This answer is no longer stored. Ask again to read it fresh.';
    var log = [], last = turns[turns.length - 1], res = null;
    turns.forEach(function (t, i) {
      var row = by[t.request_id];
      var got = row ? ASK().normalise(row.http_status, row.response) : null;
      if (i === turns.length - 1) { res = got; return; }
      var own = t.private === true ? { private: true } : {};
      log.push({ role: 'user', content: t.q, ...own }, { role: 'assistant', content: String(got && got.ok ? got.answer : gone).slice(0, BEACON_REPLY_MAX), ...own });
    });
    if (!res || !res.ok) res = { ok: true, answer: gone, queries: [], good: [], actions: [], reports: [], sources: [] };
    // Nothing runnable comes back from history: no approval, no review, no draft.
    res.actions = [];
    res.canvasNativeSkill = null;
    res.trackerDraft = null;
    res.requestId = last.request_id;
    if (res.signIn) await stillNeeded(res);
    if (given()) return;
    unsavedBuilds();
    S.chatOpening = null;
    S.askConversationId = id;
    S.askLog = log;
    var a = { q: last.q, phase: 'reading', res: null, rows: null, rowsError: null, plan: null, lit: [], at: Date.now(),
      saved: {}, drill: null, acts: {}, previous: log.slice(), fromChat: true, alone: last.alone === true, private: last.private === true };
    S.ask = a;
    go('ask', null);
    await answered(a, res, last.q);
    renderChats();
  }
  /* A kept answer asks for a sign-in only while the app still needs one. */
  async function stillNeeded(res) {
    var app = res.signIn;
    var r = await S.db.from('silo_mcp_connections_v').select('id, needs_reauth, has_token').eq('id', app.connection_id).maybeSingle();
    if (r.error || !r.data || r.data.needs_reauth !== false || r.data.has_token === false) return;
    res.signIn = null;
    if (!app.answered) res.answer = app.label + ' no longer needs you to sign in.';
  }
  function renderChats() {
    var host = S.root && S.root.querySelector('[data-chats]');
    if (!host) return;
    S.root.classList.toggle('tc-chats-open', !!S.chatsOpen);
    var tog = S.root.querySelector('[data-chats-toggle]');
    if (tog) {
      tog.setAttribute('aria-expanded', S.chatsOpen ? 'true' : 'false');
      tog.classList.toggle('tc-chats-toggle--open', !!S.chatsOpen);
    }
    var list = host.querySelector('[data-chat-list]');
    list.textContent = '';
    var chats = S.chats || [];
    var day = function (iso) {
      var d = new Date(iso), now = new Date();
      if (isNaN(d)) return 'Today';
      var y = new Date(now); y.setDate(now.getDate() - 1);
      return d.toDateString() === now.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : 'Earlier';
    };
    var group = null;
    chats.forEach(function (c) {
      var g = day(c.updated_at);
      if (g !== group) { group = g; list.appendChild(el('div', 'tc-chats-group', g)); }
      var b = el('button', 'tc-chat');
      b.type = 'button';
      b.setAttribute('data-chat', c.id);
      if (c.id === S.askConversationId && S.mode === 'ask') b.setAttribute('aria-current', 'true');
      b.appendChild(el('span', 'tc-chat-title', c.title));
      var n = Array.isArray(c.turns) ? c.turns.length : 0;
      var when = new Date(c.updated_at);
      b.appendChild(el('small', null, (S.chatOpening === c.id ? 'Opening…' : n + (n === 1 ? ' question' : ' questions'))
        + (isNaN(when) ? '' : ' · ' + when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))));
      b.addEventListener('click', function () { void openChat(c.id); });
      list.appendChild(b);
    });
    if (!chats.length) list.appendChild(el('p', 'tc-chats-none', 'No chats yet'));
  }
  function saveBeaconThread() {
    var key = beaconThreadKey();
    if (!key || !S.askConversationId) return;
    try { sessionStorage.setItem(key, JSON.stringify({
      user: S.userId, company: S.company.id, id: S.askConversationId, history: beaconStoredHistory(S.askLog),
      showAnswer: S.mode === 'ask'
    })); } catch (e) { /* The current page still has its thread. */ }
  }


  function tablesIn(sql) {
    var out = [], re = /\b(?:from|join)\s+(?:public\.)?"?([a-z_][a-z0-9_]*)"?/gi, m;
    while ((m = re.exec(String(sql || '')))) if (out.indexOf(m[1].toLowerCase()) < 0) out.push(m[1].toLowerCase());
    return out;
  }
  /* The areas an answer read, from the tables its statements named. */
  function areasRead(queries) {
    var out = [];
    (queries || []).forEach(function (q) {
      tablesIn(q).forEach(function (t) {
        var src = S.sources && S.sources[t];
        if (src && isArea(src.area_key) && out.indexOf(src.area_key) < 0) out.push(src.area_key);
      });
    });
    return out;
  }
  async function runAny(query) {
    var r = await readOnly(query);
    if (r.error) throw new Error(r.error.message || 'Query failed');
    if (!Array.isArray(r.data)) throw new Error('Unexpected response');
    return r.data;
  }

  function attachArtifact(host, state, artifact, onClose) {
    function showSchedule() {
      var saved = state.saved.tracker || (artifact.id ? artifact : null);
      if (!saved || !window.SiloBeaconReviews || !state.editorRoot || window.SiloBeaconTrackers.kindOf(saved) === 'what_if') return;
      var actions = state.editorRoot.querySelector('.tc-tracker-actions');
      if (!actions || actions.querySelector('[data-build-schedule]')) return;
      var trigger = ghost('Schedule review', function () {
        var from = S.mode;
        var current = state.saved.tracker || saved;
        openReview(current, function () { go(from, null); });
      });
      trigger.setAttribute('data-build-schedule', '');
      actions.appendChild(trigger);
    }
    if (state.editorRoot) {
      host.appendChild(state.editorRoot);
      showSchedule();
      S.activeArtifact = state;
      return;
    }
    state.artifact = artifact;
    if (!state.key) state.key = window.crypto.randomUUID();
    var current = state.saved.tracker || artifact;
    if (!state.artifactDraftId && !current.id) state.artifactDraftId = window.crypto.randomUUID();
    state.editorRoot = window.SiloBeaconTrackers.mount(host, S.db, S.company.id, S.userId, current, function (saved) {
      state.saved.tracker = saved;
      showSchedule();
    }, {
      rowRef: state.saved.tracker || (state.artifactRevision && state.artifactRevision.rowRef),
      unsavedRevision: !state.saved.tracker && !!state.artifactRevision,
      draftId: state.artifactDraftId,
      onRevise: reviseArtifact,
      onClose: onClose
    });
    if (state.editorRoot) S.activeArtifact = state;
    showSchedule();
  }
  function openReview(artifact, onBack) {
    if (!artifact?.id || !window.SiloBeaconReviews) return;
    S.review = { artifact: artifact, onBack: onBack || function () { go('story', null); } };
    go('review', null);
  }
  function focusReview() {
    var box = el('div', 'tc-focus-ask');
    box.setAttribute('data-canvas-review', '');
    if (S.review.root) box.appendChild(S.review.root);
    else S.review.root = window.SiloBeaconReviews.mount(box, S.db, S.company.id, S.review.artifact, S.review.onBack);
    return box;
  }
  /* ------------------------------------------------------- SILO builds */
  // One thing, a build (silo-builds.mjs): what an answer made, what the
  // person saved, and what they open from Workflows. The page keeps the
  // build's mounted root so a redraw never loses an edit in progress.
  /** What a build set to "no money actions" keeps from every record opened in it. */
  function refusedIn(state) { return function (a) { return state.buildCtl ? state.buildCtl.refuses(a) : (buildOf(state).spec || {}).money === 'off'; }; }
  function buildOptions(state) {
    var pick = pickable(function () { return placeOf(state); }, null);
    return { db: S.db, companyId: S.company && S.company.id, userId: S.userId, functionsUrl: S.functionsUrl, anonKey: S.anonKey,
      readOnly: runAny, setStatus: status, look: canvasLook(),
      revise: function (text, context, mode, base, changed) { ask(text, { build: { context: context, mode: mode, base: base, changed: changed, from: state } }); },
      openReview: openBuildReview, arrange: function () { return !!S.mayArrange; }, briefs: function () { return !!S.mayBrief; },
      openBuild: function (model) { openSiloBuild(model); },
      ask: function (t) { submitCanvasQuestion(t); },
      rowWork: function (node, board) { state.work = rowWork(node, board, refusedIn(state)); return pickable(function () { return placeOf(state); }, state.work.table).table; },
      // A record left open may hold what is no longer allowed here.
      onMoney: function (known) { if (state.work) { if (known) state.work.untry(); else state.work.close(false); } },
      onPoint: pick.point, onGrid: pick.grid,
      records: function () { return buildRecords(state); },
      noticeLine: function (b) { return S.items && S.items.noticeLine(b); }, freshRows: function (id) { return S.items && S.items.freshRows(id); },
      // A change SILO made to a saved build is not saved until the person saves it.
      changed: !!(state.buildRevision && (!state.buildMissed || state.buildRevision.changed)),
      // Instructions whose change did not come back stay written.
      lines: state.buildMissed && state.buildRevision && state.buildRevision.context ? state.buildRevision.context.edited : null,
      // What the change was made to: Discard goes back to it, with what was not saved in it.
      base: state.buildRevision && !state.buildMissed && state.buildRevision.mode !== 'fork' ? state.buildRevision.base : null,
      baseDirty: !!(state.buildRevision && (state.fromChat ? state.buildRevision.from : state.buildRevision.changed)),
      onSaved: function (b) {
        state.build = b;
        if (S.siloBuild && S.siloBuild !== state && buildOf(S.siloBuild).id === b.id && !S.siloBuild.buildCtl.dirty && !S.siloBuild.buildCtl.placing) S.siloBuild = null;
        // Saved after they went home: it is what they left off now.
        if (beaconLanding()) { render(); void loadPickups().catch(function () {}); }
      }, onDeleted: buildGone, heldBuild: function (id) { return unsavedBuilds().some(function (s) { return s !== state && buildOf(s).id === id; }); } };
  }
  /** The bills and POs a build's emails are about, each opened as it is now. */
  function buildRecords(state) {
    if (!S.on.links || !window.SiloRecordLinks) return null;
    var work = null, close = function () { if (work) work.destroy(); work = null; };
    return window.SiloRecordLinks.create({ db: S.db, companyId: S.company.id, close: close,
      record: function (host, rec, changed) { close(); work = recordWork(refusedIn(state)); return work.openIn(host, rec, null, { done: changed }); },
      steps: S.on.invoices && window.SiloBillSteps ? window.SiloBillSteps.create({ db: S.db, companyId: S.company.id, userId: S.userId }) : null,
      // Adding a bill files a payment request: not where a build has no money actions.
      adds: function () { return !refusedIn(state)('file_invoice_as_payment_request'); } });
  }
  function buildOf(s) { return (s && ((s.buildCtl && s.buildCtl.build) || s.build)) || {}; }
  /** A build that was deleted leaves the page too: open, held or scheduled. */
  function buildGone(id) {
    var isIt = function (s) { return buildOf(s).id === id; };
    S.scheduled = (S.scheduled || []).filter(function (b) { return b.id !== id; });
    S.unsavedBuilds = (S.unsavedBuilds || []).filter(function (s) { return !isIt(s); });
    var open = (S.mode === 'silo-build' && isIt(S.siloBuild)) || (S.mode === 'ask' && isIt(S.ask));
    if (isIt(S.siloBuild)) S.siloBuild = null;
    if (isIt(S.ask)) S.ask = null;
    S.pickupTurn = (S.pickupTurn || 0) + 1;
    S.pickups = (S.pickups || []).filter(function (x) { return x.id !== id; });
    if (open) go('story', null);
    else if (beaconLanding()) { render(); void loadPickups().catch(function () {}); }
  }
  function mountBuild(holder, state) {
    if (!state.buildCtl) state.buildCtl = window.SiloBuilds.mount(holder, state.build, buildOptions(state));
    else if (state.buildCtl.root.parentNode !== holder) holder.appendChild(state.buildCtl.root);
    state.editorRoot = state.buildCtl.root;
    return state.buildCtl;
  }
  /** Builds with edits nobody has saved. Opening something else keeps them. */
  function unsavedBuilds() {
    var held = (S.unsavedBuilds || []).slice();
    [S.siloBuild, S.ask].forEach(function (s) { if (s && s.buildCtl && held.indexOf(s) < 0) held.push(s); });
    held = held.filter(function (s) { return !(s.buildCtl && s.buildCtl.saving); }).filter(function (s) { return s === S.siloBuild || !s.phase ? s.buildCtl && (s.buildCtl.dirty || s.buildCtl.placing) : s.buildCtl && s.buildCtl.unsaved; });
    // Of two copies of one build, the one changed last.
    held = held.filter(function (s, i) { var id = buildOf(s).id; return !id || !held.slice(i + 1).some(function (x) { return buildOf(x).id === id; }); });
    held.forEach(function (s) { if (!s.key) s.key = 'answer:' + s.at; });
    return S.unsavedBuilds = held;
  }
  // Closing or reloading the page would lose them, so the browser asks first.
  window.addEventListener('beforeunload', function (ev) { if (S.preview && (unsavedBuilds().length || [S.siloBuild, S.ask].some(function (s) { return s && s.buildCtl && s.buildCtl.saving; }))) { ev.preventDefault(); ev.returnValue = ''; } });
  /* ------------------------------------------------- guided setup */
  // A new company's owner is taken to it unless they are already doing
  // something: a press, an open answer or a half-typed question comes first.
  function guidedSetup(user, bootMove) {
    var input = function () { return S.root.querySelector('.tc-cmd input'); };
    return window.SiloCanvasSetup.create({
      db: S.db, cfg: window.__SILO_CONFIG__ || {}, uid: S.userId, email: user.email || '', status: status, back: back,
      company: { id: S.company.id, title: S.company.title || S.company.entity_key || '' },
      open: function (arrived) { if (S.mode !== 'setup') go('setup', null, arrived); },
      showing: function () { return S.mode === 'setup'; },
      home: function () { go('story', null, true); },
      latest: isLatest,
      busy: function () { return S.moves !== bootMove || S.mode !== 'story' || !!S.cur || !!input()?.value; },
      focusAsk: function () { input()?.focus(); },
      openBoard: function (id) { openBoard(id); },
    });
  }
  function openSiloBuild(model) {
    unsavedBuilds();
    S.siloBuild = { key: model.id || (window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : String(Date.now())), build: model };
    go('silo-build', null);
  }
  function resumeBuild(state) { S.siloBuild = state; go('silo-build', null); }
  /* ------------------------------------------------- a saved dashboard */
  // The board keeps its place in the page while something else is shown, so
  // its scroll, filters and unsaved edits are there on the way back.
  function boardAddress(id, params) {
    var url = new URL(window.location.href);
    Array.from(url.searchParams.keys()).forEach(function (k) { if (k === 'board' || k.indexOf('f.') === 0) url.searchParams.delete(k); });
    if (id) url.searchParams.set('board', id);
    if (id) new URLSearchParams(params || '').forEach(function (v, k) { if (k.indexOf('f.') === 0) url.searchParams.set(k, v); });
    window.history.replaceState(null, '', url);
  }
  function openBoard(id, params) {
    if (!window.SiloBoards || !window.SiloBoardWork) { status('The board could not load. Refresh to try again.', 'warn'); render(); return; }
    if (S.board && S.board.ctl.isDirty()) {
      go('board', null);
      status('Save or discard your changes to ' + S.board.name + ' first.', 'warn', 6000);
      return;
    }
    if (S.board && S.board.id === id && !params) { go('board', null); return; }
    mountBoard(id, params);
    go('board', null);
  }
  function mountBoard(id, params) {
    if (S.board) { S.board.work.destroy(); S.board.ctl.destroy(); }
    var query = new URLSearchParams(params || '');
    query.set('id', id);
    var board = S.board = { id: id, name: 'this board', params: params };
    var host = S.root.querySelector('[data-board-host]');
    board.work = rowWork(host, function () { return board.ctl; });
    var pick = pickable(function () { return 'board:' + id; }, board.work.table);
    board.ctl = window.SiloBoards.mount(host, { onTable: pick.table, onPoint: pick.point, look: window.SiloCanvasLook && window.SiloCanvasLook.create(canvasLook()), sb: S.db, params: query, setStatus: status,
      open: openBoard, reload: function () { mountBoard(id, params); }, onLoad: function (d) { board.name = d.name; } });
  }
  /** Pictures of products, by title or by type, as the person reading. */
  function canvasLook() {
    return { pictures: async function (kind, names) {
      var col = kind === 'type' ? 'product_type' : 'product_title', out = {};
      var rows = await run(fill('select distinct on (' + col + ') ' + col + ' as name, image_url from products_master where company_entity_id = {{company}} and ' + col
        + " = any({{names}}) and image_url like 'https://%' order by " + col + ', product_title, image_url').split('{{names}}').join(keysLiteral(names, 40)));
      rows.forEach(function (r) { out[r.name] = r.image_url; });
      return out;
    } };
  }
  /** The rows of the boards and builds on screen, as records to work on. */
  function works() { return [S.board && S.board.work, S.siloBuild && S.siloBuild.work].filter(Boolean); }
  function rowWork(root, board, refuses) {
    var companyId = S.company && S.company.id, userId = S.userId;
    var here = function () { return S.company?.id === companyId && S.userId === userId; };
    return window.SiloBoardWork.createWork({ root: root, board: board, refuses: refuses || null, db: S.db, companyId: companyId, userId: userId, isCurrent: here, say: status,
      types: function () { return S.types; }, handoffs: function () { return S.on.handoffs ? S.items : null; }, run: run, fill: fill, keys: keysLiteral,
      card: function (type, key, row) { S.cards[type + '|' + key] = row; return card({ type: type, key: key }); },
      steps: function (rec, actions, done, fresh) {
        // A step already carried out, or refused, can be asked for again.
        if (fresh) actions.forEach(function (a) {
          var k = a + '|' + rec.key, d = S.drafts['loop|' + k];
          if (d && (d.state === 'done' || d.state === 'failed')) { delete S.drafts['loop|' + k]; delete S.loopActs[k]; }
        });
        return itemActions('board', { type: rec.type, key: rec.key, title: rec.name }, { actions: actions, done: done });
      },
      // What Today already found, for the ones about a record on this board.
      stories: function () { return live().map(function (e) { return { headline: String(e.rows[0].headline || ''), detail: String(e.rows[0].stake_label || ''), records: recordsOf(e.rows[0]) }; }); },
      app: function (source) { return window.SiloBuilds.readApp({ db: S.db, functionsUrl: S.functionsUrl, anonKey: S.anonKey }, source); },
      next: nextOffer,
      startNext: async function (offer) {
        var r = await S.db.rpc('silo_today_watch_start', { p_offer: offer.offer_key });
        if (r.error) throw new Error(r.error.message || 'It could not be started.');
        void reload();
      },
      native: function (host, skill, record) {
        var nw = window.SiloBeaconNativeWork, draft = nw.fromServerSkill(skill);
        return nw.mount(host, draft, { db: S.db, companyId: companyId, userId: userId, isCurrent: function () { return here() && !(refuses && skill.values && skill.values.capability && refuses(skill.values.capability)); }, record: record || null, onBack: function () { host.replaceChildren(); } });
      } });
  }
  function blankBuild() {
    return window.SiloBuilds.normalise({ title: 'New build', spec: { kind: 'tracker', sources: [], blocks: [{ type: 'grid', title: 'New build',
      columns: [{ name: 'Item', type: 'text' }, { name: 'Status', type: 'choice', options: ['Not started', 'In progress', 'Done'] }, { name: 'Notes', type: 'text' }] }] }, rows: [] });
  }
  function focusSiloBuild() {
    var box = el('div', 'tc-focus-ask tc-private-build');
    box.appendChild(back());
    var work = el('div', 'tc-canvas-build');
    work.setAttribute('data-canvas-build', '');
    mountBuild(work, S.siloBuild);
    if (S.about) {
      var two = el('div', 'tc-beside-host');
      two.append(work, besideHost('build'));
      box.appendChild(two);
      if (!S.besideQueued) { S.besideQueued = true; queueMicrotask(function () { S.besideQueued = false; paintAbout(); drawBeside(); }); }
    } else box.appendChild(work);
    return box;
  }
  // A grid row's action opens that action's own review, prefilled with the
  // row's record; nothing changes until the person presses it there.
  function openBuildReview(capability, name) {
    var nw = window.SiloBeaconNativeWork;
    var draft = nw && nw.fromServerSkill({ id: 'record_work', values: name ? { capability: capability, name: name } : { capability: capability } });
    if (draft) openCanvasNativeWork(draft); else status('That review could not open here.', 'error');
  }
  // A plain answer kept: its statement becomes a build's source.
  function answerToBuild(a, sql, then) {
    var b = window.SiloBuilds.fromAnswer(a.q, sql, a.plan && a.plan.kind);
    if (!b) return;
    window.SiloBuilds.liveDates(b, a.q);
    a.build = b;
    if (besideNow() === a) { S.side = null; S.ask = a; go('ask', null); } else render();
    var ctl = a.buildCtl;
    if (ctl && then === 'save') void ctl.save();
    if (ctl && then === 'schedule') ctl.schedule();
  }

  function openPrivateBuild(artifact) {
    var active = S.activeArtifact;
    var activeId = active && (active.saved.tracker?.id || active.artifact?.id || active.artifactRevision?.rowRef?.id);
    S.privateBuild = artifact.id && activeId === artifact.id ? active
      : { key: artifact.id || window.crypto.randomUUID(), artifact: artifact, saved: {} };
    go('private-build', null);
  }
  function focusPrivateBuild() {
    var box = el('div', 'tc-focus-ask tc-private-build');
    box.appendChild(back());
    var work = el('div', 'tc-canvas-build');
    work.setAttribute('data-canvas-build', '');
    attachArtifact(work, S.privateBuild, S.privateBuild.artifact, function () { go('story', null); });
    box.appendChild(work);
    return box;
  }
  function reviseArtifact(q, context, rowRef, draftId) {
    ask(q, { context: context, rowRef: rowRef, draftId: draftId });
  }
  // Bind explicit builder commands to the in-memory editor, not the last text
  // answer. Ordinary operational requests keep the normal permissioned lane.
  function canvasArtifactIntent(q, state, visible) {
    if (!state || !window.SiloBeaconTrackers) return '';
    var text = q.toLowerCase().trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');
    var kind = window.SiloBeaconTrackers.kindOf(state.artifact);
    var kindLabel = window.SiloBeaconTrackers.kindLabel(state.artifact).toLowerCase();
    var aliases = [kindLabel, 'draft', 'private draft', 'build', 'private build'];
    if (kind === 'what_if') aliases.push('calculator', 'what if calculator', 'what-if');
    var open = text.match(/^(?:please )?(?:open|re-?open|show)(?: me)? (?:(?:the|my|this|that|last) )?(.+)$/);
    if (open && aliases.indexOf(open[1]) !== -1) return 'open';
    if (!/^(?:please )?(?:add|change|edit|update|revise|replace|remove|adjust|rename|set|include|rewrite)\b/.test(text)) return '';
    if (/[;!?]|\.\s|\b(and then|then|send|email|approve|post|publish|submit|pay|schedule|cancel|refund|create|po|purchase order|invoice|vendor bill|shipment|customer order)\b/.test(text)) return '';
    var target = text.match(/\b(?:in|on|to|from|of|update|revise|edit|rename|change) (?:this|that|my|the) ([a-z][a-z -]*?)(?= (?:to|with|so|by|using|and|at) |$)/g) || [];
    if (target.some(function (x) {
      return aliases.indexOf(x.replace(/^[\w-]+ (?:this|that|my|the) /, '')) !== -1;
    })) return 'revise';
    if (visible && kind === 'what_if' && /^(?:please )?(?:add|include) (?:an? |the )?seasonality(?:$| (?:adjustment|factor|input|section)\b)/.test(text)) return 'revise';
    if (visible && /^(?:please )?add (?:an? )?(?:[a-z0-9-]+ )?(?:section|assumption|input|note|row|option)(?:$| (?:for|about|called|named|that)\b)/.test(text)) return 'revise';
    return '';
  }

  function nativeWorkContext() {
    if (S.mode === 'kept') {
      var kept = S.kept.find(function (x) { return x.id === S.keptSel; });
      return kept?.report_id ? { reportId: kept.report_id, reportTitle: kept.title } : {};
    }
    var answer = S.mode === 'ask' && S.ask?.phase === 'done' ? S.ask : null;
    var saved = answer?.saved;
    return { reportId: saved?.reportId, reportTitle: saved?.title, reportAnswer: answer };
  }

  function focusNativeWork() {
    var state = S.nativeWork;
    var box = el('div', 'tc-focus-ask tc-private-build');
    var work = el('div', 'tc-canvas-build');
    var previous = function () { go(state.from.mode, state.from.key); };
    box.appendChild(ghost('Back to previous work', previous));
    if (!state.root) {
      var companyId = S.company.id;
      var userId = S.userId;
      state.root = window.SiloBeaconNativeWork.mount(work, state.draft, { onBack: previous, db: S.db, companyId: companyId,
        userId: userId, files: state.files, isCurrent: function () {
          return S.mode === 'native-work' && S.nativeWork === state && S.company?.id === companyId && S.userId === userId;
        } });
    }
    if (state.root && state.root.parentNode !== work) work.appendChild(state.root);
    box.appendChild(work);
    return box;
  }

  function openCanvasNativeWork(draft, files, fromAsk) {
    var keys = { story: S.cur, area: S.focus, gap: S.gap, kept: S.keptSel, prep: S.prepSel };
    var from = S.mode === 'native-work' ? S.nativeWork.from : { mode: S.mode, key: keys[S.mode] };
    if (fromAsk && S.nativeWork?.draft === draft) {
      S.nativeWork.from = from;
      go('native-work', null);
      return;
    }
    if (draft.id === 'customer_invoice_draft' && S.customerInvoiceWork) {
      if (S.mode !== 'native-work') S.customerInvoiceWork.from = from;
      S.nativeWork = S.customerInvoiceWork;
      go('native-work', null);
      return;
    }
    if (draft.id === 'payment_request_draft' && S.paymentWork) {
      if (S.mode !== 'native-work') S.paymentWork.from = from;
      S.nativeWork = S.paymentWork;
      if (files?.length && S.nativeWork.root) void S.nativeWork.root.beaconAddFiles(files);
      // A bill typed, or corrected, since the form was opened.
      if (draft !== S.paymentWork.filled && Object.keys(draft.values || {}).length) {
        S.paymentWork.filled = draft;
        if (S.nativeWork.root) void S.nativeWork.root.beaconFill(draft.values, draft.correction === true);
        else S.paymentWork.draft = draft;
      }
      go('native-work', null);
      return;
    }
    var active = S.activeArtifact;
    if (!fromAsk && active?.editorRoot && draft.id === 'purchase_order_draft') {
      S.privateBuild = active;
      from = { mode: 'private-build', key: null };
    }
    S.nativeWork = { key: window.crypto.randomUUID(), draft: draft, from: from, files: files };
    if (draft.id === 'payment_request_draft') { S.paymentWork = S.nativeWork; S.paymentWork.filled = draft; }
    if (draft.id === 'customer_invoice_draft') S.customerInvoiceWork = S.nativeWork;
    go('native-work', null);
  }

  function choicesScope() {
    return [S.company?.id || '', S.userId || ''].join('|');
  }
  /* Whether this is still the last thing asked for when its read comes back. */
  function isLatest() {
    var move = S.moves += 1, scope = choicesScope();
    return function () { return S.moves === move && choicesScope() === scope; };
  }

  function actionChoicesEntry() {
    return S.mode === 'story' && !S.drill ? current() : null;
  }

  function scopedChoices(checkKey, scope) {
    var entry = actionChoicesEntry();
    if (!entry || !checkKey || choicesScope() !== scope || entry.check.check_key !== checkKey) return [];
    return window.SiloBeaconAvailableActions.collect(offersFor(entry), function (rec) {
      return S.cards[rec.type + '|' + rec.key];
    }, verb);
  }

  function openActionChoices() {
    if (!S.company?.id || !S.userId) return false;
    var entry = actionChoicesEntry();
    var scope = choicesScope();
    var slot = S.actionChoices = { checkKey: entry?.check.check_key, scope: scope, pending: true, reveal: true, actions: [], catalog: null };
    var candidates = scopedChoices(slot.checkKey, scope);
    render();
    // Everything this person may do, from the one catalog, judged by their own
    // gates. Fail-soft: without it the record actions still answer.
    Promise.resolve().then(function () { return S.db.rpc('silo_operation_catalog', { p_surface: 'canvas' }); })
      .then(function (r) { return !r?.error && Array.isArray(r?.data) ? r.data : []; }, function () { return []; })
      .then(function (rows) {
        if (S.actionChoices !== slot || choicesScope() !== scope) return;
        slot.catalog = rows;
        render();
      });
    window.SiloBeaconAvailableActions.verify(candidates, function (key) {
      return S.db.rpc('silo_action_record_write_options', { p_capability: key });
    }).then(function (rows) {
      if (S.actionChoices !== slot || choicesScope() !== scope) return;
      slot.pending = false;
      slot.actions = rows;
      render();
    });
    return true;
  }

  function dismissActionChoices() {
    if (!S.actionChoices) return;
    S.actionChoices = null;
    render();
    S.root?.querySelector('.tc-cmd input')?.focus({ preventScroll: true });
  }

  function handleActionChoiceKey(ev) {
    if (!S.preview || !S.actionChoices || S.actionChoices.scope !== choicesScope()) return false;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      dismissActionChoices();
      return true;
    }
    if (ev.key !== 'Enter' && ev.key !== ' ' && ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return false;
    var target = ev.target;
    // Do not hijack the main composer or native input editing. The overlay’s
    // own buttons also keep their normal keyboard click behaviour.
    if (target?.closest?.('[data-beacon-action-choices]')
        || target?.matches?.('input, textarea, select, [contenteditable]') || target?.isContentEditable) return true;
    ev.preventDefault();
    return true;
  }

  function addActionChoices(host) {
    var slot = S.actionChoices, api = window.SiloBeaconAvailableActions;
    if (!api || !slot || slot.scope !== choicesScope()) return;
    function getOptions() {
      if (S.actionChoices !== slot) return [];
      return scopedChoices(slot.checkKey, slot.scope).filter(function (current) {
        return slot.actions.some(function (earlier) { return api.sameAction(current, earlier); });
      });
    }
    return api.mount(host, {
      getOptions: getOptions,
      pending: slot.pending,
      catalog: slot.catalog,
      // Starts the action in the composer for the person to finish (which
      // record, what value); nothing is sent until they press Send.
      askHere: function (label) {
        if (S.actionChoices !== slot) return;
        dismissActionChoices();
        var inp = S.root.querySelector('.tc-cmd input');
        if (inp) { inp.value = String(label || '') + ': '; inp.focus(); }
      },
      review: function (row) {
        var entry = actionChoicesEntry();
        if (!entry || !getOptions().some(function (current) { return api.sameAction(current, row); })) return false;
        var offer = offersFor(entry).find(function (item) { return item.key === row.key; });
        if (!offer) return false;
        S.actionChoices = null;
        S.actionChoiceReviewKey = offer.key;
        S.pick[entry.check.check_key] = offer.key;
        prepare(offer);
        return true;
      },
      build: window.SiloBuilds ? function () {
        if (S.actionChoices === slot && slot.scope === choicesScope()) openSiloBuild(blankBuild());
      } : null,
      close: function () { if (S.actionChoices === slot) dismissActionChoices(); }
    });
  }

  function submitCanvasQuestion(q, elsewhere) {
    if (S.opening && S.opening.latest() && window.SiloBuilds.mayChange(q)) { if (S.opening.q.indexOf(q) < 0) S.opening.q.push(q); status('Opening the build first…', '', 1500); return; }
    var latest = isLatest();
    // A small ask over the board (sort it, move a date, open a record) changes
    // the board. Anything it does not know exactly goes to SILO as before.
    var over = S.mode === 'board' && S.board ? S.board.work : S.mode === 'silo-build' && S.siloBuild ? S.siloBuild.work : null;
    if (over && over.command(q)) return;
    // With a build open, a change to it is a change to that build.
    var openBuild = S.mode === 'silo-build' ? S.siloBuild : S.preview && S.mode === 'ask' && S.ask && S.ask.phase === 'done' ? S.ask : null;
    if (!elsewhere && openBuild && openBuild.buildCtl && openBuild.buildCtl.root.isConnected
      && openBuild.buildCtl.asked(q, function () { submitCanvasQuestion(q, true); })) return;
    if (S.setup && S.setup.command(q)) return;
    // "What can you do" on an open record lists that record's reviewable
    // actions in place. Anywhere else SILO answers it (it carries the person's
    // skills list) and the full list by area opens from that answer.
    if (S.preview && window.SiloBeaconAvailableActions?.isQuestion(q) && actionChoicesEntry() && openActionChoices()) return;
    var active = S.preview && S.activeArtifact;
    var intent = canvasArtifactIntent(q, active, !!active?.editorRoot?.isConnected);
    if (intent === 'open' || intent === 'revise') {
      if (intent === 'revise') {
        var snapshot = window.SiloBeaconTrackers.snapshot(active.editorRoot);
        if (snapshot) return ask(q, snapshot);
      }
      S.privateBuild = active;
      go('private-build', null);
      return;
    }
    // A board asked for by its saved name opens. Nothing saved under that
    // name, and it is a question like any other.
    var wanted = S.preview && window.SiloBuilds && window.SiloBuilds.namedIn(q);
    if (wanted) {
      window.SiloBuilds.findNamed({ db: S.db, companyId: S.company.id }, wanted).catch(function () { return []; }).then(function (found) {
        if (!found.length) askOrPrepare(q, latest);
        else if (!latest()) return;
        else if (found.length > 1) S.libraryUi.findBoards({ name: wanted, rows: found });
        else if (found[0].dashboard) openBoard(found[0].id);
        else openSavedBuild(found[0].id);
      });
      return;
    }
    askOrPrepare(q, latest);
  }

  /* A question the person moved on from before it was sent is not sent over
   * what they opened, nor dropped: it goes back in the box. */
  function unsent(q) {
    var input = S.root.querySelector('.tc-cmd input');
    if (input && !input.value) input.value = q;
    status('Not asked: “' + clip(q, 60) + '”', 'warn', 6000);
  }
  function askOrPrepare(q, latest) {
    if (!latest()) return unsent(q);
    if (S.preview && window.SiloBeaconNativeWork) {
      var draft = window.SiloBeaconNativeWork.match(q, nativeWorkContext());
      // Switched off for this person here: SILO answers instead of opening it.
      if (draft) {
        var nw = window.SiloBeaconNativeWork;
        Promise.resolve(nw.switchedOn ? nw.switchedOn(S.db, draft) : true).then(function (on) {
          if (!latest()) unsent(q); else if (on) openCanvasNativeWork(draft); else ask(q);
        });
        return;
      }
    }
    ask(q);
  }

  function ask(q, revision, skipSignIn, sent, again) {
    S.actionChoices = null;
    q = String(q || '').trim().slice(0, 900);
    if (!q || !ASK()) return;
    var d = !revision && S.drill && S.drill.rows ? S.drill : null;
    var buildAsk = !!(revision && revision.build);
    var asked = q;
    // What is picked on the open board or build, or the whole of it.
    var about = again || (!d && !revision && !sent && S.about ? S.about.take() : null);
    // A question asked on Today is about what Today shows: "the 2 breaks in
    // the loop" means THESE breaks. Without this SILO had to ask what loop.
    if (about) asked = q;
    else if (!d && !revision) { var sc = onScreen(); if (sc) asked = q + '\n\n' + sc; }
    if (buildAsk) asked = q;
    if (!d && sent) asked = sent;
    if (d) asked = q.slice(0, 300) + '\n\nAbout: ' + d.title + ' (' + d.rows.length + ': '
      + d.rows.slice(0, 12).map(function (r) { return [r.record_id ? 'id ' + r.record_id : '', r.label, r.detail].filter(Boolean).join(' '); }).join('; ') + ')';
    var a = { q: q, phase: 'reading', res: null, rows: null, rowsError: null, plan: null, lit: [], at: Date.now(),
      saved: {}, drill: d ? d.check + '|' + d.key : null, acts: {} };
    a.sent = asked;
    a.about = about;
    // It can quote an email, so what is kept of it for others is only that it was asked.
    a.private = !!(about && about.kind === 'build');
    a.board = S.mode === 'board' && S.board ? S.board.id : S.mode === 'ask' && S.ask ? S.ask.board : null;
    a.setup = S.mode === 'setup' || (S.mode === 'ask' && !!S.ask && S.ask.setup === true);
    a.buildRevision = revision && revision.build ? revision.build : null;
    if (a.buildRevision) revision = null;
    a.artifactRevision = revision || null;
    a.revisingEditor = revision ? S.activeArtifact : null;
    a.artifactDraftId = (revision && revision.draftId) || null;
    a.previous = S.askLog.slice(S.preview ? 2 - BEACON_HISTORY_MESSAGES : -ASK_TURNS);
    // The answer this one follows from, so it can be gone back to (one step;
    // it keeps its own prior, so the chain walks back as far as it goes).
    a.prior = S.preview && !revision && !a.buildRevision && !d && S.mode === 'ask' && S.ask && S.ask.phase === 'done' ? S.ask : null;
    for (var depth = 0, p = a.prior; p; p = p.prior, depth++) if (depth >= 5) { p.prior = null; break; }
    unsavedBuilds();
    var from = about && S.mode === 'ask' ? buildOpen() : null;
    S.ask = a;
    var open = about && (from || S.mode !== 'ask') ? about.place : null;
    if (open) {
      // The build an answer made stays where it is, now with an answer beside it.
      if (from) { S.siloBuild = from; S.mode = 'silo-build'; }
      a.beside = true;
      S.moves += 1;
      S.side = { a: a, place: open };
      render();
      var aside = S.root.querySelector('[data-beside]:not([hidden])');
      if (aside && window.innerWidth <= 900) aside.scrollIntoView({ block: 'start' });
    } else if (d) { d.ask = a; d.narrow = null; render(); }
    else go('ask', null);
    a.move = S.moves;
    var turns = revision || a.buildRevision ? [] : S.askLog.slice(-ASK_TURNS);
    if (turns.some(function (t) { return t.private; })) a.private = true;
    // The preview gets an activity indicator, not a pretend per-area read.
    if (!S.preview) sweep(a);
    // Read again as this person first: a question about something that has gone
    // is not sent, and one about something that moved says so.
    Promise.resolve(about ? about.read() : null).then(function (got) {
      if (S.ask !== a) return null;
      if (got && got.stop) return { ok: false, notSent: true, error: got.stop, retryable: got.again === true };
      if (got) { a.moved = got.item.moved; a.aboutItem = got.item; if (got.said) a.about.said = got.said; }
      return ASK().send({ about: got && got.item, db: S.db, functionsUrl: S.functionsUrl, anonKey: S.anonKey, companyId: S.company && S.company.id,
      question: asked, history: turns, beacon: S.preview, artifactContext: revision && revision.context,
      buildContext: a.buildRevision && a.buildRevision.context, conversationId: S.askConversationId, cancelled: function () { return S.ask !== a; },
      skipSignIn: skipSignIn === true,
      onStart: function (id) { a.requestId = id; },
      onProgress: S.preview ? function (list) {
        a.live = list;
        var host = S.ask === a && a.phase === 'reading' && S.root.querySelector('[data-live-sources]');
        if (!host) return;
        liveSources(host, list);
        host.previousElementSibling.hidden = true;
      } : null });
    })
      .then(function (res) { if (res && S.ask === a) return answered(a, res, asked); })
      .catch(function (e) { if (S.ask !== a) return; a.phase = 'failed'; a.res = { error: String((e && e.message) || e), retryable: true }; landed(a); });
  }
  /* What the person is looking at, in words, for the question to be about:
   * the loop's breaks and weak hand-offs (with what each one's check said),
   * every area's reading, and the story open now. All of it is already on
   * the screen; nothing new is read for it. */
  function onScreen() {
    var name = function (k) { var r = S.areas.filter(function (x) { return x.area_key === k; })[0]; return r ? (r.label || k) : k; };
    if (S.mode === 'board' && S.board) return window.SiloBoards.describe(S.board.ctl.context());
    if (S.mode === 'setup' && S.setup) return S.setup.describe();
    var out = [];
    // The open story goes first: the whole block is capped, and what the
    // person is looking at must never be the part that is cut.
    var c = S.mode === 'story' && current();
    if (c && c.rows && c.rows[0] && c.rows[0].headline) out.push('Open now: ' + String(c.rows[0].headline).slice(0, 200));
    var tr = trouble();
    if (tr.length) {
      out.push('Hand-offs that need someone (' + tr.filter(function (x) { return x.s.state === 'break'; }).length + ' breaks):');
      tr.slice(0, 8).forEach(function (x) {
        var h = S.handoffs[x.key], row = (S.hand[x.key] || {}).row || {};
        out.push('- ' + (x.s.state === 'break' ? 'BREAK' : 'weak') + ' ' + name(h.from_area) + ' -> ' + name(h.to_area)
          + (x.s.label ? ': ' + x.s.label : '') + (row.headline ? ' (' + String(row.headline).slice(0, 200) + ')' : ''));
      });
    }
    var m = ringModel();
    var read = m.areas.filter(function (a) { return a.value && a.kind !== 'blind' && a.kind !== 'reading'; })
      .map(function (a) { return a.label + ': ' + a.value; });
    if (read.length) out.push('Areas and their readings: ' + read.join('; ') + '.');
    if (!out.length) return '';
    return ('What the person sees on SILO\'s Today page (visible monitoring results only; not a list of SILO features, data, or integrations):\n' + out.join('\n')).slice(0, 2400);
  }
  /* While SILO reads, the ring says so: each area pulses in turn. */
  function sweep(a) {
    var keys = S.areas.map(function (x) { return x.area_key; });
    var i = 0;
    var t = setInterval(function () {
      if (S.ask !== a || a.phase !== 'reading' || !RING() || !keys.length) { clearInterval(t); return; }
      RING().ping(keys[i++ % keys.length]);
    }, 450);
  }
  function stillViewing(a) {
    return S.ask === a && (S.mode === 'ask' || besideNow() === a || !!(a.drill && S.drill && S.drill.ask === a));
  }
  /* What came of a question is shown where it was asked. Once the person has
   * opened something else it waits, and says so, rather than taking the page. */
  function landed(a) {
    if (S.preview && !stillViewing(a) && !a.shown) {
      a.unseen = true;
      if (a.phase === 'failed') status('SILO could not answer “' + clip(a.q, 60) + '”', 'warn', 6000);
      else status('SILO answered “' + clip(a.q, 60) + '”', 'success');
    }
    render();
  }
  function arrive(a) {
    // A build it made opens as one; anything else is read beside what it is about.
    if (besideNow() === a && !a.build) landed(a);
    else if (!S.preview || stillViewing(a)) go('ask', null, true); else landed(a);
  }
  async function answered(a, res, asked) {
    a.res = res;
    if (!res.ok) { a.phase = 'failed'; landed(a); return; }
    if (S.preview && !a.drill && !a.artifactRevision && !a.buildRevision && !res.build && !res.trackerDraft && !res.actions?.length) {
      a.nativeSkill = window.SiloBeaconNativeWork?.fromServerSkill(res.canvasNativeSkill);
      if (a.nativeSkill) res.answer = a.nativeSkill.id === 'purchase_order_draft'
        ? 'Purchase order review is ready. Nothing has been saved or sent.'
        : a.nativeSkill.id === 'payment_request_draft'
          ? 'The bill is ready to review. Nothing has been filed.'
          : 'A record update can be reviewed here. Nothing has changed.';
    }
    var reply = { role: 'assistant', content: res.answer.slice(0, BEACON_REPLY_MAX) };
    var visibleAct = S.preview && !res.trackerDraft && !res.build && !a.artifactRevision && !a.buildRevision ? res.actions?.[0] : null;
    if (BEACON_ACTION_ID.test(visibleAct?.id || '')) reply.action_id = visibleAct.id;
    // Asked about an open list, a build or a draft, the question does not
    // stand on its own once the page has been left for the sign-in.
    if (S.preview && res.signIn) {
      reply.sign_in = { connection_id: res.signIn.connection_id, label: res.signIn.label,
        only: res.signIn.only, answered: res.signIn.answered, stay: !!(a.about || a.drill || a.board || a.artifactRevision || a.buildRevision || (a.fromChat && !a.alone)) };
      res.signIn = reply.sign_in;
    }
    a.replyTurn = reply;
    if (a.private) reply.private = true;
    S.askLog.push({ role: 'user', content: S.preview ? a.q : asked, ...(a.private ? { private: true } : {}) }, reply);
    S.askLog = S.askLog.slice(S.preview ? -BEACON_HISTORY_MESSAGES : -ASK_TURNS);
    saveBeaconThread();
    if (S.preview && !a.fromChat && res.requestId) void recordChatTurn(a.q, res.requestId, !!res.signIn && !res.signIn.stay, a.private).catch(function () { /* the answer stands */ });
    a.lit = areasRead(S.preview ? (res.good || []).map(function (i) { return res.queries[i]; }) : res.queries);
    a.phase = 'done';
    // A verified blank PO proposal opens only the unsaved native editor.
    // Do not navigate if the person moved away, or asked for something else,
    // while the server was reading.
    if (a.nativeSkill?.id === 'purchase_order_draft' && S.ask === a && S.mode === 'ask' && S.moves === a.move) {
      openCanvasNativeWork(a.nativeSkill, null, true);
      return;
    }
    if (a.nativeSkill) { landed(a); return; }
    // A build: what the answer made (or, from an earlier chat, its tiles),
    // laid over the build it changed. Its figures are read as it is drawn.
    var B = S.preview && window.SiloBuilds;
    if (B && (res.build || res.tiles || a.buildRevision)) {
      var made = res.build ? B.normalise(res.build) : res.tiles ? B.fromTiles(res.tiles) : null;
      // From an earlier chat: the build it was saved as, or the one it changes.
      if (a.fromChat && made) {
        var was;
        try { was = await B.reopened({ db: S.db, companyId: S.company && S.company.id }, res.build, res.requestId); }
        catch (e) { was = null; }
        if (S.ask !== a) return;
        // Edits not saved yet are the person's: the change goes on top of them
        // where they only filled in rows; otherwise they are what opens. A
        // change that takes rows out could take what was typed in them since.
        var is = was && (was.saved || was.moved || was.base);
        var held = is && unsavedBuilds().filter(function (s) { return buildOf(s).id === is.id; })[0];
        if (held && was.base && !((made.removed_rows || []).length) && B.sameDesign(was.base, buildOf(held))) was.base = buildOf(held);
        else if (held) { status('“' + clip(is.title, 60) + '” has changes not saved yet. Save or discard them first.', 'warn', 8000); S.ask = null; resumeBuild(held); return; }
        if (!was || was.saved || was.moved) {
          res.build = res.tiles = null;
          res.answer = !was ? 'This build could not be read. Open it from Boards.'
            : was.saved ? 'Here is your saved build.' : 'Here is your saved build. It has changed since this answer.';
          if (was) { a.build = was.saved || was.moved; res.build = a.build; }
          arrive(a);
          return;
        }
        if (was.base) a.buildRevision = { base: was.base, mode: 'revise', context: B.contextOf(was.base, 'revise'), changed: true, from: held || undefined };
      }
      if (made) B.liveDates(made, a.q);
      if (made && a.buildRevision) made = B.applyRevision(a.buildRevision.base, made, a.buildRevision.mode);
      if (made && a.buildRevision && a.buildRevision.mode !== 'fork' && !a.fromChat && B.sameBuild(a.buildRevision.base, made)) {
        // A line that could not be done says why, not that nothing was asked.
        res.answer = made.did && made.did.undone && made.did.undone.length ? made.did.undone.map(function (t) { return t + '.'; }).join(' ')
          : 'Nothing changed in this build. Say which column or block to change, and to what.';
        made = null;
      }
      B.cameFrom(made, res.requestId);
      // The change holds what was edited before it, so the older copy goes.
      if (made && a.buildRevision && a.buildRevision.from && a.buildRevision.mode !== 'fork') {
        S.unsavedBuilds = (S.unsavedBuilds || []).filter(function (s) { return s !== a.buildRevision.from; });
        if (S.siloBuild === a.buildRevision.from) S.siloBuild = null;
      }
      a.build = made || (a.buildRevision ? B.normalise(a.buildRevision.base) : null);
      a.buildMissed = !made;
      if (a.build) {
        a.lit.forEach(function (k) { if (RING()) RING().ping(k); });
        if (S.ask === a) arrive(a);
        return;
      }
    }
    // A dashboard answer: every tile re-read as the reader, side by side.
    // It replaces the single picture rather than adding to it.
    a.tiles = S.preview && res.tiles && window.SiloTodayTiles
      ? { title: res.tiles.title, tiles: res.tiles.tiles.map(function (t) { return { tile: t }; }), next: res.tiles.next || [] } : null;
    // A pick is the answer: the look-up behind it is never drawn or kept.
    var sql = a.tiles || res.choice ? null : ASK().pictureQuery(res);
    a.pictureSql = sql;
    // The completed answer is ready now. A separate, permission-checked read
    // for its chart should never keep Beacon on the loading screen.
    var progressive = !!(S.preview && (sql || a.tiles));
    if (progressive) {
      a.picturePending = true;
      if (stillViewing(a)) render();
    }
    if (sql) {
      try { a.rows = await runAny(sql); a.plan = ASK().plan(a.rows, S.preview); }
      catch (e) { a.rowsError = String((e && e.message) || e); }
    }
    if (a.tiles) await readTiles(a.tiles);
    a.picturePending = false;
    if (S.ask !== a) return;
    if (S.preview && !stillViewing(a)) { landed(a); return; }
    if (a.drill && S.drill && a.drill === S.drill.check + '|' + S.drill.key) S.drill.narrow = narrowOf(S.drill, a.rows);
    a.lit.forEach(function (k) { if (RING()) RING().ping(k); });
    if (progressive || (S.drill && S.drill.ask === a)) render(); else arrive(a);
  }
  /* An answer about an open drill narrows THAT list when its rows name some
   * of the drill's own records -- by a column whose values are all record
   * ids shown there. Otherwise the list stays whole: never a guessed filter. */
  function narrowOf(d, rows) {
    if (!d || !d.rows || !Array.isArray(rows) || !rows.length) return null;
    var ids = {};
    d.rows.forEach(function (r) { if (r.record_id !== null && r.record_id !== undefined) ids[String(r.record_id)] = true; });
    var cols = Object.keys(rows[0]);
    for (var i = 0; i < cols.length; i++) {
      var vals = rows.map(function (r) { return r[cols[i]]; }).filter(function (v) { return v !== null && v !== undefined && v !== ''; });
      if (vals.length && vals.length === rows.length && vals.every(function (v) { return ids[String(v)]; })) {
        var set = {};
        vals.forEach(function (v) { set[String(v)] = true; });
        return set;
      }
    }
    return null;
  }

  /* The picture of an answer, by the shape of its rows (today-ask.js plan). */
  function askPicture(p, rows) {
    var A = ASK();
    if (!p || p.kind === 'none') return el('div', 'tc-muted', 'The answer’s query came back with no rows.');
    if (p.kind === 'unlabeled') return el('div', 'tc-muted', 'No labeled fields to visualize.');
    if (p.kind === 'platform_spend') {
      var chart = el('figure', 'tc-spend-chart');
      chart.appendChild(el('figcaption', null, 'Ad spend by platform'));
      var list = el('ul');
      var sorted = rows.slice().sort(function (a, b) { return A.num(b[p.value]) - A.num(a[p.value]); });
      var maxSpend = Math.max(1, A.num(sorted[0][p.value]));
      sorted.forEach(function (r) {
        var item = el('li');
        item.appendChild(el('span', null, r[p.label]));
        var track = el('span', 'tc-spend-track');
        track.setAttribute('aria-hidden', 'true');
        var bar = el('i');
        bar.style.width = (A.num(r[p.value]) * 100 / maxSpend) + '%';
        track.appendChild(bar);
        item.appendChild(track);
        item.appendChild(el('b', 'bcn-mono', A.fmt(r[p.value], p.value)));
        list.appendChild(item);
      });
      chart.appendChild(list);
      return chart;
    }
    if (p.kind === 'figures') {
      var f = el('div', 'tc-figs');
      p.cols.forEach(function (c) {
        var b = el('div', 'tc-fig-tile');
        b.appendChild(el('small', 'bcn-mono', A.words(c)));
        b.appendChild(el('b', 'bcn-mono', A.fmt(rows[0][c], c)));
        f.appendChild(b);
      });
      return f;
    }
    if (p.kind === 'bars') {
      var list = rows.slice(0, 31);
      var vals = [];
      list.forEach(function (r) { [p.value, p.compare, p.second].forEach(function (k) { if (k && A.num(r[k]) !== null) vals.push(Math.abs(A.num(r[k]))); }); });
      var max = Math.max.apply(null, vals.concat([1]));
      var h = 230, s = frame(h, A.words(p.value) + ' by ' + A.words(p.label));
      var x0 = 8, x1 = W - 8, y0 = 26, y1 = h - 28, bw = (x1 - x0) / list.length;
      var two = p.compare || p.second;
      list.forEach(function (r, i) {
        var v = A.num(r[p.value]), c = two ? A.num(r[two]) : null;
        var bx = x0 + i * bw + bw * 0.14, w = two ? bw * 0.34 : bw * 0.7;
        if (two && c !== null) {
          var hc = Math.max(1, Math.abs(c) / max * (y1 - y0));
          s.appendChild(svg('rect', { x: bx, y: y1 - hc, width: w, height: hc, rx: 2, class: p.compare ? 'tc-bar tc-shadow' : 'tc-bar tc-bar--b' }));
          bx += w + 2;
        }
        if (v !== null) {
          var hv = Math.max(1, Math.abs(v) / max * (y1 - y0));
          var tone = p.compare && c !== null ? (v >= c ? ' tc-pos' : ' tc-neg') : '';
          s.appendChild(svg('rect', { x: bx, y: y1 - hv, width: w, height: hv, rx: 2, class: 'tc-bar' + tone, 'data-i': i }));
          if (list.length <= 14) {
            var tag = p.compare && c ? (v >= c ? '+' : '') + Math.round((v / c - 1) * 100) + '%' : A.shortFmt(v, p.value);
            text(s, bx + w / 2 - (two ? w / 2 + 1 : 0), y1 - Math.max(hv, two && c !== null ? Math.abs(c) / max * (y1 - y0) : 0) - 6, tag, 'tc-ax', 'middle');
          }
        }
        var every = Math.max(1, Math.ceil(list.length / 10));
        if (!(i % every)) text(s, x0 + i * bw + bw / 2, h - 8, A.labelOf(r[p.label]), 'tc-ax', 'middle');
      });
      var wrap = el('div');
      wrap.appendChild(s);
      if (two) {
        var lg = el('div', 'tc-legend bcn-mono');
        lg.appendChild(el('span', null, A.words(p.value)));
        lg.appendChild(el('span', p.compare ? 'tc-legend-shadow' : 'tc-legend-b', p.compare ? A.words(two).replace(/\b(ly|py|prior year|prev(ious)? year)\b/i, 'last year') : A.words(two)));
        wrap.appendChild(lg);
      }
      if (rows.length > 31) wrap.appendChild(el('div', 'tc-muted bcn-mono', 'First 31 of ' + rows.length + ' rows drawn.'));
      return wrap;
    }
    function healthKey(c) { return String(c).trim().toLowerCase().replace(/\s+/g, '_'); }
    var healthCols = p.cols.map(healthKey);
    var health = S.preview && ['feed', 'state', 'severity', 'detail'].every(function (k) { return healthCols.indexOf(k) >= 0; })
      && ['integration', 'connection', 'connection_label'].some(function (k) { return healthCols.indexOf(k) >= 0; });
    var states = { stale: 'warn', delayed: 'warn', ok: 'ok', fresh: 'ok', healthy: 'ok', failed: 'action', error: 'action', disconnected: 'action' };
    var severities = { ok: 'ok', warn: 'warn', action: 'action' };
    var t = el('table', 'bcn-table tc-table tc-drill-t');
    if (health) t.classList.add('tc-feed-health');
    var hr = el('tr');
    p.cols.forEach(function (c) {
      var cell = el('th', null, A.words(c));
      if (health && healthKey(c) === 'detail') cell.classList.add('tc-health-detail');
      hr.appendChild(cell);
    });
    var th = el('thead'); th.appendChild(hr); t.appendChild(th);
    var tb = el('tbody');
    rows.slice(0, 12).forEach(function (r) {
      var tr = el('tr');
      p.cols.forEach(function (c) {
        var k = health ? healthKey(c) : '', value = A.fmt(r[c], c);
        var cell = el('td', A.num(r[c]) !== null ? 'bcn-mono tc-n' : null);
        var tones = k === 'state' ? states : k === 'severity' ? severities : null;
        var verdict = typeof r[c] === 'string' ? r[c].trim().toLowerCase() : '';
        if (tones && Object.prototype.hasOwnProperty.call(tones, verdict)) {
          cell.appendChild(el('span', 'tc-health-badge tc-health-badge--' + tones[verdict], value));
        } else cell.textContent = value;
        if (k === 'detail') cell.classList.add('tc-health-detail');
        tr.appendChild(cell);
      });
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    var box = el('div');
    if (health) {
      var scroll = el('div', 'tc-feed-health-scroll');
      scroll.tabIndex = 0;
      scroll.setAttribute('role', 'region');
      scroll.setAttribute('aria-label', 'Integration feed health');
      scroll.appendChild(t);
      box.appendChild(scroll);
    } else box.appendChild(t);
    if (rows.length > 12) box.appendChild(el('div', 'tc-muted bcn-mono', 'First 12 of ' + rows.length + ' rows.'));
    return box;
  }

  /* What can be done with an answer that has a picture: keep it here, have
   * it emailed every Monday, pin it to Reports. Each is an ordinary saved
   * report underneath (silo_chat_saved_reports, private), saved once. */
  /* ------------------------------------------------ dashboard answers */
  async function readTiles(model) {
    await Promise.all(model.tiles.map(function (x) {
      if (x.error) return null;
      return runAny(x.tile.sql).then(function (rows) { x.rows = Array.isArray(rows) ? rows : []; },
        function (e) { x.error = String((e && e.message) || e); });
    }));
  }
  // The drawn width follows the sheet it lands in; a second pass corrects the
  // first guess once the sheet is laid out, so nothing is stretched.
  function tilesInto(host, model) {
    var build = S.preview && window.SiloBoards && window.SiloBuilds && window.SiloBuilds.fromTiles(model);
    if (build) { boardTilesInto(host, model, build); return; }
    var full = host.closest && host.closest('.tc-ask-board');
    var guess = full ? Math.min(1360, S.root.clientWidth || 1100) - 40
      : window.innerWidth >= 1050 ? Math.min(1360, S.root.clientWidth || 1100) * 0.6 - 40 : (S.root.clientWidth || 360) - 40;
    var node = window.SiloTodayTiles.draw(model, guess);
    host.appendChild(node);
    requestAnimationFrame(function () {
      var w = node.clientWidth;
      if (w && Math.abs(w - guess) > 16 && node.isConnected) node.replaceWith(window.SiloTodayTiles.draw(model, w));
    });
  }
  // On the canvas a kept board draws through the dashboard's own tiles, like
  // every other board there; its node is kept until its rows are read again.
  function boardTilesInto(host, model, build) {
    if (!S.keptBoard || S.keptBoard.model !== model) {
      if (S.keptBoard) S.keptBoard.tiles.destroy();
      var data = {};
      build.spec.sources.forEach(function (s) {
        var x = model.tiles.filter(function (t) { return t.tile.sql === s.sql; })[0] || {};
        data[s.id] = x.error ? { error: x.error } : { rows: x.rows || [] };
      });
      var node = el('div', 'sb-charts');
      node.setAttribute('data-canvas-tiles', '');
      S.keptBoard = { model: model, node: node, tiles: window.SiloBoards.tiles(node, { db: S.db, setStatus: status, look: canvasLook() }) };
      S.keptBoard.tiles.show(build, data).catch(function (e) { node.textContent = String((e && e.message) || e); });
    }
    host.appendChild(S.keptBoard.node);
  }
  // What is stored about each tile: how to draw it and which statement of the
  // report it reads. Never the rows.
  function tileSpec(model) {
    return { title: model.title, tiles: model.tiles.map(function (x, i) {
      var t = { kind: x.tile.kind, title: x.tile.title, query_index: i };
      ['value', 'compare', 'label', 'format'].forEach(function (k) { if (x.tile[k]) t[k] = x.tile[k]; });
      return t;
    }) };
  }
  // A stored spec back into tiles, each paired with its own statement. A
  // spec that does not line up with the report's statements is not drawn.
  function keptTiles(spec, queries) {
    if (!spec || !Array.isArray(spec.tiles) || !Array.isArray(queries)) return null;
    var tiles = spec.tiles.filter(function (t) {
      return t && /^(kpi|line|bars|table)$/.test(t.kind) && Number.isInteger(t.query_index) && typeof queries[t.query_index] === 'string';
    }).slice(0, 6).map(function (t) { return Object.assign({}, t, { title: String(t.title || '').slice(0, 60), sql: queries[t.query_index] }); });
    return tiles.length ? { title: String(spec.title || 'Dashboard').slice(0, 80), tiles: tiles } : null;
  }
  function reportTitle(question) {
    var name = String(question || '').trim().replace(/\s+/g, ' ')
      .replace(/^(?:please\s+)?(?:show me|give me|make me|build me|what is|what's)\s+/i, '')
      .replace(/[?!.]+$/, '').trim();
    return name ? name.charAt(0).toUpperCase() + name.slice(1, 120) : 'Saved report';
  }
  async function saveReport(a) {
    if (a.saved.reportId) return a.saved.reportId;
    var tileSql = a.tiles ? a.tiles.tiles.map(function (x) { return x.tile.sql; }) : null;
    var sql = tileSql ? tileSql[0] : ASK().pictureQuery(a.res);
    if (!sql) throw new Error('This answer has no query to save.');
    // A report title names the question, never the assistant's next-step copy.
    var title = a.tiles ? a.tiles.title.slice(0, 120) : reportTitle(a.q);
    var date = S.preview && window.SiloReportDateFreeze
      ? window.SiloReportDateFreeze.forAutoSave(tileSql || [sql], a.q) : { plan: null, fixed: false };
    if (!a.tiles && date.plan && !/^\d{4}-\d{2}-\d{2}$/.test(date.plan.parameters[0].default)) {
      // A rolling report title must not carry yesterday's literal date range.
      title = reportTitle(a.q);
    }
    var report = {
      title: title, question: a.q, answer: a.res.answer.slice(0, 20000),
      queries_run: date.plan ? date.plan.queries : (tileSql || [sql]),
      visibility: 'private', source: 'ask_silo'
    };
    if (date.plan) report.parameters = date.plan.parameters;
    // The whole tile set is the report: one statement per tile, in order, and
    // how each is drawn. Keep and Every Monday re-read ALL of it.
    if (a.tiles) report.builder_config = { canvas_tiles: tileSpec(a.tiles) };
    var r = await S.db.from('silo_chat_saved_reports').insert(report).select('id').single();
    if (r.error) throw new Error(r.error.message || 'Not saved');
    a.saved.reportId = r.data.id;
    a.saved.title = title;
    a.saved.reportSql = date.plan ? date.plan.queries[date.plan.queries.length - 1] : (tileSql ? tileSql[tileSql.length - 1] : sql);
    a.saved.reportQueries = date.plan ? date.plan.queries : (tileSql || [sql]);
    a.saved.reportParameters = date.plan ? date.plan.parameters : null;
    a.saved.reportDateFixed = date.fixed;
    return r.data.id;
  }
  async function keepAsk(a) {
    // the table refuses a 25th row (its insert policy), so the page never holds more than it loads
    if (S.kept.length >= KEPT_MAX) throw new Error('Today keeps ' + KEPT_MAX + ' answers. Take one off first.');
    var id = await saveReport(a);
    var area = a.lit[0] || (S.drill && S.drill.check ? areaOf(S.entries[S.drill.check] || { check: { area_key: null } }) : null);
    if (area && !isArea(area)) area = null;
    var r = await S.db.from('silo_today_kept').insert({ company_entity_id: S.company.id, report_id: id, area_key: area,
      title: a.saved.title }).select('id, report_id, area_key, title, created_at').single();
    if (r.error) throw new Error(r.error.message || 'Not kept');
    var k = Object.assign({ sql: a.saved.reportSql, parameters: a.saved.reportParameters, reportOwner: S.userId,
      tiles: a.tiles ? keptTiles(tileSpec(a.tiles), a.saved.reportQueries) : null }, r.data);
    S.kept.unshift(k);
    S.keptData[k.id] = a.tiles ? { tiles: a.tiles, at: Date.now() } : { rows: a.rows, plan: a.plan, at: Date.now() };
    a.saved.kept = k.id;
  }
  async function scheduleAsk(a) {
    var E = window.SiloReportEmailSchedule;
    if (!E) throw new Error('Scheduling is not available on this page.');
    var id = await saveReport(a);
    var tz = await E.companyTimezone(S.db);
    await E.saveSchedule(S.db, { company_entity_id: S.company.id, created_by: S.userId, name: a.saved.title,
      target_kind: 'report', report_id: id, cadence_preset: 'monday_0700', timezone: tz.name,
      recipients: [{ kind: 'profile', id: S.userId }], is_active: true,
      // a dashboard mails every tile, not the report's default statement
      ...(a.tiles ? { query_indices: a.tiles.tiles.map(function (x, i) { return i; }) } : {}) });
    a.saved.monday = true;
  }
  function saving(a, key, fn, btn) {
    if (a.saved[key] || a.acts[key] === 'busy') return;
    a.acts[key] = 'busy';
    if (btn) btn.disabled = true;
    fn(a).then(function () { a.acts[key] = 'done'; if (key === 'pinned') a.saved.pinned = true; render(); },
      function (e) {
        a.acts[key] = null;
        var m = String((e && e.message) || e);
        status(/row-level security|permission/i.test(m) && key === 'monday'
          ? 'Only a workspace admin can schedule an email.' : 'Not saved: ' + m, 'neg');
        render();
      });
  }

  /* One source, in words: what it is and what came of reading it. */
  function sourceLine(x) {
    var li = el('li', 'tc-src tc-src--' + x.state);
    var mark = el('span', 'tc-src-mark', x.state === 'checking' ? '' : x.state === 'read' ? '✓' : '!');
    mark.setAttribute('aria-hidden', 'true');
    if (x.state === 'checking') mark.appendChild(el('span', 'tc-spin'));
    li.appendChild(mark);
    li.appendChild(el('span', 'tc-src-name', x.label));
    var at = x.at ? new Date(x.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
    li.appendChild(el('span', 'tc-src-state', x.state === 'checking' ? 'Checking…'
      : x.state === 'unavailable' ? 'Couldn’t be read'
      : (x.state === 'partial' ? 'Partly read' : x.empty ? 'Nothing matched' : 'Read') + (at ? ' ' + at : '')));
    return li;
  }
  /* While SILO reads: only sources it has really asked for. */
  function liveSources(host, list) {
    host.textContent = '';
    (list || []).forEach(function (x) { host.appendChild(sourceLine(x)); });
    host.hidden = !host.children.length;
  }
  /* What the answer read. An answer from before the server kept the list says
   * what its own statements show. */
  function checkedSources(a) {
    if (a.res.checked) return a.res.checked;
    var out = [], good = a.res.good || [];
    (a.res.queries || []).forEach(function (q, i) {
      tablesIn(q).forEach(function (t) {
        var noun = String((S.sources && S.sources[t] && S.sources[t].nouns) || '');
        var label = noun ? noun.charAt(0).toUpperCase() + noun.slice(1) : 'Other SILO records';
        var had = out.filter(function (x) { return x.label === label; })[0];
        if (!had) out.push(had = { label: label, state: 'unavailable', empty: false, at: null });
        if (good.indexOf(i) >= 0) had.state = 'read';
      });
    });
    return out;
  }
  function showSources(a) {
    var checked = checkedSources(a);
    var reports = (a.res.reports || []).filter(function (r) { return r && typeof r.title === 'string'; });
    var web = (a.res.sources || []).map(function (source) {
      var uri;
      try { uri = new URL(source.url); } catch (e) { return null; }
      return uri.protocol === 'https:' || uri.protocol === 'http:' ? { href: uri.href, title: source.title || uri.hostname } : null;
    }).filter(Boolean);
    var n = checked.length + reports.length + web.length;
    if (!n) return null;
    var missed = checked.concat(reports.map(function (r) { return { state: r.status === 'partial' ? 'partial' : 'read' }; }))
      .filter(function (x) { return x.state !== 'read'; }).length;
    var work = el('details', 'tc-ask-work');
    // Today redraws when a check answers or the window turns: opened stays open.
    work.open = !!a.sourcesOpen;
    work.addEventListener('toggle', function () { a.sourcesOpen = work.open; });
    var head = el('summary', null, 'Sources checked · ' + n);
    if (missed) head.appendChild(el('span', 'tc-src-missed', missed + ' not fully read'));
    work.appendChild(head);
    var list = el('ul', 'tc-srcs');
    checked.forEach(function (x) { list.appendChild(sourceLine(x)); });
    reports.forEach(function (r) { list.appendChild(sourceLine({ label: r.title, state: r.status === 'partial' ? 'partial' : 'read' })); });
    web.forEach(function (w) {
      var li = el('li', 'tc-src');
      var link = el('a', 'tc-src-name', w.title);
      link.href = w.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
      li.appendChild(link);
      list.appendChild(li);
    });
    work.appendChild(list);
    if (a.lit.length) {
      var areas = el('div', 'tc-scope');
      a.lit.forEach(function (k) {
        var b = el('button', 'tc-scope-f', 'Open ' + areaLabel(k));
        b.type = 'button';
        b.addEventListener('click', function () { pressArea(k); });
        areas.appendChild(b);
      });
      work.appendChild(areas);
    }
    return work;
  }
  /* Keeping or passing on an answer: small, together, and quieter than it. */
  var ACT_ICONS = {
    Save: ['M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z'],
    Schedule: ['M8 2v4M16 2v4M3 10h18', 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z'],
    Share: ['M12 15V3M8 7l4-4 4 4', 'M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7']
  };
  function answerAct(label, fn, hint) {
    var b = el('button', 'bcn-btn bcn-btn--ghost tc-act');
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.title = hint || label;
    b.appendChild(strokeIcon('tc-act-ico', ACT_ICONS[label]));
    b.appendChild(el('span', 'tc-act-word', label));
    b.addEventListener('click', fn);
    return b;
  }
  function appendOriginalProposal(host, turn) {
    if (typeof turn?.proposal !== 'string' || !turn.proposal) return;
    var details = el('details', 'tc-more tc-original-proposal');
    details.appendChild(el('summary', null, 'Original proposal · before approval'));
    var body = el('article', 'tc-beacon-answer tc-prior-answer tc-receipt-original-answer');
    if (window.SiloAnswerFormat) window.SiloAnswerFormat.fill(body, turn.proposal);
    else body.textContent = turn.proposal;
    details.appendChild(body);
    host.appendChild(details);
  }
  function beaconTranscript(previous, A) {
    var thread = el('section', 'tc-ask-thread');
    thread.setAttribute('aria-label', 'Previous messages');
    previous.forEach(function (m, i) {
      var reply = previous[i + 1];
      if (m.role !== 'user' || !reply || reply.role !== 'assistant') return;
      var turn = el('section', 'tc-ask-turn');
      turn.appendChild(el('h3', 'tc-ask-prior-question', m.content));
      var author = el('div', 'tc-prior-author');
      var mark = el('img', 'tc-prior-mark');
      mark.src = '/assets/silo-icon.png';
      mark.alt = '';
      mark.width = 18;
      mark.height = 18;
      author.appendChild(mark);
      author.appendChild(el('span', null, 'SILO'));
      turn.appendChild(author);
      var cached = formattedPriorAnswers.get(reply);
      if (cached) turn.appendChild(cached.cloneNode(true));
      else {
        var body = el('article', 'tc-beacon-answer tc-prior-answer');
        if (window.SiloAnswerFormat) window.SiloAnswerFormat.fill(body, reply.content);
        else body.textContent = A.plain(reply.content);
        if (reply.content.length >= BEACON_REPLY_MAX) body.appendChild(el('p', 'tc-muted', 'Earlier answers are kept up to 4,000 characters.'));
        // Cache only sanitized rich markup. Plain fallback can upgrade when
        // the formatting scripts arrive; cached entries have no live handlers.
        if (body.classList.contains('tc-answer--markdown')) formattedPriorAnswers.set(reply, body.cloneNode(true));
        turn.appendChild(body);
      }
      appendOriginalProposal(turn, reply);
      thread.appendChild(turn);
    });
    return thread;
  }
  function wantsMcpSetup(question) {
    return /\b(?:mcp|connectors?)\b/i.test(question) ||
      /\b(?:connect|set up|add|install|reconnect)\b.{0,60}\b(?:connector|integration|tool|app|server|slack|linear|jira|asana|notion|gmail)\b/i.test(question);
  }
  var SIGN_IN_BACK_MS = 15 * 60 * 1000;
  /* The app an answer needs, signed in to from the answer. The page leaves for
   * the vendor and comes back to it; what was asked is kept with the answer. */
  function signInRow(a) {
    var app = a.res.signIn;
    var row = el('div', 'tc-row tc-sign-in');
    row.setAttribute('data-sign-in', app.connection_id);
    var go = primary('Sign in to ' + app.label, function () { void startAppSignIn(a); });
    go.setAttribute('aria-haspopup', 'dialog');
    row.appendChild(go);
    if (!app.only && !app.answered) row.appendChild(ghost('Answer without it', function () { askAgain(a, true); }));
    return row;
  }
  // Still on this page, the question keeps the draft, board or list it is about.
  function askAgain(a, skip) {
    if (S.ask !== a) return;
    forgetSignInTurn();
    ask(a.q, a.buildRevision ? { build: a.buildRevision } : a.artifactRevision, skip, a.sent, a.about);
    if (S.ask && S.ask !== a) S.ask.prior = a.prior || null;
  }
  function forgetSignInTurn() {
    var last = S.askLog[S.askLog.length - 1];
    if (last && last.sign_in) S.askLog = S.askLog.slice(0, -2);
  }
  async function startAppSignIn(a) {
    var app = a.res.signIn;
    app.pressed = Date.now();
    if (a.replyTurn) a.replyTurn.sign_in = app;
    saveBeaconThread();
    // The dialog says what is happening, and holds the form for an app that
    // connects with a key instead.
    await openBeaconTools(false);
    var tools = beaconTools;
    if (!tools || !tools.dialog.open) { app.pressed = 0; saveBeaconThread(); return; }
    tools.waiting = a;
    // Closed without signing in: a later sign-in is not this one's.
    tools.dialog.addEventListener('close', function () {
      app.pressed = 0;
      if (tools.waiting === a) tools.waiting = null;
      saveBeaconThread();
    }, { once: true });
    if (await tools.ready) await tools.mcp.signIn(app.connection_id, app.label);
  }
  /* A connection that takes a key was given a new one: there is no trip to the
   * vendor to come back from, so the answer waiting on it goes on from here. */
  function keySaved(id) {
    var a = beaconTools && beaconTools.waiting;
    var app = a && a.res.signIn;
    if (!app || app.connection_id !== id || S.ask !== a) return;
    beaconTools.dialog.close();
    // An answer restored from a saved chat no longer has what it was about.
    if (app.only || (app.stay && (a.fromChat || a.restored))) signedIn(a.q, app.label + ' has a new key.');
    else askAgain(a);
  }
  function signedIn(q, words) {
    forgetSignInTurn();
    var done = { role: 'assistant', content: words };
    S.ask = { q: q, phase: 'done', connected: true, res: { ok: true, answer: words, queries: [], good: [], actions: [] },
      previous: S.askLog.slice(), at: Date.now(), lit: [], saved: {}, acts: {}, replyTurn: done };
    S.askLog.push({ role: 'user', content: q }, done);
    go('ask', null);
    saveBeaconThread();
  }
  /* Back from a sign-in this page started: the question runs, once. False
   * leaves the return to the tools dialog, which says what went wrong. */
  function resumeAfterSignIn(back) {
    var last = S.askLog[S.askLog.length - 1], asked = S.askLog[S.askLog.length - 2];
    var app = last && last.sign_in;
    if (!app || !app.pressed || !asked) return false;
    var fresh = Date.now() - app.pressed < SIGN_IN_BACK_MS;
    app.pressed = 0;
    saveBeaconThread();
    if (!fresh || back.has('mcp_error') || back.get('mcp_connected') !== app.connection_id) return false;
    var url = new URL(window.location.href);
    url.searchParams.delete('mcp_connected');
    window.history.replaceState(window.history.state, '', url.toString());
    S.ask = null;
    if (app.only || app.stay) signedIn(asked.content, app.label + ' is connected.');
    else { forgetSignInTurn(); ask(asked.content); }
    return true;
  }
  var beaconTools;
  async function openBeaconTools(directory) {
    if (!S.preview) return;
    if (!beaconTools) {
      var dialog = el('dialog', 'tc-map-dialog tc-beacon-tools');
      dialog.setAttribute('aria-label', 'Tools SILO can use');
      var title = el('header', 'tc-beacon-tools-head');
      title.appendChild(el('h2', null, 'Tools SILO can use'));
      title.appendChild(ghost('Close', function () { dialog.close(); }));
      dialog.appendChild(title);
      var status = el('p', 'tc-muted', 'Loading your tools…');
      status.setAttribute('role', 'status');
      dialog.appendChild(status);
      var host = el('div');
      host.hidden = true;
      dialog.appendChild(host);
      document.body.appendChild(dialog);
      var tool = window.SiloMcpConnect;
      if (tool) tool.fillPanel(host);
      var mcp = tool ? tool({ db: S.db, host: host, from: 'beacon', onKeySaved: keySaved, setStatus: function (message, kind) {
        // This page has no status bar: how a sign-in ended is said in here.
        var line = host.querySelector('[data-mcp-say]');
        if (!line) return;
        line.textContent = message || '';
        line.hidden = !message;
        line.className = 'mcp-say' + (kind ? ' mcp-say--' + kind : '');
      } }) : null;
      var ready = mcp ? mcp.mount().then(function (on) {
        status.textContent = on ? '' : 'Outside tools aren’t enabled in this workspace.';
        status.hidden = !!on;
        return on;
      }).catch(function () {
        host.hidden = true;
        status.textContent = 'Couldn’t load your tools. Close this and try again.';
        return false;
      }) : Promise.resolve(false);
      if (!mcp) status.textContent = 'Tool setup couldn’t load. Refresh and try again.';
      beaconTools = { dialog: dialog, mcp: mcp, ready: ready };
      dialog.addEventListener('close', function () {
        if (!status.hidden) { dialog.remove(); beaconTools = null; }
      });
    }
    var current = beaconTools;
    if (!current.dialog.open) current.dialog.showModal();
    if (await current.ready && directory && current.dialog.open) current.mcp.openDirectory();
  }
  /** The answer in one sentence, when it opens with one, set as its headline. */
  function leadSentence(answer) {
    var p = answer.firstElementChild, n = p && p.tagName === 'P' ? p.firstChild : null, said = null;
    if (!n) return;
    if (n.nodeType === 1 && n.tagName === 'STRONG' && /[.!?]$/.test(n.textContent.trim())) said = n;
    if (n.nodeType === 3) {
      // Ends at a full stop followed by a new sentence, not at "3.4" or "vs."
      var m = /^.*?[a-z0-9%)][.!?](?=\s+[A-Z0-9$]|\s*$)/.exec(n.textContent);
      if (m && !/\b(?:vs|inc|co|corp|ltd|no|st|mr|ms|dr|approx|est|avg|min|max|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|e\.g|i\.e)\.$/i.test(m[0])) { n.splitText(m[0].length); said = el('strong'); n.replaceWith(said); said.append(n); }
    }
    if (!said || said.textContent.length < 12 || said.textContent.length > 110) return;
    said.classList.add('tc-said');
    if (said.textContent.length > 58) said.classList.add('tc-said--long');
  }
  function focusAsk(a, beside) {
    var A = ASK();
    var box = el('div', 'tc-focus-ask');
    box.setAttribute('data-ask', a.phase);
    if (a.phase === 'done') a.shown = true;
    // A follow-up keeps the answer it came from one press away, drawn as it
    // was (its board, its rows), never asked again.
    if (beside) {
      box.classList.add('tc-focus-ask--beside');
      var shut = el('button', 'tc-beside-x', '×');
      shut.type = 'button';
      shut.setAttribute('aria-label', 'Close this answer');
      shut.addEventListener('click', closeBeside);
      box.appendChild(shut);
    } else if (S.preview && a.prior && a.prior.phase === 'done') {
      var nav = el('div', 'tc-row tc-ask-nav');
      nav.appendChild(back());
      var up = el('button', 'tc-back', '← ' + String((a.prior.res && a.prior.res.tiles && a.prior.res.tiles.title) || a.prior.q).slice(0, 60));
      up.type = 'button';
      up.setAttribute('data-ask-prior', '');
      up.addEventListener('click', function () { S.ask = a.prior; go('ask', null); });
      nav.appendChild(up);
      box.appendChild(nav);
    } else box.appendChild(back());
    if (S.preview && !beside && a.previous && a.previous.length) {
      var thread = beaconTranscript(a.previous, A);
      if (thread.children.length) box.appendChild(thread);
    }
    var c = ctx('ask', 'You asked “' + (a.q.length > 90 ? a.q.slice(0, 89) + '…' : a.q) + '”');
    if (S.preview && a.previous && a.previous.length) c.setAttribute('data-current-question', '');
    if (S.preview) c.dataset.asked = a.q;
    box.appendChild(c);
    if (a.about && a.about.said) { var on = el('p', 'tc-about-of', a.about.said); on.setAttribute('data-about-of', ''); box.appendChild(on); }
    if (a.phase === 'done' && a.moved && a.moved.length) {
      var moved = el('p', 'tc-about-moved', a.moved.slice(0, 3).map(function (m) {
        var said = function (v) { return v === null ? 'blank' : m.money && !isNaN(Number(v)) ? Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : v; };
        return m.what.charAt(0).toUpperCase() + m.what.slice(1) + ' is now ' + said(m.now) + ', was ' + said(m.was);
      }).join('. ') + '.');
      moved.setAttribute('data-about-moved', '');
      box.appendChild(moved);
    }
    if (box.children.length === 2) c.classList.add('tc-ctx--beside');
    var row = el('div', 'tc-row');
    if (a.phase === 'reading') {
      box.appendChild(el('h2', 'tc-headline tc-shimmer', a.revisingEditor ? 'Updating your draft…' : 'SILO is reading the business…'));
      var sh = el('div', 'tc-sheet tc-sheet--busy');
      sh.appendChild(S.preview ? miniRing(true) : el('span', 'tc-spin'));
      sh.appendChild(el('span', null, a.revisingEditor ? 'Your current draft stays here while SILO prepares the revision.' : S.preview ? 'Reading your question…'
        : 'Asking across ' + S.areas.length + ' areas. Answers that run deep take a minute.'));
      box.appendChild(sh);
      if (S.preview) {
        var asked = el('ul', 'tc-srcs');
        asked.setAttribute('data-live-sources', '');
        asked.setAttribute('aria-label', 'Sources');
        liveSources(asked, a.live);
        sh.hidden = !!a.live;
        box.appendChild(asked);
      }
      row.appendChild(ghost('Stop', function () {
        S.ask = null;
        if (beside) closeBeside();
        else if (a.revisingEditor) { S.privateBuild = a.revisingEditor; go('private-build', null); }
        else go('story', null);
        // Not sent yet: there is nothing running to end.
        if (!a.requestId) return status('Stopped.', 'info', 3000);
        void ASK().stop({ db: S.db, companyId: S.company && S.company.id, requestId: a.requestId }).then(function (ok) {
          status(ok ? 'Stopped. Anything already started will still finish.' : 'Could not stop SILO. It may still finish this one.', ok ? 'info' : 'warn', 6000);
        });
      }));
      box.appendChild(row);
      if (a.revisingEditor?.editorRoot) {
        var current = el('div', 'tc-canvas-build');
        // Keep the exact DOM and unsaved values visible, but don't let a
        // concurrent edit race the snapshot being revised.
        current.inert = true;
        current.appendChild(a.revisingEditor.editorRoot);
        box.appendChild(current);
      }
      return box;
    }
    if (a.phase === 'failed') {
      box.appendChild(headline(a.res && a.res.notSent ? a.res.error : 'That could not be answered: ' + ((a.res && a.res.error) || 'unknown error'), null));
      if (a.res && a.res.retryable !== false) row.appendChild(primary('Ask again', function () { ask(a.q, a.artifactRevision, false, null, a.about); }));
      row.appendChild(ghost(a.revisingEditor ? 'Back to previous work' : 'Close', function () {
        S.ask = null;
        if (beside) closeBeside();
        else if (a.revisingEditor) { S.privateBuild = a.revisingEditor; go('private-build', null); }
        else go('story', null);
      }));
      box.appendChild(row);
      return box;
    }
    var parts = A.split(a.res.answer);
    // Resize the workspace only when its actual evidence is ready. No extra
    // reads and no wait before drawing the text or an approval.
    // A dashboard is laid out full width under its headline; a single chart
    // sits beside the answer.
    var visual = S.preview && !a.picturePending && !(a.res.actions || []).length && !a.tiles && !a.build &&
      (a.plan && !a.rowsError && /^(bars|platform_spend)$/.test(a.plan.kind));
    if (S.preview && (a.tiles || a.build)) box.classList.add('tc-ask-board');
    var main = visual ? el('div', 'tc-answer-main') : box;
    if (visual) {
      box.classList.add('tc-ask-split');
      box.appendChild(main);
    }
    if (S.preview) {
      if (!a.build) main.appendChild(el('h2', 'tc-headline tc-ask-heading' + (a.tiles ? '' : ' tc-ask-heading--own'), a.tiles ? a.tiles.title : 'SILO’s answer'));
      var answer = el('article', 'tc-beacon-answer');
      answer.setAttribute('data-current-beacon-answer', '');
      // A build says itself what changed; only what it cannot say is left.
      var said = a.build ? a.res.answer.replace(/^Here is (?:the build|the new build|your build)\b[^.]*\.\s*(?:Your saved version has not changed\.|It is not saved yet\.)?\s*/, '') : a.res.answer;
      if (window.SiloAnswerFormat) window.SiloAnswerFormat.fill(answer, said);
      else answer.textContent = said;
      if (a.build) answer.classList.add('tc-build-said'); else leadSentence(answer);
      if (said) main.appendChild(answer);
      appendOriginalProposal(main, a.replyTurn);
      if (a.build && window.SiloBuilds) {
        main.classList.add('tc-build-answer');
        var holder = el('div', 'tc-canvas-build');
        holder.setAttribute('data-canvas-build', '');
        if (a.buildMissed) holder.appendChild(el('p', 'tc-muted', 'No change came back. Your build is as it was.'));
        mountBuild(holder, a);
        main.appendChild(holder);
      }
      var artifact = !a.build && (a.res.trackerDraft || (a.artifactRevision && a.artifactRevision.context));
      if (artifact && window.SiloBeaconTrackers) {
        main.classList.add('tc-build-answer');
        var build = el('div', 'tc-canvas-build');
        build.setAttribute('data-canvas-build', '');
        if (!a.res.trackerDraft) build.appendChild(el('p','tc-muted','No revised build came back. Your previous draft is still here.'));
        attachArtifact(build, a, artifact, function () { go('story', null); });
        main.appendChild(build);
      }
      if (a.nativeSkill) {
        var skillOpen = primary(a.nativeSkill.id === 'purchase_order_draft'
          ? 'Open purchase order draft' : a.nativeSkill.id === 'payment_request_draft' ? 'Review this bill' : 'Review this update', function () {
          if (stillViewing(a) || besideNow() === a) openCanvasNativeWork(a.nativeSkill, null, true);
        });
        main.appendChild(skillOpen);
        return box;
      }
      if (a.res.signIn) main.appendChild(signInRow(a));
      else if (wantsMcpSetup(a.q) && !artifact && !a.connected) {
        var help = el('div', 'tc-ask-tool-setup');
        help.appendChild(el('p', null, 'Want to use an outside tool? Choose an app or add your own server. Only connect if you need it.'));
        var setup = ghost('Connect a tool', function () { openBeaconTools(true); });
        setup.setAttribute('aria-haspopup', 'dialog');
        help.appendChild(setup);
        main.appendChild(help);
      }
    } else box.appendChild(headline(parts.lead || 'SILO answered.', parts.rest[0] && parts.rest[0].length < 220 ? parts.rest[0] : null));
    if (a.restored) {
      main.appendChild(el('p', 'tc-muted tc-ask-restored', 'Previous answer restored. Ask a follow-up to refresh its sources or prepare an action.'));
      return box;
    }
    // The engine drafted something a connected tool or SILO can carry out:
    // that is the press. Otherwise the answer itself is what can be kept.
    // A build the answer made holds its own actions (row reviews); a board
    // answer drawn as a build keeps the approval it proposed.
    var isArtifactAnswer = S.preview && (a.res.trackerDraft || a.artifactRevision || (a.build && (a.res.build || a.buildRevision)));
    var acts = isArtifactAnswer ? [] : (a.res.actions || []);
    var cardEl = null, mailPreview = false;
    acts.slice(0, 1).forEach(function (act) {
      var st = a.acts['card:' + act.id];
      if (st && st.state === 'done') {
        if (S.preview) appendBeaconReceipt(box, st, 'tc-done-state', '✓ ');
        else box.appendChild(el('div', 'tc-done-state', '✓ ' + (st.message || 'Confirmed.')));
        return;
      }
      if (st && beaconReceiptBlocksRepeat(st.state)) {
        appendBeaconReceipt(box, st, 'tc-reopened');
        return;
      }
      if (st && st.state === 'failed') box.appendChild(el('div', 'tc-reopened tc-reopened--bad', 'Not done: ' + st.error));
      var plainMail = beaconGmailDraft(act);
      var mail = plainMail ? { node: plainMail, label: 'Send from Gmail' } : beaconMailFields(act);
      mailPreview = !!mail;
      cardEl = mail ? mail.node : draftSheet(act);
      var lab = act.kind === 'native_task' ? 'Save task to SILO' :
        mail ? mail.label : (act.to && act.via ? 'Send from ' + act.via : 'Approve');
      var p = primary(st && st.state === 'running' ? 'Carrying it out…' : lab, function () { runCard(a, act); });
      if (st && st.state === 'running') p.disabled = true;
      p.appendChild(el('kbd', null, '↵'));
      if (mail) {
        var footer = el('div', 'tc-row tc-email-actions');
        footer.appendChild(p);
        mail.node.appendChild(footer);
      } else row.appendChild(p);
    });
    var picking = !isArtifactAnswer && a.res.choice;
    if (picking) {
      var pick = el('div', 'tc-row tc-choice');
      pick.setAttribute('data-choice', '');
      pick.setAttribute('role', 'group');
      if (a.res.choice.question) pick.setAttribute('aria-label', a.res.choice.question);
      a.res.choice.options.forEach(function (o) {
        var b = ghost(o.label, function () { submitCanvasQuestion(o.ask); });
        b.setAttribute('data-choice-option', '');
        pick.appendChild(b);
      });
      main.appendChild(pick);
    }
    var sql = a.tiles || picking ? null : A.pictureQuery(a.res);
    var keep = el('div', 'tc-acts');
    keep.setAttribute('role', 'group');
    keep.setAttribute('aria-label', 'This answer');
    if (sql && !a.rowsError && !isArtifactAnswer && S.preview && window.SiloBuilds) {
      // On the canvas an answer is kept one way: as a build (Save, Schedule).
      var saveB = answerAct('Save', function () { answerToBuild(a, sql, 'save'); });
      saveB.setAttribute('data-build-from-answer', '');
      // Enter presses it, unless something is waiting for approval.
      if (!acts.length) saveB.setAttribute('data-primary', '');
      keep.appendChild(saveB);
      var schedB = answerAct('Schedule', function () { answerToBuild(a, sql, 'schedule'); });
      schedB.setAttribute('data-build-schedule-answer', '');
      keep.appendChild(schedB);
    } else if (sql && !a.rowsError && !isArtifactAnswer) {
      var keepB = (acts.length ? ghost : primary)(a.saved.kept ? '✓ On Today' : 'Keep on Today', function () { saving(a, 'kept', keepAsk, keepB); });
      keepB.setAttribute('data-keep', '');
      if (a.saved.kept) keepB.disabled = true;
      row.appendChild(keepB);
      var mon = ghost(a.saved.monday ? '✓ Every Monday 7:00' : 'Every Monday 7:00', function () { saving(a, 'monday', scheduleAsk, mon); });
      mon.setAttribute('data-monday', '');
      if (a.saved.monday) mon.disabled = true;
      row.appendChild(mon);
      var pin = ghost(a.saved.pinned ? '✓ In Reports' : (S.preview ? 'Save report' : 'Pin to Reports'), function () { saving(a, 'pinned', saveReport, pin); });
      pin.setAttribute('data-pin', '');
      if (a.saved.pinned) pin.disabled = true;
      row.appendChild(pin);
      if (S.preview && a.saved.pinned && a.saved.reportId) {
        row.appendChild(ghost(a.saved.reportParameters ? 'Open report · Dates adjustable' :
          a.saved.reportDateFixed ? 'Open report · Dates fixed' : 'Open report', null,
          '/v3/dashboard.html?report=' + encodeURIComponent(a.saved.reportId)));
      }
    }
    if (S.preview && window.SiloBeaconAvailableActions?.isQuestion(a.q)) {
      var all = ghost('Everything SILO can do', function () { openActionChoices(); });
      all.setAttribute('data-all-actions', '');
      row.appendChild(all);
    }
    if (!mailPreview && !isArtifactAnswer && !picking && !a.res.signIn && !a.connected) {
      var toSomeone = function () {
        var inp = S.root.querySelector('.tc-cmd input');
        if (inp) { inp.value = 'Email this answer to '; inp.focus(); }
      };
      var send = S.preview ? answerAct('Share', toSomeone, 'Send to someone') : ghost('Send to someone', toSomeone);
      send.setAttribute('data-send', '');
      (S.preview ? keep : row).appendChild(send);
    }
    var board = S.preview && a.tiles && !isArtifactAnswer;
    if (row.children.length && !board) main.appendChild(row);
    if (keep.children.length && !board) main.appendChild(keep);

    var ev = el('div', 'tc-sheet tc-sheet--story tc-sheet--ask');
    if (cardEl) ev.appendChild(cardEl);
    if (!S.preview && (a.lit.length || a.res.queries.length)) {
      var how = el('div', 'tc-scope');
      a.lit.forEach(function (k) {
        var b = el('button', 'tc-scope-f bcn-mono', areaLabel(k));
        b.type = 'button';
        b.addEventListener('click', function () { pressArea(k); });
        how.appendChild(b);
      });
      how.appendChild(el('span', 'tc-scope-k bcn-mono', a.res.queries.length + (a.res.queries.length === 1 ? ' read' : ' reads')));
      ev.appendChild(how);
    }
    if (a.build) { /* the build draws its own figures */ }
    else if (a.picturePending) {
      var loadingEvidence = el('div', 'tc-muted', 'Loading the evidence…');
      loadingEvidence.setAttribute('role', 'status');
      ev.appendChild(loadingEvidence);
    } else if (a.tiles) tilesInto(ev, a.tiles);
    else if (a.rowsError) ev.appendChild(el('div', 'tc-muted', 'The picture could not be read: ' + a.rowsError));
    else if (a.plan && a.plan.kind !== 'none') { W = window.innerWidth > 760 ? 640 : 380; ev.appendChild(askPicture(a.plan, a.rows)); }
    var rest = parts.rest.slice(parts.rest[0] && parts.rest[0].length < 220 ? 1 : 0);
    if (!S.preview && rest.length) {
      var more = el('details', 'tc-more');
      more.appendChild(el('summary', null, 'Full answer'));
      rest.slice(0, 12).forEach(function (p) { more.appendChild(el('p', null, p)); });
      ev.appendChild(more);
    }
    var read = S.preview && showSources(a);
    if (read) ev.appendChild(read);
    if (ev.children.length) box.appendChild(ev);
    if (board) {
      // What to do from the board, then keeping it.
      var next = el('div', 'tc-row tc-board-next');
      (a.tiles.next || []).forEach(function (n, i) {
        var b = (i ? ghost : primary)(n.label, function () { submitCanvasQuestion(n.ask); });
        b.setAttribute('data-board-next', '');
        next.appendChild(b);
      });
      if (next.children.length) box.appendChild(next);
      if (row.children.length) { row.classList.add('tc-board-keep'); box.appendChild(row); }
      if (keep.children.length) box.appendChild(keep);
    }
    return box;
  }
  function captureBeaconApprovalScope() {
    return { company: S.company?.id, actor: S.userId };
  }
  function unchangedBeaconApprovalView(scope) {
    return !!(scope?.company && scope.actor && S.company?.id === scope.company && S.userId === scope.actor);
  }
  function unusableBeaconApprovalScope(scope, result) {
    if (!unchangedBeaconApprovalView(scope)) return;
    Object.assign(result, { state: 'unconfirmed',
      message: 'SILO could not verify this workspace for the result. Reload and check action history before trying again.' });
    render();
  }
  async function verifiedBeaconApprovalScope(scope) {
    if (!scope?.company || !scope.actor || S.company?.id !== scope.company || S.userId !== scope.actor) return false;
    try {
      var actual = await purchaseStepWorkspace();
      return actual?.id === scope.company && S.company?.id === scope.company && S.userId === scope.actor;
    } catch (e) { return false; }
  }
  function beaconReceiptBlocksRepeat(state) {
    return ['partial', 'replayed', 'unconfirmed', 'sent_not_recorded'].includes(state);
  }
  function beaconReceiptUrl(raw) {
    if (typeof raw !== 'string' || raw.length > 1024) return null;
    try {
      var url = new URL(raw);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
    } catch (e) { return null; }
  }
  function appendBeaconReceipt(host, outcome, className, prefix, suffix) {
    var said = outcome.message || 'Confirmed.';
    // The link is drawn once, as a link: not again as text beside it.
    if (outcome.externalUrl && said.indexOf(outcome.externalUrl) !== -1) {
      said = said.split(outcome.externalUrl).join('').replace(/[\s:]+\.?\s*$/, '').trim() + '.';
    }
    var row = el('div', className, (prefix || '') + said + (suffix || ''));
    if (outcome.externalUrl) {
      var site = '';
      try { site = new URL(outcome.externalUrl).hostname.replace(/^www\./, ''); } catch (e) { site = ''; }
      var link = el('a', 'tc-result-link', site ? 'Open in ' + site : 'Open the result');
      link.href = outcome.externalUrl; link.target = '_blank'; link.rel = 'noopener noreferrer';
      row.appendChild(link);
    }
    host.appendChild(row);
  }
  function nativeReceiptSummary(out) {
    // The native runner confirms the write but does not return an execution
    // timestamp. Neither the Ask turn time nor the browser clock proves when
    // it ran. Report the historical write, never the PO's current status.
    if (out.records === 1) {
      var row = Array.isArray(out.per_record) && out.per_record.length === 1 ? out.per_record[0] : null;
      var record = typeof row?.record === 'string' ? row.record.trim().slice(0, 220) : '';
      var value = typeof row?.value === 'string' ? row.value.trim().slice(0, 120) : '';
      if (row?.changed === true && record && value) return 'Changed ' + record + ' to ' + value + ' when the action ran.';
      return 'Changed one record when the action ran.';
    }
    return 'Changed ' + out.changed_records + ' records when the action ran.';
  }
  function beaconCardOutcome(act, result) {
    var out = result?.out;
    var exact = out?.action_id === act.id && BEACON_ACTION_ID.test(act.id);
    var msg = typeof out?.message === 'string' ? out.message.trim().slice(0, 1000) : '';
    if (exact && out.ok === false && out.status === 'failed' && out.outcome === 'sent_not_recorded'
        && typeof out.evidence === 'string' && out.evidence.trim()) {
      var sent = 'The email was sent, but SILO could not record it. Do not send it again.';
      var evidence = out.evidence.trim().slice(0, 160);
      var warning = sent + ' Send reference: ' + evidence + '.';
      return { state: 'sent_not_recorded', message: warning, history: warning };
    }
    if (exact && result.ok && out.ok === true && out.status === 'done'
        && !out.partial && (out.outcome === undefined || out.outcome === 'ok')) {
      if (out.replayed === true) {
        var replay = 'SILO had already recorded this action as completed. Nothing was run again. Check the record for its current state.';
        return { state: 'replayed', message: replay, history: replay };
      }
      var fullRecordWrite = out.outcome === 'ok' && Number.isSafeInteger(out.records) && out.records > 0
        && out.changed_records === out.records;
      if (act.kind !== 'record_write' || fullRecordWrite) {
        var summary = fullRecordWrite ? nativeReceiptSummary(out) : msg || 'The approved action was recorded as completed.';
        return { state: 'done', message: summary, history: 'Confirmed after your approval. ' + summary,
          externalUrl: act.kind !== 'record_write' ? beaconReceiptUrl(out.external_url) : null };
      }
    }
    if (exact && result.ok && out.ok === true && out.status === 'partial' && out.outcome === 'partial'
        && Number.isSafeInteger(out.records) && Number.isSafeInteger(out.changed_records)
        && out.changed_records > 0 && out.changed_records < out.records) {
      var partial = msg || 'Only part of the approved action was applied.';
      return { state: 'partial', message: partial, history: 'Partial result after your approval. ' + partial };
    }
    if (exact && out.ok === false && out.status === 'failed' && out.outcome === 'error' && out.changed_records === 0) {
      var failed = msg || 'No records were changed.';
      return { state: 'failed', error: failed, history: 'Approval did not complete the action. ' + failed };
    }
    var unconfirmed = 'SILO could not confirm the result. Check the record or action history before trying again.';
    return { state: 'unconfirmed', message: unconfirmed, history: unconfirmed };
  }
  function reconcileBeaconCard(a, act, outcome) {
    var turn = a.replyTurn;
    if (!turn || turn.action_id !== act.id) return;
    if (typeof turn.proposal !== 'string') turn.proposal = turn.content;
    turn.content = outcome.history;
    a.res.answer = outcome.history;
    formattedPriorAnswers.delete(turn);
    if (S.askLog.includes(turn)) saveBeaconThread();
  }
  async function runCard(a, act) {
    var k = 'card:' + act.id;
    if (a.acts[k] && (a.acts[k].state === 'running' || a.acts[k].state === 'done' ||
        beaconReceiptBlocksRepeat(a.acts[k].state))) return;
    var beacon = S.preview && a.replyTurn?.action_id === act.id;
    var thread = beaconThreadKey(), conversation = S.askConversationId;
    var approvalScope = beacon ? captureBeaconApprovalScope() : null;
    a.acts[k] = { state: 'running' };
    render();
    try {
      if (beacon && !await verifiedBeaconApprovalScope(approvalScope)) return unusableBeaconApprovalScope(approvalScope, a.acts[k]);
      var r = await callRun({ action_id: act.id });
      if (beacon) {
        var scoped = await verifiedBeaconApprovalScope(approvalScope);
        if (thread !== beaconThreadKey() || conversation !== S.askConversationId) return;
        if (!scoped) return unusableBeaconApprovalScope(approvalScope, a.acts[k]);
        a.acts[k] = beaconCardOutcome(act, r);
        reconcileBeaconCard(a, act, a.acts[k]);
        // The rows under the answer were read before the press: read them
        // again, so a record the action just changed shows its new state.
        if ((a.acts[k].state === 'done' || a.acts[k].state === 'partial') && a.pictureSql && S.ask === a) {
          render();
          try { a.rows = await runAny(a.pictureSql); a.plan = ASK().plan(a.rows, S.preview); a.rowsError = null; }
          catch (e) { a.rows = null; a.plan = null; a.rowsError = String((e && e.message) || e); /* never show the rows from before the change as current */ }
        }
      } else {
        if (!r.ok) throw new Error((r.out && (r.out.message || r.out.error)) || ('SILO answered ' + r.status));
        a.acts[k] = { state: 'done', message: r.out.message || null };
      }
    } catch (e) {
      if (beacon) {
        var scoped = await verifiedBeaconApprovalScope(approvalScope);
        if (thread !== beaconThreadKey() || conversation !== S.askConversationId) return;
        if (!scoped) return unusableBeaconApprovalScope(approvalScope, a.acts[k]);
        a.acts[k] = beaconCardOutcome(act, null);
        reconcileBeaconCard(a, act, a.acts[k]);
      } else {
        a.acts[k] = { state: 'failed', error: String((e && e.message) || e) };
      }
    }
    render();
  }

  /* ---------------------------------------------------- kept on Today */
  var KEPT_MAX = 24;
  async function loadKept() {
    S.kept = [];
    var r = await S.db.from('silo_today_kept').select('id, report_id, area_key, title, created_at')
      .order('created_at', { ascending: false }); // every own row, even past the cap (two tabs can race past it)
    if (r.error || !r.data || !r.data.length) return;
    var ids = r.data.map(function (k) { return k.report_id; });
    var rep = await S.db.from('silo_chat_saved_reports').select('id, title, created_by, visibility, queries_run, parameters, builder_config').in('id', ids);
    var sqlOf = {};
    ((rep && rep.data) || []).forEach(function (x) {
      var q = Array.isArray(x.queries_run) ? x.queries_run.filter(function (s) { return typeof s === 'string'; }) : [];
      var spec = x.builder_config && x.builder_config.canvas_tiles;
      sqlOf[x.id] = { sql: q[q.length - 1] || null, parameters: x.parameters, reportOwner: x.visibility === 'private' ? x.created_by : null, reportTitle: x.title,
        tiles: spec ? keptTiles(spec, q) : null };
    });
    // a kept row whose report holds no query still shows, so it can be taken off
    S.kept = r.data.map(function (k) {
      var report = sqlOf[k.report_id] || { sql: null };
      return Object.assign({}, report, k, { title: report.reportTitle || k.title });
    });
  }
  function runKeptAll() {
    if (!ASK()) return Promise.resolve();
    return Promise.all(S.kept.map(function (k) {
      if (k.tiles) {
        var model = { title: k.tiles.title, tiles: k.tiles.tiles.map(function (t) {
          var runnable = window.SiloReportParams ? window.SiloReportParams.substitute(t.sql, k.parameters, {}) : { sql: t.sql };
          return { tile: Object.assign({}, t, { sql: runnable.sql || t.sql }), error: runnable.error || null };
        }) };
        return readTiles(model).then(function () { S.keptData[k.id] = { tiles: model, at: Date.now() }; });
      }
      if (!k.sql) { S.keptData[k.id] = { error: 'Nothing to re-read: its report holds no query.', at: Date.now() }; return null; }
      var runnable = window.SiloReportParams ? window.SiloReportParams.substitute(k.sql, k.parameters, {}) : { sql: k.sql };
      if (runnable.error) { S.keptData[k.id] = { error: runnable.error, at: Date.now() }; return null; }
      return runAny(runnable.sql).then(function (rows) { S.keptData[k.id] = { rows: rows, plan: ASK().plan(rows, S.preview), at: Date.now() }; },
        function (e) { S.keptData[k.id] = { error: String((e && e.message) || e), at: Date.now() }; });
    }));
  }
  function keptIn(area) { return S.kept.filter(function (k) { return k.area_key === area; }); }
  function reportRename(k) {
    var holder = el('div','tc-report-rename');
    holder.dataset.reportRename = k.id;
    var edit = ghost('Rename report', function () {
      var form=el('form','tc-rename-form');
      var label=el('label',null,'Report name');
      var input=el('input','bcn-field');
      input.value=k.title;
      input.maxLength=120;
      input.required=true;
      label.appendChild(input);
      var save=el('button','bcn-btn tc-gh','Save name');
      save.type='submit';
      var busy=false;
      var cancel=ghost('Cancel',function(){if(!busy){holder.replaceChildren(edit);edit.focus();}});
      var note=el('span','tc-muted');
      note.setAttribute('role','status');
      form.append(label,save,cancel,note);
      form.addEventListener('submit',async function (ev) {
        ev.preventDefault();
        var name=input.value.trim();
        if(busy || !name)return;
        if(name===k.title){holder.replaceChildren(edit);edit.focus();return;}
        busy=true;save.disabled=true;cancel.disabled=true;note.textContent='Saving…';
        try {
          // Only the private report's owner can edit its canonical name.
          // Keep the existing reference; no duplication or cross-table write.
          var r=await S.db.from('silo_chat_saved_reports').update({title:name})
            .eq('id',k.report_id).eq('created_by',S.userId).eq('company_entity_id',S.company.id)
            .eq('visibility','private').eq('title',k.title).select('id,title').maybeSingle();
          if(r.error || !r.data)throw new Error('Unconfirmed rename');
          k.title=r.data.title;
          if(S.ask?.saved.reportId===k.report_id) S.ask.saved.title=k.title;
          holder.replaceChildren(edit);
          status('Report renamed.', 'pos');
          render();
        } catch (_) {
          note.textContent='Could not verify the rename. Reopen the report before retrying.';
        } finally {busy=false;save.disabled=false;cancel.disabled=false;}
      });
      holder.replaceChildren(form);
      input.focus();
      input.select();
    });
    holder.appendChild(edit);
    return holder;
  }
  function focusKept(id) {
    var k = S.kept.filter(function (x) { return x.id === id; })[0];
    var box = el('div', 'tc-focus-ask');
    box.setAttribute('data-kept', id);
    box.appendChild(back());
    if (!k) { box.appendChild(headline('That kept answer is no longer here.', null)); return box; }
    box.appendChild(ctx('ask', '◆ Kept' + (k.area_key && isArea(k.area_key) ? ' · ' + areaLabel(k.area_key) : '')));
    var d = S.keptData[k.id];
    box.appendChild(headline(k.title, d && d.at ? 'Re-read ' + ago(new Date(d.at).toISOString()) + ', as you.' : null));
    var row = el('div', 'tc-row');
    row.appendChild(primary('Ask about it', function () {
      var inp = S.root.querySelector('.tc-cmd input');
      if (inp) { inp.value = 'About "' + k.title.slice(0, 80) + '": '; inp.focus(); }
    }));
    if (k.reportOwner && k.reportOwner === S.userId) row.appendChild(reportRename(k));
    var rm = ghost('Take off Today', function () {
      rm.disabled = true;
      S.db.from('silo_today_kept').delete().eq('id', k.id).select('id').then(function (r) {
        if (r.error || !r.data || !r.data.length) { rm.disabled = false; status('It could not be taken off.', 'neg'); return; }
        S.kept = S.kept.filter(function (x) { return x.id !== k.id; });
        go('story', null);
      });
    });
    rm.setAttribute('data-unkeep', '');
    row.appendChild(rm);
    box.appendChild(row);
    var ev = el('div', 'tc-sheet tc-sheet--story tc-sheet--ask');
    if (!d) ev.appendChild(el('div', 'tc-muted', 'Reading…'));
    else if (d.error) ev.appendChild(el('div', 'tc-muted', 'This could not be read just now: ' + d.error));
    else if (d.tiles) tilesInto(ev, d.tiles);
    else { W = window.innerWidth > 760 ? 640 : 380; ev.appendChild(askPicture(d.plan, d.rows)); }
    box.appendChild(ev);
    return box;
  }
  function keptList(area) {
    var mine = keptIn(area);
    if (!mine.length) return null;
    var sh = el('div', 'tc-kept');
    mine.forEach(function (k) {
      var b = el('button', 'tc-kept-b', '◆ ' + k.title);
      b.type = 'button';
      b.setAttribute('data-open-kept', k.id);
      b.addEventListener('click', function () { go('kept', k.id); });
      sh.appendChild(b);
    });
    return sh;
  }

  /* ------------------------------------------- ⌘K: do anything here
   * Everything Today can act on right now, from what it has read: the
   * stories that need someone, each area's own loop, the breaks in the
   * cycle, what this person kept. Choosing one works it HERE. Typing
   * something none of them match asks SILO. */
  function palItems() {
    var out = [];
    live().forEach(function (e) {
      var k = areaOf(e);
      out.push({ area: k, label: k === '_other' ? 'Other' : areaLabel(k), text: e.rows[0].headline, meta: e.rows[0].stake_label || '',
        tag: 'needs you', run: function () { go('story', e.check.check_key); } });
    });
    Object.keys(S.loops || {}).forEach(function (k) {
      var ld = S.loopData[k];
      if (!isArea(k) || !ld || !ld.model) return;
      out.push({ area: k, label: areaLabel(k), text: 'Work ' + areaLabel(k) + ' stage by stage',
        meta: ld.model.stuck > 0 ? ld.model.stuck.toLocaleString('en-US') + ' past date' : '', tag: 'stages', run: function () { go('area', k); } });
    });
    trouble().forEach(function (t) {
      var def = S.handoffs[t.key];
      out.push({ area: def.from_area, label: nameOf(def.from_area) + ' → ' + nameOf(def.to_area),
        text: (S.hand[t.key] && S.hand[t.key].row && S.hand[t.key].row.headline) || 'Fix the hand-off',
        meta: '', tag: t.s.state === 'break' ? 'break' : 'weak', run: function () { go('gap', t.key); } });
    });
    S.kept.forEach(function (k) {
      out.push({ area: k.area_key, label: k.area_key && isArea(k.area_key) ? areaLabel(k.area_key) : 'Kept', text: k.title, meta: '',
        tag: 'kept', run: function () { go('kept', k.id); } });
    });
    return out;
  }
  function palOpen(on) {
    var p = S.root && S.root.querySelector('[data-pal]');
    if (!p) return;
    p.hidden = !on;
    if (!on) return;
    var inp = p.querySelector('input');
    inp.value = '';
    palList('');
    inp.focus();
  }
  function palList(q) {
    var p = S.root.querySelector('[data-pal]');
    var ul = p.querySelector('ul');
    q = String(q || '').toLowerCase().trim();
    var items = palItems().filter(function (it) { return !q || (it.label + ' ' + it.text + ' ' + it.tag).toLowerCase().indexOf(q) >= 0; });
    if (q) items.push({ area: null, label: 'Ask SILO', text: q, meta: '', tag: 'answer', ask: true,
      run: function () { submitCanvasQuestion(p.querySelector('input').value); } });
    S.palItems = items;
    ul.textContent = '';
    items.slice(0, 40).forEach(function (it, i) {
      var li = el('li', 'tc-pal-i' + (i === 0 ? ' tc-pal-i--on' : ''));
      li.setAttribute('data-pal-i', String(i));
      li.setAttribute('role', 'option');
      var icon = svg('svg', { viewBox: '0 0 24 24', class: 'tc-pal-ic', 'aria-hidden': 'true' });
      icon.appendChild(svg('path', { d: RING() && RING().iconFor ? RING().iconFor(it.ask ? '_ask' : it.area) : '' }));
      li.appendChild(icon);
      li.appendChild(el('span', 'tc-pal-a bcn-mono', it.label));
      var t = el('span', 'tc-pal-t', it.text);
      if (it.meta) t.appendChild(el('span', 'tc-pal-m bcn-mono', ' · ' + it.meta));
      li.appendChild(t);
      li.appendChild(el('span', 'tc-pal-k tc-pal-k--' + it.tag.replace(/\s+/g, '-') + ' bcn-mono', it.tag));
      li.addEventListener('click', function () { palOpen(false); it.run(); });
      ul.appendChild(li);
    });
    if (!items.length) ul.appendChild(el('li', 'tc-pal-none tc-muted', 'Nothing here needs you. Type a question to ask SILO.'));
  }
  function palMove(d) {
    var ul = S.root.querySelector('[data-pal] ul');
    var lis = ul.querySelectorAll('[data-pal-i]');
    if (!lis.length) return;
    var cur = 0;
    Array.prototype.forEach.call(lis, function (li, i) { if (li.classList.contains('tc-pal-i--on')) cur = i; });
    lis[cur].classList.remove('tc-pal-i--on');
    var nx = (cur + d + lis.length) % lis.length;
    lis[nx].classList.add('tc-pal-i--on');
    lis[nx].scrollIntoView({ block: 'nearest' });
  }
  function palPick() {
    var on = S.root.querySelector('[data-pal] .tc-pal-i--on');
    var it = on ? S.palItems[+on.getAttribute('data-pal-i')] : null;
    palOpen(false);
    if (it) it.run();
  }

  /* On a wide screen the canvas is exactly the window below the header. */
  /* A row of presses keeps the main press whole. What no longer fits beside
   * it (it used to be squeezed to "hase-order ste" and "eave i") moves, whole,
   * into one "More" menu at the end of the row. */
  function fitRows(scope) {
    if (window.innerWidth <= 760) return;
    var rows = scope.querySelectorAll('.tc-focus .tc-row');
    Array.prototype.forEach.call(rows, function (row) {
      var old = row.querySelector('[data-more]');
      if (old) return;
      if (row.scrollWidth <= row.clientWidth + 1) return;
      var spare = Array.prototype.filter.call(row.children, function (c) { return !c.hasAttribute('data-primary'); });
      if (!spare.length) return;
      var more = el('button', 'bcn-btn tc-gh tc-more', 'More ▾');
      more.type = 'button';
      more.setAttribute('data-more', '');
      more.setAttribute('aria-expanded', 'false');
      var menu = el('div', 'tc-menu tc-more-menu');
      menu.setAttribute('data-more-menu', '');
      menu.hidden = true;
      row.appendChild(more);
      // Move the last presses into the menu until the row fits.
      for (var i = spare.length - 1; i >= 0 && row.scrollWidth > row.clientWidth + 1; i--) {
        var b = spare[i];
        b.classList.add('tc-menu-i');
        menu.insertBefore(b, menu.firstChild);
        b.addEventListener('click', function () { menu.hidden = true; more.setAttribute('aria-expanded', 'false'); });
      }
      if (!menu.children.length) { row.removeChild(more); return; }
      more.addEventListener('click', function () {
        menu.hidden = !menu.hidden;
        more.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true');
      });
      row.parentNode.insertBefore(menu, row.nextSibling);
    });
  }
  /* What the width estimate missed, the picture gives back in height: an
   * evidence sheet never scrolls just to show the rest of its own chart. */
  function fitViz(scope) {
    if (window.innerWidth <= 760) return;
    Array.prototype.forEach.call(scope.querySelectorAll('.tc-focus .tc-sheet'), function (sh) {
      var v = sh.querySelector('svg.tc-viz');
      if (!v) return;
      var over = sh.scrollHeight - sh.clientHeight;
      if (over > 1) v.style.maxHeight = Math.max(140, v.getBoundingClientRect().height - over) + 'px';
    });
  }
  var refitT = null;
  function refit() {
    clearTimeout(refitT);
    refitT = setTimeout(function () { if (S.root) render(); }, 150);
  }

  function fit() {
    var wrap = S.root && S.root.closest('.tc-wrap');
    if (!wrap) return;
    if (window.innerWidth <= 760) { wrap.style.height = ''; return; }
    var top = wrap.getBoundingClientRect().top + window.scrollY;
    if (S.preview) { wrap.style.height = Math.max(390, window.innerHeight - top) + 'px'; return; }
    wrap.style.height = Math.max(600, window.innerHeight - top) + 'px';
  }

  function miniRing(busy) {
    var m = el('span', 'tc-mini-ring' + (busy ? ' tc-mini-ring--busy' : ''), 'S');
    m.setAttribute('aria-hidden', 'true');
    return m;
  }
  function strokeIcon(cls, paths) {
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', cls);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    paths.forEach(function (d) {
      var p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    return svg;
  }
  function chatsToggleIcon() { return strokeIcon('tc-chats-ico', ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z']); }
  function workflowsToggleIcon() { return strokeIcon('tc-workflows-ico', ['M12 2 2 7l10 5 10-5-10-5z', 'M2 13l10 5 10-5', 'M2 17l10 5 10-5']); }

  function shell(root) {
    root.textContent = '';
    root.classList.toggle('tc-preview-beacon', S.preview);
    var mapDialog = null;
    var mapOpen = null;
    var bar = el(S.preview ? 'header' : 'div', 'tc-bar-top');
    if (S.preview) bar.classList.add('tc-bar-top--beacon');
    var greet = null;
    if (S.preview) {
      var identity = el('div', 'tc-header-identity');
      identity.appendChild(el('h1', 'tc-header-title', 'Today'));
      greet = el('div', 'tc-canvas-greeting', S.firstName ? 'Hello, ' + S.firstName : 'Hello');
      greet.setAttribute('data-canvas-greeting', '');
      identity.appendChild(greet);
      bar.appendChild(identity);
    }
    var liveEl = el('div', 'tc-live');
    liveEl.appendChild(el('i'));
    var c = el('span', 'bcn-mono');
    c.setAttribute('data-clock', '');
    liveEl.appendChild(c);
    var pulse = el('div', 'tc-pulses');
    pulse.setAttribute('data-pulse', '');
    if (S.preview) {
      pulse.setAttribute('role', 'region');
      pulse.setAttribute('aria-label', 'Shopify sales');
      pulse.tabIndex = 0;
      liveEl.hidden = true;
      liveEl.setAttribute('aria-hidden', 'true');
      bar.appendChild(liveEl);
    } else {
      var left = el('div', 'tc-bar-l');
      left.appendChild(liveEl);
      pulse.hidden = true;
      left.appendChild(pulse);
      bar.appendChild(left);
    }
    pulse.hidden = true;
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
    var bt = el('button', 'tc-blind-tog');
    bt.type = 'button';
    bt.hidden = true;
    bt.setAttribute('data-blind-toggle', '');
    bt.addEventListener('click', function () { setShowBlind(!showBlind()); });
    var bg = el('button', 'tc-blind-tog');
    bg.type = 'button';
    bg.hidden = true;
    bg.setAttribute('data-bg-toggle', '');
    bg.addEventListener('click', function () { setBg(!S.grant); });
    if (S.preview) {
      bg.className = 'tc-mode-chip';
      bt.className = 'tc-mode-chip';
    } else {
      right.insertBefore(bt, br);
      right.insertBefore(bg, bt);
    }
    if (S.preview && !RING()) {
      right.insertBefore(bt, br);
      right.insertBefore(bg, bt);
    }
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
    if (S.preview && RING()) {
      mapOpen = el('button', 'tc-map-open');
      mapOpen.type = 'button';
      mapOpen.setAttribute('data-canvas-map', '');
      mapOpen.setAttribute('aria-label', 'Open business map');
      mapOpen.setAttribute('aria-haspopup', 'dialog');
      mapOpen.setAttribute('aria-controls', 'tc-beacon-map');
      mapOpen.setAttribute('aria-expanded', 'false');
      mapOpen.title = 'Business map';
      mapOpen.appendChild(miniRing(false));
      var ringCount = el('span', 'tc-ring-n');
      ringCount.hidden = true;
      mapOpen.appendChild(ringCount);
      right.insertBefore(mapOpen, br);
    }
    var chatsTog = null;
    if (S.preview) {
      chatsTog = el('button', 'tc-chats-toggle');
      chatsTog.type = 'button';
      chatsTog.setAttribute('data-chats-toggle', '');
      chatsTog.setAttribute('aria-controls', 'tc-beacon-chats');
      chatsTog.setAttribute('aria-expanded', 'false');
      chatsTog.setAttribute('aria-haspopup', 'true');
      chatsTog.setAttribute('aria-label', 'Chats');
      chatsTog.title = 'Chats';
      chatsTog.appendChild(chatsToggleIcon());
      chatsTog.addEventListener('click', function () { S.chatsOpen = !S.chatsOpen; renderChats(); });
      right.appendChild(chatsTog);
      var workflows = el('button', 'tc-workflows-open');
      workflows.type = 'button';
      workflows.setAttribute('aria-label', 'Workflows');
      workflows.title = 'Workflows';
      workflows.setAttribute('aria-haspopup', 'dialog');
      workflows.setAttribute('aria-controls', 'tc-workflows-dialog');
      workflows.appendChild(workflowsToggleIcon());
      right.appendChild(workflows);
      var wd = el('dialog', 'tc-map-dialog tc-workflows-dialog');
      wd.id = 'tc-workflows-dialog';
      wd.setAttribute('aria-labelledby', 'tc-workflows-title');
      var wh = el('div', 'tc-map-head');
      var wt = el('h2', null, 'Workflows');
      wt.id = 'tc-workflows-title';
      var wc = el('button', 'bcn-btn bcn-btn--ghost', 'Close');
      wc.type = 'button';
      wc.autofocus = true;
      wc.addEventListener('click', function () { wd.close(); });
      wh.appendChild(wt);
      wh.appendChild(wc);
      wd.appendChild(wh);
      wd.appendChild(el('p', 'tc-workflow-intro', 'Open saved work or pick up something that needs attention.'));
      var nav = el('nav', 'tc-workflow-nav');
      nav.setAttribute('aria-label', 'Workflow views');
      wd.appendChild(nav);
      var panelGroup = el('section', 'tc-workflow-panels');
      wd.appendChild(panelGroup);
      var views = [
        { key: 'reports', label: 'Saved reports', description: 'Live reports you kept on Today.' },
        { key: 'builds', label: 'Boards', description: 'Yours, and the ones shared with you.' },
        { key: 'recurring', label: 'Recurring', description: 'Review schedules, pause them, and inspect what SILO prepared.' },
        { key: 'suggested', label: 'Suggested', description: 'Start with work SILO found for you.' }
      ];
      var currentView = 'reports';
      var trackers;
      var recurring;
      var trackerRead = false;
      var boardFind = null;
      var reviewRead = false;
      function chooseWorkflowView(key) {
        currentView = key;
        views.forEach(function (v) {
          v.button.setAttribute('aria-pressed', String(v.key === key));
          v.panel.hidden = v.key !== key;
        });
        if (key === 'recurring' && !reviewRead && window.SiloBeaconReviews) {
          reviewRead = true;
          window.SiloBeaconReviews.list(recurring, S.db, S.company.id, function (artifact) {
            wd.close();
            openReview(artifact);
          });
        }
        if (key === 'builds' && !trackerRead && window.SiloBuilds) {
          trackerRead = true;
          var bo = { db: S.db, companyId: S.company.id, userId: S.userId, find: boardFind,
            unsaved: unsavedBuilds().map(function (s) { return { build: s.buildCtl.build, open: function () { wd.close(); resumeBuild(s); } }; }),
            setStatus: status, onDeleted: buildGone,
            openBoard: function (id) { wd.close(); openBoard(id); }, open: function (id) { wd.close(); openSavedBuild(id); } };
          trackers.replaceChildren();
          boardFind = null;
          void window.SiloBuilds.list(trackers, bo);
        }
      }
      views.forEach(function (v) {
        v.button = ghost(v.label, function () { chooseWorkflowView(v.key); });
        v.panel = el('section', 'tc-workflow-panel');
        v.panel.setAttribute('aria-label', v.label);
        v.panel.id = 'tc-workflow-view-' + v.key;
        v.button.setAttribute('aria-controls', v.panel.id);
        nav.appendChild(v.button);
        v.panel.appendChild(el('p', 'tc-muted', v.description));
        var list = el('div', 'tc-workflow-list');
        if (v.key === 'reports') list.setAttribute('data-workflows-saved', '');
        if (v.key === 'suggested') list.setAttribute('data-workflows-suggested', '');
        if (v.key === 'builds') trackers = list;
        if (v.key === 'recurring') recurring = list;
        v.panel.appendChild(list);
        panelGroup.appendChild(v.panel);
      });
      chooseWorkflowView(currentView);
      workflows.addEventListener('click', function () {
        if (wd.open) return;
        S.moves += 1;
        trackerRead = false;
        reviewRead = false;
        renderWorkflows();
        wd.showModal();
        chooseWorkflowView(currentView);
      });
      wd.addEventListener('close', function () { (onPhone() ? root.querySelector('[data-pal-open]') : workflows).focus({ preventScroll: true }); });
      S.libraryUi = { dialog: wd, title: wt, intro: wd.querySelector('.tc-workflow-intro'), nav: nav, views: views, button: workflows,
        findBoards: function (found) { currentView = 'builds'; boardFind = found; workflows.click(); } };
      root.appendChild(wd);
    }
    if (S.preview) {
      var barPulse = el('div', 'tc-bar-pulse');
      barPulse.appendChild(pulse);
      bar.appendChild(barPulse);
    }
    bar.appendChild(right);
    root.appendChild(bar);
    if (S.preview) {
      // Chats: New chat, then this person's own past chats.
      var chats = el('aside', 'tc-chats');
      chats.id = 'tc-beacon-chats';
      chats.setAttribute('data-chats', '');
      chats.setAttribute('aria-label', 'Chats');
      var fresh = el('button', 'bcn-btn bcn-btn--primary tc-chats-new', '+ New chat');
      fresh.type = 'button';
      fresh.setAttribute('data-new-chat', '');
      fresh.addEventListener('click', newChat);
      chats.appendChild(fresh);
      // On a phone its own control sits in the "…" sheet, so it is shut from here.
      var chatsShut = el('button', 'bcn-btn bcn-btn--ghost tc-chats-shut', 'Close');
      chatsShut.type = 'button';
      chatsShut.addEventListener('click', function () { S.chatsOpen = false; renderChats(); root.querySelector('[data-pal-open]').focus({ preventScroll: true }); });
      chats.appendChild(chatsShut);
      var chatList = el('nav', 'tc-chats-list');
      chatList.setAttribute('data-chat-list', '');
      chats.appendChild(chatList);
      root.appendChild(chats);
      root.classList.add('tc-has-chats');
    }


    var stage = el('div', 'tc-field');
    stage.setAttribute('data-stage', '');
    var ring = el('div', 'tc-ringhost');
    ring.setAttribute('data-ring', '');
    if (mapOpen) {
      mapDialog = el('dialog', 'tc-map-dialog');
      mapDialog.id = 'tc-beacon-map';
      mapDialog.setAttribute('aria-labelledby', 'tc-beacon-map-title');
      var mapHead = el('div', 'tc-map-head');
      var mapTitle = el('h2', null, 'Business map');
      mapTitle.id = 'tc-beacon-map-title';
      var close = el('button', 'bcn-btn bcn-btn--ghost', 'Close');
      close.type = 'button';
      close.autofocus = true;
      close.setAttribute('data-canvas-map-close', '');
      close.addEventListener('click', function () { mapDialog.close(); });
      mapHead.appendChild(mapTitle);
      mapHead.appendChild(close);
      mapDialog.appendChild(mapHead);
      if (S.preview) {
        var mapModeHome = el('div', 'tc-map-modes');
        mapModeHome.appendChild(bg);
        mapModeHome.appendChild(bt);
        var mapRead = el('span', 'tc-map-read-note bcn-mono');
        mapRead.setAttribute('data-map-read-note', '');
        mapModeHome.appendChild(mapRead);
        var mapWatch = el('span', 'tc-map-watch-note bcn-mono');
        mapWatch.setAttribute('data-map-watch-note', '');
        mapModeHome.appendChild(mapWatch);
        var mapWorking = el('span', 'tc-map-working bcn-mono');
        mapWorking.setAttribute('data-map-working', '');
        mapWorking.hidden = true;
        mapModeHome.appendChild(mapWorking);
        mapDialog.appendChild(mapModeHome);
      }
      var mapHelp = el('div', 'tc-map-guide');
      mapHelp.appendChild(el('p', null, 'Watching means SILO checks an area for changes. A break means it found something that may need attention.'));
      mapHelp.appendChild(el('p', null, 'Prepared work is something SILO investigated for you. It shows what changed and a proposed next step, not an action already taken.'));
      mapDialog.appendChild(mapHelp);
      mapDialog.appendChild(ring);
      root.appendChild(mapDialog);
      mapOpen.addEventListener('click', function () {
        if (mapDialog.open) return;
        mapDialog.showModal();
        mapOpen.setAttribute('aria-expanded', 'true');
        close.focus({ preventScroll: true });
        // The map was display:none while closed. Recompute its geometry
        // without rebuilding the canvas or running an Ask.
        RING().draw(ringModel());
      });
      S.mapUi = { dialog: mapDialog, title: mapTitle, help: mapHelp, modes: mapModeHome, bg: bg, ring: ring, button: mapOpen };
      mapDialog.addEventListener('close', function () {
        if (mapDialog.open) return;
        mapOpen.setAttribute('aria-expanded', 'false');
        mapOpen.focus({ preventScroll: true });
      });
    } else stage.appendChild(ring);
    if (S.preview) {
      var board = el('div', 'tc-board');
      var out = el('div', 'tc-board-nav');
      out.appendChild(back());
      board.appendChild(out);
      var boardHost = el('div', 'tc-board-host');
      boardHost.setAttribute('data-board-host', '');
      board.appendChild(boardHost);
      board.appendChild(besideHost('board'));
      stage.appendChild(board);
    }
    var focus = el('main', 'tc-focus');
    focus.setAttribute('data-head', '');
    focus.setAttribute('aria-live', 'polite');
    stage.appendChild(focus);
    var rest = el('div', 'tc-field-foot');
    rest.setAttribute('data-rest', '');
    stage.appendChild(rest);
    root.appendChild(stage);

    var bottom = el('div', 'tc-bottom');
    if (S.preview) {
      var intro = el('div', 'tc-beacon-intro');
      intro.appendChild(el('span', 'tc-beacon-intro-label', 'Ask SILO'));
      bottom.appendChild(intro);
    }
    var now = el('div', 'tc-now');
    now.setAttribute('data-now', '');
    bottom.appendChild(now);
    var form = el('form', 'tc-cmd');
    form.setAttribute('role', 'search');
    if (S.preview) form.appendChild(miniRing(false));
    var input = el('input');
    input.type = 'text';
    input.name = 'q';
    input.placeholder = ASK_ANYTHING;
    input.setAttribute('aria-label', 'Ask SILO');
    input.autocomplete = 'off';
    form.appendChild(input);
    if (S.preview) {
      var send = el('button', 'tc-canvas-submit bcn-btn bcn-btn--primary', 'Send');
      send.type = 'submit';
      send.setAttribute('aria-label', 'Send to Ask SILO');
      form.appendChild(send);
    }
    var kb = el('button', 'tc-cmd-k', /Mac|iP/.test(navigator.platform || '') ? '⌘K' : 'Ctrl K');
    kb.type = 'button';
    kb.setAttribute('data-pal-open', '');
    kb.setAttribute('aria-label', 'Do anything here');
    kb.addEventListener('click', function () { if (onPhone()) moreSheet(); else palOpen(true); });
    form.appendChild(kb);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var v = input.value.trim();
      if (v) { input.value = ''; input.blur(); submitCanvasQuestion(v); }
    });
    bottom.appendChild(form);
    root.appendChild(bottom);
    if (S.preview) {
      // No permanent tool shelf. Dropping a document opens its workspace;
      // an ordinary text/link drag still behaves normally.
      root.addEventListener('dragover', function (ev) {
        if (!Array.from(ev.dataTransfer?.types || []).includes('Files')) return;
        ev.preventDefault();
        if (!ev.target.closest?.('.beacon-payment-workspace')) root.classList.add('tc-doc-hover');
      });
      root.addEventListener('dragleave', function (ev) {
        if (!ev.relatedTarget || !(ev.relatedTarget.nodeType && root.contains(ev.relatedTarget))) root.classList.remove('tc-doc-hover');
      });
      root.addEventListener('drop', function (ev) {
        root.classList.remove('tc-doc-hover');
        var files = Array.from(ev.dataTransfer?.files || []);
        if (!files.length || !window.SiloBeaconNativeWork) return;
        ev.preventDefault();
        if (ev.target.closest?.('.pr2-drop')) return; // the shared payment controller received it
        openCanvasNativeWork(window.SiloBeaconNativeWork.prepare('payment_request_draft'), files);
      });
    }

    // ⌘K: everything Today can act on, worked here.
    var pal = el('div', 'tc-pal');
    pal.setAttribute('data-pal', '');
    pal.hidden = true;
    var pbox = el('div', 'tc-pal-box');
    pbox.setAttribute('role', 'dialog');
    pbox.setAttribute('aria-label', 'Do anything here');
    var pin = el('input');
    pin.type = 'text';
    pin.placeholder = 'Do anything here, or ask SILO…';
    pin.setAttribute('aria-label', 'Do anything here');
    pin.autocomplete = 'off';
    pin.addEventListener('input', function () { palList(pin.value); });
    pin.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown') { ev.preventDefault(); palMove(1); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); palMove(-1); }
      else if (ev.key === 'Enter') { ev.preventDefault(); palPick(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); palOpen(false); }
    });
    pbox.appendChild(pin);
    var pul = el('ul', 'tc-pal-list');
    pul.setAttribute('role', 'listbox');
    pbox.appendChild(pul);
    pal.appendChild(pbox);
    pal.addEventListener('click', function (ev) { if (ev.target === pal) palOpen(false); });
    root.appendChild(pal);

    var banners = el('div');
    bottom.appendChild(banners);
    if (RING()) {
      RING().mount(ring, {
        onArea: function (k) { if (mapDialog && mapDialog.open) mapDialog.close(); pressArea(k); },
        onGap: function (k) { if (mapDialog && mapDialog.open) mapDialog.close(); go('gap', k); },
      });
    }
    if (LOOP()) LOOP().bannersMount(banners, S.company && S.company.id, function (key) { go('story', key); });

    document.addEventListener('keydown', function (ev) {
      // The native dialog handles Escape and traps focus. Do not run
      // Today's shortcuts behind it (Escape otherwise resets the drill).
      if ((mapDialog && mapDialog.open) || (beaconTools && beaconTools.dialog.open) || document.querySelector('#tc-workflows-dialog[open], .tc-tracker-dialog[open], .tc-phone-sheet[open]')) return;
      if ((ev.metaKey || ev.ctrlKey) && String(ev.key).toLowerCase() === 'k') { ev.preventDefault(); palOpen(true); return; }
      var palEl = S.root.querySelector('[data-pal]');
      if (palEl && !palEl.hidden) { if (ev.key === 'Escape') { ev.preventDefault(); palOpen(false); } return; }
      if (handleActionChoiceKey(ev)) return;
      if (S.mode === 'board' && (ev.key === 'Enter' || (window.SiloBoards && window.SiloBoards.hasOverlay()))) return;
      var t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (ev.key === 'ArrowRight' && S.mode === 'story' && !beaconLanding()) step(1);
      else if (ev.key === 'ArrowLeft' && S.mode === 'story' && !beaconLanding()) step(-1);
      else if (ev.key === 'Escape' && (S.mode !== 'story' || (S.preview && S.cur))) go('story', null);
      else if (ev.key === 'Enter' && (t === document.body || !t)) {
        var p = S.root.querySelector('[data-head] [data-primary]');
        if (p && !p.hasAttribute('data-explicit-confirmation')) { ev.preventDefault(); p.click(); }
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
    if (result.sinceLastVisit) {
      // What moved since the last visit stays on the page for this visit.
      S.since = result.events.slice(0, 3).map(function (e) {
        return e.kind === 'gone' ? { kind: 'gone', key: e.key } : { kind: e.kind, key: e.s.check.check_key };
      });
      var lead = live()[0];
      if (lead && LOOP().markLead) LOOP().markLead(lead.check.check_key);
    }
    LOOP().show(result, function (key) {
      var c = S.checks.filter(function (x) { return x.check_key === key; })[0];
      return c ? c.title : null;
    });
  }

  async function refresh() {
    if (S.reading) return;
    S.reading = true;
    try {
      if (S.items) void S.items.load().catch(function () {});
      await Promise.all([runChecks(), runPulses(), runHandoffs(), runKeptAll(), loadPrep().catch(function () { S.prep = []; }), loadFindings().catch(function () { if (S.found) S.found.failed = true; }), loadSteps().catch(function () { S.steps = []; })].concat(Object.keys(S.loops || {}).map(runLoop)));
      announce();
      render();
      await loadCards();
    } finally {
      S.reading = false;
    }
  }

  /** This workspace's switch, read as it is now rather than as the tab kept it. */
  async function companySwitches() {
    try {
      var got = await S.db.from('entities').select('meta').eq('id', S.company.id).maybeSingle();
      var meta = !got.error && got.data && got.data.meta;
      var on = function (k) { return meta[k] === 'on'; };
      if (!meta) return;
      S.phone = on('canvas_phone') && !!window.SiloPhone;
      if (S.phone) window.SiloPhone.start(S.root, phoneTurned);
      S.mayArrange = on('build_arrange'); S.mayBrief = on('build_briefs');
      if (S.mayArrange || S.mayBrief) [S.siloBuild, S.ask].forEach(function (s) { if (s && s.buildCtl) s.buildCtl.head(); });
      if (!(on('ask_about') || on('tracker_notices') || on('handoffs') || on('email_links') || on('workflow_suggestions'))) return;
      if (document.readyState === 'loading') await new Promise(function (go) { document.addEventListener('DOMContentLoaded', go, { once: true }); });
      if (window.SiloItems) S.on = window.SiloItems.switches(meta);
      S.on.links = on('email_links');
      S.on.invoices = S.on.links && on('invoice_workflow');
      if (on('workflow_suggestions') && window.SiloWorkflows && window.SiloBuilds) S.flowsFor = meta;
      if (on('ask_about') && window.SiloAskAbout) S.about = window.SiloAskAbout.create({ open: aboutOpen, changed: paintAbout, say: function (m) { status(m, 'info', 4000); } });
    } catch (e) { /* asked as before */ }
  }

  /* -------------------------------------------- what is with this person */
  function itemsView() {
    var worker = function () { return S.itemWork = S.itemWork || recordWork(); };
    return window.SiloItems.create({ db: S.db, companyId: S.company.id, userId: S.userId, on: S.on, say: status,
      changed: function (build) { if (build) [S.siloBuild, S.ask].forEach(function (s) { if (s && s.buildCtl && buildOf(s).id === build) s.buildCtl.redraw(); }); else if (beaconLanding() && findingsOn()) render(); },
      openBuild: openSavedBuild, openItems: function () { if (S.mode !== 'items') go('items', null); },
      team: function () { return worker().team(); },
      record: function (host, rec) { if (S.itemWork) S.itemWork.destroy(); S.itemWork = null; return worker().openIn(host, rec); } });
  }
  function focusItems() {
    var box = el('div', 'tc-focus-ask');
    box.append(back(), S.items.page);
    return box;
  }
  /** What a notice's link opened is left: a reload does not go back to it. */
  function leaveAddress() {
    S.cameBy = null;
    var url = new URL(window.location.href);
    ['build', 'notice', 'item'].forEach(function (k) { url.searchParams.delete(k); });
    window.history.replaceState(window.history.state, '', url.toString());
  }

  async function boot(opts) {
    S.activeArtifact = null;
    S.privateBuild = null;
    S.siloBuild = null;
    S.unsavedBuilds = [];
    S.board = null;
    S.about = S.side = S.items = S.itemWork = S.cameBy = S.flows = S.flowsFor = null;
    S.on = { notices: false, handoffs: false };
    S.mayArrange = S.mayBrief = S.phone = false;
    S.keptBoard = null;
    S.nativeWork = null;
    S.found = S.control = S.moreUi = S.asked = S.mapUi = S.libraryUi = null;
    S.findingsUi = null;
    S.setup = null;
    closeStoryRecord();
    void S.paymentWork?.root?.beaconDispose?.();
    S.paymentWork = null;
    S.customerInvoiceWork = null;
    S.db = opts.db;
    S.company = opts.company;
    S.functionsUrl = String(opts.functionsUrl || '').replace(/\/$/, '');
    S.anonKey = String(opts.anonKey || '');
    S.root = document.getElementById('tc-root');
    S.preview = opts.beaconPreview === true
      && typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function';
    var switched = S.preview ? companySwitches() : null;
    S.firstName = S.preview ? String(opts.profileName || '').trim().split(/\s+/)[0].slice(0, 32) : '';
    var user = null;
    try {
      var u = await S.db.auth.getUser();
      user = u && u.data && u.data.user;
      S.userId = user ? user.id : null;
      var m = user && user.user_metadata || {};
      if (S.preview && !S.firstName) S.firstName = String(m.given_name || m.full_name || m.name || '').trim().split(/\s+/)[0].slice(0, 32);
    } catch (e) { S.userId = null; }
    await switched;
    if (S.userId && (S.on.notices || S.on.handoffs)) S.items = itemsView();
    if (S.userId && S.flowsFor) S.flows = window.SiloWorkflows.create({ db: S.db, companyId: S.company.id, userId: S.userId, meta: S.flowsFor, builds: window.SiloBuilds, desk: function () { return S.found && S.found.desk; } });
    loadBeaconThread();
    var bootMove = S.moves;
    shell(S.root);
    var toolsReturn = new URLSearchParams(window.location.search);
    if (S.preview && (toolsReturn.has('mcp_connected') || toolsReturn.has('mcp_error')) && !resumeAfterSignIn(toolsReturn)) openBeaconTools(false);
    fit();
    if (S.preview && window.SiloAnswerFormat) window.SiloAnswerFormat.prepare().then(function () {
      if (S.ask && S.ask.phase === 'done') render();
    });
    window.addEventListener('resize', fit);
    window.addEventListener('resize', refit);
    // A board's own address opens on it, ahead of Today's own reads: a
    // "Work on it" press, a reload, a link. Its module runs before this event.
    var asked = new URLSearchParams(window.location.search);
    var boardAsked = S.preview && UUID.test(asked.get('board') || '');
    if (boardAsked) {
      if (document.readyState === 'loading') await new Promise(function (go) { document.addEventListener('DOMContentLoaded', go, { once: true }); });
      var carried = new URLSearchParams();
      asked.forEach(function (v, k) { if (k.indexOf('f.') === 0) carried.set(k, v); });
      openBoard(asked.get('board'), carried);
    }
    // A notice opens on what it is about: the tracker's new rows, or the item.
    var buildAsked = !boardAsked && S.preview && S.userId && UUID.test(asked.get('build') || ''), itemAsked = !boardAsked && !buildAsked && S.on.handoffs && !!S.items && UUID.test(asked.get('item') || '');
    if (buildAsked) {
      if (document.readyState === 'loading') await new Promise(function (go) { document.addEventListener('DOMContentLoaded', go, { once: true }); });
      S.cameBy = 'silo-build';
      openSavedBuild(asked.get('build'));
      if (S.items && UUID.test(asked.get('notice') || '')) void S.items.opened(asked.get('notice'), asked.get('build')).catch(function () {});
    }
    if (S.items) document.addEventListener('visibilitychange', function () { if (!document.hidden && S.items) void S.items.load().catch(function () {}); });
    if (S.preview && S.userId && window.SiloCanvasSetup) {
      S.setup = guidedSetup(user, bootMove);
      void S.setup.start();
    }
    try {
      await loadAll();
      // The record beside it is drawn from what was just read.
      if (itemAsked && S.moves === bootMove) { S.cameBy = 'items'; void S.items.arrive(asked.get('item')).catch(function () {}); }
      if (S.preview) {
        try {
          void loadPickups().catch(function () {});
          await loadChats();
          // A reload comes back to the chat it was on, whole, unless the
          // person has already asked for something else.
          if (!boardAsked && !buildAsked && !itemAsked && S.moves === bootMove && S.ask && S.ask.restored && chatOf(S.askConversationId)) await openChat(S.askConversationId);
        } catch (e) { S.chats = S.chats || []; }
      }
      // Kept answers are personal and optional: before 20261215100000 is
      // applied there are none, and Today is drawn as before.
      try { await loadKept(); } catch (e) { S.kept = []; }
      // A read's follow-up is optional: before 20261217010000 there is none.
      try { await loadFollow(); } catch (e) { S.follow = null; }
    } catch (e) {
      S.root.querySelector('[data-head]').appendChild(el('div', 'tc-focus-empty tc-focus-empty--bad', 'Today could not be read: ' + String((e && e.message) || e)));
      return;
    }
    render();
    await refresh();
    subscribeLive();
    // What SILO prepared since the last visit leads, once.
    var seen = 0;
    try { seen = Number(localStorage.getItem(prepSeenKey())) || 0; } catch (e) { seen = 0; }
    var fresh = S.prep.filter(function (w) { return new Date(w.created_at).getTime() > seen; })[0];
    try { localStorage.setItem(prepSeenKey(), String(Date.now())); } catch (e) { /* this visit */ }
    if (fresh && !S.preview && S.mode === 'story' && !S.cur) go('prep', fresh.id);
    // Outcomes arrive later than the press (a ship date, a status someone
    // else changes), so the page reads again every five minutes -- never
    // while the tab is hidden, and never on top of a read already running.
    setInterval(function () {
      if (document.hidden || S.reading) return;
      refresh();
    }, 5 * 60 * 1000);
  }

  window.SiloToday = { boot: boot, refresh: function () { return refresh(); }, _shapeOf: shapeOf, _keysLiteral: keysLiteral };
})();
