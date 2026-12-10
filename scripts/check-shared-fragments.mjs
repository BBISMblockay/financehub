#!/usr/bin/env node
/* The four shared files stay frozen, and every fragment is well formed.
 *
 * WHY. Four files carried almost every merge conflict in this repo because
 * every PR appended to the end of each of them (23 of the last 25 merges
 * touched docs/ops/CHANGELOG.md). They are frozen now and changes go one file
 * per PR into a fragment directory -- see scripts/lib/shared-file-fragments.mjs
 * for the measurement and the rule.
 *
 * A convention nothing checks decays, so this is what CI runs:
 *
 *   1. Each base file still carries its FROZEN sentinel and names its
 *      directory. Deleting the note that tells the next PR where to write is
 *      how the convention is lost.
 *   2. Each fragment directory has its README.md.
 *   3. Every fragment is named by its directory's rule, so filename order is
 *      the order a reader gets (apply order, for post_merge.d).
 *   4. Every `\i` / `\ir` in apply_all_post_merge.sql AND in every
 *      post_merge.d fragment resolves to a real migration file. This caught
 *      one that never did: the base referenced
 *      20261123210000_plaid_multiple_feeds_per_qbo_account.sql, whose real
 *      version is 20261123200000, so a rebuild died there.
 *   5. Every statement in a verify_v2_schema.d fragment is SELECT/WITH. The
 *      scheduled drift check refuses to send anything else and exits 2, so one
 *      bad fragment would stop the whole production check rather than fail
 *      one row.
 *   6. A markdown fragment leads with a `## ` heading, so the directory reads
 *      as a log on GitHub without anything assembling it.
 *
 * Read-only. No database, no network.
 *
 * MUTATIONS. SHARED_FRAGMENTS_MUTATION injects a BAD REPOSITORY STATE -- a
 * base file with its sentinel removed, a directory with no note, a misnamed
 * fragment, an include that resolves to nothing, a verify fragment that
 * writes, a markdown fragment with no heading -- and never disables a check.
 * That distinction is the point: a mutation that switched a check off would
 * pass whenever the directory it guards happened to be empty, which is exactly
 * how a mutation sweep credits itself with coverage it does not have. Each is
 * proved to fail in the Unit job of sync-tests.yml.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import {
  REPO_ROOT, SHARED_FILES, SHARED_KEYS, CONVENTION_NOTE,
  fragmentNames, includesIn,
} from './lib/shared-file-fragments.mjs';
import { splitSqlStatements, isReadOnlyStatement } from './lib/sql-statements.mjs';

/* The line every frozen base must still carry. Grep-able on purpose: it is
 * what a person lands on when they open the file to append. */
export const SENTINEL = 'FROZEN: new entries go in';

export const MUTATIONS = [
  'nosentinel', 'noreadme', 'badname', 'badinclude', 'writestatement',
  'noheading', 'stayslast', 'appended', 'noslot',
];

/* FROZEN really means frozen: the digest of each base file as it stands.
 *
 * Asserting only that the FROZEN banner is still PRESENT does not catch the one
 * edit this whole arrangement exists to prevent -- an append after the banner
 * passes that check, and the next two open PRs conflict exactly as before.
 * These digests are what make it fail. A deliberate correction to a base file
 * (a wrong migration version in a comment, say) is still allowed: change the
 * file, re-run `node scripts/check-shared-fragments.mjs --freeze` and commit
 * both. That is a line a reviewer sees, which is the point -- an append does
 * not get to be invisible.
 */
export const FROZEN_DIGESTS = {
  changelog: 'e1bbd223081bb6725c523e1818fe45d7',
  applyAll: '96d844dc2ed83559233d3abc262f3f3f',
  verify: '755f3716df14bc5ecad7410a5710e598',
  supabaseReadme: '0e8176c63f72daa8a440edb3acfd3d76',
};

export function digestOf(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 32);
}

/* Fragments this run pretends are in the directory, on top of the real ones.
 * Every mutation is one of these; nothing else about the check changes. */
