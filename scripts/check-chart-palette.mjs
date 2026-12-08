#!/usr/bin/env node
/* check-chart-palette.mjs — measure Beacon's chart palettes, so a colour
 * nobody measured cannot reach a chart.
 *
 * Reads the two categorical palettes and the two surfaces OUT OF
 * `v2/beacon-chart-theme.js` (the file, not a copy of its values) and runs
 * the five checks that are computable from colour alone:
 *
 *   1. Lightness band      OKLCH L inside the mode's band
 *   2. Chroma floor        OKLCH C >= 0.10 — below it a hue reads as grey
 *   3. CVD separation      OKLab ΔE×100 between ADJACENT slots under the
 *                          Machado–Oliveira–Fernandes (2009) protan and
 *                          deutan simulations at severity 1.0; tritan
 *                          reported. Adjacent, because the adapter assigns
 *                          slots in order, so neighbours are the pair a
 *                          reader actually has to separate.
 *   4. Normal-vision floor worst adjacent ΔE under unsimulated vision. A
 *                          hard gate: full-colour readers have to be able
 *                          to tell neighbours apart too, and no amount of
 *                          direct labelling excuses failing it.
 *   5. Contrast vs surface WCAG ratio of each hue against that mode's REAL
 *                          surface — which is why the surfaces are read
 *                          from the theme rather than assumed: four of the
 *                          dark hues fail against the wrong ground and all
 *                          eight pass against the right one.
 *
 * The colour maths is ported from the data-visualisation reference
 * validator; the thresholds are its thresholds. Exit 1 on any FAIL.
 * A sub-3:1 contrast is a WARN, not a failure: it is legal where the chart
 * carries visible labels or a table view, which the adapter now does by
 * default for up to four series. Everything else is a hard gate.
 *
 * Run: node scripts/check-chart-palette.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const THEME_FILE = path.join(ROOT, 'v2', 'beacon-chart-theme.js');

const BAND = { light: [0.43, 0.78], dark: [0.48, 0.70] };
const CHROMA_FLOOR = 0.10;
const CVD_TARGET = 8.0;
const CVD_FLOOR = 6.0;
const NORMAL_FLOOR = 15.0;
const CONTRAST_MIN = 3.0;

const MACHADO = {
  protan: [[0.152286, 1.052583, -0.204868],
           [0.114503, 0.786281, 0.099216],
           [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968],
           [0.280085, 0.672501, 0.047413],
           [-0.011820, 0.042940, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779],
           [-0.078411, 0.930809, 0.147602],
           [0.004733, 0.691367, 0.303900]],
};

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const hex2srgb = (h) => [0, 2, 4].map((i) => parseInt(h.replace('#', '').slice(i, i + 2), 16) / 255);
const s2lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lin = (h) => hex2srgb(h).map(s2lin);
const relLum = (h) => { const [r, g, b] = lin(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => {
  const [hi, lo] = [relLum(a), relLum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
function oklabFromLin([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}
const oklch = (h) => { const [L, a, b] = oklabFromLin(lin(h)); return [L, Math.hypot(a, b)]; };
function simulate(h, kind) {
  const [r, g, b] = lin(h);
  const M = MACHADO[kind];
  const cl = (c) => Math.max(0, Math.min(1, c));
  return [cl(M[0][0] * r + M[0][1] * g + M[0][2] * b),
          cl(M[1][0] * r + M[1][1] * g + M[1][2] * b),
          cl(M[2][0] * r + M[2][1] * g + M[2][2] * b)];
}
function deltaE(h1, h2, kind) {
  const a = oklabFromLin(kind ? simulate(h1, kind) : lin(h1));
  const b = oklabFromLin(kind ? simulate(h2, kind) : lin(h2));
  return 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/* The theme file is a browser IIFE, not a module, so it is evaluated against
 * a stand-in global rather than imported. Evaluating it — rather than
 * regex-scraping the hexes out of the source — is the point: this check then
 * measures what the browser will actually receive, including anything a
 * future edit computes rather than writes literally. */
function loadTheme() {
  const src = fs.readFileSync(THEME_FILE, 'utf8');
  const g = { document: { documentElement: { getAttribute: () => 'light' } }, matchMedia: null };
  g.window = g;
  g.globalThis = g;
  // eslint-disable-next-line no-new-func
  new Function('window', 'globalThis', 'document', src)(g, g, g.document);
  const T = g.BeaconChartTheme;
  if (!T) throw new Error(`${THEME_FILE} did not define BeaconChartTheme`);
  return T;
}

