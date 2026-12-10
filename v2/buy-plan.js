/* Buy plan -- the Inventory Manager's planning tab.
 *
 * WHAT IT IS. Demand planning against a PLAN, by category. It reads
 * public.buy_plan_v (migration 20261210060000) through
 * `chat_run_readonly_query` -- SECURITY INVOKER, so RLS is still the tenant
 * boundary, SELECT only, 1000 rows a page. There are ~143 categories, so one
 * read is the whole page.
 *
 * WHY IT REPLACED THE PER-TITLE TAB. Measured on production 2026-12-10 for
 * the biggest tenant: the frozen 3-month forecast for the 46 categories that
 * have one called for 300,171 units while 664,489 were on hand or on order --
 * 2.2x -- and the per-title tab was asking for $1.64M of stock, $1.44M of it
 * in categories already covered for the quarter. A page that judges each
 * title against its own reorder point can only ever say "restock what ran
 * out"; it cannot say whether the business is over- or under-bought, because
 * it never adds anything up.
 *
 * WHAT IT REFUSES TO SAY. A category with no projection, no frozen forecast
 * and no sales gets no plan and no quantity -- it says so. A category nobody
 * stocks or has ever put on a PO (the checkout's package-protection line, for
 * one) gets no open to buy at all. The source of every plan number is on its
 * row: projection, history, or the hybrid that a 90-day window over 21 days
 * of projections actually is.
 *
 * LOCATIONS are a section, not a filter over the page. Two of the three
 * numbers can be split by location -- sales and stock both carry a location
 * tag -- and the third cannot: purchase orders have no destination, so
 * filtering the whole plan by location would drop every unit in flight
 * (406,577 of them when this was measured) and make every location read
 * short. So the section asks the question location can answer, which is
 * whether the stock is standing where it sells, and says once that what is
 * on order belongs to nobody in particular. Settings carries the other half:
 * the locations whose stock does not count as coverage at all.
 *
 * MOBILE FIRST, deliberately: the list of category rows is the page, and the
 * table is what appears when there is room for it. The tab it replaced was a
 * desktop page narrowed, and that was the first thing its first user said.
 *
 * Generic by construction: no company name, no workspace key and no id
 * appears anywhere in this file; everything company-specific is data.
 */
