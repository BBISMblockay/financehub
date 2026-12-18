#!/usr/bin/env node
/**
 * Compare what is DEPLOYED as edge functions with what is on this checkout.
 *
 * Run AFTER `supabase functions download --use-api --project-ref <ref>` has
 * written the deployed source of every function into supabase/functions/.
 * From there the comparison is git's: a modified tracked file is a function
 * whose deployed source differs from the repo; an untracked directory is a
 * function deployed with no source in the repo at all.
 *
 * Both have happened here. `silo-chat` ran a version behind `main` twice in
 * two weeks (2026-08-26 and 2026-09-07) because merging a PR does not deploy,
 * and the only way anyone found out was a model being told a row cap that
 * was no longer true. Two functions (bright-action, oneoff-meta-sync) are
 * deployed with no source checked in. Those two are
 * KNOWN and listed
 * below so they warn rather than fail -- a new one fails, because a function
 * that exists only in production is exactly the drift this exists to catch.
 *
 * The third direction is checked too: a function directory in the repo that
 * is not deployed at all. "Repo ahead of prod" is the same class of drift as
 * an unapplied migration.
 *
 * Env: SUPABASE_ACCESS_TOKEN (Management API), SUPABASE_PROJECT_REF.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { FN_DIR, deployableSlug, slugOfPath, slugsFromLsFiles } from './lib/function-drift-slugs.mjs';

const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;
const REF = process.env.SUPABASE_PROJECT_REF || 'mkquclffrvlzyecnabyf';

// Deployed with no source in this repo, as of 2026-09-10. Documented in
// CLAUDE.md ("Not in this repo"). Adding a slug here is a decision to keep
// living with it; the honest fix is checking the source in.
// `replace-product-tags` was removed from this set on 2026-11-11: it is no
// longer deployed, and a slug listed here that does not exist silently widens
// the allowlist if the name is ever reused.
//
// The two that remain are both inert, checked against production 2026-11-11:
//   bright-action     Supabase's "Hello {name}" scaffold, deployed 2026-03 and
//                     never changed. JWT required. Zero invocations.
//   oneoff-meta-sync  a tombstone -- its whole body answers 410 Gone. Retired
//                     after the 2026-08-14 Google Ads backfill; the live path
//                     is ad-platforms-sync.yml. Zero invocations.
// Neither has source worth checking in, so the honest fix for both is deleting
// them from the project, which is a Supabase dashboard action.
const KNOWN_UNSOURCED = new Set(['bright-action', 'oneoff-meta-sync']);

// A content difference somebody has decided not to reconcile YET.
//
// Without this the check is red every day for as long as the decision
// stands, and a check that is always red is one nobody reads -- which costs
// more than the finding it is reporting.
//
// But a bare list of slugs would be worse than the red: it would also
// swallow the NEXT, different drift in the same function -- a truncated hand
// deploy, a rollback, a repo edit nobody shipped -- which is exactly what
// this check exists to catch. So each entry is PINNED to BOTH SIDES of the
// difference it forgives, and both must still match:
//
//   deployedSha256  the `ezbr_sha256` of the deployed bundle. Moves whenever
//                   PRODUCTION changes.
//   repoTree        the function directory's git tree in HEAD. A tree hash
//                   covers every name, mode and blob under it, so this moves
//                   whenever the REPO changes -- an edit, an addition, a
//                   removal or a rename, including ones `git status` cannot
//                   see because the download left those files untouched.
//
// Pinning production alone is not enough, and that was the first version of
// this: a change merged to the function and never deployed leaves the
// deployed hash untouched, so the deferral would go on forgiving a
// difference that had grown into something nobody looked at. "Merged but
// not deployed" is drift in the other direction and is exactly what this
// check caught `silo-chat` on twice.
//
// A deferral therefore forgives one recorded state of the world and nothing
// else. It expires by itself the moment either side moves.
//
// Delete the entry when the difference is reconciled.
const DEFERRED_DRIFT = new Map([]);

if (!TOKEN) {
  console.error('::error::SUPABASE_ACCESS_TOKEN is not set.');
  process.exit(2);
}

const res = await fetch(`https://api.supabase.com/v1/projects/${REF}/functions`, {
  headers: { Authorization: `Bearer ${TOKEN}` },
});
if (!res.ok) {
  console.error(`::error::could not list deployed functions: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  process.exit(2);
}
const deployed = await res.json();
const deployedSlugs = new Set(deployed.map((f) => f.slug));
const shaBySlug = new Map(deployed.map((f) => [f.slug, f.ezbr_sha256]));

// TRACKED directories only. This runs after `supabase functions download`
// has written every deployed function over the checkout, so reading the
// filesystem here would count the just-downloaded unsourced functions as
// "in the repo" -- which is exactly what the first live run did (2026-09-10):
// all four known-unsourced functions were reported as extra files inside
// repo functions instead of as functions with no source. git's index is the
// only honest answer to "what does the repo contain".
//
// A slug is the DIRECTORY under supabase/functions/, so a file sitting
// directly in it belongs to no function -- see lib/function-drift-slugs.mjs.
const repoSlugs = slugsFromLsFiles(
  execFileSync('git', ['ls-files', '--', FN_DIR], { encoding: 'utf8' }),
);

const status = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all', '--', FN_DIR], { encoding: 'utf8' })
  .split('\n').filter(Boolean);

const modified = [];       // deployed source differs from repo in CONTENT
const newlineOnly = [];    // differs only by a trailing newline at EOF
const extraFiles = [];     // deployed bundle carries a file the repo does not
const unsourced = new Set(); // deployed, no directory in repo
for (const line of status) {
  const code = line.slice(0, 2);
  const path = line.slice(3);
  // Same rule as repoSlugs above: a file directly under supabase/functions/
  // belongs to no function, so it has no slug to report drift against.
  const slug = slugOfPath(path);
  if (!slug) continue;
  if (code === '??') {
    if (repoSlugs.has(slug)) extraFiles.push(path); else unsourced.add(slug);
    continue;
  }
  // Every function deployed before the sources were checked in (2026-09-02)
  // is stored WITHOUT a trailing newline, and every file in the repo ends
  // with one -- so six functions showed a 2-line diff on the first run that
  // was no difference at all. Compared with trailing whitespace stripped;
  // anything else is real.
  const deployed = readFileSync(path, 'utf8');
  const tracked = execFileSync('git', ['show', `HEAD:${path}`], { encoding: 'utf8' });
  if (deployed.trimEnd() === tracked.trimEnd()) newlineOnly.push(path); else modified.push(path);
}
/**
 * Why this deferral no longer applies, or '' if it still does.
 *
 * Two pins, one per side, and both must hold. Judged per FUNCTION rather
 * than per file: the repo side is the directory's whole tree, which already
 * accounts for every file under it, so there is nothing left for a per-file
 * check to add.
 *
 * Reads `HEAD:<path>`, the COMMIT's tree, so it is unaffected by
 * `supabase functions download` having just overwritten the working tree
 * with the deployed source.
 */
