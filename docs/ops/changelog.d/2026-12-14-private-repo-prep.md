## 2026-12-14 — No app surface depends on the repository being public

- The five OAuth callback functions (`google`, `klaviyo`, `tiktok`, `amazon`,
  `quickbooks`) and `mcp-oauth-callback` fall back to `https://get-silo.com` when
  `SILO_APP_URL` is unset. They used to fall back to
  `https://bbismblockay.github.io/financehub`, the GitHub Pages URL, which only answers
  while the repository is public and Pages is on.
- `/v2/launch-calendar-guide.html` no longer links `CLAUDE.md` or `docs/README.md` on
  github.com; it names those repository paths as text. Those links 404 for anyone who is
  not a collaborator.
- No behaviour change today: `SILO_APP_URL` is set in production, and both
  `silo-baseballism.com` and `get-silo.com` serve the app.
- Functions only, no migration.
