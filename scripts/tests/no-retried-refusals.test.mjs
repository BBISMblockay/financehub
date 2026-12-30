// PostgREST runs a call again, without end, when it fails with 40001
// (serialization_failure) or 40P01. A function that RAISES one to refuse a
// stale change therefore never answers: the page hangs until the gateway gives
// up and the call keeps running after that. Refuse with PT409 (HTTP 409).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';

const DIR = new URL('../../supabase/migrations/', import.meta.url), FROM = '20261230070000';
const RETRIED = /errcode\s*=\s*'(?:40001|40P01)'|sqlstate\s+'(?:40001|40P01)'|errcode\s*=\s*'?(?:serialization_failure|deadlock_detected)|raise\s+(?:exception\s+)?(?:serialization_failure|deadlock_detected)/i;
const raises = (sql) => RETRIED.test(sql.replace(/--.*$/gm, ''));

test('no migration since then raises a code PostgREST retries', () => {
  const later = readdirSync(DIR).filter((f) => f.endsWith('.sql') && f.slice(0, 14) > FROM);
  assert.deepEqual(later.filter((f) => raises(readFileSync(new URL(f, DIR), 'utf8'))), [], "refuse with errcode = 'PT409'");
});
test('and it knows one when it sees one', () => {
  for (const bad of ["raise exception 'x' using errcode = '40001';", "raise exception 'x' using errcode='40001'", "raise exception 'x' using errcode = 'serialization_failure';", "raise sqlstate '40P01'"]) assert.ok(raises(bad), bad);
  for (const good of ["raise exception 'x' using errcode = 'PT409';", '-- never errcode = \'40001\'']) assert.ok(!raises(good), good);
});