function deferralBreak(slug, d) {
  const live = shaBySlug.get(slug);
  // Fail closed: a pin that cannot be checked is not a pin.
  if (!live) return `the Management API reported no ezbr_sha256 for ${slug}, so the deferral's pin could not be verified`;
  if (live !== d.deployedSha256) {
    return `PRODUCTION CHANGED since the deferral was recorded on ${d.since}: the deployed bundle is `
      + `${live.slice(0, 12)}, pinned at ${d.deployedSha256.slice(0, 12)}`;
  }
  // The whole directory, not the files git happens to report. `git status`
  // cannot see a file committed to the repo that the deployment lacks -- the
  // download leaves it alone, so it matches HEAD and reports nothing -- and a
  // tree hash catches it because the tree covers names and modes too.
  let liveTree;
  try {
    liveTree = execFileSync('git', ['rev-parse', `HEAD:${FN_DIR}/${slug}`], { encoding: 'utf8' }).trim();
  } catch {
    return `${FN_DIR}/${slug} is no longer in HEAD, so the deferral's pin could not be verified`;
  }
  if (!d.repoTree || liveTree !== d.repoTree) {
    return `THE REPO CHANGED since the deferral was recorded on ${d.since}: ${slug} has tree `
      + `${liveTree.slice(0, 12)}, pinned at ${d.repoTree || 'no repo tree'}. An edit, an addition, `
      + 'a removal or a rename in a deferred function is new drift, and is not what was deferred';
  }
  return '';
}

// Pull out drift that was deferred BY DECISION -- but only while its pin
// still holds on BOTH sides. Grouped by function first, so a deferral is
// judged against every file drifting under it at once.
const modifiedBySlug = new Map();
for (const path of modified) {
  const slug = slugOfPath(path);
  if (!modifiedBySlug.has(slug)) modifiedBySlug.set(slug, []);
  modifiedBySlug.get(slug).push(path);
}
const deferredDrift = [];
const brokenPins = [];
const stillModified = [];
for (const [slug, paths] of modifiedBySlug) {
  const d = DEFERRED_DRIFT.get(slug);
  if (!d) { stillModified.push(...paths); continue; }
  const why = deferralBreak(slug, d);
  if (why) { brokenPins.push({ slug, paths, why }); stillModified.push(...paths); }
  else deferredDrift.push(...paths);
}
modified.length = 0;
modified.push(...stillModified);

// Shared directories are excluded: nothing can deploy `_shared` on its own, and
// its content is still compared through the bundles that carry it.
const notDeployed = [...repoSlugs].filter((s) => deployableSlug(s) && !deployedSlugs.has(s));

console.log('Deployed functions:');
for (const f of deployed.sort((a, b) => a.slug.localeCompare(b.slug))) {
  console.log(`  ${f.slug.padEnd(34)} v${String(f.version).padEnd(4)} verify_jwt=${f.verify_jwt}`);
}

