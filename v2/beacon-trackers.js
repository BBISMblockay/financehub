/* Beacon personal trackers. A model draft is plain content; only Save writes. */
(function (global) {
  'use strict';
  const STATES = ['Not started','In progress','Done'];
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
  function open(db, company, user, draft, onSaved) {
    if (live?.open || !company || !user) return;
    const dialog=e('dialog',null,'tc-tracker-dialog');
    live=dialog;
    dialog.setAttribute('aria-label','Private canvas tracker');
    let rowRef = draft?.id ? draft : null;
    let busy=false;
    const header=e('div',null,'tc-tracker-head');
    header.append(e('h2',rowRef?'Private tracker':'Tracker draft'),btn('Close',() => { if (!busy) dialog.close(); }));
    const hint=e('p','Only you can open this in this workspace. Find it again under Workflows → Private trackers.','tc-muted');
    const title=field('input','Tracker title',draft?.title,100);
    const rows=e('div',null,'tc-tracker-rows');
    const status=e('p',null,'tc-tracker-status');
    status.setAttribute('role','status');
    const controls=e('div',null,'tc-tracker-actions');
    const items=[];
    function paintLimits() { add.disabled=items.length>=24; }
    const add=btn('Add row',() => { if(items.length<24) appendRow({}).focus(); });
    function appendRow(value) {
      const wrap=e('div',null,'tc-tracker-row');
      const item=field('input','Item',value?.item,140);
      const notes=field('textarea','Notes',value?.notes,300);
      const state=e('select',null,'bcn-field');
      state.setAttribute('aria-label','Status');
      for(const name of STATES) state.appendChild(e('option',name));
      state.value=STATES.includes(value?.status)?value.status:STATES[0];
      const itemState={item,notes,state};
      wrap.append(item,state,notes,btn('Remove row',() => {
        items.splice(items.indexOf(itemState),1);wrap.remove();paintLimits();
      }));
      items.push(itemState);rows.appendChild(wrap);paintLimits();
      return item;
    }
    for(const row of Array.isArray(draft?.items)?draft.items.slice(0,24):[]) appendRow(row);
    if(!items.length) appendRow({});
    const save=btn('Save privately',async () => {
      if(busy) return;
      const value=clean(title.value,100);
      if(!value){status.textContent='Give this tracker a name.';title.focus();return;}
      const payload={title:value,items:items.map(r => ({item:clean(r.item.value,140),notes:clean(r.notes.value,300),status:r.state.value})).filter(r=>r.item)};
      busy=true;save.disabled=true;status.textContent='Saving…';
      try {
        const operation=rowRef
          ? db.from(TABLE).update(payload).eq('company_entity_id',company)
              .eq('created_by',user).eq('id',rowRef.id).eq('updated_at',rowRef.updated_at)
          : db.from(TABLE).insert({...payload,company_entity_id:company,created_by:user,id:draftId});
        const result=await operation.select(HEAD).maybeSingle();
        if(result.error || !result.data){
          status.textContent=rowRef?'Couldn’t update. Reopen the tracker from Workflows before retrying.':'Couldn’t verify the save. Check Workflows or retry this draft.';
          return;
        }
        rowRef=result.data;
        status.textContent='Saved privately. Reopen it anytime from Workflows.';
        if(onSaved) onSaved(rowRef);
      } catch (_) {status.textContent='Couldn’t verify the save. Your edits are still here.';}
      finally{busy=false;save.disabled=false;}
    },'bcn-btn--primary');
    const draftId=global.crypto.randomUUID();
    controls.append(add,save);
    dialog.append(header,hint,title,rows,controls,status);
    dialog.addEventListener('cancel',ev=>{if(busy)ev.preventDefault();});
    dialog.addEventListener('close',()=>{dialog.remove();if(live===dialog)live=null;});
    document.body.appendChild(dialog);dialog.showModal();
  }
  global.SiloBeaconTrackers={list,open};
})(window);
