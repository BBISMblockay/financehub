/* Beacon private builds. Model drafts are plain content; only Save writes. */
(function (global) {
  'use strict';
  const STATES = ['Not started','In progress','Done'];
  const KINDS = { tracker:'Tracker', tech_pack:'Tech pack', brief:'Brief', plan:'Plan', comparison:'Comparison', workspace:'Custom canvas' };
  const kindOf = (draft) => {
    const key = draft?.kind || draft?.items?.[0]?.artifact_kind;
    return Object.hasOwn(KINDS,key) ? key : 'tracker';
  };
  const statusOf = v => STATES.includes(v) ? v : STATES[0];
  const TABLE = 'beacon_private_trackers';
  const HEAD = 'id,title,items,updated_at';
  const clean = (v,n) => typeof v === 'string' ? v.trim().slice(0,n) : '';
  const e = (tag, content, cls) => {
    const out = document.createElement(tag);
    if (content != null) out.textContent = content;
    if (cls) out.className = cls;
    return out;
  };
  function btn(label, onClick, style) {
    const b = e('button',label,'bcn-btn '+(style || 'bcn-btn--ghost'));
    b.type = 'button';
    b.addEventListener('click',onClick);
    return b;
  }
  function field(tag, label, value, size) {
    const f=e(tag,null,'bcn-field');
    f.setAttribute('aria-label',label);
    f.value=clean(value,size);
    f.maxLength=size;
    if(tag==='textarea')f.rows=2;
    return f;
  }

  async function list(host, db, company, user, selected) {
    host.replaceChildren(e('p','Loading private trackers…','tc-muted'));
    let result;
    try { result=await db.from(TABLE).select(HEAD).eq('company_entity_id',company)
      .eq('created_by',user).order('updated_at',{ascending:false}).limit(30); }
    catch (_) { result={error:true}; }
    const { data, error }=result || { error:true };
    if (error) { host.replaceChildren(e('p','Couldn’t load private trackers for this workspace.','tc-muted')); return; }
    host.replaceChildren();
    if (!data?.length) host.appendChild(e('p','No private trackers yet.','tc-muted'));
    host.appendChild(btn('New tracker',() => selected({ title:'', items:[] })));
    for (const row of data || []) host.appendChild(btn(row.title,() => selected(row)));
  }

  let live = null;
  function open(db, company, user, draft, onSaved, options = {}) {
    if (live?.open || !company || !user) return;
    const dialog=e('dialog',null,'tc-tracker-dialog');
    live=dialog;
    const kind=kindOf(draft);
    dialog.setAttribute('aria-label',kind === 'tracker' ? 'Private canvas tracker' : KINDS[kind]+' workspace');
    populate(dialog, db, company, user, draft, onSaved, options, () => dialog.close(), false);
    dialog.addEventListener('close',()=>{dialog.remove();if(live===dialog)live=null;});
    document.body.appendChild(dialog);dialog.showModal();
    return dialog;
  }

  // The host is owned by Beacon’s canvas navigation. Back/revision disposes
  // this editor; a fresh mount always reads the row passed in by the caller.
  function mount(host, db, company, user, draft, onSaved, options = {}) {
    if (!host || !company || !user) return null;
    const kind=kindOf(draft);
    const workspace=e('section',null,'tc-artifact-workspace tc-artifact-workspace--'+kind);
    workspace.setAttribute('aria-label',kind==='tracker'?'Private canvas tracker':KINDS[kind]+' workspace');
    workspace.tabIndex=-1;
    populate(workspace, db, company, user, draft, onSaved, options, () => workspace.remove(), true);
    host.appendChild(workspace);
    return workspace;
  }

  function populate(panel, db, company, user, draft, onSaved, options, dismiss, inline) {
    const kind=kindOf(draft);
    const kindLabel=KINDS[kind];
    let rowRef=options.rowRef || (draft?.id ? draft : null);
    const draftId=options.draftId || global.crypto.randomUUID();
    let busy=false;
    const tracker = kind==='tracker';
    const comparison = inline && kind==='comparison';
    const narrative = inline && !tracker && !comparison;
    const header=e('header',null,'tc-tracker-head');
    const identity=e('div',null,'tc-artifact-identity');
    const flag=e('p',rowRef && !options.unsavedRevision ? 'Saved privately' : 'Private draft','tc-artifact-eyebrow');
    const heading=e('h2',inline ? kindLabel : ((rowRef && !options.unsavedRevision ? 'Private ' : 'Draft · ') + kindLabel));
    identity.append(heading);
    if(inline) identity.prepend(flag);
    const back=btn(inline?'Back to canvas':'Close',() => {
      if(busy)return;
      dismiss();
      if(options.onClose) options.onClose();
    });
    header.append(identity,back);
    const hint=e('p','Only you can open this in SILO. Reopen saved work from Workflows.','tc-muted');
    if (options.unsavedRevision) hint.textContent='Review the proposed changes. The saved version won’t change until you save privately.';
    const title=field('input',tracker?'Tracker title':'Title',draft?.title,100);
    title.placeholder=inline?'Name this '+kindLabel.toLowerCase():'';
    const rows=e('div',null,'tc-tracker-rows'+(comparison?' tc-artifact-comparison':'')+(narrative?' tc-artifact-document':''));
    const status=e('p',null,'tc-tracker-status');
    status.setAttribute('role','status');
    const controls=e('div',null,'tc-tracker-actions');
    const items=[];
    function paintLimits() { add.disabled=items.length>=24; }
    const add=btn(comparison?'Add option':narrative?'Add section':'Add row',() => { if(items.length<24) appendRow({}).focus(); });
    function appendRow(value) {
      const wrap=e(inline && !tracker?'article':'div',null,'tc-tracker-row');
      const item=field('input',tracker?'Item':'Field or section',value?.item,140);
      const notes=field('textarea',tracker?'Notes':'Details and source notes',value?.notes,300);
      if(inline){
        item.placeholder=comparison?'Option':narrative?'Section title':'What needs doing?';
        notes.placeholder=tracker?'Add a note…':comparison?'Evidence and tradeoffs…':'Write or revise this section…';
        if(!tracker)notes.rows=4;
      }
      const state=e('select',null,'bcn-field');
      state.setAttribute('aria-label','Status');
      for(const name of STATES) state.appendChild(e('option',name));
      state.value=statusOf(value?.status);
      const itemState={item,notes,state};
      const remove=btn(comparison?'Remove option':narrative?'Remove section':'Remove row',() => {
        items.splice(items.indexOf(itemState),1);wrap.remove();paintLimits();
        if(inline) (items.at(-1)?.item || add).focus();
      });
      if(inline && !tracker) wrap.append(item,notes,remove);
      else wrap.append(item,state,notes,remove);
      items.push(itemState);rows.appendChild(wrap);paintLimits();
      return item;
    }
    for(const row of Array.isArray(draft?.items)?draft.items.slice(0,24):[]) appendRow(row);
    if(!items.length) appendRow({});
    function readDraft() {
      return {title:clean(title.value,100),kind,items:items.map(r=>({
        item:clean(r.item.value,140),notes:clean(r.notes.value,300),status:r.state.value
      })).filter(r=>r.item)};
    }
    function printDraft() {
      const current=readDraft();
      if (!current.title || !current.items.length) {
        status.textContent='Add a title and at least one row before printing.';
        return;
      }
      const view=global.open('about:blank','_blank');
      if(!view){status.textContent='Allow this tab to open a print preview.';return;}
      view.opener=null;
      const doc=view.document;
      doc.title=current.title;
      doc.documentElement.lang='en';
      const style=doc.createElement('style');
      style.textContent='body{font:15px system-ui;color:#171e2b;margin:2rem auto;padding:0 1.25rem;max-width:50rem}h1{margin:0 0 1rem}section{border-top:1px solid #b8c0cc;padding:.75rem 0;break-inside:avoid}p{white-space:pre-wrap;margin:.35rem 0}small{color:#374251}@media print{button{display:none}}';
      doc.head.append(style);
      function node(tag,value,parent=doc.body){const n=doc.createElement(tag);n.textContent=value;parent.appendChild(n);return n;}
      node('small','SILO • '+kindLabel+' • Working copy');
      node('h1',current.title);
      const print=node('button','Print / Save as PDF');
      print.addEventListener('click',()=>view.print());
      for(const it of current.items){
        const section=node('section','');
        node('strong',it.item,section);
        if(tracker || !inline)node('p',it.status,section);
        if(it.notes)node('p',it.notes,section);
      }
    }
    const save=btn('Save privately',async () => {
      if(busy) return;
      const current=readDraft();
      if(!current.title){status.textContent='Give this a name.';title.focus();return;}
      if(!current.items.length){status.textContent='Add at least one row before saving.';return;}
      // Keep the existing owner-only table and preserve type inside its items.
      const payload={title:current.title,items:current.items.map((it,i)=>
        i===0 && kind!=='tracker' ? {...it,artifact_kind:kind} : it)};
      busy=true;save.disabled=true;status.textContent='Saving…';
      try {
        const operation=rowRef
          ? db.from(TABLE).update(payload).eq('company_entity_id',company)
              .eq('created_by',user).eq('id',rowRef.id).eq('updated_at',rowRef.updated_at)
          : db.from(TABLE).insert({...payload,company_entity_id:company,created_by:user,id:draftId});
        const result=await operation.select(HEAD).maybeSingle();
        if(result.error || !result.data){
          status.textContent=rowRef?'Couldn’t update. Reopen this build from Workflows before retrying.':'Couldn’t verify the save. Check Workflows or retry this draft.';
          return;
        }
        rowRef=result.data;
        flag.textContent='Saved privately';
        status.textContent='Saved privately. Reopen it anytime from Workflows.';
        if(onSaved) onSaved(rowRef);
      } catch (_) {status.textContent='Couldn’t verify the save. Your edits are still here.';}
      finally{busy=false;save.disabled=false;}
    },'bcn-btn--primary');
    controls.append(add,btn('Print preview',printDraft),save);
    if(inline && tracker){
      const columnNames=e('div',null,'tc-artifact-column-labels');
      columnNames.setAttribute('aria-hidden','true');
      columnNames.append(e('span','Item'),e('span','Status'),e('span','Notes'),e('span',''));
      panel.append(header,hint,title,columnNames,rows,controls,status);
    } else panel.append(header,hint,title,rows,controls,status);
    if(options.onRevise) {
      const form=e('form',null,'tc-artifact-revision');
      const label=e('label','Revise with Beacon');
      const input=field('input','Revision request','',900);
      input.placeholder=tracker?'e.g. Mark inventory done and add a check for packaging'
        :comparison?'e.g. Compare these options by lead time'
        :'e.g. Add a section for packaging';
      label.appendChild(input);
      const submit=e('button','Propose changes','bcn-btn bcn-btn--ghost');
      submit.type='submit';
      form.append(label,submit);
      form.addEventListener('submit',ev=>{
        ev.preventDefault();
        if(busy)return;
        const q=clean(input.value,900), context=readDraft();
        if(!q || !context.title || !context.items.length){
          status.textContent='Add a title, at least one row, and a revision request.';
          return;
        }
        dismiss();
        options.onRevise(q,context,rowRef,draftId);
      });
      panel.appendChild(form);
    }
    panel.addEventListener('cancel',ev=>{if(busy)ev.preventDefault();});
  }
  global.SiloBeaconTrackers={list,open,mount,kindOf,kindLabel:draft=>KINDS[kindOf(draft)]};
})(window);
