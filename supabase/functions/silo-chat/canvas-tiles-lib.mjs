// Beacon answers that are a dashboard: tiles on the canvas, not a paragraph.
//
// Blake, 2026-12-18: "make the reports and dashboards. work with the user don't
// direct them away" and "this should have prompted reporting canvas tiles etc,
// not just text". Mockup signed off the same day:
// https://claude.ai/artifact/6RRg7Rbo1scnMYUxn5zZk2 — a KPI row, one main
// chart, one table; every tile is a statement that already ran clean in this
// answer, re-read by the page as the reader.
//
// A tile only NAMES a result (R1, R2, ...). The statement itself comes from
// this request's own query log, never from the model, so a tile cannot carry
// SQL that did not run. A schema look-up or a probe is never a tile.

export const TILE_KINDS = ['kpi', 'line', 'bars', 'table'];
export const TILE_FORMATS = ['money', 'number', 'percent', 'ratio'];
export const TILES_MAX = 6;
export const KPI_MAX = 4;
export const NEXT_MAX = 4;

const COL = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const text = (v, n) => typeof v === 'string' ? Array.from(v.trim()).slice(0, n).join('') : '';

export const TILES_TOOL = {
  name: 'show_canvas_tiles',
  description: 'Draw this answer on the canvas as dashboard tiles. Use it whenever the person asks for a dashboard, a report, panels, a view, or several measures at once. Every tile names a result id (R1, R2, ...) of a statement that ALREADY RAN CLEAN in this answer; the page re-reads it as the person. Read from SILO reports and daily rollups, one statement per tile, shaped for the tile: a kpi reads ONE row (value column, and optionally a compare column such as last year or last period), a line or bars tile reads one row per day/week/category in order (label column + value column, compare optional), a table reads at most 12 rows. Never use a schema look-up, a row count or a null check as a tile. Lead with 2 to 4 kpi tiles (the headline figures), then ONE main chart, then one table; 6 tiles at most. A category chart with many or long names is fine: the page draws it sideways with the rest as Other. After this call, write two sentences at most: what stands out. Never send the person to a builder or another page.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['title', 'tiles'],
    properties: {
      title: { type: 'string', maxLength: 80 },
      tiles: { type: 'array', minItems: 1, maxItems: 12, items: {
        type: 'object', additionalProperties: false, required: ['result_id', 'title', 'kind'],
        properties: {
          result_id: { type: 'string', pattern: '^R[1-9][0-9]{0,2}$' },
          title: { type: 'string', maxLength: 60 },
          kind: { type: 'string', enum: TILE_KINDS },
          value: { type: 'string', maxLength: 63 },
          compare: { type: 'string', maxLength: 63 },
          label: { type: 'string', maxLength: 63 },
          format: { type: 'string', enum: TILE_FORMATS },
        },
      } },
      next: { type: 'array', maxItems: NEXT_MAX, description: 'Up to four next asks the person would make from this board, each a short label and the full ask SILO runs when pressed (e.g. "Categorize 24" -> "Categorize the 24 bank transactions waiting since August").',
        items: { type: 'object', additionalProperties: false, required: ['label', 'ask'],
          properties: { label: { type: 'string', maxLength: 40 }, ask: { type: 'string', maxLength: 300 } } } },
    },
  },
};

export const TILES_RULE = `DASHBOARDS ON THE CANVAS. When the person asks for a dashboard, a report, panels, a view, or several measures at once, build it here with show_canvas_tiles. Never say you cannot build or save a dashboard and never send them to a builder: the canvas has Save dashboard, Keep on Today and Every Monday under your tiles. Never mention those buttons or how to save, pin or schedule in your words: the person can see them.
- Read each measure from SILO's own reports (run_silo_report) or daily rollups, one statement per tile, already shaped for the tile. Never scan raw order or line tables for a trend: they time out.
- A kpi statement returns ONE row; a chart returns one row per day, week or category in order, with the comparison (last year, last period) as its own column when the person would judge by it.
- If a measure's columns turn out empty, find where SILO keeps it now before calling it missing.
- Then call show_canvas_tiles once, with up to four next asks the person would make from it (act on what stands out, add a measure, split it, compare a period), and write at most two sentences on what stands out.`;

// A statement that looks at the catalog, or reads nothing at all, is how an
// investigation finds its way. It is never something to show or keep.
export function isDiagnosticSql(sql) {
  const s = String(sql || '').replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
  if (/\b(?:information_schema|pg_catalog)\b|\bpg_(?:class|attribute|namespace|proc|views|matviews|tables|stat\w*|constraint|indexes)\b/i.test(s)) return true;
  if (!/\bfrom\b/i.test(s)) return true;
  return false;
}

// queryLog entries carry result_id + ok + sql; queriesRun holds what ran.
export function cleanTiles(input, queryLog, queriesRun) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.tiles)) return null;
  const okById = new Map();
  for (const q of queryLog || []) {
    if (q && q.ok === true && typeof q.result_id === 'string' && /^R[1-9]\d*$/.test(q.result_id)) {
      const index = Number(q.result_id.slice(1)) - 1;
      const sql = Array.isArray(queriesRun) ? queriesRun[index] : null;
      if (typeof sql === 'string' && !isDiagnosticSql(sql)) okById.set(q.result_id, { index, sql });
    }
  }
  const out = [];
  let kpis = 0;
  for (const raw of input.tiles.slice(0, 24)) {
    if (out.length >= TILES_MAX) break;
    if (!raw || typeof raw !== 'object') continue;
    const hit = okById.get(String(raw.result_id || ''));
    const kind = TILE_KINDS.includes(raw.kind) ? raw.kind : null;
    const title = text(raw.title, 60);
    if (!hit || !kind || !title) continue;
    if (kind === 'kpi' && ++kpis > KPI_MAX) continue;
    const tile = { query_index: hit.index, sql: hit.sql, title, kind };
    for (const k of ['value', 'compare', 'label']) if (typeof raw[k] === 'string' && COL.test(raw[k])) tile[k] = raw[k];
    if (TILE_FORMATS.includes(raw.format)) tile.format = raw.format;
    out.push(tile);
  }
  if (!out.length) return null;
  const order = { kpi: 0, line: 1, bars: 1, table: 2 };
  out.sort((a, b) => order[a.kind] - order[b.kind]);
  const next = (Array.isArray(input.next) ? input.next : []).map((n) => ({ label: text(n?.label, 40), ask: text(n?.ask, 300) }))
    .filter((n) => n.label && n.ask).slice(0, NEXT_MAX);
  return { title: text(input.title, 80) || 'Dashboard', tiles: out, ...(next.length ? { next } : {}) };
}

export function tilesResultText(cleaned, refused) {
  if (cleaned) {
    return JSON.stringify({
      shown: cleaned.tiles.map((t) => `${t.title} (${t.kind})`),
      ...(refused ? { left_out: refused } : {}),
      next_step: 'The tiles are on the canvas. Write at most two sentences on what stands out in the figures. Do not repeat the figures as a list, and never mention the buttons or how to save, pin or schedule it.',
    });
  }
  return JSON.stringify({
    shown: [],
    next_step: 'No tile was drawn: each tile must name the result id of a statement that ran clean in this answer and is not a schema look-up or probe. Run the measure first, then call show_canvas_tiles again.',
  });
}
