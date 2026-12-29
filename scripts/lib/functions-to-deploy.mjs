/**
 * Which edge functions a merge has to deploy.
 *
 * Not only the ones whose own directory changed. The CLI bundles every file a
 * function imports, so one that borrows a file from another function
 * (`../silo-chat/model-request-lib.mjs`) or from `_shared/` keeps running the
 * old copy until it is deployed too. Measured 2026-12-29: a merge changed two
 * silo-chat files, silo-chat was deployed, and two functions that import them
 * stayed on the old ones and held the Deployment drift check red.
 *
 * Reads the source rather than keeping a list of who borrows what.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { FN_DIR, deployableSlug, slugOfPath } from './function-drift-slugs.mjs';

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CODE = /\.(?:ts|tsx|js|mjs|json)$/;
// `import x from './a'`, `export … from './a'`, `import './a'`, `import('./a')`.
// A match inside a comment only ever deploys one function too many.
const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

/** Every repo path a function's bundle carries, its own entry file included.
 *  @param {string} root repo root @param {string} slug @returns {Set<string>} */
export function bundledPaths(root, slug) {
  const seen = new Set();
  const queue = [`${FN_DIR}/${slug}/index.ts`];
  while (queue.length) {
    const path = queue.pop();
    if (seen.has(path) || !CODE.test(path) || !existsSync(join(root, path))) continue;
    seen.add(path);
    if (path.endsWith('.json')) continue;
    for (const [, spec] of readFileSync(join(root, path), 'utf8').matchAll(IMPORT)) {
      queue.push(posix.normalize(posix.join(dirname(path), spec)));
    }
  }
  return seen;
}

/** @param {string} root repo root
 *  @param {string[]} touched repo paths the merge added or changed
 *  @returns {{ slugs: string[], notes: string[] }} */
export function functionsToDeploy(root, touched) {
  const changed = new Set(touched.map((p) => p.trim()).filter(Boolean));
  const own = new Set([...changed].map(slugOfPath).filter(Boolean));
  const notes = [];
  const slugs = new Set();
  for (const slug of own) {
    if (!deployableSlug(slug)) continue;
    if (!SLUG.test(slug)) notes.push(`::warning::skipping ${slug} -- not a function slug`);
    // A function deleted in this push has nothing to deploy.
    else if (!existsSync(join(root, FN_DIR, slug, 'index.ts'))) notes.push(`note: ${slug} has no index.ts at this commit; skipping`);
    else slugs.add(slug);
  }
  for (const entry of readdirSync(join(root, FN_DIR), { withFileTypes: true })) {
    const slug = entry.name;
    if (!entry.isDirectory() || !SLUG.test(slug) || slugs.has(slug)) continue;
    const borrowed = [...bundledPaths(root, slug)].filter((p) => changed.has(p));
    if (!borrowed.length) continue;
    slugs.add(slug);
    notes.push(`note: ${slug} borrows ${borrowed.join(', ')}; deploying it too`);
  }
  return { slugs: [...slugs].sort(), notes };
}
