/* Beacon prepares an unsaved, typed handoff. The destination owns validation
 * and saving. Never transmit form values to another page or execute an action. */
(function (global) {
  'use strict';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const weekday = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const plain = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
  const quantity = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 100000000 ? String(v) : '';
  const cost = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100000000 ? String(v) : '';
  const reportId = (v) => typeof v === 'string' && UUID.test(v) ? v : '';
  const currency = (v) => typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? v : '';

  const BILL_FIELDS = ['vendor_name', 'request_type', 'amount_due', 'invoice_number', 'due_date', 'location_name', 'notes_comments'];

  // SKU -> number text, as silo-chat sends it; anything else is dropped.
  function lineMap(source) {
    const out = {};
    if (!source || typeof source !== 'object' || Array.isArray(source)) return out;
    for (const [k, v] of Object.entries(source).slice(0, 200)) {
      if (typeof k === 'string' && k.trim() && k.length <= 100 && !/[\u0000-\u001f\u007f]/.test(k) &&
          typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v)) out[k.trim()] = v;
    }
    return out;
  }

  const catalog = Object.freeze({
    purchase_order_draft: Object.freeze({
      title: 'Purchase order draft',
      description: 'This is a PO form preview, not a new calculator. Only order a positive quantity after verifying the item and demand. Nothing has been saved or sent.',
      route: '/v2/po-builder.html',
      routeLabel: 'Open PO Builder',
      boundary: 'This preview does not create a PO. Review and enter these values in PO Builder to save.',
      fields: [
        ['sku', 'SKU', 'text', 100, true],
        ['supplier', 'Factory or supplier', 'text', 120, true],
        ['quantity', 'Quantity', 'number', null, true, '1', '1'],
        ['unitCost', 'Unit cost', 'number', null, true, '0', 'any'],
        ['currency', 'Currency', 'text', 3, true]
      ],
      read(source) {
        const p = source.purchaseOrder || {};
        return { sku: plain(p.sku, 100), supplier: plain(p.supplier, 120), quantity: quantity(p.quantity),
          unitCost: cost(p.unitCost), currency: currency(p.currency) };
      }
    }),
    po_expected_arrival: Object.freeze({
      title: 'Change PO arrival date',
      read(source) { return { poName: plain(source.poName, 100), next: plain(source.next, 10) }; }
    }),
    launch_archive_review: Object.freeze({
      title: 'Review launch archive or restore',
      read(source) { return { archive: source.archive === true, title: plain(source.title, 160) }; }
    }),
    record_create: Object.freeze({
      title: 'Create a record',
      read(source) {
        const fields = {};
        const f = source.fields && typeof source.fields === 'object' && !Array.isArray(source.fields) ? source.fields : {};
        for (const [k, v] of Object.entries(f)) if (/^[a-z_][a-z0-9_]{0,62}$/.test(k) && typeof v === 'string') fields[k] = v.slice(0, 5000);
        return { capability: plain(source.capability, 80), fields };
      }
    }),
    record_edit: Object.freeze({
      title: 'Edit a record',
      read(source) {
        const fields = {};
        const f = source.fields && typeof source.fields === 'object' && !Array.isArray(source.fields) ? source.fields : {};
        for (const [k, v] of Object.entries(f)) if (/^[a-z_][a-z0-9_]{0,62}$/.test(k) && typeof v === 'string') fields[k] = v.slice(0, 20000);
        const out = { capability: plain(source.capability, 80), fields };
        if (typeof source.name === 'string') out.name = plain(source.name, 150);
        return out;
      }
    }),
    record_work: Object.freeze({
      title: 'Review an action',
      read(source) {
        const fields = {};
        const f = source.fields && typeof source.fields === 'object' && !Array.isArray(source.fields) ? source.fields : {};
        for (const [k, v] of Object.entries(f)) if (/^[a-z_][a-z0-9_]{0,62}$/.test(k) && typeof v === 'string') fields[k] = v.slice(0, 20000);
        const out = { capability: plain(source.capability, 80), fields };
        if (['create', 'edit', 'delete', 'run'].includes(source.mode)) out.mode = source.mode;
        if (typeof source.name === 'string') out.name = plain(source.name, 150);
        return out;
      }
    }),
    po_line_costs: Object.freeze({
      title: 'Change PO line costs',
      read(source) { return { poName: plain(source.poName, 100), lines: lineMap(source.lines) }; }
    }),
    po_line_qty: Object.freeze({
      title: 'Change PO line quantities',
      read(source) { return { poName: plain(source.poName, 100), lines: lineMap(source.lines) }; }
    }),
    shipment_receive: Object.freeze({
      title: 'Receive a shipment',
      read(source) { return { poName: plain(source.poName, 100), date: plain(source.date, 10), lines: lineMap(source.lines) }; }
    }),
    payment_approve: Object.freeze({
      title: 'Approve a payment request',
      read(source) { return { name: plain(source.name, 150) }; }
    }),
    customer_invoice_draft: Object.freeze({
      title: 'Customer invoice draft',
      read() { return {}; }
    }),
    payment_request_draft: Object.freeze({
      title: 'Payment request draft',
      route: '/v2/purchase_request2.html',
      read() { return {}; }
    }),
    finance_month_end: Object.freeze({
      title: 'Month-end readiness',
      read(source) { return { period: plain(source.period, 7) }; }
    }),
    finance_card_candidates: Object.freeze({
      title: 'Card payment candidates',
      read(source) { return { transactionId: reportId(source.transactionId), days: source.days === 30 ? 30 : 7 }; }
    }),
    private_report_rename: Object.freeze({
      title: 'Rename a private report',
      read() { return {}; }
    }),
    private_report_save: Object.freeze({
      title: 'Save this as a private report',
      read(source) { return { answer: source.reportAnswer || null }; }
    }),
    report_schedule_preview: Object.freeze({
      title: 'Report schedule preview',
      description: 'Choose when the report should run. This preview hasn’t activated a schedule and won’t send email.',
      route: '/v3/dashboard.html',
      routeLabel: 'Open saved report',
      boundary: 'Review recipients and confirm delivery in the report’s scheduling controls. Preview settings are not saved there.',
      fields: [
        ['weekday', 'Weekly on', 'select', null, true],
        ['time', 'Time', 'time', null, true],
        ['timezone', 'Time zone', 'text', 80, true]
      ],
      read(source) {
        return { weekday: '', time: '', timezone: plain(source.timezone, 80) };
      }
    })
  });

  function prepare(id, context) {
    if (!Object.prototype.hasOwnProperty.call(catalog, id)) return null;
    const cap = catalog[id];
    const source = context || {};
    const schedule = id === 'report_schedule_preview';
    return {
      id,
      reportId: schedule ? reportId(source.reportId) : '',
      reportTitle: schedule && reportId(source.reportId) ? plain(source.reportTitle, 140) : '',
      values: cap.read(source)
    };
  }

  function match(question, context) {
    const fieldIntent = global.SiloBeaconReviewedFields?.match(question);
    if (fieldIntent) return { id: 'reviewed_native_field', intent: fieldIntent };
    const productIntent = global.SiloBeaconProductEvidence?.match(question);
    if (productIntent) return { id: 'native_product_evidence', intent: productIntent };
    if (typeof question !== 'string' || question.length > 220) return null;
    const q = question.trim().toLowerCase().replace(/[’]/g, "'").replace(/[.!?]+$/, '').trim();
    const request = /^(?:(?:can|could|would|will) you\s+|please\s+)?/;
    const bare = q.replace(request, '')
      .replace(/[.!?]\s+(?:please )?(?:do not|don't) (?:save or send anything|save or send|send or save|save anything|send anything|save|send)[.!?]*$/, '');
    const close = bare.match(/^(?:(?:show(?: me)?|review|check) (?:the )?)?(?:month[- ]end|month[- ]close) readiness(?: for ([1-9]\d{3}-(?:0[1-9]|1[0-2])))?$/);
    if (close) return prepare('finance_month_end', { period: close[1] });
    const payment = bare.match(/^(?:(?:show(?: me)?|find|review) )?(?:the )?card payment (?:match )?candidates for ([a-f0-9-]{36})(?: (?:within|in) (7|30) days)?$/);
    if (payment && UUID.test(payment[1])) return prepare('finance_card_candidates', { transactionId: payment[1], days: Number(payment[2]) });
    if (/^(?:review )?(?:save|keep) (?:this|the current answer) as a private report$/.test(bare)) return prepare('private_report_save', context);
    if (/^(?:rename|change the title of) (?:a |my |the )?private report$/.test(bare)) return prepare('private_report_rename', context);
    // Only prepare. Sending, paying, approval, and combined directives bypass this lane.
    // Exact wording opens a review; no mutation is ever run by the prompt.
    if (/^(?:archive|restore) (?:a |the )?launch$/.test(bare)) {
      return prepare('launch_archive_review', { archive: bare.startsWith('archive ') });
    }
    const arrival = bare.match(/^(?:change|update|set) (?:the )?(?:expected )?arrival(?: date)? (?:on|for|of) (?:purchase order |po )?(po[-_][a-z0-9_-]+)(?: to (\d{4}-\d{2}-\d{2}))?$/);
    if (arrival) {
      const exactName = question.match(/\bpo[-_][a-z0-9_-]+\b/i)?.[0] || arrival[1];
      return prepare('po_expected_arrival', { poName: exactName, next: arrival[2] });
    }
    if (/^(?:change|update|set) (?:the )?(?:expected )?arrival date (?:on|for|of) (?:a |an |the )?(?:po|purchase order)$/.test(bare)) {
      return prepare('po_expected_arrival', context);
    }
    if (/^(?:draft|prepare|create|make|start|open) (?:me )?(?:a |the )?(?:customer|sales|stripe) invoice(?: draft)?$/.test(bare)
      || /^(?:show(?: me)?|open|preview) (?:a |the )?customer invoice draft(?: preview)?$/.test(bare)
      || /^(?:draft|prepare) (?:a |the )?invoice for (?:a |the )?customer$/.test(bare)) {
      return prepare('customer_invoice_draft', context);
    }
    if (/^(?:show(?: me)?|open|preview) (?:me )?(?:a |the )?(?:preview (?:for|of) (?:a |the )?)?(?:purchase order|po) draft(?: preview)?(?: from (?:this|the) calculator)?$/.test(bare)) {
      return prepare('purchase_order_draft', context);
    }
    if (/^(?:upload|attach|drop|add) (?:an? |this |the )?(?:vendor )?(?:invoice|receipt|pdf|document) (?:to|into|in|for) (?:the )?(?:request manager|payment request|ap review|accounts payable)$/.test(bare)
      || /^(?:draft|prepare|start|create|open) (?:me )?(?:a |the )?(?:payment request|vendor payment request|ap request)(?: draft| from (?:this|an?|the) (?:invoice|receipt|pdf))?$/.test(bare)) {
      return prepare('payment_request_draft', context);
    }
    if (/^(?:turn|convert) (?:this|that|the) (?:vendor )?(?:invoice|receipt|pdf|document) into (?:a |the )?(?:payment request|ap request)$/.test(bare)) {
      return prepare('payment_request_draft', context);
    }
    // Exact opt-in phrasing only. Do not intercept sending, ordinary reads,
    // combined requests or the existing 'Every Monday' scheduling path.
    if (/^(?:draft (?:me )?(?:a |the )?(?:purchase order|po)|(?:create|make|prepare|open) (?:me )?(?:a |the )?(?:draft (?:purchase order|po)|(?:purchase order|po) draft))(?: (?:from (?:(?:this|that)(?: calculator)?|the (?:current )?calculator)|for (?:this|that)))?$/.test(bare)) {
      return prepare('purchase_order_draft', context);
    }
    if (/^(?:show(?: me)? (?:the |a )?report schedule preview|preview (?:the |a )?(?:report schedule|schedule for (?:this|the) report)|prepare (?:a |the )?report schedule (?:preview|draft)|prepare (?:a |the )?(?:preview|draft) (?:report schedule|schedule for (?:this|the) report))$/.test(bare)) {
      return prepare('report_schedule_preview', context);
    }
    return null;
  }

  // This response lane accepts a typed preparation only, never a URL, an
  // approval request, a mutation, or selector-controlled native routing.
  function fromServerSkill(skill) {
    if (!skill || typeof skill !== 'object' || Array.isArray(skill)) return null;
    const keys = Object.keys(skill);
    if (skill.id === 'purchase_order_draft') {
      // A PREFILL from what the person named (silo-chat checks the same
      // shape): the form looks every value up again and the person presses.
      if (keys.some(key => key !== 'id' && key !== 'values')) return null;
      const draft = prepare('purchase_order_draft');
      if (!draft || !('values' in skill)) return draft;
      const v = skill.values;
      if (!v || typeof v !== 'object' || Array.isArray(v) ||
          !Object.keys(v).every(key => ['factory','sku','quantity'].includes(key))) return null;
      const seed = {};
      for (const [key, limit] of [['factory',150],['sku',100]]) {
        if (!(key in v)) continue;
        if (typeof v[key] !== 'string' || !v[key].trim() || v[key].length > limit ||
            /[\u0000-\u001f\u007f]/.test(v[key])) return null;
        seed[key] = v[key].trim();
      }
      if ('quantity' in v) {
        if (!Number.isInteger(v.quantity) || v.quantity < 1 || v.quantity > 100000) return null;
        seed.quantity = v.quantity;
      }
      draft.values = { ...(draft.values || {}), ...seed };
      return draft;
    }
    if (skill.id === 'po_expected_arrival' || skill.id === 'launch_archive_review') {
      // A prefill the person checks: the review finds the record again and
      // nothing saves until they press. Same shapes silo-chat checks.
      if (keys.some(key => key !== 'id' && key !== 'values')) return null;
      const v = skill.values || {};
      if (typeof v !== 'object' || Array.isArray(v)) return null;
      const allowed = skill.id === 'po_expected_arrival' ? ['poName', 'next'] : ['archive', 'title'];
      if (!Object.keys(v).every(key => allowed.includes(key))) return null;
      for (const key of ['poName', 'next', 'title']) {
        if (key in v && (typeof v[key] !== 'string' || /[\u0000-\u001f\u007f]/.test(v[key]))) return null;
      }
      if (skill.id === 'launch_archive_review' && typeof v.archive !== 'boolean') return null;
      return prepare(skill.id, v);
    }
    if (skill.id === 'po_line_costs' || skill.id === 'po_line_qty' || skill.id === 'shipment_receive' || skill.id === 'payment_approve') {
      // A prefill the person checks: the review reads the PO (or bill) again
      // and nothing saves until they press.
      if (keys.some(key => key !== 'id' && key !== 'values')) return null;
      const v = skill.values || {};
      if (typeof v !== 'object' || Array.isArray(v)) return null;
      const allowed = skill.id === 'po_line_costs' || skill.id === 'po_line_qty' ? ['poName', 'lines'] : skill.id === 'shipment_receive' ? ['poName', 'date', 'lines'] : ['name'];
      if (!Object.keys(v).every(key => allowed.includes(key))) return null;
      for (const key of ['poName', 'date', 'name']) {
        if (key in v && (typeof v[key] !== 'string' || /[\u0000-\u001f\u007f]/.test(v[key]))) return null;
      }
      return prepare(skill.id, v);
    }
    if (skill.id === 'payment_request_draft') {
      // What the person typed about a new bill (silo-chat checks the same
      // shape): the form checks it again and nothing is filed until they press.
      if (keys.some(key => !['id', 'values', 'correction'].includes(key)) || ('correction' in skill && skill.correction !== true)) return null;
      const draft = prepare('payment_request_draft');
      const v = 'values' in skill ? skill.values : {};
      if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.keys(v).every(key => BILL_FIELDS.includes(key)) ||
          Object.values(v).some(x => typeof x !== 'string' || x.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(x))) return null;
      draft.values = { ...v };
      if (skill.correction) draft.correction = true;
      return draft;
    }
    if (skill.id === 'customer_invoice_draft') {
      // Opens empty: the person picks a customer Stripe knows.
      return keys.every(key => key === 'id') ? prepare('customer_invoice_draft') : null;
    }
    if (skill.id === 'record_edit') {
      if (keys.some(key => key !== 'id' && key !== 'values')) return null;
      const v = skill.values;
      if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.capability !== 'string' ||
          !/^[a-z][a-z0-9_]{1,79}$/.test(v.capability) || !Object.keys(v).every(key => ['capability', 'fields', 'name'].includes(key)) ||
          ('name' in v && (typeof v.name !== 'string' || v.name.length > 150 || /[\u0000-\u001f\u007f]/.test(v.name)))) return null;
      const f = v.fields || {};
      if (typeof f !== 'object' || Array.isArray(f) ||
          Object.entries(f).some(([k, x]) => typeof x !== 'string' || x.length > 20000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(x))) return null;
      return prepare('record_edit', v);
    }
    if (skill.id === 'record_work') {
      // Any member action from its catalog row's declared form (silo-chat
      // checks the same shape); the database checks it all again on the press.
      if (keys.some(key => key !== 'id' && key !== 'values')) return null;
      const v = skill.values;
      if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.capability !== 'string' ||
          !/^[a-z][a-z0-9_]{1,79}$/.test(v.capability) || !Object.keys(v).every(key => ['capability', 'fields', 'name', 'mode'].includes(key)) ||
          ('mode' in v && !['create', 'edit', 'delete', 'run'].includes(v.mode)) ||
          ('name' in v && (typeof v.name !== 'string' || v.name.length > 150 || /[\u0000-\u001f\u007f]/.test(v.name)))) return null;
      const f = v.fields || {};
      if (typeof f !== 'object' || Array.isArray(f) ||
          Object.entries(f).some(([k, x]) => typeof x !== 'string' || x.length > 20000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(x))) return null;
      return prepare('record_work', v);
    }
    if (skill.id === 'record_create') {
      // A create from a catalog row's declared form (silo-chat checks the
      // same shape); the database checks every field again on the press.
      if (keys.some(key => key !== 'id' && key !== 'values')) return null;
      const v = skill.values;
      if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.capability !== 'string' ||
          !/^[a-z][a-z0-9_]{1,79}$/.test(v.capability) || !Object.keys(v).every(key => ['capability', 'fields'].includes(key))) return null;
      const f = v.fields || {};
      if (typeof f !== 'object' || Array.isArray(f) ||
          Object.entries(f).some(([k, x]) => typeof x !== 'string' || x.length > 5000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(x))) return null;
      return prepare('record_create', v);
    }
    if (skill.id !== 'reviewed_native_field' || keys.length !== 2) return null;
    const raw = skill.intent;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
        typeof raw.id !== 'string' || global.SiloBeaconReviewedFields?.has?.(raw.id) !== true ||
        !Object.keys(raw).every(key => ['id','name','value','clear'].includes(key)) ||
        ('clear' in raw && (raw.clear !== true || raw.value))) return null;
    for (const [key, limit] of [['name',150],['value',4000]]) {
      if (!(key in raw)) continue;
      if (typeof raw[key] !== 'string' || raw[key].length > limit ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw[key])) return null;
    }
    const intent = { id: raw.id };
    for (const key of ['name','value']) if (Object.prototype.hasOwnProperty.call(raw,key)) intent[key]=raw[key];
    if (raw.clear) intent.clear=true;
    return {id:'reviewed_native_field',intent};
  }

  function mount(host, draft, options) {
    if (host && ['reviewed_native_field', 'native_product_evidence'].includes(draft?.id)) {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      host.appendChild(root);
      if (draft.id === 'reviewed_native_field') global.SiloBeaconReviewedFields?.mount(root, draft.intent, options || {});
      else void global.SiloBeaconProductEvidence?.mount(root, options || {}, draft.intent);
      return root;
    }
    if (!host || !draft || !Object.prototype.hasOwnProperty.call(catalog, draft.id)) return null;
    const cap = catalog[draft.id];
    if (draft.id === 'private_report_save' || draft.id === 'private_report_rename') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Opening private report review…';
      host.appendChild(root);
      import('./beacon-private-reports.mjs?v=native-canvas-batch')
        .then(mod => {
          if (draft.id === 'private_report_save') mod.mountPrivateReportSave(root, options || {}, { answer: draft.values.answer, dateHelper: global.SiloReportDateFreeze });
          else mod.mountPrivateReportRename(root, options || {});
        })
        .catch(() => { root.textContent = 'Could not open private report review. Nothing was saved.'; });
      return root;
    }
    if (draft.id === 'finance_month_end' || draft.id === 'finance_card_candidates') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Opening review…';
      host.appendChild(root);
      import('./beacon-finance-workspace.mjs')
        .then(mod => mod.mountFinanceRead(root, draft, options || {}))
        .catch(() => { root.textContent = 'Could not open this finance review. Return to the canvas and retry.'; });
      return root;
    }
    if (draft.id === 'po_expected_arrival') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Finding the existing purchase order…';
      host.appendChild(root);
      import('./beacon-po-arrival.js?v=beacon-ar-draft')
        .then(mod => mod.mountPoArrival(root, options || {}, draft.values))
        .catch(() => { root.textContent = 'Could not open the arrival update. Return to the canvas and retry.'; });
      return root;
    }
    if (draft.id === 'po_line_costs' || draft.id === 'po_line_qty' || draft.id === 'shipment_receive') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Finding the purchase order…';
      host.appendChild(root);
      import('./beacon-po-lines-review.mjs?v=po-lines')
        .then(mod => mod.mountPoLines(root, options || {}, draft.values, draft.id === 'shipment_receive' ? 'receive' : draft.id === 'po_line_qty' ? 'qty' : 'costs'))
        .catch(() => { root.textContent = 'Could not open this review. Nothing was changed.'; });
      return root;
    }
    if (draft.id === 'payment_approve') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Opening…';
      host.appendChild(root);
      import('./beacon-payment-approve.mjs?v=approve-reviewed')
        .then(mod => mod.mountPaymentApprove(root, options || {}, draft.values))
        .catch(() => { root.textContent = 'Could not open this approval. Nothing was changed.'; });
      return root;
    }
    if (draft.id === 'purchase_order_draft' && options?.db) {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Opening purchase order draft…';
      host.appendChild(root);
      import('./beacon-po-draft.js?v=beacon-native-skill')
        .then(mod => mod.mountPoDraft(root, draft.values, options))
        .catch(() => { root.textContent = 'Could not open the PO draft. Return to the canvas and retry.'; });
      return root;
    }
    if (draft.id === 'launch_archive_review') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Opening Launch Calendar review…';
      host.appendChild(root);
      import('./beacon-launch-archive.mjs?v=launch-archive-prefill')
        .then(mod => mod.mountBeaconLaunchArchive(root, options || {}, draft.values))
        .catch(() => { root.textContent = 'Could not open Launch Calendar review. No change was made.'; });
      return root;
    }
    if (draft.id === 'record_edit') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Opening…';
      host.appendChild(root);
      import('./beacon-record-edit.mjs?v=pick-explicit')
        .then(mod => mod.mountRecordEdit(root, options || {}, draft.values))
        .catch(() => { root.textContent = 'Could not open this edit. Nothing was saved.'; });
      return root;
    }
    if (draft.id === 'record_work') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Opening…';
      host.appendChild(root);
      import('./beacon-work-review.mjs?v=named-record')
        .then(mod => mod.mountWorkReview(root, options || {}, draft.values))
        .catch(() => { root.textContent = 'Could not open this action. Nothing was changed.'; });
      return root;
    }
    if (draft.id === 'record_create') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Opening…';
      host.appendChild(root);
      import('./beacon-record-create.mjs?v=pick-explicit')
        .then(mod => mod.mountRecordCreate(root, options || {}, draft.values))
        .catch(() => { root.textContent = 'Could not open this create. Nothing was saved.'; });
      return root;
    }
    if (draft.id === 'customer_invoice_draft') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Opening customer invoice draft…';
      host.appendChild(root);
      import('./beacon-customer-invoice.js?v=beacon-ar-draft')
        .then(mod => mod.mountCustomerInvoice(root, options || {}))
        .catch(() => { root.textContent = 'Could not open the customer invoice draft. Return to the canvas and retry.'; });
      return root;
    }
    if (draft.id === 'payment_request_draft') {
      const root = host.ownerDocument.createElement('div');
      root.setAttribute('data-native-work', draft.id);
      root.textContent = 'Opening private payment request draft…';
      host.appendChild(root);
      const ready = import('./beacon-payment-workspace.js?v=typed-bill')
        .then(mod => mod.openPaymentWorkspace(root, { ...(options || {}), fields: draft.values }))
        .catch(() => { root.textContent = 'Could not open the invoice draft. Return to the canvas and retry.'; });
      root.beaconAddFiles = async files => { const controller = await ready; return controller?.addFiles(files); };
      root.beaconFill = async (fields, correction) => { const controller = await ready; return controller?.fill(fields, correction); };
      root.beaconDispose = async () => { const controller = await ready; controller?.dispose(); };
      return root;
    }
    const d = host.ownerDocument;
    const opts = options || {};
    const schedule = draft.id === 'report_schedule_preview';
    const report = schedule ? reportId(draft.reportId) : '';
    const initial = draft.values || {};
    const node = (tag, text, cls) => {
      const n = d.createElement(tag);
      if (text != null) n.textContent = text;
      if (cls) n.className = cls;
      return n;
    };
    const section = node('section', null, 'tc-sheet tc-native-work');
    section.setAttribute('aria-label', cap.title);
    section.setAttribute('data-native-work', draft.id);
    section.append(
      node('div', 'Private preview', 'tc-muted'),
      node('h2', cap.title, 'tc-headline'),
      node('p', cap.description)
    );
    if (schedule) section.appendChild(node('p', report
      ? 'Saved report: ' + (plain(draft.reportTitle, 140) || 'Selected report')
      : 'No saved report is selected. Save or open the intended report before enabling delivery.'));
    const fields = node('div', null, 'tc-tracker-controls');
    const inputs = [];
    for (const [key, caption, type, max, required, min, step] of cap.fields) {
      const label = node('label', caption);
      const input = node(type === 'select' ? 'select' : 'input');
      if (type === 'select') for (const [i, name] of weekday.entries()) {
        const option = node('option', name || 'Choose a day');
        option.value = i ? String(i) : '';
        input.appendChild(option);
      }
      if (type !== 'select') input.type = type;
      if (max) input.maxLength = max;
      if (key === 'currency') { input.pattern = '[A-Z]{3}'; input.placeholder = 'e.g. USD'; }
      if (key === 'timezone') input.placeholder = 'e.g. America/Los_Angeles';
      if (min) input.min = min;
      if (step) input.step = step;
      input.value = plain(initial[key], max || 80);
      input.name = key;
      if (required) input.required = true;
      label.appendChild(input);
      fields.appendChild(label);
      inputs.push({ input, caption });
    }
    section.appendChild(fields);
    const missing = node('p', '', 'tc-muted');
    missing.setAttribute('aria-live', 'polite');
    function showMissing() {
      const blanks = inputs.filter(({ input }) => !input.value.trim() || (input.validity && !input.validity.valid));
      missing.textContent = blanks.length ? 'Still needed: ' + blanks.map((x) => x.caption).join(', ') + '.'
        : 'Preview is ready for you to review. Nothing has been saved.';
    }
    for (const { input } of inputs) {
      input.addEventListener('input', showMissing);
      input.addEventListener('change', showMissing);
    }
    showMissing();
    section.append(missing, node('p', cap.boundary, 'tc-muted'));
    const actions = node('div', null, 'tc-row');
    if (!schedule || report) {
      const a = node('a', cap.routeLabel + ' (new tab)', 'bcn-btn bcn-btn--ghost');
      a.href = cap.route + (report ? '?report=' + encodeURIComponent(report) + '&openSchedule=1' : '');
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      actions.appendChild(a);
    }
    if (typeof opts.onClose === 'function') {
      const close = node('button', 'Close preview', 'bcn-btn bcn-btn--ghost');
      close.type = 'button';
      close.addEventListener('click', opts.onClose);
      actions.appendChild(close);
    }
    if (actions.childNodes.length) section.appendChild(actions);
    host.appendChild(section);
    return section;
  }

  // The catalog action each canvas review carries out, so a workspace's off
  // switch (silo_operation_switches, by role or department) closes it too.
  const CAPABILITY = Object.freeze({
    purchase_order_draft: 'draft_po', po_expected_arrival: 'set_po_arrival',
    launch_archive_review: 'archive_launch', customer_invoice_draft: 'draft_customer_invoice',
    po_line_costs: 'set_po_line_costs', po_line_qty: 'edit_po_lines', shipment_receive: 'receive_shipment', payment_approve: 'approve_payment_request',
    payment_request_draft: 'file_invoice_as_payment_request',
    private_report_save: 'save_report', private_report_rename: 'edit_saved_report', report_schedule_preview: 'schedule_report',
  });
  function capabilityOf(draft) {
    if (draft?.id === 'reviewed_native_field' && typeof draft.intent?.id === 'string') return 'field_' + draft.intent.id;
    return CAPABILITY[draft?.id] || null;
  }
  // true only when the workspace has not switched this action off for the
  // caller. A failed read opens nothing (SILO answers instead); each save
  // checks again in the transaction that writes.
  async function switchedOn(db, draft) {
    const capability = capabilityOf(draft);
    if (!capability) return true;
    try {
      const r = await db.rpc('silo_operation_on_for_me', { p_capability: capability });
      return !r?.error && r?.data === true;
    } catch { return false; }
  }

  global.SiloBeaconNativeWork = Object.freeze({ match, prepare, fromServerSkill, mount, capabilityOf, switchedOn });
})(window);

