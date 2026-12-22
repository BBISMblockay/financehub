## 2026-12-22 — SILO builds: fixes from the first live test

- An unsaved build's schedule pill reads "… · starts when saved", because the runner only runs saved builds.
- Prepared-work chips appear only under Today's stories, never under an answer, build or review. They were never sent to the model.
- Grid: text headers sit left, "+ Column" moved to the grid's header, and there's no blank action column when no row has an action.
- KPI tile titles wrap to two lines instead of being cut off.
- Build tool guidance: grid columns are what a person acts on (subject, who, when, how much; dotted paths into nested rows), ids go in `key`, and a board leads with the figure it's named for.
