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
    let medical=null;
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
    return {name:p.name,position:p.position,employer:employer || 'Legal employer pending',date:date || 'To be confirmed',benefitYear,basis:p.basis,base:p.base,
      amount:p.decision.new_base,signer:String(form.signer || '').trim().slice(0,100),medical,
      retirement:benefitYear===2027 && form.retirement==='yes'};
  }
  function sameDecision(a,b) {
    return a?.id === b?.id && a?.basis===b?.basis && a?.base===b?.base &&
      a?.decision?.version===b?.decision?.version && a?.decision?.new_base===b?.decision?.new_base &&
      a?.decision?.choice===b?.decision?.choice && a?.decision?.confirmed_active===b?.decision?.confirmed_active;
  }
  const RETIREMENT_MAX_PERCENT=4, HOURLY_FTE_HOURS=2080;
  function retirementEstimate(ready) {
    if(ready?.benefitYear!==2027 || !['salary','hourly'].includes(ready.basis))return null;
    const baseCents=cents(String(ready.amount));
    if(!baseCents)return null;
    const hourly=ready.basis==='hourly';
    const annualCents=baseCents*(hourly?HOURLY_FTE_HOURS:1);
    if(!Number.isSafeInteger(annualCents*RETIREMENT_MAX_PERCENT))return null;
    return {hourly,annualCents,maxCents:Math.round(annualCents*RETIREMENT_MAX_PERCENT/100)};
  }
  function retirementPolicy(year) {
    return year===2027
      ? 'If you participate in the 401(k) plan, the employer match is up to '+RETIREMENT_MAX_PERCENT+'%, subject to eligible contributions and plan terms.'
      : 'If you participate in the 401(k) plan, see your plan documents for employer matching terms.';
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
    benefits.append(el('p',retirementPolicy(data.benefitYear)));
    const match=data.retirement?retirementEstimate(data):null;
    if(data.medical || match){
      const reference=el('table',null,'opr-letter-table');
      if(data.medical){
        row(reference,'Medical plan and period used for this estimate',data.medical.plan+' · '+data.medical.months+' month(s)');
        row(reference,'Estimated employer medical share (50%)',money(data.medical.employerCents/100));
        row(reference,'Estimated employee medical share (50%)',money(data.medical.employeeCents/100));
      }
      if(match)row(reference,'Estimated maximum annual employer 401(k) match',money(match.maxCents/100));
      benefits.append(reference);
    }
    if(match){
      const basis=match.hourly
        ? money(data.amount)+' per hour × '+HOURLY_FTE_HOURS.toLocaleString('en-US')+
          ' hours for a full-time year ('+money(match.annualCents/100)+' in annualized base pay)'
        : money(match.annualCents/100)+' in annual base salary';
      benefits.append(el('p','This estimate uses '+RETIREMENT_MAX_PERCENT+'% of '+basis+
        '. It is not a guaranteed contribution; your actual match depends on eligible pay, your contributions, and the plan terms.'));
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
    if(date.startsWith('2027-') && reading('letter 401(k) participation').toLowerCase()==='participating')fact.retirement='yes';
    const plan=reading('letter medical plan and tier');
    const premium=reading('letter full monthly medical premium');
    const months=reading('letter covered months');
    if(date.startsWith('2027-') && reading('letter medical enrollment').toLowerCase()==='confirmed' &&
       plan && plan.length<=120 && (cents(premium)??0)>0 && /^(?:[1-9]|1[0-2])$/.test(months))
      Object.assign(fact,{medical:true,plan,premium,months});
    return fact;
  }
  function sameLetterFacts(a,b) {return JSON.stringify(letterFacts(a))===JSON.stringify(letterFacts(b));}
  function benefitsEditorState(p) {
    const read=rosterFacts(p), fact=letterFacts(p);
    if (!fact.date.startsWith('2027-'))return null;
    const currentYear=read('letter benefit year')==='2027';
    const status=currentYear?read('letter medical enrollment').toLowerCase():'';
    const retirement=currentYear?read('letter 401(k) participation').toLowerCase():'';
    const statusValue=value=>({participating:'yes','not participating':'no','not eligible':'ineligible'})[value]||'unknown';
    return {
      version:Number(read('letter benefits version')||0),
      medical:fact.medical?'yes':statusValue(status),retirement:statusValue(retirement),
      plan:fact.plan||'',months:fact.months||''
    };
  }
  function mountBenefitsEditor(p, saveChange, readRates) {
    const initial=benefitsEditorState(p);
    if(!initial)return null;
    const labels={unknown:'Not verified',yes:'Participating',no:'Not participating',ineligible:'Not eligible'};
    const panel=el('section',null,'opr-benefits-editor opr-benefits-inline');
    panel.setAttribute('aria-label','Benefits for the letter');
    const caption=el('div');
    caption.append(el('strong','Benefits for the letter'),
      el('span','Medical · '+labels[initial.medical]+' / 401(k) · '+labels[initial.retirement],'opr-benefits-state'));
    const edit=el('button','Edit','bcn-btn');edit.type='button';
    edit.setAttribute('aria-label','Edit benefits for the letter');
    const dialog=el('dialog',null,'opr-benefits-dialog');
    const heading=el('h3','Edit benefits for the letter');heading.id='opr-benefits-title';
    dialog.setAttribute('aria-labelledby',heading.id);
    const form=el('form'), notice=el('p','Leave participation as Not verified until you know. This does not change enrollment or payroll.','opr-muted');
    notice.setAttribute('role','status');
    form.append(heading,notice);
    function field(parent,label,input){
      const wrap=el('label',label,'opr-label');wrap.append(input);parent.append(wrap);return input;
    }
    function input(parent,label,type,value,options={}){
      const c=el('input',null,'bcn-field');
      c.type=type;c.value=value;Object.assign(c,options);return field(parent,label,c);
    }
    let medicalStatus=initial.medical, retirementStatus=initial.retirement, medicalTouched=false;
    function participationGroup(title,name,initialStatus,onChange){
      const choices=el('fieldset',null,'opr-benefits-choice');
      choices.append(el('legend',title));
      const buttons=el('div',null,'opr-benefits-radios'), radios=[];
      for(const [value,label] of Object.entries(labels)){
        const radio=el('input');radio.type='radio';radio.name=name;radio.value=value;
        radio.checked=value===initialStatus;radios.push(radio);
        const labelNode=el('label');labelNode.append(radio,el('span',label));buttons.append(labelNode);
        radio.onchange=()=>{if(radio.checked)onChange(value);};
      }
      choices.append(buttons);return {choices,radios};
    }
    const medGroup=participationGroup('Medical participation','opr-medical-participation',initial.medical,value=>{
      medicalStatus=value;medicalTouched=true;update();
    });
    const retirementGroup=participationGroup('401(k) participation','opr-retirement-participation',initial.retirement,value=>{
      retirementStatus=value;
    });
    form.append(medGroup.choices);
    const medical=el('fieldset',null,'opr-letter-fields');
    medical.append(el('legend','Medical premium inputs'));
    const plan=el('select',null,'bcn-field');plan.required=false;
    field(medical,'Plan and coverage tier',plan);
    const pair=el('div',null,'opr-benefits-pair');
    const premium=el('output',null,'opr-catalog-premium');
    field(pair,'Full monthly premium',premium);
    const months=input(pair,'Months covered in 2027','number',initial.months,{min:1,max:12,step:1});
    medical.append(pair);form.append(medical);
    let rateByPlan=new Map();
    function showPremium(){const rate=rateByPlan.get(plan.value);premium.textContent=rate===undefined?'Select a plan and tier':money(rate);}
    plan.onchange=()=>{medicalTouched=true;showPremium();};
    months.oninput=()=>{medicalTouched=true;};
    function setRates(rows){
      rateByPlan=new Map((Array.isArray(rows)?rows:[]).flatMap(row=>
        typeof row.plan_tier==='string' && Number.isFinite(Number(row.full_monthly_premium)) && Number(row.full_monthly_premium)>0
          ? [[row.plan_tier,Number(row.full_monthly_premium)]]:[]));
      const empty=el('option',rateByPlan.size?'Choose plan and tier':'No cycle rates on file');empty.value='';
      plan.replaceChildren(empty);
      for(const label of rateByPlan.keys()){const option=el('option',label);option.value=label;plan.append(option);}
      plan.value=rateByPlan.has(initial.plan)?initial.plan:'';
      showPremium();
    }
    function update(){medical.disabled=medical.hidden=medicalStatus!=='yes';}
    update();
    form.append(retirementGroup.choices,el('p',retirementPolicy(2027),'opr-muted'));
    const actions=el('div',null,'opr-benefits-actions');
    const cancel=el('button','Cancel','bcn-btn');cancel.type='button';
    const button=el('button','Save benefit details','bcn-btn bcn-btn--primary');button.type='submit';
    actions.append(cancel,button);form.append(actions);
    let request=0;
    edit.onclick=async()=>{
      if(dialog.open || typeof dialog.showModal!=='function')return;
      const ticket=++request;
      medicalStatus=initial.medical;retirementStatus=initial.retirement;medicalTouched=false;
      medGroup.radios.forEach(radio=>{radio.checked=radio.value===medicalStatus;});
      retirementGroup.radios.forEach(radio=>{radio.checked=radio.value===retirementStatus;});
      months.value=initial.months;setRates([]);
      update();dialog.showModal();
      button.disabled=true;notice.textContent='Loading the cycle rate table…';
      let loaded=false;
      try {
        const rows=await readRates();
        if(ticket!==request || !dialog.open)return;
        loaded=Array.isArray(rows) && rows.length>0;setRates(rows);
      } catch (_) { /* Do not calculate without a cycle rate. */ }
      if(ticket!==request || !dialog.open)return;
      button.disabled=false;
      notice.textContent=loaded?'If changing medical to Participating, choose the plan and tier. The rate fills in automatically.'
        :'No medical rates on file. You can still edit 401(k) or set medical to a non-participating status.';
    };
    cancel.onclick=()=>dialog.close();
    dialog.addEventListener('cancel',event=>{if(cancel.disabled)event.preventDefault();});
    dialog.addEventListener('close',()=>{request++;edit.focus();});
    form.onsubmit=async event=>{
      event.preventDefault();
      if(button.disabled)return;
      const medicalChange=medicalTouched?medicalStatus:null;
      const retirementChange=retirementStatus===initial.retirement?null:retirementStatus;
      if(medicalChange===null && retirementChange===null){dialog.close();return;}
      const yes=medicalChange==='yes', monthly=rateByPlan.get(plan.value), covered=Number(months.value);
      if(yes && (monthly===undefined || !Number.isInteger(covered) || covered<1 || covered>12)){
        notice.textContent='Select a plan and tier and enter 1–12 covered months.';return;
      }
      button.disabled=cancel.disabled=true;
      try {
        const result=await saveChange({
          p_expected:initial.version,p_medical:medicalChange,p_plan:yes?plan.value.trim():null,
          p_premium:yes?monthly:null,p_months:yes?covered:null,p_retirement:retirementChange
        });
        if(panel.isConnected && typeof result==='string')notice.textContent=result;
      } catch (_) {if(panel.isConnected)notice.textContent='Could not save benefit details. Nothing was changed.';}
      finally {if(panel.isConnected)button.disabled=cancel.disabled=false;}
    };
    dialog.append(form);panel.append(caption,edit,dialog);return panel;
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
    const draft=ready||model(p,facts,{provisional:true});
    const reference=el('details',null,'opr-letter-form');
    reference.append(el('summary','Benefit calculation reference'),
      el('p',ready?.medical
        ? '2027 medical: full monthly premium × verified covered months × 50% employer share. The employee share is the remainder.'
        : '2027 medical: full monthly premium × covered months × 50% per side. Omitted from this letter until enrollment, plan and rate are verified.'),
      el('p',retirementPolicy(ready?.benefitYear || draft?.benefitYear)));
    // The reviewer can see the potential amount before participation is verified;
    // the employee letter uses the amount only for marked participants.
    const status=benefitsEditorState(p)?.retirement;
    const match=status==='no' || status==='ineligible'?null:retirementEstimate(ready);
    if(match){
      reference.open=true;
      const basis=match.hourly
        ? money(ready.amount)+' per hour × '+HOURLY_FTE_HOURS.toLocaleString('en-US')+' hours (full-time estimate)'
        : 'Saved annual base pay';
      reference.append(el('p','Estimated maximum employer 401(k) match: '+money(match.maxCents/100)+' per year.'),
        el('p',basis+' = '+money(match.annualCents/100)+' annual base pay; × '+RETIREMENT_MAX_PERCENT+
          '%. Actual match depends on eligibility, eligible pay, and employee contributions. '+
          (ready?.retirement?'Included as an estimate in the employee letter.':'Not printed until marked Participating.'),'opr-muted'));
    }
    shell.append(bar,actions,note,body,reference);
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

  window.SiloPayLetter={eligible,model,sameDecision,letterFacts,sameLetterFacts,benefitsEditorState,mountBenefitsEditor,retirementEstimate,logoUrl,mount,clear};
})();
