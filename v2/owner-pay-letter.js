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
  function model(p, form) {
    const employer=String(form.employer || '').trim(), date=dateLabel(form.date || '');
    if (!date || !employer || employer.length>100) return null;
    const benefitYear=Number(form.date.slice(0,4));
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
    return {name:p.name,position:p.position,employer,date,benefitYear,basis:p.basis,base:p.base,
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
  function draw(out, data) {
    out.replaceChildren();
    out.append(el('p',data.employer,'opr-letter-employer'),el('h2','Compensation letter'),
      el('p','Confidential'),el('p','Dear '+data.name+','),
      el('p','Thank you for your work. This letter confirms your base pay after your compensation review.'));
    const pay=el('table',null,'opr-letter-table');
    const suffix=data.basis==='hourly'?' per hour':' per year';
    if (data.position) row(pay,'Position',data.position);
    row(pay,'Effective date',data.date);
    row(pay,'Previous base pay',money(data.base)+suffix);
    row(pay,'Base pay effective on this date',money(data.amount)+suffix);
    out.append(pay);
    if (data.medical || data.match!==null) {
      const benefits=el('table',null,'opr-letter-table');
      if (data.medical) {
        row(benefits,'Confirmed medical coverage',data.medical.plan+' for '+data.medical.months+' month(s)');
        row(benefits,'Employer medical contribution for that period (50%)',money(data.medical.employerCents/100));
        row(benefits,'Employee medical premium share for that period',money(data.medical.employeeCents/100));
      }
      if (data.match!==null) row(benefits,'Verified employer 401(k) match for '+data.benefitYear,money(data.match/100));
      out.append(el('h3','Confirmed benefit amounts'),benefits,
        el('p','Only the verified amounts above are shown. Plan documents govern coverage and eligibility.'));
    }
    out.append(el('p','If you have questions about your pay or benefit elections, please contact Human Resources.'),
      el('p','Thank you,'),el('p',data.signer || data.employer));
  }
  let dialog=null;
  function clear() {
    document.body.classList.remove('opr-letter-printing');
    const old=dialog;dialog=null;
    if (old){if(old.open)old.close();old.replaceChildren();old.remove();}
  }
  function open(p, recheck) {
    clear();
    const shell=el('dialog',null,'opr-letter-dialog');
    if (typeof shell.showModal!=='function')return;
    dialog=shell;
    const bar=el('div',null,'opr-letter-bar');
    const title=el('h2','Compensation letter preview');
    title.id='opr-letter-title';
    shell.setAttribute('aria-labelledby',title.id);
    const close=el('button','Close','bcn-btn');
    close.type='button';
    close.onclick=clear;
    bar.append(title,close);
    const form=el('form',null,'opr-letter-form');
    const body=el('article',null,'opr-letter-page');
    const note=el('p',null,'opr-muted');note.setAttribute('role','status');
    function field(label, type, attrs, parent=form) {
      const wrap=el('label',label,'opr-label');
      const input=el('input',null,type==='checkbox'?null:'bcn-field');
      input.type=type;
      for (const [k,v] of Object.entries(attrs||{})) input[k]=v;
      wrap.append(input);parent.append(wrap);return input;
    }
    const employer=field('Legal employer name','text',{required:true,maxLength:100});
    const date=field('Pay effective date','date',{required:true});
    const signer=field('Signer name and title (optional)','text',{maxLength:100});
    const medical=field('Confirmed medical enrollment using the 2027 50/50 rate','checkbox');
    const medicalFields=el('fieldset',null,'opr-letter-fields');
    medicalFields.hidden=true;medicalFields.disabled=true;
    const plan=field('Confirmed plan and tier','text',{required:true,maxLength:120},medicalFields);
    const premium=field('Full monthly premium (employee + employer)','number',{required:true,min:.01,max:100000,step:.01},medicalFields);
    const months=field('Covered months in 2027','number',{required:true,min:1,max:12,step:1},medicalFields);
    form.append(medicalFields);
    const retirement=field('I have a verified annual employer 401(k) match amount','checkbox');
    const retirementFields=el('fieldset',null,'opr-letter-fields');
    retirementFields.hidden=true;retirementFields.disabled=true;
    const match=field('Employer match for the letter year (not the maximum)','number',{required:true,min:0,max:100000,step:.01},retirementFields);
    form.append(retirementFields);
    const actions=el('div',null,'opr-fields');
    const preview=el('button','Preview letter','bcn-btn bcn-btn--primary');preview.type='submit';
    const print=el('button','Print / Save PDF','bcn-btn');print.type='button';print.disabled=true;
    actions.append(preview,print);form.append(actions);
    shell.append(bar,form,note,body);
    document.body.append(shell);
    shell.addEventListener('close',()=>{if(dialog===shell)clear();});
    shell.showModal();
    const values=()=>({employer:employer.value,date:date.value,signer:signer.value,medical:medical.checked,plan:plan.value,premium:premium.value,months:months.value,retirement:retirement.checked,match:match.value});
    let shown=null;
    function reset() {
      medicalFields.hidden=medicalFields.disabled=!medical.checked;
      retirementFields.hidden=retirementFields.disabled=!retirement.checked;
      shown=null;print.disabled=true;body.replaceChildren();note.textContent='';
    }
    form.oninput=reset;form.onchange=reset;
    form.onsubmit=ev=>{
      ev.preventDefault();
      shown=model(p,values());
      if(!shown){note.textContent='Check the effective date and confirmed benefit fields.';return;}
      note.textContent='Preview only. Nothing is sent or changed in payroll.';
      draw(body,shown); print.disabled=false;
    };
    print.onclick=async()=>{
      if (!shown||print.disabled)return;
      print.disabled=true;
      const versionOfPreview=shown;
      try {
        const fresh=await recheck(p);
        if (dialog!==shell || shown!==versionOfPreview)return;
        if (!fresh){note.textContent='This decision or your access changed. Reopen the review before printing.';return;}
        const verified=model(fresh,values());
        if(!verified)return;
        draw(body,verified);
        document.body.classList.add('opr-letter-printing');
        try {window.print();} finally {document.body.classList.remove('opr-letter-printing');}
      } catch (_) {if(dialog===shell)note.textContent='Could not recheck access. Nothing was printed.';}
      finally {if(dialog===shell && shown===versionOfPreview)print.disabled=false;}
    };
  }
  window.SiloPayLetter={eligible,model,sameDecision,open,clear};
})();
