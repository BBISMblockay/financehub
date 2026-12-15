# Today canvas — trend-informed UI (2025–26)

**Purpose:** Ground Today visual design in published product/UI trends and operational UX research—not one-off “vibe” mocks.  
**Companion:** `today-canvas-redesign.md` (behavior + files). **Beacon is still the component boundary.**

## What Today is in trend terms

| Trend | Source | How Today maps |
|-------|--------|----------------|
| **Conversational–canvas hybrid** (chat as support, not the stage) | [Dusted — agentic UI beyond chat](https://www.dusted.com/insights/saas-agentic-ui-design-beyond-chat-bar), [AYDesign 2026 dashboards](https://www.aydesign.ai/blog/ai-dashboard-design-trends-2026) | Ring + headline + generative **sheet** = canvas; **Ask** dock = support layer (stage 2–3, not chat-only). |
| **Summary cards before chart walls** | [AYDesign — generated summary over charts](https://www.aydesign.ai/blog/ai-dashboard-design-trends-2026) | Morning **check headline + stake/forecast** is the dashboard; loop is orientation; drill table is appendix. |
| **Inline approvals / undo as drafts** | [AYDesign — inline approvals](https://www.aydesign.ai/blog/ai-dashboard-design-trends-2026), [Generative UI ch.48](https://datagallery-lab.github.io/enterprise_agent_platform/en/part09-frontend-multimodal/en/ch48-generative-ui/) | **Prepare → review card → Approve**; marks + Leave; actions tied to capability/run ids. |
| **Agent action streams** (named steps, not spinners) | [AYDesign — action streams](https://www.aydesign.ai/blog/ai-dashboard-design-trends-2026) | Surface capability steps in prepare busy state (`tc-sheet--busy`, history), not decorative loading. |
| **Provenance + “show work”** | [Outrunly — show work](https://outrunly.com/the-end-of-dashboards-why-ai-interfaces-will-replace-b2b-analytics/), [The Avocado — algorithmic trust](https://theavocado.co/articles/predictive-ui-b2b-saas-dashboards-ai-integration/) | Each headline links to **check id / query**; drill sheet shows **drill_query** label; optional “why this” from check meta. |
| **Operational cockpit — visual calm** | [Eurofunk eOCS](https://www.eurofunk.com/en/blog/unlocking-operational-excellence-the-power-of-subtle-design-in-eocs/), [Novique — 3 a.m. glance](https://noviquelabs.com/blog/realtime-operational-dashboards) | Neutral field; **color only** for breaks, severity, primary action—not full-page gradients or chart junk. |
| **Three-tier + progressive disclosure** | [Defense C2 portfolio](https://dmitriatrash.com/portfolio/defense-dashboard), [District OS](https://www.alexvillamizar.com/district-os), [Kinetiq density principles](https://amitsalunkhe.com/ui-work/kinetiq-control-tower.html) | **Top:** live status + pulses. **Middle:** map (ring). **Bottom:** work + drill on selection—passive monitor → active incident. |
| **Density + scanability** | [Kinetiq](https://amitsalunkhe.com/ui-work/kinetiq-control-tower.html), [Linear UI redesign](https://linear.app/now/how-we-redesigned-the-linear-ui) | **IBM Plex Mono + tabular nums** for KPIs and sheet amounts; headlines in Jakarta; borders-over-shadows elevation. |
| **Compose from design system** | [Dusted](https://www.dusted.com/insights/saas-agentic-ui-design-beyond-chat-bar) | Generative UI = **Beacon-shaped** sheets/tables/buttons from declared data—not new CSS variables or one-off skins. |

## Anti-patterns (explicitly out)

| Pattern | Why it’s out |
|---------|----------------|
| **Dashboard clone** — `bcn-kpi-band`, filter bar, right task column | Legacy admin; fails summary-first and calm-operator tests. |
| **Chat-first** — empty thread as home | Blank page problem; Today starts from **read + checks**. |
| **Decorative “cool”** — mesh gradients, spinning orbits, glow for aesthetics | Not tied to severity or action; fights visual calm and Beacon restraint (see Launch Calendar steer away from ornament). |
| **Iframe host** | Deep tools stay v2 routes; canvas stays **generative + pop-out**. |
| **Color-only status** | Pair neg/warn/pos with **label + icon/dot** (accessibility + ops practice). |

## Layout contract (unchanged, trend-aligned)

1. **Ring band on top** — persistent **map** (monitoring default).  
2. **Work band below** — **summary + action** when a check/story is selected (active mode).  
3. **Drill sheet** — generative evidence (`drill_query`, records, prepare card) in the work band, not a separate app.  
4. **Ask** — fixed support entry; does not replace the canvas.

## Mock fidelity

`v2/tests/fixtures/today-redesign-mockup-modern.html` should exemplify **this doc**, not arbitrary styling. When trends and Blake’s taste conflict, **trends + Beacon** win unless Blake overrides in session.

## Verification hooks for design QA

- [ ] Breaks/severity visible without reading body copy (3 a.m. test).  
- [ ] Headline + one primary action scannable in &lt;5s (summary-first).  
- [ ] Drill/provenance label present on generative sheet.  
- [ ] No fourth KPI tile row; pulses stay compact on top line.  
- [ ] Approve is clearly a **draft commit**, not silent automation.