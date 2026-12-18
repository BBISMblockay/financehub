## 2026-12-18 — Beacon answer sits beside its chart

On a desktop Beacon canvas the answer text, its buttons and "You asked" fell under the chart, leaving the left column empty. The answer sheet carried `grid-row: 1 / -1`, which in a grid with no explicit rows spans only row 1. The Beacon split now places the sheet in its own row beside the answer. Browser check and mutation `answerunder` in `v2/tests/browser/today-ask.test.js`.
