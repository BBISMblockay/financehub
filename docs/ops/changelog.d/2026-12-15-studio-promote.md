## 2026-12-15 — Affiliate Studio: the testing page becomes Studio

The unified Studio (Overview · People · Message queue · Money · Share · Settings, program switcher, person page, Settings ▸ Emails) now serves at /v2/affiliates/index.html for every admin. studio-next.html forwards there with its address intact; the Gmail-return forwarding hack is gone. One browser suite (v2/tests/browser/affiliate-studio.test.js) and one guard list. Rollback: revert this merge.
