/* ==========================================================================
   SILO v3 — chart adapter
   --------------------------------------------------------------------------
   The one place that knows how to turn (rows, visual_config) into a drawn
   visual. Nothing else in v3 talks to ECharts.

   Rows arrive as plain objects straight from the read-only query runner, so the
   adapter starts by PROFILING them: it has no schema to consult and must
   decide from the values themselves which columns are dimensions and which
   are measures. Everything downstream -- the recommendation, the inspector's
   field pickers, the axis formatting -- is built on that profile.

   What a column MEANS lives in field-semantics.js, not here. This file asks
   "how do I print a currency value"; that one answers "is this column
   currency at all", grounded in the report's saved metadata and the
   database's own column types rather than in a regex over the name.

   Deliberately not here: anything that rewrites SQL. A widget's dataset is
   whatever its saved report's query returned. Sort/limit/top-N and
   aggregation are applied to those returned rows, client side, which is
   honest about the fact that the query runner caps every result at 1000
   rows per page (dashboard-renderer.js pages a table widget past that;
   see its header for why charts don't).

   One visual has no rows at all: answerHtml() renders a saved report's
   ANSWER text (prose, not a dataset) as sanitized markdown. It is here
   alongside tableHtml/matrixHtml/kpiHtml because this file is already "how
   is a widget body rendered", not because markdown parsing is ECharts.
   ========================================================================== */
