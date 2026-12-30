// PostgREST runs a call again, without end, when it fails with 40001
// (serialization_failure) or 40P01. A function that RAISES one to refuse a
// stale change therefore never answers: the page hangs until the gateway gives
// up and the call keeps running after that. Refuse with PT409 (HTTP 409).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

const DIR = new URL('../../supabase/migrations/', import.meta.url);
const RETRIED = /errcode\s*=\s*'(?:40001|40P01)'|raise\s+(?:exception\s+)?sqlstate\s+'(?:40001|40P01)'|errcode\s*=\s*'?(?:serialization_failure|deadlock_detected)|raise\s+(?:exception\s+)?(?:serialization_failure|deadlock_detected)/i;
// Only whole comment lines go: two dashes later in a line may be inside a message.
const raises = (sql) => RETRIED.test(sql.replace(/^\s*--.*$/gm, ''));
// The ones that did, as they stood when 20261230070000 put their functions
// right. Never add to this: a file is judged by being on it, not by its date,
// because one with an earlier date can still be merged, and applied, later.
const BEFORE = {
  '20260926082115_product_workflow_preview.sql': '9cc3f47bdbbf',
  '20260927074820_product_studio_variant_spread.sql': 'e0d44c9eee05',
  '20260929074429_on_deck_preview.sql': '761913e3636c',
  '20260930120000_product_studio_ready_for_po.sql': '759817da0c95',
  '20261004120000_on_deck_coding_review.sql': 'ea71aaeff4df',
  '20261008212803_on_deck_action_loop.sql': '36626560720c',
  '20261014120000_on_deck_review_action.sql': '8b254b6d5225',
  '20261015013000_on_deck_evidence_drift_warns.sql': '101771213c4e',
  '20261110086000_affiliate_portal.sql': '09a9eb249565',
  '20261201180000_affiliate_rep_signin_when_intake_closed.sql': 'd8c006505a48',
  '20261217190000_private_owner_pay_review.sql': 'fe084f967132',
  '20261217214030_owner_pay_review_letter_benefits.sql': '75b2754785a2',
  '20261217215614_owner_pay_review_medical_rates.sql': '0c0daad193de',
  '20261217221200_owner_pay_review_benefit_participation.sql': '32f4b55de4ee',
  '20261217230610_owner_pay_review_decision_revision.sql': '27884d62d2cb',
  '20261221010000_beacon_remaining_actions.sql': '10e867d50580',
  '20261221020000_beacon_last_page_actions.sql': 'b576da90e940',
  '20261221030000_beacon_po_line_qty.sql': 'c2922e917a12',
  '20261223020000_work_on_board_rows.sql': 'acdd76b6d367',
  '20261223080000_follow_through_on_boards.sql': '9822061671cf',
  '20261224010000_silo_findings.sql': 'd9f2f44b438b',
  '20261224060000_silo_personal_desk.sql': '4f3a57a6856a',
  '20261229184500_owner_pay_review_benefits.sql': '6df8c8e60c1f',
  '20261229190000_tracker_findings_and_handoffs.sql': '964edc7e6044',
  '20261229200000_owner_pay_review_letter_template.sql': 'b2f76a758bbb',
};
const offends = (files) => files.filter(([name, sql]) => raises(sql) && BEFORE[name] !== createHash('sha256').update(sql).digest('hex').slice(0, 12)).map(([name]) => name);
const all = readdirSync(DIR).filter((f) => f.endsWith('.sql') && !f.startsWith('20261230070000_')).map((f) => [f, readFileSync(new URL(f, DIR), 'utf8')]);

test('no other migration raises a code PostgREST retries', () => {
  assert.deepEqual(offends(all), [], "refuse with errcode = 'PT409'");
});
test('one with an earlier date, or an old one changed, is caught too', () => {
  const [old] = Object.keys(BEFORE), sql = all.find(([f]) => f === old)[1];
  assert.deepEqual(offends([['20261230065000_late.sql', "raise exception 'x' using errcode = '40001';"], [old, sql], [old, sql + '\n']]), ['20261230065000_late.sql', old]);
});
test('the production check looks for the same forms', () => {
  const check = readFileSync(new URL('../../supabase/verify_v2_schema.d/stale_change_refused_once.sql', import.meta.url), 'utf8');
  assert.ok(check.includes(RETRIED.source.replaceAll("'", "''").replaceAll('(?:', '(')), 'keep the two patterns the same');
});
test('and it knows one when it sees one', () => {
  for (const bad of ["raise exception 'x' using errcode = '40001';", "raise exception 'x' using errcode='40001'", "raise exception 'x' using errcode = 'serialization_failure';", "raise sqlstate '40P01'", "raise exception 'This changed -- reload it.' using errcode = '40001';"]) assert.ok(raises(bad), bad);
  for (const good of ["raise exception 'x' using errcode = 'PT409';", "exception when sqlstate '40001' then null;", '-- never errcode = \'40001\'']) assert.ok(!raises(good), good);
});
