# Today canvas — Beacon morph redesign (agent brief)

**Status:** design target updated 2026-12-15 (no iframe work pane).  
**Live page:** `v2/today.html` → `today-canvas.js`, `today-loop.js`, `today-stages.js`, `today-canvas.css`.  
**Trend basis (read first):** `docs/agents/today-canvas-design-trends.md` — maps 2025–26 agentic/ops UI research to Today; anti-patterns for vibe-only mocks.

**Visual mockup (interactive):** `v2/tests/fixtures/today-redesign-mockup-modern.html` — three-tier ops layout, summary-first, provenance, show-work drill, prepare stream. Legacy `today-redesign-mockup.html` is deprecated.

## User outcome

**Today is the operating station** — one unified **generative canvas** where checks, record cards, evidence shapes,
and **Prepare / Approve / Leave** do the work. The other ~90 v2 tools are not copied and not iframed into Today; they
remain full apps for deep edits. The canvas grows from **declared data** (`silo_today_checks`, `silo_record_types`,
`silo_action_capabilities`, marks, pulses) — the same model as the file header in `today-canvas.js`.

Keep stake-ranked read, one-screen morph, business loop, area zoom, story open, Ask. **Modern canvas** — one surface, ring map on top, generative work below (#1716); not legacy dashboard chrome (no KPI tile strip, no right-hand task column, no iframe host).

## Generative canvas (not iframe hosting)

| Layer | What it is |
|-------|------------|
| **Read** | Check SELECTs → headline, stake, forecast, `records[]`, shape columns → `bcn-table` / SVG viz / record tiles |
| **Orient** | Loop locator + area zoom (`today-loop.js`, `today-stages.js`, inner stages list) |
| **Act** | **Prepare** → `silo-action-run` draft card in-page; **Approve** runs it; **Leave** → marks; loop/stage actions where listed |
| **Deep tool** | `open_href` when present: **pop out** (`target=_blank`) or plain navigation — **not** an in-canvas iframe work pane |

**“90 pages of SILO inside”** means: anything a check can name (records, capabilities, follow-up queries, area loops)
surfaces **on the canvas** as the declarations expand — not that every HTML page is embedded. New capability = new
check / record type / action row, not a new iframe target.

### Explicit non-goals

- **No `S.workHref` / `tc-stage--work` iframe dock** — do not treat `pages/embed.js` + `tool-shell` as the station pattern.
- **No `bcn-tabs`** for morph navigation.
- Do not rebuild Schedules, PO builder, JE composer UI inside Today; link out when the declared action cannot be done from capabilities.

## Non‑negotiables

1. **Unified morphing UI** — one stage reflows: rest · story · area zoom (and future **generative deepen** states that
   still render from check/action data, e.g. expanded draft review — not a foreign page).
2. **Beacon only** — existing tokens/components (`bcn-table`, `bcn-btn`, `tc-sheet`, etc.); avoid cloning Schedules-style **KPI band + filter bar** on Today.
3. **Preserve behavior** — `chat_run_readonly_query`, `silo_today_*`, action history; read `render()` / `go()` / `prepare()` before DOM moves.
4. **RLS unchanged** — frontend unless Blake approves a migration in session.
5. **Separate from Schedules** PRs.

## Morph model

| State | Target visual |
|-------|----------------|
| **Rest** | Compact live line + inline pulses; **ring band** fills upper canvas; headline + primary press teaser in lower work band |
| **Story / drill** | Ring dims (map, not poster); chip rail optional; **headline + actions left**, generative **sheet** right (`drill_query`, prepare/approve) |
| **Area zoom** | Inner loop in ring band; stuck records / stage strip in work band (`loopPanel` / stages) |
| **Generative deepen** | Draft card and capability output in the work band — from `prepare()` / marks; pop-out only when `open_href` names a full v2 tool |

Use **`::view-transition-old/new`** where wired; respect `prefers-reduced-motion`.

## Remove or demote

- Orbit poster chrome (thick ring, animated wires, hub poster type).
- `bcn-kpi-band` / `bcn-filter-bar` clones (legacy admin look).
- Right-hand **In motion** column (use in-band prepare/approve + command dock instead).
- Triple ranking (headline + chips + huge nodes).
- **Iframe work pane** (if landed on a branch, remove in favor of generative + pop-out links).

## Files

| File | Role |
|------|------|
| `v2/today-canvas.js` | Stage morph, shapes, records, prepare/approve, links |
| `v2/today-canvas.css` | Beacon morph layout |
| `v2/today-loop.js`, `v2/today-stages.js` | Locator + area loops |
| `v2/tests/browser/*today*` | Workflows |

## Verification

- `today-canvas.test.js`, `today-pulse.test.js`, `today-stages.test.js`
- Manual: story → Prepare shows draft on canvas → Approve; `open_href` opens new tab, does not iframe

## Working method

`docs/agents/working-method.md` preflight; `/steward` for PRs.

## Mockup

Fixture `data-state` previews are visual only. **Work** preview in the HTML fixture should show **generative action /
draft on canvas**, not an iframe placeholder.