function checkPalette(name, palette, surface) {
  const rows = [];
  let failed = false;

  const bad = palette.filter((c) => !HEX_RE.test(c));
  if (bad.length) {
    // Without this, parseInt turns a malformed value into NaN and every
    // check below passes vacuously — the run would fail OPEN.
    rows.push(['FAIL', 'Hex form', `not 6-digit hex: ${bad.join(', ')}`]);
    return { rows, failed: true };
  }

  const [lo, hi] = BAND[name];
  const off = palette.filter((c) => { const L = oklch(c)[0]; return L < lo || L > hi; })
    .map((c) => `${c} L${oklch(c)[0].toFixed(3)}`);
  if (off.length) failed = true;
  rows.push([off.length ? 'FAIL' : 'PASS', 'Lightness band',
    off.length ? `outside L ${lo}–${hi}: ${off.join(', ')}` : `all ${palette.length} inside L ${lo}–${hi}`]);

  const grey = palette.filter((c) => oklch(c)[1] < CHROMA_FLOOR).map((c) => `${c} C${oklch(c)[1].toFixed(3)}`);
  if (grey.length) failed = true;
  rows.push([grey.length ? 'FAIL' : 'PASS', 'Chroma floor',
    grey.length ? `reads grey: ${grey.join(', ')}` : `all ${palette.length} >= ${CHROMA_FLOOR}`]);

  const pairs = palette.slice(0, -1).map((_, i) => [i, i + 1]);
  let worst = null;
  for (const kind of ['protan', 'deutan']) {
    for (const [i, j] of pairs) {
      const d = deltaE(palette[i], palette[j], kind);
      if (!worst || d < worst[0]) worst = [d, kind, palette[i], palette[j]];
    }
  }
  const tritan = Math.min(...pairs.map(([i, j]) => deltaE(palette[i], palette[j], 'tritan')));
  const wd = worst[0];
  const cvd = wd >= CVD_TARGET ? 'PASS' : wd >= CVD_FLOOR ? 'WARN' : 'FAIL';
  if (cvd === 'FAIL') failed = true;
  rows.push([cvd, 'CVD separation',
    `worst adjacent ${worst[2]}↔${worst[3]} ΔE ${wd.toFixed(1)} (${worst[1]}) · tritan ${tritan.toFixed(1)}`]);

  let nworst = null;
  for (const [i, j] of pairs) {
    const d = deltaE(palette[i], palette[j]);
    if (!nworst || d < nworst[0]) nworst = [d, palette[i], palette[j]];
  }
  const nd = nworst[0];
  if (nd < NORMAL_FLOOR) failed = true;
  rows.push([nd < NORMAL_FLOOR ? 'FAIL' : 'PASS', 'Normal-vision floor',
    `worst adjacent ${nworst[1]}↔${nworst[2]} ΔE ${nd.toFixed(1)}`
      + (nd < NORMAL_FLOOR ? ` — below ${NORMAL_FLOOR}` : '')]);

  const dim = palette.filter((c) => contrast(c, surface) < CONTRAST_MIN)
    .map((c) => `${c} ${contrast(c, surface).toFixed(2)}:1`);
  rows.push([dim.length ? 'WARN' : 'PASS', `Contrast vs ${surface}`,
    dim.length ? `below ${CONTRAST_MIN}:1, needs visible labels or a table view: ${dim.join(', ')}`
      : `all ${palette.length} >= ${CONTRAST_MIN}:1`]);

  return { rows, failed };
}

/* A ramp carries MAGNITUDE, so its one measurable property is that it
 * progresses: lightness has to move in one direction, step after step, or a
 * reader cannot order two steps by looking at them. The second check is that
 * the palest step of a ramp whose steps are BARS is still a bar you can see
 * — the failure that sent the ranking ramp's pale end up four steps.
 */
const ORDINAL_MIN_DL = 0.06;     // OKLCH L between adjacent steps of a SCALE
const ORDINAL_MIN_SPAN = 0.18;   // OKLCH L from one end of a ramp to the other
const ORDINAL_LIGHT_FLOOR = 2.0; // WCAG of the palest step vs the surface

