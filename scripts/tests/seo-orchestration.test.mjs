/* Ask SILO's SEO workflow: orchestration and qualifiers.
 *
 * What these can and cannot prove. They do NOT run the model, so they cannot
 * show that it *chooses* well. They pin the things that are decided in CODE
 * and in the PROMPT TEXT -- the inspection budget, the URL contract, and the
 * qualifiers that must survive a "make it shorter" pass -- because those are
 * exactly what silently regresses. The model-behaviour half is the live smoke
 * test, and it is named as such in the PR rather than claimed here.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MAX_PAGE_INSPECTIONS_PER_REQUEST,
  createInspectionBudget,
  looksInspectable,
  REQUIRED_SEO_QUALIFIERS,
} from '../../supabase/functions/silo-chat/seo-lib.mjs';

// The handler (tool descriptions, the inspection budget) and the prompt text
// (prompt-lib.mjs, where the SEO guidance module lives since 2026-09-27) are
// read together: a rule counts wherever the model is actually shown it. That
// the SEO module is SELECTED for SEO questions is prompt.test.mjs's job.
// tools-lib.mjs is in there because the tool DEFINITIONS moved out of index.ts
// on 2026-12-07: they sit inside the first cached prompt block, so the
// keep-alive (silo-chat-prompt-warm) has to build the same bytes from the same
// file rather than a second copy.
const SRC = readFileSync(new URL('../../supabase/functions/silo-chat/index.ts', import.meta.url), 'utf8')
  + readFileSync(new URL('../../supabase/functions/silo-chat/tools-lib.mjs', import.meta.url), 'utf8')
  + readFileSync(new URL('../../supabase/functions/silo-chat/prompt-lib.mjs', import.meta.url), 'utf8');

let passed = 0;
const ok = (c, m) => { assert.ok(c, m); passed += 1; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); passed += 1; };

// ── 1. Multiple pages can be inspected sequentially, and only up to the cap ──
{
  eq(MAX_PAGE_INSPECTIONS_PER_REQUEST, 5, 'five pages per request');
  const b = createInspectionBudget();
  const urls = [1, 2, 3, 4, 5].map((n) => `https://www.baseballism.com/collections/c${n}`);
  for (const [i, u] of urls.entries()) {
    eq(b.take(u).ok, true, `page ${i + 1} of 5 is allowed`);
  }
  eq(b.remaining, 0, 'budget is spent');
  const sixth = b.take('https://www.baseballism.com/collections/c6');
  eq(sixth.ok, false, 'the sixth page is refused -- this is what stops a crawler by repetition');
  ok(/not a crawler/i.test(sixth.reason), 'and the refusal says why');
  // Was written as `cond === false || true`, which passes under EVERY
  // implementation -- an assertion credited as coverage that could not fail.
  // Real behaviour: dedupe is checked BEFORE the cap, so a URL already fetched
  // is told to reuse the result rather than that the budget is gone.
  const spentRepeat = b.take(urls[0]);
  eq(spentRepeat.ok, false, 'a repeat after the cap is still refused');
  ok(/already inspected/i.test(spentRepeat.reason),
    `dedupe is reported ahead of the cap (got: ${spentRepeat.reason})`);
  eq(b.used, 5, 'and neither refusal incremented the counter past the cap');
}

// ── 1b. Re-inspecting the same page does not silently burn budget ────────────
{
  const b = createInspectionBudget();
  const u = 'https://www.baseballism.com/collections/mlb';
  eq(b.take(u).ok, true, 'first fetch allowed');
  const again = b.take(u);
  eq(again.ok, false, 'the same URL twice in one request is refused');
  ok(/already inspected/i.test(again.reason), 'and it is told to reuse the result above');
  eq(b.used, 1, 'the repeat did NOT consume a second inspection');
}

// ── 2. The URL must come from a trusted source, never assembled ──────────────
{
  eq(looksInspectable('/collections/mlb').ok, false, 'a bare path is refused');
  ok(/do not build the URL yourself/i.test(looksInspectable('/collections/mlb').reason),
    'and the reason points at inspect_url rather than inviting assembly');
  eq(looksInspectable('http://www.baseballism.com/x').ok, false, 'http is refused');
  eq(looksInspectable('null').ok, false, 'a null inspect_url rendered as text is refused');
  ok(/never guess a domain/i.test(looksInspectable('null').reason),
    'and a shop with no verified host is skipped, not guessed at');
  eq(looksInspectable('').ok, false, 'empty is refused');
  eq(looksInspectable('https://www.baseballism.com/collections/mlb').ok, true,
    'a real storefront URL passes the shape check');

  // The shape check is NOT the security boundary and must not be mistaken for
  // one: an arbitrary https host passes here and is refused by page-inspect,
  // which reads the allowlist under the caller's own JWT.
  eq(looksInspectable('https://evil.example.com/x').ok, true,
    'shape check alone does NOT authorise a host -- page-inspect does that');
  ok(/NOT the SSRF boundary|not the security boundary/i.test(
    readFileSync(new URL('../../supabase/functions/silo-chat/seo-lib.mjs', import.meta.url), 'utf8')),
    'and the module says so in the file, so nobody later reads it as permission');
}

// ── 3. The tool contract permits trusted-source URLs and forbids assembly ────
{
  ok(/up to 5 pages per question/i.test(SRC), 'the tool description states the 5-page limit');
  ok(/inspect_url column/i.test(SRC), 'and names inspect_url as the trusted source');
  ok(/NEVER assemble a URL yourself/i.test(SRC), 'and forbids assembling one');
  ok(/never pair a path from one shop with a different shop/i.test(SRC),
    'and forbids the wrong-store pairing, which the allowlist cannot catch');
  ok(!/never one you picked/i.test(SRC),
    'the old "never one you picked" rule is gone -- it forbade the whole workflow');
  ok(/does not mean Google has indexed it/i.test(SRC),
    'a successful fetch is explicitly not evidence of indexing');
}

// ── 4. Truncation and coverage qualifiers survive into the final answer ──────
{
  // Each of these is a caveat rather than a finding, which is exactly what a
  // "simplify" pass drops first. They are asserted individually so a partial
  // deletion cannot pass.
  ok(/never add them together/i.test(SRC), 'the two session grains are never summed');
  ok(/truncated to the top ranked pages/i.test(SRC), 'landing-page truncation is stated');
  ok(/is not a page with zero traffic/i.test(SRC), 'absence is not zero traffic');
  ok(/Do not call them organic traffic/i.test(SRC), 'on-site sessions are not organic traffic');
  ok(/none of which may be dropped when simplifying/i.test(SRC),
    'and the block is explicitly marked as non-droppable when simplifying');
  eq(REQUIRED_SEO_QUALIFIERS.length, 9, 'nine qualifiers are tracked');
  ok(REQUIRED_SEO_QUALIFIERS.some((q) => /window share/.test(q)),
    'the query-attribution qualifier is in the tracked list');
  ok(REQUIRED_SEO_QUALIFIERS.some((q) => /not returned by Google, never zero clicks/.test(q)),
    'the page-absence qualifier is in the tracked list');
  ok(!REQUIRED_SEO_QUALIFIERS.some((q) => /holds no Search Console data/.test(q)),
    'the retired "no Search Console data" qualifier is gone from the list');
}

// ── 5. Search Console is ingested: rank claims are sourced, not forbidden ────
// Until 2026-09-10 the rule was "that data does not exist here". Now it does,
// and the failure modes flip: a query number without its unattributed share,
// a page absence read as zero, or a window claimed before the backfill
// covers it. The old fallback sentence must be GONE, or the model holds two
// contradicting instructions (the catalog says the tables exist).
{
  ok(!/say Search Console is not connected yet/i.test(SRC), 'the "not connected yet" fallback is gone');
  ok(!/SILO holds NO Search Console data/.test(SRC), 'the "holds NO Search Console data" claim is gone');
  ok(/come ONLY from the search_console_\* tables/.test(SRC),
    'search numbers are sourced from the tables and nowhere else');
  ok(/every query-level figure carries that window's unattributed share/i.test(SRC),
    'query-level figures carry the unattributed share');
  ok(/IS NOT RETURNED, NEVER ZERO/.test(SRC), 'page absence is not-returned, never zero');
  ok(/not ingested for that window/i.test(SRC), 'and the new honest fallback is named');
  ok(/Indexing status is NOT available -- there is no URL Inspection data/.test(SRC),
    'indexing remains unavailable and says why');
  // SERP observations exist since 20260926120000. The old "no SERP source"
  // sentences must be GONE (the catalog now describes the tables, so keeping
  // them would hand the model two contradicting instructions), and the rules
  // that replace them must be present: absence is never-observed, a position
  // is one dated snapshot per device/provider/location, and an observed
  // position is not a Search Console average.
  ok(!/There is still no SERP or competitor-rank source/.test(SRC), 'the "no SERP source" sentence is gone');
  ok(!/there is no SERP data source/.test(SRC), 'the hard-limit "no SERP data source" clause is gone');
  ok(/SERP AND COMPETITOR POSITIONS EXIST ONLY AS DATED OBSERVATIONS/.test(SRC), 'positions are dated observations');
  ok(/A KEYWORD WITH NO OBSERVATION ROW WAS NEVER OBSERVED/.test(SRC), 'absence is never-observed, not unranked');
  ok(/results_in_latest_run 0 is "asked, nothing returned", NULL is "never asked"/.test(SRC), 'the 0-vs-NULL distinction is stated');
  ok(/AN OBSERVED POSITION IS ONE DATED SNAPSHOT/.test(SRC), 'a position is a dated snapshot');
  ok(/never pool desktop with mobile or a provider run with a manual one/.test(SRC), 'device and provider are never pooled');
  ok(/search_console_avg_position_28d .* are DIFFERENT MEASURES/.test(SRC), 'observed vs average are named as different measures');
  ok(/Never produce a competitor ranking or SERP snapshot from anything but seo_serp_\* observation rows/.test(SRC),
    'the hard limit now names the only source');
  ok(/never call a keyword "unranked" or a competitor "not ranking"/.test(SRC), 'the forbidden words are named');
  ok(/1c\. Where seo_keyword_landscape_v holds a keyword/.test(SRC), 'the workflow reads the landscape as a step');
  ok(/It is never a source for a search ranking or a SERP position/.test(SRC), 'web_search is not a ranking source');
  ok(/THE SEO WORKFLOW\./.test(SRC) && !/PRE-SEARCH-CONSOLE/.test(SRC),
    'the workflow is no longer labelled pre-Search-Console');
  ok(/seo_collection_candidates\(90\)/.test(SRC), 'which starts from the candidate function');
  ok(/1b\. For each candidate, pull its SEARCH performance from search_console_page_daily/.test(SRC),
    'and now pulls per-page search performance as a step');
  ok(SRC.includes('ONLY AFTER company, property and host matching'),
    'path matching is scoped to the company, property and storefront');
  ok(SRC.includes('never combine overlapping URL-prefix/domain properties'),
    'overlapping properties cannot double-count a candidate');
  ok(SRC.includes('Aggregate the search rows to one candidate/window before joining'),
    'daily joins cannot multiply metrics');
  ok(SRC.includes('OBSERVED PATTERN, NOT A CONFIRMED CAP'),
    'row counts are evidence of a pattern rather than proof of a cap');
  ok(/"not returned by Search Console for this window", never zero clicks/.test(SRC),
    'a candidate with no rows is not-returned, in the step and in the output spec');
}

// ── 6. Campaign-grain ad data cannot become search-term evidence ─────────────
{
  ok(/CAMPAIGN grain only/i.test(SRC), 'the Google Ads grain is stated');
  ok(/no search terms, keywords, negatives or ad assets/i.test(SRC), 'and what is absent is enumerated');
  ok(/Never derive search-term, keyword or RSA conclusions from campaign totals/i.test(SRC),
    'and deriving them is forbidden outright');
}

// ── 7. Nothing in this workflow can publish or write ─────────────────────────
{
  ok(/must not publish to Shopify, edit a collection, or change anything in Google Ads/i.test(SRC),
    'the no-publish rule is stated');
  ok(/DRAFT for human review/i.test(SRC), 'and output is labelled a draft');

  // Structural, not just prompt text: the tool list must contain no Shopify or
  // ad-platform write tool. A prompt rule is a request; an absent tool is a fact.
  const toolNames = [...SRC.matchAll(/^\s{4}name: '([a-z_]+)',$/gm)].map((m) => m[1]);
  ok(toolNames.includes('inspect_storefront_page'), `tool list parsed (${toolNames.length} tools)`);
  const writeish = toolNames.filter((n) => /publish|update_collection|shopify_write|ads_|mutate|create_campaign/.test(n));
  eq(writeish, [], 'no Shopify or Google Ads write tool exists at all');
}

// ── 8. A thin-evidence page may return "no supported change" ─────────────────
{
  ok(/Return UP TO five, never exactly five/i.test(SRC), 'the count is not forced');
  ok(/"No supported change" is a correct and valuable answer/i.test(SRC),
    'and an unsupported page may return no change');
  ok(/instead of inventing copy/i.test(SRC), 'rather than fabricating copy to fill a slot');
}

// ── 9. Licensing language is refused rather than "verified" ──────────────────
// There is no licensing column anywhere in the schema, so a "check licensing
// first" rule would be unfollowable. The honest rule is not to make the claim.
{
  ok(/Do not write "official", "officially licensed" or equivalent/i.test(SRC),
    'official/licensed language is refused');
  ok(/SILO stores no licensing status field/i.test(SRC),
    'and the reason given is the absence of a field to verify against');
  // Was: `ok(/For love of the game" is protected/ ...)`. That pinned ONE
  // company's tagline into a prompt every tenant on SILO is served, which is
  // the thing the edge function's own header forbids ("nothing about brand
  // identity/voice is hardcoded here -- it is per-company DATA"). Removed
  // 2026-09-16 with the tagline itself. The rule it was protecting is real and
  // survives, sourced from the taught Brand context instead, so a protected
  // phrase is still reproduced exactly -- for whichever company taught one.
  ok(/take it from the Brand context section above/i.test(SRC),
    'voice is taken from taught brand context, not hardcoded');
  ok(/If it names a protected tagline or phrase, reproduce that exactly/i.test(SRC),
    'and a protected phrase is still reproduced verbatim, never reworded');
  ok(!/For love of the game/i.test(SRC),
    'no single tenant\'s tagline is left in the shared prompt');
}


/* ── Review corrections (2026-09-09) ─────────────────────────────────────────
 * The migration is read as TEXT and sliced to the executable function body,
 * because it documents the bugs it fixes -- matching its own prose instead of
 * its code is how a fix-assertion passes against the bug it describes.
 */