(function () {
  'use strict';

  var S = {
    db: null,
    pane: null,
    loaded: false,
    loading: false,
    error: '',
    rows: [],
    settings: null,
    tab: 'buy',
    asOf: '',
    busy: '',
    note: null,
    noteTimer: null,
    titlesHost: null,   // where the per-title view is mounted, once
    titlesMounted: false,
    locations: [],      // one row per location tag
    locOpen: '',        // the location whose categories are showing
    locCats: {},        // location tag -> its categories, read on demand
    locBusy: '',
    locError: '',       // why the locations could not be read, if they could not
    excluded: [],       // location tags whose stock does not count as coverage
    catOpen: '',        // the category whose titles are showing
    catTitles: {},      // product type -> its titles, read on demand
    catBusy: '',
    titleOpen: '',      // the title whose sizes are showing
    titleSizes: {},     // product type + title -> its sizes, read on demand
    titleBusy: ''
  };

  /* ---------------------------------------------------------------- SQL */

  /** A SQL literal. Doubles quotes and refuses anything unusual. */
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
    // total. One read here is every category, which is well inside the page.
    if (r.data.length >= 1000) throw new Error('Too many categories to plan from');
    return r.data;
  }

  var COLUMNS = [
    'product_type', 'as_of', 'horizon_days', 'mix_window_days',
    'has_plan', 'plan_units', 'plan_source', 'projection_days', 'history_days',
    'projection_units', 'history_units', 'mix_share_pct', 'mix_source',
    'price_per_unit', 'history_basis', 'forecast_method', 'forecast_cutoff',
    'on_hand', 'on_order', 'on_order_late', 'position_units', 'on_hand_retail',
    'is_stocked', 'open_to_buy', 'cover_x', 'cover_days',
    'lead_days', 'lead_source', 'lead_basis', 'order_by_date',
    'units_window', 'units_prior', 'momentum_pct',
    'launches_in_window', 'next_launch_date', 'not_planned', 'not_planned_because'
  ].join(', ');

  var LOC_COLUMNS = [
    'location_tag', 'location_name', 'as_of', 'horizon_days', 'mix_window_days',
    'units_window', 'net_window', 'share_units_pct', 'share_net_pct',
    'stock_rows', 'on_hand', 'on_hand_retail', 'plan_units', 'gap_units',
    'cover_days', 'is_excluded', 'placement'
  ].join(', ');

  var LOC_CAT_COLUMNS = [
    'location_tag', 'product_type', 'units_window', 'net_window', 'on_hand',
    'on_hand_retail', 'plan_units', 'gap_units', 'cover_days',
    'category_units_window', 'category_on_hand', 'stock_share_pct', 'sales_share_pct'
  ].join(', ');

  var TITLE_COLUMNS = [
    'product_type', 'product_title', 'horizon_days', 'mix_window_days',
    'units_window', 'net_window', 'momentum_pct', 'last_sold_date',
    'share_pct', 'share_basis', 'price_per_unit',
    'on_hand', 'on_hand_excluded', 'on_order', 'on_order_late', 'position_units',
    'has_plan', 'plan_source', 'plan_units', 'gap_units', 'buy_units',
    'cover_x', 'cover_days',
    'category_plan_units', 'category_allocated_units', 'category_open_to_buy',
    'stance'
  ].join(', ');

  var SIZE_COLUMNS = [
    'product_title', 'variant_sku', 'variant_title', 'variant_labels',
    'window_days', 'units_window', 'share_pct', 'last_sold_date',
    'on_hand', 'on_hand_excluded', 'on_order', 'on_order_late', 'position_units',
    'plan_units', 'gap_units', 'buy_units', 'cover_days',
    'title_buy_units', 'stance'
  ].join(', ');

  /* --------------------------------------------------------------- load */

  async function loadAll() {
    S.loading = true; S.error = ''; render();
    try {
      var answers = await Promise.all([
        query('select ' + COLUMNS + ' from public.buy_plan_v order by product_type limit 900'),
        // The workspace's own numbers, read from the table rather than from
        // the view: selecting them off the view would compute the whole plan
        // again to answer a two-column question.
        query('select horizon_days, mix_window_days from public.buy_plan_settings limit 1')
      ]);
      S.rows = answers[0] || [];
      S.settings = (answers[1] && answers[1][0]) || null;
      S.asOf = S.rows.length ? String(S.rows[0].as_of || '').slice(0, 10) : '';
      S.loaded = true;
      // Deliberately after the plan, and deliberately unable to fail it: the
      // static page deploys on the same merge that applies the migration, so
      // for a few minutes the location views may not exist yet. A section
      // that cannot be read says so; it does not take the whole tab down.
      await loadLocations();
    } catch (err) {
      S.error = err.message || String(err);
    }
    S.loading = false;
    render();
  }

  async function loadLocations() {
    S.locError = '';
    try {
      var answers = await Promise.all([
        query('select excluded_location_tags from public.buy_plan_settings limit 1'),
        // ~21 locations on the biggest workspace measured, so one read.
        query('select ' + LOC_COLUMNS + ' from public.buy_plan_locations_v' +
          ' order by location_tag limit 500')
      ]);
      var row = (answers[0] && answers[0][0]) || {};
      S.excluded = Array.isArray(row.excluded_location_tags) ? row.excluded_location_tags : [];
      S.locations = answers[1] || [];
    } catch (err) {
      S.locError = err.message || String(err);
      S.locations = [];
      S.excluded = [];
    }
    S.locCats = {};
  }

  function settingsOrDefaults() {
    var s = S.settings || {};
    return {
      horizon_days: num(s.horizon_days) || 90,
      mix_window_days: num(s.mix_window_days) || 90,
      excluded: Array.isArray(S.excluded) ? S.excluded.slice() : []
    };
  }

  /* ----------------------------------------------------------- grouping */

  /** The three answers the page exists to give, in the order a buyer needs
   *  them: what to order, what is already bought, and what it cannot plan. */
  function split(rows) {
    var buy = [], over = [], quiet = [];
    rows.forEach(function (r) {
      if (r.not_planned || !r.is_stocked || !r.has_plan) { quiet.push(r); return; }
      if (num(r.open_to_buy) > 0) buy.push(r);
      else over.push(r);
    });
    buy.sort(function (a, b) { return num(b.open_to_buy) - num(a.open_to_buy); });
    // Most covered first: a category holding six quarters of stock is the one
    // worth stopping, and it is never the one at the top of a buy list.
    over.sort(function (a, b) { return num(b.cover_x) - num(a.cover_x); });
    quiet.sort(function (a, b) { return num(b.on_hand) - num(a.on_hand); });
    return { buy: buy, over: over, quiet: quiet };
  }

  function totals(rows) {
    var t = { plan: 0, position: 0, otb: 0, late: 0, due: 0, over: 0 };
    var g = split(rows);
    rows.forEach(function (r) {
      if (r.not_planned || !r.is_stocked || !r.has_plan) return;
      t.plan += num(r.plan_units);
      t.position += num(r.position_units);
      t.otb += num(r.open_to_buy);
      t.late += num(r.on_order_late);
    });
    t.due = g.buy.filter(function (r) { return dueSoon(r); }).length;
    t.over = g.over.filter(function (r) { return num(r.cover_x) >= 2; }).length;
    t.shortCats = g.buy.length;
    return t;
  }

  /** An order that has to be placed inside the review window -- a week -- is
   *  the only kind that makes today different from tomorrow. */
  function dueSoon(r) {
    if (!r.order_by_date || !S.asOf) return false;
    var a = Date.parse(S.asOf + 'T00:00:00Z');
    var b = Date.parse(String(r.order_by_date) + 'T00:00:00Z');
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return (b - a) / 86400000 <= 7;
  }

  /* ----------------------------------------------------------- locations */

  /* Where the stock is against where it sells. This is a PLACEMENT question,
   * not a buying one: nothing on order is allocated to a location, because a
   * purchase order carries no destination, so the section says so once and
   * divides that number between nobody. */

  var LOC_STUCK = ['no sales', 'stranded', 'excluded'];

  /** Worst placement first: stock standing where nothing sells, then too much
   *  of it, then the locations that are simply running their own window. */
  function locRank(r) {
    var p = String(r.placement || '');
    if (LOC_STUCK.indexOf(p) >= 0) return 3;
    if (p === 'heavy') return 2;
    if (p === 'light' || p === 'out of stock') return 1;
    return 0;
  }

  /** Units a location is holding over what its own sales need. A location
   *  that sells nothing is holding ALL of them, which is why this is not
   *  simply gap_units -- and so is one the workspace excluded, whatever it
   *  sells, because none of its stock is covering the plan any more. */
  function locStuck(r) {
    if (LOC_STUCK.indexOf(String(r.placement || '')) >= 0) return num(r.on_hand);
    return Math.max(num(r.gap_units), 0);
  }

  function sortLocations(rows) {
    return rows.slice().sort(function (a, b) {
      return (locRank(b) - locRank(a)) || (locStuck(b) - locStuck(a)) ||
        (num(b.on_hand) - num(a.on_hand));
    });
  }

  function locTotals(rows) {
    var t = { stuck: 0, stuckAt: 0, onHand: 0 };
    rows.forEach(function (r) {
      t.onHand += num(r.on_hand);
      if (LOC_STUCK.indexOf(String(r.placement || '')) >= 0 && num(r.on_hand) > 0) {
        t.stuck += num(r.on_hand); t.stuckAt += 1;
      }
    });
    return t;
  }

  /** The sentence under a location name, in the numbers it was read from. */
  function locLine(r) {
    var bits = [];
    var sold = fmt(r.units_window) + ' sold in ' + num(r.mix_window_days) + 'd';
    if (String(r.placement) === 'no sales' || String(r.placement) === 'nothing here') {
      bits.push('nothing sold here in ' + num(r.mix_window_days) + ' days');
    } else {
      bits.push(sold);
      if (r.cover_days !== null && r.cover_days !== undefined) {
        bits.push(fmt(r.cover_days) + ' days of cover');
      }
    }
    if (r.gap_units !== null && r.gap_units !== undefined && num(r.gap_units) !== 0) {
      bits.push(num(r.gap_units) > 0
        ? fmt(r.gap_units) + ' more than its window needs'
        : fmt(Math.abs(num(r.gap_units))) + ' short of its own window');
    }
    if (r.share_units_pct !== null && r.share_units_pct !== undefined) {
      bits.push(pct(r.share_units_pct) + '% of demand');
    }
    return bits.filter(Boolean).join(' \u00b7 ');
  }

  function placementPill(r) {
    var p = String(r.placement || '');
    var kind = LOC_STUCK.indexOf(p) >= 0 ? 'warn'
      : p === 'heavy' ? 'warn' : p === 'balanced' ? 'proj' : 'hist';
    return pill(p || 'unread', kind);
  }

  async function openLocation(tag) {
    S.locOpen = tag;
    if (S.locCats[tag]) { render(); return; }
    S.locBusy = tag; render();
    try {
      S.locCats[tag] = await query('select ' + LOC_CAT_COLUMNS +
        ' from public.buy_plan_location_categories_v where location_tag = ' + lit(tag) +
        ' order by product_type limit 900');
    } catch (err) {
      S.locCats[tag] = null;
      note('Could not read that location: ' + (err.message || err), 'neg');
    }
    S.locBusy = ''; render();
  }

  /** Inside one location: what it holds against what it sells, most
   *  overstocked first. A category it has never sold is holding all of it. */
  function sortLocCats(rows) {
    return rows.slice().sort(function (a, b) {
      var la = a.gap_units === null || a.gap_units === undefined ? num(a.on_hand) : num(a.gap_units);
      var lb = b.gap_units === null || b.gap_units === undefined ? num(b.on_hand) : num(b.gap_units);
      return lb - la;
    });
  }

  function locBody() {
    if (S.locError) {
      return '<div class="bp-empty bp-empty--bad">Could not read the locations: ' +
        esc(S.locError) + '</div>';
    }
    var rows = sortLocations(S.locations);
    if (!rows.length) return '<div class="bp-empty">No location has stock or sales in this window.</div>';
    if (S.locOpen) return locDrill(S.locOpen);
    var t = locTotals(rows);
    var onOrder = S.rows.reduce(function (sum, r) { return sum + num(r.on_order); }, 0);
    return '<div class="bp-late bcn-mono">' + fmt(onOrder) +
      ' units on order are company-wide. Purchase orders carry no destination, so none of it is counted at a location.</div>' +
      (t.stuck
        ? '<div class="bcn-kpi-band bp-kpis bp-kpis--sub">' +
          kpi('Standing still', fmt(t.stuck), t.stuckAt + ' location' + (t.stuckAt === 1 ? '' : 's'), 'warn') +
          kpi('Locations', fmt(rows.length), fmt(t.onHand) + ' units held') +
          '</div>'
        : '') +
      locList(rows) + locTable(rows);
  }

  function locList(rows) {
    var html = '<div class="bp-list">';
    rows.forEach(function (r) {
      html += '<button type="button" class="bp-item bp-item--press" data-bploc="' + esc(r.location_tag) + '">' +
        '<div class="bp-item-h"><b>' + esc(r.location_name || r.location_tag) + '</b>' +
        '<span class="bp-item-n bcn-mono">' + fmt(r.on_hand) + '</span></div>' +
        '<div class="bp-item-w bcn-mono">' + esc(locLine(r)) + '</div>' +
        '<div class="bp-item-p">' + placementPill(r) + '</div>' +
        '</button>';
    });
    return html + '</div>';
  }

  function locTable(rows) {
    var html = '<div class="bcn-card bp-card bp-card--table"><div class="bcn-matrix-scroll">' +
      '<table class="bcn-table bp-table"><thead><tr>' +
      '<th>Location</th><th class="bp-r">On hand</th><th class="bp-r">Sold</th>' +
      '<th class="bp-r">Share</th><th class="bp-r">Cover</th>' +
      '<th class="bp-r">Long / short</th><th></th></tr></thead><tbody>';
    rows.forEach(function (r) {
      html += '<tr class="bp-row bp-row--press" data-bplocrow="' + esc(r.location_tag) + '">' +
        // A real button, not a clickable row: at this width the list of
        // buttons is hidden, so a row with a click handler and nothing else
        // leaves a keyboard-only buyer with no way into the drill-down.
        '<td><button type="button" class="bp-rowbtn" data-bploc="' + esc(r.location_tag) + '">' +
          esc(r.location_name || r.location_tag) + '</button>' +
          (r.location_name ? ' <span class="bp-pill bp-pill--hist">' + esc(r.location_tag) + '</span>' : '') + '</td>' +
        '<td class="bp-r">' + fmt(r.on_hand) + '</td>' +
        '<td class="bp-r">' + fmt(r.units_window) + '</td>' +
        '<td class="bp-r">' + (r.share_units_pct === null || r.share_units_pct === undefined
          ? '—' : pct(r.share_units_pct) + '%') + '</td>' +
        '<td class="bp-r">' + (r.cover_days === null || r.cover_days === undefined
          ? '—' : fmt(r.cover_days) + 'd') + '</td>' +
        '<td class="bp-r">' + (r.gap_units === null || r.gap_units === undefined
          ? '—' : (num(r.gap_units) > 0 ? '+' : '') + fmt(r.gap_units)) + '</td>' +
        '<td class="bp-r">' + placementPill(r) + '</td>' +
        '</tr>';
    });
    return html + '</tbody></table></div></div>';
  }

  function locDrill(tag) {
    var head = S.locations.filter(function (r) { return r.location_tag === tag; })[0] || {};
    var cats = S.locCats[tag];
    var html = '<div class="bp-drill-head">' +
      '<button type="button" class="bcn-btn bcn-btn--ghost bcn-btn--mono" data-bpback="1">BACK</button>' +
      '<b>' + esc(head.location_name || tag) + '</b>' + placementPill(head) + '</div>';
    if (S.locBusy === tag) return html + '<div class="bp-empty">Reading that location…</div>';
    if (!cats) return html + '<div class="bp-empty bp-empty--bad">That location could not be read.</div>';
    if (!cats.length) return html + '<div class="bp-empty">Nothing is stocked or sold here.</div>';
    var rows = sortLocCats(cats);
    var list = '<div class="bp-list">';
    rows.forEach(function (r) {
      var long = r.gap_units === null || r.gap_units === undefined ? num(r.on_hand) : num(r.gap_units);
      var bits = [fmt(r.on_hand) + ' on hand \u00b7 ' + fmt(r.units_window) + ' sold'];
      if (r.cover_days !== null && r.cover_days !== undefined) bits.push(fmt(r.cover_days) + 'd cover');
      if (r.stock_share_pct !== null && r.stock_share_pct !== undefined) {
        // Whose share of what: this is the location's share of the CATEGORY,
        // not the category's share of what the location holds. "95.7% of the
        // stock here" read as the second one, which is a different number.
        bits.push(pct(r.stock_share_pct) + '% of this category\u2019s stock is here, ' +
          pct(r.sales_share_pct) + '% of its sales');
      }
      list += '<div class="bp-item">' +
        '<div class="bp-item-h"><b>' + esc(r.product_type) + '</b>' +
        '<span class="bp-item-n bcn-mono">' + (long > 0 ? '+' : '') + fmt(long) + '</span></div>' +
        '<div class="bp-item-w bcn-mono">' + esc(bits.join(' \u00b7 ')) + '</div>' +
        '</div>';
    });
    list += '</div>';
    var table = '<div class="bcn-card bp-card bp-card--table"><div class="bcn-matrix-scroll">' +
      '<table class="bcn-table bp-table"><thead><tr>' +
      '<th>Category</th><th class="bp-r">On hand</th><th class="bp-r">Sold</th>' +
      '<th class="bp-r">Cover</th><th class="bp-r">Long / short</th>' +
      '<th class="bp-r">Share of category stock</th>' +
      '<th class="bp-r">Share of category sales</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      var long = r.gap_units === null || r.gap_units === undefined ? num(r.on_hand) : num(r.gap_units);
      table += '<tr class="bp-row">' +
        '<td>' + esc(r.product_type) + '</td>' +
        '<td class="bp-r">' + fmt(r.on_hand) + '</td>' +
        '<td class="bp-r">' + fmt(r.units_window) + '</td>' +
        '<td class="bp-r">' + (r.cover_days === null || r.cover_days === undefined
          ? '—' : fmt(r.cover_days) + 'd') + '</td>' +
        '<td class="bp-r"><b>' + (long > 0 ? '+' : '') + fmt(long) + '</b></td>' +
        '<td class="bp-r">' + (r.stock_share_pct === null || r.stock_share_pct === undefined
          ? '—' : pct(r.stock_share_pct) + '%') + '</td>' +
        '<td class="bp-r">' + (r.sales_share_pct === null || r.sales_share_pct === undefined
          ? '—' : pct(r.sales_share_pct) + '%') + '</td>' +
        '</tr>';
    });
    table += '</tbody></table></div></div>';
    return html + list + table;
  }


  /* ---------------------------------------------------------- drill-down */

  /* A category opens into its titles and a title into its sizes. The number
   * to ORDER at either level is buy_units -- the category's own open to buy
   * divided by share. gap_units is signed and is a mix reading: summing the
   * shortfalls is what the rejected per-title page did, and on production
   * those add up to 119,269 units against a 4,736-unit open to buy. */

  var DRILL_STUCK = ['stranded', 'heavy', 'no sales'];

  function stanceKind(stance) {
    var p = String(stance || '');
    if (p === 'stranded' || p === 'heavy' || p === 'no sales') return 'warn';
    if (p === 'balanced') return 'proj';
    return 'hist';
  }

  function stancePill(r) {
    return pill(String(r.stance || 'unread'), stanceKind(r.stance));
  }

  /** Most worth a buyer's attention first: what there is to order, then what
   *  is standing still, then size. */
  function drillRank(r) {
    if (num(r.buy_units) > 0) return 3;
    if (DRILL_STUCK.indexOf(String(r.stance || '')) >= 0) return 2;
    if (String(r.stance) === 'light') return 1;
    return 0;
  }

  function sortDrill(rows) {
    return rows.slice().sort(function (a, b) {
      return (drillRank(b) - drillRank(a)) ||
        (num(b.buy_units) - num(a.buy_units)) ||
        (Math.abs(num(b.gap_units)) - Math.abs(num(a.gap_units))) ||
        (num(b.on_hand) - num(a.on_hand));
    });
  }

  /** The sentence under a title or size, in the numbers it was read from. */
  function drillLine(r, windowDays) {
    var bits = [];
    if (num(r.units_window) <= 0) {
      bits.push('nothing sold in ' + num(windowDays) + ' days');
    } else {
      bits.push(fmt(r.units_window) + ' sold in ' + num(windowDays) + 'd');
      if (r.share_pct !== null && r.share_pct !== undefined) {
        bits.push(pct(r.share_pct) + '% of the mix');
      }
    }
    if (r.plan_units !== null && r.plan_units !== undefined) {
      bits.push('plan ' + fmt(r.plan_units) + ' \u00b7 have ' + fmt(r.position_units));
    }
    if (r.gap_units !== null && r.gap_units !== undefined && num(r.gap_units) !== 0) {
      bits.push(num(r.gap_units) > 0
        ? fmt(r.gap_units) + ' under its share'
        : fmt(Math.abs(num(r.gap_units))) + ' over it');
    }
    if (num(r.on_hand_excluded) > 0) {
      bits.push(fmt(r.on_hand_excluded) + ' not counted');
    }
    return bits.filter(Boolean).join(' \u00b7 ');
  }

  async function openCategory(type) {
    S.catOpen = type;
    S.titleOpen = '';
    if (S.catTitles[type]) { render(); return; }
    S.catBusy = type; render();
    try {
      S.catTitles[type] = await query('select ' + TITLE_COLUMNS +
        ' from public.buy_plan_titles_v where product_type = ' + lit(type) +
        ' order by product_title limit 900');
    } catch (err) {
      S.catTitles[type] = null;
      note('Could not read that category: ' + (err.message || err), 'neg');
    }
    S.catBusy = ''; render();
  }

  function sizeKey(type, title) { return type + '\u0000' + title; }

  async function openTitle(title) {
    var type = S.catOpen;
    var key = sizeKey(type, title);
    S.titleOpen = title;
    if (S.titleSizes[key]) { render(); return; }
    S.titleBusy = title; render();
    try {
      S.titleSizes[key] = await query('select ' + SIZE_COLUMNS +
        ' from public.buy_plan_sizes_v where product_type = ' + lit(type) +
        ' and product_title = ' + lit(title) + ' order by variant_sku limit 900');
    } catch (err) {
      S.titleSizes[key] = null;
      note('Could not read that title: ' + (err.message || err), 'neg');
    }
    S.titleBusy = ''; render();
  }

  /** The head of a drill: where you are, and the way back out. */
  function drillHead(label, extra, pillHtml) {
    return '<div class="bp-drill-head">' +
      '<button type="button" class="bcn-btn bcn-btn--ghost bcn-btn--mono" data-bpback="1">BACK</button>' +
      '<b>' + esc(label) + '</b>' + (pillHtml || '') +
      (extra ? '<span class="bp-drill-sub bcn-mono">' + esc(extra) + '</span>' : '') +
      '</div>';
  }

  function catDrill(type) {
    var head = S.rows.filter(function (r) { return r.product_type === type; })[0] || {};
    var titles = S.catTitles[type];
    var sub = fmt(head.plan_units) + ' planned \u00b7 ' + fmt(head.position_units) + ' held';
    var html = drillHead(type, sub, sourcePill(head));
    if (S.catBusy === type) return html + '<div class="bp-empty">Reading that category…</div>';
    if (!titles) return html + '<div class="bp-empty bp-empty--bad">That category could not be read.</div>';
    if (!titles.length) return html + '<div class="bp-empty">Nothing is stocked or sold in this category.</div>';
    // The title's own head REPLACES this one rather than sitting under it:
    // two heads mean two BACK buttons, and the first one in the document --
    // the one a selector and a keyboard both reach first -- would be the
    // category's, jumping a buyer out of the title they just opened.
    if (S.titleOpen) return sizeDrill(type, S.titleOpen);
    var rows = sortDrill(titles);
    var otb = num(head.open_to_buy);
    var left = num(head.plan_units) - num(rows[0].category_allocated_units);
    return html +
      // The one number on this screen that is an order, and what it was
      // divided out of. A covered category says so instead of listing
      // quantities nobody should order.
      '<div class="bp-late bcn-mono">' + (otb > 0
        ? fmt(otb) + ' to order in this category, split by each title\u2019s share of its sales.'
        : 'Nothing to order here: the category is covered. The readings below are mix, not quantities.') +
      (Math.abs(left) >= 1
        ? ' ' + fmt(Math.abs(left)) + ' units of the plan sit on no title that sold in this window.'
        : '') + '</div>' +
      drillList(rows, num(rows[0].mix_window_days), 'bptitle', function (r) { return r.product_title; }) +
      titleTable(rows);
  }

  function sizeDrill(type, title) {
    var titles = S.catTitles[type] || [];
    var head = titles.filter(function (r) { return r.product_title === title; })[0] || {};
    var sizes = S.titleSizes[sizeKey(type, title)];
    var html = '<div class="bp-drill-head">' +
      '<button type="button" class="bcn-btn bcn-btn--ghost bcn-btn--mono" data-bpback="1">BACK</button>' +
      '<b>' + esc(title) + '</b>' + stancePill(head) +
      '<span class="bp-drill-sub bcn-mono">' + esc(type + ' \u00b7 ' +
        fmt(head.plan_units) + ' planned \u00b7 ' +
        fmt(head.position_units) + ' held' +
        (num(head.buy_units) > 0 ? ' \u00b7 ' + fmt(head.buy_units) + ' to order' : '')) + '</span>' +
      '</div>';
    if (S.titleBusy === title) return html + '<div class="bp-empty">Reading that title…</div>';
    if (!sizes) return html + '<div class="bp-empty bp-empty--bad">That title could not be read.</div>';
    if (!sizes.length) {
      return html + '<div class="bp-empty">No size of this title is stocked or on order.</div>';
    }
    var rows = sortDrill(sizes);
    var w = num(rows[0].window_days);
    return html +
      '<div class="bp-late bcn-mono">Sizes are weighted by units over ' + fmt(w) +
      ' days, the nearest window the stock series keeps per SKU.</div>' +
      drillList(rows, w, 'bpsize', function (r) {
        return (r.variant_title || r.variant_sku) +
          (num(r.variant_labels) > 1 ? ' (' + num(r.variant_labels) + ' labels)' : '');
      }) +
      sizeTable(rows);
  }

  /* The phone's view of either level: one row, one sentence. */
  function drillList(rows, windowDays, kind, label) {
    var html = '<div class="bp-list">';
    rows.forEach(function (r) {
      var openable = kind === 'bptitle';
      var lead = num(r.buy_units) > 0 ? fmt(r.buy_units) : '—';
      html += (openable
        ? '<button type="button" class="bp-item bp-item--press" data-bptitle="' + esc(r.product_title) + '">'
        : '<div class="bp-item">') +
        '<div class="bp-item-h"><b>' + esc(label(r)) + '</b>' +
        '<span class="bp-item-n bcn-mono">' + esc(lead) + '</span></div>' +
        '<div class="bp-item-w bcn-mono">' + esc(drillLine(r, windowDays)) + '</div>' +
        '<div class="bp-item-p">' + stancePill(r) + '</div>' +
        (openable ? '</button>' : '</div>');
    });
    return html + '</div>';
  }

  function titleTable(rows) {
    var html = '<div class="bcn-card bp-card bp-card--table"><div class="bcn-matrix-scroll">' +
      '<table class="bcn-table bp-table"><thead><tr>' +
      '<th>Title</th><th class="bp-r">Sold</th><th class="bp-r">Share</th>' +
      '<th class="bp-r">Plan</th><th class="bp-r">On hand</th><th class="bp-r">On order</th>' +
      '<th class="bp-r">Cover</th><th class="bp-r">Over / under</th>' +
      '<th class="bp-r">To order</th><th></th></tr></thead><tbody>';
    rows.forEach(function (r) {
      html += '<tr class="bp-row bp-row--press" data-bptitlerow="' + esc(r.product_title) + '">' +
        // A real button, not a clickable row: the list of buttons is hidden at
        // this width, so a row with only a click handler leaves a
        // keyboard-only buyer with no way into the sizes.
        '<td><button type="button" class="bp-rowbtn" data-bptitle="' + esc(r.product_title) + '">' +
          esc(r.product_title) + '</button></td>' +
        '<td class="bp-r">' + fmt(r.units_window) + '</td>' +
        '<td class="bp-r">' + (r.share_pct === null || r.share_pct === undefined
          ? '—' : pct(r.share_pct) + '%') + '</td>' +
        '<td class="bp-r">' + (r.plan_units === null || r.plan_units === undefined
          ? '—' : fmt(r.plan_units)) + '</td>' +
        '<td class="bp-r">' + fmt(r.on_hand) + '</td>' +
        '<td class="bp-r">' + fmt(r.on_order) +
          (num(r.on_order_late) ? ' <span class="bp-late-n">' + fmt(r.on_order_late) + ' late</span>' : '') + '</td>' +
        '<td class="bp-r">' + (r.cover_days === null || r.cover_days === undefined
          ? '—' : fmt(r.cover_days) + 'd') + '</td>' +
        '<td class="bp-r">' + gapCell(r) + '</td>' +
        '<td class="bp-r">' + (num(r.buy_units) > 0 ? '<b>' + fmt(r.buy_units) + '</b>' : '—') + '</td>' +
        '<td class="bp-r">' + stancePill(r) + '</td>' +
        '</tr>';
    });
    return html + '</tbody></table></div></div>';
  }

  function sizeTable(rows) {
    var html = '<div class="bcn-card bp-card bp-card--table"><div class="bcn-matrix-scroll">' +
      '<table class="bcn-table bp-table"><thead><tr>' +
      '<th>Size</th><th>SKU</th><th class="bp-r">Sold</th><th class="bp-r">Share</th>' +
      '<th class="bp-r">Plan</th><th class="bp-r">On hand</th><th class="bp-r">On order</th>' +
      '<th class="bp-r">Cover</th><th class="bp-r">Over / under</th>' +
      '<th class="bp-r">To order</th><th></th></tr></thead><tbody>';
    rows.forEach(function (r) {
      html += '<tr class="bp-row">' +
        '<td>' + esc(r.variant_title || '—') +
          (num(r.variant_labels) > 1
            ? ' <span class="bp-pill bp-pill--hist">' + num(r.variant_labels) + ' labels</span>'
            : '') + '</td>' +
        '<td class="bcn-mono">' + esc(r.variant_sku) + '</td>' +
        '<td class="bp-r">' + fmt(r.units_window) + '</td>' +
        '<td class="bp-r">' + (r.share_pct === null || r.share_pct === undefined
          ? '—' : pct(r.share_pct) + '%') + '</td>' +
        '<td class="bp-r">' + (r.plan_units === null || r.plan_units === undefined
          ? '—' : fmt(r.plan_units)) + '</td>' +
        '<td class="bp-r">' + fmt(r.on_hand) + '</td>' +
        '<td class="bp-r">' + fmt(r.on_order) +
          (num(r.on_order_late) ? ' <span class="bp-late-n">' + fmt(r.on_order_late) + ' late</span>' : '') + '</td>' +
        '<td class="bp-r">' + (r.cover_days === null || r.cover_days === undefined
          ? '—' : fmt(r.cover_days) + 'd') + '</td>' +
        '<td class="bp-r">' + gapCell(r) + '</td>' +
        '<td class="bp-r">' + (num(r.buy_units) > 0 ? '<b>' + fmt(r.buy_units) + '</b>' : '—') + '</td>' +
        '<td class="bp-r">' + stancePill(r) + '</td>' +
        '</tr>';
    });
    return html + '</tbody></table></div></div>';
  }

  /** Signed, and never rendered as a quantity to order: a minus sign is the
   *  difference between "hold off" and "buy this". */
  function gapCell(r) {
    if (r.gap_units === null || r.gap_units === undefined) return '—';
    var g = num(r.gap_units);
    if (g === 0) return '0';
    return '<span class="' + (g > 0 ? 'bp-neg' : 'bp-warn') + '">' +
      (g > 0 ? '+' : '') + fmt(g) + '</span>';
  }

  /* ------------------------------------------------------------- render */

  function render() {
    if (!S.pane) return;
    if (S.loading && !S.loaded) {
      S.pane.innerHTML = '<div class="bp-empty">Working out the plan…</div>';
      return;
    }
    if (S.error) {
      S.pane.innerHTML = '<div class="bp-empty bp-empty--bad">Could not read the buy plan: ' +
        esc(S.error) + '</div>';
      return;
    }

    var g = split(S.rows);
    var t = totals(S.rows);
    var cfg = settingsOrDefaults();
    var html = '';

    html += '<div class="bp-status-wrap">' +
      (S.note ? '<div class="bcn-status bcn-status--' + esc(S.note.tone) + '" id="bpStatus">' +
        esc(S.note.text) + '</div>' : '<div class="bcn-status" id="bpStatus" hidden></div>') +
      '</div>';

    html += '<div class="bcn-kpi-band bp-kpis">' +
      kpi('Plan, next ' + cfg.horizon_days + ' days', fmt(t.plan),
        t.shortCats + ' of ' + (g.buy.length + g.over.length) + ' categories short') +
      kpi('On hand and on order', fmt(t.position),
        t.plan ? (Math.round(100 * t.position / t.plan) / 100) + '× the plan' : 'no plan yet',
        t.position > t.plan ? 'warn' : '') +
      kpi('Open to buy', fmt(t.otb),
        t.due ? t.due + ' to order this week' : 'nothing due this week',
        t.otb ? 'neg' : 'pos') +
      '</div>';

    html += '<div class="bcn-tabs bp-tabs">' +
      tab('buy', 'Open to buy', g.buy.length) +
      tab('over', 'Covered', g.over.length) +
      tab('quiet', 'No plan', g.quiet.length) +
      tab('locations', 'Locations', S.locations.length) +
      tab('titles', 'Titles', null) +
      tab('settings', 'Settings', null) +
      '</div>';

    html += '<div class="bp-body">' + body(g, t) + '</div>';
    S.pane.innerHTML = html;
    mountTitles();
    bind();
  }

  function body(g, t) {
    if (S.tab === 'settings') return settingsBody();
    if (S.tab === 'locations') return locBody();
    if (S.tab === 'titles') return '<div id="bpTitles"></div>';
    if (S.catOpen) return catDrill(S.catOpen);
    var rows = S.tab === 'over' ? g.over : S.tab === 'quiet' ? g.quiet : g.buy;
    if (!rows.length) {
      return '<div class="bp-empty">' + esc(
        S.tab === 'buy' ? 'Nothing to order against the plan today.'
          : S.tab === 'over' ? 'No category is covered yet.'
            : 'Every category has a plan behind it.') + '</div>';
    }
    return (S.tab === 'buy' && t.late
      ? '<div class="bp-late bcn-mono">' + fmt(t.late) +
        ' units on order are past their ETA. They still count as cover here — chase them before ordering again.</div>'
      : '') +
      catList(rows, S.tab) + catTable(rows, S.tab);
  }

  /* The phone's view, and the first one written: one row is one sentence. */
  function catList(rows, tab) {
    var html = '<div class="bp-list">';
    rows.forEach(function (r) {
      html += '<button type="button" class="bp-item bp-item--press" data-bpcat="' +
        esc(r.product_type) + '">' +
        '<div class="bp-item-h"><b>' + esc(r.product_type) + '</b>' +
        (tab === 'buy'
          ? '<span class="bp-item-n bcn-mono">' + fmt(r.open_to_buy) + '</span>'
          : '<span class="bp-item-n bcn-mono">' + coverText(r) + '</span>') +
        '</div>' +
        '<div class="bp-item-w bcn-mono">' + esc(reasonLine(r, tab)) + '</div>' +
        '<div class="bp-item-p">' + sourcePill(r) + leadPill(r) + launchPill(r) + '</div>' +
        '</button>';
    });
    return html + '</div>';
  }

  /** The sentence under a category name: why it is in this section, in the
   *  numbers it was decided from. */
  function reasonLine(r, tab) {
    var bits = [];
    if (tab === 'buy') {
      bits.push(coverText(r) + ' covered');
      bits.push('plan ' + fmt(r.plan_units) + ' · have ' + fmt(r.position_units));
      if (r.order_by_date) bits.push('order by ' + orderByText(r));
    } else if (tab === 'over') {
      bits.push('plan ' + fmt(r.plan_units) + ' · have ' + fmt(r.position_units));
      if (r.cover_days) bits.push(fmt(r.cover_days) + ' days of cover');
      if (num(r.on_order_late)) bits.push(fmt(r.on_order_late) + ' past ETA');
    } else {
      bits.push(whyQuiet(r));
      if (num(r.on_hand)) bits.push(fmt(r.on_hand) + ' on hand');
    }
    if (r.momentum_pct !== null && r.momentum_pct !== undefined) {
      bits.push((num(r.momentum_pct) >= 0 ? '+' : '') + fmt(r.momentum_pct) + '% on last period');
    }
    return bits.filter(Boolean).join(' · ');
  }

  function whyQuiet(r) {
    if (r.not_planned) return r.not_planned_because || 'taken out of planning';
    if (!r.is_stocked) return 'nothing stocked and never on a purchase order';
    return 'no projection, no frozen forecast and no sales in the window';
  }

  function coverText(r) {
    if (r.cover_x === null || r.cover_x === undefined) return '—';
    return (Math.round(num(r.cover_x) * 100) / 100) + '×';
  }

  function orderByText(r) {
    if (!r.order_by_date) return 'no date';
    if (S.asOf && String(r.order_by_date) === String(S.asOf)) return 'today';
    return String(r.order_by_date);
  }

  /* The desktop view of the same rows. */
  function catTable(rows, tab) {
    var html = '<div class="bcn-card bp-card bp-card--table"><div class="bcn-matrix-scroll">' +
      '<table class="bcn-table bp-table"><thead><tr>' +
      '<th>Category</th><th class="bp-r">Plan</th><th class="bp-r">On hand</th>' +
      '<th class="bp-r">On order</th><th class="bp-r">Cover</th>' +
      '<th class="bp-r">' + (tab === 'buy' ? 'Open to buy' : 'Days') + '</th>' +
      '<th class="bp-r">Order by</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      html += '<tr class="bp-row bp-row--press' + (tab === 'buy' && dueSoon(r) ? ' bp-row--due' : '') +
        '" data-bpcatrow="' + esc(r.product_type) + '">' +
        '<td><button type="button" class="bp-rowbtn" data-bpcat="' + esc(r.product_type) + '">' +
          esc(r.product_type) + '</button>' +
          sourcePill(r) + leadPill(r) + launchPill(r) + '</td>' +
        '<td class="bp-r">' + (r.plan_units === null || r.plan_units === undefined ? '—' : fmt(r.plan_units)) + '</td>' +
        '<td class="bp-r">' + fmt(r.on_hand) + '</td>' +
        '<td class="bp-r">' + fmt(r.on_order) +
          (num(r.on_order_late) ? ' <span class="bp-late-n">' + fmt(r.on_order_late) + ' late</span>' : '') + '</td>' +
        '<td class="bp-r">' + coverText(r) + '</td>' +
        '<td class="bp-r">' + (tab === 'buy'
          ? '<b>' + fmt(r.open_to_buy) + '</b>'
          : (r.cover_days === null || r.cover_days === undefined ? '—' : fmt(r.cover_days) + 'd')) + '</td>' +
        '<td class="bp-r">' + esc(tab === 'buy' ? orderByText(r) : '—') + '</td>' +
        '</tr>';
    });
    return html + '</tbody></table></div></div>';
  }

  /** Where this row's plan came from, in the words of the thing it read. */
  function sourcePill(r) {
    var src = String(r.plan_source || '');
    if (src === 'hybrid') {
      return pill(num(r.projection_days) + 'd projection + ' + num(r.history_days) + 'd ' +
        (r.history_basis === 'frozen forecast' ? 'forecast' : 'run rate'), 'hyb');
    }
    if (src === 'projection') return pill('projection', 'proj');
    if (src === 'history') {
      return pill(r.history_basis === 'frozen forecast'
        ? 'forecast ' + (r.forecast_method ? String(r.forecast_method).replace(/_v1$/, '') : '')
        : 'run rate', 'hist');
    }
    if (src === 'not stocked') return pill('not stocked', 'hist');
    if (src === 'not planned') return pill('not planned', 'hist');
    return pill('no plan', 'hist');
  }

  function leadPill(r) {
    if (!r.lead_days) return '';
    return pill(num(r.lead_days) + 'd lead · ' + (r.lead_basis === 'received' ? 'measured' : 'planned'), 'hist');
  }

  function launchPill(r) {
    if (!num(r.launches_in_window)) return '';
    return pill(num(r.launches_in_window) + ' launch' + (num(r.launches_in_window) === 1 ? '' : 'es') +
      ' not in the forecast', 'warn');
  }

  function pill(text, kind) {
    return ' <span class="bp-pill bp-pill--' + esc(kind) + '">' + esc(text) + '</span>';
  }

  function kpi(label, value, sub, tone) {
    return '<div class="bcn-kpi"><div class="bcn-kpi-label">' + esc(label) + '</div>' +
      '<div class="bcn-kpi-value bcn-mono' + (tone ? ' bp-' + tone : '') + '">' + esc(value) + '</div>' +
      '<div class="bp-kpi-sub bcn-mono">' + esc(sub) + '</div></div>';
  }

  function tab(key, label, count) {
    return '<button type="button" class="bcn-tab bp-tab' + (S.tab === key ? ' bcn-tab--active' : '') +
      '" data-bptab="' + key + '">' + esc(label) +
      (count === null || count === undefined ? '' : ' <span class="bcn-mono bp-tab-n">' + fmt(count) + '</span>') +
      '</button>';
  }

  /* ----------------------------------------------------------- settings */

  function settingsBody() {
    var cfg = settingsOrDefaults();
    var rows = S.rows.filter(function (r) { return r.has_plan; });
    var proj = rows.length ? num(rows[0].projection_days) : 0;
    var hist = rows.length ? num(rows[0].history_days) : 0;
    var frozen = rows.filter(function (r) { return r.history_basis === 'frozen forecast'; }).length;

    return '<div class="bcn-card bp-card"><div class="bcn-card-body bp-settings">' +
      field('Plan window (days)', 'horizon_days', cfg.horizon_days) +
      field('Sales mix window (days)', 'mix_window_days', cfg.mix_window_days) +
      excludeField(cfg) +
      '<div class="bp-save"><button type="button" class="bcn-btn bcn-btn--primary bcn-btn--mono"' +
      ' data-savesettings="1"' + (S.busy === 'settings' ? ' disabled' : '') + '>SAVE</button></div>' +
      '</div></div>' +
      '<div class="bcn-card bp-card"><div class="bcn-card-body bp-where bcn-mono">' +
      esc('This window is ' + proj + ' days of your projections and ' + hist +
        ' days of history. ' + frozen + ' of ' + rows.length +
        ' planned categories have a frozen forecast behind them; the rest use their own run rate.') +
      '</div></div>';
  }

  /** Which locations' stock does not count as coverage. Stock only: their
   *  sales still count as demand, which the label says, because a setting
   *  that quietly does two things is the one nobody can reason about. */
  function excludeField(cfg) {
    if (!S.locations.length) return '';
    var html = '<div class="bcn-field bp-field bp-field--wide">' +
      '<span>Stock not counted as coverage</span><div class="bp-checks">';
    sortLocations(S.locations).forEach(function (r) {
      var on = cfg.excluded.indexOf(r.location_tag) >= 0;
      html += '<label class="bp-check"><input type="checkbox" data-bpexclude="' + esc(r.location_tag) + '"' +
        (on ? ' checked' : '') + ' /><span class="bcn-mono">' +
        esc(r.location_name || r.location_tag) + '</span>' +
        '<span class="bp-check-n bcn-mono">' + fmt(r.on_hand) + '</span></label>';
    });
    return html + '</div></div>';
  }

  function field(label, key, value) {
    return '<label class="bcn-field bp-field"><span>' + esc(label) + '</span>' +
      '<input type="number" min="14" max="365" value="' + esc(value) + '" data-setting="' + esc(key) + '" /></label>';
  }

  async function saveSettings() {
    var pane = S.pane;
    var row = {};
    pane.querySelectorAll('[data-setting]').forEach(function (el) {
      row[el.getAttribute('data-setting')] = Number(el.value);
    });
    var excluded = [];
    pane.querySelectorAll('[data-bpexclude]').forEach(function (el) {
      if (el.checked) excluded.push(el.getAttribute('data-bpexclude'));
    });
    // Written whenever the panel is on screen, so clearing every box is a
    // save of "count everything" rather than a no-op.
    if (pane.querySelector('[data-bpexclude]')) row.excluded_location_tags = excluded;
    S.busy = 'settings'; render();
    try {
      var co = await (window.__SILO_CONFIG__ && window.__SILO_CONFIG__.ensureActiveCompany
        ? window.__SILO_CONFIG__.ensureActiveCompany(S.db) : null);
      if (co && co.id) row.company_entity_id = co.id;
      var r = await S.db.from('buy_plan_settings').upsert(row, { onConflict: 'company_entity_id' });
      if (r.error) throw r.error;
      S.busy = '';
      note('Saved. The plan is recalculated from these numbers.', 'pos');
      await loadAll();
    } catch (err) {
      S.busy = ''; render();
      note('Could not save: ' + (err.message || err), 'neg');
    }
  }

  /* ------------------------------------------------------------- titles */

  /** The per-title view, kept whole, as the section under the categories.
   *  It is mounted once and its own module owns everything inside it. */
  function mountTitles() {
    if (S.tab !== 'titles') return;
    var host = S.pane.querySelector('#bpTitles');
    if (!host) return;
    if (S.titlesHost && S.titlesMounted) { host.appendChild(S.titlesHost); return; }
    S.titlesHost = document.createElement('div');
    host.appendChild(S.titlesHost);
    if (window.SiloDemandPlan && window.SiloDemandPlan.mount) {
      window.SiloDemandPlan.mount({ pane: S.titlesHost, supabaseClient: S.db });
      S.titlesMounted = true;
    } else {
      S.titlesHost.innerHTML = '<div class="bp-empty">The per-title view is not loaded.</div>';
    }
  }

  /* --------------------------------------------------------------- bind */

  function bind() {
    var pane = S.pane;
    // data-bptab, not data-tab: the per-title module mounted in the Titles
    // section has its own strip of data-tab buttons inside this same pane.
    pane.querySelectorAll('[data-bptab]').forEach(function (b) {
      b.addEventListener('click', function () {
        S.tab = b.getAttribute('data-bptab');
        S.locOpen = '';
        S.catOpen = '';
        S.titleOpen = '';
        render();
        showBody();
      });
    });
    pane.querySelectorAll('[data-bploc]').forEach(function (el) {
      el.addEventListener('click', function (ev) {
        // The whole table row is pressable as a convenience and the button
        // inside it is the control; without this the row's handler runs the
        // same open a second time.
        if (ev && ev.stopPropagation) ev.stopPropagation();
        openLocation(el.getAttribute('data-bploc'));
      });
    });
    pane.querySelectorAll('[data-bplocrow]').forEach(function (el) {
      el.addEventListener('click', function () { openLocation(el.getAttribute('data-bplocrow')); });
    });
    pane.querySelectorAll('[data-bpcat]').forEach(function (el) {
      el.addEventListener('click', function (ev) {
        // The row around this button is pressable as a convenience; without
        // this its handler would run the same open a second time.
        if (ev && ev.stopPropagation) ev.stopPropagation();
        openCategory(el.getAttribute('data-bpcat'));
      });
    });
    pane.querySelectorAll('[data-bpcatrow]').forEach(function (el) {
      el.addEventListener('click', function () { openCategory(el.getAttribute('data-bpcatrow')); });
    });
    pane.querySelectorAll('[data-bptitle]').forEach(function (el) {
      el.addEventListener('click', function (ev) {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        openTitle(el.getAttribute('data-bptitle'));
      });
    });
    pane.querySelectorAll('[data-bptitlerow]').forEach(function (el) {
      el.addEventListener('click', function () { openTitle(el.getAttribute('data-bptitlerow')); });
    });
    var back = pane.querySelector('[data-bpback]');
    // One step at a time: out of the sizes to the titles, out of the titles
    // to the categories. A single BACK that jumped straight out would lose
    // the category a buyer was reading.
    if (back) {
      back.addEventListener('click', function () {
        if (S.titleOpen) S.titleOpen = '';
        else if (S.catOpen) S.catOpen = '';
        else S.locOpen = '';
        render();
      });
    }
    var save = pane.querySelector('[data-savesettings]');
    if (save) save.addEventListener('click', saveSettings);
  }

  /** On a phone the section strip sits under the numbers, so a press changes
   *  something the person cannot see. Bring it into view. */
  function showBody() {
    var el = S.pane && S.pane.querySelector('.bp-body');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function note(text, tone) {
    S.note = { text: text, tone: tone || 'info' };
    if (S.noteTimer) clearTimeout(S.noteTimer);
    S.noteTimer = setTimeout(function () { S.note = null; render(); }, 8000);
    render();
  }

  /* ------------------------------------------------------------- format */

  function num(v) { var n = Number(v); return Number.isFinite(n) ? n : 0; }
  /** A share, kept to one decimal: a location that is 0.1% of demand and
   *  holds 8% of the stock is the whole finding, and rounding it to 0% is
   *  the one number on the row that must not disappear. */
  function pct(v) { return String(Math.round(num(v) * 10) / 10); }
  function fmt(n) { return Math.round(num(n)).toLocaleString('en-US'); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* --------------------------------------------------------------- api */

  function mount(options) {
    var o = options || {};
    S.db = o.supabaseClient;
    S.pane = typeof o.pane === 'string' ? document.querySelector(o.pane) : o.pane;
    if (!S.db || !S.pane) return;
    render();
    loadAll();
  }

  window.SiloBuyPlan = {
    mount: mount,
    split: split,
    totals: totals,
    reasonLine: reasonLine,
    settingsOrDefaults: settingsOrDefaults,
    // The pills are what a buyer reads the plan's honesty off, so their words
    // are asserted in a node test rather than only in a browser.
    pills: { source: sourcePill, lead: leadPill, launch: launchPill },
    // The location lens, exported for the same reason: its words and its
    // order are what a buyer reads a placement off.
    locations: {
      rank: locRank, stuck: locStuck, sort: sortLocations,
      totals: locTotals, line: locLine, sortCats: sortLocCats
    },
    // The drill-down's own arithmetic and words, for the same reason: what a
    // buyer must never read as an order quantity is decided here.
    drill: {
      rank: drillRank, sort: sortDrill, line: drillLine,
      stanceKind: stanceKind, gapCell: gapCell
    },
    _internals: {
      lit: lit, query: query, state: S, loadAll: loadAll,
      useDb: function (db) { S.db = db; }
    }
  };
}());
