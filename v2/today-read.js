/* /v2/today.html — SILO's read on a story.
 *
 * Blake, 2026-12-16: "not great consultant?", "needs to be more alive", then
 * "yes go … make sure we are agentifying this page, not just dashboarding"
 * on https://claude.ai/artifact/2KpuETitWWsz6q8d8M4apE.
 *
 * A read is ONE Ask SILO answer about one story (today-ask.js send: the
 * silo-chat engine, its metering, credit, refusals and audit), asked to find
 * the cause in the data and name one move. What it is told is only what the
 * story already says on screen; every number in the answer comes from a
 * query the engine ran as the reader. silo_today_reads remembers it per
 * person and per story value (free to open again), caps it per workspace a
 * day, and records when the move was taken for the next day's follow-up.
 *
 * Pure helpers (no DOM) here; the canvas draws.
 */
(function (global) {
  'use strict';

  var MAX_WORDS = 90;

  function clip(s, n) { s = String(s === null || s === undefined ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

  /* The question a read asks. `s` = { area, title, headline, stake, records:
   * [{type,key}], rows: [first rows of the story], before: the last read's
   * first sentence for this story when its value has not moved }. */
  function question(s) {
    var lines = [];
    lines.push('SILO\'s read for the Today page. The story ' + (s.area ? 'in ' + s.area + ' ' : '') + '"' + clip(s.title, 120) + '" says: ' + clip(s.headline, 300));
    if (s.stake) lines.push('At stake: ' + clip(s.stake, 80) + '.');
    if (s.records && s.records.length) lines.push('Records it names: ' + s.records.slice(0, 8).map(function (r) { return r.type + ' ' + clip(r.key, 60); }).join(', ') + '.');
    if (s.rows && s.rows.length > 1) {
      var cols = Object.keys(s.rows[0]).filter(function (c) { return !/^(headline|stake_usd|stake_label|forecast|as_of|records|watch|open_href)$/.test(c); }).slice(0, 4);
      if (cols.length) lines.push('Its top rows (' + cols.join(', ') + '): ' + s.rows.slice(0, 6).map(function (r) { return cols.map(function (c) { return clip(r[c], 40); }).join(' / '); }).join('; ') + '.');
    }
    if (s.before) lines.push('Your last read of this story, which has not moved since, said: "' + clip(s.before, 300) + '" Look at it from a different angle this time.');
    lines.push('Find the CAUSE in the data with at most 4 read-only queries: break it down by whatever explains most of it (vendor, product, purchase order, person, date, channel). Then answer in plain words, at most ' + MAX_WORDS + ' words: first one sentence naming the cause with its numbers, then the ONE move that fixes the most of it today and what it is worth. If SILO or a connected tool can carry that move out, propose it as an action. No headings, no tables, no list of options.');
    return lines.join('\n');
  }

  /* What each statement the engine ran read, as one line a statement:
   * "sales_by_day, v_product_cost". Only names, never the SQL. */
  function trace(queries) {
    var out = [];
    (queries || []).forEach(function (q) {
      var names = [], re = /\b(?:from|join)\s+(?:public\.)?"?([a-z_][a-z0-9_]*)"?/gi, m;
      while ((m = re.exec(String(q || '')))) {
        var n = m[1].toLowerCase();
        if (names.indexOf(n) < 0 && !/^(lateral|unnest|generate_series|jsonb_array_elements|select)$/.test(n)) names.push(n);
      }
      if (names.length) out.push(names.slice(0, 4).join(', '));
    });
    return out.slice(0, 6);
  }

  /* The follow-up the next day: what was done, what the story said then, and
   * what it says now ('quiet' when its check has nothing to raise). */
  function followWords(r, nowHeadline) {
    if (!r || !r.acted_at) return null;
    var when = new Date(r.acted_at);
    var day = isNaN(when) ? '' : when.toLocaleDateString('en-US', { weekday: 'long' });
    return {
      did: (day ? day + ': ' : '') + clip(r.acted_label || 'the move', 120),
      then: clip(r.headline || '', 240),
      now: nowHeadline ? clip(nowHeadline, 240) : null
    };
  }

  global.SiloTodayRead = { question: question, trace: trace, followWords: followWords, MAX_WORDS: MAX_WORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.SiloTodayRead;
})(typeof window !== 'undefined' ? window : globalThis);