const MIG = readFileSync(new URL(
  '../../supabase/migrations/20260909400000_seo_candidates_coverage_and_pacific.sql', import.meta.url), 'utf8');
const MIG_BODY = MIG.slice(MIG.indexOf('as $$'), MIG.indexOf('$$;') + 3);

// ── 10. Dataset coverage is a separate fact from page presence ───────────────
// Live, /collections/prime-collection reported "28 days, 2026-06-22 to
// 2026-07-19" -- reading as "SILO holds five weeks of data" when it had
// searched 90 truncated days and the page surfaced on 28 of them.
{
  ok(/source_days_available/.test(MIG_BODY), 'dataset coverage is returned');
  ok(/source_earliest_day/.test(MIG_BODY) && /source_latest_day/.test(MIG_BODY), 'with its real date range');
  ok(/source_days_truncated/.test(MIG_BODY), 'and how many of those days were truncated');
  ok(/page_days_present/.test(MIG_BODY), 'page presence is a SEPARATE, differently named field');
  ok(!/\bdays_with_data\b/.test(MIG_BODY),
    'the ambiguous days_with_data name is gone from the SQL');
  ok(/source_cov as \(/.test(MIG_BODY), 'computed in its own shop-level CTE, not per page');
  ok(/join source_cov sc/.test(MIG_BODY), 'and joined onto every candidate row');
  ok(/page_days_present against source_days_available/i.test(SRC),
    'the prompt says to read presence against coverage');
  ok(/FELL OUT of the top N/i.test(SRC),
    'and that an absent day means the page fell out of the top N');
}

// ── 11. The window is Pacific completed days, never UTC ─────────────────────
{
  ok(/silo_business_today\(\)/.test(MIG_BODY), 'the window anchors on Pacific business today');
  ok(!/current_date/.test(MIG_BODY), 'current_date appears nowhere in the executable body');
  ok(/day_date <\s+win\.today/.test(MIG_BODY),
    'the upper bound is EXCLUSIVE, so a partial day never enters a completed-days window');
}

// ── 12. An unpublished or unregistered page is not a copy job ────────────────
// Live: 3 of 85 candidates are not reviewable. /collections/all and
// /collections/headwear-all carry 4,978 sessions and match no live collection;
// /collections/cleveland-guardians is empty. All three would have been given
// rewritten copy by the first version.
{
  for (const st of ['not_in_registry', 'publication_unknown', 'not_published', 'empty_collection', 'reviewable']) {
    ok(new RegExp(`'${st}'`).test(MIG_BODY), `candidate_status can be ${st} (asserted in the SQL body)`);
  }
  ok(/c\.shopify_collection_id is null\s+then 'not_in_registry'/.test(MIG_BODY),
    'an unmatched handle really is classified not_in_registry, not merely listed as a possible value');
  ok(/published_to_online_store = false\s+then 'not_published'/.test(MIG_BODY),
    'and an unpublished collection really is classified not_published');
  ok(/Read candidate_status FIRST/i.test(SRC),
    'the prompt tells the model to read candidate_status before writing copy');
  ok(/Only "reviewable" pages get rewritten copy/.test(SRC),
    'and that only reviewable pages get rewritten copy');
  ok(/REDIRECT\/investigation finding/i.test(SRC),
    'while an unregistered path is a redirect/investigation finding');
  ok(/do not draft copy for them/i.test(SRC),
    'and copy is explicitly not drafted for the non-reviewable statuses');
}


// ── 13. A first-appearance date is not a launch date ────────────────────────
// The first live run (silo-chat v63, 2026-09-09) produced, from correct data:
//   "38,286 sessions since launch on 2026-08-13"   (uncrustables-collection)
//   "41,264 sessions in just 8 days"               (sonic-the-hedgehog)
// Both false. Checked against sales_by_day: uncrustables had sold 352 units
// over 10 days BEFORE that date, sonic 85 units over 6 days. page_first_day
// was only the first day the page ranked into the truncated top-N.
//
// The answer had stated the truncation caveat correctly in its own header and
// then contradicted it -- the general rule did not generalise to the specific
// inference. So the fix is in the NAME (which cannot be misread without
// ignoring it), in the per-row coverage_note, and in the prompt.
{
  const MIG13 = readFileSync(new URL(
    '../../supabase/migrations/20260909420000_seo_candidates_top_n_day_names.sql', import.meta.url), 'utf8');
  const BODY13 = MIG13.slice(MIG13.indexOf('as $$'), MIG13.indexOf('$$;') + 3);

  ok(/page_first_day_in_top_n/.test(BODY13), 'the column carries the caveat in its own name');
  ok(/page_last_day_in_top_n/.test(BODY13), 'and so does its pair');
  ok(!/\bpage_first_day\b(?!_in_top_n)/.test(BODY13.replace(/page_first_day_in_top_n/g, 'X')),
    'the bare page_first_day name is gone from the SQL -- it invited the launch-date reading');

  // The warning must travel IN THE ROW, not only in a prompt that has to be
  // remembered at each claim.
  ok(/IS NOT A LAUNCH DATE/.test(BODY13), 'coverage_note says so outright');
  ok(/since launch/.test(BODY13) && /in just N days/.test(BODY13),
    'and names the exact phrasings that were produced');

  ok(/ARE NOT LAUNCH OR END DATES/.test(SRC), 'the prompt states the rule');
  ok(/NEVER write "since launch"/.test(SRC), 'and forbids the phrasing that appeared');
  ok(/check sales_by_day/i.test(SRC), 'and names where a real start date comes from');
}


// ── 14. Two things the model cannot measure and must not assert ─────────────
// Both found on the second live run (silo-chat v64, 2026-09-09), on an answer
// that was otherwise accurate to the digit.
{
  // (a) Character counts. A token-based model cannot count characters, and
  // "try harder" produces confident wrong numbers rather than none. The
  // measured failure: a meta description stated as "159 chars" was 169 -- the
  // SAME length as one flagged on that answer as too long, so the checklist
  // said trim one and publish the other.
  // The rule splits by WHERE THE NUMBER COMES FROM, and the first version got
  // this wrong: it banned character counts outright, which would have stopped
  // SILO reporting title_length / meta_description_length -- values
  // inspect-lib.mjs computes as `title.length` and which match Postgres
  // length() exactly (verified 32/32, 42/42, 29/29). Suppressing a real
  // measurement is not caution.
  ok(/For an EXISTING page, REPORT the count/i.test(SRC),
    'a measured length from the inspection IS reported');
  ok(/title_length and meta_description_length/.test(SRC),
    'and the rule names the fields that carry it');
  ok(/quote them as given, never recompute/i.test(SRC),
    'quoted as given, not recomputed by the model');
  ok(/read a null as "the page has no such tag"/i.test(SRC),
    'and a null length is an absent tag, not a length of zero');

  ok(/For copy YOU wrote, NEVER calculate or assert a count/i.test(SRC),
    'while a count for its OWN draft is refused');
  ok(/159 chars/.test(SRC) && /was 169/.test(SRC),
    'and the rule carries the measurement that produced it, so it is not mistaken for caution');
  ok(/confirm meta description length before publishing/i.test(SRC),
    'the check on proposed copy is handed to the human, who has a character counter');
  ok(/TARGET rather than a measurement/i.test(SRC),
    'and 150-160 is named as a target, not a measured value');

  // The blanket ban must not come back.
  ok(!/NEVER give a character count/i.test(SRC),
    'the blanket ban is gone -- it suppressed a real measurement the tool already returns');

  // (b) Superlatives. "Lowest of any reviewable candidate, 0.39%" was false --
  // ~25 candidates sat at 0.00%, one at 0.37%, and the framing hid a page with
  // 497 sessions and no completed checkouts.
  ok(/NEVER claim a superlative/i.test(SRC), 'unscoped superlatives are refused');
  ok(/ORDERED THE WHOLE CANDIDATE SET/i.test(SRC),
    'unless the whole set was actually ordered');
  ok(/the lowest of the five I reviewed/i.test(SRC),
    'and the correct scoped phrasing is given, not just the prohibition');
  ok(/497 sessions/.test(SRC),
    'and the rule records the finding the false superlative concealed');
}

// ── 15. A set size is a number too ─────────────────────────────────────────
// Found on the third live run (silo-chat v65, 2026-09-09), on the multi-shop
// question. The answer opened "across all 96 collection pages"; the function
// returns 85, and no window produces 96 -- checked at 30, 60, 90, 180, 365 and
// 730 days, per-shop and across shops.
//
// It is the SAME failure as the superlative in section 14: a claim about the
// whole set, made without looking at the whole set. Rule 14(b) did not catch
// it because a superlative names a member ("the lowest") while this names the
// set's size, so the rule had to be widened rather than re-read. The word
// "all" is what made it dangerous: it converts a number nobody counted into an
// exhaustiveness guarantee.
{
  ok(/NEVER state a SET SIZE you did not count/i.test(SRC),
    'an uncounted set size is refused');
  ok(/rows a query returned in THIS conversation/i.test(SRC),
    'and the only admissible source is rows this conversation actually got back');
  ok(/count the rows in front of you, or run a count\(\*\)/i.test(SRC),
    'with the two ways to get one named, so the rule is followable and not just a ban');
  ok(/all 96 collection pages/.test(SRC) && /had returned 85/.test(SRC),
    'the rule carries the measurement that produced it');
  ok(/describe it without a number/i.test(SRC),
    'and gives the fallback phrasing -- otherwise the pressure is to invent a number anyway');

  // The three rules share one cause and are stated as one family. If the
  // heading reverts to "TWO THINGS", a rule was dropped.
  ok(/MEASURED VS GENERATED NUMBERS/.test(SRC),
    'the three rules are framed by where the number came from');
  ok(!/TWO THINGS YOU CANNOT MEASURE/i.test(SRC),
    'the two-rule heading is gone -- it would leave the third rule unheaded');
  // A set size IS measurable, unlike a character count. The old heading
  // asserted the opposite, which is why it could not simply be extended.
  ok(/quote a number a tool actually returned, or state none/i.test(SRC),
    'and the shared fix is stated once at the top');
}


// ── 16. The set you assembled yourself is a set too ────────────────────────
// The first live run under the §15 rule (silo-chat v67, 2026-09-10). Every one
// of the thirteen figures in that answer was correct to the digit, 85 included
// -- and it still wrote "the lowest completed-checkout rate of these five"
// directly above a list of FOUR pages, then "three of these four" three
// sentences later.
//
// §15 did not cover it, and the reason is instructive: every example in it
// pointed at QUERY RESULTS ("all 96 collection pages", "there are 12 such
// SKUs"), so a count of the model's own prose does not obviously fall under
// "rows a query returned". The narrower a rule's examples, the narrower it
// gets read.
//
// What made it matter is not the arithmetic. 0.39% genuinely was the lowest of
// the four shown, so the FINDING was true and only its SCOPE was wrong -- and
// the scope is the whole reason §14(b) allows a scoped superlative at all. A
// wrong scope label puts the superlative straight back where it started.
{
  ok(/THIS COVERS A SET YOU ASSEMBLED YOURSELF/i.test(SRC),
    'a self-assembled set is counted like any other');
  ok(/not only query results/i.test(SRC),
    'stated as a widening of the rule, since the query-result framing is what let it through');
  ok(/COUNT THE ITEMS YOU ACTUALLY LISTED/i.test(SRC),
    'and the check is the cheapest possible one: count what you wrote');
  ok(/"these five", "the four above" or "three of these"/.test(SRC),
    'the phrasings that trigger it are named, not left to be recognised');
  ok(/of these five" directly above a list of FOUR pages/.test(SRC),
    'the rule carries the measurement that produced it');
  ok(/only the SCOPE was wrong/i.test(SRC),
    'and says the finding was TRUE -- this is not a rule about arithmetic');
  ok(/the scope is the entire reason a scoped superlative is honest/i.test(SRC),
    'and ties it back to the superlative rule it silently undoes');
}

console.log(`seo-orchestration: ${passed} assertions passed`);
