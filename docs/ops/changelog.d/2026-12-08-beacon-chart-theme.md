## 2026-12-08 — Beacon chart theme (B1)

**What was wrong.** SILO's chart palette had never been measured. Run against
the five checks that are computable from colour alone, the eight hues in
`v3/js/chart-adapter.js` failed two of them: one slot (`#77869a`) sat under the
chroma floor and read as grey rather than as an identity, and the worst
adjacent pair was ΔE 14.6 under unsimulated vision — below the floor of 15, so
full-colour readers could not reliably separate two neighbours in a legend,
before any colourblindness is considered. The cause was structural: every hue
sat at one lightness, which is exactly what collapses under a red–green
simulation, and the adapter assigns slots in series order, so neighbours in a
legend were routinely that pair.

Three more faults came out of the same place. The adapter carried its own
copies of beacon's ink and surface values and they had drifted — `ink` was
`#26303d` against beacon's `#070c10`, and in dark mode it painted a `#2b3038`
ground inside a tile that is really `#0f1519`, i.e. a visibly lighter grey box.
Markers were 7px, under the 8px floor for something a person is expected to
hover for a number. And nothing measured any of it, so a colour was picked by
eye and shipped.

**What ships.**

- **`v2/beacon-chart-theme.js`** — the one place a chart colour or a mark size
  is decided: two validated categorical palettes (light and dark, each selected
  against its own real surface, with lightness alternating slot to slot so a
  pair that converges under a simulation still separates), a single-hue
  sequential ramp, a diverging ramp with a neutral midpoint, beacon's own ink
  and rules, and the mark specs. In `v2/` because v2 pages read the same theme
  when their charts move onto the adapter (B2).
- **`scripts/check-chart-palette.mjs`**, in the Unit job — the lightness band,
  the chroma floor, colourblind separation under the Machado–Oliveira–Fernandes
  simulation, the normal-vision floor, contrast against each mode's real
  surface, and the ramps. It evaluates the theme file rather than scraping
  hexes out of it, so it measures what the browser will receive. Ten mutations
  prove each guard.
- **The reading aids, as defaults.** Up to four line series are named at their
  own ends with their latest value and the legend is dropped — identity stops
  being colour alone, which is what the contrast check leans on. A ranked bar
  goes horizontal, where a category name cannot truncate, and is shaded by one
  hue stepped by magnitude instead of N identities. Values go on the marks of a
  short series. Touching fills get a 2px surface ring. Markers are 8px.
- **`v3/js/chart-adapter.js` refuses to load without the theme.** A fallback
  copy would be a second palette for the CI check to miss, which is the failure
  this replaces.

**Measured, not asserted.** Both palettes now pass all five checks in both
modes; the worst adjacent pair is ΔE 16.7 (light) and 12.5 (dark) under the
deutan simulation, against a target of 8. The dark set passes contrast only
against the correct surface — four of its eight hues fail against the
`#2b3038` the adapter had been using.

**Where the guards are.** `scripts/check-chart-palette.mjs` (10 mutations) and
`v3/tests/unit/chart-theme.test.js` (47 assertions, 25 mutations), both looped
in CI, and both loops check HOW the run failed rather than only that it did.

Three findings came out of building it and are fixed here rather than noted.
End labels have no collision avoidance across series, so two lines finishing
close together printed over one another — they are suppressed unless every
pair is 8% of the AXIS apart, measured against an axis that includes zero.
The ramp's palest step was an invisible mark (1.14:1 on white), so the ramp
starts at the first step that clears 2:1. And a horizontal chart draws its
categories reversed, so click-to-filter and drill-through had been mapping an
ECharts click to the wrong row for any chart that went horizontal; the option
now carries the drawn order and `SiloChart.pointForClick()` reads it.
