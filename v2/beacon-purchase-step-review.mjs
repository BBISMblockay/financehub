// PO Canvas controls: use the existing runner as the signed-in caller. This
// adapter can reach only draft_native_record, never approve/run or provider IO.
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const capability = 'set_po_status';

export function createPurchaseStepReview({ invokeDraft, getWorkspace }) {
  // Choices belong only to this mounted canvas instance. A typed label or a
  // record loaded before switching company cannot silently turn into a draft.
  const selections = new WeakMap();
  async function workspace() {
    const company = await getWorkspace();
    if (typeof company?.id !== 'string' || !UUID.test(company.id) || company._staleReconcile) {
      throw new Error('Current workspace could not be verified');
    }
    return company.id;
  }
  const body = (company, target, inputs) => ({
    mode: 'draft_native_record', capability, target, targets: [target],
    inputs, expected_company: company
  });

  return {
    async load(poId) {
      if (typeof poId !== 'string' || !UUID.test(poId)) throw new Error('Open an exact purchase order first');
      const company = await workspace();
      const reply = await invokeDraft(body(company, poId, {}));
      if (await workspace() !== company) throw new Error('Workspace changed. Open the purchase order again.');
      const prompt = reply?.needs_input?.[0];
      if (reply?.ok !== true || reply.capability !== capability || reply.target !== poId || reply.action ||
        reply.needs_input?.length !== 1 || prompt?.key !== 'value' || prompt?.kind !== 'choice' ||
        !Array.isArray(prompt.choices) || !prompt.choices.length) {
        throw new Error('No reviewable purchase-order steps were verified');
      }
      const choices = prompt.choices.map(row => {
        if (typeof row?.value !== 'string' || !row.value.trim()) throw new Error('Could not read purchase-order steps');
        return Object.freeze({ value: row.value, label: typeof row.label === 'string' && row.label ? row.label : row.value });
      });
      const picker = Object.freeze({ title: 'Change purchase-order step', record: reply.what, choices: Object.freeze(choices) });
      selections.set(picker, { company, poId, values: new Set(choices.map(row => row.value)) });
      return picker;
    },
    async prepare(picker, value) {
      const saved = selections.get(picker);
      if (!saved || !saved.values.has(value)) throw new Error('Choose one of the available steps');
      if (await workspace() !== saved.company) throw new Error('Workspace changed. Open the purchase order again.');
      if (!selections.delete(picker)) throw new Error('This step choice is already being prepared');
      const reply = await invokeDraft(body(saved.company, saved.poId, { value }));
      const action = reply?.action;
      if (await workspace() !== saved.company) throw new Error('Workspace changed. Check Open Work in the original workspace.');
      if (reply?.ok !== true || reply.needs_input || action?.kind !== 'record_write' ||
        action?.capability !== capability || typeof action.id !== 'string' || !UUID.test(action.id) ||
        action.value !== value || action.records?.length !== 1) {
        throw new Error('No matching review card was returned. Check Open Work.');
      }
      return action;
    }
  };
}
