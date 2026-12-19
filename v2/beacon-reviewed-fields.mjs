// Typed native field actions, not a generic table writer. The browser caller
// uses the same RLS as Tasks and Factories. Each review captures one field.
function calendarDate(value) {
  if (!value) return null;
  const date = new Date(value + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== value) throw Error('Use a valid calendar date.');
  return value;
}
function shortText(value) {
  if (value.length > 70 || /[\u0000-\u001f\u007f]/.test(value)) throw Error('Enter at most 70 characters on a single line.');
  return value || null;
}
function nativeText(value) {
  if (value.length > 4000 || /[\u0000-\u001f\u007f]/.test(value)) throw Error('Enter up to 4,000 characters on a single line.');
  return value || null;
}
function contactEmail(value) {
  if (!value) return null;
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(shortText(value))) throw Error('Enter one valid email address.');
  return value;
}
function reviewedDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw Error('Use a calendar date.');
  const d = new Date(s + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10) !== s) throw Error('Use a valid calendar date.');
  return s;
}
const BOOKING_MODES = Object.freeze(['Ocean','Air','Truck','Rail','Parcel','Other']);
function bookingMode(value) {
  if (!value) return null;
  const selected = BOOKING_MODES.find(mode => mode.toLowerCase() === value.toLowerCase());
  if (!selected) throw Error('Choose a shipment booking mode.');
  return selected;
}
const RULES = Object.freeze({
  factory_address: Object.freeze({ table: 'factories', labelColumn: 'factory_name', column: 'address', name: 'Factory address', label: 'Address', source: 'Factories', type: 'text', maxLength: 4000, input: nativeText }),
  factory_country: Object.freeze({ table: 'factories', labelColumn: 'factory_name', column: 'country', name: 'Factory country', label: 'Country', source: 'Factories', type: 'text', input: shortText }),
  factory_short_code: Object.freeze({ table: 'factories', labelColumn: 'factory_name', column: 'short_code', name: 'Factory short code', label: 'Short code', source: 'Factories', type: 'text', input: shortText }),
  factory_notes: Object.freeze({ table: 'factories', labelColumn: 'factory_name', column: 'notes', name: 'Factory notes', label: 'Notes', source: 'Factories', type: 'text', maxLength: 4000, input: nativeText }),
  booking_mode: Object.freeze({ table: 'shipment_bookings', labelColumn: 'booking_ref', column: 'mode', name: 'Shipment booking mode', label: 'Mode', source: 'Shipments', type: 'select', input: bookingMode, options: BOOKING_MODES }),
  incoming_shipment_ship_date: Object.freeze({ table: 'incoming_shipments', labelColumn: 'tracking_number', column: 'ship_date', name: 'Incoming shipment ship date', label: 'Ship date', source: 'Shipments', type: 'date', input: calendarDate }),
  incoming_shipment_notes: Object.freeze({ table: 'incoming_shipments', labelColumn: 'tracking_number', column: 'notes', name: 'Incoming shipment notes', label: 'Notes', source: 'Shipments', type: 'text', maxLength: 4000, input: nativeText }),
  factory_contact_name: Object.freeze({ table: "factories", labelColumn: "factory_name", column: "contact_name", name: "Factory contact name", label: "Contact name", source: "Factories", type: "text", input: shortText }),
  factory_contact_email: Object.freeze({ table: "factories", labelColumn: "factory_name", column: "contact_email", name: "Factory contact email", label: "Contact email", source: "Factories", type: "email", input: contactEmail }),
  factory_payment_terms: Object.freeze({ table: "factories", labelColumn: "factory_name", column: "payment_terms", name: "Factory payment terms", label: "Payment terms", source: "Factories", type: "text", maxLength: 4000, input: nativeText }),
  factory_shipping_terms: Object.freeze({ table: "factories", labelColumn: "factory_name", column: "shipping_terms", name: "Factory shipping terms", label: "Shipping terms", source: "Factories", type: "text", maxLength: 4000, input: nativeText }),
  booking_eta: Object.freeze({ table: "shipment_bookings", labelColumn: "booking_ref", column: "eta", name: "Shipment booking ETA", label: "ETA", source: "Shipments", type: "date", input: calendarDate }),
  booking_etd: Object.freeze({ table: "shipment_bookings", labelColumn: "booking_ref", column: "etd", name: "Shipment booking ETD", label: "ETD", source: "Shipments", type: "date", input: calendarDate }),
  booking_forwarder: Object.freeze({ table: "shipment_bookings", labelColumn: "booking_ref", column: "forwarder", name: "Shipment booking forwarder", label: "Forwarder", source: "Shipments", type: "text", input: shortText }),
  booking_container: Object.freeze({ table: "shipment_bookings", labelColumn: "booking_ref", column: "container_ref", name: "Shipment booking container", label: "Container", source: "Shipments", type: "text", input: shortText }),
  incoming_shipment_eta: Object.freeze({ table: "incoming_shipments", labelColumn: "tracking_number", column: "eta", name: "Incoming shipment ETA", label: "ETA", source: "Shipments", type: "date", input: calendarDate }),
  incoming_shipment_carrier: Object.freeze({ table: "incoming_shipments", labelColumn: "tracking_number", column: "carrier", name: "Incoming shipment carrier", label: "Carrier", source: "Shipments", type: "text", input: shortText }),
  task_due_date: Object.freeze({
    table: 'launch_tasks', labelColumn: 'task_title', column: 'due_date', label: 'Due date',
    name: 'Task due date', type: 'date', source: 'Tasks',
    input(s) {
      if (s === '') return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw Error('Use a calendar date.');
      const d = new Date(s + 'T00:00:00Z');
      if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10) !== s) throw Error('Use a valid calendar date.');
      return s;
    }
  }),
  task_complete: Object.freeze({
    table:'launch_tasks', labelColumn:'task_title', column:'status', label:'Task status',
    name:'Complete a task', type:'text', source:'Tasks', extras:['completed_at','completed_by'], fixed:'done',
    input(s) { if (s!=='done') throw Error('Review completing this task.'); return 'done'; },
    patch(next, review, ctx) { return { status:next, completed_at:new Date().toISOString(), completed_by:ctx.userId }; },
  }),
  task_reopen: Object.freeze({
    table:'launch_tasks', labelColumn:'task_title', column:'status', label:'Task status',
    name:'Reopen a task', type:'text', source:'Tasks', extras:['completed_at','completed_by'], fixed:'open',
    allowedFrom:['done','complete'],
    input(s) { if (s!=='open') throw Error('Review reopening this task.'); return 'open'; },
    patch() { return { status:'open', completed_at:null, completed_by:null }; },
  }),
  task_priority: Object.freeze({
    table:'launch_tasks', labelColumn:'task_title', column:'priority', label:'Task priority',
    name:'Set task priority', type:'text', source:'Tasks', choices:['low','normal','high','critical'], noClear:true,
    input(s) { const v=s.toLowerCase(); if (!['low','normal','high','critical'].includes(v)) throw Error('Choose a SILO task priority.'); return v; },
  }),
  launch_details: Object.freeze({
    table:'launch_calendar', labelColumn:'title', column:'details', label:'Launch details',
    name:'Edit launch details', type:'text', source:'Launch Calendar', multiline:true, maxLength:4000,
    input(s) { if(s.length>4000) throw Error('Keep launch details under 4,001 characters.'); return s||null; },
  }),
  launch_notes: Object.freeze({
    table:'launch_calendar', labelColumn:'title', column:'notes', label:'Launch notes',
    name:'Edit launch notes', type:'text', source:'Launch Calendar', multiline:true, maxLength:4000,
    input(s) { if(s.length>4000) throw Error('Keep launch notes under 4,001 characters.'); return s||null; },
  }),
  marketing_item_owner: Object.freeze({
    table:'launch_channel_items', labelColumn:'item_title', column:'owner', label:'Calendar owner label',
    name:'Edit marketing calendar owner label', type:'text', source:'Marketing Calendar', maxLength:150,
    input(s) { if(s.length>150 || /[\r\n]/.test(s)) throw Error('Enter a calendar owner label under 151 characters.'); return s||null; },
  }),
  marketing_item_notes: Object.freeze({
    table:'launch_channel_items', labelColumn:'item_title', column:'notes', label:'Marketing item notes',
    name:'Edit marketing calendar notes', type:'text', source:'Marketing Calendar', multiline:true, maxLength:4000,
    input(s) { if(s.length>4000) throw Error('Keep item notes under 4,001 characters.'); return s||null; },
  }),
  launch_reschedule: Object.freeze({
    table:'launch_calendar', labelColumn:'title', column:'launch_date', label:'Launch date',
    name:'Reschedule a launch', type:'date', source:'Launch Calendar', extras:['launch_end_date'], noClear:true,
    input:reviewedDate,
    patch(next, review) {
      const start=Date.parse(reviewedDate(review.before)+'T00:00:00Z');
      const end=review.snapshot.launch_end_date;
      if (!end) return { launch_date:next };
      const delta=Date.parse(next+'T00:00:00Z')-start;
      return { launch_date:next,launch_end_date:new Date(Date.parse(reviewedDate(end)+'T00:00:00Z')+delta).toISOString().slice(0,10) };
    },
  }),
  marketing_item_date: Object.freeze({
    table:'launch_channel_items', labelColumn:'item_title', column:'scheduled_date', label:'Scheduled date',
    name:'Reschedule a marketing calendar item', type:'date', source:'Marketing Calendar',
    input(s) { return s===''?null:reviewedDate(s); }
  }),
  factory_contact_phone: Object.freeze({
    table: 'factories', labelColumn: 'factory_name', column: 'phone', label: 'Contact phone',
    name: 'Factory contact phone', type: 'tel', source: 'Factories',
    input(s) {
      if (s === '') return null;
      if (s.length > 70 || !/^[+()\d\s.\-x#]+$/i.test(s) || s.replace(/\D/g,'').length < 5) {
        throw Error('Enter the factory phone number, including country code if needed.');
      }
      return s;
    }
  }),
});
const DIRECT_INTENTS = Object.assign(Object.create(null), {
  'factory address': 'factory_address',
  'factory country': 'factory_country',
  'factory short code': 'factory_short_code',
  'factory notes': 'factory_notes',
  'shipment booking mode': 'booking_mode',
  'incoming shipment ship date': 'incoming_shipment_ship_date',
  'incoming shipment notes': 'incoming_shipment_notes',
  "factory contact name": "factory_contact_name",
  "factory contact email": "factory_contact_email",
  "factory payment terms": "factory_payment_terms",
  "factory shipping terms": "factory_shipping_terms",
  "shipment booking eta": "booking_eta",
  "shipment booking etd": "booking_etd",
  "shipment booking forwarder": "booking_forwarder",
  "shipment booking container": "booking_container",
  "incoming shipment eta": "incoming_shipment_eta",
  "incoming shipment carrier": "incoming_shipment_carrier"
});
Object.freeze(DIRECT_INTENTS);
const isRule = id => typeof id === 'string' && Object.hasOwn(RULES, id);
const str = v => typeof v === 'string' ? v.trim() : '';
const CONTEXT_COLUMNS = Object.freeze({
  factories: [['short_code','Code'],['country','Country'],['contact_name','Contact']],
  shipment_bookings: [['mode','Mode'],['etd','ETD'],['eta','ETA'],['forwarder','Forwarder']],
  incoming_shipments: [['carrier','Carrier'],['ship_date','Shipped'],['eta','ETA'],['shipment_status','Status']],
  launch_tasks: [['due_date','Due'],['status','Status'],['priority','Priority']],
  launch_calendar: [['launch_date','Date'],['launch_type','Type'],['archived_at','Archived']],
  launch_channel_items: [['channel','Channel'],['scheduled_date','Date'],['owner','Owner label']],
});
const columns = cap => [...new Set(['id','company_entity_id',cap.labelColumn,cap.column,...(cap.extras || [])])].join(',');
const lookupColumns = cap => [...new Set([columns(cap), ...(CONTEXT_COLUMNS[cap.table]||[]).map(([key])=>key).filter(key=>!columns(cap).split(',').includes(key))])].join(',');
const readableContext = (cap,row) => (CONTEXT_COLUMNS[cap.table]||[]).flatMap(([key,label]) => {
  const value = str(row[key]).replace(/[\p{C}\s]+/gu,' ').trim().slice(0,100);
  return value ? [label+': '+value] : [];
}).join(' · ');

