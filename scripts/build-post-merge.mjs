#!/usr/bin/env node
/* Compose the whole post-merge rebuild as ONE runnable SQL script, on stdout.
 *
 * WHY. supabase/apply_all_post_merge.sql says "run entire file in the Supabase
 * SQL Editor", and its first ~15,800 lines really are plain SQL. Everything
 * after that is `\i migrations/...` -- a psql client command, which the SQL
 * editor does not have, so the second half of that file has never been
 * runnable where the file says to run it. It is a LEDGER of which migrations a
 * rebuild replays and in what order, which is exactly why every PR had to
 * append to it and exactly why every PR then conflicted.
 *
 * New entries now live one file per change in supabase/post_merge.d/, named
 * for the migration version so filename order is apply order. This script is
 * what turns base + fragments into something you can actually paste: every
 * include is replaced by the migration's own text, in order.
 *
 *   node scripts/build-post-merge.mjs > /tmp/rebuild.sql
 *   node scripts/build-post-merge.mjs --list     # just the order, one per line
 *
 * Read-only. No database, no network. Nothing in CI depends on its output;
 * scripts/check-shared-fragments.mjs is what CI runs, and it fails if an
 * include here cannot be resolved.
 */
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { REPO_ROOT, readShared, includesIn } from './lib/shared-file-fragments.mjs';

const listOnly = process.argv.includes('--list');
const { parts } = readShared('applyAll');

const out = [];
const order = [];
let resolvedCount = 0;

for (const part of parts) {
  const includes = includesIn(part.text, { path: part.path });
  if (!includes.length) {
    out.push(`-- ===== ${part.path} =====`, part.text.replace(/\s*$/, ''), '');
    continue;
  }
  const byLine = new Map(includes.map((inc) => [inc.line, inc]));
  const lines = part.text.split('\n');
  out.push(`-- ===== ${part.path} =====`);
  for (let i = 0; i < lines.length; i += 1) {
    const inc = byLine.get(i + 1);
    if (!inc) { out.push(lines[i]); continue; }
    let text;
    try {
      text = readFileSync(inc.resolved, 'utf8');
    } catch {
      console.error(
        `::error file=${inc.in || part.path},line=${inc.line}::${inc.kind} ${inc.target} does not resolve to a file ` +
        `(${relative(REPO_ROOT, inc.resolved)})`,
      );
      process.exit(1);
    }
    const rel = relative(REPO_ROOT, inc.resolved);
    order.push(rel);
    resolvedCount += 1;
    out.push(
      `-- --- begin ${rel} (was ${inc.kind} ${inc.target}) ---`,
      text.replace(/\s*$/, ''),
      `-- --- end ${rel} ---`,
    );
  }
  out.push('');
}

if (listOnly) {
  process.stdout.write(`${order.join('\n')}\n`);
} else {
  process.stdout.write(`${out.join('\n')}\n`);
}
console.error(
  `${parts.length} source files, ${resolvedCount} migrations inlined, ` +
  `${out.join('\n').length} characters.`,
);
