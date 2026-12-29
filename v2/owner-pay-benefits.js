(() => {
  'use strict';
  // The enrollment file is read here and stays in this browser. Only plan, tier,
  // status and cost leave it; the server refuses any other field.
  const MAX_BYTES=20*1024*1024;
  const HEADERS={
    first:['first name','employee first name'], last:['last name','employee last name'],
    employee:['employee id','employee number','employee #','ee id'],
    relationship:['relationship','relation'], job:['job title','position'],
    terminated:['termination date','term date'],
    kind:['enrollment type'], benefit:['benefit','benefit type','line of coverage'],
    plan:['plan','plan name'], tier:['coverage level','coverage tier','tier'],
    start:['effective date','coverage effective date'], end:['end date','coverage end date'],
    declined:['declined reason','waived reason','waive reason'],
    total:['plan monthly cost','total monthly cost'],
    employeeCost:['ee monthly cost','employee monthly cost'], employerCost:['er monthly cost','employer monthly cost'],
  };
  const REQUIRED=[['first','First Name'],['last','Last Name'],['relationship','Relationship'],['benefit','Benefit'],
    ['plan','Plan'],['start','Effective Date'],['employeeCost','EE Monthly Cost'],['employerCost','ER Monthly Cost']];

  function parseCsv(text) {
    const rows=[];let row=[],cell='',quoted=false;
    const s=String(text).replace(/^\ufeff/,'');
    for(let i=0;i<s.length;i++){
      const c=s[i];
      if(quoted){
        if(c!=='"')cell+=c;
        else if(s[i+1]==='"'){cell+='"';i++;}
        else quoted=false;
      } else if(c==='"' && cell==='')quoted=true;
      else if(c===','){row.push(cell);cell='';}
      else if(c==='\n' || c==='\r'){
        if(c==='\r' && s[i+1]==='\n')i++;
        row.push(cell);cell='';rows.push(row);row=[];
      } else cell+=c;
    }
    if(quoted)throw new Error('This file is cut off or damaged.');
    if(cell!=='' || row.length){row.push(cell);rows.push(row);}
    return rows.filter(r=>r.some(v=>v.trim()));
  }
  // Keep only the columns the match needs. Everything else in the file is dropped here.
  function readRows(text) {
    const [head,...body]=parseCsv(text);
    if(!head)throw new Error('This file is empty.');
    const names=head.map(h=>h.trim().toLowerCase().replace(/\s+/g,' '));
    const at={};
    for(const [key,aliases] of Object.entries(HEADERS))at[key]=names.findIndex(n=>aliases.includes(n));
    const missing=REQUIRED.filter(([key])=>at[key]<0).map(([,label])=>label);
    if(missing.length)throw new Error('Missing column: '+missing.join(', '));
    return body.map(r=>Object.fromEntries(Object.entries(at).map(([key,i])=>[key,i<0?'':String(r[i]??'').trim()])));
  }
  function cents(value) {
    const s=String(value ?? '').replace(/[$,\s]/g,'');
    if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(s))return null;
    return Math.round(Number(s)*100);
  }
  function day(value) {
    let m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value || '');
    if(m)return {y:+m[3],m:+m[1],d:+m[2]};
    m=/^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
    return m?{y:+m[1],m:+m[2],d:+m[3]}:null;
  }
  const nameKey=(...parts)=>parts.join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
    .replace(/['’.]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
  const self=r=>/^(employee|self|subscriber)$/i.test(r.relationship);

  function analyze(rows, people, year) {
    const mine=rows.filter(self);
    if(!mine.length)throw new Error('No employee rows in this file.');
    const enrolled=r=>cents(r.employerCost)!==null && day(r.start)?.y===year;
    if(!mine.some(enrolled))throw new Error('No '+year+' costs in this file.');
    // "Open" rows are next year's elections; "Current" rows are this year's.
    const open=r=>/^open/i.test(r.kind);
    const fromOpen=mine.some(r=>open(r) && enrolled(r));
    const inYear=r=>!r.kind || open(r)===fromOpen;
    // A benefit counts when the employer pays for it for anyone in the file.
    const paid=new Map(mine.filter(r=>enrolled(r) && cents(r.employerCost)>0).map(r=>[r.benefit.toLowerCase(),r.benefit]));

    const files=new Map();
    for(const r of mine){
      const key=r.employee?'id:'+r.employee:'name:'+nameKey(r.first,r.last);
      if(!files.has(key))files.set(key,{key,name:(r.first+' '+r.last).replace(/\s+/g,' ').trim(),job:r.job,rows:[],
        gone:!!day(r.terminated) && day(r.terminated).y<year});
      files.get(key).rows.push(r);
    }
    const uncosted=new Set();
    for(const f of files.values()){
      const byBenefit=new Map();
      for(const r of f.rows){
        const id=r.benefit.toLowerCase(), used=enrolled(r);
        if(!used && inYear(r) && r.plan && !r.declined && day(r.start)?.y===year && cents(r.employerCost)===null)uncosted.add(r.benefit);
        if(!paid.has(id))continue;
        if(!used && !(r.declined && inYear(r)))continue;
        if(!byBenefit.has(id))byBenefit.set(id,[]);
        byBenefit.get(id).push(r);
      }
      f.benefits=[];
      // No election, or a plan with no employer cost, is not a decline: it stays unknown and is named.
      f.missing=[...paid].filter(([id])=>!byBenefit.has(id)).map(([,name])=>name);
      for(const list of byBenefit.values()){
        const on=list.filter(enrolled);
        if(on.length>1){f.problem='Two '+on[0].benefit+' rows for '+year;break;}
        if(!on.length){f.benefits.push({benefit:list[0].benefit,status:'declined'});continue;}
        const r=on[0], ee=cents(r.employeeCost), er=cents(r.employerCost), total=cents(r.total);
        const start=day(r.start), end=day(r.end);
        const months=(end && end.y===year?end.m:end && end.y<year?0:12)-start.m+1;
        if(ee===null || !r.plan || months<1 || (total!==null && Math.abs(total-ee-er)>1)){f.problem=r.benefit+' cost is incomplete';break;}
        const line={benefit:r.benefit,status:'enrolled',plan:r.plan,months,employee_monthly:ee/100,employer_monthly:er/100};
        if(r.tier)line.tier=r.tier;
        f.benefits.push(line);
      }
      const order=b=>{const i=['medical','dental','vision'].indexOf(b.benefit.toLowerCase());return i<0?9:i;};
      f.benefits.sort((a,b)=>order(a)-order(b));
    }

    const live=[...files.values()].filter(f=>!f.gone);
    for(const f of live)if(!f.benefits.length && !f.problem)f.problem='No '+year+' election';
    const count=(list,key)=>list.reduce((m,x)=>m.set(key(x),(m.get(key(x))||0)+1),new Map());
    const fileNames=count(live,f=>nameKey(f.name)), reviewNames=count(people,p=>nameKey(p.name));
    const matched=[],taken=new Set(),left=[];
    for(const f of live){
      const k=nameKey(f.name);
      const p=fileNames.get(k)===1 && reviewNames.get(k)===1 ? people.find(x=>nameKey(x.name)===k) : null;
      if(p){matched.push({file:f,person:p});taken.add(p.id);} else left.push(f);
    }
    const free=people.filter(p=>!taken.has(p.id));
    const confirm=[],outside=[];
    for(const f of left){
      const words=nameKey(f.name).split(' ');
      // Same initial and a shared surname word: Kate/Katherine, Smith/Jones-Smith.
      const likely=free.filter(p=>{
        const w=nameKey(p.name).split(' ');
        return w[0]?.[0]===words[0]?.[0] && w.slice(1).some(x=>x.length>1 && words.slice(1).includes(x));
      });
      if(likely.length)confirm.push({file:f,options:likely,suggested:likely.length===1 && fileNames.get(nameKey(f.name))===1?likely[0].id:''});
      else outside.push(f);
    }
    return {year,covered:[...paid.values()],matched,confirm,outside,free,uncosted:[...uncosted].sort(),
      ended:[...files.values()].filter(f=>f.gone).length};
  }
  function payload(result, picks) {
    const chosen=[...result.matched.map(m=>[m.person.id,m.file]),
      ...result.confirm.map((c,i)=>[picks[i],c.file]).filter(([id])=>id)];
    if(new Set(chosen.map(([id])=>id)).size!==chosen.length)return null;
    return chosen.filter(([,f])=>!f.problem && f.benefits.length).map(([person,f])=>({person,benefits:f.benefits}));
  }

  // Yearly employer cost of the saved benefits, in cents. Null means nothing is on file.
  function employerLines(p) {
    if(!Array.isArray(p?.benefits) || !p.benefits.length)return null;
    return p.benefits.map(b=>({benefit:b.benefit,status:b.status,plan:b.plan,tier:b.tier,
      cents:b.status==='enrolled'?Math.round(Number(b.employer_monthly)*100)*Number(b.months):0}));
  }

  function el(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;}
  function table(head, rows) {
    const t=el('table',null,'bcn-table opr-import-table');
    if(head){const h=el('thead'),r=el('tr');head.forEach(x=>{const c=el('th',x,'bcn-th-left');c.scope='col';r.append(c);});h.append(r);t.append(h);}
    const b=el('tbody');
    rows.forEach(cells=>{const r=el('tr');cells.forEach(c=>{const d=el('td');d.append(c??'');r.append(d);});b.append(r);});
    t.append(b);return t;
  }
  function openImport({people,year,save}) {
    const dialog=el('dialog',null,'opr-benefits-dialog opr-import-dialog');
    const title=el('h3','Import benefits');title.id='opr-import-title';
    dialog.setAttribute('aria-labelledby',title.id);
    const status=el('p',null,'opr-import-status');status.setAttribute('role','status');
    const body=el('div'),actions=el('div',null,'opr-benefits-actions');
    const cancel=el('button','Cancel','bcn-btn');cancel.type='button';cancel.onclick=()=>dialog.close();
    dialog.append(title,status,body,actions);
    let saving=false;
    dialog.addEventListener('cancel',e=>{if(saving)e.preventDefault();});
    dialog.addEventListener('close',()=>{body.replaceChildren();dialog.remove();});
    function choose() {
      const yearBox=el('select',null,'bcn-field'),label=el('label','Plan year','opr-label');
      [year-1,year,year+1].forEach(y=>{const o=el('option',String(y));o.value=y;yearBox.append(o);});
      yearBox.value=String(year);label.append(yearBox);
      const drop=el('div',null,'opr-import-drop'),input=el('input');
      input.type='file';input.accept='.csv,text/csv';input.hidden=true;input.id='opr-import-file';
      const pick=el('button','Choose file','bcn-btn bcn-btn--primary');pick.type='button';pick.onclick=()=>input.click();
      async function take(file){
        if(!file)return;
        status.textContent='Reading the file…';pick.disabled=true;
        try {
          if(file.size>MAX_BYTES)throw new Error('This file is too large.');
          const result=analyze(readRows(await file.text()),people,Number(yearBox.value));
          if(dialog.isConnected)preview(result);
        } catch(e){status.textContent=e.message || 'This file could not be read.';input.value='';}
        finally {pick.disabled=false;}
      }
      input.onchange=()=>take(input.files[0]);
      drop.ondragover=e=>e.preventDefault();
      drop.ondrop=e=>{e.preventDefault();take(e.dataTransfer?.files?.[0]);};
      drop.append(el('strong','Enrollment CSV'),pick,input,el('span','Only plan, tier and cost are saved.','opr-muted'));
      body.replaceChildren(label,drop);actions.replaceChildren(cancel);
    }
    function preview(result) {
      status.textContent='';
      const picks=result.confirm.map(c=>c.suggested),pills=el('div',null,'opr-import-counts'),out=[pills];
      const section=(name,node)=>out.push(el('h4',name),node);
      const problems=[...result.matched.map(m=>m.file),...result.confirm.map(c=>c.file)].filter(f=>f.problem);
      const go=el('button','','bcn-btn bcn-btn--primary');go.type='button';
      const missing=el('div');
      const update=()=>{
        const chosen=picks.filter(Boolean),rows=payload(result,picks);
        const gone=result.free.filter(p=>!chosen.includes(p.id));
        pills.replaceChildren(el('span',result.matched.length+' matched','bcn-pill bcn-pill--pos'),
          el('span',result.confirm.length+' to confirm','bcn-pill bcn-pill--accent'),
          el('span',result.outside.length+' not in this review','bcn-pill'),
          el('span',gone.length+' not in the file','bcn-pill'));
        missing.replaceChildren(gone.length?table(null,gone.map(p=>[p.name,p.basis==='hourly'?'Hourly':'Salary'])):el('p','None','opr-muted'));
        go.disabled=!rows?.length;
        go.textContent=rows?'Save '+rows.length+(rows.length===1?' person':' people'):'Two names point to one person';
      };
      if(result.confirm.length)section('Confirm the name',table(['In the file','In the review'],result.confirm.map((c,i)=>{
        const s=el('select',null,'bcn-field');s.setAttribute('aria-label','Match for '+c.file.name);
        for(const [v,t] of [['','Not this person'],...c.options.map(p=>[p.id,p.name])]){const o=el('option',t);o.value=v;s.append(o);}
        s.value=picks[i];s.onchange=()=>{picks[i]=s.value;update();};
        return [c.file.name,s];
      })));
      if(problems.length)section('Will not be saved',table(null,problems.map(f=>[f.name,f.problem])));
      const partial=[...result.matched.map(m=>m.file),...result.confirm.map(c=>c.file)].filter(f=>!f.problem && f.missing.length);
      if(partial.length)section('No cost on file',table(null,partial.map(f=>[f.name,f.missing.join(', ')])));
      if(result.outside.length)section('Not in this review',table(null,result.outside.map(f=>[f.name,f.job||'—'])));
      section('Not in the file',missing);
      if(result.uncosted.length)section('No employer cost in the file',el('p',result.uncosted.join(', ')));
      update();
      go.onclick=async()=>{
        const rows=payload(result,picks);
        if(!rows?.length || saving)return;
        saving=true;go.disabled=cancel.disabled=true;status.textContent='Saving…';
        let error;
        try {error=await save(result.year,rows,result.covered);}
        catch (_) {error='Benefits were not saved. Try again.';}
        finally {saving=false;cancel.disabled=false;}
        if(!error){dialog.close();return;}
        status.textContent=error;update();
      };
      body.replaceChildren(...out);actions.replaceChildren(cancel,go);
    }
    choose();document.body.append(dialog);dialog.showModal();
    return dialog;
  }
  window.SiloPayBenefits={parseCsv,readRows,analyze,payload,employerLines,openImport,
    close:()=>document.querySelectorAll('.opr-import-dialog').forEach(d=>{if(d.open)d.close();else d.remove();})};
})();