function checkRamp(name, steps, surface, { visibleSteps, perStep }) {
  const rows = [];
  let failed = false;

  const bad = steps.filter((c) => !HEX_RE.test(c));
  if (bad.length) {
    rows.push(['FAIL', 'Hex form', `not 6-digit hex: ${bad.join(', ')}`]);
    return { rows, failed: true };
  }

  /* The direction is the MODE's, not a constant: on white a ramp runs from
   * a pale step down to a saturated dark one, and on a dark ground it runs
   * the other way, from a near-ground step up to a bright one. What the
   * check cares about is that it never turns back on itself — a ramp that
   * rises, dips and rises again has two steps a reader cannot order. */
  const ls = steps.map((c) => oklch(c)[0]);
  const rising = ls[ls.length - 1] > ls[0];
  let monotonic = true;
  let minStep = Infinity;
  for (let i = 1; i < ls.length; i += 1) {
    const d = ls[i] - ls[i - 1];
    if (rising ? d <= 0 : d >= 0) monotonic = false;
    minStep = Math.min(minStep, Math.abs(d));
  }
  /* The per-step floor applies to a ramp read as a SCALE — a heatmap's
   * legend, where a reader maps a colour back to a value and two steps that
   * close are two values they cannot separate.
   *
   * It does NOT apply to a ranking. Colour there reinforces an order that
   * position and the printed value already give; no single hue separates
   * twenty bars anywhere, and demanding it would only push the ramp into
   * hues that are no longer one hue. What a ranking owes the reader is that
   * its two ENDS are plainly different and that it never turns back. */
  const span = Math.abs(ls[ls.length - 1] - ls[0]);
  const tooClose = perStep ? minStep < ORDINAL_MIN_DL : span < ORDINAL_MIN_SPAN;
  if (!monotonic || tooClose) failed = true;
  rows.push([(!monotonic || tooClose) ? 'FAIL' : 'PASS', 'Lightness progresses',
    !monotonic ? `lightness does not ${rising ? 'rise' : 'fall'} step after step`
      : tooClose ? (perStep ? `closest pair ΔL ${minStep.toFixed(3)} < ${ORDINAL_MIN_DL}`
        : `end to end ΔL ${span.toFixed(3)} < ${ORDINAL_MIN_SPAN}`)
        : `${steps.length} steps, end to end ΔL ${span.toFixed(3)}`
          + (perStep ? `, closest pair ΔL ${minStep.toFixed(3)}` : '')]);

  if (visibleSteps) {
    const pale = steps[0];
    const c = contrast(pale, surface);
    if (c < ORDINAL_LIGHT_FLOOR) failed = true;
    rows.push([c < ORDINAL_LIGHT_FLOOR ? 'FAIL' : 'PASS', 'Palest step visible',
      `${pale} ${c.toFixed(2)}:1 vs ${surface}`
        + (c < ORDINAL_LIGHT_FLOOR ? ` — below ${ORDINAL_LIGHT_FLOOR}:1, an invisible bar` : '')]);
  }

  return { rows, failed };
}

/* The diverging ramp's one rule: the midpoint is NEUTRAL. A hue there reads
 * as a third direction, which is the whole reason a diverging ramp is two
 * hues and not three. */
function checkDiverging(steps) {
  const rows = [];
  let failed = false;
  if (steps.length !== 3) {
    rows.push(['FAIL', 'Diverging shape', `expected 3 steps, got ${steps.length}`]);
    return { rows, failed: true };
  }
  const [, mid] = steps;
  const c = oklch(mid)[1];
  if (c >= CHROMA_FLOOR) failed = true;
  rows.push([c >= CHROMA_FLOOR ? 'FAIL' : 'PASS', 'Neutral midpoint',
    `${mid} C${c.toFixed(3)}`
      + (c >= CHROMA_FLOOR ? ` — a hue at the midpoint reads as a third direction` : '')]);
  return { rows, failed };
}

/* Mutation hooks, the same stance as scripts/check-shared-fragments.mjs: a
 * guard nobody has watched fail is a guard nobody knows works. Each name
 * breaks exactly ONE check; the Unit job runs them all and fails if any of
 * them still passes. They are applied to the loaded theme, after the file
 * has been read, so no mutation can touch what ships. */
