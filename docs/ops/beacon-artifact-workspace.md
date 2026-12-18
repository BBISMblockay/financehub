# Beacon artifact workspace

The user should be able to ask for a piece of work by outcome, not by knowing the name of a connector or a UI. The first complete path is: intent → permissioned reads where useful → editable draft → revision → explicit private save → reopen or print. No artifact is shared on creation. Tech packs are a regression case, not a dedicated product feature. Explicit custom canvas builds use the same structure, with fields and sections inferred from the user’s goal; a new kind does not need a matching screen.

## Check the complete path in Test Company

1. Ask: “Make a Friday launch handoff tracker with three rows: confirm inventory, check open POs, and verify the product page. Keep it private.” The first phrase must work. Repeat with “create” and “set up” on fresh turns. No external connector prompt or unrelated Today summary.
2. Ask: “Build a tech pack for the navy cap from this brief: keep last season’s fit; logo placement and exact navy color are unknown.” Open the editor. Unknowns stay unknown and the user-provided brief isn't presented as a verified system read.
3. Edit a note, then ask for packaging details using **Revise with Beacon**. Confirm the proposed revision includes the edit. Before saving, verify nothing has been inserted or updated. Save privately. Reopen in Workflows and confirm kind, rows and edits; revise the saved item and verify it updates the same record.
4. Verify mobile input and focus, print preview, stale-update conflict behavior and that another workspace or user cannot read the saved artifact. A print preview is a working copy, not approval, publication, or delivery.
5. Repeat with an external action explicitly requested in the same revision text. The artifact turn must not execute it or offer an action approval. Use the separate approval path for operational changes.

## Boundaries

- Artifacts are bounded structured drafts, not arbitrary HTML, technical-flat generation, private-document ingestion, factory integrations, or a new service/agent per user.
- Drafts may use permitted reads, but missing values, unverified matching and unavailable data are explicit gaps. Read evidence stays in **Show work** when the query metadata is available.
- The same auth/active-workspace RLS and optimistic save guard protect the existing private artifact store. No schema or permission expansion is needed. There is no new production send path.
- Keep explicit tests for both exact wording and paraphrases. Test a missing input, an unreadable source, and a follow-up that would otherwise look like an operational write. Record latency to first usable draft and successful save/reopen separately.
