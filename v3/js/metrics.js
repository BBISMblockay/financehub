/* ==========================================================================
   SILO v3 — metric definitions and comparison arithmetic
   --------------------------------------------------------------------------
   Two questions that were previously answered in four places each:

     "How do I combine this column?"     -- summing a rate is not a number.
     "How much did it change?"           -- a rate changes in POINTS.

   field-semantics.js already answers "what does this column mean" (currency
   / count / percent / date / category). This file is the layer above it:
   given a semantic, HOW is the column aggregated, what is it called, and
   what does a change in it mean. Nothing here touches ECharts or the DOM.

   ── Ratios are aggregated from their parts, never from themselves ────────
   The single most common wrong number on a dashboard is a rolled-up rate.
   Conversion of 2% over 100 sessions and 10% over 10,000 sessions is not
   6%; it is 9.9%. Averaging the two is wrong and summing them is not even
   a quantity. So a ratio is only ever aggregated when its NUMERATOR and
   DENOMINATOR are both present in the same result -- sum both, then divide
   -- and where they are not, the aggregate is refused and says why. An
   honest blank beats a plausible number.

   `RATIOS` maps the ratio columns SILO actually produces onto the pair
   they come from. It is a lookup, not a heuristic: a column named
   `conversion_rate` in a report that returns neither sessions nor orders
   cannot be pooled, and inventing a denominator would be worse than
   refusing.

   ── Total sales is not net sales ─────────────────────────────────────────
   They differ by discounts, returns and (depending on the report) shipping
   and tax, and the two live side by side in SILO's own sales rollups. A
   dashboard that labels either one "Sales" makes the difference invisible
   at exactly the moment someone is comparing two tiles. Both are labelled
   in full, always, and the label comes from here so it reads the same on
   every surface.
   ========================================================================== */