function injected(key, mutation) {
  const s = SHARED_FILES[key];
  if (mutation === 'badname') {
    return [{ name: `Not A Valid Name${s.ext}`, text: `## injected\n\nselect 1;\n` }];
  }
  if (mutation === 'badinclude' && key === 'applyAll') {
    return [{ name: '20991231000000_injected.sql', text: '\\ir ../migrations/no_such_migration.sql\n' }];
  }
  if (mutation === 'stayslast' && key === 'applyAll') {
    // Sorts AFTER the report-catalog cleanup, so the cleanup would stop being
    // the last thing a rebuild replays -- the one rule the all-nines filename
    // replaced, and therefore the one that must be proved.
    return [{
      name: '99999999999999_zzz_injected.sql',
      text: '\\ir ../migrations/20260922170000_record_report_catalog_cleanup.sql\n',
    }];
  }
  if (mutation === 'writestatement' && key === 'verify') {
    return [{ name: 'injected.sql', text: 'update public.profiles set role = role;\n' }];
  }
  if (mutation === 'noheading' && s.ext === '.md') {
    return [{ name: '2026-12-07-injected.md', text: 'no heading here, just prose\n' }];
  }
  return [];
}

/* Every fragment of one shared file as { name, text, path }, real ones read
 * from disk and injected ones carried in memory. */
