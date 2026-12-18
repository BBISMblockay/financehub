import test from 'node:test';
import assert from 'node:assert/strict';
import { createPurchaseStepReview } from '../../v2/beacon-purchase-step-review.mjs';

const company = 'b3edb49b-a8ef-4bf6-860a-fd8738efbc49';
const other = 'fcac31cc-d293-48d3-b9ca-830579cdf061';
const id = 'f6642ca0-f67d-46e9-8643-d0c64e4cff70';
const cardId = 'b9cbc0a5-6d8c-4645-801c-4b5ae5135a74';
function fixture() {
  const calls = [];
  const state = { company };
  const api = createPurchaseStepReview({
    getWorkspace: async () => ({ id: state.company }),
    invokeDraft: async (body) => {
      calls.push(body);
      if (state.reply) return state.reply(body);
      return body.inputs.value ? { ok:true, action:{ id:cardId, kind:'record_write',
        capability:'set_po_status', value:body.inputs.value, records:[{ record:'PO-200' }] } } :
        { ok:true, capability:'set_po_status', target:id, what:'PO-200', needs_input:[{
          key:'value', kind:'choice', choices:[{ value:'Factory Acknowledged', label:'Acknowledged' }]
        }] };
    }
  });
  return { api, state, calls };
}

test('Reads workspace-provided steps then stages an exact, scoped native card only', async () => {
  const { api,calls } = fixture();
  const picker = await api.load(id);
  assert.deepEqual(picker.choices, [{ value:'Factory Acknowledged', label:'Acknowledged' }]);
  const action = await api.prepare(picker, picker.choices[0].value);
  assert.equal(action.id, cardId);
  assert.deepEqual(calls, [{ mode:'draft_native_record', capability:'set_po_status', target:id,
    targets:[id], expected_company:company, inputs:{} }, { mode:'draft_native_record', capability:'set_po_status',
    target:id, targets:[id], expected_company:company, inputs:{ value:'Factory Acknowledged' } }]);
});

test('Invalid exact target, invented value and fabricated chooser do not draft', async () => {
  const { api,calls } = fixture();
  await assert.rejects(api.load('PO-200'), /exact purchase order/);
  const picker = await api.load(id);
  await assert.rejects(api.prepare(picker, 'Cancelled'), /available steps/);
  await assert.rejects(api.prepare({ ...picker }, picker.choices[0].value), /available steps/);
  assert.equal(calls.length,1);
});

test('Workspace switch invalidates prior choices and unexpected resolver outputs fail closed', async () => {
  const { api,state,calls } = fixture();
  const picker = await api.load(id);
  state.company = other;
  await assert.rejects(api.prepare(picker, picker.choices[0].value), /Workspace changed/);
  state.reply = () => ({ ok:true, capability:'set_po_status', target:'other', needs_input:[] });
  await assert.rejects(api.load(id), /No reviewable/);
  assert.equal(calls.length,2);
});

test('Double prepare calls invoke one draft; runner refusal is not shown as successful', async () => {
  const { api,state,calls } = fixture();
  const picker = await api.load(id);
  state.reply = () => ({ ok:false });
  const attempts = await Promise.allSettled([api.prepare(picker,picker.choices[0].value),
    api.prepare(picker,picker.choices[0].value)]);
  assert.deepEqual(attempts.map(x=>x.status), ['rejected','rejected']);
  assert.equal(calls.length,2);
});