export function matchReviewedFieldIntent(question) {
  const q = str(question);
  if (q.length > 260) return null;
  const trimmed = q.replace(/[.!?]$/, '');
  const named = trimmed.match(/^(?:change|set|update) (?:the )?([^"]+?)(?: (?:for|on|of) "([^"]+)"(?: to (.+))?)?$/i);
  if (named) {
    const operation = DIRECT_INTENTS[named[1].toLowerCase()];
    if (operation) return {id:operation,name:named[2]?.trim()||'',value:named[3]?.trim()||''};
  }
  const reopen = trimmed.match(/^reopen task "([^"]+)"$/i);
  if (reopen) return {id:'task_reopen',name:reopen[1].trim(),value:'open'};
  const completion = trimmed.match(/^(?:complete task "([^"]+)"|mark task "([^"]+)"(?: as)? done)$/i);
  if (completion) return {id:'task_complete',name:(completion[1]||completion[2]).trim(),value:'done'};
  for (const [regex, id] of [
    [/^(?:change|set|update) (?:the )?(?:task )?priority (?:for|on|of) (?:task )?"([^"]+)"(?: to (low|normal|high|critical))?$/i,'task_priority'],
    [/^(?:edit|change|set|update) (?:the )?(?:launch )?details (?:for|on|of) (?:launch )?"([^"]+)"(?: to "([^"]+)")?$/i,'launch_details'],
    [/^(?:edit|change|set|update) (?:the )?launch notes (?:for|on|of) (?:launch )?"([^"]+)"(?: to "([^"]+)")?$/i,'launch_notes'],
    [/^(?:edit|change|set|update) (?:the )?owner label (?:for|on|of) marketing (?:calendar )?item "([^"]+)"(?: to "([^"]+)")?$/i,'marketing_item_owner'],
    [/^(?:edit|change|set|update) (?:the )?notes (?:for|on|of) marketing (?:calendar )?item "([^"]+)"(?: to "([^"]+)")?$/i,'marketing_item_notes'],
    [/^(?:move|reschedule) launch "([^"]+)"(?: to (\d{4}-\d{2}-\d{2}))?$/i,'launch_reschedule'],
    [/^(?:move|reschedule) marketing (?:calendar )?item "([^"]+)"(?: to (\d{4}-\d{2}-\d{2}))?$/i,'marketing_item_date'],
    [/^(?:change|set|update) (?:the )?(?:task )?due date (?:for|on|of) (?:task )?"([^"]+)"(?: to (\d{4}-\d{2}-\d{2}))?$/i, 'task_due_date'],
    [/^(?:change|set|update) (?:the )?(?:factory )?(?:contact )?phone(?: number)? (?:for|on|of) (?:factory )?"([^"]+)"(?: to ([+()\d\s.\-x#]+))?$/i, 'factory_contact_phone'],
  ]) {
    const match = trimmed.match(regex);
    if (match) return { id, name: match[1].trim(), value: match[2]?.trim() || '' };
  }
  if (/^(?:change|set|update) (?:a |the )?task due date$/i.test(trimmed)) return {id:'task_due_date',name:'',value:''};
  if (/^(?:change|set|update) (?:a |the )?factory (?:contact )?phone(?: number)?$/i.test(trimmed)) return {id:'factory_contact_phone',name:'',value:''};
  return null;
}

