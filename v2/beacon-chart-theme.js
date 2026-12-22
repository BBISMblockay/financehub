/* v2/beacon-chart-theme.js — Beacon's chart theme: the only place a chart
 * colour or a mark size is decided.
 *
 * Why this is its own file and not part of the chart adapter:
 *
 * 1. Two surfaces draw charts. v3's report runtime draws through
 *    `v3/js/chart-adapter.js`; v2 pages draw their own SVG today and move
 *    onto the same adapter next. A palette that lives inside the adapter
 *    cannot be read by a page that has not adopted it yet.
 * 2. `scripts/check-chart-palette.mjs` VALIDATES this file in CI — the
 *    lightness band, the chroma floor, colourblind separation under the
 *    Machado–Oliveira–Fernandes simulation, the normal-vision floor and
 *    contrast against each mode's real surface. A colour nobody measured
 *    cannot reach a chart. That check parses one file; it cannot be asked
 *    to find the palette inside 1,900 lines of option building.
 *
 * Explicit hex, NOT the beacon oklch() tokens read off :root. ECharts does
 * not just paint these strings — zrender parses them to derive hover and
 * emphasis shades, and its parser predates oklch(), so an oklch token comes
 * back null and the hover state renders transparent. Hex keeps every
 * derived state working. Every hex below is the sRGB value of the beacon
 * token it is named for, except the two categorical palettes, which are
 * chosen (see the next note) rather than taken from a token.
 */
