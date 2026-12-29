#!/usr/bin/env node
/* The verdict of a scoped workflow: did every job this change needs pass?
 *
 *   NEEDS='<toJSON(needs)>' node scripts/lib/ci-passed.mjs <workflow file> <this job>
 *
 * Fails closed. A skip counts as fine for one reason only: the Scope job
 * succeeded and the job's own condition, read here a second time from the
 * workflow file, says the change cannot reach it. A failed, cancelled, unknown
 * or missing job is red.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { jobBlocks } from './ci-scope.mjs';

/** Whether the Scope job's outputs put a job in scope. null = it has no gate. */
export function inScope(block, scope) {
  const cond = /^ {4}if: (.+)$/m.exec(block)?.[1];
  if (!cond) return null;
  const terms = cond.split('||').map((x) => x.trim());
  let asked = 0;
  let wanted = false;
  for (const term of terms) {
    const eq = /needs\.scope\.outputs\.([a-z_]+) == '([a-z]+)'/.exec(term);
    const has = /contains\(needs\.scope\.outputs\.([a-z_]+), '([^']+)'\)/.exec(term);
    const [, key, want] = eq || has || [];
    if (!key) continue;
    asked += 1;
    const got = scope.outputs?.[key];
    if (typeof got !== 'string' || got === '') throw new Error(`the Scope job wrote no "${key}"`);
    if (eq ? got === want : got.includes(want)) wanted = true;
  }
  if (!asked) return null;
  return wanted;
}

/** The problems, empty when everything this change needs has passed. */
export function problems(needs, source, self) {
  const jobs = [...jobBlocks(source)].filter(([name]) => name !== self);
  if (!jobs.length) return ['the workflow has no jobs'];
  const out = [];
  if (needs.scope?.result !== 'success') out.push(`scope: ${needs.scope?.result || 'missing'}`);
  for (const [name, block] of jobs) {
    if (name === 'scope') continue;
    const result = needs[name]?.result;
    if (result === 'success') continue;
    if (result !== 'skipped') { out.push(`${name}: ${result || 'missing'}`); continue; }
    let wanted = true;
    let why = 'skipped, and nothing says it may be';
    if (needs.scope?.result === 'success') {
      try {
        const answer = inScope(block, needs.scope);
        if (answer === false) wanted = false;
        else if (answer === true) why = 'skipped although this change reaches it';
      } catch (e) { why = `skipped, and ${e.message}`; }
    }
    if (wanted) out.push(`${name}: ${why}`);
  }
  return out;
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  const [, , file, self] = process.argv;
  const needs = JSON.parse(process.env.NEEDS || '{}');
  for (const [name, job] of Object.entries(needs)) console.log(`  ${String(job.result).padEnd(9)} ${name}`);
  const found = problems(needs, readFileSync(file, 'utf8'), self);
  if (found.length) { for (const p of found) console.log(`::error::${p}`); process.exit(1); }
  console.log('Everything this change needs has passed.');
}
