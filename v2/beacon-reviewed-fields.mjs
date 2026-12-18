// Typed native field actions, not a generic table writer. The browser caller
// uses the same RLS as Tasks and Factories. Each review captures one field.
const RULES = Object.freeze({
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
const isRule = id => typeof id === 'string' && Object.hasOwn(RULES, id);
const str = v => typeof v === 'string' ? v.trim() : '';
const columns = cap => ['id','company_entity_id',cap.labelColumn,cap.column].join(',');

export function matchReviewedFieldIntent(question) {
  const q = str(question);
  if (q.length > 260) return null;
  const trimmed = q.replace(/[.!?]$/, '');
  for (const [regex, id] of [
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
  const r=await ctx.db.from(cap.table).select(columns(cap)).eq('company_entity_id',ctx.companyId).eq(cap.labelColumn,str(exactName)).limit(8);
  if (r.error) throw Error('Could not look up this record in the current company.');
  await assertActor(ctx);
  return (Array.isArray(r.data)?r.data:[]).filter(row=>row.company_entity_id===ctx.companyId && row.id && row[cap.labelColumn]===str(exactName))
    .map(row=>Object.freeze({id:row.id,companyId:ctx.companyId,name:row[cap.labelColumn],before:row[cap.column]??null,operation}));
}

export async function saveReviewedField(ctx, review, nextValue, approved) {
  if (approved !== true || !review?.id || review.companyId !== ctx.companyId || !isRule(review.operation)) {
    throw Error('Review the exact SILO record before saving.');
  }
  if (typeof nextValue !== 'string') throw Error('Enter a value explicitly, or clear the field in the review.');
  const cap=RULES[review.operation], next=cap.input(str(nextValue));
  if (review.before === next) throw Error('That value has not changed.');
  await assertActor(ctx);
  // PostgREST/RLS remains the check for write permissions, as in the native
  // pages; the extra predicate prevents overwriting a concurrent update.
  let change=ctx.db.from(cap.table).update({[cap.column]:next})
    .eq('company_entity_id',ctx.companyId).eq('id',review.id).eq(cap.labelColumn,review.name);
  change=review.before===null ? change.is(cap.column,null) : change.eq(cap.column,review.before);
  let r;
  try { r=await change.select(columns(cap)).maybeSingle(); }
  catch (_) { throw Error('SILO did not confirm the result. The change may have saved; check the record before retrying.'); }
  try { await assertActor(ctx); }
  catch (_) { throw Error('Could not verify the result in the active workspace. The change may have saved; reopen the record before retrying.'); }
  if (r?.error || !r) throw Error('SILO did not confirm the result. The change may have saved; check the record before retrying.');
  if (r.data == null) throw Error('The record changed or cannot be edited. Find it again before saving.');
  if (r.data.id !== review.id || r.data.company_entity_id !== ctx.companyId || r.data[cap.labelColumn] !== review.name || r.data[cap.column] !== next) {
    throw Error('SILO returned an unverified result. The change may have saved; check the record before retrying.');
  }
  return Object.freeze({ native:cap.source, name:r.data[cap.labelColumn], id:r.data.id, operation:review.operation,
    before:review.before, after:r.data[cap.column], field:cap.label });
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
  const nameLabel=make('label',cap.source+' record name');nameLabel.append(name);
  const choose=make('select');choose.setAttribute('aria-label','Choose exact record');choose.hidden=true;
  const next=make('input');next.type=cap.type;next.value=intent.value||'';next.maxLength=70;
  const nextLabel=make('label','Proposed '+cap.label.toLowerCase());nextLabel.append(next);
  const before=make('p','No record selected.');
  const find=make('button','Find record');find.type='button';
  const save=make('button','Approve and save');save.type='button';save.disabled=true;
  const clear=make('button','Propose clearing this value');clear.type='button';clear.hidden=true;
  form.append(nameLabel,find,choose,before,nextLabel,clear,save);
  card.append(title,form,status);root.replaceChildren(card);
  let rows=[], reviewed=null, busy=false, generation=0, valueSpecified=!!str(intent.value);
  function updateReview() {
    reviewed=rows.find(r=>r.id===choose.value)||null;
    const proposed=str(next.value);
    const after=proposed||(valueSpecified?'Clear value':'Choose the new value');
    before.textContent=reviewed?reviewed.name+': '+(reviewed.before??'Not set')+' → '+after:'No single record is selected.';
    clear.hidden=!reviewed||reviewed.before===null||(valueSpecified&&!proposed);
    clear.disabled=busy;
    save.disabled=busy||!reviewed||!valueSpecified||reviewed.before===(proposed||null);
  }
  name.addEventListener('input',()=>{generation++; rows=[];choose.hidden=true;updateReview();});
  choose.addEventListener('change',updateReview);
  next.addEventListener('input',()=>{valueSpecified=true;updateReview();});
  clear.addEventListener('click',()=>{if(!busy){next.value='';valueSpecified=true;updateReview();}});
  async function lookup() {
    if(busy||!name.reportValidity())return;
    const seq=++generation;busy=true; find.disabled=true;rows=[];choose.hidden=true;updateReview();
    try {
      const matches=await readReviewableField(ctx,intent.id,name.value);
      if(generation!==seq)return;
      rows=matches;choose.replaceChildren();
      const empty=make('option','Choose a matching record');empty.value='';choose.append(empty);
      for(const row of rows){const option=make('option',row.name+' · '+row.id);option.value=row.id;choose.append(option);}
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
  window.SiloBeaconReviewedFields = Object.freeze({ match: matchReviewedFieldIntent, mount: mountReviewedField });
}
