import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceLookupIntent, lookupInvoice } from './invoice-lookup.mjs';

const row = { id:'fixture-request',invoice_number:'77123456',vendor_name:'Example LLC',amount_due:125,
  due_date:'2026-12-01',workflow_status:'new',file_name:null,file_path:null,file_url:null };
function fixture(rows, files, filesError=false) {
  const calls=[];
  return { calls, client:{ from(table) {
    calls.push(['from',table]);
    return {select(){return this},eq(...args){calls.push(['eq',...args]);return this},
      in(...args){calls.push(['in',...args]);return this},
      limit(){return { data: table==='payment_requests' ? rows : files, error: table==='payment_request_files' && filesError ? {} : null };},
    };
  } } };
}
test('natural exact invoice lookup is not an instruction to write', () => {
  assert.deepEqual(invoiceLookupIntent("pull info and links for Example LLC, invoice #77123456\n\nWhat the person sees on SILO's Today page"), { reference:'77123456', vendor:'Example LLC' });
  assert.equal(invoiceLookupIntent('pay invoice #77123456'),null);
  assert.equal(invoiceLookupIntent('show invoice #77123456 and #77124567'),null);
});
test('exact request ignores empty top-level file fields and reads linked attachments', async () => {
  const {client,calls}=fixture([row],[{file_name:'Invoice 77123456.pdf'}]);
  const result=await lookupInvoice(client,'workspace',{reference:'77123456',vendor:'Example LLC'});
  assert.match(result.answer,/request_manager.html\?request=fixture-request/);
  assert.match(result.answer,/Invoice 77123456\.pdf/);
  assert.deepEqual(calls.filter(c=>c[1]==='company_entity_id'),[['eq','company_entity_id','workspace'],['eq','company_entity_id','workspace']]);
  assert.ok(calls.some(c=>c[1]==='payment_request_id'&&c[2]==='fixture-request'));
});
test('does not resolve a duplicate or claim an unavailable attachment lookup is empty', async () => {
  const duplicates=fixture([row,{...row,id:'other-request'}],[]);
  assert.match((await lookupInvoice(duplicates.client,'workspace',{reference:'77123456'})).answer,/More than one/);
  assert.equal(duplicates.calls.filter(c=>c[0]==='from').length,1);
  const denied=fixture([row],null,true);
  assert.match((await lookupInvoice(denied.client,'workspace',{reference:'77123456'})).answer,/couldn’t verify/);
});
