## 2026-12-31 — A check that a real mailbox and a second person were really used

`scripts/beacon-bank/proof.mjs` reads whether one real email, opened in a person's own Gmail, became a bill that somebody
else approved on the canvas and that stopped before bill pay. A bank test user, one person doing both, an email no Gmail
read is recorded for and an approval made elsewhere each fail it. Without a bill it says whether the workspace can try.

Read only: its client refuses anything but GET and HEAD, and it prints the names of its checks. Run by hand with
`beacon-proof.yml`, in a workspace that allows the scenario bank. Steps: `docs/ops/beacon-two-person-proof.md`. No page,
database, permission or switch changes. Test: `scripts/tests/beacon-proof.test.mjs`, with 21 mutations.
