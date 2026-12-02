/* The Marketing drill: platform → campaign → ad set → ad, with search, the
 * column picker, prior-period compare, day-by-day detail and CSV export.
 *
 * This was /v2/marketing-explorer.html, its own page and its own tab, until
 * 2026-12-01 (Blake: Overview and Explorer are the same data, fold Explorer
 * in). It is now mounted into Marketing Performance's Campaigns tab, so the
 * drill happens where the campaigns already are instead of on a second page.
 * The logic below is that page's, unchanged except for what the host now owns:
 *
 *   - the date window (the host's one date control, read through getRange),
 *   - the address bar (the host writes platform / campaign / adset / ad),
 *   - the page chrome, header and KPI band.
 *
 * Everything else -- the measure registry, the rollups, the drill, the
 * caveats, the export -- is the same code it was on that page.
 *
 *   window.SiloMarketingExplorer.create({ mount, sb, scope, company,
 *                                         getRange, readDrill, writeDrill })
 *
 * Returns { reload, rerender, applyUrl, destroy }.
 */
(function (global) {
  'use strict';

  function create(opts) {
    const root = typeof opts.mount === 'string' ? document.querySelector(opts.mount) : opts.mount;
    if (!root) throw new Error('SiloMarketingExplorer: mount not found');
    const sb = opts.sb;
    const scopeQ = opts.scope || ((q) => q);
    const company = opts.company || (() => null);
    // { start, end } as real dates: the prior-period compare needs a span,
    // and a rolling "last N days" is resolved by the host before it gets here.
    const getRange = opts.getRange;
    // The drill lives in the host's address bar, the same keys the page used
    // to own: platform, campaign, adset, ad.
    const readDrill = opts.readDrill || (() => ({}));
    const writeDrill = opts.writeDrill || (() => {});

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = (v) => (v == null || !isFinite(v)) ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(Number(v));
    const money2 = (v) => (v == null || !isFinite(v)) ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(Number(v));
    const intFmt = (v) => (v == null || !isFinite(v)) ? '—' : Math.round(Number(v)).toLocaleString();
    const pctFmt = (v) => (v == null || !isFinite(v)) ? '—' : `${(v * 100).toFixed(2)}%`;
    const xFmt = (v) => (v == null || !isFinite(v)) ? '—' : `${Number(v).toFixed(2)}x`;
    // Compact money for axis ticks -- "$750k" reads, "$760,081" does not.
    const moneyShort = (v) => {
      const n = Number(v || 0);
      if (n >= 1e6) return `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
      if (n >= 1e3) return `$${Math.round(n / 1e3)}k`;
      return `$${Math.round(n)}`;
    };

    const PLATFORM_LABEL = { google_ads: 'Google Ads', meta_ads: 'Meta Ads', tiktok_ads: 'TikTok Ads', amazon_ads: 'Amazon Ads', ga4: 'GA4' };
    // The host already has the brand marks (simple-icons) for its own tables;
    // passing them in keeps one copy per page rather than a second set here.
    const PLATFORM_ICON = opts.platformIcons || {};

    // ── Markup ────────────────────────────────────────────────────────
    root.innerHTML = `
      <div class="mx-bar">
        <div class="mx-trail" id="mxTrail"></div>
        <div class="mx-bar-right">
          <input type="search" id="mxSearch" class="mx-search" placeholder="Filter…" />
          <button id="mxBtnCols" class="bcn-btn bcn-btn--ghost">All metrics</button>
          <label style="display:flex;align-items:center;gap:5px;font-size:11.5px;color:var(--bcn-ink-3);cursor:pointer;white-space:nowrap">
            <input type="checkbox" id="mxCmp" checked /> vs prior
          </label>
          <button id="mxExport" class="bcn-btn bcn-btn--ghost">Export CSV</button>
        </div>
      </div>
      <div class="mx-sel" id="mxSel"></div>
      <div class="bcn-card" style="margin-top:10px">
        <div class="bcn-card-body" style="padding:10px 14px">
          <div class="mx-spark-key">
            <span><i style="background:var(--bcn-accent)"></i>Spend</span>
            <span><i style="background:oklch(0.60 0.18 145)"></i>Attributed revenue</span>
            <span id="mxSparkRange" style="margin-left:auto;color:var(--bcn-ink-4)"></span>
          </div>
          <div class="mx-spark"><div class="mx-spark-wrap" id="mxSpark"></div></div>
        </div>
      </div>
      <div class="bcn-card" style="margin-top:10px">
        <div class="bcn-card-header">
          <h2 id="mxTableTitle">By platform</h2>
          <span id="mxTableHint" style="font-size:11px;color:var(--bcn-ink-4)"></span>
        </div>
        <div class="bcn-card-body" style="padding:0">
          <div id="mxCaveat"></div>
          <div class="bcn-matrix-scroll">
            <table class="mx-tbl" id="mxTbl">
              <thead id="mxHead"></thead>
              <tbody id="mxBody"><tr><td class="mx-empty" colspan="8"><span class="mx-spinner"></span>Loading…</td></tr></tbody>
            </table>
          </div>
        </div>
      </div>
      <div class="bcn-card" style="margin-top:10px">
        <details class="mx-days" id="mxDayDetails">
          <summary>Day by day <span id="mxDayCount" style="color:var(--bcn-ink-4);font-weight:400;font-family:var(--bcn-mono);font-size:11px"></span></summary>
          <div class="bcn-matrix-scroll" style="max-height:400px;border-top:1px solid var(--bcn-border)">
            <table class="mx-tbl" id="mxDayTbl"><thead id="mxDayHead"></thead><tbody id="mxDayBody"></tbody></table>
          </div>
        </details>
      </div>`;
    const el = (id) => root.querySelector('#' + id);

    // ── Measure registry ────────────────────────────────────────────────
    // The semantic layer. Additive measures sum; RATIO measures are always
    // recomputed from summed numerator/denominator at whatever grain is being
    // displayed -- never averaged up from a lower grain, which is how pivot
    // tools quietly produce wrong ROAS/CPA numbers. Mirrors the SQL in
    // marketing_campaign_summary_v so page and database agree.
    //
    // REACH is neither: the same person reached on two days is one person, and
    // only the platform can de-duplicate a period. It is carried as the
    // biggest single day in the window (kind 'peak'), with frequency
    // recomputed from that day's own impressions -- the definition the
    // Campaigns table used before the fold, kept so nothing was lost with it.
    const MEASURES = [
      { key: 'spend', label: 'Spend', kind: 'sum', fmt: money },
      { key: 'impressions', label: 'Impr.', kind: 'sum', fmt: intFmt },
      { key: 'clicks', label: 'Clicks', kind: 'sum', fmt: intFmt },
      { key: 'conversions', label: 'Conv.', kind: 'sum', fmt: intFmt },
      { key: 'conversion_value', label: 'Revenue', kind: 'sum', fmt: money },
      { key: 'roas', label: 'ROAS', kind: 'ratio', num: 'conversion_value', den: 'spend', fmt: xFmt },
      { key: 'cpa', label: 'CPA', kind: 'ratio', num: 'spend', den: 'conversions', fmt: money2 },
      { key: 'cpc', label: 'CPC', kind: 'ratio', num: 'spend', den: 'clicks', fmt: money2 },
      { key: 'ctr', label: 'CTR', kind: 'ratio', num: 'clicks', den: 'impressions', fmt: pctFmt },
      { key: 'cpm', label: 'CPM', kind: 'ratio', num: 'spend', den: 'impressions', scale: 1000, fmt: money2 },
      { key: 'reach', label: 'Peak reach', kind: 'peak', fmt: intFmt, title: 'The biggest single day in the window, never a sum: the same person reached on two days is one person, and only the platform can de-duplicate a period.' },
      { key: 'frequency', label: 'Freq.', kind: 'peak_ratio', fmt: (v) => (v == null || !isFinite(v)) ? '—' : `${Number(v).toFixed(2)}x`, title: 'That peak day’s impressions ÷ its reach, recomputed rather than averaged: read it as how hard the heaviest day hit.' },
    ];
    const SUM_KEYS = MEASURES.filter((m) => m.kind === 'sum').map((m) => m.key);

    function blankAgg() { const o = {}; for (const k of SUM_KEYS) o[k] = 0; o._peakReach = null; o._peakImpr = 0; return o; }
    function addInto(agg, row) {
      for (const k of SUM_KEYS) agg[k] += Number(row[k] || 0);
      // Peak day, not a sum -- see the note on the registry above.
      if (row.reach != null && (agg._peakReach == null || Number(row.reach) > agg._peakReach)) {
        agg._peakReach = Number(row.reach);
        agg._peakImpr = Number(row.impressions || 0);
      }
      return agg;
    }

    // Derive every ratio measure from the summed components.
    function withRatios(agg) {
      const out = { ...agg };
      for (const m of MEASURES) {
        if (m.kind !== 'ratio') continue;
        const den = Number(agg[m.den] || 0);
        out[m.key] = den > 0 ? (Number(agg[m.num] || 0) * (m.scale || 1)) / den : null;
      }
      out.reach = agg._peakReach;
      out.frequency = agg._peakReach > 0 ? agg._peakImpr / agg._peakReach : null;
      return out;
    }

    function rollup(rows, keyFn, metaFn) {
      const map = new Map();
      for (const r of rows) {
        const k = keyFn(r);
        if (k == null) continue;
        if (!map.has(k)) map.set(k, { _key: k, ...metaFn(r), ...blankAgg() });
        addInto(map.get(k), r);
      }
      return [...map.values()].map((g) => ({ ...g, ...withRatios(g) }));
    }

    // ── State ───────────────────────────────────────────────────────────
    const state = {
      start: null, end: null, compare: true,
      drill: { platform: null, campaignId: null, campaignName: null, adsetId: null, adsetName: null },
      sort: { key: 'spend', dir: -1 },
      search: '',
      focusAd: null,    // ?ad=<id>: the ad someone came here to look at (from Ad Studio or Overview)
    };
    let FACTS = [], FACTS_PRIOR = [], ADPERF = [], CREATIVES = new Map(), ADPERF_MIN = null;

    const iso = (d) => d.toISOString().slice(0, 10);
    const addDays = (isoStr, n) => { const d = new Date(isoStr + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
    const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000) + 1;

    function priorRange() {
      const n = daysBetween(state.start, state.end);
      return { start: addDays(state.start, -n), end: addDays(state.start, -1) };
    }

    const emptyDrill = () => ({ platform: null, campaignId: null, campaignName: null, adsetId: null, adsetName: null });

    // A link carries ids, not names, and may carry a selection this date range
    // has no rows for. Fill in what the data knows and drop what cannot be
    // placed, so the panel never shows a drill it cannot explain.
    function settleDrill() {
      const d = state.drill;
      if (state.focusAd && !d.adsetId) {
        const hit = ADPERF.find((r) => String(r.ad_id) === String(state.focusAd));
        if (hit) { d.platform = 'meta_ads'; d.campaignId = hit.campaign_id; d.campaignName = null; d.adsetId = hit.adset_id; d.adsetName = null; }
      }
      if (d.adsetId && !d.campaignId) {
        const hit = ADPERF.find((r) => String(r.adset_id) === String(d.adsetId));
        if (hit) d.campaignId = hit.campaign_id; else { d.adsetId = null; d.adsetName = null; }
      }
      if (d.campaignId && !d.platform) {
        const hit = FACTS.find((r) => String(r.campaign_id) === String(d.campaignId));
        if (hit) d.platform = hit.platform;
        else if (ADPERF.some((r) => String(r.campaign_id) === String(d.campaignId))) d.platform = 'meta_ads';
        else { d.campaignId = null; d.campaignName = null; d.adsetId = null; d.adsetName = null; }
      }
      if (d.campaignId && !d.campaignName) {
        const hit = FACTS.find((r) => String(r.campaign_id) === String(d.campaignId))
          || ADPERF.find((r) => String(r.campaign_id) === String(d.campaignId));
        d.campaignName = hit?.campaign_name || `Campaign ${d.campaignId}`;
      }
      if (d.adsetId && !d.adsetName) {
        const hit = ADPERF.find((r) => String(r.adset_id) === String(d.adsetId));
        d.adsetName = hit?.adset_name || `Ad set ${d.adsetId}`;
      }
    }

    // ── Load ────────────────────────────────────────────────────────────
    async function loadPaged(build) {
      const PAGE = 1000; const out = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await build().range(from, from + PAGE - 1);
        if (error) throw error;
        out.push(...(data || []));
        if (!data || data.length < PAGE) break;
      }
      return out;
    }

    // Launch links: the same chips and "+ Link" control the Campaigns and
    // Creatives tabs use (marketing-launch-links.js), on the same items, so an
    // ad's launch is visible -- and settable -- where the ad is being compared.
    // Meta only: those are the campaigns and ads a launch link is read back for.
    const LINK_REFS = global.SiloLaunchLinks.REFS;
    // The host page already runs one launch-links module for its other tabs.
    // Sharing it means a link made here shows on those tabs too, and is loaded
    // once; a caller that has none (a test, or a host that does not use them)
    // gets its own.
    const launchLinks = opts.launchLinks || global.SiloLaunchLinks.create({
      sb, scope: scopeQ, loadPaged, company, esc,
      nameOf(source, id) {
        if (source === LINK_REFS.CREATIVE)
          return ADPERF.find((r) => String(r.ad_id) === id)?.ad_name || CREATIVES.get(id)?.ad_name;
        if (source === LINK_REFS.CAMPAIGN)
          return FACTS.find((r) => String(r.campaign_id) === id)?.campaign_name
            || ADPERF.find((r) => String(r.campaign_id) === id)?.campaign_name;
      },
      onChange() { renderTable(); },
    });
    const ownsLaunchLinks = !opts.launchLinks;
    let launchLinksLoaded = false;
    // No "Launch" column heading here (the cell sits under the row's name), so
    // the control says what it links to.
    const LINK_OPTS = { bare: true, linkLabel: '+ Link to launch' };
    const launchCellFor = (r, lv) => {
      if (lv === 3 && r.adId) return launchLinks.cell(LINK_REFS.CREATIVE, r.adId, 'creative', LINK_OPTS);
      if (lv === 1 && state.drill.platform === 'meta_ads' && r.drillId != null) return launchLinks.cell(LINK_REFS.CAMPAIGN, r.drillId, 'campaign', LINK_OPTS);
      return '';
    };

    const FACT_COLS = 'platform,account_name,day_date,campaign_id,campaign_name,impressions,clicks,spend,conversions,conversion_value,sessions,view_content,add_to_cart,initiate_checkout';
    const AD_PERF_COLS = 'day_date,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,impressions,clicks,spend,conversions,conversion_value';

    // reach/frequency arrived with 20261104001000, and the page ships
    // separately from the migration: ask for the column, and on refusal ask
    // again without it rather than losing every row. The same two-step the
    // host page makes for its own KPI read.
    async function loadFacts(from, to) {
      const q = (cols) => loadPaged(() => scopeQ(
        sb.from('marketing_kpis_daily').select(cols)
          .neq('platform', 'ga4')             // GA4 has no spend and its conversions are key events, not orders
          .gte('day_date', from).lte('day_date', to)
          .order('day_date', { ascending: true })));
      try { return await q(FACT_COLS + ',reach'); }
      catch (e) { console.warn('marketing_kpis_daily without reach', e); return q(FACT_COLS); }
    }

    async function loadAdPerf(from, to) {
      const q = (cols) => loadPaged(() => scopeQ(
        sb.from('meta_ad_performance_daily').select(cols)
          .gte('day_date', from).lte('day_date', to)
          .order('day_date', { ascending: true })));
      try { return await q(AD_PERF_COLS + ',reach'); }
      catch (e) {
        try { return await q(AD_PERF_COLS); }
        catch (e2) { console.warn('meta_ad_performance_daily unavailable', e2); return []; }
      }
    }

    // preview_shareable_link arrived with 20260923150000. The page and the
    // migration ship separately, so a database without the column must still
    // load every creative: ask for it, and on refusal ask again without it.
    async function loadCreatives() {
      const cols = 'ad_id,ad_name,thumbnail_url,title,effective_status';
      const q = (c) => loadPaged(() => scopeQ(
        sb.from('meta_ad_creatives').select(c).order('ad_id', { ascending: true })));
      let rows;
      try { rows = await q(cols + ',preview_shareable_link'); }
      catch (e) {
        try { rows = await q(cols); }
        catch (e2) { console.warn('meta_ad_creatives unavailable', e2); return new Map(); }
      }
      return new Map(rows.map((r) => [r.ad_id, r]));
    }
    const safeHref = (v) => (typeof v === 'string' && /^https?:\/\/[^\s<>"']+$/i.test(v.trim()) ? v.trim() : null);
    // A row's name: a link to Meta's ad preview when there is one, else text.
    // One definition for both the thumbnail and the no-thumbnail layout.
    const rowNameHtml = (r) => r.preview
      ? `<a class="mx-name" href="${esc(r.preview)}" target="_blank" rel="noopener noreferrer" title="Open Meta's preview of this ad">${esc(r.name)} ↗</a>`
      : esc(r.name);

    async function loadAdPerfMin() {
      const { data } = await scopeQ(sb.from('meta_ad_performance_daily').select('day_date'))
        .order('day_date', { ascending: true }).limit(1);
      return data?.[0]?.day_date || null;
    }

    async function reload() {
      const r = getRange();
      state.start = r.start; state.end = r.end;
      el('mxBody').innerHTML = `<tr><td class="mx-empty" colspan="10"><span class="mx-spinner"></span>Loading…</td></tr>`;
      const p = priorRange();
      const [facts, prior, adperf, creatives, adMin] = await Promise.all([
        loadFacts(state.start, state.end),
        state.compare ? loadFacts(p.start, p.end) : Promise.resolve([]),
        loadAdPerf(state.start, state.end),
        CREATIVES.size ? Promise.resolve(CREATIVES) : loadCreatives(),
        ADPERF_MIN === null ? loadAdPerfMin() : Promise.resolve(ADPERF_MIN),
        // Once per page load: a link made or removed here updates the module's
        // own state, and the links do not depend on the date range.
        (!ownsLaunchLinks || launchLinksLoaded) ? Promise.resolve() : launchLinks.load().then(() => { launchLinksLoaded = true; }),
      ]);
      FACTS = facts; FACTS_PRIOR = prior; ADPERF = adperf; CREATIVES = creatives; ADPERF_MIN = adMin;
      settleDrill();
      writeDrill(drillParams());
      render();
    }

    function drillParams() {
      return {
        platform: state.drill.platform,
        campaign: state.drill.campaignId,
        adset: state.drill.adsetId,
        ad: state.focusAd,
      };
    }

    // ── Current selection ───────────────────────────────────────────────
    // Below campaign level the numbers come from Meta's ad-level feed, which
    // has a shorter history than the campaign feed -- surfaced in the note
    // rather than silently showing a smaller total.
    function selectedFacts(rows) {
      const d = state.drill;
      let out = rows;
      if (d.platform) out = out.filter((r) => r.platform === d.platform);
      if (d.campaignId) out = out.filter((r) => String(r.campaign_id) === String(d.campaignId));
      return out;
    }
    function selectedAdPerf() {
      const d = state.drill;
      let out = ADPERF;
      if (d.campaignId) out = out.filter((r) => String(r.campaign_id) === String(d.campaignId));
      if (d.adsetId) out = out.filter((r) => String(r.adset_id) === String(d.adsetId));
      return out;
    }
    const level = () => state.drill.adsetId ? 3 : state.drill.campaignId ? 2 : state.drill.platform ? 1 : 0;
    const usingAdFeed = () => level() >= 2;

    // ── Column presets ──────────────────────────────────────────────────
    // Twelve numeric columns at equal weight is a spreadsheet, not a report.
    // Four carry the decision; the rest are one click away.
    const CORE = ['spend', 'conversion_value', 'roas', 'cpa'];
    let showAllCols = false;
    const activeMeasures = () => showAllCols ? MEASURES : MEASURES.filter((m) => CORE.includes(m.key));

    // ── Render ──────────────────────────────────────────────────────────
    function render() { renderSelection(); renderTrail(); renderTable(); renderDays(); renderChart(); }

    // The host's KPI band is the whole window; this line is the SELECTION,
    // against the prior period of the same length.
    function renderSelection() {
      const cur = withRatios(selectedFacts(FACTS).reduce((a, r) => addInto(a, r), blankAgg()));
      const prev = withRatios(selectedFacts(FACTS_PRIOR).reduce((a, r) => addInto(a, r), blankAgg()));
      // Lower is better for cost measures, so the colour flips.
      const delta = (c, p, lowerIsBetter = false) => {
        if (!state.compare) return '';
        if (p == null || !isFinite(p) || p === 0 || c == null || !isFinite(c))
          return `<i class="mx-delta mx-delta--flat">no prior period</i>`;
        const pct = (c - p) / Math.abs(p);
        const flat = Math.abs(pct) < 0.005;
        const good = lowerIsBetter ? pct < 0 : pct > 0;
        return `<i class="mx-delta mx-delta--${flat ? 'flat' : good ? 'pos' : 'neg'}">${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct * 100).toFixed(1)}%</i>`;
      };
      el('mxSel').innerHTML = [
        `<span><b>Spend</b><em>${money(cur.spend)}</em>${delta(cur.spend, prev.spend)}</span>`,
        `<span><b>Attributed revenue</b><em>${money(cur.conversion_value)}</em>${delta(cur.conversion_value, prev.conversion_value)}</span>`,
        `<span><b>ROAS</b><em>${xFmt(cur.roas)}</em>${delta(cur.roas, prev.roas)}</span>`,
        `<span><b>Cost per conv.</b><em>${money2(cur.cpa)}</em>${delta(cur.cpa, prev.cpa, true)}</span>`,
      ].join('');
    }

    function renderTrail() {
      const d = state.drill;
      const p = [];
      const crumb = (label, to, iconHtml) => `<button type="button" data-jump="${to}">${iconHtml || ''}${esc(label)}</button>`;
      p.push(d.platform ? crumb('All platforms', 'root') : `<span class="mx-now">All platforms</span>`);
      if (d.platform) {
        p.push('<span class="mx-sep">/</span>');
        const lbl = PLATFORM_LABEL[d.platform] || d.platform;
        const icon = PLATFORM_ICON[d.platform] || '';
        p.push(d.campaignId ? crumb(lbl, 'platform', icon) : `<span class="mx-now">${icon}${esc(lbl)}</span>`);
      }
      if (d.campaignId) {
        p.push('<span class="mx-sep">/</span>');
        p.push(d.adsetId ? crumb(d.campaignName, 'campaign') : `<span class="mx-now">${esc(d.campaignName)}</span>`);
      }
      if (d.adsetId) { p.push('<span class="mx-sep">/</span>'); p.push(`<span class="mx-now">${esc(d.adsetName)}</span>`); }
      el('mxTrail').innerHTML = p.join('');
      el('mxTrail').querySelectorAll('button[data-jump]').forEach((b) => b.addEventListener('click', () => {
        const to = b.dataset.jump;
        if (to === 'root') state.drill = emptyDrill();
        if (to === 'platform') state.drill = { ...state.drill, campaignId: null, campaignName: null, adsetId: null, adsetName: null };
        if (to === 'campaign') state.drill = { ...state.drill, adsetId: null, adsetName: null };
        state.search = ''; el('mxSearch').value = '';
        state.focusAd = null;
        writeDrill(drillParams(), { push: true });
        render();
      }));
    }

    function currentRows() {
      const lv = level();
      if (lv === 0)
        return rollup(FACTS, (r) => r.platform, (r) => ({
          name: PLATFORM_LABEL[r.platform] || r.platform, sub: '', drillId: r.platform }));
      if (lv === 1)
        return rollup(selectedFacts(FACTS), (r) => r.campaign_id ?? r.campaign_name, (r) => ({
          name: r.campaign_name || '(no campaign)', sub: '', drillId: r.campaign_id, drillName: r.campaign_name }));
      if (lv === 2)
        return rollup(selectedAdPerf(), (r) => r.adset_id, (r) => ({
          name: r.adset_name || '(no ad set)', sub: '', drillId: r.adset_id, drillName: r.adset_name }));
      return rollup(selectedAdPerf(), (r) => r.ad_id, (r) => {
        const c = CREATIVES.get(r.ad_id) || {};
        return { name: r.ad_name || c.ad_name || r.ad_id, sub: c.effective_status || '', thumb: c.thumbnail_url || '',
          preview: safeHref(c.preview_shareable_link), adId: r.ad_id };
      });
    }

    const LEVEL_TITLE = ['By platform', 'Campaigns', 'Ad sets', 'Ads'];
    const LEVEL_COL = ['Platform', 'Campaign', 'Ad set', 'Ad'];

    function sortRows(rows) {
      const { key, dir } = state.sort;
      return rows.slice().sort((a, b) => {
        if (key === 'name') return dir * String(a.name).localeCompare(String(b.name));
        const an = (a[key] == null || !isFinite(a[key])) ? -Infinity : a[key];
        const bn = (b[key] == null || !isFinite(b[key])) ? -Infinity : b[key];
        return dir * (an - bn);
      });
    }

    function visibleRows() {
      let rows = currentRows();
      if (state.search) {
        const q = state.search.toLowerCase();
        rows = rows.filter((r) => String(r.name).toLowerCase().includes(q));
      }
      return sortRows(rows);
    }

    // A campaign whose attributed revenue is a rounding error against its spend
    // is almost always an awareness objective. Reading it on ROAS is a category
    // error, so it is labelled and its ROAS is de-emphasised rather than shown
    // as a failure.
    const isUpperFunnel = (r) => Number(r.spend || 0) > 0 && Number(r.conversion_value || 0) < Number(r.spend) * 0.1;

    function roasCell(r, benchmark) {
      if (isUpperFunnel(r)) return `<span class="mx-roas mx-roas--na">${xFmt(r.roas)}</span>`;
      if (r.roas == null || !isFinite(r.roas)) return `<span class="mx-roas mx-roas--na">—</span>`;
      let cls = 'mid';
      if (benchmark > 0) {
        if (r.roas >= benchmark * 1.15) cls = 'good';
        else if (r.roas <= benchmark * 0.85) cls = 'bad';
      }
      return `<span class="mx-roas mx-roas--${cls}">${xFmt(r.roas)}</span>`;
    }

    function renderTable() {
      const lv = level();
      const rows = visibleRows();
      const measures = activeMeasures();
      el('mxTableTitle').textContent = LEVEL_TITLE[lv];
      el('mxTableHint').textContent = lv === 3 ? 'deepest level' : rows.length ? 'click a row to drill in' : '';
      el('mxBtnCols').classList.toggle('is-active', showAllCols);
      el('mxBtnCols').textContent = showAllCols ? 'Key metrics' : 'All metrics';

      renderCaveat(lv);

      const nCols = measures.length + 2;
      el('mxHead').innerHTML = `<tr>
        <th class="mx-c-rank"></th>
        <th class="mx-c-name ${state.sort.key === 'name' ? 'is-sorted' : ''}" data-sort="name">${esc(LEVEL_COL[lv])}${state.sort.key === 'name' ? (state.sort.dir < 0 ? ' ↓' : ' ↑') : ''}</th>
        ${measures.map((m) => `<th data-sort="${m.key}" class="${state.sort.key === m.key ? 'is-sorted' : ''}"${m.title ? ` title="${esc(m.title)}"` : ''}>${esc(m.label)}${state.sort.key === m.key ? (state.sort.dir < 0 ? ' ↓' : ' ↑') : ''}</th>`).join('')}
      </tr>`;
      el('mxHead').querySelectorAll('th[data-sort]').forEach((th) => th.addEventListener('click', () => {
        const k = th.dataset.sort;
        state.sort = (state.sort.key === k) ? { key: k, dir: -state.sort.dir } : { key: k, dir: k === 'name' ? 1 : -1 };
        renderTable();
      }));

      if (!rows.length) {
        el('mxBody').innerHTML = `<tr><td class="mx-empty" colspan="${nCols}">${
          lv >= 2 ? 'No Meta ad-level rows for this selection in this date range.' : 'No marketing rows in this date range.'}</td></tr>`;
        return;
      }

      const tot = withRatios(rows.reduce((a, r) => addInto(a, r), blankAgg()));
      const maxSpend = Math.max(...rows.map((r) => Number(r.spend || 0)), 0);
      const canDrill = lv < 3;

      const cellFor = (m, r) => {
        if (m.key === 'roas') return `<td>${roasCell(r, tot.roas)}</td>`;
        if (m.key === 'spend') {
          const w = maxSpend > 0 ? (Number(r.spend || 0) / maxSpend * 100) : 0;
          return `<td class="mx-c-primary mx-barcell" style="--w:${w.toFixed(1)}%"><span>${money(r.spend)}</span></td>`;
        }
        const dim = !CORE.includes(m.key) ? ' mx-c-dim' : '';
        return `<td class="${dim}">${m.fmt(r[m.key])}</td>`;
      };

      // The next step for an ad worth working on: Ad Studio opens on this ad,
      // with its baseline, and links back here. Meta ads only -- the only ad level.
      const studioLink = (r) => r.adId
        ? `<a class="mx-act" href="/v2/ad-studio.html?ad=${encodeURIComponent(r.adId)}" title="Open this ad in Ad Studio to start an idea from it">Work on this in Ad Studio →</a>` : '';
      const launchRow = (r) => { const html = launchCellFor(r, lv); return html ? `<div class="mx-launch">${html}</div>` : ''; };
      el('mxBody').innerHTML = rows.map((r, i) => {
        const icon = PLATFORM_ICON[r.drillId] || '';
        // The name is linked or plain on its own terms: a preview does not
        // depend on a thumbnail (older and deleted ads often have none).
        const nameHtml = rowNameHtml(r);
        const nameInner = r.thumb
          ? `<div class="mx-ad-cell"><img class="mx-thumb" src="${esc(r.thumb)}" alt="" loading="lazy" /><div><div class="mx-name">${icon}${nameHtml}</div>${r.sub ? `<div class="mx-sub">${esc(r.sub)}</div>` : ''}${studioLink(r)}${launchRow(r)}</div></div>`
          : `<div class="mx-name">${icon}${nameHtml}${isUpperFunnel(r) ? '<span class="mx-flag" title="Attributed revenue under 10% of spend — likely an awareness objective, not a ROAS play">awareness</span>' : ''}</div>${r.sub ? `<div class="mx-sub">${esc(r.sub)}</div>` : ''}`;
        const focused = r.adId && state.focusAd && String(r.adId) === String(state.focusAd);
        return `<tr class="${canDrill ? 'mx-drillable' : ''}${focused ? ' mx-row-focus' : ''}" data-idx="${i}"${focused ? ' data-focus-ad' : ''}>
          <td class="mx-c-rank">${i + 1}</td>
          <td class="mx-c-name">${nameInner}${r.thumb ? '' : studioLink(r) + launchRow(r)}</td>
          ${measures.map((m) => cellFor(m, r)).join('')}
        </tr>`;
      }).join('');

      // Total row re-derives its ratios from summed components, never averages the column.
      el('mxBody').insertAdjacentHTML('beforeend', `<tr class="mx-total">
        <td class="mx-c-rank"></td>
        <td class="mx-c-name">Total · ${rows.length} ${LEVEL_COL[lv].toLowerCase()}${rows.length === 1 ? '' : 's'}</td>
        ${measures.map((m) => m.key === 'roas'
          ? `<td><span class="mx-roas">${xFmt(tot.roas)}</span></td>`
          : `<td>${m.fmt(tot[m.key])}</td>`).join('')}
      </tr>`);

      if (canDrill) {
        el('mxBody').querySelectorAll('tr[data-idx]').forEach((tr) => tr.addEventListener('click', (e) => {
          // A launch chip, its unlink control or "+ Link" inside the row is its
          // own action, not a drill.
          if (e.target.closest('.mx-launch')) return;
          const r = rows[Number(tr.dataset.idx)];
          // A row with no id (an unnamed campaign) has nowhere to drill to.
          if (r.drillId == null) return;
          if (lv === 0) state.drill = { ...state.drill, platform: r.drillId };
          if (lv === 1) state.drill = { ...state.drill, campaignId: r.drillId, campaignName: r.name };
          if (lv === 2) state.drill = { ...state.drill, adsetId: r.drillId, adsetName: r.name };
          state.search = ''; el('mxSearch').value = '';
          state.focusAd = null;
          writeDrill(drillParams(), { push: true });
          render();
        }));
      }
    }

    // One caveat, the one that applies here, above the numbers it qualifies.
    function renderCaveat(lv) {
      let msg = '';
      if (state.focusAd && !ADPERF.some((r) => String(r.ad_id) === String(state.focusAd)))
        msg = `<b>The linked ad has no rows in this date range.</b> Try a longer range; ad-level data ${ADPERF_MIN ? `starts ${esc(ADPERF_MIN)}` : 'may not be synced yet'}.`;
      else if (lv >= 2 && ADPERF_MIN)
        msg = `<b>Ad-level data starts ${esc(ADPERF_MIN)}.</b> Earlier days in this range have no ad rows, so these totals are lower than the campaign level above.`;
      else if (lv === 1 && state.drill.platform !== 'meta_ads')
        msg = `<b>Campaign is the deepest level here.</b> Ad set and ad detail exist for Meta only.`;
      else if (lv === 0)
        msg = `<b>Paid platforms only.</b> GA4 is excluded — it carries no spend, and its conversions are site key events, not orders.`;
      el('mxCaveat').innerHTML = msg ? `<div class="mx-caveat"><span>${msg}</span></div>` : '';
    }

    function dayRows() {
      const src = usingAdFeed() ? selectedAdPerf() : selectedFacts(FACTS);
      return rollup(src, (r) => r.day_date, (r) => ({ name: r.day_date }))
        .sort((a, b) => String(b.name).localeCompare(String(a.name)));
    }

    function renderDays() {
      const rows = dayRows();
      const measures = activeMeasures();
      el('mxDayCount').textContent = rows.length ? `· ${rows.length} days` : '';
      if (!el('mxDayDetails').open) return;   // built on demand, not every render
      el('mxDayHead').innerHTML = `<tr><th class="mx-c-name" style="cursor:default">Day</th>${measures.map((m) => `<th style="cursor:default">${esc(m.label)}</th>`).join('')}</tr>`;
      el('mxDayBody').innerHTML = rows.length
        ? rows.map((r) => `<tr><td class="mx-c-name"><span class="bcn-mono" style="font-size:12px">${esc(r.name)}</span></td>${
          measures.map((m) => `<td${CORE.includes(m.key) ? '' : ' class="mx-c-dim"'}>${m.fmt(r[m.key])}</td>`).join('')}</tr>`).join('')
        : `<tr><td class="mx-empty" colspan="${measures.length + 1}">No rows for this selection.</td></tr>`;
    }

    function renderChart() {
      const rows = dayRows().slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
      const wrap = el('mxSpark');
      el('mxSparkRange').textContent = `${state.start} → ${state.end}`;
      if (rows.length < 2) { wrap.innerHTML = `<div class="mx-empty" style="padding:20px">Not enough days in range to chart.</div>`; return; }

      const W = 1000, H = 140, PADL = 46, PADR = 8, PADT = 10, PADB = 22;
      const rawMax = Math.max(1, ...rows.map((r) => Math.max(Number(r.spend || 0), Number(r.conversion_value || 0))));
      // Round the ceiling to a readable step so ticks land on $250k, not $253,360.
      const mag = Math.pow(10, Math.floor(Math.log10(rawMax)));
      const maxV = Math.ceil(rawMax / (mag / 2)) * (mag / 2);
      const x = (i) => PADL + (i / (rows.length - 1)) * (W - PADL - PADR);
      const y = (v) => PADT + (1 - (Number(v || 0) / maxV)) * (H - PADT - PADB);
      const path = (key) => rows.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(r[key]).toFixed(1)}`).join('');
      const area = `${path('spend')}L${x(rows.length - 1).toFixed(1)},${(H - PADB).toFixed(1)}L${x(0).toFixed(1)},${(H - PADB).toFixed(1)}Z`;

      const ticks = [0, .5, 1].map((f) => {
        const yy = y(maxV * f);
        return `<line class="mx-grid" x1="${PADL}" y1="${yy.toFixed(1)}" x2="${W - PADR}" y2="${yy.toFixed(1)}" />
                <text class="mx-axis" x="${PADL - 7}" y="${(yy + 3).toFixed(1)}" text-anchor="end">${moneyShort(maxV * f)}</text>`;
      }).join('');

      const step = Math.max(1, Math.ceil(rows.length / 7));
      const xlab = rows.map((r, i) => (i % step === 0 || i === rows.length - 1)
        ? `<text class="mx-axis" x="${x(i).toFixed(1)}" y="${H - 5}" text-anchor="middle">${esc(String(r.name).slice(5))}</text>` : '').join('');

      const MC = global.SiloMarketingCharts || {};
      const gradId = MC.nextId ? MC.nextId('mxSpend') : 'mxSpend';
      const defs = MC.gradientDefs ? `<defs>${MC.gradientDefs(gradId, 'var(--bcn-accent)')}</defs>` : '';
      const innerW = W - PADL - PADR;
      const innerH = H - PADT - PADB;
      const plot = `<rect class="mkt-plot-bg" x="${PADL - 6}" y="${PADT - 2}" width="${innerW + 12}" height="${innerH + 4}" rx="8"/>`;
      const open = MC.svgOpen
        ? MC.svgOpen({ w: W, h: H, aria: 'Daily spend and attributed revenue across the selected range' })
        : `<svg class="mkt-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img"
        aria-label="Daily spend and attributed revenue across the selected range">`;
      wrap.innerHTML = `${open}${defs}${plot}${ticks}${xlab}`
        + `<path class="mx-a-spend" d="${area}" fill="url(#${gradId})" />`
        + `<path class="mx-l-spend" d="${path('spend')}" />`
        + `<path class="mx-l-rev" d="${path('conversion_value')}" />`
        + `</svg>`;
    }

    // ── CSV export ──────────────────────────────────────────────────────
    // Exports exactly what is on screen: same rows, same grain, same ratio
    // definitions. Nothing is fetched that the page did not already read
    // under the caller's own RLS.
    function toCsv(headers, rows) {
      const cell = (v) => {
        const s = v == null ? '' : String(v);
        return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
      };
      return [headers.map(cell).join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n');
    }

    function exportCsv() {
      const lv = level();
      const rows = visibleRows();
      // Raw numbers, not display strings -- this lands in a spreadsheet.
      const headers = [LEVEL_COL[lv], ...MEASURES.map((m) => m.label)];
      const body = rows.map((r) => [r.name, ...MEASURES.map((m) => {
        const v = r[m.key];
        return (v == null || !isFinite(v)) ? '' : Number(v);
      })]);
      const scope = [
        state.drill.platform ? (PLATFORM_LABEL[state.drill.platform] || state.drill.platform) : 'all-platforms',
        state.drill.campaignName, state.drill.adsetName,
      ].filter(Boolean).join('-').replace(/[^\w-]+/g, '_').slice(0, 60);
      const name = `silo-marketing-${LEVEL_TITLE[lv].toLowerCase().replace(/\s+/g, '-')}-${scope}-${state.start}-to-${state.end}.csv`;
      const blob = new Blob([toCsv(headers, body)], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
    }

    // ── Controls ────────────────────────────────────────────────────────
    el('mxCmp').addEventListener('change', () => { state.compare = el('mxCmp').checked; reload(); });
    el('mxExport').addEventListener('click', exportCsv);
    el('mxBody').addEventListener('click', launchLinks.onClick);
    el('mxBtnCols').addEventListener('click', () => { showAllCols = !showAllCols; renderTable(); renderDays(); });
    el('mxDayDetails').addEventListener('toggle', () => { if (el('mxDayDetails').open) renderDays(); });
    let searchTimer;
    el('mxSearch').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.search = el('mxSearch').value.trim(); renderTable(); }, 180);
    });

    // Take the drill out of the host's address bar. Returns nothing: the host
    // decides whether the dates moved and so whether a reload is owed.
    function applyUrl() {
      const d = readDrill() || {};
      state.drill = { ...emptyDrill(), platform: d.platform || null, campaignId: d.campaign || null, adsetId: d.adset || null };
      state.focusAd = d.ad || null;
      state.search = ''; el('mxSearch').value = '';
    }

    return {
      reload,
      rerender() { settleDrill(); render(); },
      applyUrl,
      level,
      // Tests and the host read these rather than reaching into the closure.
      state,
    };
  }

  global.SiloMarketingExplorer = { create };
})(window);
