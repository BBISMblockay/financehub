## 2026-12-15 — Studio testing page: person Edit + People bulk bar

- `v2/affiliates/studio-next.html`: the person page has an **Edit** button. For a found person it opens the existing prospect edit. For an affiliate it edits name, platform, handle and profile link, plus the email while they are still invited and have not accepted terms.
- When an email is added to a person who was only ever DM'd and has no open message, SILO queues an email to them on the Message queue.
- The People table has ticks and a bulk bar: Reach out / Not a fit / Do not contact for found people, Pause / Resume / Email for affiliates. It uses the same actions as the existing bulk bars.
- Today's Studio (`index.html`, `studio.js`) is unchanged.
