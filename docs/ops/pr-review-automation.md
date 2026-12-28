# PR review automation — observed behaviour

What the ChatGPT review automation and the Claude wake-up wiring ACTUALLY do,
recorded from live runs. The protocol that consumes this lives in
`.claude/skills/steward/SKILL.md`; this file is the evidence it reads.

Everything below marked **observed** comes from a live run: PR #690
(https://github.com/BBISMblockay/financehub/pull/690), the first PR through
the loop, then #692, then #708 — which supplied the first `status=blocked`
marker and closed the last two open questions here. Anything marked
**unverified** has not yet happened on a live PR and the steward skill treats
it as unproven; as of #708 nothing in this file carries that mark.

## Reviewer marker format — observed

Comment https://github.com/BBISMblockay/financehub/pull/690#issuecomment-5658124936,
raw body at creation (02:21:12 UTC, 62 seconds after the PR opened):

```
SILO automated review — cycle 1/2 — reviewing 2b8dd206f44443d95cdebf0c2eafea930fb9cca1

<!-- silo-pr-review-v1 cycle=1 head=2b8dd206f44443d95cdebf0c2eafea930fb9cca1 status=running -->
```

Matches the configured layout character for character. Posted under the
`BBISMblockay` login (Blake's own), so author-based identification would not
distinguish it from Claude's posts or Blake's.

**The reviewer finalises by editing the SAME comment in place.** At 02:23:40
UTC the body of comment 5658124936 became the full review, ending in:

```
<!-- silo-pr-review-v1 cycle=1 head=2b8dd206f44443d95cdebf0c2eafea930fb9cca1 status=complete -->
```

Same comment id, `created_at` unchanged, `updated_at` moved. A comment id
therefore never identifies a review; `(comment id, cycle, head, status)` plus
`updated_at` does, and the raw body must be re-read on every wake. This is
finding P2 of that review, and the reason the skill dedupes by tuple.

### `status=blocked` — observed on PR #708

First seen 2026-09-15 on
https://github.com/BBISMblockay/financehub/pull/708#issuecomment-5687983223.
It confirms three things the skill had been treating as unproven:

- **`blocked` is delivered by the same in-place edit as `complete`.** Comment
  5687983223 was created at 20:57:43 with `status=running` and edited at
  21:00:18 to `status=blocked`; same comment id, `created_at` unchanged. The
  tuple dedupe handles it exactly as it handles `complete`.
- **A `blocked` cycle still consumes its slot.** The marker keeps `cycle=1`,
  and no further cycle-1 comment ever arrived. Counting distinct `cycle`
  values, not `complete` reviews, is the correct budget rule.
- **The blocker can be "the head moved", and then the cycle yields NO
  findings at all.** Body, verbatim in part: *"The PR advanced from reviewed
  commit `2bc4e79` to `23dd0aa` while this review was running. No findings
  from the stale head are presented as current."* It had in fact read the
  diff — it independently identified the Plaid-tail placement as the cause of
  the CI failure — but withheld everything rather than present findings
  against a head that no longer existed.

### Pushing during a `running` cycle costs the whole cycle

This is the practical lesson from #708 and it is a real tension, not an
oversight:

- The harness rule is that red CI on a PR Claude opened is work now, at every
  event, **whatever its review state**.
- The reviewer's rule is that a head moving mid-review supersedes the cycle
  and publishes nothing.

On #708 both fired. `Finance database regressions` went red on `2bc4e79` at
20:57:09, 34 seconds BEFORE the reviewer claimed that head at 20:57:43. The
fix pushed at 20:58:29; the cycle blocked at 21:00:18. One of two review
cycles was spent on a head that was already known-red, and produced nothing.

What to do with that, in order of preference:

1. **Do not open the PR until the checks that apply have been run locally.**
   The Step 1 table exists for this. On #708 every listed check was run and
   passed — the failure was in a check the table does not name, because
   `plaid-bank-feed-database.test.mjs` executes the tail of
   `verify_v2_schema.sql` and the PR appended to that file. Anything touching
   `supabase/verify_v2_schema.sql` should now run that test too.
2. **If CI goes red while a cycle is `running`, the fix still ships** — the
   harness rule wins, and a red head helps nobody. But expect the cycle to
   blocked/supersede, say so in the same comment as the fix, and count the
   cycle as spent.
3. **Do not manufacture a push to buy back the lost cycle.** An empty or
   filler commit to re-trigger review is forbidden and would be dishonest
   about what the next cycle is reviewing.

### Record settled outcomes only — a row about the push it rides in is false

Found by cycle 2 of #708, against the first version of #708's own row in the
table below. That row said the second cycle had "not fired: no further push
was made, so the second cycle remained unspent" and that no head had been
independently reviewed — written truthfully, then committed in the very push
that fired cycle 2 and made both clauses false. Merging it would have left
the steward's own evidence file wrong at the moment it landed, and a later
readiness pass reading it would have misreported the remaining budget and the
reviewed head.

The rule this file runs on: **a lifecycle row states what has already
settled.** A cycle that is running, or that the committing push is about to
start, is not evidence yet. Write the row in the batch that answers it, or
leave the cell out; a description of the present tense does not survive being
committed.

## Cycle accounting — partly observed

- Cycle 1 fired on the PR as opened, about one minute after creation.
- Cycle 2 fired on the first push after review one (`running` at 02:27:38,
  72 seconds after the push; `complete` at 02:30:30 by in-place edit of
  comment 5658166038) — observed.
- A `blocked` attempt DOES post a marker and DOES consume a cycle —
  observed on #708 (see the `status=blocked` section above).

## Wake-up wiring — observed

All times UTC, from PR #690 on 2026-09-14. The session was subscribed with
`subscribe_pr_activity` immediately after `create_pull_request`, and a
`send_later` check-in was armed for 60 minutes out.

| Event | Happened at | Session woken at | Lag |
|---|---|---|---|
| PR opened | 02:20:10 | — | — |
| `subscription.created` | — | 02:20:15 | ~5 s after open |
| Reviewer comment created (`running`) | 02:21:12 | 02:21:14 | 2 s |
| Reviewer comment edited (`complete`) | 02:23:40 | 02:23:41 | 1 s |
| Correction push `133561c` | 02:26:26 | — | — |
| Cycle 2 comment created (`running`) | 02:27:38 | 02:27:40 | 2 s |
| Cycle 2 comment edited (`complete`) | 02:30:30 | 02:30:31 | 1 s |
| Hourly `send_later` check-in | armed for 03:21 | — | never needed; cancelled after the readiness report |

So the PR event path delivers `issue_comment.created` AND
`issue_comment.edited`, both within seconds. The check-in remains the
fallback for events GitHub does not deliver (CI success, merge-conflict
transitions, dropped webhooks).

## First full loop

| PR | Opened | Cycle 1 marker | Cycle 2 marker | Final status | Notes |
|----|--------|----------------|----------------|--------------|-------|
| #690 | 2026-09-14 02:20 UTC, head `2b8dd20` | `complete` 02:23:40 on `2b8dd20`, 2 findings (P1, P2), both valid, fixed in `133561c` | `complete` 02:30:30 on `133561c`, 2 findings (both P1: same-second claim order, release tombstone), both valid, fixed in the commit after | Needs additional independent review | first live run; all four findings were against the skill's own claim fallback; the final commit is unreviewed by construction |
| #692 | 2026-09-14 04:49 UTC, head `f0d76c0` | `complete` 04:53:55 on `f0d76c0`, 4 findings (2 P1, 2 P2), all valid, fixed in `d8c571a` | `complete` 05:08 on `d8c571a`, 2 findings (P1 valid: late upserts from an older run; P2 disputed: `20260909300000` already pins the baseline helper to Pacific, verify's `seo_baseline_business_timezone` enforces it, boundary test added) | Needs additional independent review | second live run; the PR-event path fired on `issue_comment.created`, `.edited` and `check_suite.completed` within seconds each time; the hourly check-in never had to fire and was cancelled after the report. Claim released by a `released` tombstone comment (no comment-edit tool in the harness) |
| #708 | 2026-09-15 20:56 UTC, head `2bc4e79` | `blocked` 21:00:18 on `2bc4e79`, **zero findings published** — the head moved to `23dd0aa` mid-review | `complete` 21:06 on `ef2472f`, 1 finding (P2: the first version of this very row asserted a still-running cycle as settled), valid, fixed in the commit after | Needs additional independent review | third live run, and the first `blocked` marker. CI went red 34 s before the reviewer claimed head `2bc4e79`; the drive-to-green rule required the fix, which superseded the cycle. Budget exhausted at cycle 2, so the correction commit is unreviewed by construction |

## Protocol traces

The skill is prose, so its "tests" are traces: the sequence of reads and
posts a run makes in each scenario, checked against the Step 2 rules. Each
of these was the failure mode of the version reviewed in cycle 1, or the
scenario the reviewer asked to be validated.

### Trace A — `running` then `complete` on an unchanged head, two separate runs

1. Run 1 wakes on `issue_comment.created`. Reads raw comments. Sees marker
   `(5658124936, 1, 2b8dd20, running)`. Step 2.4: `running` → do NOT claim,
   re-arm check-in, end. **No claim posted.**
2. Run 2 wakes on `issue_comment.edited`. Reads raw comments. Same comment
   id, tuple now `(5658124936, 1, 2b8dd20, complete)` with a newer
   `updated_at`: not a duplicate. Step 2.4: `complete` → implementation
   work. Step 2.5: reads claims, finds none active for `2b8dd20`, posts its
   own, re-reads, is the oldest, proceeds.
3. Run 2 fixes, pushes, edits its claim to `released`, ends.

The version reviewed in cycle 1 had Run 1 post a claim at its step 2 and exit
at its step 5 without releasing; Run 2 then lost to that claim and exited, and
the push that would have made the claim stale could never happen.

### Trace B — same comment id, `running` then `blocked`

Same as Trace A up to step 2, with `blocked` in the tuple. Step 2.4: terminal,
cycle spent. If the stated blocker is fixable in scope → claim (2.5) → fix →
push → release. If not → readiness report with the blocker under Findings.
Never re-armed as a wait.

### Trace C — unchanged duplicate delivery

Run 1 handled `(5658124936, 1, 2b8dd20, complete, updated_at=02:23:40)`. A
redelivered event carries the same tuple and the same `updated_at`. Step 2.3:
duplicate, skipped. No second claim, no second batch.

### Trace D — concurrent claimants, including the same second

Runs X and Y both wake on the `complete` edit within the same second. Both
read claims (none active), both post `active` claims for `2b8dd20`. Both
re-read and rebuild effective records. Ordering is `(created_at, numeric
comment id)` ascending and exactly the minimum proceeds:

| Case | X's claim | Y's claim | Winner | Why |
|---|---|---|---|---|
| different seconds | 02:24:53, id 100 | 02:24:54, id 101 | X | earlier `created_at` |
| same second | 02:24:53, id 100 | 02:24:53, id 101 | X | tie on `created_at`, lower comment id |
| same second, Y posted first | 02:24:53, id 101 | 02:24:53, id 100 | Y | lower comment id, whichever session posted it |

The loser releases its claim and ends. The version reviewed in cycle 2
said only "older", which is undefined on a same-second tie and let both
proceed. If either field is unreadable on any competitor, the run fails
closed: releases, posts one comment to Blake, ends. If Y instead found X's
effective record to be two hours old with no push since, Y posts a handoff
comment to Blake naming X's run id and does not proceed.

### Trace E — normal exit without a push

A run claims, evaluates, and finds every finding disputed or out of scope.
It posts the summary comment, releases its claim, re-arms the check-in,
ends. The claim does not survive the run.

### Trace F — release by tombstone, then a new wake on the same head

Comment editing is unavailable (true of the session that ran PR #690: no
comment-edit tool). Run X posts `steward-claim run=X cycle=1 head=H
status=active` (comment 5658148625), does its work, and releases by posting
a SECOND comment `steward-claim run=X cycle=1 head=H status=released`
(comment 5658158449). A later run Y wakes on the same head H with no push in
between (Trace E's no-push case, or a duplicate event). Y reduces claims to
one effective record per `(run id, cycle, head)`: for run X the record with
the greatest `(updated_at, comment id)` is 5658158449, status `released`.
X is therefore not a competitor, and Y proceeds under Trace D's ordering
among the remaining `active` records (none). The version reviewed in cycle 2
treated every `active` comment independently, so Y would have seen
5658148625 as live and blocked or handed off instead.

---

## Observed: the wake wiring, measured on PR #732 (2026-09-19)

The skill treats `subscribe_pr_activity` as unproven and tells a run to rely
on the `send_later` check-in as the primary mechanism until a real wake has
been seen. **It has now been seen, and the subscription is the one that fired
every time.** Both were armed at 22:30:30; the hourly check-in was never
reached during the whole loop, which ran to completion on PR events alone.

| Event | Fired at | Delivered | Lag |
|---|---|---|---|
| `subscription.created` | 22:30:20 | 22:30:20 | — |
| `check_run.completed` (Unit, failure) | 22:30:32 | 22:30:34 | ~2s |
| `check_run.completed` (Browser, failure) | 22:31:50 | 22:31:51 | ~1s |
| `issue_comment.created` (cycle 1 `running`) | 22:32:03 | 22:32:05 | ~2s |
| `issue_comment.edited` (cycle 1 → `complete`) | 22:37:41 | 22:37:42 | ~1s |
| `issue_comment.created` (cycle 2 `running`) | 22:51:51 | 22:51:53 | ~2s |
| `issue_comment.edited` (cycle 2 → `complete`) | 22:55:2x | 22:55:30 | ~seconds |

Three things worth keeping:

1. **`issue_comment.edited` is delivered.** This is what makes the
   edits-in-place reviewer workable at all — the `running` → `complete`
   transition arrives as its own wake rather than having to be polled for. A
   run that only handled `issue_comment.created` would see every cycle start
   and no cycle finish.
2. **The notification body is TRUNCATED.** Cycle 1's arrived cut off
   mid-finding ("…finance sees `has_tax_profile`/an uploaded timestamp and
   gets …[truncated]"). The raw body must be re-read from the API before
   acting, which the skill already requires for a different reason (the
   marker is an HTML comment, invisible in the rendered view). Two reasons,
   one rule.
3. **Check-run events deliver the conclusion, not the cause.** Each carried
   `conclusion: failure` and a `details_url`; establishing *whose* failure it
   was took `get_job_logs` plus running the suites at three commits. Budget
   for that, and do not let the event's framing ("the following CI check
   failed on the PR") imply the PR caused it.

Keep arming both. The check-in remains the thing that survives a dropped
webhook, and its cost when events do work is one silent re-arm.

## Second live loop: PR #953, 2026-10-12

Both cycles ran, both found a real P1, and events fired every time (the hourly
check-in was armed three times and never actually delivered a wake — it was
re-armed or cancelled first each time). Nothing to add to the three rules
above; they held. Three NEW ways to misread the PR's state, all hit on this PR:

1. **`check_suite.completed` arrives for SUPERSEDED heads.** After pushing the
   cycle-1 corrections, events for the previous two head shas kept arriving —
   including one whose suite had been *cancelled* by the concurrency group, with
   the "no suite is still running or failed" comment attached. Compare the
   event's `head_sha` against the PR's current head before reading anything
   into it. Acting on one of these would mean reporting CI green for a commit
   nobody is merging.
2. **"Only two checks" can mean "not yet registered", not "nothing
   triggered".** `sync-tests.yml` takes `concurrency: cancel-in-progress: true`,
   so a push cancels the in-flight run and queues a new one. For about a minute
   `get_check_runs` returned just the two unrelated workflows' checks, which
   reads exactly like the path filter not matching — the case this doc's own
   warning about path-triggered CI tells you to look for. `actions_list` with
   `list_workflow_runs` on the workflow file settles it: the run was there,
   `in_progress`, with the right head sha. Check that before concluding a
   suite did not fire.
3. **The check named `verify` is PO booking's, not `verify_v2_schema.sql`.** It
   comes from `po-booking-tests.yml`. The production run of the schema verifier is
   `deployment-drift-check.yml`, which runs daily and on push to `main` under
   `supabase/**` — so a PR carrying an unapplied migration shows **green** CI,
   and the expected red appears only after merge. Do not tell Blake a PR check
   will be red when what you mean is the drift check afterwards.