function fragmentsOf(key, root, mutation) {
  const s = SHARED_FILES[key];
  const real = fragmentNames(key, root).map((name) => ({
    name,
    path: `${s.dir}/${name}`,
    text: readFileSync(join(root, s.dir, name), 'utf8'),
  }));
  const extra = injected(key, mutation).map((f) => ({ ...f, path: `${s.dir}/${f.name}` }));
  return [...real, ...extra].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function checkAll(root = REPO_ROOT, mutation = process.env.SHARED_FRAGMENTS_MUTATION || '') {
  const problems = [];
  const bad = (where, message) => problems.push({ where, message });

  for (const key of SHARED_KEYS) {
    const s = SHARED_FILES[key];

    // 1. the base file is byte-for-byte what it was
    let baseText = readFileSync(join(root, s.base), 'utf8');
    if (mutation === 'nosentinel') baseText = baseText.split(SENTINEL).join('APPEND HERE');
    if (mutation === 'appended') baseText += "\nselect 'appended after the frozen banner' as check_name, 'ok' as status;\n";
    const digest = digestOf(baseText);
    const expected = FROZEN_DIGESTS[key];
    if (expected && expected !== 'PLACEHOLDER' && digest !== expected) {
      bad(s.base, `has CHANGED (sha256/128 ${digest}, expected ${expected}). This file is frozen: write a new file in ${s.dir}/ instead of appending here -- an append at the end of a shared file is the one edit git cannot merge, and it is why every open PR used to need re-syncing after every merge. See what changed with \`git log -p -1 -- ${s.base}\`, move the added block into a new file in ${s.dir}/, and put ${s.base} back as it was. For a deliberate CORRECTION to this file rather than an addition, re-run \`node scripts/check-shared-fragments.mjs --freeze\` and commit the new digest with it.`);
    }
    // The banner is checked as well, because a digest tells the next person
    // nothing about where to write instead.
    if (!baseText.includes(SENTINEL)) {
      bad(s.base, `does not carry "${SENTINEL} ${s.dir}/". That line is how the next PR knows not to append here; put it back rather than appending.`);
    }
    if (!baseText.includes(s.dir)) {
      bad(s.base, `does not name its fragment directory ${s.dir}/.`);
    }

    // 2. the convention note
    const noteMissing = mutation === 'noreadme' || !existsSync(join(root, s.dir, CONVENTION_NOTE));
    if (noteMissing) {
      bad(`${s.dir}/${CONVENTION_NOTE}`, 'is missing. A fragment directory explains itself or it is guessed at.');
    }

    const fragments = fragmentsOf(key, root, mutation);

    // 3. names
    for (const f of fragments) {
      if (!s.name.test(f.name)) {
        bad(f.path, `is not named by this directory's rule (${s.nameHint}). Filename order is the order readers get, so the name is load-bearing.`);
      }
    }

    // 4. includes resolve -- in the base file and in every fragment of it
    if (key === 'applyAll') {
      const sources = [{ path: s.base, text: baseText }, ...fragments];
      for (const src of sources) {
        for (const inc of includesIn(src.text, { path: src.path, root })) {
          if (!existsSync(inc.resolved)) {
            bad(`${src.path}:${inc.line}`, `${inc.kind} ${inc.target} does not resolve to a file (${relative(root, inc.resolved)}). A rebuild stops there.`);
          }
        }
      }
      // The stays-last slot: nothing may sort at or after the report-catalog
      // cleanup, which must replay after every migration that seeds the
      // report catalog.
      const STAYS_LAST = '99999999999999_record_report_catalog_cleanup.sql';
      // The slot itself must be there. Deleting or renaming it drops the
      // report-catalog cleanup out of the rebuild entirely, because the frozen
      // base no longer carries that include -- and the at-or-above rule below
      // would be happy about it.
      const haveSlot = mutation === 'noslot'
        ? false
        : fragments.some((f) => f.name === STAYS_LAST);
      if (!haveSlot) {
        bad(`${s.dir}/${STAYS_LAST}`, 'is missing. It carries 20260922170000_record_report_catalog_cleanup.sql, which the frozen base no longer includes, and which must be the last thing a rebuild replays.');
      }
      for (const f of fragments) {
        if (f.name !== STAYS_LAST && !(f.name < STAYS_LAST)) {
          bad(f.path, `sorts at or after ${STAYS_LAST}, which must stay the last thing a rebuild replays: a migration seeding the report catalog after that cleanup would undo it.`);
        }
      }
    }

    // 5. verify fragments are read-only
    if (key === 'verify') {
      for (const f of fragments) {
        for (const st of splitSqlStatements(f.text)) {
          if (!isReadOnlyStatement(st.text)) {
            bad(`${f.path}:${st.line}`, `is not a SELECT/WITH: ${st.text.slice(0, 70)}. scripts/verify-schema-remote.mjs exits 2 on one of these, so the whole production check stops.`);
          }
        }
      }
    }

    // 6. markdown fragments lead with a heading
    if (s.ext === '.md') {
      for (const f of fragments) {
        const first = f.text.split('\n').find((l) => l.trim() !== '');
        if (!first || !/^##\s+\S/.test(first)) {
          bad(f.path, 'does not start with a `## ` heading. The directory is read as a log, one file at a time.');
        }
      }
    }
  }

  return problems;
}

/* Recompute the digests and rewrite them into this file. For a deliberate
 * correction to a base file, never as a way around a failing check. */
function refreezeInto(root = REPO_ROOT) {
  const self = join(root, 'scripts/check-shared-fragments.mjs');
  let text = readFileSync(self, 'utf8');
  const next = {};
  for (const key of SHARED_KEYS) {
    next[key] = digestOf(readFileSync(join(root, SHARED_FILES[key].base), 'utf8'));
    text = text.replace(
      new RegExp(`(  ${key}: ')[0-9a-fPLACEHODR]+(')`),
      `$1${next[key]}$2`,
    );
  }
  writeFileSync(self, text);
  for (const key of SHARED_KEYS) console.log(`${SHARED_FILES[key].base}  ${next[key]}`);
  console.log('\nDigests rewritten. Commit this file with the base-file change it records.');
}

/* Run as a script. */
if (process.argv[1] && process.argv[1].endsWith('check-shared-fragments.mjs')) {
  if (process.argv.includes('--freeze')) { refreezeInto(); process.exit(0); }
  const found = checkAll();
  for (const p of found) console.error(`::error file=${p.where.split(':')[0]}::${p.where}: ${p.message}`);
  if (found.length) {
    console.error('');
    console.error(`${found.length} problem${found.length === 1 ? '' : 's'} with the shared-file fragments.`);
    console.error('The rule and why it exists: scripts/lib/shared-file-fragments.mjs');
    process.exitCode = 1;
  } else {
    const counts = SHARED_KEYS.map((k) => `${SHARED_FILES[k].dir.split('/').pop()} ${fragmentNames(k).length}`);
    console.log(`4 frozen base files, fragments: ${counts.join(', ')}. All named, all resolving, all read-only where they must be.`);
  }
}
