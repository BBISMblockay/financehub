## 2026-12-15 — Affiliate Studio testing page: Message queue tab, People sort and filters, Gmail return

- `studio-next.html`: the **Message queue** is its own tab (after People), with its count. It is no longer under People ···.
- People's one table has sortable columns (Person, Stage, Last touch, Sales 30d, Earned 30d; a second press flips the order) and filters for **platform** (only the platforms present) and **Has email**. Prev / Next on a person page walks the same sorted, filtered list.
- A Gmail sign-in started on the testing page returns to it: today's `index.html` forwards it once, within 15 minutes, with the sign-in result. Nothing else in today's Studio changes.
- Unknown values (never touched, sales not known) sort last in both directions. The redirect marker is armed only when the sign-in really leaves for the provider.
- Guards: plnosort, plnoemail, plnoplat, nextnoreturn, nextarmearly; unit nulllast.
