/* The four files every PR used to append to, and the fragment directory that
 * replaces the append.
 *
 * WHY. Measured over the 25 merges to 2026-12-07: docs/ops/CHANGELOG.md was
 * touched by 23 of them, supabase/verify_v2_schema.sql by 15,
 * supabase/apply_all_post_merge.sql by 14 and supabase/README.md by 14. Every
 * one of those was an append at the end of the file, which is the one edit git
 * cannot merge: two branches adding different text after the same last line
 * conflict every time. So every open PR had to be re-synced after every merge,
 * and the conflict was never about the work.
 *
 * The fix is not a smarter merge, it is to stop writing to a shared line. Each
 * base file is FROZEN -- its existing content stays exactly as it is, so every
 * test that reads it and every reader that links to a line still finds what it
 * found -- and a change now drops ONE NEW FILE into the matching directory.
 * Two PRs adding two files conflict over nothing.
 *
 * Reading a shared file means base + fragments in filename order. That is what
 * this module is for: scripts/verify-schema-remote.mjs reads the verify file
 * this way, scripts/build-post-merge.mjs composes the rebuild this way, and a
 * test asserting its own new check should read it this way rather than reading
 * the frozen base, which will never contain anything new again.
 *
 * Read-only. No database, no network.
 */
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';

/** Repo root, from this file's own location. */
export const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

/* A fragment directory's own README.md is the convention note, not a
 * fragment. Nothing else in the directory is exempt. */
export const CONVENTION_NOTE = 'README.md';

export const SHARED_FILES = {
  changelog: {
    base: 'docs/ops/CHANGELOG.md',
    dir: 'docs/ops/changelog.d',
    ext: '.md',
    // A fragment is named for the day and the change: 2026-12-07-cost-guard.md
    name: /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.md$/,
    nameHint: 'YYYY-MM-DD-short-slug.md, lower case, hyphens only',
  },
  applyAll: {
    base: 'supabase/apply_all_post_merge.sql',
    dir: 'supabase/post_merge.d',
    ext: '.sql',
    // Named for the migration version it carries, so filename order IS apply
    // order. 99999999999999_* is the deliberate "stays last" slot.
    name: /^\d{14}_[a-z0-9][a-z0-9_]*\.sql$/,
    nameHint: 'the migration version, an underscore, then its name: 20261207180000_silo_action_history.sql',
  },
  verify: {
    base: 'supabase/verify_v2_schema.sql',
    dir: 'supabase/verify_v2_schema.d',
    ext: '.sql',
    name: /^[a-z0-9][a-z0-9_-]*\.sql$/,
    nameHint: 'lower case, letters digits _ and -, ending .sql',
  },
  supabaseReadme: {
    base: 'supabase/README.md',
    dir: 'supabase/README.d',
    ext: '.md',
    name: /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.md$/,
    nameHint: 'YYYY-MM-DD-short-slug.md, lower case, hyphens only',
  },
};

export const SHARED_KEYS = Object.keys(SHARED_FILES);

function spec(key) {
  const s = SHARED_FILES[key];
  if (!s) throw new Error(`unknown shared file ${JSON.stringify(key)}; one of ${SHARED_KEYS.join(', ')}`);
  return s;
}

/**
 * Fragment paths for one shared file, repo-relative, in filename order.
 * Filename order is byte order on the plain ASCII the naming rule allows, so
 * it is the same on every machine -- no locale collation involved.
 */
export function fragmentNames(key, root = REPO_ROOT) {
  const s = spec(key);
  const dir = join(root, s.dir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n !== CONVENTION_NOTE && !n.startsWith('.'))
    .filter((n) => statSync(join(dir, n)).isFile())
    .sort();
}

export function fragmentPaths(key, root = REPO_ROOT) {
  const s = spec(key);
  return fragmentNames(key, root).map((n) => `${s.dir}/${n}`);
}

/**
 * The shared file as its readers should see it: the frozen base first, then
 * every fragment in filename order. `parts` keeps each piece's own path, so a
 * caller reporting a problem can name the file it is really in.
 */
export function readShared(key, root = REPO_ROOT) {
  const s = spec(key);
  const parts = [{ path: s.base, text: readFileSync(join(root, s.base), 'utf8') }];
  for (const rel of fragmentPaths(key, root)) {
    parts.push({ path: rel, text: readFileSync(join(root, rel), 'utf8') });
  }
  // A blank line between pieces, which is a statement boundary in SQL and a
  // paragraph break in markdown, so one joiner serves both.
  return { parts, text: parts.map((p) => p.text.replace(/\s*$/, '')).join('\n\n') + '\n' };
}

/** Convenience for the common case: just the combined text. */
export function readSharedText(key, root = REPO_ROOT) {
  return readShared(key, root).text;
}

/**
 * Every `\i` / `\ir` include in a piece of psql input, with the migration file
 * it resolves to. `\i` is relative to psql's working directory, which for
 * apply_all_post_merge.sql is `supabase/`; `\ir` is relative to the file doing
 * the including, which is what a fragment in post_merge.d uses.
 */
export function includesIn(text, { path, root = REPO_ROOT } = {}) {
  const out = [];
  const lines = String(text ?? '').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\s*\\(ir?)\s+(\S+)\s*$/.exec(lines[i]);
    if (!m) continue;
    const [, kind, target] = m;
    const relativeTo = kind === 'ir' && path
      ? join(root, dirname(path))
      : join(root, 'supabase');
    out.push({
      kind: `\\${kind}`,
      target,
      line: i + 1,
      in: path || null,
      resolved: resolve(relativeTo, target),
    });
  }
  return out;
}

/**
 * The migrations a rebuild replays, in order: every `\i` / `\ir` in
 * apply_all_post_merge.sql and then in each post_merge.d fragment, as
 * repo-relative paths. This is what a test should assert order against --
 * `apply_all_post_merge.sql` alone no longer ends with the report-catalog
 * cleanup, because that include is the all-nines fragment now.
 */
export function rebuildIncludeOrder(root = REPO_ROOT) {
  const { parts } = readShared('applyAll', root);
  return parts
    .flatMap((p) => includesIn(p.text, { path: p.path, root }))
    .map((inc) => relative(root, inc.resolved).split(sep).join('/'));
}
