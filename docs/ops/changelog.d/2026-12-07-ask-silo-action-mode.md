## 2026-12-07 — Ask SILO — a request that needs no database stops paying for one

Measured from one real request's own audit row: "Create a Linear issue titled 'Typed approval test'
in our SILO board" cost **92¢**, and **73¢ of that was a single cache write of 97,447 tokens** — the
schema map of 434 relations, in front of a request that never touched a table. Four rounds accounted
for the rest. Blake: *"doesn't this cost feel way insane? ha for nothing."*

A request that SILO reads as a one-line outward instruction is now answered **without the map and on
the small model** (`claude-haiku-5-5`, 20x cheaper per token on every axis). Nothing else about it
changes: same core prompt, same connected tools, same cards, same approvals, same database checks
when the card runs. That same card costs about **1¢**.

**The whole risk is misrouting, so the bar is high and it was replayed before it was written.** Over
60 days — 539 real requests, 6 workspaces — **7 clear it, and not one of those 7 ever ran a SQL
statement**, so none of them would have lost anything. The near-misses are the instructive part:
"send PO TEST-PILOT-001 through Resend" *did* run SQL, because it had to find the PO in SILO first,
which is why naming anything SILO keeps (a PO, an invoice, a report) disqualifies a request. Also
disqualifying: any word about the business, a question mark or an interrogative opening, a message
over 200 characters, an active workflow, concept mode, and a workspace with nothing connected. The
vendor names come from the workspace's own connections, never from the code — a test greps the
source to keep it that way.

A misrouted request cannot produce a wrong number, because it has no tool that can query: it is told
in the prompt that it has no map, and that "I did not look it up" is the answer. There is no
mid-request escalation in this version; that is the one named tradeoff.

**Two things in here are about not breaking what already works.** The hold is priced against the
model that will actually run — `ai_credit_open` resolves one `rate_id` from it and `ai_credit_settle`
prices every round against that, so passing the default would charge a 1¢ request at the expensive
model's rates. And an action-mode prefix is recorded under its own diagnostics key: the keep-alive
reads the last five `prompt_prefix_sha256` values a workspace recorded, so five action requests in a
row would otherwise evict every full-mode hash, the keep-alive would go quiet, and the next real
question would pay ~36¢ for a cold write with nothing anywhere saying so.

**Before it can save anything, `ai_provider_rates` needs a row for the small model.** There is none
today, and pricing is configured at rollout rather than committed here. Without it a routed request
is refused outright where credit is enforced, and runs unpriced (so the saving is invisible) where
it is not.

Files: `supabase/functions/silo-chat/request-mode-lib.mjs` (new), `index.ts`, `prompt-lib.mjs`,
plus `request-mode.test.mjs` (new), `handler.test.mjs`, `prompt.test.mjs`. 6 mutations proved. No
migration; `silo-chat` deploys on merge.

### And a waiting card is never proposed twice

Found live in the same hour, on the next test. Blake typed "conform" at a waiting card. The typo
guard correctly refused to read an ordinary English word as approval, so the message went to the
model — and **the model raised a second card for the same issue**, so two identical cards sat in the
chat and the first was left to expire. The one-open-card index could not catch it: the duplicate
named the team "Silo" where the first said "SIL", so `md5(arguments)` differed.

The grain that matches what a person means by "the same card" is the **tool on the connection**, not
the arguments, and the arguments are deliberately left out of the comparison — differing slightly is
exactly what a re-proposal of the same ask looks like. One read of this person's own unexpired
waiting cards now does two jobs: the prompt names them and says not to propose another, and the
propose branch refuses one whatever the model decides. A different tool, or the same tool on another
system, is unaffected — a waiting card is not a lock on the chat — and an expired card blocks
nothing, since the database refuses to approve one.

Two details that are easy to get wrong and are pinned by tests: the refusal pushes a `tool_result`
before it continues, because a `tool_use` with no result is refused by the provider outright; and the
waiting-card text rides in the **per-request** block, never the hour-long workspace one, which is
shared by everyone in the workspace.

Files: `index.ts`, `prompt-lib.mjs`, `handler.test.mjs` (4 tests), `actions-prompt.test.mjs`. 6 more
mutations proved. The read goes through the caller's own token, so RLS decides what it sees — and
that pin now counts the reads instead of knowing a number.

### Review cycle 1 found two real things

**The guard was read off a bounded list.** The prompt names at most five waiting cards, because it is
a prompt — and the first version checked the duplicate against that same five. A person with six
cards open would have had the oldest fall off the end and the duplicate let through. The cap belongs
to the prompt; the guard now asks the database for exactly the card it is looking for, by requester,
connection and tool. Its test double had to be taught to honour those filters first — a double more
generous than the service hides the guard you are pinning.

The concurrency half of that finding is real and is **not** fixed here: two chats can both read
"none" before either inserts. That needs a unique index and a change in the runner, it predates this
PR (today's index includes an arguments hash, so differently worded duplicates never collided), and
it is not what happened live. Noted rather than smuggled in.

**A quantifier over records nobody has named was routing.** "create a task for each pending return in
SILO" is short, says `create`, says `task`, and named none of the disqualifiers — so it routed, and
then could not find the returns it was supposed to act on. The earlier version excluded "for every
SKU below reorder point" and "for each product that is out of stock" only because those happen to
name business words, which is an accident, not a rule. The quantifier is now the rule.

Re-replaying over the same 60 days afterwards sharpened one more: a **statement about what already
happened** carries an outward verb and a target and asks for nothing ("To be clear you did create and
I approved card to send that to linear"). Two cheap shapes catch those — an opening subject pronoun
and a past auxiliary — and both only ever move a request to the full path.

**The replay, re-run on the final classifier.** 542 requests over 60 days; 392 are short enough to
qualify at all; 52 of those carry an outward verb; **6 route to action mode, and none of the 6 ever
ran a SQL statement.** Every one is a plain instruction to a connected system. That run credited
every workspace with six connections, which is stricter than reality.

### Cycle 2: a lookup that failed is not a lookup that found nothing

The duplicate guard discarded its read error, so a timeout or a refused filter would have been read as
"no card is waiting" — and a second card proposed in exactly the case the guard exists for. It fails
closed now: no runner call, and the model is told to say SILO could not check and to try again. That
costs a retry where the old behaviour cost a duplicate.

The concurrency case stays open and named: two chats can both read "none" before either inserts.
Closing it properly means a unique index on requester, connection and tool plus a change where
`silo-action-run` inserts, and a two-concurrent-proposals test. It predates this work, it is not what
happened live, and it is a migration — so it is the next piece of work, not a line smuggled into a PR
that has none.