async function assertActor(ctx) {
  const { db, companyId, userId } = ctx;
  if (!db || !companyId || !userId) throw Error('Sign in to this workspace first.');
  if (typeof ctx.isCurrent === 'function' && !ctx.isCurrent()) throw Error('This review is no longer open. Reopen it before continuing.');
  const session = await db.auth.getUser();
  if (session.error || session.data?.user?.id !== userId) throw Error('Your sign-in changed. Reopen Beacon before continuing.');
  const profile = await db.from('profiles').select('active_company_id,is_active').eq('id',userId).single();
  if (profile.error || profile.data?.is_active !== true || profile.data.active_company_id !== companyId) {
    throw Error('Your active workspace changed. Reopen Beacon before continuing.');
  }
  if (typeof ctx.isCurrent === 'function' && !ctx.isCurrent()) throw Error('This review is no longer open. Reopen it before continuing.');
}

export async function readReviewableField(ctx, operation, exactName) {
  if (!isRule(operation) || !str(exactName) || str(exactName).length > 150) throw Error('Choose the exact SILO record name.');
  await assertActor(ctx);
  const cap=RULES[operation];
  const r=await ctx.db.from(cap.table).select(lookupColumns(cap)).eq('company_entity_id',ctx.companyId).eq(cap.labelColumn,str(exactName)).limit(9);
  if (r.error) throw Error('Could not look up this record in the current company.');
  await assertActor(ctx);
  if (Array.isArray(r.data) && r.data.length >= 9) throw Error('Too many records have this exact name. Open the native page to choose safely.');
  const rows = (Array.isArray(r.data)?r.data:[]).filter(row=>row.company_entity_id===ctx.companyId && row.id && row[cap.labelColumn]===str(exactName))
    .map(row=>Object.freeze({id:row.id,companyId:ctx.companyId,name:row[cap.labelColumn],context:readableContext(cap,row),before:row[cap.column]??null,operation,snapshot:Object.freeze(Object.fromEntries((cap.extras||[]).map(key=>[key,row[key]??null])))}));
  if (rows.length > 1 && (rows.some(row=>!row.context) || new Set(rows.map(row=>row.context.toLowerCase())).size !== rows.length)) {
    throw Error('Multiple records have this name and cannot be safely distinguished here. Open the native page to choose the right record.');
  }
  return rows;
}