const MUTATIONS = {
  // Every hue at one lightness -- the defect in the palette this replaces.
  flatlightness: (T) => { T.PALETTE_LIGHT = ['#3d63dd', '#12a67a', '#e07f2e', '#7f5ad0', '#d24d68', '#0f92ab', '#a4842c', '#77869a']; },
  // A slot with no chroma left reads as grey, so it is not an identity.
  greyslot: (T) => { T.PALETTE_LIGHT = [...T.PALETTE_LIGHT.slice(0, 7), '#8a8f94']; },
  // A slot outside the mode's lightness band.
  offband: (T) => { T.PALETTE_LIGHT = ['#cfe3ff', ...T.PALETTE_LIGHT.slice(1)]; },
  // Two neighbours a full-colour reader cannot separate.
  nearpair: (T) => { T.PALETTE_LIGHT = [T.PALETTE_LIGHT[0], '#0a58b4', ...T.PALETTE_LIGHT.slice(2)]; },
  // A malformed value: unguarded, parseInt makes it NaN and every check
  // passes vacuously -- the run would fail OPEN.
  badhex: (T) => { T.PALETTE_LIGHT = [...T.PALETTE_LIGHT.slice(0, 7), 'blue']; },
  // Dark short of a slot: the adapter picks by series index without
  // consulting the mode, so a series would change hue when the theme flipped.
  slotcount: (T) => { T.PALETTE_DARK = T.PALETTE_DARK.slice(0, 7); },
  // A scale whose steps are too close to map back to a value.
  flatramp: (T) => { T.sequential = (n, dark) => T.mixSteps(dark ? '#0962b8' : '#2a68b9', (dark ? T.PALETTE_DARK : T.PALETTE_LIGHT)[0], n); },
  // A ramp that turns back on itself has two steps nobody can order.
  rampturns: (T) => {
    const base = T.sequential;
    T.sequential = (n, dark) => { const r = base(n, dark); const o = r.slice(); o[2] = r[0]; return o; };
  },
  // A ranking started at the heatmap ramp's pale end: a bar you cannot see.
  invisiblerank: (T) => {
    const base = T.sequential;
    T.sequential = (n, dark) => [dark ? '#111f2e' : '#e5f2ff', ...base(n, dark).slice(1)];
  },
  // A hue at the diverging midpoint reads as a third direction.
  huemid: (T) => { T.diverging = (dark) => [dark ? T.INK_DARK.neg : T.INK_LIGHT.neg, '#c18100', dark ? T.INK_DARK.pos : T.INK_LIGHT.pos]; },
};

function main() {
  const T = loadTheme();
  const mut = process.env.CHART_PALETTE_MUTATION;
  if (mut) {
    if (!MUTATIONS[mut]) {
      console.log(`unknown CHART_PALETTE_MUTATION ${mut}`);
      process.exit(2);
    }
    console.log(`!! mutation ${mut} applied -- this run is EXPECTED to fail`);
    MUTATIONS[mut](T);
  }
  const modes = [
    ['light', T.PALETTE_LIGHT, T.INK_LIGHT.surface],
    ['dark', T.PALETTE_DARK, T.INK_DARK.surface],
  ];
  let failed = false;
  for (const [name, palette, surface] of modes) {
    if (!Array.isArray(palette) || !palette.length) {
      console.log(`FAIL  ${name}: no palette`);
      failed = true;
      continue;
    }
    // Both palettes must offer the SAME number of slots. The adapter picks a
    // slot by series index without consulting the mode, so a shorter dark
    // palette would wrap to a different hue in dark than in light — the same
    // series would change identity when the theme flipped.
    console.log(`\n── ${name} · ${palette.length} slots on ${surface} ──`);
    const { rows, failed: f } = checkPalette(name, palette, surface);
    failed = failed || f;
    for (const [state, check, detail] of rows) {
      console.log(`  [${state}] ${check.padEnd(22)} ${detail}`);
    }
  }
  for (const [name, dark, surface] of [['light', false, T.INK_LIGHT.surface], ['dark', true, T.INK_DARK.surface]]) {
    const ramps = [
      // Five steps is what a heatmap's legend shows, so that is the number
      // the per-step floor is measured at.
      [`${name} sequential, as a scale`, T.sequential(5, dark), { visibleSteps: true, perStep: true }],
      // Nine is a long ranking. No single hue separates nine steps anywhere,
      // and colour there only reinforces an order that position and the
      // printed value already give -- so what it owes the reader is two ends
      // that are plainly different and a ramp that never turns back.
      [`${name} sequential, as a ranking`, T.sequential(9, dark), { visibleSteps: true, perStep: false }],
    ];
    for (const [label, steps, opts] of ramps) {
      console.log(`\n── ${label} ──`);
      const { rows, failed: f } = checkRamp(label, steps, surface, opts);
      failed = failed || f;
      for (const [state, check, detail] of rows) console.log(`  [${state}] ${check.padEnd(22)} ${detail}`);
    }
    console.log(`\n── ${name} diverging ──`);
    const { rows, failed: f } = checkDiverging(T.diverging(dark));
    failed = failed || f;
    for (const [state, check, detail] of rows) console.log(`  [${state}] ${check.padEnd(22)} ${detail}`);
  }

  if (T.PALETTE_LIGHT.length !== T.PALETTE_DARK.length) {
    console.log(`\nFAIL  slot counts differ: light ${T.PALETTE_LIGHT.length}, dark ${T.PALETTE_DARK.length}`);
    failed = true;
  }
  console.log(failed ? '\nchart palette: FAILED' : '\nchart palette: all checks pass');
  process.exit(failed ? 1 : 0);
}

main();
