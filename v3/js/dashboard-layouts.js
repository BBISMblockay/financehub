/* Ready-made arrangements for a dashboard: Lead, Grid and Story.
 *
 * Pure geometry on the same 12 columns GridStack uses. A layout moves and
 * sizes the tiles a board already has; it never adds, removes or reorders
 * content across a section, and every tile keeps its place in reading order
 * apart from KPIs, which gather at the top of their section.
 */
'use strict';
(function (global) {
  const LAYOUTS = [
    { id: 'lead', label: 'Lead', icon: '<path d="M0 0h20v3H0zM0 5h13v10H0zM15 5h5v10h-5z"/>' },
    { id: 'grid', label: 'Grid', icon: '<path d="M0 0h20v3H0zM0 5h9v4H0zM11 5h9v4h-9zM0 11h9v4H0zM11 11h9v4h-9z"/>' },
    { id: 'story', label: 'Story', icon: '<path d="M0 0h20v3H0zM0 5h20v4H0zM0 11h20v4H0z"/>' },
  ];

  // Tiles that read across, so they take the wide half of an uneven pair.
  const WIDE = new Set(['table', 'matrix', 'heatmap', 'waterfall', 'combo', 'answer']);
  // Tiles that list rows, so they need the taller row to show enough of them.
  const ROWS = new Set(['table', 'matrix']);
  // A table with more columns than this hides most of them in part of a row.
  const HALF_ROW_COLUMNS = 5;
  // Left on "every column" with no rows to count, it may turn out wide.
  const columnsOf = (w) => ((w.visual_config || {}).columns || []).length || w.column_count || Infinity;
  const needsRow = (w) => w.visual_type === 'table' && columnsOf(w) > HALF_ROW_COLUMNS;
  const isWide = (w) => WIDE.has(w.visual_type) || !!(w.visual_config || {}).split;

  /** Split `n` tiles into rows of at most `max`, never leaving one alone when it can be avoided. */
  function chunk(n, max) {
    const out = [];
    let left = n;
    while (left > 0) {
      const take = left === max + 1 && max > 2 ? Math.ceil(left / 2) : Math.min(max, left);
      out.push(take);
      left -= take;
    }
    return out;
  }

  /** Rows of tile widths for one section's tiles, KPIs aside. */
  function rowsFor(kind, tiles, first) {
    const at = tiles.findIndex(needsRow);
    if (at < 0) return shareRows(kind, tiles, first);
    return shareRows(kind, tiles.slice(0, at), first).concat([[12]], rowsFor(kind, tiles.slice(at + 1), false));
  }

  /** The same for a run of tiles that can sit beside each other. */
  function shareRows(kind, tiles, first) {
    const n = tiles.length;
    if (!n) return [];
    if (kind === 'story') return tiles.map(() => [12]);
    if (kind === 'grid') return chunk(n, 2).map((c) => (c === 2 ? [6, 6] : [12]));
    if (n === 1) return [[12]];
    const even = (count) => chunk(count, 3).map((c) => Array(c).fill(12 / c));
    // One uneven row, at the top. Below it every row splits evenly, so the
    // gaps between tiles line up down the page.
    if (!first) return even(n);
    const lead = isWide(tiles[1]) && !isWide(tiles[0]) ? [5, 7] : [7, 5];
    return [lead].concat(even(n - 2));
  }

  /**
   * @param {Array} widgets   the board's tiles. A table that lists no columns of
   *                          its own says how many it draws in column_count
   * @param {Map} geometry    id -> {x,y,w,h}, as the runtime reports it
   * @param {string} kind     'lead' | 'grid' | 'story'
   * @returns {Map} id -> {x,y,w,h}
   */
  function arrange(widgets, geometry, kind) {
    const at = (w) => geometry.get(String(w.id)) || w.layout || {};
    const ordered = widgets.slice().sort((a, b) => (at(a).y || 0) - (at(b).y || 0)
      || (at(a).x || 0) - (at(b).x || 0) || (a.sort_order || 0) - (b.sort_order || 0));

    const blocks = [{ section: null, tiles: [] }];
    for (const w of ordered) {
      if (w.visual_type === 'section') blocks.push({ section: w, tiles: [] });
      else blocks[blocks.length - 1].tiles.push(w);
    }

    const out = new Map();
    let y = 0;
    const placeRow = (tiles, widths, h) => {
      let x = 0;
      tiles.forEach((w, i) => { out.set(String(w.id), { x, y, w: widths[i], h }); x += widths[i]; });
      y += h;
    };
    let first = true;
    for (const b of blocks) {
      if (b.section) placeRow([b.section], [12], 1);
      const kpis = b.tiles.filter((w) => w.visual_type === 'kpi');
      const rest = b.tiles.filter((w) => w.visual_type !== 'kpi');
      let k = 0;
      for (const c of chunk(kpis.length, 4)) { placeRow(kpis.slice(k, k + c), Array(c).fill(12 / c), 2); k += c; }
      let r = 0;
      rowsFor(kind, rest, first).forEach((widths, i) => {
        const row = rest.slice(r, r + widths.length);
        const tall = kind === 'story' || (kind === 'lead' && first && i === 0) || row.some((w) => ROWS.has(w.visual_type));
        placeRow(row, widths, tall ? 5 : 4);
        r += widths.length;
      });
      if (rest.length) first = false;
    }
    return out;
  }

  global.SiloDashboardLayouts = { LAYOUTS, arrange };
})(window);
