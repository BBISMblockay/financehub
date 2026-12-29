/* /v2/today.html — a question typed on Today is answered ON Today.
 *
 * Blake, 2026-12-15: "ask silo needs to generate answer and canvas reporting
 * here not go to ask silo"; "It's not about linking to it, it's about bringing
 * generative and actions and data to this page". Mockup signed off:
 * https://claude.ai/artifact/TrXe3oJE974cvrxFNAFQy6
 *
 * ONE ENGINE. The answer comes from the same silo-chat function Ask SILO uses,
 * with the same request (async delivery, collected from silo_chat_responses by
 * request id), so cost, credit, refusals and the audit trail are Ask SILO's
 * own. Nothing here asks a model anything else.
 *
 * THE PICTURE IS RE-READ, NOT TRUSTED. silo-chat hands back the statements it
 * ran, not their rows. The picture re-runs the last one that succeeded through
 * chat_run_readonly_query, as the reader, so what is drawn is what this person
 * may see now -- and the same statement is what Keep, Pin and Every Monday
 * save.
 *
 * Pure helpers (no DOM) are exported for the unit suite.
 */
(function (global) {
  'use strict';

  var POLL_FIRST = 2000, POLL_LATER = 4000, WAIT_MS = 330000;

  function uuid() {
    if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* A pick the answer is waiting on (silo-chat offer_choice): the options are
   * the answer. Each is a label and the ask it sends when pressed. */
  function choiceOf(c) {
    if (!c || typeof c !== 'object' || !Array.isArray(c.options)) return null;
    var options = c.options.filter(function (o) {
      return o && typeof o.label === 'string' && o.label.trim() && typeof o.ask === 'string' && o.ask.trim();
    }).slice(0, 8).map(function (o) { return { label: o.label.trim().slice(0, 140), ask: o.ask.trim().slice(0, 600) }; });
    return options.length ? { question: typeof c.question === 'string' ? c.question.slice(0, 200) : '', options: options } : null;
  }

  /* A dashboard's words say what stands out, never how to use the buttons
   * drawn under it: a sentence about saving, pinning or scheduling goes. */
  var HOW_TO = /\b(buttons?|save dashboard|keep on today|pin (?:it )?to today|every monday|schedule it|press save|click save)\b/i;
  function noButtonHowTo(text) {
    // Paragraph by paragraph: joined into one, a note's rule printed as "---".
    return text.split(/\n\s*\n/).map(function (p) {
      return p.split(/(?<=[.!?])(?=\s)/).filter(function (s) { return !HOW_TO.test(s); }).join('').trim();
    }).filter(Boolean).join('\n\n') || text;
  }

  /* The sources an answer read (silo-chat source-ledger.mjs), live or final.
   * Only what the server recorded, and only the states it knows. */
  var SOURCE_STATES = { checking: 1, read: 1, partial: 1, unavailable: 1 };
  function sourcesOf(raw) {
    var seen = {};
    return (Array.isArray(raw) ? raw : []).slice(0, 40).filter(function (x) {
      if (!x || typeof x.label !== 'string' || !x.label.trim() || SOURCE_STATES[x.state] !== 1 || seen['$' + x.label]) return false;
      return (seen['$' + x.label] = true);
    }).map(function (x) {
      return { label: x.label.trim().slice(0, 80), state: x.state, empty: x.empty === true,
        at: typeof x.read_at === 'string' && !isNaN(Date.parse(x.read_at)) ? x.read_at : null };
    });
  }

  /* The app this answer needs signed in to, for the button beside it. */
  function signInOf(raw) {
    if (!raw || typeof raw.connection_id !== 'string' || !raw.connection_id || typeof raw.label !== 'string' || !raw.label.trim()) return null;
    return { connection_id: raw.connection_id, label: raw.label.trim().slice(0, 80), only: raw.only === true, answered: raw.answered === true };
  }

  /* What the server said, in the one shape the page draws. A failure keeps
   * the server's own words: they say whether asking again can work. */
  function normalise(status, data) {
    data = data || {};
    var ok = status >= 200 && status < 300 && !data.error;
    var queries = Array.isArray(data.queries_run) ? data.queries_run.filter(function (q) { return typeof q === 'string'; }) : [];
    var good = Array.isArray(data.successful_query_indices)
      ? data.successful_query_indices.filter(function (i) { return Number.isInteger(i) && i >= 0 && i < queries.length; })
      : [];
    var tiles = ok ? tilesOf(data.canvas_tiles, queries, good) : null;
    // A build (compose_silo_build): checked again and drawn by silo-builds.mjs.
    var build = ok && data.canvas_build && typeof data.canvas_build === 'object' && typeof data.canvas_build.title === 'string'
      && data.canvas_build.spec && Array.isArray(data.canvas_build.spec.blocks) ? data.canvas_build : null;
    return {
      ok: ok,
      status: status,
      answer: ok ? (tiles || build ? noButtonHowTo(String(data.answer || '')) : String(data.answer || '')) : '',
      queries: queries,
      good: good,
      tiles: tiles,
      build: build,
      canvasNativeSkill: ok && data.canvas_native_skill && !Array.isArray(data.canvas_native_skill) &&
        typeof data.canvas_native_skill === 'object' ? data.canvas_native_skill : null,
      trackerDraft: ok && typeof data.canvas_tracker_draft?.title === 'string' ? data.canvas_tracker_draft : null,
      choice: ok ? choiceOf(data.choice) : null,
      signIn: ok ? signInOf(data.sign_in) : null,
      reports: ok && Array.isArray(data.silo_reports_used) ? data.silo_reports_used.slice(0, 16) : [],
      // null: an answer from before the server kept the list.
      checked: ok && Array.isArray(data.sources_checked) ? sourcesOf(data.sources_checked) : null,
      sources: ok && Array.isArray(data.sources) ? data.sources.slice(0, 16) : [],
      actions: ok && Array.isArray(data.proposed_actions) ? data.proposed_actions.filter(function (a) { return a && a.id; }) : [],
      error: ok ? null : String(data.error || ('SILO answered ' + status)),
      retryable: !ok && data.retryable !== false && !data.credit_exhausted && !data.provider_spend_limit && !data.company_changed,
      requestId: typeof data.request_id === 'string' ? data.request_id : null
    };
  }

  /* A look at the catalog, or a statement that reads no table, is how an
   * investigation finds its way: never a picture, never something kept.
   * (silo-chat's canvas-tiles-lib.mjs applies the same test server-side.) */
  function isDiagnostic(sql) {
    var s = String(sql || '').replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
    if (/\b(?:information_schema|pg_catalog)\b|\bpg_(?:class|attribute|namespace|proc|views|matviews|tables|stat\w*|constraint|indexes)\b/i.test(s)) return true;
    return !/\bfrom\b/i.test(s);
  }

  /* The statement the picture is drawn from: the last one that ran clean and
   * is not a diagnostic. An answer with no such statement has no picture,
   * never a guessed one. */
  // An ungrouped count is usually a check ("how many rows, how many null"),
  // so a statement that measures something is preferred over it.
  function isProbe(sql) {
    return /^\s*select\s+count\s*\(/i.test(String(sql || '').replace(/^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*/g, '')) && !/\bgroup\s+by\b/i.test(sql);
  }
  function pictureQuery(res) {
    if (!res || !res.good || !res.good.length) return null;
    for (var pass = 0; pass < 2; pass++) {
      for (var i = res.good.length - 1; i >= 0; i--) {
        var q = res.queries[res.good[i]];
        if (q && !isDiagnostic(q) && (pass === 1 || !isProbe(q))) return q;
      }
    }
    return null;
  }

  /* A dashboard answer (show_canvas_tiles): each tile is a statement THIS
   * answer ran clean, re-checked here against the answer's own list. */
  var TILE_KINDS = { kpi: 1, line: 1, bars: 1, table: 1 };
  var COL = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
  function tilesOf(raw, queries, good) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tiles)) return null;
    var out = [], kpis = 0;
    raw.tiles.slice(0, 24).forEach(function (t) {
      if (out.length >= 6 || !t || typeof t !== 'object' || !TILE_KINDS[t.kind] || typeof t.title !== 'string' || !t.title.trim()) return;
      var i = t.query_index;
      if (!Number.isInteger(i) || good.indexOf(i) < 0 || queries[i] !== t.sql || isDiagnostic(t.sql)) return;
      if (t.kind === 'kpi' && ++kpis > 4) return;
      var tile = { kind: t.kind, title: t.title.trim().slice(0, 60), sql: t.sql };
      ['value', 'compare', 'label'].forEach(function (k) { if (typeof t[k] === 'string' && COL.test(t[k])) tile[k] = t[k]; });
      if (/^(money|number|percent|ratio)$/.test(t.format || '')) tile.format = t.format;
      out.push(tile);
    });
    if (!out.length) return null;
    var order = { kpi: 0, line: 1, bars: 1, table: 2 };
    out.sort(function (a, b) { return order[a.kind] - order[b.kind]; });
    var next = (Array.isArray(raw.next) ? raw.next : []).filter(function (n) {
      return n && typeof n.label === 'string' && n.label.trim() && typeof n.ask === 'string' && n.ask.trim();
    }).slice(0, 4).map(function (n) { return { label: n.label.trim().slice(0, 40), ask: n.ask.trim().slice(0, 300) }; });
    var model = { title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 80) : 'Dashboard', tiles: out };
    if (next.length) model.next = next;
    return model;
  }

  /* Ask, exactly as Ask SILO asks. history is [{role, content}] of this
   * Today conversation; the new question is appended here. */
  /* While SILO reads, its own row says which sources it has asked for
   * (silo_chat_progress, the asker's only). Collected beside the answer: a
   * read that fails or finds nothing changes nothing on the page. */
  async function follow(o, requestId, done) {
    var shown = '';
    while (!done() && !(o.cancelled && o.cancelled())) {
      await sleep(o.progressEvery || 1500);
      if (done()) return;
      var got;
      try { got = await o.db.from('silo_chat_progress').select('sources').eq('request_id', requestId).maybeSingle(); } catch (e) { return; }
      if (!got || got.error) return;
      var list = got.data ? sourcesOf(got.data.sources) : [], key = JSON.stringify(list);
      if (list.length && key !== shown && !done() && !(o.cancelled && o.cancelled())) { shown = key; o.onProgress(list); }
    }
  }

  /* End a question that is still being answered: a mark on its own progress
   * row, which silo-chat reads between steps. True once the mark is kept. */
  async function stop(o) {
    try {
      var r = await o.db.from('silo_chat_progress').upsert({ request_id: o.requestId, company_entity_id: o.companyId, stopped_at: new Date().toISOString() }, { onConflict: 'request_id' });
      return !(r && r.error);
    } catch (e) { return false; }
  }

  async function send(o) {
    var finished = false, end = function (x) { finished = true; return x; };
    try { return end(await ask(o, function (id) { if (o.onStart) o.onStart(id); if (o.onProgress) void follow(o, id, function () { return finished; }); })); }
    finally { finished = true; }
  }
  async function ask(o, started) {
    var s = await o.db.auth.getSession();
    var token = s && s.data && s.data.session && s.data.session.access_token;
    if (!token) return normalise(401, { error: 'Your sign-in has expired. Reload the page, then ask again.', retryable: false });
    var requestId = uuid();
    var history = (o.history || []).map(function (m) {
      var turn = { role: m.role, content: m.content };
      if (m.private === true) turn.private = true;
      if (o.beacon && m.role === 'assistant' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(m.action_id || '')) turn.action_id = m.action_id;
      return turn;
    }).concat([{ role: 'user', content: String(o.question).slice(0, 4000) }]);
    var tz = null;
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) { tz = null; }
    // Stopped before it was ever sent.
    if (o.cancelled && o.cancelled()) return null;
    var askedAt = Date.now();
    var res, data;
    started(requestId);
    try {
      res = await fetch(o.functionsUrl + '/silo-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: o.anonKey || '', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ history: history, request_id: requestId, async: true, company_entity_id: o.companyId,
          time_zone: tz, conversation_id: o.conversationId || null, ...(o.beacon ? { surface: 'beacon', ...(o.skipSignIn ? { skip_sign_in: true } : {}), ...(o.artifactContext ? { canvas_artifact_context: o.artifactContext } : {}), ...(o.buildContext ? { canvas_build_context: o.buildContext } : {}), ...(o.about ? { canvas_about: o.about } : {}) } : o.canvas ? { asked_from: 'canvas' } : {}) })
      });
      data = await res.json().catch(function () { return {}; });
    } catch (e) {
      return normalise(0, { error: 'SILO could not be reached. Check the connection and ask again.' });
    }
    var status = Number(data && data.http_status) || res.status;
    if (res.status === 202 && data && data.pending) {
      var polls = 0;
      while (Date.now() - askedAt < (o.waitMs || WAIT_MS)) {
        if (o.cancelled && o.cancelled()) return null;
        await sleep(polls < 10 ? (o.pollFirst || POLL_FIRST) : (o.pollLater || POLL_LATER));
        polls += 1;
        var got = await o.db.from('silo_chat_responses').select('http_status, response').eq('request_id', requestId).maybeSingle();
        if (got && got.data && got.data.response) {
          var r = normalise(Number(got.data.http_status) || 200, got.data.response);
          r.requestId = r.requestId || requestId;
          return r;
        }
      }
      return normalise(504, { error: 'The answer is taking longer than expected. Ask again in a minute.' });
    }
    var out = normalise(status, data);
    out.requestId = out.requestId || requestId;
    return out;
  }

  /* ------------------------------------------------------------ the words */

  /* An answer is markdown. Today shows it as plain sentences (never HTML: the
   * model reads data outsiders can write). The first sentence leads. */
  function plain(md) {
    return String(md || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/^\s*\|.*\|\s*$/gm, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '• ')
      .replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1')
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1$2')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  function split(md) {
    var p = plain(md);
    if (!p) return { lead: '', rest: [] };
    var paras = p.split(/\n\s*\n/).map(function (x) { return x.replace(/\s*\n\s*/g, ' ').trim(); }).filter(Boolean);
    var first = paras[0];
    // The lead is the first sentence: a period followed by a space and a
    // capital, not a decimal point or "e.g.".
    var m = first.match(/^(.{20,240}?[.!?])\s+(?=[A-Z$"(])/);
    var lead = m ? m[1] : first.length > 240 ? first.slice(0, 239) + '…' : first;
    var rest = [];
    if (m) rest.push(first.slice(m[0].length).trim());
    else if (first.length > 240) rest.push(first);
    return { lead: lead, rest: rest.concat(paras.slice(1)).filter(Boolean) };
  }

  /* -------------------------------------------------------- the picture */

  function num(v) {
    if ((typeof v !== 'number' && typeof v !== 'string') || (typeof v === 'string' && !v.trim())) return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  var DATE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)?)?$/;
  var ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  var MONEY = /(amount|revenue|sales|spend|cost|total|price|usd|dollars|value|balance|paid|due|owed|net|gross|profit|margin_usd|aov|subtotal)/i;
  var PCT = /(pct|percent|rate|share|ratio)$/i;
  // A count named with a money word ("total_units", "units_sold", "order_count")
  // is a count: the count word wins.
  var COUNT = /(^|_)(units|qty|quantity|quantities|count|counts|orders|items|transactions|txns|customers|skus|pieces|pcs|cartons|days)(_|$)/i;
  var MONEY_WORD = /(amount|revenue|spend|cost|price|usd|dollars|balance|profit|subtotal|aov)/i;
  function isMoney(col) { return MONEY_WORD.test(col) || (MONEY.test(col) && !COUNT.test(col)); }
  var LY = /(^|_)(ly|last_year|prior|previous|prev|before|last_week|lw|baseline|target|plan|budget)(_|$)/i;

  /* Each column's kind from its values: number, date, text, unreadable. A
   * column with no value at all, or none to read, is left out of the picture. */
  function profile(rows) {
    var cols = rows.length ? Object.keys(rows[0]).filter(function (c) { return /\p{L}/u.test(c); }) : [];
    return cols.map(function (c) {
      var vals = rows.map(function (r) { return r[c]; }).filter(function (v) { return v !== null && v !== undefined && v !== ''; });
      var kind = !vals.length ? 'empty'
        : vals.every(function (v) { return num(v) !== null; }) ? 'number'
        : vals.every(function (v) { return typeof v === 'string' && DATE.test(v); }) ? 'date'
        // A record's id, or a list or object, is nothing a person reads.
        : vals.every(function (v) { return typeof v === 'object' || (typeof v === 'string' && ID.test(v)); }) ? 'unreadable'
        : 'text';
      return { name: c, kind: kind };
    });
  }

  /* Which picture the rows make, by their shape and nothing else:
   *   one row with numbers           -> figures
   *   a label + one or two numbers   -> bars (a second number named like a
   *                                     comparison is drawn as its shadow)
   *   anything else                  -> a table */
  function plan(rows, beacon) {
    if (!Array.isArray(rows) || !rows.length) return { kind: 'none' };
    // Positional result rows cannot name a metric (Object.keys would name them "0", "1", …).
    if (rows.some(function (r) { return !r || typeof r !== 'object' || Array.isArray(r); })) return { kind: 'unlabeled' };
    var p = profile(rows).filter(function (c) { return c.kind !== 'empty' && c.kind !== 'unreadable'; });
    if (!p.length) return { kind: 'unlabeled' };
    var nums = p.filter(function (c) { return c.kind === 'number'; });
    var labels = p.filter(function (c) { return c.kind === 'text' || c.kind === 'date'; });
    if (beacon && rows.length > 1 && rows.length <= 20) {
      var platform = labels.find(function (c) { return /^(?:ad[_ ]?|source[_ ]?)?platform$/i.test(c.name); });
      var spend = nums.find(function (c) { return /^(?:(?:total|ad|paid)[_ ])?spend(?:[_ ]usd)?$/i.test(c.name); });
      if (platform && spend && rows.every(function (r) {
        var value = num(r[spend.name]);
        return typeof r[platform.name] === 'string' && r[platform.name].trim() && value !== null && value >= 0;
      }) && new Set(rows.map(function (r) { return r[platform.name].trim().toLowerCase(); })).size === rows.length) {
        return { kind: 'platform_spend', label: platform.name, value: spend.name };
      }
    }
    if (rows.length === 1 && nums.length) return { kind: 'figures', cols: nums.slice(0, 4).map(function (c) { return c.name; }) };
    if (rows.length >= 2 && rows.length <= 31 && labels.length >= 1 && nums.length >= 1 && nums.length <= 2) {
      var a = nums[0].name, b = nums[1] ? nums[1].name : null;
      if (b && LY.test(a) && !LY.test(b)) { var t = a; a = b; b = t; }
      return { kind: 'bars', label: labels[0].name, value: a, compare: b && LY.test(b) ? b : null, second: b && !LY.test(b) ? b : null };
    }
    return { kind: 'table', cols: p.filter(function (c) { return c.kind !== 'empty'; }).slice(0, 6).map(function (c) { return c.name; }) };
  }

  function words(col) { return String(col).replace(/_/g, ' ').replace(/\s+/g, ' ').trim(); }
  function fmt(v, col) {
    var n = num(v);
    if (n === null) return v === null || v === undefined || v === '' ? '—' : String(v);
    if (PCT.test(col)) return (Math.abs(n) <= 1.5 && !/pct|percent/i.test(col) ? Math.round(n * 1000) / 10 : Math.round(n * 10) / 10) + '%';
    if (isMoney(col)) return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 });
    return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  function shortFmt(v, col) {
    var n = num(v);
    if (n === null) return '';
    var a = Math.abs(n), m = isMoney(col);
    var s = a >= 1e6 ? (a / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M' : a >= 1e4 ? Math.round(a / 1e3) + 'k' : a >= 1e3 ? (a / 1e3).toFixed(1) + 'k' : String(Math.round(a * 10) / 10);
    return (n < 0 ? '-' : '') + (m ? '$' : '') + s;
  }
  function labelOf(v) {
    if (typeof v === 'string' && DATE.test(v)) {
      var d = new Date(v.length === 10 ? v + 'T12:00:00' : v);
      if (!isNaN(d)) return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    }
    var s = String(v === null || v === undefined ? '—' : v);
    return s.length > 14 ? s.slice(0, 13) + '…' : s;
  }

  global.SiloTodayAsk = {
    send: send, stop: stop, normalise: normalise, pictureQuery: pictureQuery, isDiagnostic: isDiagnostic, tilesOf: tilesOf, newConversationId: uuid,
    plain: plain, split: split, profile: profile, plan: plan,
    fmt: fmt, shortFmt: shortFmt, labelOf: labelOf, words: words, num: num
  };
})(typeof window !== 'undefined' ? window : globalThis);
