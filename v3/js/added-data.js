/* Columns a tile brings in from another report.
 *
 * The two reports are never joined. The other report is totalled to the
 * columns both have in common, in the database, and its rows are laid beside
 * the tile's own. Every roll-up then sums each side alone, so a day with two
 * sales rows and one ad row does not count the ad spend twice.
 *
 *   visual_config.added = [{
 *     report_id, query_index, title,
 *     on:      [{ base: 'day', theirs: 'spend_date' }],
 *     columns: [{ from: 'spend', as: 'spend', label, semantic }] }]
 *
 * Where a column has no value for how the tile is grouped (ad spend by
 * channel, from a report that only knows the day) it is blank per group and
 * counted in the total. Only values the tile already has are kept, so adding a
 * year of ad spend to a two-week tile does not make it a year long.
 */
'use strict';
(function (global) {
  /** On every row of a tile with added data: { columns: Set }. */
  const ADDED = Symbol('silo.added');
  /** On a row that holds only added columns. */
  const EXTRA = Symbol('silo.extra');

  const blank = (v) => v === null || v === undefined || v === '';
  const setsOf = (widget) => {
    const list = ((widget || {}).visual_config || {}).added;
    return Array.isArray(list) ? list.filter((s) => s && s.report_id && (s.on || []).length && (s.columns || []).length) : [];
  };

  // ── Rows ───────────────────────────────────────────────────────────────
  const isExtra = (row) => !!(row && row[EXTRA]);
  const isAddedColumn = (rows, name) => !!(rows && rows[0] && rows[0][ADDED] && rows[0][ADDED].columns.has(name));
  /** The tile's own rows, without the ones that only carry added columns. */
  const ownRows = (rows) => (rows && rows[0] && rows[0][ADDED] ? rows.filter((r) => !r[EXTRA]) : rows || []);
  /** What a chart grouped by these fields can place. */
  const placeable = (rows, fields) => (rows && rows[0] && rows[0][ADDED]
    ? rows.filter((r) => !r[EXTRA] || fields.every((f) => !f || f in r)) : rows || []);

  /* The same day written three ways is still the same day. A timestamp with a
     real time in it is left alone: which day it falls on is not ours to say. */
  function keyPart(v) {
    if (blank(v)) return null;
    const s = String(v).trim();
    const midnight = /^(\d{4}-\d{2}-\d{2})[T ]00:00(?::00(?:\.0+)?)?(?:Z|[+-]00(?::?00)?)?$/.exec(s);
    if (midnight) return midnight[1];
    if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
    return s.toLowerCase();
  }
  function keyOf(row, fields) {
    const parts = fields.map((f) => keyPart(row[f]));
    return parts.includes(null) ? null : JSON.stringify(parts);
  }

  /** A tile's own rows with each set's columns laid beside them. */
  function stack(rows, sets) {
    if (!rows.length || !sets.length) return rows;
    const mark = { columns: new Set(sets.flatMap((s) => s.columns.map((c) => c.as))) };
    const none = Object.fromEntries(Array.from(mark.columns, (c) => [c, null]));
    const out = rows.map((r) => Object.assign({}, r, none, { [ADDED]: mark }));
    const after = new Map();
    for (const set of sets) {
      const mine = new Map();
      rows.forEach((r, i) => {
        const k = keyOf(r, set.on.map((p) => p.base));
        if (k !== null) mine.set(k, (mine.get(k) || []).concat(i));
      });
      // One row per day on both sides: the column simply sits on that row.
      const single = Array.from(mine.values()).every((at) => at.length === 1);
      for (const r of set.rows || []) {
        const at = mine.get(keyOf(r, set.on.map((p) => p.theirs)));
        if (!at) continue;
        const values = {};
        for (const c of set.columns) if (!blank(r[c.from])) values[c.as] = Number(r[c.from]);
        if (single) {
          const row = out[at[0]];
          for (const [k, v] of Object.entries(values)) row[k] = (row[k] || 0) + v;
          continue;
        }
        const extra = Object.assign({ [ADDED]: mark, [EXTRA]: true }, Object.fromEntries(set.on.map((p) => [p.base, rows[at[0]][p.base]])), values);
        after.set(at[0], (after.get(at[0]) || []).concat(extra));
      }
    }
    // Beside the row they belong to, so a tile in its own order keeps it.
    return after.size ? out.flatMap((r, i) => [r].concat(after.get(i) || [])) : out;
  }

  // ── The query ──────────────────────────────────────────────────────────
  const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;

  /**
   * The other report, totalled to the shared columns. The cast is through
   * text because a report can return a number as text, and an empty string is
   * not a number.
   */
  function totalSql(sql, set) {
    const keys = set.on.map((p) => ident(p.theirs)).join(', ');
    const sums = set.columns.map((c) => `sum(nullif(${ident(c.from)}::text, '')::numeric) as ${ident(c.from)}`).join(', ');
    // On its own line, so a comment that ends the report's SQL ends there.
    return `select ${keys}, ${sums}\nfrom (\n${String(sql).trim().replace(/;\s*$/, '')}\n) as added\ngroup by ${keys}\norder by ${keys}`;
  }

  // ── Lining two reports up ──────────────────────────────────────────────
  const plain = (n) => String(n).toLowerCase().replace(/[^a-z0-9]/g, '');
  const matched = (mine, theirs) => { let n = 0; for (const v of mine) if (theirs.has(v)) n += 1; return n; };
  const keysIn = (rows, fields) => new Set(rows.map((r) => keyOf(r, fields)).filter((k) => k !== null));

  /** @returns {{hit:number, of:number}} how many of the tile's values the other rows have */
  function matchOf(rows, theirRows, on) {
    const mine = keysIn(rows, on.map((p) => p.base));
    return { hit: matched(mine, keysIn(theirRows, on.map((p) => p.theirs))), of: mine.size };
  }

  /**
   * The ways these two results can be lined up, best first. Decided by the
   * VALUES, because one report's `day` is another's `spend_date`.
   *
   * @returns {Array<{on, hit, of}>}
   */
  function waysToMatch(rows, theirRows, { across } = {}) {
    const C = global.SiloChart;
    const own = ownRows(rows);
    const mine = C.dimensionsOf(C.profileColumns(own)).filter((c) => c.type !== 'boolean' && !isAddedColumn(rows, c.name));
    const theirs = C.dimensionsOf(C.profileColumns(theirRows)).filter((c) => c.type !== 'boolean');
    const singles = [];
    for (const m of mine) {
      const best = theirs.map((t) => ({ on: [{ base: m.name, theirs: t.name }], same: plain(m.name) === plain(t.name),
        ...matchOf(own, theirRows, [{ base: m.name, theirs: t.name }]) }))
        .filter((w) => w.hit > 0)
        .sort((a, b) => b.hit - a.hit || Number(b.same) - Number(a.same))[0];
      if (best) singles.push(best);
    }
    singles.sort((a, b) => Number(b.on[0].base === across) - Number(a.on[0].base === across)
      || Number(b.same) - Number(a.same) || b.hit / b.of - a.hit / a.of);
    const taken = new Set();
    const all = singles.filter((w) => !taken.has(w.on[0].theirs) && taken.add(w.on[0].theirs)).flatMap((w) => w.on);
    if (all.length < 2) return singles;
    const both = { on: all, ...matchOf(own, theirRows, all) };
    // Lining up on both only helps if it finds about as much as one alone.
    const good = both.hit && both.hit / both.of >= 0.9 * (singles[0].hit / singles[0].of);
    return good ? [both].concat(singles) : both.hit ? singles.concat(both) : singles;
  }

  /** The columns of the other report that can be totalled, and so added. */
  function addable(theirRows, metadata, catalogIndex) {
    const C = global.SiloChart;
    const M = global.SiloMetrics;
    const prof = C.profileColumns(theirRows);
    const semantics = global.SiloFieldSemantics.semanticMap(prof, { reportMetadata: metadata, catalogIndex });
    return C.measuresOf(prof)
      .filter((c) => c.nonNull && ['currency', 'count', 'number'].includes(semantics[c.name]) && !M.isRatio(c.name, semantics[c.name]))
      .map((c) => ({ from: c.name, semantic: semantics[c.name],
        label: ((metadata || {})[c.name] || {}).label || C.columnLabel(c.name, {}) }));
  }

  /** Give each picked column a name nothing in the tile uses yet. */
  function named(columns, taken, title) {
    const used = new Set(taken.map((n) => n.toLowerCase()));
    return columns.map((c) => {
      let as = c.from;
      for (let n = 2; used.has(as.toLowerCase()); n += 1) as = `${c.from}_${n}`;
      used.add(as.toLowerCase());
      return { ...c, as, label: as === c.from ? c.label : `${c.label} (${title})` };
    });
  }

  // ── The reports behind them ────────────────────────────────────────────
  /** Fetch the added reports once and hang them on the tiles that use them. */
  async function load(sb, widgets) {
    const need = (widgets || []).filter((w) => setsOf(w).some((s) => !(w.added_reports || {})[s.report_id]));
    if (!need.length) return;
    const ids = Array.from(new Set(need.flatMap((w) => setsOf(w).map((s) => s.report_id))));
    const { data } = await sb.from('silo_chat_saved_reports_v')
      .select('id, title, queries_run, parameters, columns_metadata, visibility').in('id', ids);
    for (const w of need) {
      w.added_reports = Object.assign({}, w.added_reports);
      for (const r of data || []) if (ids.includes(r.id)) w.added_reports[r.id] = r;
    }
  }

  /** A set as something that reads SQL, or null when its report is out of reach. */
  function readOf(widget, set) {
    const report = (widget.added_reports || {})[set.report_id];
    const sql = report && (report.queries_run || [])[set.query_index || 0];
    return sql ? { id: widget.id, query_sql: totalSql(sql, set), report_parameters: report.parameters || [] } : null;
  }

  /** Every query a board runs: each tile's own, then what it added. */
  const reads = (widgets) => (widgets || []).flatMap((w) => [w].concat(setsOf(w).map((s) => readOf(w, s)).filter(Boolean)));

  /** columns_metadata for the added columns, so they are named and formatted. */
  const metadataOf = (widget) => Object.fromEntries(setsOf(widget).flatMap((s) => s.columns.map((c) => [c.as, { label: c.label, semantic: c.semantic, source: 'added' }])));

  global.SiloAddedData = {
    setsOf, isExtra, isAddedColumn, ownRows, placeable, stack, totalSql,
    waysToMatch, matchOf, addable, named, load, readOf, reads, metadataOf,
  };
})(window);
