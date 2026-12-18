/* Beacon recurring reviews. SILO prepares an owned result; it never sends one. */
(function (global) {
  'use strict';
  const SCHEDULES = 'beacon_review_schedules';
  const RUNS = 'beacon_review_runs';
  const ARTIFACTS = 'beacon_private_trackers';
  const FIELDS = 'id,source_id,cadence,weekday,local_time,timezone,is_active,next_due_at';
  const DAYS = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
  function e(tag,value,css) {
    const node=document.createElement(tag);
    if(value!=null)node.textContent=value;
    if(css)node.className=css;
    return node;
  }
  function button(label,run,cls) {
    const b=e('button',label,'bcn-btn '+(cls||'bcn-btn--ghost'));
    b.type='button';
    b.addEventListener('click',run);
    return b;
  }
  function one(data){return Array.isArray(data)?data[0]:data;}
  function fmt(value,timezone) {
    if(!value)return '';
    try {
      const d=new Date(value);
      return new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:timezone||undefined}).format(d);
    } catch (_) { return ''; }
  }
  function defaultTimezone() {
    try {return Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';}
    catch (_) {return 'UTC';}
  }
  function select(choices) {
    const n=e('select',null,'bcn-field');
    choices.forEach(([k,label])=>{const item=e('option',label);item.value=k;n.appendChild(item);});
    return n;
  }
  function field(label,control) {
    const holder=e('label',label,'tc-review-field');
    // A wrapping label takes its name from everything inside it, so a select
    // was announced as "RepeatDailyWeekly" -- its own option text. Name the
    // control itself and both a screen reader and a by-label query get "Repeat".
    control.setAttribute('aria-label',label);
    holder.appendChild(control);
    return holder;
  }
  async function list(host,db,company,onOpen) {
    host.replaceChildren(e('p','Loading recurring reviews…','tc-muted'));
    try {
      const schedules=await db.from(SCHEDULES).select(FIELDS).eq('company_entity_id',company).order('next_due_at',{ascending:true,nullsFirst:false}).limit(30);
      if(schedules.error)throw schedules.error;
      if(!schedules.data?.length) {
        host.replaceChildren(e('p','No recurring reviews. Open a saved private build to add one.','tc-muted'));
        return;
      }
      const ids=schedules.data.map(s=>s.source_id);
      const sources=await db.from(ARTIFACTS).select('id,title').eq('company_entity_id',company).in('id',ids);
      if(sources.error)throw sources.error;
      const byId=new Map((sources.data||[]).map(x=>[x.id,x]));
      host.replaceChildren();
      const rows=schedules.data.filter(s=>byId.has(s.source_id));
      if(!rows.length)host.appendChild(e('p','No review sources are available in this workspace.','tc-muted'));
      for(const s of rows){
        const item=byId.get(s.source_id);
        const btn=button(item.title,()=>onOpen(item));
        const meta=s.is_active&&s.next_due_at?('Next: '+(fmt(s.next_due_at,s.timezone)||'awaiting preparation')):'Paused';
        btn.appendChild(e('small',meta,'tc-muted'));
        host.appendChild(btn);
      }
    } catch (_) {
      host.replaceChildren(e('p','Couldn’t load recurring reviews in this workspace.','tc-muted'));
    }
  }
  function mount(host,db,company,artifact,onBack) {
    if(!artifact?.id)return null;
    const root=e('section',null,'tc-recurring-review');
    root.setAttribute('aria-label','Recurring review');
    const heading=e('header',null,'tc-review-head');
    const title=e('h2','Review '+artifact.title);
    heading.append(title,button('Back',onBack));
    root.append(heading,e('p','At each scheduled time, SILO checks the latest saved version, prepares its open items, and keeps a receipt here. It does not send anything or change the build.','tc-muted'));
    const state=e('p','Loading schedule…','tc-muted');
    state.setAttribute('role','status');
    root.appendChild(state);
    const form=e('form',null,'tc-review-form');
    form.hidden=true;
    const cadence=select([['daily','Daily'],['weekly','Weekly']]);
    const day=select(DAYS.map((d,i)=>[String(i+1),d]));
    const when=e('input',null,'bcn-field');
    when.type='time';when.required=true;
    const tz=e('input',null,'bcn-field');
    tz.type='text';tz.required=true;tz.maxLength=80;tz.placeholder='America/Los_Angeles';
    const dayField=field('Day',day);
    form.append(field('Repeat',cadence),dayField,field('Local time',when),field('Time zone',tz));
    const actions=e('div',null,'tc-row tc-review-actions');
    const save=e('button','Enable review','bcn-btn bcn-btn--primary');
    save.type='submit';
    const pause=button('Pause review',()=>persist(false));
    pause.hidden=true;
    actions.append(save,pause);
    form.appendChild(actions);
    root.appendChild(form);
    const receipt=e('section',null,'tc-review-receipt');
    receipt.setAttribute('aria-label','Latest review');
    root.appendChild(receipt);
    host.appendChild(root);

    let current=null,busy=false;
    cadence.addEventListener('change',()=>{dayField.hidden=cadence.value!=='weekly';});
    form.addEventListener('submit',ev=>{ev.preventDefault();persist(true);});

    function paint(row) {
      current=row;
      cadence.value=row?.cadence||'weekly';
      day.value=String(row?.weekday||1);
      dayField.hidden=cadence.value!=='weekly';
      when.value=String(row?.local_time||'07:00').slice(0,5);
      tz.value=row?.timezone||defaultTimezone();
      save.textContent=row?.is_active?'Save changes':row?'Enable review':'Enable review';
      pause.hidden=!row?.is_active;
      const next=fmt(row?.next_due_at,row?.timezone);
      state.textContent=row?.is_active?(next?'Next review: '+next+' ('+row.timezone+').':'Enabled. Next preparation time unavailable.')
        :row?'Review paused.':'No schedule enabled.';
      form.hidden=false;
    }
    async function loadReceipt(row) {
      receipt.replaceChildren(e('h3','Latest prepared review'));
      if(!row)return;
      try {
        const res=await db.from(RUNS).select('source_title,source_revision,scheduled_for,prepared_at,status,result')
          .eq('schedule_id',row.id).order('scheduled_for',{ascending:false}).limit(1);
        if(res.error)throw res.error;
        const run=one(res.data);
        if(!run){receipt.appendChild(e('p','No review has been prepared yet.','tc-muted'));return;}
        if(run.status!=='prepared') {
          receipt.appendChild(e('p','This occurrence did not prepare a review.','tc-muted'));
          return;
        }
        const rows=Array.isArray(run.result?.open_items)?run.result.open_items.slice(0,24):[];
        const taken=fmt(run.prepared_at,row.timezone);
        receipt.appendChild(e('p',(taken?'Prepared '+taken+' · ':'')+rows.length+' open of '+(run.result?.total_items??rows.length)+' items','tc-muted'));
        if(rows.length){
          const items=e('ul',null,'tc-review-open-items');
          rows.forEach(item=>{
            if(typeof item?.item!=='string')return;
            const li=e('li');
            li.appendChild(e('strong',item.item));
            if(item.notes)li.appendChild(e('p',String(item.notes),'tc-muted'));
            items.appendChild(li);
          });
          receipt.appendChild(items);
        }else receipt.appendChild(e('p','Nothing open in this run.','tc-muted'));
      } catch (_) {receipt.appendChild(e('p','Couldn’t read the latest review receipt.','tc-muted'));}
    }
    async function persist(active) {
      if(busy)return;
      if(active && !form.reportValidity())return;
      const prev=current;
      // Pause applies to the saved schedule, not edits in unsubmitted fields.
      const spec=!active&&prev?prev:{cadence:cadence.value,weekday:cadence.value==='weekly'?Number(day.value):null,
        local_time:when.value,timezone:tz.value.trim()};
      try {
        new Intl.DateTimeFormat('en',{timeZone:spec.timezone}).format();
      } catch (_) {state.textContent='Enter a time zone such as America/Los_Angeles.';tz.focus();return;}
      busy=true;save.disabled=true;pause.disabled=true;state.textContent=active?'Saving schedule…':'Pausing schedule…';
      try {
        const result=await db.rpc('beacon_review_schedule_save',{p_source_id:artifact.id,p_cadence:spec.cadence,
          p_weekday:spec.weekday,p_local_time:spec.local_time,p_timezone:spec.timezone,p_active:active});
        if(result.error||!one(result.data))throw result.error||new Error('Unconfirmed');
        paint(one(result.data));
        await loadReceipt(current);
      } catch (_) {state.textContent='Could not verify the schedule change. Reopen it before retrying.';}
      finally {busy=false;save.disabled=false;pause.disabled=false;}
    }
    Promise.resolve().then(async ()=>{
      const result=await db.from(SCHEDULES).select(FIELDS).eq('company_entity_id',company).eq('source_id',artifact.id).maybeSingle();
      if(result.error)throw result.error;
      paint(result.data);
      await loadReceipt(current);
    }).catch(()=>{state.textContent='Recurring review settings aren’t available in this workspace.';});
    return root;
  }
  global.SiloBeaconReviews={list,mount};
})(window);
