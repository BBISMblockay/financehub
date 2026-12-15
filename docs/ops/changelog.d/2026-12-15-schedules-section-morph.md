## Schedules — section layouts that morph with the work

- **Unscheduled payments** render as a card queue instead of a wide table; **catch-up** work uses month-range cards with per-schedule post actions. The **register** sections stay tabular for scanability.
- Sections **emphasize** payment queue or catch-up when that work exists (`sc-sec--focus`), and the register tightens when neither queue has items.
- Browser workflow tests updated for the new DOM; `schedules.js` cache pin refreshed.