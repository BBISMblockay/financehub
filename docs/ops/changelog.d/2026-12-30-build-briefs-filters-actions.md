## 2026-12-30 — Canvas — Filters, a brief, action buttons and checks before a payment in a build

A tracker can carry three more blocks, made by asking SILO or from Arrange:

- **Filters** narrow the figures, cards, chart, brief and table together. Picks are not saved with the build.
- **Brief**: SILO's short summary of the rows it is about. Every sentence opens the rows it stands on, and one that stands on none is dropped. It is written again only when those rows changed, on the page or after a scheduled run, and it is metered as canvas AI use.
- **Actions**: buttons that open SILO's existing reviews. "Create a task" makes a private task whose Task Manager drawer opens the build again.

A build can be set to **No money actions**: it hides and refuses anything the catalog marks as money, anything about a bill, invoice or payment, calls to an outside app, and anything the catalog does not know. SILO can turn it on; only a person allows money actions again. Rows about paying somebody show three checks to tick. Ticking them pays and approves nothing.

A tick counts only for the details it was made on: a changed amount, source cell or bank-details flag clears it.

Off until `entities.meta.build_briefs` is `'on'`. Migration `20261230050000`: a shared build's brief reaches the workspace without its sentences, which come from the owner's private rows.