export async function saveReviewedField(ctx, review, nextValue, approved) {
  if (approved !== true || !review?.id || review.companyId !== ctx.companyId || !isRule(review.operation)) {
    throw Error('Review the exact SILO record before saving.');
  }
  if (typeof nextValue !== 'string') throw Error('Enter a value explicitly, or clear the field in the review.');
  const cap=RULES[review.operation], next=cap.input(str(nextValue));
  if (cap.allowedFrom && !cap.allowedFrom.includes(review.before)) throw Error('Only a completed task can be reopened.');
  if (review.before === next) throw Error('That value has not changed.');
  await assertActor(ctx);
  // PostgREST/RLS remains the check for write permissions, as in the native
  // pages; the extra predicate prevents overwriting a concurrent update.
  if (cap.extras?.some(key=>!Object.hasOwn(review.snapshot||{},key))) throw Error('Reopen the review to read all affected fields.');
  const patch=cap.patch ? cap.patch(next,review,ctx) : {[cap.column]:next};
  let change=ctx.db.from(cap.table).update(patch)
    .eq('company_entity_id',ctx.companyId).eq('id',review.id).eq(cap.labelColumn,review.name);
  change=review.before===null ? change.is(cap.column,null) : change.eq(cap.column,review.before);
  for (const key of cap.extras||[]) {
    const before=review.snapshot[key];
    change=before===null ? change.is(key,null) : change.eq(key,before);
  }
  let r;
  try { r=await change.select(columns(cap)).maybeSingle(); }
  catch (_) { throw Error('SILO did not confirm the result. The change may have saved; check the record before retrying.'); }
  try { await assertActor(ctx); }
  catch (_) { throw Error('Could not verify the result in the active workspace. The change may have saved; reopen the record before retrying.'); }
  if (r?.error || !r) throw Error('SILO did not confirm the result. The change may have saved; check the record before retrying.');
  if (r.data == null) throw Error('The record changed or cannot be edited. Find it again before saving.');
  if (r.data.id !== review.id || r.data.company_entity_id !== ctx.companyId || r.data[cap.labelColumn] !== review.name || r.data[cap.column] !== next ||
      (cap.extras||[]).some(key => Object.hasOwn(patch,key) &&
        (key==='completed_at' && patch[key] !== null ? !r.data[key] || Date.parse(r.data[key])!==Date.parse(patch[key]) : r.data[key]!==patch[key]))) {
    throw Error('SILO returned an unverified result. The change may have saved; check the record before retrying.');
  }
  // The receipt is read back by the database as this person; a refused or
  // failed receipt never undoes or hides a verified save.
  let receiptId=null;
  try {
    const text=v => v==null ? null : String(v);
    const rec=await ctx.db.rpc('beacon_record_field_receipt', { p_operation:review.operation, p_table:cap.table, p_id:r.data.id,
      p_field:cap.column, p_name:r.data[cap.labelColumn], p_was:text(review.before), p_becomes:text(r.data[cap.column]) });
    if (!rec?.error && typeof rec?.data === 'string') receiptId=rec.data;
  } catch (_) { receiptId=null; }
  return Object.freeze({ native:cap.source, name:r.data[cap.labelColumn], id:r.data.id, operation:review.operation,
    before:review.before, after:r.data[cap.column], field:cap.label, receipt:receiptId });
}

