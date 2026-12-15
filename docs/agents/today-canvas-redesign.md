# Today canvas — Beacon morph redesign (agent brief)

**Status:** design target agreed; implementation not started on `main` as of 2026-12-15.  
**Live page:** `v2/today.html` → `today-canvas.js`, `today-loop.js`, `today-stages.js`, `today-canvas.css`.  
**Visual mockup (interactive):** `v2/tests/fixtures/today-redesign-mockup.html` (open via static server under `v2/`).

## User outcome

Keep the **product model** (stake-ranked checks, one screen morph, business loop, area zoom, story open,
Prepare / Approve / Leave, pulses, In motion, Ask). Change the **treatment** so Today reads like other Beacon ops
pages (Schedules, projections), not an orbit poster.

## Non‑negotiables

1. **Unified morphing UI** — one stage surface reflows between rest, story open, and area zoom. **No `bcn-tabs`**
   for navigation and no route changes between states.
2. **Beacon only** — `bcn-header`, `bcn-kpi-band`, `bcn-filter-bar`, `bcn-card`, `bcn-table`, `bcn-btn`, `bcn-pill`.
   No new CSS variables, no `alert()`.
3. **Preserve behavior** — same data paths (`chat_run_readonly_query`, `silo_today_*`, action capabilities/history).
   Re-read `today-canvas.js` `render()` / `openStory()` / `S.focus` / `tc-stage--story` / `tc-stage--area` before
   restructuring DOM.
4. **RLS unchanged** — frontend-only unless Blake approves a migration in session.
5. **Separate from Schedules** — do not mix with open Schedules PRs.

## Morph model (match mockup + existing JS)

| State | DOM / classes (today) | Target visual |
|-------|------------------------|---------------|
| **Rest** | Headline (`tc-top`), chip `tc-rail`, full `tc-map` | KPI band for pulses; filter meta; **one** main `bcn-card` stage: lead copy + record tiles + loop locator foot (thin ellipse, one stressed node, calm dots). In motion stays right column. |
| **Story** | `tc-stage--story`, `tc-back` + `tc-rail`, `tc-stories--one`; map hidden today | Same card: lead block collapses; **back pill + horizontal chip rail** (existing `tc-chip`, not tabs); story body + evidence table grows; loop **shrinks** to wayfinding strip (prefer morph over `display:none` if layout allows). |
| **Area zoom** | `tc-stage--area`, `loopPanel()` + inner stages | Loop region cross-fades to inner loop SVG (`today-stages.js`); **← All areas** on loop (`tc-map-back` pattern); lead/rail still in stage head. |

Use **`::view-transition-old/new(root)`** where already wired; respect `prefers-reduced-motion`.

## Remove or demote

- Full-size orbit poster: thick ring, animated dashed wires, hub typography, map legend chrome.
- `tc-pulse` custom grid → **`bcn-kpi-band`** (values in ink; deltas pos/neg).
- 32px headline-as-button competing with cards → lead inside card; headline still opens story (button or clear hit target).
- Triple ranking (headline + chips + huge nodes all shouting) → **one loud lead**; loop is locator only at rest.
- Fixed bottom-right `tc-banners` clutter → prefer **sticky Ask bar** (`bcn-field` + Send) for prompts; keep banners only if product requires.

## Files (expected touch)

| File | Role |
|------|------|
| `v2/today.html` | Shell: optional KPI/filter placement if moved out of canvas JS |
| `v2/today-canvas.css` | Most layout/morph CSS; demote `tc-map` ornament |
| `v2/today-canvas.js` | Stage DOM structure, mount points `[data-stage]`, keep state machine |
| `v2/today-loop.js` | Simpler SVG / node sizes if needed |
| `v2/today-stages.js` | Area zoom visuals |
| `v2/tests/browser/*today*` | Update selectors; add morph smoke if cheap |

## Verification

- `node v2/tests/browser/accounting-specialist-design.test.js` (Today inventory if listed).
- Any `today` workflow tests in `v2/tests/browser/`.
- Manual: rest → open story from headline → back → click Stock on loop → area zoom → back.

## Working method

Follow `docs/agents/working-method.md` preflight (call sites, partial failure, tests) before large DOM moves.
Use `/steward` when opening the implementation PR.

## Mockup states

The fixture HTML exposes `data-state="rest|story|focus"` for design review only. Production uses the existing
`S.view` / `S.focus` state, not a mock toolbar.