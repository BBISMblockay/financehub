## 2026-12-08 — Ask SILO: a dead card stops blocking the same ask

Blake, on his own chat: *"Idk why it feels so locked down. It's not being helpful it's more
blockful. Not offering help or what to do."* Diagnosed from production, not guessed: a card carries
a 30-minute deadline and `silo_action_approve` refuses an expired one, but **nothing ever moved an
expired card off `proposed`**. Both one-open-card unique indexes count a card as open by STATUS
alone and are scoped to the COMPANY, with no expiry predicate — so a card that died hours ago held
the slot forever and the identical ask could never be raised again by anyone in that workspace. At
01:52 UTC every open card in the whole system (2 of 2) was already past its deadline, permanently
blocking one Gmail forward and one Linear issue. With nothing it could point at, the model invented
somewhere to look ("check your Gmail connection directly for a pending card"), which is what read
as blockful. `request_mode` was null on all three of his messages, so the action-mode routing from
#1599 was not the cause.

Three parts, in the order a request meets them:

1. **Expiry gets a writer** — `silo_action_expire_overdue()` (migration `20261208020000`) closes
   this company's past-deadline `proposed` cards and returns how many. SECURITY DEFINER on purpose:
   the card blocking you may be a coworker's, whose row your own RLS will not let you update, so a
   caller-token sweep would fix only the half of the cases where you blocked yourself. The WHERE
   clause is the boundary, not the caller — `active_company_id()`, `status = 'proposed'` (an
   approved, running or `unknown` card is mid-flight and its outcome is the runner's to write) and
   `expires_at < now()` (a live card is never touched, so this can never cancel something a person
   was about to approve). `authenticated` has EXECUTE; `anon` and `public` do not.
2. **The runner sweeps before it drafts** — one best-effort call at the top of `draftAction`, the
   single dispatcher for all four draft kinds, so every card path is covered by one line.
3. **A card that IS genuinely waiting comes back, instead of a sentence about it.** Both duplicate
   paths (the runner's and silo-chat's propose branch) now re-read the blocking card and return it,
   so the person sees the real card with its real buttons rather than being told one exists
   somewhere. The wording that goes with it forbids inventing a place to look: the card is below
   the answer in this chat, and nowhere else.

4. **One card per ask, and it is the newest one** (`v2/silo-chat.html`). Found by reviewing part 3
   adversarially rather than by a test: handing the same card back makes one id reachable from two
   messages, and every settle helper on that page resolves an id with `document.querySelector`,
   which finds the FIRST node. So pressing the repainted card would have painted the OLD copy and
   left the pressed one still offering its button -- the same "nothing happened" confusion this
   change exists to end. The earlier copy is removed on render, so the card moves down the thread.

Tests: 3 new runner tests (sweep happens on the caller's token and before the insert; the waiting
card comes back; a refusal that is not the duplicate still refuses), 3 new database tests applying
the migration twice on PGlite, a new browser suite (`ask-silo-waiting-card-repaint`), and 10
mutations proved — 5 code (`nosweep`, `adminsweep`, `noflag`, `nocardback`, chat's repaint
removed), 4 database (`expireanycompany`, `expirelive`, `expireinflight`, `expireanon`) and 1
browser (`twocards`).

**Known and deliberately not in this PR:** two proposals racing can still both pass the duplicate
read and insert, because the one-open-per-tool index keys on the arguments digest. That needs a
narrower unique index plus a runner change, predates this work, and is not what happened live.

### Review cycle 1 — one real finding, fixed

**The card handed back must be the one that COLLIDED, not the newest for that tool.** The index keys
on the arguments digest as well as the tool, so two live cards for one tool with different arguments
are legal — and the first version took the newest open row, then painted it with an approval button.
Somebody asking to forward message A could have been offered, and approved, the card for message B.
Fixed on both paths:

- `silo-action-run` reads up to 20 open cards for that connection and tool and matches them on the
  arguments (canonically, because the index digests Postgres's own JSON text and neither side's
  `JSON.stringify` reproduces it), so what comes back is the ask that was refused or nothing. A
  collision with an `approved` / `running` / `unknown` card now says it is under way, with no card
  and no button, because its outcome is the runner's to write.
- `silo-chat` keeps matching on the TOOL for refusing a second card — that is deliberate and is what
  #1599 was for, a typo re-proposing one issue with an argument spelled differently — but it repaints
  only when the arguments are the same ask. A card that is only the same tool is named in words, with
  no button pretending to be the new ask.

Four more mutations proved: `newestcard`, `inflightcard`, `rawtextmatch` (comparing the stored text
instead of a canonical form) and `chatanyargs`. The two implementations are separate (one typed), so
a test pins both sources to the key-sorting rule: a drift means one path paints a card the other
would have refused.

### Review cycle 2 — one real finding, fixed

**The model's arguments are not what a card stores.** The runner fills the connection's saved
defaults for required properties and trims what was supplied, so a card raised from `{to: "A"}` can
be stored as `{to: "A", from: "<saved>"}` — and comparing the two for EQUALITY in the chat guard made
the repeat of that very ask look like a different one: "already waiting", with nothing to press,
which is the flow this change exists to end.

So the two paths now ask different questions on purpose, and the asymmetry is the point.
`silo-action-run` recovers the row the index refused, which is an exact match. `silo-chat` asks
whether what the model named FITS the waiting card: every argument it named must already be on the
card with the same value, extras (the defaults) allowed. The card shows every argument it would send,
so the extras are not hidden; and recomputing the defaults in the chat path instead would be a second
builder of the runner's own payload, which is how two paths silently drift. Both sides also trim,
because the runner does before it stores — one stray space was enough to suppress the card.

Three more mutations proved (`equalityagain`, `missingkeyok`, `notrim` on each side), and the pin test
now covers the trim rule and the asymmetry.
