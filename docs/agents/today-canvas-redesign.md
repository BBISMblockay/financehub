# Today canvas — Beacon morph redesign (agent brief)

**Status:** design target agreed; implementation not started on `main` as of 2026-12-15.  
**Live page:** `v2/today.html` → `today-canvas.js`, `today-loop.js`, `today-stages.js`, `today-canvas.css`.  
**Visual mockup (interactive):** `v2/tests/fixtures/today-redesign-mockup.html` (open via static server under `v2/`).

## User outcome

**Today is the operating station** — one unified canvas where the morning read, the business loop, stories, and
**the rest of SILO appear as needed**. You are not building “another dashboard”; you are giving people a single place
to see what matters and **do the work** (Prepare / Approve / Leave) without treating the other ~90 v2 tools as a
separate universe.

Keep the **product model** (stake-ranked checks, one-screen morph, area zoom, story open, pulses, In motion, Ask).
Checks and areas already declare **`open_href`** (validated `/v2/...html` only — see `HREF_OK` in `today-canvas.js`).
Change the **treatment** so the station reads like Beacon ops (Schedules, projections), not an orbit poster.

### SILO inside the canvas (not a tab strip)

| Layer | What it is |
|-------|------------|
| **Read** | Checks + shapes (`chat_run_readonly_query`) — evidence tables, record cards, stakes |
| **Orient** | Loop locator + area zoom (`today-loop.js`, `today-stages.js`) |
| **Act** | `silo-action-run` drafts / approvals (unchanged) |
| **Work** | When a check or area names `open_href`, the **full v2 page docks in the station** (work pane), not only a top-level navigation |

**Work pane pattern (target):**

1. User opens story or taps **Open in {pageName} →** (already rendered from `open_href` + `pageName()` via `SiloNav`).
2. Stage morphs to **work** state: chip rail + slim context header stay; story evidence can collapse; **center pane =
   same-origin iframe** with `?embed=1` (see `pages/embed.js`, `tool-shell.js` `embedSrc()`).
3. **Pop out** opens the href in a full tab; **back** returns to story or business morph — still no `bcn-tabs`, no route
   change on `today.html` itself.
4. Pages that lack `embed.js` in `<head>` should gain it when they are common `open_href` targets (incremental; do not
   fork page logic).

Do **not** duplicate Schedules, PO builder, JE composer, etc. inside Today — **host** them. RLS stays on the embedded
page’s own Supabase session (same tab, same auth).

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
| **Work** | Today: `location.href = open_href` on buttons | **Work pane** inside the morph card: iframe `open_href` + `embed=1`; header shows `pageName(href)` + Pop out / Back to story. In motion + Ask bar remain. |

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

The fixture HTML exposes `data-state="rest|story|focus|work"` for design review only. Production should add a work
state (e.g. `S.workHref`) alongside `S.view` / `S.focus`, not a mock toolbar.