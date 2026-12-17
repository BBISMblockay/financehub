(() => {
  'use strict';
  const id = name => document.getElementById(name);
  const node = (name, text, cls) => {
    const el = document.createElement(name);
    if (text != null) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const cfg = window.__SILO_CONFIG__ || {};
  const cycle = new URLSearchParams(window.location.search).get('cycle');
  const text = (idName, value) => { id(idName).textContent = value; };
  const labels = { hold:'Hold current pay', cpi:'Cost-of-living only', floor:'Market floor', option:'Market option',
    existing:'Confirm workbook entry', custom:'Custom base', defer:'Defer' };
  let db, review, personIndex = 0, summary = true, life = 0, busy = false;

  function wipe(message) {
    life++;
    review = null;
    busy = false;
    summary = true;
    personIndex = 0;
    id('review').hidden = true;
    id('step-up').hidden = true;
    id('content').replaceChildren();
    id('code').value = '';
    text('notice','');
    text('cycle-title','Compensation review');
    text('gate',message || '');
  }
  function num(v) { return typeof v === 'number' && Number.isFinite(v); }
  function dollars(v, d = 0) {
    return num(v) ? v.toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:d,maximumFractionDigits:d}) : '—';
  }
  function money(p, v) { return dollars(v, p.basis === 'hourly' ? 2 : 0); }
  function avatar(p) {
    const el = node('span',p.name.trim().split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase(),'bcn-avatar bcn-avatar--sm');
    el.setAttribute('aria-hidden','true');
    try {
      if (!p.avatar_url) return el;
      const a = new URL(p.avatar_url), origin = new URL(cfg.SUPABASE_URL).origin;
      if (a.protocol !== 'https:' || a.origin !== origin || a.search || a.hash ||
          !/^\/storage\/v1\/object\/public\/avatars\/[a-f0-9-]{36}\/avatar\.(?:jpg|jpeg|png|webp)$/i.test(a.pathname)) return el;
      const image = node('img');
      image.src = a.href; image.alt = ''; image.referrerPolicy = 'no-referrer'; image.loading = 'lazy';
      image.onload = () => el.replaceChildren(image);
      image.onerror = () => image.remove();
    } catch (_) { /* initials */ }
    return el;
  }
  function titleWithAvatar(p, heading) {
    const wrap = node(heading || 'span',null,'opr-person-name');
    wrap.append(avatar(p),node('span',p.name));
    return wrap;
  }
  function stat(parent,label,value) {
    const a = node('div',null,'bcn-kpi');
    a.append(node('span',label,'bcn-kpi-label'),node('strong',value,'bcn-kpi-value'));
    parent.append(a);
  }
  function show() {
    if (!review) return;
    id('show-summary').setAttribute('aria-pressed',String(summary));
    id('show-person').setAttribute('aria-pressed',String(!summary));
    id('show-summary').classList.toggle('bcn-tab--active',summary);
    id('show-person').classList.toggle('bcn-tab--active',!summary);
    id('export').hidden = !review.can_export;
    id('show-person').disabled = !review.people.length;
    const content = id('content');
    content.replaceChildren();
    if (summary || !review.people.length) drawSummary(content);
    else drawPerson(content);
  }
  function drawSummary(out) {
    const strip = node('div',null,'bcn-kpi-band opr-strip');
    const ps = review.people;
    const approved = ps.filter(p=>num(p.decision?.new_base));
    const annual = approved.filter(p=>p.basis==='salary').reduce((s,p)=>s+p.decision.new_base-p.base,0);
    const hourly = approved.filter(p=>p.basis==='hourly').reduce((s,p)=>s+p.decision.new_base-p.base,0);
    stat(strip,'Decisions saved · '+ps.filter(p=>p.decision?.choice==='defer').length+' deferred',approved.length+' / '+ps.length);
    stat(strip,'Annual salary change',dollars(Math.round(annual*100)/100,2));
    stat(strip,'Combined hourly changes · not payroll cost',dollars(Math.round(hourly*100)/100,2)+'/hr');
    out.append(strip);
    const card=node('section',null,'bcn-card opr-card');
    const headband=node('div',null,'bcn-card-header bcn-card-header--dark');
    headband.append(node('h2','Roster overview'));
    card.append(headband);
    if(!ps.length) { card.append(node('p','No roster has been loaded for this cycle.','bcn-card-body')); out.append(card); return; }

    const filter=node('select',null,'bcn-field'); filter.setAttribute('aria-label','Filter by pay basis');
    [['','All staff'],['salary','Salary'],['hourly','Hourly']].forEach(([value,label])=>{
      const o=node('option',label);o.value=value;filter.append(o);
    });
    const next=node('button','Review next undecided','bcn-btn bcn-btn--primary'); next.type='button';
    const fi=ps.findIndex(p=>!p.decision); next.disabled=fi<0;
    next.onclick=()=>{personIndex=fi;summary=false;show();};
    const fields=node('div',null,'opr-fields');fields.append(filter,next);card.append(fields);
    const table=node('table',null,'bcn-table'), thead=node('thead'), head=node('tr'), tbody=node('tbody');
    ['Employee','Pay basis','Current','Proposed decision','Status'].forEach(l=>{const h=node('th',l);h.scope='col';if (l==='Employee' || l==='Pay basis' || l==='Status') h.className='bcn-th-left';head.append(h);});
    thead.append(head);table.append(thead,tbody);
    const fill=()=>{
      tbody.replaceChildren();
      ps.forEach((p,i)=>{
        if(filter.value && p.basis!==filter.value)return;
        const row=node('tr'), who=node('td'), b=node('button',null,'bcn-btn bcn-btn--ghost opr-name');
        b.type='button';b.append(titleWithAvatar(p));b.onclick=()=>{if(!busy){personIndex=i;summary=false;show();}};
        who.append(b);
        const status=node('td');
        status.append(node('span',p.decision?labels[p.decision.choice]:'Not decided',
          'bcn-pill'+(p.decision?.choice==='defer'?' bcn-pill--accent':p.decision?' bcn-pill--pos':'')));
        row.append(who,node('td',p.basis==='salary'?'Salary':'Hourly'),node('td',money(p,p.base)),
          node('td',money(p,p.decision?.new_base)),status);
        tbody.append(row);
      });
    };
    filter.onchange=fill;fill();
    const wrap=node('div',null,'bcn-matrix-scroll opr-table-wrap');wrap.append(table);card.append(wrap);out.append(card);
  }
  function field(form,label,input) {const l=node('label',label,'opr-label');l.append(input);form.append(l);}
  function drawPerson(out) {
    const p=review.people[personIndex], card=node('section',null,'bcn-card opr-card');
    if(!p)return;
    const band=node('div',null,'bcn-card-header bcn-card-header--dark opr-person-head');
    const heading=node('div',null,'opr-person-heading');
    heading.append(titleWithAvatar(p,'h2'),node('div',[p.position,p.location,p.basis==='hourly'?'Hourly':'Salary'].filter(Boolean).join(' · '),'bcn-card-meta'));
    band.append(heading,node('span',(personIndex+1)+' of '+review.people.length,'bcn-card-meta'));
    card.append(band);
    const strip=node('div',null,'bcn-kpi-band opr-strip');
    stat(strip,'Current base',money(p,p.base));stat(strip,'Market floor · P25',money(p,p.market_low));stat(strip,'Market median · P50',money(p,p.market_mid));
    card.append(strip);
    const grid=node('div',null,'opr-review-grid');
    const decision=node('div',null,'bcn-card-body opr-decision');
    const support=node('aside',null,'bcn-card-body opr-support');
    decision.append(node('h3','Decision'));
    grid.append(decision,support);
    card.append(grid);
    if (p.verify_active) decision.append(node('div','Confirm active employment before recording any raise.','opr-warn'));
    if (p.decision) decision.append(node('p','Saved: '+labels[p.decision.choice]+(num(p.decision.new_base)?' · '+money(p,p.decision.new_base):''),'opr-muted'));
    if(review.can_decide){
      const form=node('form'), choice=node('select',null,'bcn-field'), amount=node('input',null,'bcn-field'), note=node('textarea',null,'bcn-field');
      const z=node('option','Select one');z.value='';choice.append(z);choice.required=true;
      [['hold',p.base],['cpi',p.cpi_base],['floor',p.floor_base],['option',p.option_base],['existing',p.existing_base],['custom',null],['defer',null]].forEach(([k,n])=>{
        if(!num(n)&&!['custom','defer'].includes(k))return;
        const o=node('option',labels[k]+(num(n)?' · '+money(p,n):''));o.value=k;choice.append(o);
      });
      choice.value=p.decision?.choice||'';
      amount.type='number';amount.step='0.01';amount.min=String(p.base);amount.max=p.basis==='hourly'?'10000':'10000000';
      amount.value=p.decision?.choice==='custom'?p.decision.new_base:'';
      note.rows=2;note.maxLength=2000;note.value=p.decision?.note||'';
      field(form,'One decision per person',choice);field(form,'New base',amount);field(form,'Decision note',note);
      const update=()=>{amount.required=choice.value==='custom';amount.parentElement.hidden=!amount.required;note.required=['custom','defer'].includes(choice.value);};
      choice.onchange=update;update();
      const verified=node('input');verified.type='checkbox';verified.checked=p.decision?.confirmed_active===true;
      if(p.verify_active) field(form,'I confirmed this person is active and eligible.',verified);
      const save=node('button','Save & next','bcn-btn bcn-btn--primary');save.type='submit';form.append(save);
      form.onsubmit=async e=>{
        e.preventDefault();if(busy)return;
        busy=true;save.disabled=true;
        const ticket=life;
        const data={p_cycle:cycle,p_person:p.id,p_choice:choice.value,
          p_custom:choice.value==='custom'?Number(amount.value):null,p_note:note.value,p_verified:verified.checked,p_expected:p.decision?.version||0};
        try {
          const result=await db.rpc('owner_pay_review_save',data);
          if(ticket!==life)return;
          if(result.error){
            if(result.error.code==='42501'){wipe('This review is no longer available for your session.');return;}
            text('notice',result.error.code==='40001'?'Someone updated this decision. Reopen the review before saving again.':'Decision not saved. Check the selection, note, and active-status confirmation.');
            return;
          }
          p.decision=result.data;
          const next=review.people.findIndex((entry,i)=>i>personIndex&&!entry.decision);
          if(next>=0)personIndex=next;else summary=true;
          show();text('notice','Decision saved.');
        } catch (_) { if(ticket===life)text('notice','Decision not saved. Try again.'); }
          finally{if(ticket===life){busy=false;save.disabled=false;}}
      };
      decision.append(form);
    } else if(p.decision?.note) decision.append(node('p',p.decision.note,'opr-note'));
    const nav=node('div',null,'opr-fields');
    for(const [label,delta] of [['Previous',-1],['Next',1]]){
      const b=node('button',label,'bcn-btn');b.type='button';b.disabled=!review.people[personIndex+delta];
      b.onclick=()=>{if(!busy){personIndex+=delta;show();}};nav.append(b);
    }
    support.append(node('h3','Supporting details'),node('p',p.support||'No supporting notes recorded.','opr-note'));
    if(num(p.target))support.append(node('p','Policy target: '+money(p,p.target)));
    card.append(nav);
    out.append(card);
  }
  function csvCell(v) {
    let s=String(v??'');if (typeof v==='string'&&/^\s*[=+@-]/.test(s))s="'"+s;
    return '"'+s.replaceAll('"','""')+'"';
  }
  async function exportCsv() {
    if(busy || !review?.can_export)return;
    busy=true; const ticket=life;
    try {
      const result=await db.rpc('owner_pay_review_export',{p_cycle:cycle});
      if(ticket!==life)return;
      if(result.error?.code==='42501'){wipe('This review is no longer available for your session.');return;}
      if(result.error) throw result.error;
      const rows=[['Employee','Role','Location','Pay basis','Current','Market P25','Market P50','Policy target','CPI-only base','Market floor option','Additional market option','Existing workbook amount','Active verification required','Support','Decision','New base','Notes'],
        ...result.data.people.map(p=>[p.name,p.position,p.location,p.basis,p.base,p.market_low,p.market_mid,p.target,p.cpi_base,p.floor_base,p.option_base,p.existing_base,p.verify_active?'Yes':'',p.support,labels[p.decision?.choice],p.decision?.new_base,p.decision?.note])];
      const blob=new Blob(['\ufeff'+rows.map(a=>a.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
      const link=node('a');link.href=URL.createObjectURL(blob);link.download='SILO-Owner-Pay-Review.csv';link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),1500);
    } catch (_) { if(ticket===life)text('notice','Export failed. No file was downloaded.'); }
      finally{if(ticket===life)busy=false;}
  }
  async function load() {
    wipe('Verifying access…');const ticket=life;
    if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(cycle||'')){
      text('gate','Open the private link for your review cycle.');return;
    }
    try {
      const {data:{session}}=await db.auth.getSession();
      if(ticket!==life)return;
      if(!session){location.replace('/pages/login.html?next='+encodeURIComponent(location.pathname+location.search));return;}
      const {data:assurance,error}=await db.auth.mfa.getAuthenticatorAssuranceLevel();
      if(ticket!==life)return;
      if(error || assurance?.currentLevel!=='aal2'){
        if(assurance?.nextLevel==='aal2'){text('gate','Enter your SILO authenticator code to open this private review.');id('step-up').hidden=false;}
        else text('gate','Set up two-step verification in your SILO account settings, then reopen this link.');
        return;
      }
      await cfg.ensureActiveCompany?.(db);
      if(ticket!==life)return;
      const result=await db.rpc('owner_pay_review_open',{p_cycle:cycle});
      if(ticket!==life)return;
      if(result.error || !Array.isArray(result.data?.people)){text('gate','This review is unavailable to your account in the active workspace.');return;}
      review=result.data; text('cycle-title',review.title);text('gate','');id('review').hidden=false;show();
    } catch (_) { if(ticket===life)text('gate','This review could not be opened. Reload and try again.'); }
  }
  if(!cfg.SUPABASE_URL||!cfg.SUPABASE_ANON_KEY||!window.supabase){wipe('SILO is unavailable.');return;}
  db=window.supabase.createClient(cfg.SUPABASE_URL,cfg.SUPABASE_ANON_KEY);
  id('show-summary').onclick=()=>{if(!busy){summary=true;show();}};
  id('show-person').onclick=()=>{if(!busy){summary=false;show();}};
  id('export').onclick=exportCsv;
  id('step-up').onsubmit=async e=>{
    e.preventDefault(); const btn=e.currentTarget.querySelector('button');if(btn.disabled)return;btn.disabled=true;
    try { await window.SiloMfa.verifyCode(db,id('code').value);await load(); }
    catch (_) { text('gate','Code not verified. Try again.'); }
    finally { btn.disabled=false;id('code').value=''; }
  };
  db.auth.onAuthStateChange((event)=>{if(event==='SIGNED_OUT'||event==='USER_UPDATED')wipe('Your SILO session changed. Reopen this link.');});
  window.addEventListener('pagehide',()=>wipe('Verifying access…'));
  window.addEventListener('pageshow',e=>{if(e.persisted)load();});
  load();
})();