(function (global) {
  'use strict';

  // ── Theme ────────────────────────────────────────────────────────────
  // Every colour, font and mark size comes from v2/beacon-chart-theme.js,
  // which is the ONE place a chart colour is decided and the file
  // scripts/check-chart-palette.mjs measures in CI. This module had carried
  // its own copies; the two then drifted apart from beacon's tokens (ink
  // #26303d against beacon's #070c10, and a dark ground of #2b3038 painted
  // inside a tile that is really #0f1519 — a visibly lighter grey box).
  //
  // Required, not optional. A fallback copy here would be a second palette
  // for the CI check to miss, which is the whole failure this replaces, so
  // a page that forgets the script tag gets a loud error instead of
  // unmeasured colours.
  const BCT = global.BeaconChartTheme;
  if (!BCT) {
    throw new Error('chart-adapter: v2/beacon-chart-theme.js must load first');
  }

  const MARKS = BCT.MARKS;
  const SANS = BCT.SANS;
  const MONO = BCT.MONO;

  /**
   * A hex colour at a given alpha, as rgba().
   *
   * Only ever fed the palette and ink constants from the theme, which are
   * all 6-digit hex by construction (see that file's note on why they are
   * not the beacon oklch() tokens), so there is no 3-digit or
   * named-colour path to get wrong.
   */
  function withAlpha(hex, a) {
    const h = String(hex).replace('#', '');
    const n = parseInt(h, 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  /**
   * The fill under a single line: the series colour at the top, fading to
   * nothing at the axis.
   *
   * Written as a PLAIN OBJECT rather than through echarts.graphic.
   * LinearGradient because this module is loaded by the unit suites in
   * node, where no echarts global exists -- and every option builder is
   * exercised there. ECharts accepts this form directly.
   */
  function verticalFade(colour, dark) {
    return {
      type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
      colorStops: [
        { offset: 0, color: withAlpha(colour, dark ? 0.28 : 0.20) },
        { offset: 1, color: withAlpha(colour, 0) },
      ],
    };
  }

  const isDark = BCT.isDark;
  const theme = BCT.theme;

  // ── Column profiling ─────────────────────────────────────────────────
  // Postgres hands jsonb numerics back as JS numbers, but a numeric column
  // that overflows a double, or a money column selected as text, arrives as
  // a string. So the check is "does every non-null value parse as a finite
  // number", not typeof.
  const DATE_RE = /^\d{4}-\d{2}-\d{2}([T ]|$)/;

  // Past this many bars a horizontal ranking is taller than any tile it sits
  // in, so the orientation flips back and long names truncate again. 20 is
  // the point at which a 320px-tall tile still gives each bar ~14px.
  const HORIZONTAL_MAX_BARS = 20;
  // The least height, in px, a row needs for its name to be printed.
  const MIN_NAMED_ROW = 9;

  // Room kept at the right-hand edge for the direct end labels. A name plus
  // a compacted figure ('Wholesale  $1.2M') at 11px runs to about 100px; the
  // rest is the 6px the label stands off its own line end.
  const END_LABEL_GUTTER = 108;


  // Room for a horizontal bar's value label, drawn outside the bar. A
  // compacted figure ('$412k') at 10px mono runs to about 44px, plus the
  // label's own offset.
  const VALUE_LABEL_GUTTER = 56;

  // Dimension names that describe a whole being split up, rather than a
  // list being ranked. Used only by recommend(); the user can pick donut
  // for anything.
  const COMPOSITION_RE = /(channel|location|store|type|category|status|source|platform|segment|region|department|gender|state|country)/i;

  function looksNumeric(v) {
    if (typeof v === 'number') return Number.isFinite(v);
    if (typeof v !== 'string' || v.trim() === '') return false;
    return Number.isFinite(Number(v));
  }
  /** Without the rows that only hold columns added from another report. */
  const ownRows = (rows) => (global.SiloAddedData ? global.SiloAddedData.ownRows(rows) : rows);

  function looksDate(v) {
    return typeof v === 'string' && DATE_RE.test(v);
  }

  /**
   * @returns {{name:string, type:'number'|'date'|'string'|'boolean'|'json', distinct:number, nonNull:number}[]}
   */
  /**
   * The one gate between a database value and an href/src attribute.
   *
   * ONLY http(s), and no whitespace. That rejects javascript:, data:,
   * vbscript: and file: -- every scheme that turns a rendered link into
   * script execution -- and also protocol-relative "//evil.com", which
   * silently inherits the page's scheme. Anything that fails this is
   * rendered as ordinary escaped text instead, never as a link.
   */
  function isHttpUrl(v) {
    return typeof v === 'string' && /^https?:\/\/[^\s<>"']+$/i.test(v.trim());
  }
  const safeUrl = (v) => (isHttpUrl(v) ? String(v).trim() : null);

  const IMAGE_NAME_RE = /(image|img|thumb|thumbnail|photo|picture|avatar|creative)/i;
  const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|svg)(\?|#|$)/i;
  /** An image is a URL that either looks like one or is named like one. */
  function looksImageColumn(name, vals) {
    if (IMAGE_NAME_RE.test(name)) return true;
    return vals.length > 0 && vals.every((v) => IMAGE_EXT_RE.test(String(v)));
  }

  function profileColumns(rows) {
    if (!Array.isArray(rows) || !rows.length) return [];
    const names = Object.keys(rows[0] || {});
    const sample = rows.slice(0, 200);
    return names.map((name) => {
      const vals = sample.map((r) => r[name]).filter((v) => v !== null && v !== undefined && v !== '');
      const distinct = new Set(sample.map((r) => String(r[name]))).size;
      let type = 'string';
      // A measure is a number even where no single row has a value for it.
      if (global.SiloMetrics && global.SiloMetrics.isMeasure(rows, name)) type = 'number';
      // So is one brought in from another report, which may start blank.
      else if (global.SiloAddedData && global.SiloAddedData.isAddedColumn(rows, name)) type = 'number';
      else if (!vals.length) type = 'string';
      // A jsonb column arrives as a real object or array. It is neither a
      // dimension nor a measure -- there is nothing to plot -- and calling
      // it a string is how it ended up rendered as "[object Object]".
      else if (vals.some((v) => v !== null && typeof v === 'object')) type = 'json';
      else if (vals.every((v) => typeof v === 'boolean')) type = 'boolean';
      else if (vals.every(looksDate)) type = 'date';
      else if (vals.every(looksNumeric)) type = 'number';
      // Decided by the VALUES, not the name: every non-null value is an
      // http(s) URL. A column *named* `link` might hold anything, but a
      // column full of URLs is a link whatever it is called.
      else if (vals.every(isHttpUrl)) type = looksImageColumn(name, vals) ? 'image' : 'url';
      return { name, type, distinct, nonNull: vals.length };
    });
  }

  /* Composite map key. A single non-printing byte, so two dimension values
     can never collide by containing the separator themselves -- 'A|B' x 'C'
     and 'A' x 'B|C' are different cells. */
  const SEP = String.fromCharCode(0);

  const NOT_A_FIELD = new Set(['json', 'url', 'image']);
  const dimensionsOf = (prof) => prof.filter((c) => c.type !== 'number' && !NOT_A_FIELD.has(c.type));
  const measuresOf = (prof) => prof.filter((c) => c.type === 'number');

  /**
   * Suggest a visual for a freshly added widget. Intentionally conservative:
   * table is the answer whenever the shape is ambiguous, because a table is
   * never WRONG -- it just isn't the most expressive choice. A chart that
   * picks the wrong dimension is worse than a table.
   */
  function recommend(rows, semantics) {
    const prof = profileColumns(rows);
    const dims = dimensionsOf(prof);
    // A column that profiles as a number is not necessarily something worth
    // plotting -- an id, a year, a rank all profile as numbers. Semantics
    // let the recommendation prefer a column that actually MEANS a
    // quantity, and fall back to raw profiling when nothing is known.
    const allMeas = measuresOf(prof);
    const ranked = allMeas.slice().sort((a, b) =>
      measureRank(semanticOf(b.name, semantics, prof)) - measureRank(semanticOf(a.name, semantics, prof)));
    const meas = ranked.length ? ranked : allMeas;

    if (!rows || !rows.length || !prof.length) return { visual_type: 'table', visual_config: {} };
    // Nested JSON is not plottable. Ask SILO returns this shape often --
    // json_agg/row_to_json reads well in prose and charts not at all.
    if (prof.some((c) => c.type === 'json')) return { visual_type: 'table', visual_config: {} };

    // One row, one number: that is a KPI, whatever it is called.
    if (rows.length === 1 && meas.length >= 1) {
      return { visual_type: 'kpi', visual_config: { y_field: meas[0].name, aggregate: 'first' } };
    }
    if (!meas.length || !dims.length) return { visual_type: 'table', visual_config: {} };

    const measure = meas[0].name;
    const dateDim = dims.find((d) => d.type === 'date');
    // A date axis is a time series; drawing it as a bar chart sorted by
    // value would scramble the one ordering that carries meaning.
    if (dateDim) {
      return { visual_type: 'line', visual_config: { x_field: dateDim.name, y_field: measure, sort: 'x_asc', limit: 0, aggregate: defaultAggregate(semanticOf(measure, semantics, prof)) } };
    }
    const dim = dims[0];
    // Donut only when the dimension really is a composition. "Few rows" is
    // not enough of a test on its own: a top-4-products query has few rows
    // and is a ranking, and drawing a ranking as a donut invites reading
    // the top seller as a share of all sales when the query only returned
    // four of thousands of products. So the name has to say composition
    // too -- and bar stays the fallback, since bar is never actively
    // misleading, only sometimes less expressive.
    if (COMPOSITION_RE.test(dim.name) && dim.distinct <= 6 && rows.length <= 8) {
      return { visual_type: 'donut', visual_config: { x_field: dim.name, y_field: measure, sort: 'desc', limit: 8, aggregate: defaultAggregate(semanticOf(measure, semantics, prof)) } };
    }
    return { visual_type: 'bar', visual_config: { x_field: dim.name, y_field: measure, sort: 'desc', limit: 10, aggregate: defaultAggregate(semanticOf(measure, semantics, prof)) } };
  }

  // ── Value formatting ─────────────────────────────────────────────────
  // Driven by SEMANTIC, not by name. The name-based guessing that used to
  // live here is now the last of four layers in field-semantics.js.
  function semanticOf(name, semantics, profile) {
    const s = semantics && semantics[name];
    if (s) return typeof s === 'string' ? s : s.semantic;
    const col = (profile || []).find((c) => c.name === name);
    return global.SiloFieldSemantics.resolve(name, col ? col.type : 'number', {}).semantic;
  }

  // Which numeric column is most likely the thing someone wants plotted.
  // Money first, then counts, then plain numbers; a rate last, because a
  // rate is usually a supporting column rather than the subject.
  const MEASURE_RANK = { currency: 4, count: 3, number: 2, percent: 1 };
  const measureRank = (semantic) => MEASURE_RANK[semantic] || 0;

  // Kept for callers that only have a name (and for the inspector's "auto"
  // label). Ungrounded on purpose -- it is the fallback, not the answer.
  function inferFormat(fieldName) {
    if (!fieldName) return 'number';
    return global.SiloFieldSemantics.resolve(fieldName, 'number', {}).semantic;
  }

  function toNumber(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function formatValue(v, semantic) {
    const n = toNumber(v);
    if (n === null) return v === null || v === undefined ? '' : String(v);
    if (semantic === 'currency') {
      return n.toLocaleString(undefined, {
        style: 'currency', currency: 'USD',
        maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2,
      });
    }
    if (semantic === 'fraction') {
      // Declared 0-1: always x100, whatever the size. Rates under 10%
      // keep two decimals -- a conversion rate of 2.97% printed as 3%, or an
      // unsubscribe rate of 0.17% as 0.2%, loses the digit anyone compares.
      const scaled = n * 100;
      return `${scaled.toLocaleString(undefined, { maximumFractionDigits: Math.abs(scaled) < 10 ? 2 : 1 })}%`;
    }
    if (semantic === 'percent') {
      // Values arrive either as 0-1 fractions or as already-scaled 0-100
      // percentages depending on the query. Guessing wrong by 100x is the
      // kind of error nobody catches on a dashboard, so only treat a value
      // as a fraction when it cannot be anything else.
      const scaled = Math.abs(n) <= 1 ? n * 100 : n;
      return `${scaled.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
    }
    // A count is a whole thing. Printing 19,362.5 units is not a rounding
    // preference, it is a category error -- so counts never get decimals
    // even when an average produces one.
    if (semantic === 'count') return Math.round(n).toLocaleString();
    return n.toLocaleString(undefined, { maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 2 });
  }

  /** "Dec 24" for a YYYY-MM-DD value, with the year when it is not this one. */
  function shortDay(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(String(v));
    if (!m) return v;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? null : { year: 'numeric' }) });
  }

  // Compact axis labels -- a y-axis reading "1,250,000" three times over
  // eats the plot area a small tile does not have.
  function compact(v, semantic, headline) {
    const n = toNumber(v);
    if (n === null) return '';
    const abs = Math.abs(n);
    const unit = abs >= 1e9 ? ['e9', 1e9] : abs >= 1e6 ? ['M', 1e6] : abs >= 1e3 ? ['k', 1e3] : ['', 1];
    const short = `${(n / unit[1]).toLocaleString(undefined, { maximumFractionDigits: unit[1] === 1 ? 0 : headline ? (unit[1] === 1e3 ? 0 : 2) : 1 })}${unit[0] === 'e9' ? 'B' : unit[0]}`;
    return semantic === 'currency' ? (n < 0 ? `-$${short.slice(1)}` : `$${short}`) : (semantic === 'percent' || semantic === 'fraction') ? formatValue(n, semantic) : short;
  }

  // ── Shaping ──────────────────────────────────────────────────────────
  const AGGREGATES = ['sum', 'avg', 'min', 'max', 'count', 'none'];

  /**
   * Sum is right for currency and counts and wrong for rates: averaging
   * three days of 40%/50%/60% gives 50%, summing gives 150%. Percent
   * therefore defaults to avg. 'none' stays available for a query that has
   * already aggregated and must not be touched.
   */
  function defaultAggregate(semantic) {
    return (semantic === 'percent' || semantic === 'fraction') ? 'avg' : 'sum';
  }

  function aggregateValues(nums, agg) {
    if (!nums.length) return null;
    switch (agg) {
      case 'avg': return nums.reduce((a, b) => a + b, 0) / nums.length;
      case 'min': return Math.min(...nums);
      case 'max': return Math.max(...nums);
      case 'count': return nums.length;
      default: return nums.reduce((a, b) => a + b, 0);
    }
  }

  /** One grid cell from the rows that fall in it. */
  function cellValue(cellRows, field, agg) {
    const M = global.SiloMetrics;
    if (M && M.isMeasure(cellRows, field)) return M.aggregate(cellRows, field).value;
    return aggregateValues(cellRows.map((r) => toNumber(r[field])).filter((n) => n !== null), agg);
  }

  /**
   * Apply the widget's dimension/measure/aggregate/sort/limit to the raw
   * rows. Returns null when the config does not name usable fields --
   * callers render a "pick a dimension and a measure" prompt rather than an
   * empty chart, so a half-configured widget says so.
   *
   * Grouping happens BEFORE sort and limit, which is the only order that
   * gives the right answer: taking the top 10 rows and then summing them
   * per product answers a different question than summing per product and
   * then taking the top 10.
   */
  /**
   * How far apart two measures have to sit before they need separate axes.
   * ROAS averages 3.3 while online sales average $38,000 -- on one axis the
   * ROAS line is flat on the floor and tells you nothing. 25x is well past
   * anything that still reads on a shared scale, and comfortably below the
   * gap between a ratio and a currency.
   */
  const SECOND_AXIS_RATIO = 25;

  function medianAbs(nums) {
    const v = nums.filter((n) => n !== null && Number.isFinite(n)).map(Math.abs).sort((a, b) => a - b);
    if (!v.length) return 0;
    return v[Math.floor(v.length / 2)];
  }

  /** The measures a stacked bar piles up: every one not drawn as a line, and
      only when all of them measure the same kind of thing. */
  function stackedPieces(cfg, fields, semOf) {
    if (!cfg.stacked || new Set(fields.map(semOf)).size > 1) return [];
    const lines = Array.isArray(cfg.line_measures) ? cfg.line_measures : [];
    return fields.filter((f) => !lines.includes(f));
  }

  /**
   * Apply the widget's dimension/measures/aggregate/sort/limit to the raw
   * rows. Returns null when the config does not name usable fields --
   * callers render a "pick a dimension and a measure" prompt rather than an
   * empty chart, so a half-configured widget says so.
   *
   * Grouping happens BEFORE sort and limit, which is the only order that
   * gives the right answer: taking the top 10 rows and then summing them
   * per product answers a different question than summing per product and
   * then taking the top 10.
   *
   * MEASURES, plural. cfg.measures is an array of column names; cfg.y_field
   * is the single-measure form every widget built before this used, and is
   * still honoured -- a stored widget must keep drawing exactly what it drew
   * yesterday. points[].value stays the FIRST measure so KPI, donut and the
   * table path are unaffected.
   */
  function shape(rows, config, semantics) {
    const cfg = config || {};
    if (!Array.isArray(rows) || !rows.length) return null;
    const prof = profileColumns(rows);
    const has = (f) => f && prof.some((c) => c.name === f);

    const xField = has(cfg.x_field) ? cfg.x_field : (dimensionsOf(prof)[0] || {}).name;
    const declared = Array.isArray(cfg.measures) && cfg.measures.length ? cfg.measures : [cfg.y_field];
    const fields = declared.filter(has);
    if (!fields.length) {
      const fallback = (measuresOf(prof)[0] || {}).name;
      if (fallback) fields.push(fallback);
    }
    if (!xField || !fields.length) return null;

    const yField = fields[0];
    // A bar's target is a reference mark, not a series, so it is aggregated
    // exactly like the measure but never joins `series` (or the axis choice).
    const targetField = has(cfg.target_field) && !fields.includes(cfg.target_field) ? cfg.target_field : null;
    const wanted = targetField ? fields.concat(targetField) : fields;
    const semantic = semanticOf(yField, semantics, prof);
    const agg = AGGREGATES.includes(cfg.aggregate) ? cfg.aggregate : defaultAggregate(semantic);

    let points;
    let aggregatedFrom = 0;
    let ratioNote = null;
    if (agg === 'none') {
      points = rows.map((r) => ({
        label: r[xField], row: r,
        values: Object.fromEntries(wanted.map((f) => [f, toNumber(r[f])])),
      }));
    } else {
      // Map keyed on the STRING label, but the first row's original label is
      // kept for display -- two rows whose dimension is null and '' must not
      // silently merge into one bar under a key of ''.
      const groups = new Map();
      for (const r of rows) {
        const key = r[xField] === null || r[xField] === undefined ? '\u0000null' : String(r[xField]);
        if (!groups.has(key)) {
          groups.set(key, { label: r[xField], rows: [], nums: Object.fromEntries(wanted.map((f) => [f, []])) });
        }
        const g = groups.get(key);
        for (const f of wanted) {
          const n = toNumber(r[f]);
          if (n !== null) g.nums[f].push(n);
        }
        g.rows.push(r);
      }
      aggregatedFrom = ownRows(rows).length;
      /* Measures that had to be averaged because the report does not return
         the parts they are a ratio OF. Surfaced in the tile's footer -- see
         below for why a chart discloses where a KPI refuses. */
      const unpooled = new Set();
      points = Array.from(groups.values()).map((g) => ({
        label: g.label, row: g.rows[0], rows: g.rows, rowCount: g.rows.length,
        // Each measure is aggregated with the aggregate that suits ITS OWN
        // semantic, not the widget's -- summing a ratio next to summing
        // dollars is how a ROAS column becomes 99 instead of 3.3.
        values: Object.fromEntries(wanted.map((f) => {
          const sem = semanticOf(f, semantics, prof);
          const perField = AGGREGATES.includes(cfg.aggregate) && fields.length === 1
            ? cfg.aggregate : defaultAggregate(sem);

          /* A RATIO is pooled from its numerator and denominator here for
             the same reason a KPI pools it, and through the same function:
             a bar chart of ROAS by platform summing 2 and 8 into 10 while
             the KPI beside it pools them into 5 puts two numbers on one
             board that cannot both be right.
             `perField` is passed through so min/max/first/last still pick a
             row as asked; only sum and avg -- the two that manufacture a
             new ratio -- are overridden. */
          const M = global.SiloMetrics;
          if (M && (M.isMeasure(g.rows, f) || (M.isRatio(f, sem) && g.rows.length > 1))) {
            const rolled = M.aggregate(g.rows, f, sem, { aggregate: perField });
            if (rolled.value !== null && rolled.value !== undefined) return [f, rolled.value];
            if (!rolled.refused) return [f, null];
            /* No parts in the result, so it cannot be pooled. A KPI REFUSES
               here, because one headline number has nowhere to put a
               caveat. A chart is a shape over forty bars and blanking it
               destroys far more than the mis-weighting costs -- so it falls
               back to the unweighted mean, NEVER a sum (a $110 AOV is not a
               quantity at all), and the footer says so. */
            unpooled.add(f);
            return [f, aggregateValues(g.nums[f], 'avg')];
          }
          return [f, aggregateValues(g.nums[f], perField)];
        })),
      }));
      if (unpooled.size) {
        ratioNote = `${Array.from(unpooled).join(', ')} averaged across rows — `
          + 'this report does not return the columns it is a ratio of, so it cannot be pooled';
      }
    }
    // Back-compat: every caller written before multi-measure reads .value.
    for (const p of points) p.value = p.values[yField];

    // A stacked bar ranks by its TOTAL, the pieces added up. Ranked by the
    // first piece alone, "top 15" drops the biggest category on the chart
    // whenever most of it is in another piece. Signed, like a plain bar: sales
    // of 100 with returns of -99 come to 1, and rank below a clean 20 even
    // though their two halves are drawn longer. The tile says "by total".
    const pieces = stackedPieces(cfg, fields, (f) => semanticOf(f, semantics, prof));
    const size = pieces.length < 2 ? (p) => p.value : (p) => {
      const held = pieces.map((f) => p.values[f]).filter((v) => v !== null && v !== undefined);
      return held.length ? held.reduce((a, v) => a + v, 0) : null;
    };
    const sort = cfg.sort || 'desc';
    if (sort === 'desc') points.sort((a, b) => (size(b) ?? -Infinity) - (size(a) ?? -Infinity));
    else if (sort === 'asc') points.sort((a, b) => (size(a) ?? Infinity) - (size(b) ?? Infinity));
    else if (sort === 'x_asc') points.sort((a, b) => String(a.label).localeCompare(String(b.label)));
    else if (sort === 'x_desc') points.sort((a, b) => String(b.label).localeCompare(String(a.label)));
    // sort === 'none' keeps the query's own ORDER BY, which is often the
    // point of the query.

    const totalRows = points.length;
    const limit = Number(cfg.limit) || 0;
    const truncated = limit > 0 && points.length > limit;
    // Keep what gets cut. A ranking can honestly show its top 10 and stop,
    // but a DONUT that drops slices stops being a part-of-whole chart: the
    // percentages it prints are computed over what it was handed, so
    // "Top 10 of 12" silently inflates every one of them. donutOption adds
    // this back as an "Other" slice.
    let dropped = [];
    if (truncated) { dropped = points.slice(limit); points = points.slice(0, limit); }
    const remainder = dropped.length
      ? Object.fromEntries(fields.map((f) => [f, global.SiloMetrics && global.SiloMetrics.isMeasure(rows, f)
        ? global.SiloMetrics.aggregate(dropped.flatMap((p) => p.rows || [p.row]), f).value
        : dropped.reduce((a, p) => a + (p.values[f] ?? 0), 0)]))
      : null;

    // Axis assignment. The first measure owns the left axis; a later one
    // moves right when it means something different (a ratio beside money)
    // or when its typical magnitude is so far off that it would flatten.
    const primarySemantic = semanticOf(yField, semantics, prof);
    const primaryMag = medianAbs(points.map((p) => p.values[yField]));
    const series = fields.map((f, i) => {
      const sem = semanticOf(f, semantics, prof);
      const data = points.map((p) => p.values[f]);
      let axis = 0;
      if (i > 0) {
        const mag = medianAbs(data);
        const differentMeaning = sem !== primarySemantic;
        const differentScale = primaryMag > 0 && mag > 0
          && (primaryMag / mag > SECOND_AXIS_RATIO || mag / primaryMag > SECOND_AXIS_RATIO);
        // Pieces of one bar share its axis however small they are: moved to
        // the right they are drawn as a line and leave the stack.
        if (differentMeaning || (differentScale && !pieces.includes(f))) axis = 1;
      }
      return { field: f, semantic: sem, data, axis };
    });

    return {
      xField, yField, fields, points, series, truncated, totalRows,
      target: targetField ? { field: targetField, semantic: semanticOf(targetField, semantics, prof) } : null,
      // Whether the CATEGORY is time, taken from the column's own profile
      // rather than guessed from a label. A bar chart over time stays
      // vertical and is never shaded as a ranking: time reads left to
      // right, and bottom-to-top is not a reading order anyone has.
      xIsDate: (prof.find((c) => c.name === xField) || {}).type === 'date',
      droppedCount: dropped.length, remainder,
      rankedByTotal: pieces.length > 1 && (sort === 'desc' || sort === 'asc'),
      aggregate: agg,
      // Set only when a ratio measure had to be averaged rather than pooled.
      // The tile prints it; a mis-weighted number that does not say it is
      // mis-weighted is the thing this whole layer exists to prevent.
      ratioNote,
      // Non-zero only when grouping actually collapsed rows -- the foot uses
      // this to say "10 of 46 products (from 1,204 rows)" instead of
      // implying the chart shows every row it was given.
      aggregatedFrom: aggregatedFrom > totalRows ? aggregatedFrom : 0,
      hasSecondAxis: series.some((sr) => sr.axis === 1),
      semantic,
      // Legacy alias: the option builders and older call sites read .format.
      format: semantic,
    };
  }

  // ── ECharts options ──────────────────────────────────────────────────
  function baseOption(t) {
    return {
      color: t.palette,
      backgroundColor: 'transparent',
      textStyle: { fontFamily: SANS, color: t.ink2 },
      animationDuration: 320,
      animationEasing: 'cubicOut',
      animationDurationUpdate: 240,
      tooltip: {
        trigger: 'item',
        backgroundColor: t.surface,
        // Light: no border at all, the shadow does the lifting. Dark: a
        // shadow against a dark ground is invisible, so the hairline is
        // what separates the card from the tile behind it.
        borderColor: t.grid,
        borderWidth: t.dark ? 1 : 0,
        padding: [9, 12],
        textStyle: { color: t.ink, fontSize: 12, fontFamily: SANS },
        extraCssText: 'box-shadow:0 8px 28px rgba(15,23,42,.16);border-radius:10px;',
      },
    };
  }

  /**
   * Should the values be printed ON the marks?
   *
   * Yes by default for a single series of at most MARKS.valueLabelMax
   * points: at that size the number IS the chart and an axis the reader has
   * to estimate against is the dated habit. `show_values` still asks for
   * them above that, up to 24 points, and `show_values: false` still turns
   * them off below it -- an author's explicit choice wins either way, which
   * is why this distinguishes `false` from absent.
   */
  function showValuesOnMarks(cfg, shaped, multi) {
    const n = shaped.points.length;
    if (cfg.show_values === false) return false;
    if (cfg.show_values) return n <= 24;
    return !multi && n > 0 && n <= MARKS.valueLabelMax;
  }

  /**
   * The same question, for an inspector that has to show what the chart is
   * doing rather than what was configured. Takes a shaped result or nothing.
   */
  function valuesOnMarks(cfg, shaped, visualType) {
    // A waterfall has no short-series default: its steps are a bridge, and a
    // number on a spacer bar is not a number. It prints values only when
    // asked, so the box over one reads its own setting and nothing else --
    // otherwise it rendered ticked over a bridge drawing no values, and the
    // first click did nothing visible.
    if (visualType === 'waterfall') return !!(cfg || {}).show_values;
    if (!shaped || !shaped.points) return !!(cfg || {}).show_values;
    return showValuesOnMarks(cfg || {}, shaped, (shaped.series || []).length > 1);
  }

  /**
   * Can up to MARKS.directLabelMax line series be named at their ends
   * instead of in a legend?
   *
   * Only when their last values are far enough apart to be legible side by
   * side. ECharts' endLabel has no collision avoidance ACROSS series, so two
   * series finishing within a few percent of each other print one label over
   * the other -- strictly worse than the legend it replaced. The threshold
   * is a share of the value range the chart actually spans, not an absolute
   * number, because the same gap is readable on one scale and invisible on
   * another.
   */
  const END_LABEL_MIN_GAP = 0.08;

  function endLabelsFit(shaped) {
    const lasts = shaped.series.map((sr) => {
      for (let i = sr.data.length - 1; i >= 0; i -= 1) {
        const v = toNumber(sr.data[i]);
        if (v !== null) return v;
      }
      return null;
    });
    if (lasts.some((v) => v === null)) return false;
    const all = shaped.series.flatMap((sr) => sr.data.map(toNumber)).filter((v) => v !== null);
    if (!all.length) return false;
    // Against the AXIS, not against the data's own range. ECharts' value
    // axis includes zero unless told otherwise, so three series ending at
    // 1.00M, 1.02M and 1.05M span 2.7% of the plot while spanning 27% of
    // their own min-max -- they would pass a test measured the second way
    // and then print on top of one another.
    const hi = Math.max(...all, 0);
    const lo = Math.min(...all, 0);
    const span = hi - lo;
    // A flat chart (every value identical) has no room between any two
    // labels at all, so it keeps its legend.
    if (!(span > 0)) return false;
    const sorted = lasts.slice().sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i += 1) {
      if ((sorted[i] - sorted[i - 1]) / span < END_LABEL_MIN_GAP) return false;
    }
    return true;
  }

  /**
   * A series that MEANS something by its colour (late units, last year):
   * `series_tones` is { column: 'neg' | 'pos' | 'warn' | 'muted' }.
   */
  function toneColour(cfg, field, t) {
    const tone = (cfg.series_tones || {})[field];
    return { neg: t.neg, pos: t.pos, warn: t.warn, muted: t.other }[tone] || null;
  }

  function axisChartOption(kind, shaped, t, config) {
    const cfg = config || {};
    const readerLabels = cfg.readerSeriesLabels;
    // Read-only formatting. ECharts still keys selection, tooltip semantics
    // and series lookup by the original field, even with equal labels.
    const seriesLabel = (name) => readerLabels ? columnLabel(name, readerLabels) : name;
    // Stacking only makes sense when every series measures the same
    // KIND of thing. Dollars stacked on a ratio draws a number that
    // does not exist.
    const sameSemantic = new Set(shaped.series.map((sr) => sr.semantic)).size <= 1;
    const labels = shaped.points.map((p) => (p.label === null || p.label === undefined ? '—' : String(p.label)));
    const multi = shaped.series.length > 1;
    // Horizontal bars only make sense with a single series -- a grouped
    // horizontal bar with two axes is a mess.
    //
    // A RANKED bar -- one measure over a text category -- goes horizontal
    // whatever its label lengths, because that is the orientation in which a
    // category name cannot truncate: vertically, 'Mens Vintage Flannel' gets
    // a 22-character ellipsis and the reader has to hover a bar to learn
    // which product it is. A DATE category stays vertical: time reads
    // left-to-right and a date label is short by construction. Beyond ~20
    // bars horizontal stops fitting a tile, so a long ranking falls back to
    // vertical and keeps the old long-label trigger.
    // Is the category TIME? Not a regex on the first label: that misses
    // 'YYYY-MM' from to_char, 'Nov 2026', an ISO week, and any series whose
    // first point is null (which renders as an em dash) -- and a date series
    // drawn as a ranking reads bottom-to-top, which time does not.
    //
    // The column's own profile is the answer where there is one. The label
    // test stays as a second chance for a date that arrived as text.
    const dateCategory = !!shaped.xIsDate
      || labels.some((l) => DATE_RE.test(l))
      || labels.every((l) => /^\d{4}-\d{2}$/.test(l) || l === '—');
    const longLabels = labels.some((l) => l.length > 14);
    // A ranking is a VALUE sort by definition. That is also the only
    // reliable way to spot a time column a report formatted as text --
    // 'Mon YYYY' from to_char, an ISO week -- which no pattern catches and
    // which, drawn as a ranking, reads bottom-to-top. A chart ordered by its
    // label or by the query's own ORDER BY keeps its orientation.
    const valueSorted = cfg.sort === undefined || cfg.sort === 'desc' || cfg.sort === 'asc';
    const rankable = kind === 'bar' && !multi && !dateCategory && valueSorted;
    // `horizontal` asks for it outright, for a stacked bar over long names: the
    // rows keep the order they arrived in.
    const horizontal = (rankable && (labels.length <= HORIZONTAL_MAX_BARS || longLabels))
      || (kind === 'bar' && !dateCategory && !shaped.hasSecondAxis && (cfg.horizontal === true
        // A stacked ranking over long names, for the same reason as a plain one.
        || (multi && !!cfg.stacked && sameSemantic && valueSorted && longLabels
          && labels.length <= HORIZONTAL_MAX_BARS && !(cfg.line_measures || []).length)));
    // A ranking is MAGNITUDE, not eight identities: one hue stepped by value
    // reads as an order, where eight hues read as eight unrelated things.
    // Only when the bars are actually sorted -- an unsorted bar chart that
    // happens to be horizontal is not a ranking, and shading it by value
    // would imply an order the chart does not have.
    // The value sorts are 'desc' and 'asc' (shape()'s default is 'desc');
    // 'x_asc', 'x_desc' and 'none' order by the label or by the query, which
    // is not a ranking.
    // ...and never when the one series is drawn as a LINE: a line stroked in
    // the ramp's palest step is a near-invisible line, and its area fill is
    // built from slot 0, so the two would not even agree.
    const singleLine = kind === 'line'
      || (Array.isArray(cfg.line_measures) && shaped.series.every((sr) => cfg.line_measures.includes(sr.field)));
    const rankedShading = horizontal && !cfg.stacked && !singleLine && valueSorted;

    // Direct end labels replace the legend for a small number of LINE
    // series. Bars keep their legend: "named at its own end" has no meaning
    // for a grouped bar, where every series ends at the same category and
    // the labels would stack on one another.
    const allLines = kind === 'line'
      || shaped.series.every((sr) => Array.isArray(cfg.line_measures) && cfg.line_measures.includes(sr.field));
    //
    // The `legend` setting has three states, and all three are now reachable
    // from the inspector: unset is this default, 'on' asks for a legend
    // above the chart instead, and 'off' means NEITHER -- it used to mean
    // "no legend", and leaving end labels printed under it would have made
    // Hide draw more chart furniture than Show.
    const directLabels = multi && allLines && !cfg.legend
      && shaped.series.length <= MARKS.directLabelMax
      && !shaped.hasSecondAxis
      && endLabelsFit(shaped);

    const target = targetFor(kind, shaped, cfg);

    // Every bar of a ranking is named while a row has room for a line of
    // text. ECharts drops every other name well before that point.
    const rowHeight = horizontal && cfg.hostHeight && labels.length
      ? (cfg.hostHeight - (multi ? 34 : 16) - 24) / labels.length : 0;
    const nameAll = rowHeight >= MIN_NAMED_ROW;
    // On short rows the usual gap and ring would leave a hairline for a bar.
    const tight = rowHeight > 0 && rowHeight < 16;
    // Names beside the bars may use up to a quarter of the tile.
    const nameMax = horizontal ? Math.min(40, Math.max(22, Math.floor((cfg.hostWidth || 0) / 4 / 6))) : 22;

    const catAxis = {
      type: 'category',
      data: horizontal ? labels.slice().reverse() : labels,
      axisLabel: {
        // A category is a WORD, so it is set in the UI sans. The value
        // axis below stays mono, where tabular figures line up.
        color: t.ink3, fontSize: nameAll ? Math.max(9, Math.min(11, Math.floor(rowHeight) - 1)) : 11, fontFamily: SANS, margin: 10,
        ...(nameAll ? { interval: 0 } : { hideOverlap: true }),
        // Long product titles are the norm in this data set; truncate
        // rather than rotate, the tooltip carries the full name.
        formatter: (v) => (cfg.plain && shaped.xIsDate ? shortDay(v)
          : String(v).length > nameMax ? String(v).slice(0, nameMax - 1) + '…' : v),
      },
      // No baseline and no ticks. The gridlines already state the scale,
      // and a drawn rule under every bar plus a tick per category is the
      // strongest single "spreadsheet chart" tell in the whole option.
      axisLine: { show: false },
      axisTick: { show: false },
    };

    // One value axis per side. The right-hand one exists only when a measure
    // genuinely needs it -- see SECOND_AXIS_RATIO.
    const axisFor = (side) => {
      const own = shaped.series.filter((sr) => sr.axis === side);
      const sem = own.length ? own[0].semantic : shaped.semantic;
      return {
        type: 'value',
        position: side === 1 ? 'right' : 'left',
        alignTicks: true,
        // An author-supplied axis label only goes on the LEFT axis: the
        // right-hand one exists precisely because it measures something
        // else, and repeating one name over both would mislabel it.
        name: (side === 0 && cfg.axis_label) ? cfg.axis_label : undefined,
        nameLocation: 'middle',
        nameGap: 38,
        // Four bands rather than ECharts' default five or six: a small
        // tile with six labelled gridlines is mostly gridline. Two where
        // they run across a narrow tile and their labels would collide.
        splitNumber: horizontal && cfg.hostWidth < NARROW ? 2 : 4,
        nameTextStyle: { color: t.ink3, fontSize: 10.5, fontFamily: SANS },
        axisLabel: {
          color: t.ink3, fontSize: 10.5, fontFamily: MONO, margin: 10, hideOverlap: true,
          formatter: (v) => compact(v, sem),
        },
        // Solid and very light, not dashed. A dashed grid draws attention
        // to itself; it is meant to be read through, not read.
        splitLine: { show: side === 0, lineStyle: { color: t.gridline, width: 1 } },
        axisLine: { show: false },
        axisTick: { show: false },
      };
    };
    const valueAxes = shaped.hasSecondAxis ? [axisFor(0), axisFor(1)] : [axisFor(0)];

    const series = shaped.series.map((sr, i) => {
      // A secondary-axis measure is drawn as a line even in a bar chart:
      // that is the conventional combo, and a ratio rendered as a bar next
      // to dollar bars invites reading them as comparable heights.
      //
      // `line_measures` is the explicit version of the same idea, for the
      // combo visual: an author naming which measure is the line, rather
      // than the axis heuristic inferring it. Needed when the two measures
      // sit on a SIMILAR scale (sales and target, spend and budget), where
      // nothing about the numbers says one of them is the reference line.
      // With none named, a combo's first measure is the bars and the rest are
      // lines: bars beside bars is the grouped chart next to it in the picker.
      const named = Array.isArray(cfg.line_measures) && cfg.line_measures.length
        ? cfg.line_measures.includes(sr.field) : !!cfg.combo && i > 0;
      const asLine = kind === 'line' || named || (multi && sr.axis === 1);
      const data = horizontal ? sr.data.slice().reverse() : sr.data;
      const tone = toneColour(cfg, sr.field, t);
      const colour = tone || t.palette[i % t.palette.length];
      // Marks only overlap when several series share a category, or when
      // bars are stacked -- and a ring is only worth having where the mark
      // is wider than the ring. A line's symbols are 8px whatever the
      // category count, so they always qualify.
      // Stacked segments share an edge along their whole length and need
      // separating. Grouped bars do NOT touch -- ECharts' barGap is 30% --
      // so a ring there is just the white outline this is meant to avoid,
      // eating 2px off each side of a bar capped at 30. A line's symbols do
      // overlap wherever two series cross.
      const ringed = asLine ? multi : !!(cfg.stacked && sameSemantic);
      return {
        name: sr.field,
        type: asLine ? 'line' : 'bar',
        yAxisIndex: horizontal ? undefined : sr.axis,
        xAxisIndex: horizontal ? sr.axis : undefined,
        data,
        barMaxWidth: MARKS.barMaxWidth,
        barCategoryGap: tight ? '25%' : MARKS.barCategoryGap,
        // One hue per BAR rather than one per series, for a ranking. See the
        // option's `color` below, which supplies the ramp those bars index
        // into.
        colorBy: (rankedShading && !asLine) ? 'data' : undefined,
        // Stacking is a BAR idea: stacked lines read as an area chart
        // nobody asked for, and a stacked rate is meaningless. So it only
        // applies to bars, and only when every series shares a semantic --
        // stacking dollars on top of a ratio would draw a number that does
        // not exist.
        stack: (!asLine && cfg.stacked && sameSemantic) ? 'total' : undefined,
        // Values go ON THE MARKS wherever there are few enough of them to
        // read -- under MARKS.valueLabelMax points in a single series. At
        // that size the number is the point of the chart and making the
        // reader trace a bar back to a gridline to estimate it is the
        // "spreadsheet chart" habit this theme is removing.
        //
        // Above that, or across several series where the labels would
        // overprint each other, they stay off unless asked for: on a
        // 40-point series they collide into a grey smear. `show_values`
        // keeps its old meaning -- ask for them anywhere up to 24 points --
        // and an author can turn them off under the threshold too, which is
        // why this tests for `=== false` rather than falsiness.
        label: (!target && showValuesOnMarks(cfg, shaped, multi) ? {
          show: true,
          position: horizontal ? 'right' : 'top',
          fontSize: 10,
          fontFamily: MONO,
          color: t.ink3,
          formatter: (p) => compact(p.value, sr.semantic || shaped.semantic),
        } : { show: false }),
        // The rounded data END is anchored to the baseline: a bar's far
        // corners curve and the end sitting on the axis stays square, so the
        // bar still reads as measured from zero.
        //
        // Stacked segments and adjacent bars get a surface-coloured ring,
        // which is what separates two touching fills into two marks instead
        // of one blended shape. Only where marks actually touch: a ring
        // around a lone bar is a bar with a white outline.
        // Marks only overlap when there is more than one series, or when
        // bars are stacked. A ring around a lone bar is a bar with a white
        // outline, which is why this is conditional and not a default. A
        // line's ring lands on its symbols, where two series crossing would
        // otherwise blend into one dot.
        itemStyle: {
          ...(tone ? { color: tone } : null),
          borderRadius: !asLine ? (horizontal ? [0, MARKS.radius, MARKS.radius, 0] : [MARKS.radius, MARKS.radius, 0, 0]) : 0,
          borderColor: ringed ? t.surface : undefined,
          borderWidth: ringed ? MARKS.ring : 0,
          ...(ringed && tight && !asLine ? { borderWidth: 1 } : null),
        },
        smooth: asLine ? 0.2 : false,
        symbol: 'circle',
        // A dot on every point was the other half of the dated look, and
        // on a 40-point series it is a dotted smear rather than a line.
        // The axis pointer still puts a symbol on the hovered point, so
        // nothing about reading a single value is lost.
        //
        // The exception is a series too short to draw AS a line: one
        // point with no symbol renders an empty chart, which is not a
        // style choice but a blank tile.
        showSymbol: asLine && shaped.points.length <= 2,
        // 8px, not 7: a marker a person is expected to hover for a number is
        // a hit target, and 8 is the floor for one.
        symbolSize: MARKS.symbol,
        // Over bars a line needs an edge of its own, or it sinks into them.
        lineStyle: asLine ? { width: MARKS.line, cap: 'round', join: 'round', ...(tone ? { color: tone } : null),
          ...(cfg.combo ? { shadowColor: t.surface, shadowBlur: 5 } : null) } : undefined,
        emphasis: asLine ? { focus: 'series', scale: 1.5 } : undefined,
        // DIRECT LABELS. Up to MARKS.directLabelMax line series are named at
        // their own end with their latest value, and the legend is dropped
        // (see the legend below). That is what stops identity being colour
        // alone -- the accessibility requirement the contrast check leans on
        // -- and it stops the eye travelling to a key and back for every
        // series. Suppressed when two ends would overprint, which endLabel
        // does not detect for itself.
        endLabel: (asLine && directLabels) ? {
          show: true,
          distance: 6,
          fontSize: 11,
          fontWeight: 600,
          fontFamily: SANS,
          color: colour,
          formatter: (p) => `${columnLabel(sr.field, readerLabels)}  ${compact(p.value, sr.semantic || shaped.semantic)}`,
        } : { show: false },
        // Only fill under a single line. Stacked translucent fills across
        // several series read as one muddy shape. The fill FADES to the
        // axis rather than sitting at a flat opacity -- a flat block of
        // tinted colour under a line is the 2019 default.
        areaStyle: (asLine && !multi) ? { color: verticalFade(colour, t.dark) } : undefined,
        z: asLine ? 3 : 2,
      };
    });

    const semanticByField = Object.fromEntries(shaped.series.map((sr) => [sr.field, sr.semantic]));
    if (target) {
      semanticByField[target.field] = target.semantic;
      // One colour for the bars, so the only thing colour says is which side
      // of the target a bar landed on.
      const drawn = horizontal ? shaped.points.slice().reverse() : shaped.points;
      series[0].colorBy = undefined;
      series[0].data = drawn.map((p) => (targetMissed(p, target)
        ? { value: p.value, itemStyle: { color: t.neg } } : p.value));
      series[0].itemStyle = { ...series[0].itemStyle, color: t.palette[0] };
      series.push(targetSeries(drawn, target, horizontal, t));
    }

    return {
      ...baseOption(t),
      tooltip: {
        ...baseOption(t).tooltip,
        trigger: 'axis',
        axisPointer: { type: series.some((sr) => sr.type === 'bar') ? 'shadow' : 'line' },
        formatter: (params) => {
          const arr = Array.isArray(params) ? params : [params];
          if (!arr.length) return '';
          // ECharts renders a formatter's return value as HTML, and the category
          // name is a raw query value (a product, vendor or customer name), so
          // every interpolation here is escaped -- as the heatmap and
          // waterfall formatters below already were.
          const head = `<div style="font-size:11px;opacity:.7">${esc(arr[0].name)}</div>`;
          // Every series at that x, each formatted by its OWN semantic --
          // dollars as dollars and a ratio as a ratio, in one tooltip.
          return head + arr.map((p) => `<div style="display:flex;gap:8px;justify-content:space-between">
              <span>${p.marker || ''}${multi || target ? esc(target ? columnLabel(p.seriesName, readerLabels) : seriesLabel(p.seriesName)) : ''}</span>
              <span style="font-weight:700">${esc(formatValue(Array.isArray(p.value) ? p.value[1] : p.value, semanticByField[p.seriesName] || shaped.semantic))}</span>
            </div>`).join('');
        },
      },
      // No legend where the series name themselves at their ends. Past
      // MARKS.directLabelMax, or where two ends would overprint, it returns:
      // four names in the plot is a reading aid, eight is a second chart.
      legend: (multi && !directLabels && cfg.legend !== 'off') ? {
        type: 'scroll', top: 0, left: 'center',
        icon: 'circle',
        ...(readerLabels ? { formatter: seriesLabel } : {}),
        textStyle: { color: t.ink2, fontSize: 11, fontFamily: SANS },
        itemWidth: 8, itemHeight: 8, itemGap: 16,
      } : undefined,
      grid: {
        left: 8,
        // End labels are drawn OUTSIDE the plot, so the right-hand margin
        // has to make room for the longest of them or ECharts clips it.
        // containLabel reserves space for axis labels, not for these.
        // A horizontal bar prints its value to the RIGHT of the bar, outside
        // the plot, and containLabel reserves space for axis labels only --
        // so the longest bar's figure, the one the reader wants, is the one
        // that gets clipped on a narrow tile.
        right: directLabels ? END_LABEL_GUTTER
          : (target && horizontal) ? VALUE_LABEL_GUTTER
          : (horizontal && showValuesOnMarks(cfg, shaped, multi)) ? VALUE_LABEL_GUTTER
            : (shaped.hasSecondAxis ? 12 : 14),
        top: (multi && !directLabels && cfg.legend !== 'off') ? 34 : 16,
        bottom: cfg.axis_label && !horizontal ? 4 : 4,
        containLabel: true,
      },
      xAxis: horizontal ? valueAxes : catAxis,
      yAxis: horizontal ? catAxis : valueAxes,
      series,
      // The DRAWN order, as source indexes into shaped.points.
      //
      // A horizontal chart reverses both its categories and its data,
      // because ECharts puts index 0 at the BOTTOM of a category axis. An
      // ECharts click hands back the drawn index, so anything that maps a
      // click to the row behind it -- click-to-filter, drill-through -- has
      // to undo that. Carried on the option rather than recomputed by the
      // caller, so the orientation rule stays in one place; read it through
      // pointForClick(). ECharts ignores option keys it does not know.
      siloPointOrder: horizontal
        ? shaped.points.map((_, i) => shaped.points.length - 1 - i)
        : shaped.points.map((_, i) => i),
      // A ranking is coloured by MAGNITUDE: one hue, palest at the bottom of
      // the ranking and fullest at the top, rather than N categorical
      // identities for what is really one measure. Done through `colorBy:
      // 'data'` plus a per-bar ramp as the option's own colour list, which
      // leaves `series[].data` as plain numbers -- an itemStyle per data
      // point would make every caller that reads a value out of the option
      // (the preview, the tests, the CSV) unwrap an object first.
      //
      // The ramp is reversed along with the labels, because a horizontal
      // category axis puts index 0 at the BOTTOM.
      ...(rankedShading ? {
        // `sort: 'desc'` leaves the labels largest-first and they are then
        // reversed for the axis, so index 0 is the SMALLEST bar and the
        // palest step belongs there. `sort: 'asc'` arrives the other way
        // round and the ramp is reversed to match -- without this the
        // shading would run against the ranking, which is worse than no
        // shading at all.
        color: cfg.sort === 'asc'
          ? BCT.sequential(Math.max(labels.length, 2), t.dark).slice().reverse()
          : BCT.sequential(Math.max(labels.length, 2), t.dark),
      } : null),
    };
  }

  function donutOption(shaped, t) {
    const data = shaped.points.map((p) => ({
      name: p.label === null || p.label === undefined ? '—' : String(p.label),
      value: p.value,
    })).concat(shaped.remainder ? [{
      // Without this the donut's own percentages are wrong -- ECharts
      // computes them over the slices it was given, not the real total.
      name: `Other (${shaped.droppedCount})`,
      value: shaped.remainder[shaped.yField],
      // Not a row of the result: it stands for the whole dropped tail, so
      // pointForClick refuses it rather than filtering by one of them.
      siloSourceIndex: -1,
      // A remainder is not an identity, so it is the theme's neutral and
      // never a palette slot.
      itemStyle: { color: t.other },
    }] : []);
    // The hole is the one piece of chart real estate that costs nothing,
    // and it is exactly where the reader's eye lands. An empty one makes
    // them add the slices up to learn what 100% is.
    const total = data.reduce((a, d) => a + (toNumber(d.value) || 0), 0);
    return {
      ...baseOption(t),
      tooltip: {
        ...baseOption(t).tooltip,
        formatter: (p) => `<div style="font-size:11px;opacity:.7">${esc(p.name)}</div>
          <div style="font-weight:700">${esc(formatValue(p.value, shaped.format))} · ${esc(p.percent)}%</div>`,
      },
      // Abbreviated, never the full figure: this sits inside the hole and
      // a tile is often three grid columns wide. The tooltip and any KPI
      // beside it carry the exact number.
      title: {
        text: compact(total, shaped.format),
        subtext: 'total',
        left: '35%', top: '42%', textAlign: 'center',
        textStyle: { color: t.ink, fontSize: 19, fontWeight: 700, fontFamily: MONO },
        subtextStyle: { color: t.ink3, fontSize: 10.5, fontFamily: SANS },
        itemGap: 3,
      },
      // Stays UP THE RIGHT-HAND SIDE. A bottom legend centres the pie and
      // looks better in a mock, but a scroll legend laid out horizontally
      // paginates rather than wrapping -- a six-slice donut in a normal
      // tile came out showing three names and a "1/3" pager, which is
      // strictly less than this donut said before. Vertical, the same six
      // fit with room over.
      legend: {
        type: 'scroll', orient: 'vertical', right: 6, top: 'middle',
        icon: 'circle',
        textStyle: { color: t.ink2, fontSize: 11, fontFamily: SANS },
        itemWidth: 8, itemHeight: 8, itemGap: 10,
      },
      // The drawn order for a donut is the points' own order, with -1 in the
      // Other slot. See the note on pointForClick.
      siloPointOrder: data.map((d, i) => (d.siloSourceIndex === -1 ? -1 : i)),
      series: [{
        type: 'pie',
        radius: ['62%', '84%'],
        center: ['35%', '50%'],
        avoidLabelOverlap: true,
        label: { show: false },
        labelLine: { show: false },
        itemStyle: { borderColor: t.surface, borderWidth: MARKS.ring, borderRadius: MARKS.radius },
        emphasis: { scaleSize: 5 },
        data,
      }],
    };
  }

  /**
   * A heatmap: two dimensions, one measure, colour instead of position.
   *
   * The same (row, column, cell) shape the matrix reads -- day-of-week x
   * hour, size x location, category x month -- drawn where the PATTERN is
   * the point and the individual number is not. It keeps the matrix's two
   * rules for the same reasons: row and column order come from the query
   * (except dates, which go chronological), and an absent cell is absent,
   * not zero. ECharts draws a missing pair as a gap because the data point
   * simply is not emitted.
   *
   * The colour ramp is single-hue for a measure that is all one sign, and
   * diverging around zero when the values cross it -- a spend variance that
   * goes both ways is unreadable on a sequential ramp.
   */
  function heatmapOption(grid2d, t, semantic) {
    const values = grid2d.data.map((d) => d[2]).filter((v) => v !== null && v !== undefined);
    const min = values.length ? Math.min(...values) : 0;
    const max = values.length ? Math.max(...values) : 0;
    const diverging = min < 0 && max > 0;
    const bound = Math.max(Math.abs(min), Math.abs(max));
    return {
      ...baseOption(t),
      tooltip: {
        ...baseOption(t).tooltip,
        formatter: (p) => `<div style="font-size:11px;opacity:.7">${esc(grid2d.rows[p.value[1]])} · ${esc(grid2d.cols[p.value[0]])}</div>
          <div style="font-weight:700">${formatValue(p.value[2], semantic)}</div>`,
      },
      grid: { left: 8, right: 8, top: 8, bottom: 40, containLabel: true },
      // splitArea drew an alternating chequerboard UNDER the cells. With
      // gapped, rounded cells the grid is legible without it, and the
      // banding was competing with the colour that carries the measure.
      xAxis: {
        type: 'category', data: grid2d.cols, splitArea: { show: false },
        axisLabel: { color: t.ink3, fontSize: 11, fontFamily: SANS, hideOverlap: true, margin: 10 },
        axisLine: { show: false }, axisTick: { show: false },
      },
      yAxis: {
        type: 'category', data: grid2d.rows, splitArea: { show: true },
        // Inverted so the FIRST row the query returned is at the top, which
        // is how the matrix reads the identical shape. ECharts puts index 0
        // at the bottom of a category axis, so without this the two visuals
        // disagree about the same data and a P&L comes out upside down.
        inverse: true,
        axisLabel: { color: t.ink3, fontSize: 11, fontFamily: SANS, margin: 10 },
        axisLine: { show: false }, axisTick: { show: false },
      },
      visualMap: {
        min: diverging ? -bound : min,
        max: diverging ? bound : max,
        calculable: true,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        itemWidth: 10,
        itemHeight: 90,
        textStyle: { color: t.ink3, fontSize: 10.5, fontFamily: MONO },
        formatter: (v) => compact(v, semantic),
        inRange: {
          // Both ramps come from the theme: the diverging one has a
          // NEUTRAL middle (a hue there reads as a third direction) and the
          // sequential one runs from the mode's pale end up to slot 0.
          color: diverging ? BCT.diverging(t.dark) : BCT.sequential(2, t.dark),
        },
      },
      series: [{
        type: 'heatmap',
        data: grid2d.data,
        label: { show: false },
        // Surface-coloured borders read as GAPS between cells, which is
        // what turns a solid block of colour into a grid of tiles.
        itemStyle: { borderColor: t.surface, borderWidth: MARKS.ring, borderRadius: 3 },
        emphasis: { itemStyle: { borderColor: t.ink, borderWidth: 2 } },
        progressive: 0,
      }],
    };
  }

  /**
   * A waterfall: a bridge from one number to another through signed steps.
   *
   * Drawn as an invisible base bar plus a visible delta bar, which is the
   * standard way to do this in ECharts without a dedicated series type.
   *
   * ROW ORDER IS THE QUERY'S, always. A bridge sorted by size is not a
   * bridge -- the sequence IS the explanation -- so the widget forces
   * sort off, and a total step is recognised by name rather than by
   * position.
   */
  function waterfallOption(shaped, t, config) {
    const cfg = config || {};
    const semantic = shaped.semantic;
    const labels = shaped.points.map((p) => (p.label === null || p.label === undefined ? '—' : String(p.label)));
    const values = shaped.points.map((p) => toNumber(p.value) || 0);
    // A step whose label says total/net/closing is an ABSOLUTE position in
    // the bridge, not another delta -- drawing it as a delta double-counts
    // the whole chart. Named rather than positional so a "Gross Profit"
    // subtotal mid-statement works too.
    const totalRe = /(total|net|closing|balance|ending|subtotal|gross profit)/i;
    const isTotal = labels.map((l, i) => (cfg.total_steps === 'none' ? false
      : (totalRe.test(l) || (cfg.total_steps === 'last' && i === labels.length - 1))));

    const base = [];
    const up = [];
    const down = [];
    let running = 0;
    for (let i = 0; i < values.length; i += 1) {
      const v = values[i];
      if (isTotal[i]) {
        base.push(0);
        up.push(v >= 0 ? v : null);
        down.push(v < 0 ? -v : null);
        running = v;
        continue;
      }
      if (v >= 0) { base.push(running); up.push(v); down.push(null); }
      else { base.push(running + v); up.push(null); down.push(-v); }
      running += v;
    }

    const bar = (name, data, color) => ({
      name, type: 'bar', stack: 'wf', data,
      itemStyle: { color, borderRadius: [MARKS.radius, MARKS.radius, 0, 0] },
      barMaxWidth: 36,
      barCategoryGap: MARKS.barCategoryGap,
      label: cfg.show_values && labels.length <= 24 ? {
        show: true, position: 'top', fontSize: 10,
        fontFamily: MONO, color: t.ink3,
        formatter: (p) => (p.value === null ? '' : compact(p.value, semantic)),
      } : { show: false },
    });

    return {
      ...baseOption(t),
      tooltip: {
        ...baseOption(t).tooltip,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params) => {
          const arr = Array.isArray(params) ? params : [params];
          const i = arr.length ? arr[0].dataIndex : 0;
          const runningTo = values.slice(0, i + 1).reduce((a, b, j) => (isTotal[j] ? b : a + b), 0);
          return `<div style="font-size:11px;opacity:.7">${esc(labels[i])}</div>
            <div style="font-weight:700">${formatValue(values[i], semantic)}</div>
            ${isTotal[i] ? '<div style="font-size:10px;opacity:.7">total step</div>'
              : `<div style="font-size:10px;opacity:.7">running ${formatValue(runningTo, semantic)}</div>`}`;
        },
      },
      legend: { show: false },
      grid: { left: 8, right: 14, top: 14, bottom: 4, containLabel: true },
      xAxis: {
        type: 'category', data: labels,
        axisLabel: {
          color: t.ink3, fontSize: 11, fontFamily: SANS, hideOverlap: true, margin: 10,
          formatter: (v) => (String(v).length > 18 ? String(v).slice(0, 17) + '…' : v),
        },
        axisLine: { show: false }, axisTick: { show: false },
      },
      yAxis: {
        type: 'value',
        splitNumber: 4,
        axisLabel: { color: t.ink3, fontSize: 10.5, fontFamily: MONO, margin: 10, formatter: (v) => compact(v, semantic) },
        splitLine: { lineStyle: { color: t.gridline, width: 1 } },
        axisLine: { show: false },
        axisTick: { show: false },
      },
      series: [
        // The base is a transparent spacer, not data. It carries no tooltip
        // and no legend entry so nobody can read it as a value.
        { name: 'base', type: 'bar', stack: 'wf', data: base, itemStyle: { color: 'transparent' },
          emphasis: { disabled: true }, silent: true, tooltip: { show: false } },
        bar('increase', up, t.pos),
        bar('decrease', down, t.neg),
      ],
    };
  }

  // ── Bubble, treemap, range, small charts ─────────────────────────────

  /**
   * Do two measures belong on one axis? Money with money, quantities with
   * quantities, and a rate only with a rate stored the same way.
   */
  function sameScale(a, b) {
    const family = (s) => (s === 'count' || s === 'number' ? 'quantity' : s);
    return family(a) === family(b);
  }

  /** Which column is across, up and size. `bubble_size: ''` means none was wanted. */
  function bubbleFields(prof, cfg) {
    const names = measuresOf(prof).map((c) => c.name);
    const pick = (want, taken) => (names.includes(want) ? want : names.find((n) => !taken.includes(n)));
    const x = pick(cfg.bubble_x, [cfg.bubble_y]);
    const y = pick(cfg.bubble_y, [x]);
    const size = cfg.bubble_size === '' ? null : (pick(cfg.bubble_size, [x, y]) || null);
    return { x, y, size };
  }

  const RANGE_NAMES = {
    from: /(^|_)(low|min|from|before|prior|previous|p10|p25)(_|$)/i,
    to: /(^|_)(high|max|to|after|current|p75|p90)(_|$)/i,
    mid: /(^|_)(typical|median|mid|avg|average|mean|p50)(_|$)/i,
  };

  /**
   * The two ends (and, for a low-to-high range, the typical mark). Only
   * columns that measure the same thing as `from` are eligible: dollars and
   * units on one line would draw a gap that is not a quantity of anything.
   */
  function rangeFields(prof, cfg, semantics) {
    const names = measuresOf(prof).map((c) => c.name);
    const sem = (n) => semanticOf(n, semantics, prof);
    const matching = (n) => names.filter((m) => m !== n && sameScale(sem(n), sem(m)));
    const from = names.includes(cfg.range_from) ? cfg.range_from
      : names.find((n) => RANGE_NAMES.from.test(n) && matching(n).length)
        || names.find((n) => matching(n).length);
    if (!from) return { from: null, to: null, mid: null, eligible: [] };
    const eligible = matching(from);
    const rest = (n) => n !== cfg.range_mid;
    const to = eligible.includes(cfg.range_to) ? cfg.range_to
      : eligible.find((n) => RANGE_NAMES.to.test(n)) || eligible.find((n) => rest(n) && !RANGE_NAMES.mid.test(n))
        || eligible[0] || null;
    const spare = eligible.filter((n) => n !== to);
    const mid = cfg.range_mode === 'range' && cfg.range_mid !== ''
      ? (spare.includes(cfg.range_mid) ? cfg.range_mid
        : spare.find((n) => RANGE_NAMES.mid.test(n)) || spare[0] || null)
      : null;
    return { from, to, mid, eligible };
  }

  /**
   * The config a visual is DRAWN from, which is not always the stored one.
   * Fields a tile has not named are filled in from the result, and settings
   * left behind by another visual are dropped rather than half-applied.
   */
  function drawConfig(visualType, rows, config, semantics) {
    const cfg = Object.assign({}, config || {});
    if (visualType !== 'bar') { delete cfg.target_field; delete cfg.stacked; }
    // A bridge is its SEQUENCE: sorting a waterfall by size destroys the one
    // thing it is for, so the query's own order is forced here.
    if (visualType === 'waterfall') cfg.sort = 'none';
    if (visualType === 'bubble') {
      const f = bubbleFields(profileColumns(rows), cfg);
      Object.assign(cfg, { bubble_x: f.x, bubble_y: f.y, bubble_size: f.size || '' });
      // Size first: it is what a limit should keep, and it puts the small
      // bubbles on top of the big ones.
      cfg.measures = [f.size, f.x, f.y].filter(Boolean);
      cfg.sort = 'desc';
    }
    if (visualType === 'range') {
      const f = rangeFields(profileColumns(rows), cfg, semantics);
      Object.assign(cfg, { range_from: f.from, range_to: f.to, range_mid: f.mid || '' });
      cfg.measures = [f.mid, f.to, f.from].filter(Boolean);
    }
    return cfg;
  }

  /** The one entry point a caller needs: config settled, then shaped. */
  function shapeFor(visualType, rows, config, semantics) {
    const cfg = drawConfig(visualType, rows, config, semantics);
    const shaped = visualType === 'treemap' ? treemapOf(rows, cfg, semantics) : shape(rows, cfg, semantics);
    if (shaped && (visualType === 'bubble' || visualType === 'range')) {
      const need = visualType === 'bubble' ? [cfg.bubble_x, cfg.bubble_y] : [cfg.range_from, cfg.range_to];
      shaped.drawnOrder = shaped.points.map((p, i) => i).filter((i) => need.every((f) => shaped.points[i].values[f] !== null));
      shaped.notDrawn = shaped.points.length - shaped.drawnOrder.length;
    }
    return { cfg, shaped };
  }

  const nameOf = (label) => (label === null || label === undefined || label === '' ? '—' : String(label));
  const tipRow = (label, value) => `<div style="display:flex;gap:12px;justify-content:space-between">
      <span>${esc(label)}</span><span style="font-weight:700">${esc(value)}</span></div>`;
  const tipHead = (label) => `<div style="font-size:11px;opacity:.7">${esc(label)}</div>`;
  const clip = (v, n) => (String(v).length > n ? String(v).slice(0, n - 1) + '…' : String(v));

  /**
   * Which side of each bubble its name goes on: the first that clears every
   * bubble and every name already placed. Worked out on an estimate of the
   * plot, which is close enough to keep a name off its neighbour.
   */
  function bubbleLabelSides(points, fx, fy, sizes, biggest, widest, cfg) {
    const W = (cfg.hostWidth || 600) - 90;
    const H = (cfg.hostHeight || 320) - 80;
    const span = (f) => { const v = points.map((p) => p.values[f]); return [Math.min(0, ...v), Math.max(0, ...v) * 1.08 || 1]; };
    const [x0, x1] = span(fx);
    const [y0, y1] = span(fy);
    const at = points.map((p, i) => ({
      x: ((p.values[fx] - x0) / (x1 - x0)) * W, y: H - ((p.values[fy] - y0) / (y1 - y0)) * H,
      r: (biggest > 0 ? Math.max(10, Math.sqrt(sizes[i] / biggest) * widest) : 13) / 2,
    }));
    const boxes = at.map((b) => [b.x - b.r, b.y - b.r, b.x + b.r, b.y + b.r]);
    const hits = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    const placed = [];
    return at.map((b, i) => {
      const w = clip(nameOf(points[i].label), 26).length * 6.2;
      const box = {
        right: [b.x + b.r + 4, b.y - 7, b.x + b.r + 4 + w, b.y + 7],
        left: [b.x - b.r - 4 - w, b.y - 7, b.x - b.r - 4, b.y + 7],
        top: [b.x - w / 2, b.y - b.r - 18, b.x + w / 2, b.y - b.r - 4],
        bottom: [b.x - w / 2, b.y + b.r + 4, b.x + w / 2, b.y + b.r + 18],
      };
      const pick = Object.keys(box).find((k) => box[k][0] > -10 && box[k][2] < W + 40
        && !boxes.some((o, j) => j !== i && hits(box[k], o)) && !placed.some((o) => hits(box[k], o))) || 'right';
      placed.push(box[pick]);
      return pick;
    });
  }

  /** Two measures as position, a third as area. */
  function bubbleOption(shaped, t, config) {
    const cfg = config || {};
    const { bubble_x: fx, bubble_y: fy, bubble_size: fs } = cfg;
    const labelOf = (f) => columnLabel(f, cfg.fieldLabels);
    const sem = Object.fromEntries(shaped.series.map((sr) => [sr.field, sr.semantic]));
    const drawn = shaped.drawnOrder;
    const sizes = fs ? drawn.map((i) => Math.max(0, shaped.points[i].values[fs] || 0)) : [];
    const biggest = Math.max(0, ...sizes);
    const widest = (cfg.hostWidth || 600) < 500 ? 46 : 64;
    const axis = (f, extra) => ({
      type: 'value',
      name: labelOf(f),
      splitNumber: 4,
      nameTextStyle: { color: t.ink3, fontSize: 11, fontFamily: SANS },
      axisLabel: {
        color: t.ink3, fontSize: 10.5, fontFamily: MONO, hideOverlap: true,
        formatter: (v) => compact(v, sem[f]),
      },
      splitLine: { lineStyle: { color: t.gridline, width: 1 } },
      axisLine: { show: false },
      axisTick: { show: false },
      ...extra,
    });
    const area = cfg.area || {};
    const bound = (v, open) => (toNumber(v) === null ? open : toNumber(v));
    const side = bubbleLabelSides(drawn.map((i) => shaped.points[i]), fx, fy, sizes, biggest, widest, cfg);
    const hasArea = ['x_min', 'x_max', 'y_min', 'y_max'].some((k) => toNumber(area[k]) !== null);
    return {
      ...baseOption(t),
      tooltip: {
        ...baseOption(t).tooltip,
        formatter: (p) => {
          const pt = shaped.points[drawn[p.dataIndex]];
          return pt ? tipHead(nameOf(pt.label))
            + [fx, fy, fs].filter(Boolean).map((f) => tipRow(labelOf(f), formatValue(pt.values[f], sem[f]))).join('') : '';
        },
      },
      grid: { left: 8, right: 28, top: 30, bottom: 28, containLabel: true },
      xAxis: axis(fx, { nameLocation: 'middle', nameGap: 28 }),
      yAxis: axis(fy, { nameTextStyle: { color: t.ink3, fontSize: 11, fontFamily: SANS, align: 'left' } }),
      siloPointOrder: drawn,
      series: [{
        type: 'scatter',
        data: drawn.map((i, at) => {
          const p = shaped.points[i];
          return { name: nameOf(p.label), value: [p.values[fx], p.values[fy]], label: { position: side[at] } };
        }),
        // Area, not width, carries the measure.
        symbolSize: (_, p) => (biggest > 0 ? Math.max(10, Math.sqrt(sizes[p.dataIndex] / biggest) * widest) : 13),
        itemStyle: { color: t.palette[0], opacity: 0.78, borderColor: t.surface, borderWidth: MARKS.ring },
        emphasis: { itemStyle: { opacity: 1 } },
        label: {
          show: true, position: 'right', color: t.ink, fontSize: 11, fontFamily: SANS,
          formatter: (p) => clip(p.name, 26),
        },
        labelLayout: { hideOverlap: true },
        markArea: hasArea ? {
          silent: true,
          itemStyle: { color: t.ink, opacity: 0.06 },
          label: { position: 'insideTopLeft', color: t.ink2, fontSize: 11, fontFamily: SANS },
          data: [[
            // An open side runs to the edge of the plot, not to the last point.
            { name: area.label || '', coord: [bound(area.x_min, -Infinity), bound(area.y_min, -Infinity)] },
            { coord: [bound(area.x_max, Infinity), bound(area.y_max, Infinity)] },
          ]],
        } : undefined,
      }],
    };
  }

  /**
   * Leaves, optionally inside groups. Each group is shaped on its own rows,
   * so one name under two groups stays two boxes. Past the limit the rest
   * becomes an Other box in its own group: a part-of-whole chart that drops
   * parts is no longer one.
   */
  function treemapOf(rows, cfg, semantics) {
    const prof = profileColumns(rows);
    const dims = dimensionsOf(prof);
    const leafField = dims.some((d) => d.name === cfg.x_field) ? cfg.x_field : (dims[0] || {}).name;
    const groupField = cfg.group_field !== leafField && dims.some((d) => d.name === cfg.group_field) ? cfg.group_field : null;
    const measure = prof.some((c) => c.name === cfg.y_field) ? cfg.y_field : (measuresOf(prof)[0] || {}).name;
    if (!leafField || !measure) return null;

    const buckets = new Map();
    for (const r of rows) {
      const label = groupField ? nameOf(r[groupField]) : '';
      if (!buckets.has(label)) buckets.set(label, []);
      buckets.get(label).push(r);
    }
    const leafCfg = { x_field: leafField, y_field: measure, aggregate: cfg.aggregate, sort: 'desc', limit: 0 };
    let first = null;
    let notDrawn = 0;
    const leaves = [];
    for (const [group, sub] of buckets) {
      const sh = shape(sub, leafCfg, semantics);
      if (!sh) continue;
      first = first || sh;
      for (const p of sh.points) {
        // A box has an area, and nothing at or below zero has one.
        if (p.value > 0) leaves.push({ group, label: p.label, value: p.value });
        else notDrawn += 1;
      }
    }
    if (!first) return null;
    leaves.sort((a, b) => b.value - a.value);
    const limit = Number(cfg.limit) || 0;
    const kept = limit > 0 ? leaves.slice(0, limit) : leaves;
    const cut = limit > 0 ? leaves.slice(limit) : [];
    const groups = new Map();
    const into = (g) => {
      if (!groups.has(g)) groups.set(g, { label: g, leaves: [], cut: [], value: 0 });
      return groups.get(g);
    };
    for (const l of kept) { const g = into(l.group); g.leaves.push(l); g.value += l.value; }
    for (const l of cut) { const g = into(l.group); g.cut.push(l); g.value += l.value; }
    const ordered = Array.from(groups.values()).sort((a, b) => b.value - a.value);
    return {
      xField: leafField, yField: measure, groupField, groups: ordered,
      points: kept, total: ordered.reduce((a, g) => a + g.value, 0),
      truncated: cut.length > 0, totalRows: leaves.length, droppedCount: cut.length, notDrawn,
      semantic: first.semantic, aggregate: first.aggregate,
      aggregatedFrom: ownRows(rows).length > leaves.length + notDrawn ? ownRows(rows).length : 0,
    };
  }

  function treemapOption(tree, t, config) {
    const cfg = config || {};
    const room = (v) => ((cfg.hostWidth || 600) * (cfg.hostHeight || 300) * v) / (tree.total || 1);
    const share = (v) => `${((v / tree.total) * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
    // Past the palette a group is neutral, never a repeated hue: its name is
    // printed above it either way.
    const fillOf = (i) => t.palette[i] || t.other;
    const leaf = (name, value, fill, click) => ({
      name, value, siloClick: click, itemStyle: { color: fill }, label: { color: BCT.inkOn(fill) },
    });
    const boxes = (g, fill) => g.leaves.map((l) => leaf(nameOf(l.label), l.value, fill, l.label === undefined ? null : l.label))
      .concat(g.cut.length ? [leaf(`Other (${g.cut.length})`, g.cut.reduce((a, l) => a + l.value, 0), t.other, null)] : []);
    return {
      ...baseOption(t),
      tooltip: {
        ...baseOption(t).tooltip,
        formatter: (p) => (p.name ? tipHead(p.name) + tipRow(formatValue(p.value, tree.semantic), share(p.value)) : ''),
      },
      series: [{
        type: 'treemap',
        roam: false, nodeClick: false, breadcrumb: { show: false },
        left: 0, right: 0, top: 0, bottom: 0,
        label: {
          fontSize: 12, fontWeight: 600, fontFamily: SANS, lineHeight: 17, overflow: 'truncate',
          // A cropped name is worse than none; the tooltip has it.
          formatter: (p) => (room(p.value) > p.name.length * 560 ? `${p.name}\n${compact(p.value, tree.semantic)}` : ''),
        },
        // The size test above is by area; a tall sliver passes it and still
        // cannot hold its own name.
        labelLayout: (p) => (p.text && p.rect
          && Math.max(...String(p.text).split('\n').map((l) => l.length)) * 7 + 14 > p.rect.width ? { x: -9999 } : {}),
        levels: tree.groupField ? [
          { itemStyle: { borderWidth: 0, gapWidth: 4, borderColor: t.surface } },
          {
            itemStyle: { borderWidth: 0, gapWidth: MARKS.ring, borderColor: t.surface },
            upperLabel: {
              show: true, height: 22, color: t.ink, fontSize: 12, fontWeight: 700, fontFamily: SANS,
              backgroundColor: t.surface,
              formatter: (p) => (room(p.value) > 9000 ? `${p.name}  ${compact(p.value, tree.semantic)}` : p.name),
            },
          },
          {},
        ] : [{ itemStyle: { borderWidth: 0, gapWidth: MARKS.ring, borderColor: t.surface } }, {}],
        data: tree.groupField
          ? tree.groups.map((g, i) => ({
            name: g.label, value: g.value, siloClick: null, itemStyle: { color: fillOf(i) }, children: boxes(g, fillOf(i)),
          }))
          : (tree.groups[0] ? boxes(tree.groups[0], t.palette[0]) : []),
      }],
    };
  }

  /** "0.6x" of a target; two places where one would round a near miss up to "1.0x". */
  function timesText(ratio) {
    const near = ratio !== 1 && ratio.toFixed(1) === '1.0';
    // Never rounded across the target: 0.996 is still short of it.
    return `${near ? (ratio < 1 ? Math.min(ratio, 0.99) : Math.max(ratio, 1.01)).toFixed(2) : ratio.toFixed(1)}x`;
  }

  /** How far `to` moved from `from`: points for a rate, a percentage otherwise. */
  function changeText(from, to, semantic) {
    if (from === null || to === null) return '';
    const sign = (v) => (v > 0 ? '+' : '');
    if (semantic === 'percent' || semantic === 'fraction') {
      const scale = semantic === 'fraction' || (Math.abs(from) <= 1 && Math.abs(to) <= 1) ? 100 : 1;
      const d = Math.round((to - from) * scale * 10) / 10;
      return `${sign(d)}${d}pp`;
    }
    // Nothing is a percentage of zero, and a change from a loss has no
    // direction a reader could trust.
    if (from <= 0) return '—';
    const pct = Math.round((to / from - 1) * 100);
    return `${sign(pct)}${pct}%`;
  }

  /** Two values on one line: a low-high range, a gap, or a before and after. */
  function rangeOption(shaped, t, config) {
    const cfg = config || {};
    const { range_from: ff, range_to: ft, range_mid: fm } = cfg;
    const mode = ['range', 'change'].includes(cfg.range_mode) ? cfg.range_mode : 'gap';
    const labelOf = (f) => columnLabel(f, cfg.fieldLabels);
    const semantic = (shaped.series.find((sr) => sr.field === ff) || {}).semantic;
    const drawn = shaped.drawnOrder;
    const pts = drawn.map((i) => shaped.points[i]);
    const pale = BCT.sequential(3, t.dark)[0];
    return {
      ...baseOption(t),
      tooltip: {
        ...baseOption(t).tooltip,
        formatter: (p) => {
          const pt = pts[p.dataIndex];
          if (!pt) return '';
          return tipHead(nameOf(pt.label))
            + [ff, fm, ft].filter(Boolean).map((f) => tipRow(labelOf(f), formatValue(pt.values[f], semantic))).join('')
            + (mode === 'change' ? tipRow('Change', changeText(pt.values[ff], pt.values[ft], semantic)) : '');
        },
      },
      grid: { left: 8, right: mode === 'change' ? 64 : 24, top: 10, bottom: 4, containLabel: true },
      xAxis: {
        type: 'value', splitNumber: cfg.hostWidth < NARROW ? 2 : 4,
        axisLabel: { color: t.ink3, fontSize: 10.5, fontFamily: MONO, hideOverlap: true, formatter: (v) => compact(v, semantic) },
        splitLine: { lineStyle: { color: t.gridline, width: 1 } },
        axisLine: { show: false }, axisTick: { show: false },
      },
      yAxis: {
        type: 'category', inverse: true, data: pts.map((p) => nameOf(p.label)),
        axisLabel: { color: t.ink3, fontSize: 11, fontFamily: SANS, margin: 10, formatter: (v) => clip(v, 28) },
        axisLine: { show: false }, axisTick: { show: false },
      },
      siloPointOrder: drawn,
      series: [{
        type: 'custom',
        encode: { x: fm ? [1, 2, 3] : [1, 2], y: 0 },
        data: pts.map((p, i) => [i, p.values[ff], p.values[ft]].concat(fm ? [p.values[fm]] : [])),
        renderItem: (params, api) => {
          const row = api.value(0);
          const a = api.coord([api.value(1), row]);
          const b = api.coord([api.value(2), row]);
          const left = Math.min(a[0], b[0]);
          const right = Math.max(a[0], b[0]);
          const y = a[1];
          const dot = (x, fill) => ({ type: 'circle', shape: { cx: x, cy: y, r: 6 }, style: { fill, stroke: t.surface, lineWidth: MARKS.ring } });
          const children = mode === 'range'
            ? [{ type: 'rect', shape: { x: left, y: y - 6, width: Math.max(3, right - left), height: 12, r: 6 }, style: { fill: pale } }]
            : [{ type: 'rect', shape: { x: left, y: y - 1.5, width: right - left, height: 3 }, style: { fill: pale } },
              dot(a[0], t.other), dot(b[0], t.palette[0])];
          const mid = fm && pts[row] ? pts[row].values[fm] : null;
          if (mid !== null && mid !== undefined) {
            children.push({ type: 'rect', shape: { x: api.coord([mid, row])[0] - 1.5, y: y - 10, width: 3, height: 20 }, style: { fill: t.ink } });
          }
          if (mode === 'change') {
            children.push({
              type: 'text',
              style: {
                text: changeText(pts[row].values[ff], pts[row].values[ft], semantic),
                x: right + 12, y, verticalAlign: 'middle', fill: t.ink, font: `600 11px ${MONO}`,
              },
            });
          }
          return { type: 'group', children };
        },
      }],
    };
  }

  /**
   * A bar's target, when this chart can honestly carry one: one measure, not
   * stacked, and a target that measures the same thing the bar does.
   */
  function targetFor(kind, shaped, cfg) {
    if (kind !== 'bar' || !shaped.target || shaped.series.length !== 1 || cfg.stacked) return null;
    if (Array.isArray(cfg.line_measures) && cfg.line_measures.includes(shaped.yField)) return null;
    if (!sameScale(shaped.semantic, shaped.target.semantic)) return null;
    return { ...shaped.target, flag: ['above', 'none'].includes(cfg.target_flag) ? cfg.target_flag : 'below' };
  }

  function targetMissed(point, target) {
    const goal = point.values[target.field];
    if (goal === null || goal === undefined || point.value === null || target.flag === 'none') return false;
    return target.flag === 'above' ? point.value > goal : point.value < goal;
  }

  function targetSeries(drawn, target, horizontal, t) {
    const goals = drawn.map((p) => p.values[target.field]);
    const ratios = drawn.length <= 24;
    return {
      name: target.field,
      type: 'custom',
      z: 5,
      itemStyle: { color: t.ink },
      encode: horizontal ? { x: 1, y: 0 } : { x: 0, y: 1 },
      data: goals.map((g, i) => [i, g === undefined ? null : g]),
      renderItem: (params, api) => {
        const i = api.value(0);
        const goal = goals[i];
        if (goal === null || goal === undefined) return null;
        const at = (v) => (horizontal ? api.coord([v, i]) : api.coord([i, v]));
        const [x, y] = at(goal);
        const half = Math.min(14, Math.abs(horizontal ? api.size([0, 1])[1] : api.size([1, 0])[0]) * 0.42);
        const children = [{
          type: 'rect',
          shape: horizontal ? { x: x - 1.5, y: y - half, width: 3, height: half * 2 } : { x: x - half, y: y - 1.5, width: half * 2, height: 3 },
          style: { fill: t.ink, stroke: t.surface, lineWidth: 1 },
        }];
        const v = drawn[i].value;
        if (ratios && goal > 0 && v !== null) {
          const [ex, ey] = at(Math.max(v, goal));
          children.push({
            type: 'text',
            style: {
              text: timesText(v / goal), fill: t.ink, font: `600 11px ${MONO}`,
              ...(horizontal ? { x: ex + 9, y: ey, verticalAlign: 'middle' } : { x: ex, y: ey - 7, align: 'center', verticalAlign: 'bottom' }),
            },
          });
        }
        return { type: 'group', children };
      },
    };
  }

  /** What the marks mean, for the visuals whose marks need saying. */
  function keyHtml(visualType, shaped, config) {
    const cfg = config || {};
    const t = theme();
    const labelOf = (f) => columnLabel(f, cfg.fieldLabels);
    const items = [];
    if (visualType === 'range') {
      if (cfg.range_mode === 'range') {
        items.push([`${labelOf(cfg.range_from)} to ${labelOf(cfg.range_to)}`, BCT.sequential(3, t.dark)[0], 'block']);
        if (cfg.range_mid) items.push([labelOf(cfg.range_mid), t.ink, 'tick']);
      } else items.push([labelOf(cfg.range_from), t.other, 'dot'], [labelOf(cfg.range_to), t.palette[0], 'dot']);
    }
    const target = visualType === 'bar' && shaped ? targetFor('bar', shaped, cfg) : null;
    if (target) {
      items.push([labelOf(shaped.yField), t.palette[0], 'block']);
      if (target.flag !== 'none') items.push([`${target.flag === 'above' ? 'Above' : 'Below'} ${labelOf(target.field).toLowerCase()}`, t.neg, 'block']);
      items.push([labelOf(target.field), t.ink, 'tick']);
    }
    return items.length ? `<div class="dw-key">${items.map(([label, color, mark]) =>
      `<span><i class="dw-key-${mark}" style="background:${color}"></i>${esc(label)}</span>`).join('')}</div>` : '';
  }

  const SPLIT_MAX = 12;
  /** Below this a sideways value axis has room for three labels, not five. */
  const NARROW = 440;

  /**
   * One small chart per measure, or per value of a dimension, all on the same
   * categories. Panels of one measure share a scale, so their heights can be
   * compared; panels of different measures cannot, so each has its own.
   * Null when the tile is not split.
   */
  function splitPanels(visualType, rows, config, semantics) {
    const cfg = drawConfig(visualType, rows, config, semantics);
    if (!['line', 'bar'].includes(visualType) || !cfg.split) return null;
    delete cfg.stacked;   // each panel draws one measure, so nothing is piled up
    const base = shape(rows, cfg, semantics);
    if (!base) return null;
    const keyOf = (l) => (l === null || l === undefined ? '\u0000null' : String(l));
    const total = (vals) => vals.reduce((a, v) => a + (v || 0), 0);
    let panels;
    if (cfg.split === 'measures') {
      if (base.series.length < 2) return null;
      panels = base.series.map((sr) => ({ title: columnLabel(sr.field, cfg.fieldLabels), of: { measure: sr.field }, semantic: sr.semantic, values: sr.data }));
    } else {
      const dims = dimensionsOf(profileColumns(rows)).map((d) => d.name);
      if (!dims.includes(cfg.split) || cfg.split === base.xField) return null;
      const byValue = new Map();
      for (const r of rows) {
        const k = nameOf(r[cfg.split]);
        if (!byValue.has(k)) byValue.set(k, []);
        byValue.get(k).push(r);
      }
      const one = { ...cfg, measures: [base.yField], y_field: base.yField, x_field: base.xField, limit: 0, sort: 'none' };
      panels = Array.from(byValue, ([title, sub]) => {
        const sh = shape(sub, one, semantics);
        const at = new Map(sh.points.map((p) => [keyOf(p.label), p.value]));
        return { title, of: { panel: { field: cfg.split, value: sub[0][cfg.split] } }, semantic: base.semantic, values: base.points.map((p) => (at.has(keyOf(p.label)) ? at.get(keyOf(p.label)) : null)) };
      }).sort((a, b) => total(b.values) - total(a.values));
    }
    const count = panels.length;
    panels = panels.slice(0, SPLIT_MAX);
    const shared = cfg.split !== 'measures';
    const nums = panels.flatMap((p) => p.values).filter((v) => v !== null);
    const labels = base.points.map((p) => nameOf(p.label));
    return {
      shaped: base, cfg, count,
      panels: panels.map((p) => {
        const own = p.values.filter((v) => v !== null);
        return { ...p, peak: own.length ? Math.max(...own) : null, labels, isDate: base.xIsDate, max: shared && nums.length ? Math.max(...nums, 0) : null, min: shared && nums.length ? Math.min(...nums, 0) : null };
      }),
    };
  }

  function panelOption(visualType, panel) {
    const t = theme();
    const names = dateColumnLabels(panel.labels) || panel.labels;
    const last = names.length - 1;
    const asLine = visualType === 'line';
    return {
      ...baseOption(t),
      tooltip: {
        ...baseOption(t).tooltip, trigger: 'axis', confine: true,
        axisPointer: { type: asLine ? 'line' : 'shadow' },
        formatter: (ps) => {
          const p = Array.isArray(ps) ? ps[0] : ps;
          return p ? tipHead(p.name) + `<div style="font-weight:700">${esc(formatValue(p.value, panel.semantic))}</div>` : '';
        },
      },
      grid: { left: 2, right: 4, top: 8, bottom: 20 },
      xAxis: {
        type: 'category', data: names, boundaryGap: !asLine,
        axisLabel: {
          color: t.ink3, fontSize: 10.5, fontFamily: SANS,
          // The two ends place a series in time; categories are named while
          // they fit, and by the tooltip after that.
          ...(asLine || panel.isDate || names.length > 6 ? {
            interval: 0, alignMinLabel: 'left', alignMaxLabel: 'right',
            formatter: (v, i) => (i === 0 || i === last ? clip(v, 14) : ''),
          } : { hideOverlap: true, formatter: (v) => clip(v, 12) }),
        },
        axisLine: { lineStyle: { color: t.gridline } }, axisTick: { show: false },
      },
      yAxis: { type: 'value', show: false, ...(panel.max === null ? {} : { min: panel.min, max: panel.max || undefined }) },
      series: [{
        type: asLine ? 'line' : 'bar', data: panel.values,
        symbol: 'circle', symbolSize: MARKS.symbol, showSymbol: asLine && names.length <= 2,
        smooth: false, barMaxWidth: MARKS.barMaxWidth, barCategoryGap: '20%',
        lineStyle: { width: 2, color: t.palette[0] },
        itemStyle: { color: t.palette[0], borderRadius: asLine ? 0 : [3, 3, 0, 0] },
        areaStyle: asLine ? { color: verticalFade(t.palette[0], t.dark) } : undefined,
      }],
    };
  }

  /**
   * Shape a result into (rows x columns x value) for a heatmap. Shares the
   * matrix's rules deliberately -- these two visuals answer the same
   * question and disagreeing about cell order would be worse than either
   * ordering.
   */
  function grid2dOf(rows, config, semantics) {
    const prof = profileColumns(rows);
    const cfg = config || {};
    const dims = dimensionsOf(prof);
    const rowField = cfg.row_field || (dims[0] && dims[0].name);
    // A config carried over from a bar chart has an x_field and NO
    // row_field, and its x_field is very often the same column the row then
    // falls back to. That collision is an accident of the switch, so the
    // x_field is treated as unset. Naming the SAME column for both
    // deliberately is a different thing and is still refused below -- there
    // is no grid to draw, and quietly substituting a column the person did
    // not choose would be worse than saying so.
    const bothNamed = !!(cfg.row_field && cfg.x_field);
    const colField = (cfg.x_field && (bothNamed || cfg.x_field !== rowField) ? cfg.x_field : null)
      || (dims.find((d) => d.name !== rowField) || {}).name;
    const valField = cfg.y_field || (measuresOf(prof)[0] || {}).name;
    if (!rowField || !colField || !valField || rowField === colField) return null;

    const agg = AGGREGATES.includes(cfg.aggregate) ? cfg.aggregate : 'sum';
    const colType = (prof.find((c) => c.name === colField) || {}).type;
    const rowKeys = [];
    const colKeys = [];
    const cells = new Map();
    const byRows = !!global.SiloMetrics && global.SiloMetrics.isMeasure(rows, valField);
    const cellKey = (rk, ck) => rk + SEP + ck;
    for (const r of rows) {
      const rk = r[rowField] === null || r[rowField] === undefined ? '—' : String(r[rowField]);
      const ck = r[colField] === null || r[colField] === undefined ? '—' : String(r[colField]);
      if (!rowKeys.includes(rk)) rowKeys.push(rk);
      if (!colKeys.includes(ck)) colKeys.push(ck);
      if (toNumber(r[valField]) === null && !byRows) continue;
      const k = cellKey(rk, ck);
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(r);
    }
    if (colType === 'date') colKeys.sort();

    const data = [];
    for (let ri = 0; ri < rowKeys.length; ri += 1) {
      for (let ci = 0; ci < colKeys.length; ci += 1) {
        const vals = cells.get(cellKey(rowKeys[ri], colKeys[ci]));
        // Absent stays absent: no data point at all, so the cell reads as a
        // gap rather than as the ramp's zero colour.
        const v = vals ? cellValue(vals, valField, agg) : null;
        if (v === null) continue;
        data.push([ci, ri, v]);
      }
    }
    const colLabels = (colType === 'date' && dateColumnLabels(colKeys)) || colKeys;
    return {
      rows: rowKeys, cols: colLabels, rawCols: colKeys, data,
      rowField, colField, valField,
      semantic: semanticOf(valField, semantics, prof),
    };
  }

  /** A formula knows whether its parts add up; a plain column's type says. */
  function partsAddUp(rows, field, semantics, prof) {
    const M = global.SiloMetrics;
    if (M && M.isMeasure(rows, field)) return M.addsUp(rows, field);
    const sem = semanticOf(field, semantics, prof);
    return sem !== 'percent' && sem !== 'fraction';
  }

  /**
   * Can this visual actually draw this result?
   *
   * Called before a visual is OFFERED, not only before it is drawn. A
   * picker that lists Heatmap for a result with one dimension produces a
   * tile that says "needs two dimensions", which is a worse answer than
   * not offering it -- the person has already committed the tile by then.
   *
   * Returns { ok: true } or { ok: false, reason }.
   */
  function validateVisual(visualType, rows, config, semantics) {
    if (visualType === 'section') return { ok: true };
    if (!Array.isArray(rows) || !rows.length) return { ok: false, reason: 'no rows to draw' };
    const prof = profileColumns(rows);
    const dims = dimensionsOf(prof);
    const meas = measuresOf(prof);
    const cfg = config || {};

    if (prof.some((c) => c.type === 'json') && visualType !== 'table') {
      return { ok: false, reason: 'this result has nested JSON columns, which only a table can show' };
    }
    if (visualType === 'table') return { ok: true };
    if (visualType === 'kpi') {
      return meas.length ? { ok: true } : { ok: false, reason: 'needs at least one numeric column' };
    }
    if (visualType === 'matrix' || visualType === 'heatmap') {
      if (dims.length < 2) return { ok: false, reason: 'needs two dimensions — one down, one across' };
      if (!meas.length) return { ok: false, reason: 'needs a numeric column for the cells' };
      return { ok: true };
    }
    if (visualType === 'waterfall') {
      if (!dims.length) return { ok: false, reason: 'needs a dimension for the steps' };
      if (!meas.length) return { ok: false, reason: 'needs a numeric column for each step' };
      if (!partsAddUp(rows, cfg.y_field || meas[0].name, semantics, prof)) {
        return { ok: false, reason: 'a bridge adds its steps up, and rates do not add up' };
      }
      return { ok: true };
    }
    if (visualType === 'combo') {
      if (!dims.length) return { ok: false, reason: 'needs a dimension for the axis' };
      if (meas.length < 2) return { ok: false, reason: 'needs two numeric columns — one for the bars, one for the line' };
      return { ok: true };
    }
    if (visualType === 'bubble') {
      if (!dims.length) return { ok: false, reason: 'needs a dimension — one bubble each' };
      if (meas.length < 2) return { ok: false, reason: 'needs two numeric columns — one across, one up' };
      return { ok: true };
    }
    if (visualType === 'range') {
      if (!dims.length) return { ok: false, reason: 'needs a dimension — one row each' };
      const f = rangeFields(prof, cfg, semantics);
      if (!f.from || !f.to) return { ok: false, reason: 'needs two numeric columns that measure the same thing' };
      return { ok: true };
    }
    // bar / line / donut / treemap
    if (!dims.length) return { ok: false, reason: 'needs a dimension to plot against' };
    if (!meas.length) return { ok: false, reason: 'needs a numeric column to measure' };
    if (visualType === 'donut' || visualType === 'treemap') {
      if (!partsAddUp(rows, cfg.y_field || meas[0].name, semantics, prof)) {
        return { ok: false, reason: 'parts of a whole have to add up, and rates do not' };
      }
    }
    return { ok: true };
  }

  function optionFor(visualType, shaped, config) {
    const t = theme();
    if (visualType === 'donut') return donutOption(shaped, t);
    if (visualType === 'waterfall') return waterfallOption(shaped, t, config);
    if (visualType === 'bubble') return bubbleOption(shaped, t, config);
    if (visualType === 'treemap') return treemapOption(shaped, t, config);
    if (visualType === 'range') return rangeOption(shaped, t, config);
    // combo is a bar chart whose named measures are drawn as lines on the
    // right-hand axis. axisChartOption already does exactly that for a
    // measure that needs a second axis; combo makes it an explicit choice
    // rather than an inference, which is what an author wants when the two
    // measures happen to sit on a similar scale.
    return axisChartOption(visualType === 'line' ? 'line' : 'bar', shaped, t,
      visualType === 'combo' ? Object.assign({}, config || {}, { combo: true }) : config);
  }

  // ── HTML visuals (table / KPI) ───────────────────────────────────────
  /**
   * A readable label for a link cell. A raw 120-character Ads Manager URL
   * makes a table unreadable, and the full URL is still on the title
   * attribute and in the href.
   */
  function linkLabel(url) {
    try {
      const u = new URL(url);
      const last = u.pathname.split('/').filter(Boolean).pop();
      const host = u.hostname.replace(/^www\./, '');
      return last ? `${host}/${decodeURIComponent(last)}` : host;
    } catch (e) {
      return url.length > 60 ? url.slice(0, 57) + '…' : url;
    }
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  // ── Presentation, applied everywhere ─────────────────────────────────
  // These are module-wide defaults, not per-report fixes. Every table and
  // matrix on every dashboard renders through here, so improving a default
  // improves every tile that already exists -- including reports nobody has
  // opened since. An override belongs on the REPORT when the answer is the
  // same wherever the column appears (a label), and on the WIDGET when two
  // tiles could legitimately differ (abbreviation, density).

  /**
   * Is a total of this column meaningful?
   *
   * Currency and counts add up. A PERCENT or a ratio does not -- summing
   * three days of 40%/50%/60% gives 150%, and averaging them gives 50%,
   * which is only right when the days are equally weighted. Neither is
   * reliably the answer, so a rate column gets a BLANK total rather than a
   * confident wrong one. Same stance as an empty matrix cell.
   */
  const TOTALLABLE = new Set(['currency', 'count', 'number']);

  /** Columns to show, in order. `visual_config.columns` wins when present. */
  function visibleColumns(prof, cfg) {
    const chosen = Array.isArray(cfg && cfg.columns) ? cfg.columns : null;
    if (!chosen || !chosen.length) return prof;
    // Only names that actually came back, in the ORDER the config lists
    // them -- that is what makes this reorder as well as hide. A column the
    // query stopped returning simply drops out rather than rendering blank.
    const byName = new Map(prof.map((c) => [c.name, c]));
    return chosen.map((n) => byName.get(n)).filter(Boolean);
  }

  const ACRONYMS = { roas: 'ROAS', aov: 'AOV', sku: 'SKU', po: 'PO', qbo: 'QBO',
                     mtd: 'MTD', ytd: 'YTD', cy: 'CY', ly: 'LY', id: 'ID',
                     cogs: 'COGS', cac: 'CAC', cpm: 'CPM', ctr: 'CTR', pct: '%',
                     // A baseball brand: MLB is a licensor, a product line
                     // and a filter, and it reads as a typo in title case.
                     mlb: 'MLB', dtc: 'DTC', pos: 'POS', ar: 'AR', ap: 'AP',
                     ga4: 'GA4', tiktok: 'TikTok', mer: 'MER' };
  // Noise words a SQL alias carries that a reader does not need.
  const DROP_SUFFIX = /_(snapshot|tag)$/;

  /**
   * A column header a person would write.
   *
   *   qty_arriving_by_cutoff  ->  Qty Arriving By Cutoff
   *   product_type_snapshot   ->  Product Type
   *   platform_roas           ->  Platform ROAS
   *
   * A report can override any of it via columns_metadata[col].label -- that
   * belongs to the report rather than the widget, because `net_sales` should
   * read the same wherever it appears, and one correction then fixes every
   * widget built on it.
   */
  function columnLabel(name, semantics) {
    const meta = semantics && semantics[name];
    if (meta && typeof meta === 'object' && meta.label) return meta.label;
    return String(name)
      .replace(DROP_SUFFIX, '')
      .split('_')
      .filter(Boolean)
      .map((w) => ACRONYMS[w.toLowerCase()] || (w.charAt(0).toUpperCase() + w.slice(1)))
      .join(' ');
  }

  const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /**
   * Matrix column headers for a date dimension.
   *
   * A P&L across the top reading `2025-01-01 2025-02-01 …` is a SQL result;
   * `Jan 2025 Feb 2025 …` is a statement. Only relabels when EVERY value is
   * the first of a month -- that is what proves the grain is monthly. Any
   * other set of dates keeps its ISO form, which stays unambiguous.
   */
  function dateColumnLabels(keys) {
    const parsed = keys.map((k) => /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(k)));
    if (!parsed.every(Boolean)) return null;
    if (!parsed.every((m) => m[3] === '01')) return null;
    return keys.map((k, i) => `${MONTH[Number(parsed[i][2]) - 1]} ${parsed[i][1]}`);
  }

  /** A negative currency or number is the thing a reader scans for. */
  function signClass(value, semantic) {
    if (value === null || value === undefined) return '';
    const n = toNumber(value);
    if (n === null || n >= 0) return '';
    return (semantic === 'currency' || semantic === 'number' || semantic === 'percent' || semantic === 'fraction')
      ? ' dw-neg' : '';
  }

  /**
   * A matrix: one dimension down, another across, a measure in the cells.
   *
   * The shape a table cannot express. A P&L is LINES down and MONTHS across;
   * rendered long it is 160 correct rows that read as nothing. Same for
   * sales by category by month, units by size by location.
   *
   * ROW AND COLUMN ORDER COME FROM THE QUERY, in order of first appearance,
   * rather than being sorted. That is the whole reason a P&L comes out
   * right: Income, COGS, Gross Profit, Expenses, Net Income is a meaningful
   * sequence that alphabetical order destroys, and the report already put
   * them in that sequence with its ORDER BY. Sorting here would be this
   * file second-guessing the query. Dates are the one exception -- a month
   * column reads left-to-right chronologically whatever order it arrived in.
   *
   * Cells aggregate because a (row, column) pair can hold several source
   * rows. `aggregate: 'none'` takes the single value and is right when the
   * query already produced one row per cell.
   */
  function matrixHtml(rows, config, semantics) {
    if (!Array.isArray(rows) || !rows.length) return '<div class="dw-empty">0 rows</div>';
    const prof = profileColumns(rows);
    const cfg = config || {};
    const dims = dimensionsOf(prof);
    const rowField = cfg.row_field || (dims[0] && dims[0].name);
    // Same collision as the heatmap, and the same distinction: an x_field
    // inherited from a one-dimension visual is an accident, two fields
    // named the same on purpose is a refusal.
    const bothNamed = !!(cfg.row_field && cfg.x_field);
    const colField = (cfg.x_field && (bothNamed || cfg.x_field !== rowField) ? cfg.x_field : null)
      || (dims.find((d) => d.name !== rowField) || {}).name;
    const valField = cfg.y_field || (measuresOf(prof)[0] || {}).name;

    if (!rowField || !colField || !valField || rowField === colField) {
      return '<div class="dw-empty">A matrix needs a row field, a column field and a measure.</div>';
    }

    const agg = AGGREGATES.includes(cfg.aggregate) ? cfg.aggregate : 'sum';
    const sem = semanticOf(valField, semantics, prof);
    const colType = (prof.find((c) => c.name === colField) || {}).type;

    // First-appearance order, then chronological for a date column.
    const rowKeys = [];
    const colKeys = [];
    const cells = new Map();                       // "row\u0000col" -> [rows]
    const byRows = !!global.SiloMetrics && global.SiloMetrics.isMeasure(rows, valField);
    for (const r of rows) {
      const rk = r[rowField] === null || r[rowField] === undefined ? '—' : String(r[rowField]);
      const ck = r[colField] === null || r[colField] === undefined ? '—' : String(r[colField]);
      if (!rowKeys.includes(rk)) rowKeys.push(rk);
      if (!colKeys.includes(ck)) colKeys.push(ck);
      const k = rk + '\u0000' + ck;
      if (toNumber(r[valField]) === null && !byRows) continue;
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(r);
    }
    if (colType === 'date') colKeys.sort();

    const cap = Number(cfg.limit) || 0;
    const truncated = cap > 0 && rowKeys.length > cap;
    const shownRows = truncated ? rowKeys.slice(0, cap) : rowKeys;

    // The label sits in a block child rather than directly in the cell: a
    // table cell does not reliably honour width/min-width, and a sticky one
    // with nowrap and no width overflows on top of the first data column.
    const colLabels = (colType === 'date' && dateColumnLabels(colKeys)) || colKeys;
    const head = `<tr><th class="dw-matrix-corner"><span class="dw-matrix-label">${esc(columnLabel(rowField, semantics))}</span></th>`
      + colLabels.map((c) => `<th class="dw-num">${esc(c)}</th>`).join('') + '</tr>';

    const body = shownRows.map((rk) => {
      const tds = colKeys.map((ck) => {
        const vals = cells.get(rk + '\u0000' + ck);
        const v = vals ? cellValue(vals, valField, agg) : null;
        // An absent cell is EMPTY, not zero. "No row for August" and
        // "August was zero" are different facts and a matrix that prints
        // 0 for both is the same class of lie as a coalesced velocity.
        return `<td class="dw-num${signClass(v, sem)}">${v === null ? '' : esc(formatValue(v, sem))}</td>`;
      }).join('');
      return `<tr><th class="dw-matrix-row"><span class="dw-matrix-label" title="${esc(rk)}">${esc(rk)}</span></th>${tds}</tr>`;
    }).join('');

    // Totals only where a total means something: currency, counts and plain
    // numbers add up, a rate does not. A matrix of percentages gets no
    // totals at all rather than a row of nonsense.
    const canTotal = byRows || TOTALLABLE.has(sem);
    const wantRow = canTotal && (cfg.totals === 'row' || cfg.totals === 'both');
    const wantCol = canTotal && (cfg.totals === 'column' || cfg.totals === 'both');

    // A measure's total is its formula over those rows, not a sum of cells.
    const totalOf = (keys) => {
      if (byRows) {
        const under = keys.flatMap(([rk, ck]) => cells.get(rk + '\u0000' + ck) || []);
        return under.length ? cellValue(under, valField, agg) : null;
      }
      const vals = keys.map(([rk, ck]) => cellVal(rk, ck)).filter((v) => v !== null);
      return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
    };
    const cellVal = (rk, ck) => {
      const vals = cells.get(rk + '\u0000' + ck);
      return vals ? cellValue(vals, valField, agg) : null;
    };

    const headWithTotal = wantCol
      ? head.replace('</tr>', '<th class="dw-num dw-total-label">Total</th></tr>')
      : head;

    const bodyWithTotal = !wantCol ? body : shownRows.map((rk) => {
      const tds = colKeys.map((ck) => {
        const v = cellVal(rk, ck);
        return `<td class="dw-num${signClass(v, sem)}">${v === null ? '' : esc(formatValue(v, sem))}</td>`;
      }).join('');
      const rowTotal = totalOf(colKeys.map((ck) => [rk, ck]));
      return `<tr><th class="dw-matrix-row"><span class="dw-matrix-label" title="${esc(rk)}">${esc(rk)}</span></th>`
        + tds
        + `<td class="dw-num dw-total-cell${signClass(rowTotal, sem)}">${rowTotal === null ? '' : esc(formatValue(rowTotal, sem))}</td></tr>`;
    }).join('');

    let matrixFoot = '';
    if (wantRow) {
      const tds = colKeys.map((ck) => {
        const v = totalOf(shownRows.map((rk) => [rk, ck]));
        return `<td class="dw-num${signClass(v, sem)}">${v === null ? '' : esc(formatValue(v, sem))}</td>`;
      }).join('');
      const grand = wantCol
        ? totalOf(shownRows.flatMap((rk) => colKeys.map((ck) => [rk, ck])))
        : null;
      matrixFoot = `<tfoot><tr class="dw-total-row">
          <th class="dw-matrix-row dw-total-label"><span class="dw-matrix-label">Total</span></th>${tds}
          ${wantCol ? `<td class="dw-num dw-total-cell${signClass(grand, sem)}">${grand === null ? '' : esc(formatValue(grand, sem))}</td>` : ''}
        </tr></tfoot>`;
    }

    const totalsNote = (cfg.totals && !canTotal)
      ? '<div class="dw-foot-note">Totals are off for this measure — summing a rate is not meaningful.</div>' : '';
    const note = (truncated
      ? `<div class="dw-foot-note">Showing ${shownRows.length} of ${rowKeys.length} rows${wantRow ? ' — the total covers the rows shown' : ''}</div>`
      : '') + totalsNote;

    return `<div class="bcn-matrix-scroll dw-matrix-wrap">
        <table class="bcn-table dw-matrix"><thead>${headWithTotal}</thead><tbody>${bodyWithTotal}</tbody>${matrixFoot}</table>
      </div>${note}`;
  }

  /**
   * Rows a table should actually draw, after the widget's own sort/limit
   * and the reader's live search.
   *
   * Split out of tableHtml because CSV export has to produce exactly what
   * is on screen. Two code paths deciding "which rows" is how an export
   * quietly disagrees with the table above it.
   */
  function tableRows(rows, config, ui) {
    const cfg = config || {};
    const state = ui || {};
    let shown = ownRows(rows).slice();

    const term = String(state.search || '').trim().toLowerCase();
    if (term) {
      shown = shown.filter((r) => Object.values(r).some((v) => {
        if (v === null || v === undefined) return false;
        const t = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return t.toLowerCase().includes(term);
      }));
    }

    // The reader's column sort wins over the widget's configured one: they
    // just clicked it, and it is a view of the loaded rows either way.
    const prof = profileColumns(rows);
    const sortField = state.sortCol && prof.some((c) => c.name === state.sortCol)
      ? state.sortCol
      : (cfg.y_field && prof.some((c) => c.name === cfg.y_field) ? cfg.y_field : null);
    const dirName = state.sortCol ? (state.sortDir || 'desc') : cfg.sort;
    if (sortField && (dirName === 'desc' || dirName === 'asc')) {
      const dir = dirName === 'desc' ? -1 : 1;
      const col = prof.find((c) => c.name === sortField);
      shown.sort((a, b) => {
        if (col && col.type === 'number') {
          return dir * (((toNumber(a[sortField]) ?? 0)) - ((toNumber(b[sortField]) ?? 0)));
        }
        return dir * String(a[sortField] ?? '').localeCompare(String(b[sortField] ?? ''));
      });
    }

    const limit = Number(cfg.limit) || 0;
    const matched = shown.length;
    const truncated = limit > 0 && shown.length > limit;
    if (truncated) shown = shown.slice(0, limit);
    return { shown, matched, truncated, sortField, sortDir: dirName };
  }

  /**
   * Conditional formatting rules, evaluated per cell.
   *
   * `visual_config.rules` is [{ col, op, value, value2, tone }] where tone is
   * pos / neg / warn. Deliberately a small vocabulary: the point of
   * highlighting a cell is that a reader's eye goes to it, and a table where
   * six colours mean six things has no highlights at all.
   *
   * A rule naming a column the query no longer returns is skipped, never
   * an error -- same stance as `columns`: a report edited underneath a
   * widget should degrade, not break.
   */
  function ruleTone(rules, colName, raw, row) {
    if (!Array.isArray(rules) || !rules.length) return '';
    const n = toNumber(raw);
    for (const r of rules) {
      if (!r || r.col !== colName) continue;
      const a = toNumber(r.value);
      const b = toNumber(r.value2);
      let hit = false;
      if (r.op === 'gt') hit = n !== null && a !== null && n > a;
      else if (r.op === 'lt') hit = n !== null && a !== null && n < a;
      else if (r.op === 'gte') hit = n !== null && a !== null && n >= a;
      else if (r.op === 'lte') hit = n !== null && a !== null && n <= a;
      // Against another column of the same row: stock below what sold.
      else if (r.op === 'lt_col' || r.op === 'gt_col') {
        const other = row ? toNumber(row[r.value]) : null;
        hit = n !== null && other !== null && (r.op === 'lt_col' ? n < other : n > other);
      } else if (r.op === 'between') hit = n !== null && a !== null && b !== null && n >= Math.min(a, b) && n <= Math.max(a, b);
      else if (r.op === 'negative') hit = n !== null && n < 0;
      else if (r.op === 'positive') hit = n !== null && n > 0;
      else if (r.op === 'empty') hit = raw === null || raw === undefined || raw === '';
      else if (r.op === 'contains') hit = String(raw == null ? '' : raw).toLowerCase().includes(String(r.value || '').toLowerCase());
      if (hit) return ` dw-rule dw-rule--${r.tone === 'neg' ? 'neg' : r.tone === 'warn' ? 'warn' : 'pos'}`;
    }
    return '';
  }

  /**
   * What a full-width bar stands for in each barred column.
   *
   * Columns that measure the same thing share one scale by default, so two
   * bars in a row can be compared with each other; `bar_scale: 'own'` gives
   * each column its own. Over the rows ON SCREEN, like the totals row.
   */
  function cellBarScale(shown, cols, cfg, semantics, prof) {
    const barred = Array.isArray(cfg.bar_columns) ? cfg.bar_columns : [];
    const own = {};
    for (const c of cols) {
      if (c.type !== 'number' || !barred.includes(c.name)) continue;
      const nums = shown.map((r) => toNumber(r[c.name])).filter((n) => n !== null);
      own[c.name] = nums.length ? Math.max(...nums.map(Math.abs)) : 0;
    }
    if (cfg.bar_scale === 'own') return own;
    const names = Object.keys(own);
    return Object.fromEntries(names.map((a) => [a, Math.max(...names
      .filter((b) => sameScale(semanticOf(a, semantics, prof), semanticOf(b, semantics, prof)))
      .map((b) => own[b]))]));
  }

  function cellBarHtml(raw, max) {
    const n = toNumber(raw);
    if (max === undefined || n === null) return '';
    const pct = max > 0 ? (Math.abs(n) / max) * 100 : 0;
    return `<span class="dw-cell-bar${n < 0 ? ' dw-cell-bar--neg' : ''}" aria-hidden="true" style="width:${pct.toFixed(1)}%"></span>`;
  }

  /** The visible cell text for a value -- shared by the table and the CSV
      export so an exported number reads the same as the printed one. */
  function cellText(raw, col, semantic) {
    if (col.type === 'number') return formatValue(raw, semantic);
    if (raw !== null && typeof raw === 'object') {
      try { return JSON.stringify(raw); } catch (e) { return '[unserialisable]'; }
    }
    return raw === null || raw === undefined ? '' : String(raw);
  }

  /**
   * CSV of exactly what the table is showing: the same columns in the same
   * order, the same search and sort, the same limit.
   *
   * `note` is a comment line naming the scope, because the single most
   * dangerous thing about a dashboard export is that it looks complete.
   * A table sitting on 1,000 of 7,231 rows exports 1,000 and says so, in
   * the file -- not only in the UI the recipient never saw.
   */
  function tableCsv(rows, config, semantics, ui) {
    const cfg = config || {};
    const prof = profileColumns(rows);
    const cols = visibleColumns(prof, cfg);
    const { shown, matched, truncated } = tableRows(rows, cfg, ui);
    const q = (v) => {
      const t = String(v === null || v === undefined ? '' : v);
      return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const lines = [];
    const state = ui || {};
    const scope = [];
    if (state.search) scope.push(`filtered by "${state.search}"`);
    if (truncated) scope.push(`limited to ${shown.length} of ${matched} matching rows`);
    if (state.hasMore) scope.push('the source query has more rows than are loaded — use Load more first for the rest');
    else if (state.totalRows && state.totalRows > ownRows(rows).length) {
      scope.push(`${ownRows(rows).length} of ${state.totalRows} rows loaded`);
    }
    if (scope.length) lines.push(`# ${scope.join('; ')}`);
    lines.push(cols.map((c) => q(columnLabel(c.name, semantics))).join(','));
    for (const r of shown) {
      lines.push(cols.map((c) => {
        // Raw values, not formatted ones: a spreadsheet needs 36393571,
        // not "$36,393,571". The comment line above carries the context a
        // formatted string was trying to.
        const raw = r[c.name];
        if (raw !== null && typeof raw === 'object') { try { return q(JSON.stringify(raw)); } catch (e) { return ''; } }
        return q(raw);
      }).join(','));
    }
    return lines.join('\n');
  }

  /**
   * A table.
   *
   * `ui` is the reader's live state -- search text, which column they
   * clicked to sort, how many rows are loaded against how many exist. It is
   * deliberately NOT part of visual_config: searching a table is reading,
   * not editing, and it must not mark a dashboard dirty or be written back
   * as everyone's saved position.
   */
  /** The stand-in for a photo that is absent or failed to load. */
  function imagePlaceholderHtml() {
    return '<span class="dw-thumb dw-thumb--none" role="img" aria-label="No image available">No image</span>';
  }

  /** Where each kind of record (silo_record_types, and a dashboard) opens. */
  const RECORD_PAGES = {
    product: '/v2/inventory.html?q=',
    po: '/v2/po-report.html?q=',
    bill: '/v2/request_manager.html?request=',
    dashboard: '/v3/dashboard.html?id=',
  };

  /** A cell that names a record opens it. `key` is the column holding what
      identifies it, when that is not the name on screen. */
  function recordLink(record, row, raw, text) {
    const page = record && RECORD_PAGES[record.kind];
    const key = record && record.key ? row[record.key] : raw;
    if (!page || key === null || key === undefined || key === '' || !text) return esc(text);
    return `<a class="dw-record" href="${esc(page + encodeURIComponent(key))}" data-record="${esc(record.kind)}" data-record-key="${esc(key)}">${esc(text)}</a>`;
  }

  function tableHtml(rows, config, semantics, ui) {
    if (!Array.isArray(rows) || !rows.length) return '<div class="dw-empty">0 rows</div>';
    const prof = profileColumns(rows);
    const cfg = config || {};
    const state = ui || {};
    const { shown, matched, truncated, sortField, sortDir } = tableRows(rows, cfg, state);
    // A report's own column label (columns_metadata[col].label) wins over
    // the name-derived one. Handed in by the renderer, because `semantics`
    // here is a flat name -> semantic map.
    const labelOf = (name) => (state.labels && state.labels[name]) || columnLabel(name, semantics);
    const imageLinks = state.imageLinks || {};
    const records = state.records || {};
    const details = cfg.detail_fields || {};

    const cols = visibleColumns(prof, cfg);
    const head = cols.map((c) => {
      const active = c.name === sortField;
      const ariaSort = active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none';
      const next = active && sortDir === 'desc' ? 'asc' : 'desc';
      return `<th class="${c.type === 'number' ? 'dw-num' : ''}${active ? ' is-sorted' : ''}"
                  aria-sort="${ariaSort}" title="${esc(c.name)}">
          <button type="button" class="dw-th-btn" data-sort-col="${esc(c.name)}" data-sort-dir="${next}">
            <span class="dw-th-label">${esc(labelOf(c.name))}</span><span
              class="dw-th-arrow" aria-hidden="true">${active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}</span>
          </button>
        </th>`;
    }).join('');

    const barMax = cellBarScale(shown, cols, cfg, semantics, prof);
    // Which row of `rows` each line is, for whoever opens a row in place.
    const at = state.numbered ? new Map(rows.map((r, i) => [r, i])) : null;
    const body = shown.map((r) => `<tr${at ? ` data-row="${at.get(r)}"` : ''}>${cols.map((c) => {
      const raw = r[c.name];
      const sem = semanticOf(c.name, semantics, prof);

      // Links and images are the only cells that put a database value into
      // an HTML ATTRIBUTE rather than a text node, so both go through
      // safeUrl() first. A value that is not an http(s) URL falls through
      // and renders as ordinary escaped text -- never as a broken link.
      if (sem === 'image' || sem === 'link') {
        const url = safeUrl(raw);
        // An image column with no usable URL still gets a cell the size of
        // a thumbnail, so a missing photo reads as missing rather than as
        // a row that failed to draw. A LOADED image that then fails (an
        // expired signed URL) is swapped for the same placeholder by the
        // renderer's error listener.
        if (sem === 'image' && !url) {
          return `<td class="dw-cell-img" data-col="${esc(c.name)}">${imagePlaceholderHtml()}</td>`;
        }
        if (url) {
          if (sem === 'image') {
            // A report can point a thumbnail at a bigger view of the same
            // thing (columns_metadata[col].link_column), e.g. Meta's own ad
            // preview. Falls back to the image itself.
            const target = (imageLinks[c.name] && safeUrl(r[imageLinks[c.name]])) || url;
            return `<td class="dw-cell-img" data-col="${esc(c.name)}"><a href="${esc(target)}" target="_blank" rel="noopener noreferrer"`
              + `${target !== url ? ' title="Open the full preview"' : ''}>`
              + `<img class="dw-thumb" src="${esc(url)}" alt="" loading="lazy" /></a></td>`;
          }
          return `<td class="dw-cell-link" data-col="${esc(c.name)}"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer"`
            + ` title="${esc(url)}">${esc(linkLabel(url))}</a></td>`;
        }
      }

      // A report that declares a column a CATEGORY means it: a Meta ad id
      // like "120238471650190610" is an identifier, and formatting it as
      // 120,238,471,650,190,610 is wrong however numeric it looks.
      const idText = sem === 'category' && c.type === 'number' && typeof raw === 'string';
      let numClass = c.type === 'number' && !idText ? 'dw-num' : '';
      let cell = idText ? raw : cfg.plain && c.type === 'date' ? String(raw === null || raw === undefined ? '' : shortDay(raw)) : cellText(raw, c, sem);
      if (c.type === 'number' && !idText) numClass += signClass(raw, sem);
      numClass += ruleTone(cfg.rules, c.name, raw, r);
      const full = cell;
      if (cell.length > 160) cell = cell.slice(0, 157) + '…';
      // data-col / data-value are what click-to-filter and drill-through
      // read. They carry the RAW value, not the formatted one: a filter on
      // "$36,393,571" matches nothing.
      return `<td class="${numClass}" data-col="${esc(c.name)}"`
        + ((c.type !== 'number' || idText) && raw !== null && typeof raw !== 'object' ? ` data-value="${esc(raw)}"` : '')
        + (c.type === 'json' ? ` title="${esc(full)}"` : '') + `>${recordLink(records[c.name], r, raw, cell)}${idText ? '' : cellBarHtml(raw, barMax[c.name])}${
          details[c.name] && r[details[c.name]] ? `<span class="dw-cell-detail">${esc(r[details[c.name]])}</span>` : ''}</td>`;
    }).join('')}</tr>`).join('');

    // A totals row sums the ROWS ON SCREEN, and says so when that is not
    // all of them -- a footer reading "Total" under a truncated list, over
    // a number covering everything, is the kind of quiet mismatch nobody
    // catches. Rates are refused outright: SiloMetrics.aggregate pools one
    // from its numerator and denominator where the result carries them and
    // otherwise leaves the cell blank rather than averaging.
    let foot = '';
    const refusals = [];
    // With every row on screen the total also takes in what was added from
    // another report but belongs to no single row here.
    const totalled = shown.length === ownRows(rows).length ? rows : shown;
    if (cfg.totals) {
      const cells = cols.map((c, i) => {
        if (i === 0) return '<th class="dw-total-label">Total</th>';
        const sem = semanticOf(c.name, semantics, prof);
        if (c.type !== 'number') return '<td></td>';
        const res = global.SiloMetrics
          ? global.SiloMetrics.aggregate(totalled, c.name, sem, { aggregate: 'sum' })
          : { value: TOTALLABLE.has(sem) ? shown.map((r) => toNumber(r[c.name])).filter((n) => n !== null).reduce((a, b) => a + b, 0) : null };
        if (res.value === null || res.value === undefined) {
          if (res.refused) refusals.push(`${labelOf(c.name)}: ${res.note}`);
          return '<td></td>';
        }
        const title = res.method && res.method !== 'sum' ? ` title="${esc(res.method)}"` : '';
        return `<td class="dw-num${signClass(res.value, sem)}"${title}>${esc(formatValue(res.value, sem))}</td>`;
      }).join('');
      foot = `<tfoot><tr class="dw-total-row">${cells}</tr></tfoot>`;
    }

    // The tools row is the difference between a table you read and a table
    // you use. Search and CSV are reader actions, so they are present in
    // view mode too.
    const tools = `<div class="dw-table-tools">
        <input type="search" class="bcn-field dw-table-search" data-role="table-search"
               placeholder="Search rows" aria-label="Search this table"
               value="${esc(state.search || '')}" />
        <span class="dw-table-count bcn-mono">${shown.length.toLocaleString()}${
          matched !== shown.length ? ` of ${matched.toLocaleString()}` : ''} rows</span>
        <button type="button" class="bcn-btn bcn-btn--ghost dw-csv" data-act="export-csv"
                title="Download exactly these rows and columns as CSV">CSV</button>
      </div>`;

    const notes = [];
    if (truncated) {
      notes.push(`Showing ${shown.length.toLocaleString()} of ${matched.toLocaleString()} rows`
        + (cfg.totals ? ' — the total covers the rows shown' : ''));
    }
    if (state.search) notes.push(`Search matched ${matched.toLocaleString()} of ${ownRows(rows).length.toLocaleString()} loaded rows`);
    if (refusals.length) notes.push('No total for ' + refusals.join('; '));
    const note = notes.length ? `<div class="dw-foot-note">${esc(notes.join(' · '))}</div>` : '';

    // tabindex + role make the horizontal scroller reachable by keyboard:
    // a wide table whose rightmost columns can only be reached by dragging
    // is unusable without a mouse.
    if (cfg.table_layout === 'summary') {
      // The same selected rows and columns as the table and CSV. This is
      // live query content, not saved AI prose. Never shorten a caveat or
      // infer a recommendation from a numeric change.
      const heading = cols.find((c) => c.name === cfg.summary_heading) || cols[0];
      if (!heading) return '<div class="dw-empty">No columns to show.</div>';
      const text = (r, c) => r[c.name] == null ? 'Not returned' : cellText(r[c.name], c, semanticOf(c.name, semantics, prof));
      const cards = shown.map((r) => `<article class="dw-summary-card">
          <h3>${esc(text(r, heading))}</h3>
          <dl>${cols.filter((c) => c !== heading).map((c) => `<div>
            <dt>${esc(labelOf(c.name))}</dt>
            <dd>${esc(text(r, c))}</dd></div>`).join('')}</dl>
        </article>`).join('');
      return tools + `<div class="dw-summary-list">${cards || '<div class="dw-empty">No matching rows</div>'}</div>`
        + (foot ? `<div class="dw-table-wrap"><table class="dw-table"><thead><tr>${head}</tr></thead>${foot}</table></div>` : '') + note;
    }
    return tools + `<div class="dw-table-wrap" tabindex="0" role="region"
        aria-label="Table, scroll horizontally for more columns"><table class="dw-table${cfg.headless ? ' dw-table--headless' : ''}">
      <thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table></div>${note}`;
  }

  /**
   * Which measure a KPI is showing -- or null, meaning "nobody has said".
   *
   * A KPI is one number under one title, so getting the column wrong is not
   * a formatting slip: it is a card headed "Total sales" printing MLB sales,
   * which is what happened live. The old behaviour fell back to the first
   * numeric column whenever `y_field` was unset, and every path that creates
   * a KPI without choosing one (switching visual type, an imported config)
   * landed there silently.
   *
   * So the fallback is now allowed in exactly one case: the result has ONE
   * numeric column, where "first numeric" and "the only measure" are the
   * same statement and there is nothing to get wrong. With a choice to make,
   * the widget says so instead of guessing -- and never infers the measure
   * from the card's title, which is the one place a wrong guess is invisible.
   */
  function kpiField(prof, cfg) {
    const meas = measuresOf(prof);
    if (cfg && cfg.y_field && prof.some((c) => c.name === cfg.y_field)) {
      return { field: cfg.y_field, chosen: true };
    }
    if (meas.length === 1) return { field: meas[0].name, chosen: false };
    return { field: null, chosen: false, candidates: meas.map((c) => c.name) };
  }

  /**
   * A sparkline drawn as inline SVG rather than as an ECharts instance.
   *
   * A KPI tile is often 3x2 grid cells; standing up a whole chart runtime,
   * a canvas and a ResizeObserver inside it for forty points costs more
   * than the tile does. SVG also scales with the tile without a resize
   * pass, which is what makes the KPI survive the density switch and the
   * full-screen move for free.
   *
   * No axes and no labels on purpose: a sparkline is shape, not
   * measurement. The number above it is the measurement.
   */
  // Each sparkline needs its own gradient id: two KPI tiles on one board
  // would otherwise share one <linearGradient>, and the second tile's
  // definition would repaint the first.
  let SPARK_SEQ = 0;

  function sparklineSvg(values, t, semantic) {
    const nums = values.filter((v) => v !== null && v !== undefined && Number.isFinite(v));
    if (nums.length < 2) return '';
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    const span = max - min || 1;
    const W = 100;
    const H = 26;
    const step = W / (nums.length - 1);
    const pts = nums.map((v, i) => `${(i * step).toFixed(2)},${(H - ((v - min) / span) * (H - 3) - 1.5).toFixed(2)}`);
    const last = nums[nums.length - 1];
    const first = nums[0];
    // The stroke follows the metric's direction, not a fixed accent: a
    // sparkline that is red when the number fell is readable at a glance
    // in a way a blue one is not. Colour is never the only signal -- the
    // delta line underneath states the direction in words.
    const colour = last === first ? t.ink2 : (last > first ? t.pos : t.neg);
    const lastPt = pts[pts.length - 1].split(',');
    const gid = `dw-spark-${SPARK_SEQ += 1}`;
    // The area under the line, closed along the bottom edge. A bare
    // 1.6px stroke reads as a hairline at tile scale; the fade gives the
    // trend some weight without turning it into a chart.
    const area = `0,${H} ${pts.join(' ')} ${W},${H}`;
    return `<svg class="dw-kpi-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"
        role="img" aria-label="Trend across ${nums.length} points, ${formatValue(first, semantic)} to ${formatValue(last, semantic)}">
        <defs>
          <linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${colour}" stop-opacity="${t.dark ? 0.34 : 0.24}" />
            <stop offset="100%" stop-color="${colour}" stop-opacity="0" />
          </linearGradient>
        </defs>
        <polygon points="${area}" fill="url(#${gid})" />
        <polyline points="${pts.join(' ')}" fill="none" stroke="${colour}" stroke-width="2"
                  stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
        <circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="3" fill="${t.surface}" />
        <circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="1.9" fill="${colour}" />
      </svg>`;
  }

  function kpiHtml(rows, config, semantics) {
    const cfg = config || {};
    const prof = profileColumns(rows || []);
    const meas = measuresOf(prof);
    const pick = kpiField(prof, cfg);
    const field = pick.field;
    if (!field) {
      if (!meas.length) return '<div class="dw-empty">No numeric column to show as a KPI.</div>';
      // Named candidates, not a bare instruction: the point is that the
      // reader can see this card has not been told what it measures.
      return `<div class="dw-empty dw-empty--warn dw-kpi-unset">
          <strong>This KPI has no measure selected.</strong>
          <span class="dw-empty-hint">Pick one of ${esc(meas.map((c) => columnLabel(c.name, semantics)).join(', '))}
to show here.</span>
        </div>`;
    }

    // A report's own column label wins over the name-derived one, as in a table.
    const labelOf = (name) => (cfg.labels && cfg.labels[name]) || columnLabel(name, semantics);
    const list = rows || [];
    const nums = list.map((r) => toNumber(r[field])).filter((n) => n !== null);
    const isMeasure = !!global.SiloMetrics && global.SiloMetrics.isMeasure(list, field);
    if (!nums.length && !isMeasure) {
      // A report can say WHY a measure comes back blank
      // (columns_metadata[col].blank_reason, handed in by the renderer as
      // config.blank_reasons). "No value" alone reads as broken; a blank
      // that is deliberate -- cover that cannot be computed honestly --
      // should say so rather than look like a failed tile.
      const reason = cfg.blank_reasons && cfg.blank_reasons[field];
      return reason
        ? `<div class="dw-empty"><strong>Not available</strong><span class="dw-empty-hint">${esc(reason)}</span></div>`
        : '<div class="dw-empty">No value</div>';
    }

    const semantic = semanticOf(field, semantics, prof);

    // A KPI over many rows has to say WHICH number it is showing, and how
    // it got there. Rolling up goes through SiloMetrics so a rate is pooled
    // from its numerator and denominator where the result carries them --
    // and refused, not averaged, where it does not. Averaging 2% over 100
    // sessions with 10% over 10,000 gives 6%; the real rate is 9.9%.
    const requested = isMeasure ? 'sum' : cfg.aggregate || (nums.length === 1 ? 'first' : 'sum');
    const rolled = global.SiloMetrics
      ? global.SiloMetrics.aggregate(list, field, semantic, { aggregate: requested })
      : { value: nums.reduce((a, b) => a + b, 0), method: 'sum' };
    if (isMeasure && rolled.value === null && !rolled.refused) return '<div class="dw-empty">No value</div>';
    if (rolled.value === null || rolled.value === undefined) {
      return `<div class="dw-empty dw-empty--warn">
          <strong>This number cannot be rolled up.</strong>
          <span class="dw-empty-hint">${esc(rolled.note || 'no value')}</span>
        </div>`;
    }
    const agg = requested;
    let value = rolled.value;
    const valueSemantic = agg === 'count' ? 'count' : semantic;

    // A bare number is most of a KPI's job left undone: $36,393,571 says
    // nothing without something to compare it to. `compare_field` names a
    // second measure to read as the prior value; `compare: 'previous_row'`
    // compares the LAST row to the one before it, which is what a daily or
    // monthly series means by "vs last period".
    let prior = null;
    let priorLabel = '';
    let compareRefusal = '';
    const M = global.SiloMetrics;
    if (cfg.compare_field && prof.some((c) => c.name === cfg.compare_field)) {
      const priorSem = semanticOf(cfg.compare_field, semantics, prof);
      const p2 = M
        ? M.aggregate(list, cfg.compare_field, priorSem, { aggregate: agg })
        : { value: list.map((r) => toNumber(r[cfg.compare_field])).filter((n) => n !== null).reduce((a, b) => a + b, 0) };
      if (p2.value !== null && p2.value !== undefined) {
        prior = p2.value;
        priorLabel = labelOf(cfg.compare_field);
      } else if (p2.refused) {
        compareRefusal = p2.note;
      }
    } else if (cfg.compare === 'previous_row') {
      // Refused rather than manufactured: one row has no previous row, and
      // a comparison invented from insufficient data is worse than none.
      const check = M ? M.canCompare('previous_row', { rowCount: nums.length }) : { ok: nums.length >= 2 };
      if (check.ok) {
        prior = nums[nums.length - 2];
        value = nums[nums.length - 1];
        priorLabel = 'the previous row';
      } else {
        compareRefusal = check.reason || 'not enough rows to compare';
      }
    } else if (cfg.compare_field) {
      compareRefusal = `"${cfg.compare_field}" is not in this result any more`;
    }

    if (prior !== null && cfg.compare_label) priorLabel = String(cfg.compare_label);
    let delta = '';
    if (prior !== null) {
      const ch = M ? M.change(value, prior, valueSemantic) : null;
      if (ch && ch.ok && (ch.percent !== null || ch.unit === 'pp')) {
        const dir = ch.direction;
        // A rate moves in PERCENTAGE POINTS. Calling 4% -> 5% a 25% rise is
        // a true statement about a different quantity, and the one people
        // quote when they want the bigger number, so points lead and the
        // relative change follows in brackets.
        const magnitude = ch.unit === 'pp'
          ? `${Math.abs(ch.points).toLocaleString(undefined, { maximumFractionDigits: 2 })}pp`
          : `${Math.abs(ch.percent).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
        const extra = ch.unit === 'pp' && ch.percent !== null
          ? ` (${Math.abs(ch.percent).toLocaleString(undefined, { maximumFractionDigits: 1 })}% relative)` : '';
        // Refunds going up is not good news, and spend going up is not news
        // of either kind: `good` is 'down' or 'none', unset is up.
        const mood = cfg.good === 'none' ? 'level' : cfg.good === 'down' && dir !== 'flat' ? (dir === 'up' ? 'down' : 'up') : dir;
        delta = `<div class="dw-kpi-delta dw-kpi-delta--${mood}">
            <span class="dw-kpi-delta-pill">
              <span aria-hidden="true">${dir === 'up' ? '▲' : dir === 'down' ? '▼' : '▬'}</span>
              ${esc(magnitude)}
            </span>
            <span class="dw-kpi-delta-note" title="${esc(dir === 'flat' ? 'unchanged vs' : `${dir} vs`)} ${esc(priorLabel)} (${esc(formatValue(prior, valueSemantic))})${esc(extra)}">${esc(dir === 'flat' ? 'unchanged vs' : `${dir} vs`)} ${esc(priorLabel)}${cfg.plain ? '' : ` (${esc(formatValue(prior, valueSemantic))})${esc(extra)}`}</span>
          </div>`;
      } else if (ch && ch.ok) {
        delta = `<div class="dw-kpi-delta dw-kpi-delta--flat">
            <span class="dw-kpi-delta-note" title="${esc(formatValue(ch.absolute, valueSemantic))} vs ${esc(priorLabel)} — no percentage, the prior value is zero">${esc(formatValue(ch.absolute, valueSemantic))} vs ${esc(priorLabel)} — no percentage, the prior value is zero</span>
          </div>`;
      }
    } else if (compareRefusal) {
      // Say why there is no comparison rather than silently dropping it:
      // a card configured to compare and showing none reads as a bug.
      delta = `<div class="dw-kpi-delta dw-kpi-delta--none">
          <span class="dw-kpi-delta-note" title="No comparison — ${esc(compareRefusal)}">No comparison — ${esc(compareRefusal)}</span>
        </div>`;
    }

    // A line of the report's own under the number ("194,824 units, $1.6M").
    const detail = cfg.detail_field ? list.map((r) => r[cfg.detail_field]).find((v) => v !== null && v !== undefined && v !== '') : null;
    if (detail) delta += `<div class="dw-kpi-detail" title="${esc(detail)}">${esc(detail)}</div>`;

    // The sparkline is the shape behind the number, and only means anything
    // when the rows are in a meaningful order -- which is the query's, so it
    // is drawn from the rows as they arrived rather than from anything
    // sorted here.
    const spark = cfg.sparkline && nums.length > 1
      ? sparklineSvg(nums, theme(), valueSemantic) : '';

    // Abbreviation is a WIDGET choice, not a report one: the same measure
    // wants $36.4M in a 3-column tile and $36,393,571 in a wide one.
    const shown = cfg.abbreviate ? compact(value, valueSemantic, cfg.plain) : formatValue(value, valueSemantic);
    const method = rolled.method && rolled.method.startsWith('pooled') ? rolled.method : null;
    const name = labelOf(field);
    const aggLabel = nums.length === 1 || isMeasure ? name : `${method || agg} of ${name} · ${nums.length} rows`;
    // Label first, then the number, then the change, then the shape
    // behind it. The number used to lead with its own caption underneath,
    // which meant reading the tile bottom-up to find out what the figure
    // was OF.
    return `<div class="dw-kpi">
      <div class="dw-kpi-label" title="${esc(field)}">${esc(aggLabel)}</div>
      <div class="dw-kpi-value"${cfg.abbreviate ? ` title="${esc(formatValue(value, valueSemantic))}"` : ''}>${esc(shown)}</div>
      ${delta}
      ${spark}
    </div>`;
  }

  // ── Answer widget ────────────────────────────────────────────────────
  // The one visual with no query and no rows: it renders a saved report's
  // ANSWER text (an Ask SILO synthesis) as markdown, for the case a chart or
  // table can never cover -- a genuinely open-ended question that took many
  // queries and never reduced to one dataset. Same rendering Ask SILO's own
  // chat bubbles and saved-report detail view already use (marked +
  // DOMPurify), so an answer reads identically wherever it is shown.
  // A saved answer is model text, and the model reads data outsiders can write
  // (onboarding forms, Shopify order notes). DOMPurify's defaults keep
  // <img src="https://…"> and style="background:url(…)", either of which a
  // planted instruction could use to send report data to another host the
  // moment the answer renders. Answers never need either (security audit
  // 2026-10-08). Same options as v2/silo-chat.html.
  const ANSWER_PURIFY = { FORBID_TAGS: ['img', 'style', 'svg', 'video', 'audio', 'picture', 'source', 'iframe', 'object', 'embed', 'form'], FORBID_ATTR: ['style', 'srcset', 'background', 'poster'] };
  let delTokenizerPatched = false;
  function answerHtml(text) {
    if (!text) return '<div class="dw-empty">No answer text saved.</div>';
    if (!(global.marked && global.DOMPurify)) {
      // Libraries failed to load (offline CDN, ad blocker). Still readable,
      // just as plain text -- never silently blank.
      return `<div class="dw-answer">${esc(text)}</div>`;
    }
    // Answers write "~$24K" for approximations, and marked's GFM `del` rule
    // pairs single tildes across a sentence into strikethrough. Answers
    // never intentionally use strikethrough, so disable it once -- same fix
    // silo-chat.html applies to the identical text. Returning undefined from
    // the tokenizer means "no match here," so the tildes fall through as
    // literal text instead.
    if (!delTokenizerPatched && global.marked.use) {
      global.marked.use({ tokenizer: { del: () => undefined } });
      delTokenizerPatched = true;
    }
    return `<div class="dw-answer">${global.DOMPurify.sanitize(global.marked.parse(text), ANSWER_PURIFY)}</div>`;
  }

  /**
   * The point a click landed on, as the row the chart was drawn from.
   *
   * ECharts reports the DRAWN index. A horizontal chart draws its categories
   * reversed, so on a ranked bar the drawn index 0 is the LAST of
   * shaped.points -- clicking the smallest bar used to cross-filter the
   * dashboard by the largest one. `siloPointOrder` on the option is the map
   * back; without it this falls through to the drawn index, which is right
   * for every vertical chart.
   *
   * Returns null where the click was on something that is not a row of the
   * result -- a donut's "Other" slice stands for the whole dropped tail, and
   * filtering by one of them would be a lie.
   */
  function pointForClick(shaped, option, params) {
    if (!params) return null;
    // A treemap click lands on a node of a tree, not on an index into points,
    // so each node carries its own answer -- null for a group or an Other.
    if (params.data && typeof params.data === 'object' && 'siloClick' in params.data) return params.data.siloClick;
    if (!shaped) return null;
    const order = option && Array.isArray(option.siloPointOrder) ? option.siloPointOrder : null;
    const i = order ? order[params.dataIndex] : params.dataIndex;
    if (i === -1 || i === undefined) return null;
    const point = shaped.points[i];
    if (!point) return null;
    return point.label;
  }

  global.SiloChart = {
    VISUAL_TYPES: ['table', 'kpi', 'bar', 'line', 'donut', 'matrix', 'combo', 'heatmap', 'waterfall', 'bubble', 'treemap', 'range'],
    profileColumns, dimensionsOf, measuresOf,
    recommend, shape, optionFor, validateVisual, pointForClick, valuesOnMarks,
    shapeFor, drawConfig, bubbleFields, rangeFields, sameScale, splitPanels, panelOption, keyHtml,
    grid2dOf, heatmapOption, waterfallOption,
    tableHtml, tableRows, tableCsv, matrixHtml, imagePlaceholderHtml, kpiHtml, kpiField, answerHtml, columnLabel,
    AGGREGATES, defaultAggregate, semanticOf, visibleColumns, ruleTone,
    formatValue, compact, inferFormat, theme, isDark, esc,
  };
})(window);