(function (global) {
  'use strict';

  /* Canonical labels for the columns SILO's reports keep returning. Only
     names whose short form is genuinely ambiguous or wrong are listed --
     the generic title-caser in chart-adapter.js handles the rest, and a
     dictionary that tries to name every column goes stale. */
  const LABELS = {
    net_sales: 'Net Sales',
    total_sales: 'Total Sales',
    gross_sales: 'Gross Sales',
    online_net_sales: 'Online Net Sales',
    units: 'Units',
    units_sold: 'Units Sold',
    qty: 'Qty',
    orders: 'Orders',
    order_count: 'Orders',
    aov: 'AOV',
    roas: 'ROAS',
    mer: 'MER',
    ad_spend: 'Ad Spend',
    sessions: 'Sessions',
    conversion_rate: 'Conversion Rate',
    sell_through_pct: 'Sell-through',
    margin_pct: 'Margin',
  };

  /* A ratio and the two columns it is the ratio OF. Pooled correctly when
     both are in the same result; refused when they are not. */
  const RATIOS = {
    conversion_rate: { numerator: 'orders', denominator: 'sessions', scale: 100 },
    aov: { numerator: 'net_sales', denominator: 'orders', scale: 1 },
    roas: { numerator: 'online_net_sales', denominator: 'ad_spend', scale: 1 },
    mer: { numerator: 'net_sales', denominator: 'ad_spend', scale: 1 },
    sell_through_pct: { numerator: 'units_sold', denominator: 'units_received', scale: 100 },
    margin_pct: { numerator: 'gross_margin', denominator: 'net_sales', scale: 100 },
  };

  /* Which aggregate is DEFENSIBLE for a semantic. A rate is deliberately
     absent from the summable set: see the file header. */
  const SUMMABLE = new Set(['currency', 'count', 'number']);

  const label = (name) => LABELS[String(name || '').toLowerCase()] || null;

  // 'fraction' is a percentage stored as 0-1 (see field-semantics.js); it is
  // every bit as much a rate as 'percent'.
  const isRate = (semantic) => semantic === 'percent' || semantic === 'fraction';

  // These ratios do not always carry their underlying parts in the result.
  // Treat them as ratios even when saved metadata says "number".
  const NON_ADDITIVE = new Set(['weeks_of_cover', 'weeks_on_hand', 'claimed_roas', 'real_online_roas', 'claim_ratio', 'cost_per_conversion']);

  /** The ratio definition for a column, if SILO knows one. */
  function ratioFor(name) {
    return RATIOS[String(name || '').toLowerCase()] || null;
  }

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,%\s]/g, ''));
    return Number.isFinite(n) ? n : null;
  }

  function sumOf(rows, field) {
    let total = 0;
    let seen = 0;
    for (const r of rows || []) {
      const n = num(r[field]);
      if (n === null) continue;
      total += n; seen += 1;
    }
    return seen ? total : null;
  }

  /**
   * Is this column a ratio -- one number over another?
   *
   * Two ways to be one, and the ORDER these are asked in was the bug. A
   * `percent` semantic is the obvious case. But AOV is dollars and ROAS is
   * a plain number, and neither is a percentage, so asking only the
   * semantic left both on the summable path: AOV of $10 and $100 summed to
   * $110, and ROAS of 2 and 8 summed to 10.
   *
   * `RATIOS` is a lookup, deliberately, not a heuristic over names. A guess
   * here would start refusing ordinary totals, which is a worse failure
   * than the one it fixes.
   */
  function isRatio(field, semantic) {
    return !!ratioFor(field) || NON_ADDITIVE.has(String(field || '').toLowerCase()) || isRate(semantic);
  }

  /* first/last/min/max/count SELECT one row's value. They do not combine
     several into a new ratio, so there is nothing to protect against and
     they are honoured on anything. `sum` and `avg` are the two that
     manufacture a number, and they are the two a ratio has to intercept. */
  const PICKS_A_ROW = new Set(['first', 'last', 'min', 'max', 'count']);

  /**
   * Roll a column up across rows, honestly.
   *
   * Returns { value, method, note } or { value: null, refused, note }.
   * `method` names what was actually done, so a caller can print it --
   * "pooled from orders ÷ sessions" is a materially different claim from
   * "sum", and a tile that says which one it did is auditable. `overrode`
   * is set when the author asked for something a ratio cannot honour.
   *
   * ── Order of operations, which is the whole fix ──────────────────────
   * The requested aggregate used to be honoured FIRST. That let an explicit
   * `avg` skip the ratio branch entirely -- and chart-adapter's
   * defaultAggregate() returns 'avg' for a percent, so the inspector shows
   * avg on every rate and writes it to visual_config the moment anything
   * else in that panel is touched. A tile silently stopped pooling from
   * that point on, which is exactly the number this module exists to
   * refuse. Ratio-ness is now decided before anything else that combines.
   */
  function aggregate(rows, field, semantic, options) {
    const opts = options || {};
    const requested = opts.aggregate;
    let list = rows || [];
    if (!list.length) return { value: null, note: 'no rows' };

    const measure = measureOf(list, field);
    if (measure && !PICKS_A_ROW.has(requested)) return aggregateMeasure(list, field, measure);
    // Rows that only carry another report's columns say nothing about this one.
    const A = global.SiloAddedData;
    if (A && !measure && !A.isAddedColumn(list, field)) list = A.ownRows(list);

    const nums = list.map((r) => num(r[field])).filter((n) => n !== null);
    if (!nums.length) return { value: null, note: 'no numeric values' };

    // Picking a row is a different question from combining rows, and it is
    // answerable for every kind of column.
    if (requested && PICKS_A_ROW.has(requested)) {
      if (requested === 'first') return { value: nums[0], method: 'first' };
      if (requested === 'last') return { value: nums[nums.length - 1], method: 'last' };
      if (requested === 'min') return { value: Math.min(...nums), method: 'min' };
      if (requested === 'max') return { value: Math.max(...nums), method: 'max' };
      return { value: nums.length, method: 'count' };
    }

    if (isRatio(field, semantic)) {
      // One row is not an aggregation -- it is the value.
      if (list.length === 1) return { value: nums[0], method: 'single row' };

      let def = ratioFor(field);
      const cols = list[0] ? Object.keys(list[0]) : [];
      if (field === 'mer' && !cols.includes('net_sales') && cols.includes('online_net_sales')) def = { ...def, numerator: 'online_net_sales' };
      if (field === 'aov' && !cols.includes('net_sales') && cols.includes('merch_revenue')) def = { ...def, numerator: 'merch_revenue' };
      if (def && cols.includes(def.numerator) && cols.includes(def.denominator)) {
        if (list.some((r) => num(r[def.numerator]) === null || num(r[def.denominator]) === null)) {
          return { value: null, refused: true, note: 'Some rows are missing the values needed for this ratio' };
        }
        const n = sumOf(list, def.numerator);
        const d = sumOf(list, def.denominator);
        if (n !== null && d) {
          // A known ratio's `scale` is the scale of its 'percent' form
          // (conversion_rate is 0-100). A column DECLARED 'fraction' is 0-1
          // and formatValue multiplies it by 100 itself, so applying the
          // x100 here as well printed 9.9% as 992%.
          const scale = semantic === 'fraction' ? 1 : (def.scale || 1);
          const out = {
            value: (n / d) * scale,
            method: `pooled from ${def.numerator} ÷ ${def.denominator}`,
          };
          // Say when the author asked for something else. Overriding a
          // stated choice silently is its own kind of wrong, even when the
          // override is right.
          if (requested && requested !== 'auto') out.overrode = requested;
          return out;
        }
        if (d === 0) return { value: null, refused: true, note: `${def.denominator} totals zero` };
      }

      // No parts in the result: refuse rather than combine. An average of
      // rates is a number, just not the one anybody wanted, and a SUM of
      // ratios -- $110 of AOV, a ROAS of 10 -- is not a quantity at all.
      // A KPI or a total is one headline figure with nowhere to hide a
      // caveat, so the honest output is a blank and the reason.
      return {
        value: null,
        refused: true,
        note: `${isRate(semantic) ? 'a rate' : 'a ratio'} cannot be summed, and `
          + `${isRate(semantic) ? `averaging ${list.length} of them is not the pooled rate` : 'averaging it is not the pooled value'}`
          + (def ? ` — add ${def.numerator} and ${def.denominator} to this report to pool it correctly` : ''),
      };
    }

    // Not a ratio. An explicit non-sum choice is the author's, as asked.
    if (requested === 'avg') {
      return { value: nums.reduce((a, b) => a + b, 0) / nums.length, method: 'avg' };
    }
    if (SUMMABLE.has(semantic) || semantic === undefined) {
      return { value: nums.reduce((a, b) => a + b, 0), method: 'sum' };
    }
    return { value: null, refused: true, note: `${semantic} values do not add up` };
  }

  // ── Calculated measures ──────────────────────────────────────────────
  /* A measure is a formula saved on the report beside its other column
     facts: columns_metadata[key] = { semantic, label, formula }. It is a
     column like any other to a chart, a table or a KPI, with one difference
     that matters: a group's value is the formula worked out over the
     group's rows, never the sum of its rows' values. Gross margin % by
     month and its total both divide the right two sums.

     The definitions travel ON the rows, under a symbol no caller lists or
     prints, because every roll-up already receives rows and nothing else in
     common. Copying a row keeps it. */
  const MODEL = Symbol('silo.measures');
  const modelOf = (rows) => (rows && rows[0] && rows[0][MODEL]) || null;
  const measureOf = (rows, field) => { const m = modelOf(rows); return m ? m.defs.get(field) || null : null; };
  const isMeasure = (rows, field) => !!measureOf(rows, field);

  /** Every formula saved for a widget: its report's, then its own. */
  function measuresFor(widget) {
    const out = {};
    const add = (from) => {
      for (const [k, v] of Object.entries(from || {})) {
        if (v && typeof v === 'object' && typeof v.formula === 'string') out[k] = v;
      }
    };
    if (!widget) return out;
    add(widget.report_columns_metadata);
    add((widget.visual_config || {}).local_measures);
    return out;
  }

  /** The typed inputs a widget's drawn measures read, however deep. */
  function measureInputs(widget) {
    const defs = measuresFor(widget);
    const keys = Object.keys(defs);
    if (!keys.length) return [];
    const { local_measures: _own, local_parameters: _in, field_semantics: _sem, ...cfg } = widget.visual_config || {};
    const drawn = new Set();
    const read = (v) => {
      if (typeof v === 'string') drawn.add(v);
      else if (v && typeof v === 'object') Object.values(v).forEach(read);
    };
    read(cfg);
    const everything = widget.visual_type === 'table' && !(Array.isArray(cfg.columns) && cfg.columns.length);
    const queue = keys.filter((k) => everything || drawn.has(k));
    const seen = new Set();
    const inputs = new Set();
    while (queue.length) {
      const k = queue.pop();
      if (seen.has(k)) continue;
      seen.add(k);
      const f = global.SiloFormula.parse(defs[k].formula);
      if (f.error) continue;
      f.inputs.forEach((i) => inputs.add(i));
      queue.push(...f.names.map((n) => keyNamed(defs, n)).filter(Boolean));
    }
    return Array.from(inputs);
  }

  /** A measure can be named by its key or by the name a person gave it. */
  function keyNamed(defs, name) {
    if (Object.prototype.hasOwnProperty.call(defs, name)) return name;
    const want = String(name).trim().toLowerCase();
    return Object.keys(defs).find((k) => String(defs[k].label || '').trim().toLowerCase() === want) || null;
  }

  function envFor(model) {
    if (!model.env) {
      model.env = {
        all: model.all, totals: new Map(),
        count: (rows) => (global.SiloAddedData ? global.SiloAddedData.ownRows(rows) : rows).length,
        input: (k) => { const v = model.inputs[k]; const n = v === '' || v === null || v === undefined ? NaN : Number(v); return Number.isFinite(n) ? n : null; },
        roll: (rows, name, fn) => {
          const key = model.columns.has(name) ? name : keyNamed(model.formulas, name);
          const def = key && model.defs.get(key);
          if (def && !model.columns.has(key)) return global.SiloFormula.evaluate(def.ast, rows, model.env);
          const sem = model.semantics[name];
          const res = aggregate(rows, name, sem, { aggregate: fn || 'sum' });
          if (res.refused) model.note = res.note;
          return res.value === undefined ? null : res.value;
        },
      };
    }
    return model.env;
  }

  function aggregateMeasure(rows, field, def) {
    const model = modelOf(rows);
    if (def.error) return { value: null, refused: true, note: def.error };
    model.note = null;
    const value = global.SiloFormula.evaluate(def.ast, rows, envFor(model));
    if (value === null && model.note) return { value: null, refused: true, note: model.note };
    return { value, method: 'calculated' };
  }

  /**
   * Check a formula against what a report returns. `columns` is the result's
   * own columns ({name, type}); `measures` the other saved formulas.
   *
   * @returns {{ast, names, inputs, addsUp, semantic}|{error}}
   */
  function checkFormula(formula, { key, columns, measures, semantics, inputs }) {
    const F = global.SiloFormula;
    const parsed = F.parse(formula);
    if (parsed.error) return parsed;
    const byName = new Map((columns || []).map((c) => [c.name, c]));
    const defs = Object.assign({}, measures, key ? { [key]: { ...((measures || {})[key] || {}), formula } } : null);
    // Names a filter reads may be text; names that are rolled up may not.
    const rolled = new Set();
    (function walk(n) {
      if (!n || typeof n !== 'object') return;
      if (n.k === 'name') rolled.add(n.v);
      if (n.k === 'roll' && n.arg) { if (n.fn !== 'count') rolled.add(n.arg.v); return; }
      [n.arg, n.l, n.r].concat(n.args || []).forEach(walk);
    })(parsed.ast);
    for (const n of parsed.names) {
      const col = byName.get(n);
      if (!col && !keyNamed(defs, n)) return { error: `Nothing here is called ${n}` };
      if (col && rolled.has(n) && col.type !== 'number' && col.nonNull !== 0) return { error: `${n} is not a number` };
    }
    // sum( ) of a measure means that measure over the matching rows. The
    // others would need a number per row, which a measure does not have.
    let misused = null;
    (function walk(n) {
      if (!n || typeof n !== 'object') return;
      if (n.k === 'roll' && n.arg && n.fn !== 'sum' && !byName.has(n.arg.v)) misused = n.arg.v;
      [n.arg, n.l, n.r].concat(n.args || []).forEach(walk);
    })(parsed.ast);
    if (misused) return { error: `${misused} is a measure: use it on its own or inside sum( )` };
    if (inputs) {
      const missing = parsed.inputs.find((i) => !inputs.includes(i));
      if (missing) return { error: `Add an input called ${missing}` };
    }
    // Follow measures through measures; meeting one again is a loop.
    const visit = (k, path) => {
      if (path.includes(k)) return true;
      const f = F.parse(defs[k].formula);
      return !f.error && f.names.some((n) => { const next = byName.has(n) ? null : keyNamed(defs, n); return next && visit(next, path.concat(k)); });
    };
    if (key && visit(key, [])) return { error: 'This measure refers back to itself' };
    if (!key && parsed.names.some((n) => { const k = byName.has(n) ? null : keyNamed(defs, n); return k && visit(k, []); })) {
      return { error: 'This measure refers back to itself' };
    }

    const sem = (n) => (semantics || {})[n];
    const nameAddsUp = (n) => {
      if (byName.has(n)) return !isRatio(n, sem(n));
      const f = F.parse(defs[keyNamed(defs, n)].formula);
      return !f.error && F.addsUp(f.ast, nameAddsUp);
    };
    const adds = F.addsUp(parsed.ast, nameAddsUp);
    const firstOf = (names) => names.map((n) => (byName.has(n) ? sem(n) : (defs[keyNamed(defs, n)] || {}).semantic)).find(Boolean);
    return { ...parsed, addsUp: adds, semantic: adds ? firstOf(Array.from(rolled)) || 'number' : 'number' };
  }

  /**
   * The report's rows with every measure worked out as a column. Rows come
   * back untouched when there is nothing to add, so a report without
   * measures costs nothing.
   */
  function withMeasures(rows, formulas, { columns, semantics, inputs } = {}) {
    if (!Array.isArray(rows) || !rows.length || !Object.keys(formulas || {}).length) return rows;
    const cols = columns || Object.keys(rows[0]).map((name) => ({ name, type: 'number' }));
    const own = new Set(cols.map((c) => c.name));
    const model = { defs: new Map(), columns: own, formulas, semantics: semantics || {}, inputs: inputs || {}, env: null, note: null };
    for (const key of Object.keys(formulas)) {
      const check = checkFormula(formulas[key].formula, { key: own.has(key) ? undefined : key, columns: cols, measures: formulas, semantics });
      // A report of several queries keeps its measures together, so one
      // written for another query's columns is simply not this one's.
      if (check.error && !own.has(key)) continue;
      model.defs.set(key, check);
    }
    if (!model.defs.size) return rows;
    const added = Array.from(model.defs.keys()).filter((k) => !own.has(k));
    const out = rows.map((r) => Object.assign({}, r, { [MODEL]: model }));
    model.all = out;
    for (const r of out) for (const k of added) r[k] = aggregateMeasure([r], k, model.defs.get(k)).value;
    return out;
  }

  /** Do this column's values add up across groups? */
  function addsUp(rows, field, semantic) {
    const m = measureOf(rows, field);
    return m && !m.error ? m.addsUp : !isRatio(field, semantic);
  }

  /**
   * Change between two values, in the unit the metric is actually measured
   * in.
   *
   * A rate changes in PERCENTAGE POINTS: 4% to 5% is +1pp, and calling it
   * +25% is a different (and usually more flattering) statement about a
   * different quantity. Both are returned so a caller can print the right
   * one and, where it helps, the other in parentheses.
   */
  function change(current, prior, semantic) {
    const c = num(current);
    const p = num(prior);
    if (c === null || p === null) return { ok: false, reason: 'one side is missing' };
    const absolute = c - p;
    const out = { ok: true, absolute, current: c, prior: p, semantic };
    if (isRate(semantic)) {
      // A fraction's points are its difference x100: 0.042 to 0.051 is
      // +0.9pp, not +0.009pp.
      out.points = semantic === 'fraction' ? absolute * 100 : absolute;
      out.unit = 'pp';
      out.direction = absolute === 0 ? 'flat' : absolute > 0 ? 'up' : 'down';
      // The relative change of a rate is still computable and is still a
      // real thing; it is just not what "change" means for a rate.
      out.percent = p === 0 ? null : (absolute / Math.abs(p)) * 100;
      return out;
    }
    out.unit = '%';
    out.percent = p === 0 ? null : (absolute / Math.abs(p)) * 100;
    out.direction = absolute === 0 ? 'flat' : absolute > 0 ? 'up' : 'down';
    if (p === 0) out.note = 'no prior value to divide by';
    return out;
  }

  // ── Period arithmetic ──────────────────────────────────────────────────
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  };

  /** Whole days in an INCLUSIVE range. 1st to 7th is 7 days, not 6. */
  function inclusiveDays(from, to) {
    const a = parse(from); const b = parse(to);
    if (!a || !b) return null;
    return Math.round((b - a) / 86400000) + 1;
  }

  /**
   * The window immediately before an inclusive range, of the same length.
   *
   * Stated explicitly rather than "last month": for 1–7 Sep this is
   * 25–31 Aug, and a caller is expected to print those dates. A comparison
   * whose window the reader cannot see is a comparison they cannot check.
   */
  function priorPeriod(from, to) {
    const days = inclusiveDays(from, to);
    if (!days) return null;
    const a = parse(from);
    const end = new Date(a.getFullYear(), a.getMonth(), a.getDate() - 1);
    const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (days - 1));
    return { from: iso(start), to: iso(end), days, basis: 'previous period' };
  }

  /**
   * The same calendar window one year earlier.
   *
   * Calendar-shifted, not 365-day-shifted, because "last year" means the
   * same dates -- and 29 Feb is snapped back to 28 Feb rather than silently
   * becoming 1 March.
   */
  function priorYear(from, to) {
    const a = parse(from); const b = parse(to);
    if (!a || !b) return null;
    const shift = (d) => {
      const y = d.getFullYear() - 1;
      const day = Math.min(d.getDate(), new Date(y, d.getMonth() + 1, 0).getDate());
      return iso(new Date(y, d.getMonth(), day));
    };
    return { from: shift(a), to: shift(b), days: inclusiveDays(from, to), basis: 'same dates last year' };
  }

  /**
   * Is this comparison even answerable?
   *
   * Refuses rather than manufacturing one: two rows is not a trend, and a
   * period whose length nobody knows cannot have a "previous period".
   */
  function canCompare(kind, context) {
    const ctx = context || {};
    if (kind === 'previous_row') {
      return ctx.rowCount >= 2
        ? { ok: true }
        : { ok: false, reason: 'needs at least two rows to have a previous one' };
    }
    if (kind === 'previous_period' || kind === 'previous_year') {
      if (!ctx.from || !ctx.to) {
        return { ok: false, reason: 'needs a date range on the dashboard to know what the previous period is' };
      }
      return { ok: true };
    }
    if (kind === 'column') {
      return ctx.hasColumn ? { ok: true } : { ok: false, reason: 'the comparison column is not in this result' };
    }
    return { ok: false, reason: 'unknown comparison' };
  }

  global.SiloMetrics = {
    LABELS, RATIOS, SUMMABLE,
    label, isRate, isRatio, ratioFor, aggregate, change, addsUp,
    withMeasures, measuresFor, measureInputs, checkFormula, isMeasure, keyNamed,
    inclusiveDays, priorPeriod, priorYear, canCompare,
    _num: num, _iso: iso, _parse: parse,
  };
})(window);
