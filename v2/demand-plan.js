/* Demand plan -- the Inventory Manager's second tab.
 *
 * WHAT IT IS. The buy plan: what to order this week, what runs dry before its
 * own PO lands, what not to reorder, and what is weakening the numbers. It
 * reads public.demand_plan_v and public.demand_plan_variants_v (migration
 * 20261210003000) through `chat_run_readonly_query` -- SECURITY INVOKER, so
 * RLS is still the tenant boundary, SELECT only, 1000 rows a page. Every read
 * here is either an aggregate or a ranked top slice well inside that page.
 *
 * WHY IT IS NOT A LONGER TABLE. Measured on production 2026-12-09: 953 titles
 * were flagged order-now, carrying $1.9M of revenue over 30 days -- and the
 * 112 worth $5,000 or more each carried 56% of it, while the bottom 423
 * carried 2%. So the screen holds three numbers, a handful of decisions, one
 * table and one action, and everything else is behind a section or a row you
 * open. Blake, 2026-12-09: "needs to feel simple and powerful not full of
 * chaos on page".
 *
 * WHAT IT REFUSES TO SAY. A title with no selling history from a year ago gets
 * no seasonal verdict and no confident quantity -- the view reports that as
 * confidence "first year, no window history" and this page prints it. A lead
 * time taken from planned dates is labelled, because production's planned
 * dates run about 19 days optimistic (37 of 41 received POs arrived late).
 *
 * Generic by construction: no company, entity_key or id appears anywhere here.
 */
