(() => {
  'use strict';
  const CHOICES = new Set(['hold','cpi','floor','option','existing','custom']);
  function eligible(review, p) {
    return review?.can_export === true && typeof p?.name === 'string' && !!p.name.trim() &&
      ['salary','hourly'].includes(p.basis) && CHOICES.has(p.decision?.choice) &&
      Number.isInteger(p.decision.version) && p.decision.version > 0 &&
      Number.isFinite(p.decision.new_base) && p.decision.new_base > 0 &&
      (!p.verify_active || p.decision.confirmed_active === true);
  }
  function cents(value) {
    if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) return null;
    return Math.round(Number(value)*100);
  }
  function dateLabel(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(value+'T12:00:00Z');
    if (Number.isNaN(+date) || date.toISOString().slice(0,10)!==value) return null;
    return date.toLocaleDateString('en-US',{dateStyle:'long',timeZone:'UTC'});
  }
  function model(p, form, { provisional=false }={}) {
    const employer=String(form.employer || '').trim(), date=dateLabel(form.date || '');
    if ((!provisional && (!date || !employer)) || employer.length>100) return null;
    const benefitYear=date ? Number(form.date.slice(0,4)) : null;
    let medical=null, match=null;
    if (form.medical === true) {
      const plan=String(form.plan || '').trim(), premium=cents(form.premium || '');
      const months=Number(form.months);
      // The 2027 50/50 split is a deliberate operator selection, not a default
      // or evidence of enrollment. No rate sheet or staff data lives in code.
      if (benefitYear!==2027 || !plan || plan.length>120 || premium===null || premium<=0 ||
        !Number.isInteger(months) || months<1 || months>12) return null;
      const employerCents=Math.round(premium*months/2);
      medical={plan,months,employerCents,employeeCents:premium*months-employerCents};
    }
    if (form.retirement === true) {
      match=cents(form.match || '');
      if (match===null) return null;
    }
    return {name:p.name,position:p.position,employer:employer || 'Legal employer pending',date:date || 'To be confirmed',benefitYear,basis:p.basis,base:p.base,
      amount:p.decision.new_base,signer:String(form.signer || '').trim().slice(0,100),medical,match};
  }
  function sameDecision(a,b) {
    return a?.id === b?.id && a?.basis===b?.basis && a?.base===b?.base &&
      a?.decision?.version===b?.decision?.version && a?.decision?.new_base===b?.decision?.new_base &&
      a?.decision?.choice===b?.decision?.choice && a?.decision?.confirmed_active===b?.decision?.confirmed_active;
  }
  const money=n=>n.toLocaleString('en-US',{style:'currency',currency:'USD'});
  function el(tag, text, cls) {
    const n=document.createElement(tag);
    if (text!=null)n.textContent=text;
    if (cls)n.className=cls;
    return n;
  }
  function row(table, left, right) {
    const tr=el('tr'), th=el('th',left);
    th.scope='row';
    tr.append(th,el('td',right));table.append(tr);
  }
  function logoUrl(value, storageBase, companyId) {
    if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(companyId || ''))return '';
    try {
      const u=new URL(value), base=new URL(storageBase);
      const prefix='/storage/v1/object/public/company-logos/'+companyId+'/';
      if(u.protocol!=='https:' || u.origin!==base.origin || u.username || u.password || u.search || u.hash ||
         !u.pathname.startsWith(prefix) || !/^logo-\d+\.(?:png|jpe?g|webp)$/i.test(u.pathname.slice(prefix.length)))return '';
      return u.href;
    } catch (_) {return '';}
  }
  function draw(out, data, branding) {
    out.replaceChildren();

    const masthead=el('header',null,'opr-letter-masthead'), identity=el('div',null,'opr-letter-identity');
    if(branding?.url){
      const image=el('img',null,'opr-letter-logo');
      image.alt='';image.referrerPolicy='no-referrer';image.onerror=()=>image.remove();image.src=branding.url;
      masthead.append(image);
    }
    identity.append(el('p',data.employer,'opr-letter-employer'),el('p','Private & confidential','opr-letter-classification'));
    masthead.append(identity);
    out.append(masthead,el('h2',data.benefitYear?data.benefitYear+' Compensation Letter':'Compensation Letter'),el('p','Dear '+data.name+','),
      el('p','Thank you for what you bring to '+data.employer+' and to the people you work with. Following our compensation review, we’re writing to share your base pay for the year ahead and explain how benefits apply if you participate.'));
    const pay=el('table',null,'opr-letter-table');
    const suffix=data.basis==='hourly'?' per hour':' per year';
    const samePay=data.amount===data.base;
    if (data.position) row(pay,'Position',data.position);
    row(pay,'Effective date',data.date);
    if(!samePay)row(pay,'Previous base pay',money(data.base)+suffix);
    row(pay,samePay?'Base pay (unchanged)':'New base pay',money(data.amount)+suffix);
    out.append(el('h3','Base Pay'),pay);
    const benefits=el('section',null,'opr-letter-benefits');
    benefits.append(el('h3','Benefits Participation'),
      el('p','The information below applies if you participate. It does not confirm enrollment or eligibility.'));
    if(data.benefitYear===2027)benefits.append(el('p','For 2027 medical coverage, the company and participating employees each pay 50% of the premium.'));
    benefits.append(el('p','If you participate in the 401(k) plan, any employer match is based on eligible contributions and plan terms.'));
    if(data.medical || data.match!==null){
      const reference=el('table',null,'opr-letter-table');
      if(data.medical){
        row(reference,'Medical plan and period used for this estimate',data.medical.plan+' · '+data.medical.months+' month(s)');
        row(reference,'Estimated employer medical share (50%)',money(data.medical.employerCents/100));
        row(reference,'Estimated employee medical share (50%)',money(data.medical.employeeCents/100));
      }
      if(data.match!==null)row(reference,'Employer 401(k) match amount on file for '+data.benefitYear,money(data.match/100));
      benefits.append(reference);
    }
    out.append(benefits);
    out.append(el('p','Please keep this letter for your records. Your manager can walk through the pay decision with you, and Human Resources can help with questions about your benefit elections or payroll deductions.'),
      el('p','We appreciate your contribution to the team and look forward to working together in the year ahead.'),
      el('p','Sincerely,'),el('p',data.signer || data.employer+' Management'));
  }
  let printRoot=null;
  function clear() {
    document.body.classList.remove('opr-letter-printing');
    if(printRoot){printRoot.replaceChildren();printRoot.remove();printRoot=null;}
  }
  // Letter facts come from the private, authorized roster payload. Repeated
  // labels fail closed; never guess coverage or reuse a prior year's benefits.
  function rosterFacts(p) {
    const fields=new Map();
    for(const line of String(p?.support || '').split(/\r?\n/)){
      const m=line.match(/^([^:\n]+):\s*(.*)$/);
      if(!m)continue;
      const key=m[1].trim().toLowerCase();
      fields.set(key,fields.has(key)?'':m[2].trim());
    }
    return key=>fields.get(key)||'';
  }
  function letterFacts(p) {
    const reading=rosterFacts(p);
    const employer=reading('legal employer');
    const rawDate=reading('letter effective date');
    const date=dateLabel(rawDate)?rawDate:'';
    const fact={employer:employer.length<=100?employer:'',date};
    if(!date || reading('letter benefit year')!==date.slice(0,4))return fact;
    const plan=reading('letter medical plan and tier');
    const premium=reading('letter full monthly medical premium');
    const months=reading('letter covered months');
    const match=reading('letter verified employer 401(k) match');
    if(date.startsWith('2027-') && reading('letter medical enrollment').toLowerCase()==='confirmed' &&
       plan && plan.length<=120 && (cents(premium)??0)>0 && /^(?:[1-9]|1[0-2])$/.test(months))
      Object.assign(fact,{medical:true,plan,premium,months});
    if(match && cents(match)!==null)Object.assign(fact,{retirement:true,match});
    return fact;
  }
  function sameLetterFacts(a,b) {return JSON.stringify(letterFacts(a))===JSON.stringify(letterFacts(b));}
  function benefitsEditorState(p) {
    const read=rosterFacts(p), fact=letterFacts(p);
    if (!fact.date.startsWith('2027-'))return null;
    const status=read('letter medical enrollment').toLowerCase();
    return {
      version:Number(read('letter benefits version')||0),
      medical:fact.medical?'yes':status==='not participating'?'no':'unknown',
      plan:fact.plan||'',premium:fact.premium||'',months:fact.months||'',
      match:fact.match??'',source:read('letter benefits source')
    };
  }
  function mountBenefitsEditor(p, saveChange) {
    const initial=benefitsEditorState(p);
    if(!initial)return null;
    const panel=el('details',null,'opr-benefits-editor');
    panel.append(el('summary','Benefits for the letter'));
    const form=el('form'), notice=el('p','Use the enrollment or payroll record as the source. This does not change plan elections or payroll.','opr-muted');
    notice.setAttribute('role','status');
    form.append(notice);
    function field(parent,label,input){
      const wrap=el('label',label,'opr-label');wrap.append(input);parent.append(wrap);return input;
    }
    function input(parent,label,type,value,options={}){
      const c=el('input',null,'bcn-field');
      c.type=type;c.value=value;Object.assign(c,options);return field(parent,label,c);
    }
    const selection=el('select',null,'bcn-field');
    for(const [value,label] of [['unknown','Not verified'],['yes','Participating'],['no','Not participating']]){
      const option=el('option',label);option.value=value;selection.append(option);
    }
    selection.value=initial.medical;field(form,'Medical participation',selection);
    const medical=el('fieldset',null,'opr-letter-fields');
    medical.append(el('legend','Medical premium inputs'));
    const plan=input(medical,'Plan and tier','text',initial.plan,{maxLength:120,required:true});
    const premium=input(medical,'Full monthly premium (before the 50/50 split)','number',initial.premium,{min:.01,max:100000,step:.01,required:true});
    const months=input(medical,'Months covered in 2027','number',initial.months,{min:1,max:12,step:1,required:true});
    form.append(medical);
    function update(){medical.disabled=medical.hidden=selection.value!=='yes';}
    selection.onchange=update;update();
    const match=input(form,'Verified employer 401(k) match for 2027 (optional)','number',initial.match,{min:0,max:100000,step:.01});
    const source=input(form,'Source reference (no member IDs)','text',initial.source,{maxLength:160,required:true});
    const button=el('button','Save benefit details','bcn-btn bcn-btn--primary');button.type='submit';form.append(button);
    form.onsubmit=async event=>{
      event.preventDefault();
      if(button.disabled)return;
      const yes=selection.value==='yes', sourceText=source.value.trim();
      if(!sourceText || (yes && !plan.value.trim())){
        notice.textContent='Enter the source reference and, if participating, the plan and tier.';return;
      }
      button.disabled=true;
      try {
        const result=await saveChange({
          p_expected:initial.version,p_medical:selection.value,p_plan:yes?plan.value.trim():null,
          p_premium:yes?Number(premium.value):null,p_months:yes?Number(months.value):null,
          p_match:match.value===''?null:Number(match.value),p_source:sourceText
        });
        if(panel.isConnected && typeof result==='string')notice.textContent=result;
      } catch (_) {if(panel.isConnected)notice.textContent='Could not save benefit details. Nothing was changed.';}
      finally {if(panel.isConnected)button.disabled=false;}
    };
    panel.append(form);return panel;
  }
  // A saved eligible decision builds the letter with no second form.
  function mount(p, recheck, brandingReady) {
    const shell=el('section',null,'opr-letter-panel');
    const bar=el('div',null,'opr-letter-bar');
    bar.append(el('h2','Compensation letter'),el('span','Built from the saved decision','bcn-pill'));
    const body=el('article',null,'opr-letter-page');
    const note=el('p',null,'opr-muted');note.setAttribute('role','status');
    const actions=el('div',null,'opr-fields');
    const print=el('button','Print / Save PDF','bcn-btn bcn-btn--primary');print.type='button';
    actions.append(print);
    const facts=letterFacts(p), ready=model(p,facts);
    const reference=el('details',null,'opr-letter-form');
    reference.append(el('summary','Benefit calculation reference'),
      el('p',ready?.medical
        ? '2027 medical: full monthly premium × verified covered months × 50% employer share. The employee share is the remainder.'
        : '2027 medical: full monthly premium × covered months × 50% per side. Omitted from this letter until enrollment, plan and rate are verified.'),
      el('p',ready?.match!==null && ready?.match!==undefined
        ? '401(k): verified employer match for the letter year, not the plan maximum.'
        : '401(k): omitted until the employer match for the letter year is verified.'));
    shell.append(bar,actions,note,body,reference);
    const draft=ready||model(p,facts,{provisional:true});
    let branding=null;
    if(draft)draw(body,draft);
    if(brandingReady)Promise.resolve(brandingReady).then(value=>{
      branding=value;
      if(draft && shell.isConnected && branding?.url)draw(body,draft,branding);
    }).catch(()=>{});
    print.disabled=!ready;
    note.textContent=ready ? 'Ready to print. Nothing is sent or changed in payroll.'
      : 'Not ready to print: the review roster needs a verified legal employer and cycle effective date.';
    print.onclick=async()=>{
      if (!ready||print.disabled)return;
      print.disabled=true;
      try {
        const fresh=await recheck(p);
        if (!shell.isConnected)return;
        if (!fresh || !sameLetterFacts(p,fresh)){
          note.textContent='The saved decision, letter details or your access changed. Reopen the review before printing.';
          return;
        }
        const verified=model(fresh,letterFacts(fresh));
        if(!verified)return;
        clear();
        printRoot=el('article',null,'opr-letter-print-root opr-letter-page');
        draw(printRoot,verified,branding);
        document.body.append(printRoot);
        document.body.classList.add('opr-letter-printing');
        try {
          const img=branding?.url ? printRoot.querySelector('img') : null;
          if(img && typeof img.decode==='function'){
            let timer;
            try {await Promise.race([img.decode(),new Promise((_,reject)=>{timer=setTimeout(reject,900);})]);}
            catch (_) {if(!img.complete || !img.naturalWidth)img.remove();}
            finally {clearTimeout(timer);}
          }
          if(shell.isConnected && printRoot?.isConnected)window.print();
        } finally {clear();}
      } catch (_) {if(shell.isConnected)note.textContent='Could not recheck access. Nothing was printed.';}
      finally {if(shell.isConnected)print.disabled=!ready;}
    };
    return shell;
  }

  window.SiloPayLetter={eligible,model,sameDecision,letterFacts,sameLetterFacts,benefitsEditorState,mountBenefitsEditor,logoUrl,mount,clear};
})();