export function mountReviewedField(root, intent, ctx) {
  if (!isRule(intent?.id)) return false;
  const cap=RULES[intent.id], doc=root.ownerDocument;
  const make=(tag,text) => {const el=doc.createElement(tag);if(text)el.textContent=text;return el;};
  const card=make('section');card.className='tc-sheet tc-native-work';card.setAttribute('aria-label',cap.name);
  const title=make('h2',cap.name);
  const status=make('p','Enter the exact record name to bring it into review.');status.setAttribute('role','status');
  const form=make('form');
  const name=make('input');name.value=intent.name || '';name.maxLength=150;name.required=true;
  const nameLabel=make('label',cap.labelColumn==='booking_ref'?'Booking reference':cap.labelColumn==='tracking_number'?'Tracking number':cap.source+' record name');nameLabel.append(name);
  const choose=make('select');choose.setAttribute('aria-label','Choose exact record');choose.hidden=true;
  const choices=cap.choices||cap.options;
  const next=make(choices?'select':cap.multiline?'textarea':'input');
  if (choices) {
    const empty=make('option','Choose a value'); empty.value=''; empty.disabled=true; next.append(empty);
    for (const value of choices) { const option=make('option',value); option.value=value; next.append(option); }
  } else {
    if (cap.multiline) next.rows=4; else next.type=cap.type;
    next.maxLength=cap.maxLength||70;
  }
  next.value=cap.fixed||(choices?choices.find(value=>value.toLowerCase()===str(intent.value).toLowerCase()):intent.value)||'';
  if(cap.fixed)next.readOnly=true;
  const nextLabel=make('label','Proposed '+cap.label.toLowerCase());nextLabel.append(next);
  const before=make('p','No record selected.');
  const find=make('button','Find record');find.type='button';
  const save=make('button','Approve and save');save.type='button';save.disabled=true;
  const clear=make('button','Propose clearing this value');clear.type='button';clear.hidden=true;
  form.append(nameLabel,find,choose,before,nextLabel,clear,save);
  card.append(title);
  if (intent.id==='marketing_item_owner') card.append(make('p','This edits the calendar label only. It can change whose Open work list shows this initiative. It does not change access or notify anyone.'));
  card.append(form,status);root.replaceChildren(card);
  let rows=[], reviewed=null, busy=false, generation=0, valueSpecified=!!str(next.value);
  function updateReview() {
    reviewed=rows.find(r=>r.id===choose.value)||null;
    const proposed=str(next.value);
    const after=proposed||(valueSpecified?'Clear value':'Choose the new value');
    let details='';
    if (reviewed && proposed && reviewed.before!==proposed && cap.patch) {
      try {
        const patch=cap.patch(cap.input(proposed),reviewed,ctx);
        if (patch.launch_end_date) details=' · End date: '+reviewed.snapshot.launch_end_date+' → '+patch.launch_end_date;
        if (intent.id==='task_reopen') details=' · Clears who completed it and when, as in Tasks.';
        if (patch.completed_by) details=' · Your account and the completion time will be recorded.';
      } catch (_) { /* invalid inputs are rejected in save before writing */ }
    }
    before.textContent=reviewed?reviewed.name+(reviewed.context?' ('+reviewed.context+')':'')+': '+(reviewed.before??'Not set')+' → '+after+details:'No single record is selected.';
    clear.hidden=!!cap.fixed||cap.noClear||!reviewed||reviewed.before===null||(valueSpecified&&!proposed);
    clear.disabled=busy;
    const cannotReopen=reviewed&&cap.allowedFrom&&!cap.allowedFrom.includes(reviewed.before);
    if (cannotReopen) before.textContent=reviewed.name+' is not completed.';
    save.disabled=busy||!reviewed||!valueSpecified||(cap.noClear&&!proposed)||reviewed.before===(proposed||null)||!!cannotReopen;
  }
  name.addEventListener('input',()=>{generation++; rows=[];choose.hidden=true;updateReview();});
  choose.addEventListener('change',updateReview);
  next.addEventListener(choices?'change':'input',()=>{valueSpecified=true;updateReview();});
  clear.addEventListener('click',()=>{if(!busy){next.value='';valueSpecified=true;updateReview();}});
  async function lookup() {
    if(busy||!name.reportValidity())return;
    const seq=++generation;busy=true; find.disabled=true;rows=[];choose.hidden=true;updateReview();
    try {
      const matches=await readReviewableField(ctx,intent.id,name.value);
      if(generation!==seq)return;
      rows=matches;choose.replaceChildren();
      const empty=make('option','Choose a matching record');empty.value='';choose.append(empty);
      for(const row of rows){const option=make('option',row.name+(row.context?' · '+row.context:''));option.value=row.id;choose.append(option);}
      choose.hidden=rows.length<2;choose.value=rows.length===1?rows[0].id:'';
      status.textContent=rows.length?'Check the current and proposed value.':'No exact visible match in this workspace.';
    } catch(error){if(generation===seq)status.textContent=error.message;}
    finally{busy=false;find.disabled=false;updateReview();}
  }
  find.addEventListener('click',lookup);
  if(str(name.value))void lookup();
  // Implicit Enter on a field never approves. A focused confirmation button
  // can still be pressed using Enter or Space, with native keyboard behaviour.
  form.addEventListener('submit',event=>event.preventDefault());
  card.addEventListener('keydown',event=>{if(event.key==='Enter')event.stopPropagation();});
  save.addEventListener('click',async ()=>{
    if(!reviewed||busy||save.disabled||!next.reportValidity())return;
    const row=reviewed, newValue=next.value;
    busy=true;find.disabled=true;name.disabled=true;next.disabled=true;choose.disabled=true;updateReview();
    try {
      const receipt=await saveReviewedField(ctx,row,newValue,true);
      form.remove();title.textContent=receipt.field+' updated';
      status.textContent=receipt.name+' · '+(receipt.after??'Cleared')+' · SILO '+receipt.native;
    }catch(error){status.textContent=error.message;rows=[];choose.hidden=true;}
    finally{busy=false;find.disabled=false;name.disabled=false;next.disabled=false;choose.disabled=false;updateReview();}
  });
  return true;
}

if (typeof window !== 'undefined') {
  window.SiloBeaconReviewedFields = Object.freeze({ has: isRule, match: matchReviewedFieldIntent, mount: mountReviewedField });
}
