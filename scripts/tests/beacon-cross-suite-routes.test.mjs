import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { matchReviewedFieldIntent } from '../../v2/beacon-reviewed-fields.mjs';
import { productEvidenceIntent } from '../../v2/beacon-product-evidence.mjs';
const window={ SiloBeaconReviewedFields:{match:matchReviewedFieldIntent}, SiloBeaconProductEvidence:{match:productEvidenceIntent} };
vm.runInNewContext(await readFile(new URL('../../v2/beacon-native-work.js',import.meta.url),'utf8'),{window});
const match=(q, context)=>window.SiloBeaconNativeWork.match(q,context);
test('one canvas composer selects different work across finance, product, purchasing, tasks, launch, and reports',()=>{
 const ops=[
  ['Check month-end readiness for 2026-12','finance_month_end'],
  ['Find card payment candidates for 517cba68-f039-4b82-a791-211895e4f67a within 30 days','finance_card_candidates'],
  ['Show stock for SKU ABC-1','native_product_evidence'],
  ['Show catalog details for SKU ABC-1','native_product_evidence'],
  ['Update factory contact phone for "Test factory" to +1 503 555 0100','reviewed_native_field'],
  ['Set task due date for "Review samples" to 2027-01-12','reviewed_native_field'],
  ['Archive a launch','launch_archive_review'],
  ['Restore a launch','launch_archive_review'],
  ['Rename a private report','private_report_rename'],
  ['Save this as a private report','private_report_save'],
  ['Draft a customer invoice','customer_invoice_draft'],
  ['Turn this invoice into a payment request','payment_request_draft'],
 ];
 for(const [utterance,target] of ops)assert.equal(match(utterance)?.id,target,utterance);
});
test('a saved report review gets only the explicit current answer and unrelated commands retain their normal route',()=>{
 const reportAnswer={q:'test',res:{answer:'sample',queries:['select 1'],good:[0]}};
 assert.equal(match('Save this as a private report',{reportAnswer}).values.answer,reportAnswer);
 assert.equal(match('Save this as a private report').values.answer,null);
 for(const q of ['Send a Stripe invoice','Approve a launch and publish it','Close the books','Post a journal','Archive a launch and email the owner']) assert.equal(match(q),null,q);
});

test('Beacon waits for scoped intent adapters before making its composer interactive', async () => {
 const html = await readFile(new URL('../../v2/today.html',import.meta.url),'utf8');
 assert.match(html, /nativeAdapters = beaconPreview \? Promise\.allSettled\(\[[\s\S]+?import\('\.\/beacon-reviewed-fields\.mjs[^']*'\)[\s\S]+?import\('\.\/beacon-product-evidence\.mjs[^']*'\)/);
 assert.ok(html.indexOf('await nativeAdapters') < html.indexOf('await window.SiloToday.boot('));
 const shell = await readFile(new URL('../../v2/today-canvas.js', import.meta.url), 'utf8');
 assert.match(shell, /isCurrent: function \(\) \{[\s\S]*?S\.nativeWork === state && S\.company\?\.id === companyId && S\.userId === userId/);
});