(function () {
  'use strict';

  var S = {
    db: null,
    pane: null,
    loaded: false,
    loading: false,
    error: '',
    summary: [],
    rows: { buy: [], risk: [], dont: [], arrivals: [] },
    leads: null,
    settings: null,
    variants: {},       // product_title -> rows
    expanded: {},       // product_title -> true
    selected: {},       // product_title -> true
    tab: 'buy',
    factories: null,    // lazy: only read when a PO needs a factory picked
    needFactory: null,  // titles waiting on that pick
    asOf: '',
    busy: '',
    note: null,
    noteTimer: null
  };

  /* ---------------------------------------------------------------- SQL */

  /** A SQL literal. Doubles quotes and refuses anything unusual, the same
   *  shape inventory-overview.js uses. */
  function lit(value) {
    if (typeof value !== 'string') throw new Error('A SQL literal must be a string');
    if (value.length > 300) throw new Error('Value too long');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f]/.test(value)) throw new Error('Value has a control character');
    return "'" + value.replace(/'/g, "''") + "'";
  }

  async function query(sql) {
    var r = await S.db.rpc('chat_run_readonly_query', { query: sql, p_offset: 0 });
    if (r.error) throw r.error;
    if (!Array.isArray(r.data)) throw new Error('Unexpected response');
    // A full page is a truncated answer, and a truncated total is a wrong
    // total. Every read here is sized well under the engine's page.
    if (r.data.length >= 1000) throw new Error('Too many rows to plan from');
    return r.data;
  }

  var PLAN_COLUMNS = [
    'product_title', 'product_type', 'factory_id', 'factory_name', 'status', 'confidence',
    'on_hand', 'on_order', 'on_order_past_due', 'next_arrival', 'on_hand_retail',
    'weekly_velocity', 'days_of_cover', 'reorder_point', 'suggested_order_qty',
    'order_by_date', 'arrival_date', 'risk_30d', 'price_per_unit', 'lead_days',
    'would_have_ordered_qty',
    'lead_source', 'lead_basis', 'has_year_of_history', 'window_units_last_year',
    'window_start', 'window_end', 'days_with_sales', 'last_sold_date',
    'excluded_reason', 'not_planned_because', 'as_of'
  ].join(', ');

  function planSql(where, order, limit) {
    return 'select ' + PLAN_COLUMNS + ' from public.demand_plan_v where ' + where +
      ' order by ' + order + ' limit ' + limit;
  }

  /* --------------------------------------------------------------- load */

  async function loadAll() {
    S.loading = true; S.error = ''; render();
    try {
      // In PARALLEL, not one after another. Each of these recomputes the plan
      // view, so in series the tab would open the way the Stock tab used to
      // load: five round trips of waiting for an answer that could have been
      // asked for at the same time.
      var answers = await Promise.all([
        query(
          'select status, count(*)::bigint as n,' +
          ' round(coalesce(sum(risk_30d), 0))::bigint as risk,' +
          ' count(*) filter (where above_threshold)::bigint as over_threshold,' +
          ' round(coalesce(sum(on_hand_retail), 0))::bigint as retail,' +
          ' max(as_of::text) as as_of' +
          ' from public.demand_plan_v group by status'),
        query(planSql("status in ('order_now','order_soon') and above_threshold",
          'risk_30d desc nulls last', 600)),
        query(planSql("status = 'at_risk'", 'risk_30d desc nulls last', 200)),
        query(planSql(
          "status in ('out_of_season','excluded') or (status = 'no_demand' and coalesce(on_hand, 0) > 0)",
          'on_hand_retail desc nulls last', 300)),
        // Not the plan view: the POs already placed that are past their date.
        query(
          'select h.po_name, f.factory_name, h.status,' +
          ' h.expected_arrival_date::text as eta,' +
          ' ((select public.silo_business_today()) - h.expected_arrival_date) as days_late,' +
          ' sum(coalesce(l.qty, 0))::bigint as units,' +
          ' count(distinct l.title_snapshot)::bigint as titles' +
          ' from public.po_headers h' +
          ' join public.po_lines l on l.po_header_id = h.id' +
          ' left join public.factories f on f.id = h.factory_id' +
          " where coalesce(h.status, '') not in ('Draft','Cancelled','Closed','Received')" +
          ' and h.expected_arrival_date is not null' +
          ' and h.expected_arrival_date < (select public.silo_business_today())' +
          ' group by h.po_name, f.factory_name, h.status, h.expected_arrival_date' +
          ' order by h.expected_arrival_date limit 200'),
        // The workspace's own numbers, read from the table rather than from
        // the plan: selecting them off the view would compute the whole plan
        // again to answer a five-column question.
        query('select velocity_days, review_days, safety_days, risk_threshold,' +
          ' seasonal_window_days from public.demand_plan_settings limit 1')
      ]);

      S.summary = answers[0];
      S.asOf = (answers[0].find(function (x) { return x.as_of; }) || {}).as_of || '';
      S.rows.buy = answers[1];
      S.rows.risk = answers[2];
      S.rows.dont = answers[3];
      S.rows.arrivals = answers[4];
      S.settings = answers[5][0] || null;

      S.loaded = true;
      render();

      // The size-mix decision needs variant rows, and the variant view joins
      // the plan, so each read costs something. Only the few biggest titles
      // are worth one -- in parallel, AFTER the page is already on screen, so
      // the decision appears when it is known rather than holding the tab
      // shut until it is.
      var candidates = S.rows.buy.slice(0, 4).concat(S.rows.risk.slice(0, 2));
      Promise.all(candidates.map(function (c) { return loadVariants(c.product_title, true); }))
        .then(function () { if (S.loaded) render(); });
    } catch (err) {
      S.error = (err && err.message) ? err.message : String(err);
    } finally {
      S.loading = false;
      render();
    }
  }

  /** Where the lead times came from. Only the Settings section shows it, so it
   *  is read when that section is opened and not before. */
  async function loadLeads() {
    if (S.leads) return S.leads;
    S.leads = [];
    try {
      S.leads = await query(
        'select scope, scope_key, received_pos, planned_pos, received_median_days, planned_median_days' +
        " from public.demand_lead_time_v where scope <> 'title'" +
        ' order by scope, received_pos desc nulls last, planned_pos desc nulls last limit 200');
    } catch (err) {
      note('Could not read where the lead times came from: ' + (err.message || err), 'neg');
    }
    render();
    return S.leads;
  }

  async function loadVariants(title, quiet) {
    if (S.variants[title]) return S.variants[title];
    try {
      S.variants[title] = await query(
        'select variant_sku, variant_title, locations, on_hand, on_order, units_window, window_days,' +
        ' daily_velocity, velocity_matched, demand_share_pct, days_of_cover, suggested_order_qty' +
        ' from public.demand_plan_variants_v where product_title = ' + lit(title) +
        ' order by units_window desc nulls last limit 200');
    } catch (err) {
      S.variants[title] = [];
      if (!quiet) S.error = (err && err.message) ? err.message : String(err);
    }
    return S.variants[title];
  }

  /* ----------------------------------------------------------- decisions */

  /** The decisions, derived from the plan with no model call and no judgement
   *  this page cannot show the numbers for. Pure, and exported, so its words
   *  are asserted in a unit test rather than only in a browser. */
  function decisionsFor(state) {
    var out = [];
    var buy = (state.rows.buy || []).filter(function (r) { return r.status === 'order_now'; });
    var risk = state.rows.risk || [];
    var dont = (state.rows.dont || []).filter(function (r) { return r.status === 'out_of_season'; });

    buy.slice(0, 2).forEach(function (r) {
      var qty = num(r.suggested_order_qty);
      if (!qty) return;
      out.push({
        kind: 'order',
        tone: 'neg',
        title: 'Order ' + fmt(qty) + ' ' + r.product_title +
          (r.factory_name ? ' from ' + r.factory_name : ' — no factory on any past PO'),
        why: [
          stockPhrase(r),
          fmt(num(r.weekly_velocity)) + '/wk',
          num(r.on_order) ? fmt(num(r.on_order)) + ' on order, next arrival ' + (r.next_arrival ? arrivalPhrase(r.next_arrival, state.asOf) : 'unknown')
            : 'nothing on order',
          money(num(r.risk_30d)) + ' at risk over 30 days'
        ].filter(Boolean).join(' · '),
        row: r
      });
    });

    var worst = sizeMismatch(state);
    if (worst) {
      out.push({
        kind: 'sizes',
        tone: 'warn',
        title: worst.title + ' is coming back in the wrong sizes',
        why: worst.why,
        row: worst.row
      });
    }

    if (risk.length) {
      var r0 = risk[0];
      out.push({
        kind: 'risk',
        tone: 'warn',
        title: r0.product_title + ' ' + runsOutPhrase(r0) + '; its ' +
          fmt(num(r0.on_order)) + ' units land ' + arrivalPhrase(r0.next_arrival, state.asOf),
        why: [
          fmt(num(r0.weekly_velocity)) + '/wk',
          money(num(r0.risk_30d)) + ' at risk',
          r0.factory_name ? 'factory ' + r0.factory_name : null
        ].filter(Boolean).join(' · '),
        row: r0
      });
    }

    if (dont.length) {
      // The view gives an out-of-season title NO suggested quantity, on
      // purpose. What the flat arithmetic would have asked for is reported
      // beside it, and that is the number worth saying out loud.
      var units = dont.reduce(function (t, r) { return t + num(r.would_have_ordered_qty); }, 0);
      var first = dont[0];
      out.push({
        kind: 'season',
        tone: 'accent',
        title: dont.length === 1
          ? 'Don’t reorder ' + first.product_title + ' — it would land after its season'
          : 'Don’t reorder ' + dont.length + ' titles — they would land after their season',
        why: [
          'a ' + fmt(num(first.lead_days)) + '-day lead time lands ' + (first.arrival_date || 'later'),
          'none sold in that window a year ago',
          units ? fmt(units) + ' units the flat maths would have asked for' : null
        ].filter(Boolean).join(' · '),
        row: first
      });
    }

    return out.slice(0, 5);
  }

  /** The one decision a title-level row cannot carry: the title looks covered
   *  while a size that is most of its demand does not. */
  function sizeMismatch(state) {
    var best = null;
    (state.rows.buy || []).concat(state.rows.risk || []).forEach(function (r) {
      var vs = state.variants[r.product_title];
      if (!vs || vs.length < 2) return;
      var thin = vs.filter(function (v) {
        return num(v.demand_share_pct) >= 15 && v.days_of_cover !== null &&
          v.days_of_cover !== undefined && num(v.days_of_cover) <= 14;
      });
      var fat = vs.filter(function (v) {
        return v.days_of_cover !== null && v.days_of_cover !== undefined && num(v.days_of_cover) >= 35;
      });
      if (!thin.length || !fat.length) return;
      var share = thin.reduce(function (t, v) { return t + num(v.demand_share_pct); }, 0);
      var score = share * num(r.risk_30d || 0);
      if (!best || score > best.score) {
        best = {
          score: score,
          title: r.product_title,
          row: r,
          why: [
            thin.map(function (v) { return sizeName(v); }).join(' and ') + ' are ' +
              Math.round(share) + '% of demand at ' +
              thin.map(function (v) { return fmt(num(v.days_of_cover)) + 'd'; }).join(' and ') + ' of cover',
            fat.map(function (v) { return sizeName(v); }).join(' and ') + ' already ' +
              fmt(num(fat[0].days_of_cover)) + 'd covered'
          ].join(' · ')
        };
      }
    });
    return best;
  }

  function sizeName(v) {
    return String(v.variant_title || v.variant_sku || '').trim() || v.variant_sku;
  }

  function stockPhrase(r) {
    var oh = num(r.on_hand);
    if (oh < 0) return 'oversold by ' + fmt(Math.abs(oh));
    if (oh === 0) return 'none on hand';
    var cover = fmt(oh) + ' on hand, ' + days(num(r.days_of_cover)) + ' of cover';
    // Cover alone reads as a contradiction on a buy row -- 77 days of cover
    // and order now. What makes it a buy is the lead time running past it, so
    // say that in the same breath rather than leaving the buyer to work it out.
    var lead = num(r.lead_days);
    if (lead && num(r.days_of_cover) < lead) cover += ' against a ' + fmt(lead) + '-day lead';
    return cover;
  }

  /** Days of cover as a person would say it. A cover figure at or below zero
   *  is not "-1 days": the units are gone, and the page says so. */
  function runsOutPhrase(r) {
    if (r.days_of_cover === null || r.days_of_cover === undefined) return 'has no measurable cover';
    var d = num(r.days_of_cover);
    if (d <= 0) return 'is out of stock now';
    return 'runs out in ' + days(d);
  }

  function days(n) {
    var v = Math.round(num(n));
    return fmt(v) + (Math.abs(v) === 1 ? ' day' : ' days');
  }

  /** A date a buyer can act on: today and tomorrow said plainly, because
   *  "land 2026-12-11" on the tenth is a date they have to count. The as-of
   *  date comes from the PLAN being read, not from the module's own state:
   *  reading `S.asOf` here made the phrase depend on the real clock for any
   *  caller holding its own state, and said "today" for tomorrow's arrival
   *  once the real date caught up. */
  function arrivalPhrase(date, asOf) {
    if (!date) return 'with no date';
    var today = asOf || new Date().toISOString().slice(0, 10);
    if (date === today) return 'today';
    var t = Date.parse(today + 'T00:00:00Z');
    var a = Date.parse(String(date) + 'T00:00:00Z');
    if (Number.isFinite(t) && Number.isFinite(a)) {
      var gap = Math.round((a - t) / 86400000);
      if (gap === 1) return 'tomorrow';
      if (gap < 0) return 'on ' + date + ', already past';
    }
    return date;
  }

  /* -------------------------------------------------------------- format */

  function num(v) { var n = Number(v); return Number.isFinite(n) ? n : 0; }
  function fmt(n) { return Math.round(num(n)).toLocaleString('en-US'); }
  function money(n) {
    var v = num(n);
    if (Math.abs(v) >= 1000000) return '$' + (v / 1000000).toFixed(2) + 'M';
    if (Math.abs(v) >= 1000) return '$' + Math.round(v / 1000) + 'k';
    return '$' + Math.round(v);
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function statusOf(code) {
    return {
      order_now: 'Order now', order_soon: 'Order soon', at_risk: 'Runs out first',
      out_of_season: 'Lands out of season', no_demand: 'No sales in the window',
      excluded: 'Taken out of the plan', type_excluded: 'Type not planned',
      no_lead_time: 'No lead time', ok: 'Covered'
    }[code] || code;
  }
  function summaryOf(code) {
    return S.summary.find(function (r) { return r.status === code; }) || { n: 0, risk: 0, over_threshold: 0, retail: 0 };
  }

  /* -------------------------------------------------------------- render */

  function render() {
    if (!S.pane) return;
    if (!S.loaded && !S.loading && !S.error) { S.pane.innerHTML = ''; return; }
    if (S.loading && !S.loaded) {
      S.pane.innerHTML = '<div class="dp-empty">Reading the plan…</div>';
      return;
    }
    if (S.error) {
      S.pane.innerHTML = '<div class="dp-empty dp-empty--bad">' + esc(S.error) + '</div>';
      return;
    }
    var buy = summaryOf('order_now');
    var risk = summaryOf('at_risk');
    var dead = summaryOf('no_demand');
    var html = S.note
      ? '<div class="bcn-status bcn-status--' + esc(S.note.tone) + '" id="dpStatus">' +
        esc(S.note.text) + '</div>'
      : '';

    html += '<section class="bcn-kpi-band dp-kpis" aria-label="Demand plan">' +
      kpi('TO BUY THIS WEEK', money(num(buy.risk)), fmt(buy.over_threshold) + ' titles over the threshold', 'neg') +
      kpi('OUT BEFORE ARRIVAL', fmt(risk.n), 'titles whose PO lands late', 'warn') +
      kpi('SITTING STILL', money(num(dead.retail)), fmt(dead.n) + ' titles, no sale in the window', '') +
      '</section>';

    var decisions = decisionsFor(S);
    html += '<div class="dp-sechead"><span class="dp-sechead-t">This week</span>' +
      '<span class="dp-sechead-n bcn-mono">' + decisions.length + ' decision' +
      (decisions.length === 1 ? '' : 's') + ' · ' +
      money(decisions.reduce(function (t, d) { return t + num(d.row && d.row.risk_30d); }, 0)) +
      ' of the risk</span></div>';

    if (!decisions.length) {
      html += '<div class="dp-empty">Nothing over the threshold needs a decision today.</div>';
    }
    decisions.forEach(function (d, i) {
      html += '<div class="dp-dec dp-dec--' + d.tone + '">' +
        '<div class="dp-dec-main"><div class="dp-dec-t">' + esc(d.title) + '</div>' +
        '<div class="dp-dec-w bcn-mono">' + esc(d.why) + '</div></div>' +
        '<div class="dp-dec-acts">' + decisionActions(d, i) + '</div></div>';
    });

    if (S.needFactory) html += factoryBar();

    // Each count is the rows the section actually lists, never the plan's own
    // total: a tab reading 529 over a table of three is a lie about the page.
    html += '<div class="bcn-tabs dp-tabs">' +
      tab('buy', 'Buy list', S.rows.buy.length) +
      tab('risk', 'At risk', S.rows.risk.length) +
      tab('dont', 'Don’t buy', S.rows.dont.length) +
      tab('arrivals', 'Arrivals', S.rows.arrivals.length) +
      tab('settings', 'Settings', null) +
      '</div>';

    html += '<div class="dp-body">' + body() + '</div>';
    S.pane.innerHTML = html;
    bind();
  }

  function kpi(label, value, sub, tone) {
    return '<div class="bcn-kpi"><div class="bcn-kpi-label">' + esc(label) + '</div>' +
      '<div class="bcn-kpi-value bcn-mono' + (tone ? ' dp-' + tone : '') + '">' + esc(value) + '</div>' +
      '<div class="dp-kpi-sub bcn-mono">' + esc(sub) + '</div></div>';
  }

  function tab(key, label, count) {
    return '<button type="button" class="bcn-tab dp-tab' + (S.tab === key ? ' bcn-tab--active' : '') +
      '" data-tab="' + key + '">' + esc(label) +
      (count === null || count === undefined ? '' : ' <span class="bcn-mono dp-tab-n">' + fmt(count) + '</span>') +
      '</button>';
  }

  /** A PO needs a factory and no past PO names one for these titles. The
   *  quantities are already worked out, so the page asks for the one missing
   *  thing here instead of sending the buyer to start again in PO Builder. */
  function factoryBar() {
    var list = S.factories || [];
    return '<div class="bcn-card dp-pickfac"><div class="bcn-card-body dp-pickfac-b">' +
      '<span>' + esc(S.needFactory.unknown.join(', ')) + ' has no factory on any past PO.</span>' +
      '<select class="bcn-field dp-pickfac-s" data-factorysel>' +
      '<option value="">Pick a factory</option>' +
      list.map(function (f) {
        return '<option value="' + esc(f.id) + '"' +
          (f.id === S.needFactory.preset ? ' selected' : '') + '>' + esc(f.factory_name) +
          (f.short_code ? ' · ' + esc(f.short_code) : '') + '</option>';
      }).join('') + '</select>' +
      '<button type="button" class="bcn-btn bcn-btn--primary bcn-btn--mono" data-factorygo>START PO</button>' +
      '<button type="button" class="bcn-btn bcn-btn--ghost bcn-btn--mono" data-factorycancel>CANCEL</button>' +
      '</div></div>';
  }

  function decisionActions(d, i) {
    if (d.kind === 'order') {
      return '<button type="button" class="bcn-btn bcn-btn--primary bcn-btn--mono" data-startpo="' +
        esc(d.row.product_title) + '">START PO</button>' +
        '<button type="button" class="bcn-btn bcn-btn--ghost bcn-btn--mono" data-open="' +
        esc(d.row.product_title) + '">OPEN ITEM</button>' +
        '<button type="button" class="bcn-btn bcn-btn--ghost bcn-btn--mono" data-exclude="' +
        esc(d.row.product_title) + '">NOT NOW</button>';
    }
    if (d.kind === 'sizes') {
      return '<button type="button" class="bcn-btn bcn-btn--primary bcn-btn--mono" data-open="' +
        esc(d.row.product_title) + '">SEE SIZE SPLIT</button>';
    }
    if (d.kind === 'risk') {
      return '<button type="button" class="bcn-btn bcn-btn--ghost bcn-btn--mono" data-gotab="arrivals">SEE ARRIVALS</button>';
    }
    if (d.kind === 'season') {
      return '<button type="button" class="bcn-btn bcn-btn--primary bcn-btn--mono" data-gotab="dont">SEE THEM</button>';
    }
    return '';
  }

  function body() {
    if (S.tab === 'settings') return settingsBody();
    if (S.tab === 'arrivals') return arrivalsBody();
    var rows = S.tab === 'risk' ? S.rows.risk : S.tab === 'dont' ? S.rows.dont : S.rows.buy;
    if (!rows.length) return '<div class="dp-empty">Nothing here today.</div>';
    return planTable(rows, S.tab);
  }

  function planTable(rows, tab) {
    var groups = {};
    var order = [];
    rows.forEach(function (r) {
      var key = r.factory_name || 'No factory on any past PO';
      if (!groups[key]) { groups[key] = []; order.push(key); }
      groups[key].push(r);
    });

    var html = '<div class="bcn-card dp-card"><div class="bcn-matrix-scroll"><table class="bcn-table dp-table">' +
      '<thead><tr>' +
      (tab === 'buy' ? '<th class="dp-pick"></th>' : '') +
      '<th>Item</th><th class="dp-r">On hand</th><th class="dp-r">On order</th>' +
      '<th class="dp-r">Units/wk</th><th class="dp-r">Cover</th>' +
      (tab === 'dont' ? '<th>Why</th>' : '<th class="dp-r">Suggest</th>') +
      '<th class="dp-r">30d at risk</th></tr></thead><tbody>';

    order.forEach(function (key) {
      var list = groups[key];
      var units = list.reduce(function (t, r) { return t + num(r.suggested_order_qty); }, 0);
      html += '<tr class="dp-grouprow"><td colspan="' + (tab === 'buy' ? 8 : 7) + '" class="bcn-mono dp-group">' +
        esc(key.toUpperCase()) + ' · ' + list.length + ' item' + (list.length === 1 ? '' : 's') +
        (units ? ' · ' + fmt(units) + ' units' : '') + '</td></tr>';

      list.forEach(function (r) {
        var t = r.product_title;
        var open = !!S.expanded[t];
        html += '<tr class="dp-row" data-title="' + esc(t) + '">' +
          (tab === 'buy'
            ? '<td class="dp-pick"><input type="checkbox" data-pick="' + esc(t) + '"' +
              (S.selected[t] ? ' checked' : '') + ' aria-label="Select ' + esc(t) + '" /></td>'
            : '') +
          '<td><button type="button" class="dp-title" data-open="' + esc(t) + '">' +
          (open ? '▾ ' : '▸ ') + esc(t) + '</button>' + basisPill(r) + '</td>' +
          '<td class="dp-r">' + (r.on_hand === null || r.on_hand === undefined ? '—' : fmt(r.on_hand)) + '</td>' +
          '<td class="dp-r">' + fmt(r.on_order) + '</td>' +
          '<td class="dp-r">' + fmt(r.weekly_velocity) + '</td>' +
          '<td class="dp-r' + (num(r.days_of_cover) <= 14 ? ' dp-neg' : '') + '">' +
          (r.days_of_cover === null || r.days_of_cover === undefined ? '—' : fmt(Math.max(0, num(r.days_of_cover))) + 'd') + '</td>' +
          (tab === 'dont'
            ? '<td class="dp-why bcn-mono">' + esc(whyNot(r)) +
              (r.status === 'excluded'
                ? ' <button type="button" class="bcn-btn bcn-btn--ghost bcn-btn--mono dp-undo" data-include="' +
                  esc(t) + '">PUT BACK</button>'
                : '') + '</td>'
            : '<td class="dp-r">' + (r.suggested_order_qty === null || r.suggested_order_qty === undefined
              ? '—' : fmt(r.suggested_order_qty)) + '</td>') +
          '<td class="dp-r">' + (r.risk_30d === null || r.risk_30d === undefined ? '—' : money(r.risk_30d)) + '</td>' +
          '</tr>';
        if (open) html += variantRows(t, tab);
      });
    });

    html += '</tbody></table></div>';
    html += footBar(tab);
    html += '</div>';
    return html;
  }

  function variantRows(title, tab) {
    var vs = S.variants[title];
    var span = tab === 'buy' ? 8 : 7;
    if (!vs) return '<tr class="dp-varrow"><td colspan="' + span + '" class="bcn-mono dp-var">Reading sizes…</td></tr>';
    if (!vs.length) return '<tr class="dp-varrow"><td colspan="' + span + '" class="bcn-mono dp-var">No variant SKUs on this title.</td></tr>';
    return vs.map(function (v) {
      return '<tr class="dp-varrow">' +
        (tab === 'buy' ? '<td></td>' : '') +
        '<td class="dp-var">' + esc(sizeName(v)) +
        (v.demand_share_pct === null || v.demand_share_pct === undefined
          ? '' : ' <span class="bcn-mono dp-share">' + esc(v.demand_share_pct) + '% of demand</span>') +
        (num(v.locations) > 1 ? ' <span class="bcn-mono dp-share">' + fmt(v.locations) + ' locations</span>' : '') +
        '</td>' +
        '<td class="dp-r">' + fmt(v.on_hand) + '</td>' +
        '<td class="dp-r">' + fmt(v.on_order) + '</td>' +
        '<td class="dp-r">' + fmt(num(v.daily_velocity) * 7) + '</td>' +
        '<td class="dp-r' + (v.days_of_cover !== null && v.days_of_cover !== undefined && num(v.days_of_cover) <= 14 ? ' dp-neg' : '') + '">' +
        (v.days_of_cover === null || v.days_of_cover === undefined ? '—' : fmt(Math.max(0, num(v.days_of_cover))) + 'd') + '</td>' +
        (tab === 'dont' ? '<td></td>'
          : '<td class="dp-r">' + (v.suggested_order_qty === null || v.suggested_order_qty === undefined
            ? '—' : fmt(v.suggested_order_qty)) + '</td>') +
        '<td></td></tr>';
    }).join('');
  }

  function basisPill(r) {
    var text = r.lead_source || '';
    var tone = r.lead_basis === 'received' ? 'ok' : 'warn';
    if (r.confidence === 'first year, no window history') {
      text = 'first year · no window history'; tone = 'bad';
    } else if (text) {
      text = text + ' · ' + fmt(r.lead_days) + 'd';
    }
    if (!text) return '';
    return '<span class="bcn-pill dp-pill dp-pill--' + tone + '">' + esc(text) + '</span>';
  }

  function whyNot(r) {
    if (r.status === 'excluded') return r.excluded_reason || 'taken out of the plan by hand';
    if (r.status === 'out_of_season') {
      return 'sold nothing between ' + (r.window_start || '') + ' and ' + (r.window_end || '') +
        ', the same weeks a year ago its units would land in';
    }
    return 'no sale in the last ' + fmt(settingsOrDefaults().velocity_days) + ' days · ' +
      money(r.on_hand_retail) + ' on hand';
  }

  function footBar(tab) {
    var picked = Object.keys(S.selected).filter(function (t) { return S.selected[t]; });
    var rows = S.rows.buy.filter(function (r) { return S.selected[r.product_title]; });
    var factories = {};
    rows.forEach(function (r) { factories[r.factory_name || ''] = r.factory_id || ''; });
    var names = Object.keys(factories).filter(Boolean);
    var lead = leadNote();
    if (tab !== 'buy') return '<div class="bcn-card-foot dp-foot"><span class="bcn-mono dp-foot-note">' + esc(lead) + '</span></div>';
    return '<div class="bcn-card-foot dp-foot">' +
      '<span class="bcn-mono dp-foot-note">' +
      (picked.length
        ? picked.length + ' selected · ' + fmt(rows.reduce(function (t, r) { return t + num(r.suggested_order_qty); }, 0)) +
          ' units · ' + esc(names.length ? names.join(', ') : 'no factory')
        : esc(lead)) +
      '</span>' +
      '<button type="button" class="bcn-btn bcn-btn--primary bcn-btn--mono" data-startsel="1"' +
      (picked.length ? '' : ' disabled') + '>' +
      (S.busy === 'po' ? 'MAKING THE PO…' : 'START PO') + '</button></div>';
  }

  /** One quiet line about the weakest input, which is a lead time nobody has
   *  measured. It is a note, never a decision card. */
  function leadNote() {
    var all = S.rows.buy.concat(S.rows.risk);
    if (!all.length) return '';
    var company = all.filter(function (r) { return r.lead_source === 'company median'; }).length;
    var measured = all.filter(function (r) { return r.lead_basis === 'received'; }).length;
    return company + ' of ' + all.length + ' use the company lead time; ' +
      measured + ' rest on real receipts.';
  }

  function arrivalsBody() {
    if (!S.rows.arrivals.length) return '<div class="dp-empty">No arrival is past its date.</div>';
    return '<div class="bcn-card dp-card"><div class="bcn-matrix-scroll"><table class="bcn-table dp-table">' +
      '<thead><tr><th>PO</th><th>Factory</th><th>Step</th><th class="dp-r">Days late</th>' +
      '<th class="dp-r">Units</th><th class="dp-r">Titles</th></tr></thead><tbody>' +
      S.rows.arrivals.map(function (r) {
        return '<tr><td>' + esc(r.po_name) + '</td><td>' + esc(r.factory_name || '—') + '</td>' +
          '<td>' + esc(r.status || '—') + '</td>' +
          '<td class="dp-r dp-neg">' + fmt(r.days_late) + '</td>' +
          '<td class="dp-r">' + fmt(r.units) + '</td><td class="dp-r">' + fmt(r.titles) + '</td></tr>';
      }).join('') +
      '</tbody></table></div></div>';
  }

  /** A workspace with no settings row plans on these, which are the column
   *  defaults in migration 20261210003000. They are stated once. */
  function settingsOrDefaults() {
    return S.settings || {
      velocity_days: 90, review_days: 30, safety_days: 28,
      risk_threshold: 500, seasonal_window_days: 30
    };
  }

  function settingsBody() {
    var s = settingsOrDefaults();
    var html = '<div class="bcn-card dp-card dp-settings">' +
      '<div class="dp-fields">' +
      field('velocity_days', 'Sales window (days)', s.velocity_days) +
      field('review_days', 'Review cycle (days)', s.review_days) +
      field('safety_days', 'Safety (days)', s.safety_days) +
      field('risk_threshold', 'Decision threshold ($ / 30 days)', s.risk_threshold) +
      field('seasonal_window_days', 'Seasonal window (± days)', s.seasonal_window_days) +
      '</div>' +
      '<div class="dp-foot"><span class="bcn-mono dp-foot-note" id="dpSaveNote"></span>' +
      '<button type="button" class="bcn-btn bcn-btn--primary bcn-btn--mono" data-savesettings="1">' +
      (S.busy === 'settings' ? 'SAVING…' : 'SAVE') + '</button></div></div>';

    html += '<div class="bcn-card dp-card"><div class="bcn-matrix-scroll"><table class="bcn-table dp-table">' +
      '<thead><tr><th>Lead time</th><th class="dp-r">From receipts</th><th class="dp-r">POs received</th>' +
      '<th class="dp-r">From planned dates</th><th class="dp-r">POs planned</th></tr></thead><tbody>' +
      (S.leads || []).map(function (r) {
        return '<tr><td>' + esc(r.scope === 'company' ? 'Company median' : r.scope_key) + '</td>' +
          '<td class="dp-r">' + (r.received_median_days === null ? '—' : fmt(r.received_median_days) + 'd') + '</td>' +
          '<td class="dp-r">' + fmt(r.received_pos) + '</td>' +
          '<td class="dp-r">' + (r.planned_median_days === null ? '—' : fmt(r.planned_median_days) + 'd') + '</td>' +
          '<td class="dp-r">' + fmt(r.planned_pos) + '</td></tr>';
      }).join('') +
      '</tbody></table></div></div>';
    return html;
  }

  function field(key, label, value) {
    return '<label class="dp-field"><span>' + esc(label) + '</span>' +
      '<input class="field bcn-mono" type="number" min="0" step="1" data-setting="' + key +
      '" value="' + esc(value) + '" /></label>';
  }

  /* --------------------------------------------------------------- events */

  function bind() {
    var pane = S.pane;
    pane.querySelectorAll('[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.tab = b.getAttribute('data-tab');
        render();
        showBody();
        if (S.tab === 'settings' && S.leads === null) loadLeads();
      });
    });
    pane.querySelectorAll('[data-gotab]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.tab = b.getAttribute('data-gotab');
        render();
        showBody();
      });
    });
    pane.querySelectorAll('[data-open]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var t = b.getAttribute('data-open');
        S.expanded[t] = !S.expanded[t];
        render();
        if (S.expanded[t] && !S.variants[t]) { await loadVariants(t); render(); }
      });
    });
    pane.querySelectorAll('[data-pick]').forEach(function (c) {
      c.addEventListener('change', function () {
        S.selected[c.getAttribute('data-pick')] = c.checked;
        render();
      });
    });
    pane.querySelectorAll('[data-startpo]').forEach(function (b) {
      b.addEventListener('click', function () { startPo([b.getAttribute('data-startpo')]); });
    });
    var sel = pane.querySelector('[data-startsel]');
    if (sel) sel.addEventListener('click', function () {
      startPo(Object.keys(S.selected).filter(function (t) { return S.selected[t]; }));
    });
    pane.querySelectorAll('[data-exclude]').forEach(function (b) {
      b.addEventListener('click', function () { exclude(b.getAttribute('data-exclude')); });
    });
    pane.querySelectorAll('[data-include]').forEach(function (b) {
      b.addEventListener('click', function () { include(b.getAttribute('data-include')); });
    });
    var fgo = pane.querySelector('[data-factorygo]');
    if (fgo) fgo.addEventListener('click', function () {
      var sel2 = pane.querySelector('[data-factorysel]');
      var id = sel2 ? sel2.value : '';
      if (!id) { note('Pick a factory for this PO.', 'warn'); return; }
      var titles = (S.needFactory && S.needFactory.titles) || [];
      S.needFactory = null;
      startPo(titles, id);
    });
    var fcan = pane.querySelector('[data-factorycancel]');
    if (fcan) fcan.addEventListener('click', function () { S.needFactory = null; render(); });

    var save = pane.querySelector('[data-savesettings]');
    if (save) save.addEventListener('click', saveSettings);
  }

  /** On a phone the section strip sits at the end of the decisions, so a
   *  press changes a section the person cannot see. Bring it into view. */
  function showBody() {
    var el = S.pane && S.pane.querySelector('.dp-body');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  /* This tab keeps its own status line rather than writing into the Stock
   * tab's header line, which belongs to the inventory load. */
  function note(text, tone) {
    S.note = { text: text, tone: tone || 'info' };
    if (S.noteTimer) clearTimeout(S.noteTimer);
    S.noteTimer = setTimeout(function () { S.note = null; render(); }, 8000);
    render();
  }

  /* A title taken out of the plan. Reversible: the row is deleted to put it
   * back, and the page says which action it took. */
  async function exclude(title) {
    try {
      var co = await (window.__SILO_CONFIG__ && window.__SILO_CONFIG__.ensureActiveCompany
        ? window.__SILO_CONFIG__.ensureActiveCompany(S.db) : null);
      var row = { product_title: title, reason: 'not now, from the demand plan' };
      if (co && co.id) row.company_entity_id = co.id;
      var r = await S.db.from('demand_plan_exclusions').insert(row);
      if (r.error) throw r.error;
      note('Took ' + title + ' out of the buy plan.', 'pos');
      await loadAll();
    } catch (err) {
      note('Could not take it out of the plan: ' + (err.message || err), 'neg');
    }
  }

  /* And back again. "Not now" would be a one-way door without this: the row
   * stays in Don't buy, labelled with the reason, carrying the press that
   * undoes it. */
  async function include(title) {
    try {
      var co = await (window.__SILO_CONFIG__ && window.__SILO_CONFIG__.ensureActiveCompany
        ? window.__SILO_CONFIG__.ensureActiveCompany(S.db) : null);
      var q = S.db.from('demand_plan_exclusions').delete().eq('product_title', title);
      if (co && co.id) q = q.eq('company_entity_id', co.id);
      var r = await q;
      if (r.error) throw r.error;
      note('Put ' + title + ' back in the plan.', 'pos');
      await loadAll();
    } catch (err) {
      note('Could not put it back: ' + (err.message || err), 'neg');
    }
  }

  async function saveSettings() {
    var pane = S.pane;
    var row = {};
    pane.querySelectorAll('[data-setting]').forEach(function (i) {
      row[i.getAttribute('data-setting')] = Number(i.value);
    });
    S.busy = 'settings'; render();
    try {
      var co = await (window.__SILO_CONFIG__ && window.__SILO_CONFIG__.ensureActiveCompany
        ? window.__SILO_CONFIG__.ensureActiveCompany(S.db) : null);
      if (co && co.id) row.company_entity_id = co.id;
      var r = await S.db.from('demand_plan_settings').upsert(row, { onConflict: 'company_entity_id' });
      if (r.error) throw r.error;
      S.busy = '';
      note('Saved. The plan is recalculated from these numbers.', 'pos');
      await loadAll();
    } catch (err) {
      S.busy = ''; render();
      note('Could not save: ' + (err.message || err), 'neg');
    }
  }

  /** The factory list, read once and only when a PO needs one picked. */
  async function askFactory(titles, unknown, preset) {
    if (S.factories === null) {
      var co = await (window.__SILO_CONFIG__ && window.__SILO_CONFIG__.ensureActiveCompany
        ? window.__SILO_CONFIG__.ensureActiveCompany(S.db) : null);
      var q = S.db.from('factories').select('id, factory_name, short_code').order('factory_name');
      if (co && co.id) q = q.eq('company_entity_id', co.id);
      var got = await q;
      if (got.error) { note('Could not read the factory list: ' + got.error.message, 'neg'); return; }
      S.factories = got.data || [];
    }
    if (!S.factories.length) {
      note('No factory exists in this workspace yet. Add one in the PO Builder first.', 'warn');
      return;
    }
    S.needFactory = { titles: titles, unknown: unknown || titles, preset: preset || '' };
    render();
  }

  /* A draft PO, made the way the PO Builder makes one: a header and its lines
   * under the caller's own RLS, then the builder opens it. One PO per factory
   * -- a purchase order belongs to one factory, so a selection spanning two
   * cannot be one PO and the page says so rather than guessing. */
  async function startPo(titles, chosenFactoryId) {
    if (!titles.length) return;
    var rows = S.rows.buy.concat(S.rows.risk).filter(function (r) {
      return titles.indexOf(r.product_title) >= 0;
    });
    if (!rows.length) return;
    // A title no past PO names a factory for is not a SECOND factory: it is a
    // missing one. Counting it as a conflict refused the ordinary case -- one
    // known factory and one unknown title together -- and never asked.
    var factories = {};
    var unknown = [];
    rows.forEach(function (r) {
      var id = chosenFactoryId || r.factory_id;
      if (id) factories[id] = true; else unknown.push(r.product_title);
    });
    var ids = Object.keys(factories);
    if (ids.length > 1) {
      note('A purchase order goes to one factory. Select titles from one factory at a time.', 'warn');
      return;
    }
    if (unknown.length) {
      // A PO belongs to one factory and these titles name none. The page asks
      // for it here rather than sending the buyer away to start again: the
      // quantities are already worked out. Where the rest of the selection
      // does name one, that is what the picker offers first -- it is a
      // suggestion to confirm, never a factory chosen on the buyer's behalf.
      await askFactory(titles, unknown, ids[0] || null);
      return;
    }
    var factoryId = ids[0] || null;

    S.busy = 'po'; render();
    try {
      for (var i = 0; i < rows.length; i++) {
        if (!S.variants[rows[i].product_title]) await loadVariants(rows[i].product_title);
      }
      var co = await (window.__SILO_CONFIG__ && window.__SILO_CONFIG__.ensureActiveCompany
        ? window.__SILO_CONFIG__.ensureActiveCompany(S.db) : null);
      var products = await catalogBySku(rows, co);

      var named = await S.db.rpc('generate_next_po_name', { p_factory_id: factoryId });
      if (named.error) throw named.error;

      var header = {
        po_name: named.data,
        factory_id: factoryId,
        status: 'Draft',
        order_date: S.asOf || null,
        expected_arrival_date: rows[0].arrival_date || null,
        notes: 'Started from the demand plan'
      };
      if (co && co.id) header.company_entity_id = co.id;
      var made = await S.db.from('po_headers').insert(header).select('id').single();
      if (made.error) throw made.error;

      var lines = [];
      rows.forEach(function (r) {
        var vs = (S.variants[r.product_title] || []).filter(function (v) {
          return num(v.suggested_order_qty) > 0;
        });
        if (vs.length) {
          vs.forEach(function (v) { lines.push(line(made.data.id, r, v, products, co)); });
        } else if (num(r.suggested_order_qty) > 0) {
          // A title whose SKUs carry no split still belongs on the PO, as one
          // line a person fills in, rather than being silently dropped. A
          // title with no quantity at all does not: a zero line is noise on a
          // PO somebody has to read.
          lines.push(line(made.data.id, r, null, products, co));
        }
      });
      if (lines.length) {
        var put = await S.db.from('po_lines').insert(lines);
        if (put.error) {
          // The header and its lines are two writes, so a rejected line would
          // otherwise leave an empty Draft PO behind, with its name spent, and
          // a second press would make another. Undo the header we just made
          // and report the line's own error.
          await S.db.from('po_headers').delete().eq('id', made.data.id);
          throw put.error;
        }
      }
      window.location.href = 'po-builder.html?po_id=' + encodeURIComponent(made.data.id);
    } catch (err) {
      S.busy = ''; render();
      note('Could not start the PO: ' + (err.message || err), 'neg');
    }
  }

  /** The catalog row behind each SKU about to be ordered, so a draft line
   *  carries its product, cost and price the way the PO Builder's own lines do
   *  rather than a bare title. A SKU with no catalog row simply has none. */
  async function catalogBySku(rows, co) {
    var skus = [];
    rows.forEach(function (r) {
      (S.variants[r.product_title] || []).forEach(function (v) {
        if (v.variant_sku && num(v.suggested_order_qty) > 0) skus.push(v.variant_sku);
      });
    });
    var byS = {};
    for (var i = 0; i < skus.length; i += 200) {
      var chunk = skus.slice(i, i + 200);
      var q = S.db.from('products_master')
        .select('id, sku, product_type, product_title, variant_title, upc, barcode, msrp, unit_cost')
        .in('sku', chunk);
      if (co && co.id) q = q.eq('company_entity_id', co.id);
      var r = await q;
      if (r.error) throw r.error;
      (r.data || []).forEach(function (row) {
        var key = String(row.sku || '').trim().toLowerCase();
        if (key && !byS[key]) byS[key] = row;
      });
    }
    return byS;
  }

  function line(headerId, r, v, products, co) {
    var p = v && v.variant_sku ? products[String(v.variant_sku).trim().toLowerCase()] : null;
    var qty = Math.round(num(v ? v.suggested_order_qty : r.suggested_order_qty));
    var retail = p && p.msrp !== null && p.msrp !== undefined ? Number(p.msrp) : null;
    var out = {
      po_header_id: headerId,
      product_master_id: p ? p.id : null,
      product_type_snapshot: (p && p.product_type) || r.product_type || null,
      title_snapshot: r.product_title,
      variant_title_snapshot: v ? (v.variant_title || (p && p.variant_title) || null) : null,
      sku_snapshot: v ? v.variant_sku : null,
      upc_snapshot: (p && (p.upc || p.barcode)) || null,
      barcode_snapshot: (p && (p.barcode || p.upc)) || null,
      retail_price: retail,
      unit_cost: p && p.unit_cost !== null && p.unit_cost !== undefined ? Number(p.unit_cost) : null,
      qty: qty,
      retail_value: retail === null ? null : qty * retail
    };
    if (co && co.id) out.company_entity_id = co.id;
    return out;
  }

  /* ---------------------------------------------------------------- mount */

  function mount(opts) {
    S.db = opts.supabaseClient;
    S.pane = typeof opts.pane === 'string' ? document.querySelector(opts.pane) : opts.pane;
    if (!S.db || !S.pane) return;
    if (!S.loaded && !S.loading) loadAll();
  }

  window.SiloDemandPlan = {
    mount: mount,
    // Exported so the words on the decision cards are asserted in a node test,
    // not only in a browser.
    decisionsFor: decisionsFor,
    sizeMismatch: sizeMismatch,
    leadNoteFor: function (state) { var keep = S.rows; S.rows = state.rows; var out = leadNote(); S.rows = keep; return out; },
    // The read path itself, so a test can prove the SQL literal escaping and
    // the page-size guard against a stand-in client instead of by eye.
    _internals: {
      lit: lit,
      query: query,
      loadVariants: loadVariants,
      state: S,
      useDb: function (db) { S.db = db; S.variants = {}; }
    }
  };
})();