(function (global) {
  'use strict';

  /* ── The categorical palettes ──────────────────────────────────────────
   *
   * Eight hues per mode, assigned IN ORDER and never cycled past eight (a
   * ninth series folds into "Other", which is why there is no ninth hue).
   *
   * The thing that makes these different from the set they replace:
   * **lightness alternates from slot to slot.** The old palette held every
   * hue at roughly one lightness, which is precisely what collapses under
   * red–green colour blindness — two neighbours in a legend were routinely
   * the pair a deutan reader cannot separate (measured ΔE 14.6 on the
   * normal-vision check, below the floor of 15, before any simulation).
   * Alternating lightness means that even when two hues converge under a
   * simulation, their lightness still separates them.
   *
   * Both sets pass all five checks; `npm`-free, runnable:
   *   node scripts/check-chart-palette.mjs
   *
   * Dark is SELECTED, not a flip of light. Its own steps are measured
   * against beacon's real dark surface (#0f1519 = oklch(0.19 0.013 240)),
   * which is the value --bcn-surface actually resolves to — the adapter had
   * been painting a #2b3038 ground inside that tile, i.e. a visibly lighter
   * grey box, and four of these hues fail contrast against that wrong
   * surface while all eight pass against the real one.
   *
   * Slot 0 is load-bearing: it is the single-series colour every one-measure
   * chart draws in, and the top of the sequential ramp. Moving it changes
   * every chart on every board.
   */
  const PALETTE_LIGHT = ['#0054ae', '#c18100', '#881d83', '#00a69f', '#ac0024', '#3ba946', '#5c389f', '#9d8d26'];
  const PALETTE_DARK  = ['#006cce', '#cb8a00', '#a1319b', '#00afa8', '#c92e3b', '#51b458', '#734dbe', '#a79631'];

  /* ── Ink, ground and rules ─────────────────────────────────────────────
   *
   * Each value is the sRGB of the beacon token named beside it, so a chart's
   * text is the same ink as the text above it rather than an approximation
   * of it. These had drifted: `ink` was #26303d against beacon's #070c10,
   * `grid` #e2e6eb against #d8dbde, and the dark ground was wrong outright.
   *
   * `grid` is a STRUCTURAL line (a border, a tooltip edge). `gridline` is
   * the scale behind the data and is deliberately far lighter: a gridline as
   * dark as a border competes with the series drawn over it. beacon has no
   * token for it, so it is derived one step off --bcn-border in the same hue.
   *
   * `pos`/`neg` are the directional pair — an increase and a decrease — and
   * are NOT categorical slots. A waterfall, a sparkline and the diverging
   * ramp read them; nothing reads them as "series 2".
   */
  const INK_LIGHT = {
    ink: '#070c10',        // --bcn-ink
    ink2: '#3d4348',       // --bcn-ink-2
    ink3: '#6d7277',       // --bcn-ink-3
    grid: '#d8dbde',       // --bcn-border
    gridline: '#eaedef',   // one step off --bcn-border
    surface: '#ffffff',    // --bcn-surface
    sunken: '#f2f4f5',     // --bcn-sunken
    pos: '#299236',        // --bcn-pos
    neg: '#d73337',        // --bcn-neg
    warn: '#de9300',       // --bcn-warn
    // The slice a donut's dropped tail collapses into, and any "Other".
    // Deliberately a grey: it is a remainder, not an identity.
    other: '#9ea6ab',
    // The pale end of the single-hue ramp, in slot 0's hue.
    //
    // Not the palest tint of that hue. Every step of this ramp is a MARK --
    // a bar in a ranking, a cell in a heatmap -- and a mark has to be
    // visible on its own ground. A near-white #e5f2ff is 1.14:1 against
    // white: on screen the smallest bar and the quietest heatmap cell both
    // disappear into the card. The ramp therefore starts at the first step
    // that clears 2:1, which the CI check re-measures.
    seqLow: '#94b7e3',
    // The neutral middle of the diverging ramp. A hue here would read as a
    // third direction.
    divMid: '#f2f4f5',
  };
  const INK_DARK = {
    ink: '#eff2f5',
    ink2: '#b3b8bc',
    ink3: '#81878c',
    grid: '#21272c',
    gridline: '#191f23',
    surface: '#0f1519',    // --bcn-surface in dark, the value the tile really is
    sunken: '#0b1014',
    pos: '#6ec272',
    neg: '#ff6f69',
    warn: '#eba941',
    other: '#5d646a',
    seqLow: '#124e8e',
    // In dark mode the ramp's bright end runs PAST slot 0, to a lighter tint
    // of the same hue. Slot 0 is only L 0.537 against a seqLow of 0.424,
    // which is 0.11 of lightness across the whole ramp -- the two ends of a
    // nine-step ramp would look the same. On white the ramp has room to run
    // the other way and slot 0 is the end.
    seqHigh: '#70adfb',
    divMid: '#1a1f22',
  };

  /* ── Mark specs ────────────────────────────────────────────────────────
   *
   * Held as data, not spread through the option builders, so a change is one
   * edit and a test can assert the value rather than a rendered pixel.
   *
   * `symbol` was 7px, which is under the 8px floor for a hit target a person
   * is expected to hover for a number. `ring` is the surface-coloured stroke
   * that turns overlapping marks into legible separate marks instead of one
   * blended shape — the same trick the donut and heatmap already used for
   * their gaps, applied to bars and points too.
   */
  const MARKS = {
    line: 2.25,            // stroke width
    symbol: 8,             // marker diameter — the accessibility floor
    radius: 4,             // the rounded data END, anchored to the baseline
    ring: 2,               // surface-coloured ring on overlapping marks
    barMaxWidth: 30,
    barCategoryGap: '34%',
    // Above this many points a value label per mark is a grey smear, so the
    // axis carries the scale instead. Below it, the numbers go on the marks
    // and the axis can go quiet.
    valueLabelMax: 12,
    // Up to this many series are named at their own end with their latest
    // value, and no legend is drawn: identity stops being colour alone,
    // which is the accessibility requirement, and the eye stops travelling
    // to a key and back. Past it, a legend returns.
    directLabelMax: 4,
  };

  const SANS = '"Plus Jakarta Sans", system-ui, -apple-system, sans-serif';
  const MONO = '"IBM Plex Mono", ui-monospace, monospace';

  /* ── Ramps ─────────────────────────────────────────────────────────────
   *
   * A ramp is MAGNITUDE, not identity, so it is one hue light-to-dark —
   * never the categorical palette cycled, and never a rainbow. Built here
   * rather than written out as fixed steps because the number of steps is
   * decided at draw time (a ranked bar wants one step per bar; a heatmap
   * hands ECharts two ends and lets it interpolate).
   *
   * Interpolated in OKLab, not in sRGB. A straight-line mix of two hex
   * values in sRGB passes through a muddy, desaturated middle and its
   * lightness does not progress evenly, which is exactly what makes a
   * home-made ramp look home-made.
   */
  function hexToLin(hex) {
    const h = String(hex).replace('#', '');
    const n = parseInt(h, 16);
    const f = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return [f((n >> 16) & 255), f((n >> 8) & 255), f(n & 255)];
  }
  function linToHex([r, g, b]) {
    const f = (c) => {
      const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(c, 0), 1 / 2.4) - 0.055;
      return Math.max(0, Math.min(255, Math.round(v * 255)));
    };
    return '#' + [f(r), f(g), f(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
  }
  function linToOklab([r, g, b]) {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
  }
  function oklabToLin([L, a, b]) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ];
  }

  /** `n` steps from `from` to `to`, evenly spaced in OKLab. */
  function mixSteps(from, to, n) {
    if (n <= 1) return [to];
    const a = linToOklab(hexToLin(from));
    const b = linToOklab(hexToLin(to));
    const out = [];
    for (let i = 0; i < n; i += 1) {
      const k = i / (n - 1);
      out.push(linToHex(oklabToLin([
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
      ])));
    }
    return out;
  }

  /**
   * The single-hue ramp, palest first: `n` steps from the mode's pale end up
   * up to the mode's full end. Used wherever colour carries MAGNITUDE — a
   * ranked bar, a single-sign heatmap. One hue, never the categorical
   * palette cycled and never a rainbow.
   */
  function sequential(n, dark) {
    const d = dark === undefined ? isDark() : dark;
    const ink = d ? INK_DARK : INK_LIGHT;
    const top = ink.seqHigh || (d ? PALETTE_DARK : PALETTE_LIGHT)[0];
    return mixSteps(ink.seqLow, top, n);
  }

  /**
   * The two-pole ramp for a measure that crosses zero: the decrease colour,
   * a NEUTRAL middle, the increase colour. A hue at the midpoint would read
   * as a third direction, which is why the middle is beacon's sunken grey
   * and not a blend of the two poles.
   */
  function diverging(dark) {
    const d = dark === undefined ? isDark() : dark;
    const ink = d ? INK_DARK : INK_LIGHT;
    return [ink.neg, ink.divMid, ink.pos];
  }

  /** Text drawn ON a filled mark: whichever of the two inks reads better. */
  function inkOn(fill) {
    const lum = (hex) => { const [a, b, c] = hexToLin(hex); return 0.2126 * a + 0.7152 * b + 0.0722 * c; };
    const L = lum(fill);
    const light = INK_LIGHT.surface;
    const dark = INK_LIGHT.ink;
    return (lum(light) + 0.05) / (L + 0.05) >= (L + 0.05) / (lum(dark) + 0.05) ? light : dark;
  }

  function isDark() {
    const el = global.document && global.document.documentElement;
    const attr = el && el.getAttribute ? el.getAttribute('data-theme') : null;
    if (attr === 'dark') return true;
    if (attr === 'light') return false;
    return !!(global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  /** The whole theme for the mode in force, flattened for the call sites. */
  function theme() {
    const dark = isDark();
    return {
      dark,
      palette: dark ? PALETTE_DARK : PALETTE_LIGHT,
      ...(dark ? INK_DARK : INK_LIGHT),
      marks: MARKS,
      sans: SANS,
      mono: MONO,
    };
  }

  global.BeaconChartTheme = {
    PALETTE_LIGHT, PALETTE_DARK, INK_LIGHT, INK_DARK, MARKS, SANS, MONO,
    isDark, theme, sequential, diverging, mixSteps, inkOn,
  };
})(typeof window !== 'undefined' ? window : globalThis);
