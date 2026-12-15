## 2026-12-15 — Affiliate Studio (testing): one People list, an Overview, and a Program switcher

- Ships BESIDE today's Studio, at `/v2/affiliates/studio-next.html` (not in the nav). `/v2/affiliates/index.html` is unchanged. Files: `studio-next.html`, `studio-next.js`, `studio-next-core.js`; suite `v2/tests/browser/affiliate-studio-next.test.js`. A Gmail sign-in started there returns to today's Studio.

- The header carries a **Program** switcher (default All programs); Ask SILO moved behind the header's ···.
- Tabs are Overview · People · Money · Share · Settings. Outreach (Message queue), Records and the program report open from People's ··· (Overview links back); every old list is still there.
- **Overview**: five metric cards (sales, commission, owed, joined who are earning, joined 30d), Needs you with in-place buttons, found-to-earning bars, top earners.
- **People**: one table of everyone with stage chips (Found, Reaching out, Waiting, Replied, Joined, Earning), program tag (sets the switcher), code, last touch, 30-day sales and earnings, and one flat next-step button. A DM is two presses (Copy and open ↗, then I sent it). A press never moves the page; a saved or failed line says what happened, with Try again.
- **Person page**: KPIs, links (invite, apply, sales), codes, messages, money, posts and history, with Prev / Next through the chip it was opened from.
- Static files only: no migration, no edge function.
