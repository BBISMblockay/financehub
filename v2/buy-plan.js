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
    titlesMounted: false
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
    } catch (err) {
      S.error = err.message || String(err);
    }
    S.loading = false;
    render();
  }

  function settingsOrDefaults() {
    var s = S.settings || {};
    return {
      horizon_days: num(s.horizon_days) || 90,
      mix_window_days: num(s.mix_window_days) || 90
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
    if (S.tab === 'titles') return '<div id="bpTitles"></div>';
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
      html += '<div class="bp-item">' +
        '<div class="bp-item-h"><b>' + esc(r.product_type) + '</b>' +
        (tab === 'buy'
          ? '<span class="bp-item-n bcn-mono">' + fmt(r.open_to_buy) + '</span>'
          : '<span class="bp-item-n bcn-mono">' + coverText(r) + '</span>') +
        '</div>' +
        '<div class="bp-item-w bcn-mono">' + esc(reasonLine(r, tab)) + '</div>' +
        '<div class="bp-item-p">' + sourcePill(r) + leadPill(r) + launchPill(r) + '</div>' +
        '</div>';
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
      html += '<tr class="bp-row' + (tab === 'buy' && dueSoon(r) ? ' bp-row--due' : '') + '">' +
        '<td>' + esc(r.product_type) + sourcePill(r) + leadPill(r) + launchPill(r) + '</td>' +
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
      '<div class="bp-save"><button type="button" class="bcn-btn bcn-btn--primary bcn-btn--mono"' +
      ' data-savesettings="1"' + (S.busy === 'settings' ? ' disabled' : '') + '>SAVE</button></div>' +
      '</div></div>' +
      '<div class="bcn-card bp-card"><div class="bcn-card-body bp-where bcn-mono">' +
      esc('This window is ' + proj + ' days of your projections and ' + hist +
        ' days of history. ' + frozen + ' of ' + rows.length +
        ' planned categories have a frozen forecast behind them; the rest use their own run rate.') +
      '</div></div>';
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
        render();
        showBody();
      });
    });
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
    _internals: { lit: lit, query: query, state: S, useDb: function (db) { S.db = db; } }
  };
}());