let failed = false;
if (deferredDrift.length) {
  console.log('\nDeferred by decision (deployed bundle and repository directory still match their pins, so this is the SAME difference that was deferred):');
  for (const path of deferredDrift) {
    const d = DEFERRED_DRIFT.get(slugOfPath(path));
    console.log(`  ${path}\n    deferred ${d.since}: ${d.why}`);
    console.log(`::warning file=${path}::deployed source differs from main; deferred by decision on ${d.since}`);
  }
}
if (brokenPins.length) {
  // Still counted in `modified`, so the run fails on it -- this only makes
  // the reason legible instead of looking like brand-new drift.
  console.log('\nA DEFERRED DIFFERENCE IS NO LONGER THE ONE THAT WAS DEFERRED:');
  for (const b of brokenPins) {
    console.log(`  ${b.slug}: ${b.why}`);
    for (const path of b.paths) {
      console.log(`::error file=${path}::${b.why}. Re-read the difference, then either reconcile it `
        + 'or re-pin the deferral in scripts/check-function-drift.mjs.');
    }
  }
}
if (newlineOnly.length) {
  console.log('\nDiffers only by a trailing newline at end of file (not drift):');
  for (const p of newlineOnly) console.log(`  ${p}`);
}
if (modified.length) {
  failed = true;
  console.log('\nDEPLOYED SOURCE DIFFERS FROM THIS CHECKOUT:');
  // A file another function imports (`../<slug>/...`) is written once per
  // bundle that carries it, and the last bundle downloaded wins. So a stale
  // IMPORTER shows up as drift in the imported function's directory, which
  // is how a current card-categorize read as stale on 2026-10-07 (the stale
  // copy was card-coding-prepare-scheduled's). Name the importers.
  const importersOf = (slug) => execFileSync('git', ['grep', '-l', `\\.\\./${slug}/`, 'HEAD', '--', FN_DIR], { encoding: 'utf8' })
    // `HEAD:supabase/functions/<slug>/<file>` -- and, again, a file directly
    // in the directory (CLAUDE.md names import paths) is not an importer.
    .split('\n').filter(Boolean).map((l) => l.split('/'))
    .filter((parts) => parts.length > 3).map((parts) => parts[2])
    .filter((s) => s && s !== slug);
  for (const p of modified) {
    console.log(`  ${p}`);
    let importers = [];
    try { importers = [...new Set(importersOf(slugOfPath(p)))]; } catch { /* git grep exits 1 on no match */ }
    const hint = importers.length
      ? ` (also bundled by ${importers.join(', ')}; the downloaded copy may be THEIRS -- they need redeploying too)`
      : '';
    if (hint) console.log(`    ${hint.trim()}`);
    console.log(`::error file=${p}::deployed source differs from main${hint}`);
  }
  console.log('\n' + execFileSync('git', ['diff', '--stat', '--', ...modified], { encoding: 'utf8' }));
  // The diff itself, capped: a 2-line change in six functions is a CLI
  // re-emission quirk, an 80-line change in one is a deploy that never
  // happened, and only the hunks tell them apart.
  const diff = execFileSync('git', ['diff', '--', ...modified], { encoding: 'utf8' });
  const lines = diff.split('\n');
  console.log(lines.slice(0, 400).join('\n'));
  if (lines.length > 400) console.log(`... (${lines.length - 400} more diff lines; run the download locally for the rest)`);
}
if (extraFiles.length) {
  failed = true;
  console.log('\nDEPLOYED BUNDLE CARRIES FILES THE REPO DOES NOT:');
  for (const p of extraFiles) { console.log(`  ${p}`); console.log(`::error file=${p}::file exists in the deployed bundle but not in the repo`); }
}
const newUnsourced = [...unsourced].filter((s) => !KNOWN_UNSOURCED.has(s));
const knownUnsourced = [...unsourced].filter((s) => KNOWN_UNSOURCED.has(s));
if (knownUnsourced.length) {
  console.log(`\nDeployed with no source in repo (known, see CLAUDE.md): ${knownUnsourced.join(', ')}`);
  console.log(`::warning::${knownUnsourced.length} deployed function(s) have no source in this repo: ${knownUnsourced.join(', ')}`);
}
if (newUnsourced.length) {
  failed = true;
  console.log(`\nNEW FUNCTION DEPLOYED WITH NO SOURCE IN REPO: ${newUnsourced.join(', ')}`);
  for (const s of newUnsourced) console.log(`::error::${s} is deployed but has no directory under ${FN_DIR}`);
}
if (notDeployed.length) {
  failed = true;
  console.log(`\nIN REPO BUT NOT DEPLOYED: ${notDeployed.join(', ')}`);
  for (const s of notDeployed) console.log(`::error::${FN_DIR}/${s} exists on main but is not deployed (a deploy is owed)`);
}

if (failed) {
  console.log('\nOwed: a deploy of the named function(s) from main through the "Deploy Edge Function" workflow, by someone with production authority (an agent asks first). Never copy source through an API client by hand -- that is what truncated two silo-chat deploys on 2026-08-25.');
  process.exit(1);
}
console.log(deferredDrift.length
  ? `\nNo undeferred drift: every other deployed function matches main byte-for-byte, every function on main is deployed, and ${deferredDrift.length} deferred difference(s) are unchanged since the decision.`
  : '\nEvery deployed function matches main byte-for-byte, and every function on main is deployed.');
