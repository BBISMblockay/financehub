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
  let db, review, personIndex = 0, summary = true, letterTab = false, letterDraft = null, life = 0, busy = false;
  let letterBranding=null;
  let payBasisFilter = '', departmentFilter = '', employerFilter = '', locationFilter = '', benefitFilter = '', activeCompanyId = '', viewerProfileId = '';

  function wipe(message) {
    life++;
    review = null;
    letterBranding=null;
    busy = false;
    summary = true;
    letterTab = false;
    letterDraft = null;
    personIndex = 0;
    payBasisFilter = departmentFilter = employerFilter = locationFilter = benefitFilter = activeCompanyId = viewerProfileId = '';
    id('review').hidden = true;
    id('content').closest('.opr-frame')?.classList.remove('opr-frame--person');
    id('step-up').hidden = true;
    id('content').replaceChildren();
    window.SiloPayLetter?.clear();
    window.SiloPerformancePdf?.close();
    window.SiloPayBenefits?.close();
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
  function rate(p, v) { return money(p, v)+(num(v) && p.basis === 'hourly' ? '/hr' : ''); }
  // What the employer pays on top of base for one person, in cents a year.
  // Null until an enrollment file covers them: unknown is never shown as $0.
  // The 401(k) line is the most the plan can match on this pay, not a promise.
  function totalComp(p, base, from=review) {
    const lines=window.SiloPayBenefits?.employerLines(p), year=from?.benefits_import?.plan_year;
    if(!lines || !year || !num(base))return null;
    const status=window.SiloPayLetter?.benefitsEditorState(p)?.retirement;
    const excluded=['no','ineligible'].includes(status), match=excluded?null
      :window.SiloPayLetter?.retirementEstimate({benefitYear:year,basis:p.basis,amount:base},from?.letter);
    const baseCents=Math.round(base*100)*(p.basis==='hourly'?2080:1);
    const benefits=lines.reduce((s,l)=>s+l.cents,0)+(match?.maxCents||0);
    const known=new Set(lines.map(l=>l.benefit.toLowerCase()));
    const missing=coveredBenefits(from).filter(name=>!known.has(name.toLowerCase()));
    // A blank maximum is a term nobody has stated. Only a stated 0% is zero.
    if(!excluded && !match)missing.push(MATCH);
    return {lines,missing,match:match?.maxCents??null,base:baseCents,benefits,total:baseCents+benefits};
  }
  // Every benefit the file has a cost for. One a person has no row for is
  // unknown for them, not declined and not $0, so their total is partial.
  function coveredBenefits(from) {
    const names=new Map([['medical','Medical']]);
    for(const name of from?.benefits_import?.covered||[])if(!names.has(name.toLowerCase()))names.set(name.toLowerCase(),name);
    return [...names.values()];
  }
  function amountCell(all, cents) {
    const cell=node('td',all?dollars(cents/100):'—','bcn-num opr-roster-money');
    if(all?.missing.length){
      const mark=node('span','Partial','opr-muted opr-partial');mark.title=all.missing.join(', ')+' not on file';cell.append(mark);
    }
    return cell;
  }
  const MATCH='401(k) match';
  const decidedBase=p=>num(p.decision?.new_base)?p.decision.new_base:p.base;
  function medicalKey(p) {
    const status=p.benefits?.find(b=>/^medical$/i.test(b.benefit))?.status;
    return status==='enrolled' || status==='declined'?status:'missing';
  }
  function nativeAvatarUrl(value, base) {
    try {
      const a = new URL(value), origin = new URL(base).origin;
      if (a.protocol !== 'https:' || a.origin !== origin || a.username || a.password || a.hash ||
          (a.search && !/^\?(?:v|t)=[0-9]+$/.test(a.search)) ||
          !/^\/storage\/v1\/object\/public\/avatars\/[a-f0-9-]{36}\/avatar\.(?:jpg|jpeg|png|webp)$/i.test(a.pathname)) return null;
      return a.href;
    } catch (_) { return null; }
  }
  function avatar(p) {
    const el = node('span',p.name.trim().split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase(),'bcn-avatar bcn-avatar--sm');
    el.setAttribute('aria-hidden','true');
    try {
      const url = nativeAvatarUrl(p.avatar_url, cfg.SUPABASE_URL);
      if (!url) return el;
      const image = node('img');
      image.alt = ''; image.referrerPolicy = 'no-referrer';
      // Keep initials until the detached image loads. Lazy loading a detached
      // node can wait forever, so start the native avatar request explicitly.
      image.onload = () => el.replaceChildren(image);
      image.onerror = () => image.remove();
      image.src = url;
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
  function recommendationFor(p) {
    // Display-only recommendation. Reuse saved workbook choices; do not
    // substitute survey percentiles for pay, stack raises, or save a decision.
    const verification = p.verify_active && p.decision?.confirmed_active!==true;
    if (!num(p.base) || p.base<=0) return {value:'Not set',detail:'Current base pay needs verification.'};
    const eligible = n => num(n) && n>0 && n>=p.base;
    const offer = (amount, reason) => ({
      value:dollars(amount,p.basis==='hourly'||!Number.isInteger(amount)?2:0)+(p.basis==='hourly'?'/hr':''),
      detail:(verification?'If active · ':'')+reason
    });
    const baseline=eligible(p.cpi_base)?p.cpi_base:p.base;
    const beatsBaseline=amount=>eligible(amount) && amount>baseline;
    if(beatsBaseline(p.existing_base))return offer(p.existing_base,'Workbook proposal · not approved');
    const broad=marketPresentation(p).broadRetail;
    const validTarget=!broad && num(p.target) && p.target>0;
    if(validTarget && num(p.market_low) && p.market_low>0 && p.base<p.market_low &&
       beatsBaseline(p.floor_base) && p.floor_base<=Math.min(p.market_low,p.target))
      return offer(p.floor_base,'Phase 1 · staged move toward market floor');
    if(validTarget && num(p.market_low) && p.market_low>0 && p.base>=p.market_low &&
       beatsBaseline(p.option_base) && p.option_base<=p.target)
      return offer(p.option_base,'Phase 2 · workbook market adjustment');
    if(baseline>p.base){
      if(broad)return offer(baseline,'CPI only · no role-specific market target');
      if(validTarget && p.base>=p.target)return offer(baseline,'CPI only · no market catch-up needed');
      if(validTarget)return offer(baseline,'CPI only · no larger supported market adjustment');
      return offer(baseline,'CPI only · no market target on file');
    }
    return offer(p.base,'Keep base · no supported adjustment on file');
  }
  function show() {
    if (!review) return;
    const canEditLetter = Boolean(review.can_export && review.can_decide && review.people.length && window.SiloPayLetterTab);
    if (!canEditLetter) letterTab = false;
    for (const [name,on] of [['show-summary',summary && !letterTab],['show-person',!summary && !letterTab],['show-letter',letterTab]]) {
      id(name).setAttribute('aria-pressed',String(on));
      id(name).classList.toggle('bcn-tab--active',on);
    }
    id('show-letter').hidden = !canEditLetter;
    id('export').hidden = !review.can_export;
    id('import-benefits').hidden = !(review.can_export && review.can_decide && window.SiloPayBenefits);
    id('show-person').disabled = !review.people.length;
    id('content').closest('.opr-frame')?.classList.toggle('opr-frame--person',(letterTab || !summary) && review.people.length>0);
    const content = id('content');
    content.replaceChildren();
    if (letterTab) drawLetterTab(content);
    else if (summary || !review.people.length) drawSummary(content);
    else drawPerson(content);
  }
  const UNKNOWN_DEPARTMENT = 'missing:';
  function rosterDepartment(p) {
    const explicit = String(p.job_function || '').trim();
    if (explicit) return explicit;
    const line = String(p.support || '').match(/^Job function:[ \t]*(\S[^\r\n]*)/mi);
    return line ? line[1].trim() : '';
  }
  function departmentKey(p) {
    const name = rosterDepartment(p);
    return name ? 'department:'+name : UNKNOWN_DEPARTMENT;
  }
  function rosterEmployer(p) {
    const stated = String(p.legal_employer || '').trim();
    if (stated) return stated;
    const line = String(p.support || '').match(/^Legal employer:[ \t]*(\S[^\r\n]*)/mi);
    return line ? line[1].trim() : '';
  }
  function employerKey(p) {
    const employer=rosterEmployer(p);
    return employer ? 'employer:'+employer : 'missing:';
  }
  function rosterLocation(p) {
    return String(p.location ?? '').trim();
  }
  function locationKey(p) {
    const location=rosterLocation(p);
    return location ? 'location:'+location : 'missing:';
  }
  function inReviewList(p) {
    return (!payBasisFilter || p.basis === payBasisFilter) &&
      (!departmentFilter || departmentKey(p) === departmentFilter) &&
      (!employerFilter || employerKey(p) === employerFilter) &&
      (!locationFilter || locationKey(p) === locationFilter) &&
      (!benefitFilter || medicalKey(p) === benefitFilter);
  }
  function nextPerson(offset, undecidedOnly) {
    for (let j = personIndex + offset; j >= 0 && j < review.people.length; j += offset) {
      const p = review.people[j];
      if (inReviewList(p) && (!undecidedOnly || !p.decision)) return j;
    }
    return -1;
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
    const planYear=review.benefits_import?.plan_year;
    const partial=planYear?ps.filter(p=>totalComp(p,decidedBase(p))?.missing.length).length:0;
    if(planYear)stat(strip,'Employer benefits '+planYear+' · with maximum 401(k)'+(partial?' · '+partial+' partial':''),
      dollars(ps.reduce((s,p)=>s+(totalComp(p,decidedBase(p))?.benefits||0),0)/100));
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
    filter.value=payBasisFilter;
    const dept=node('select',null,'bcn-field');
    dept.setAttribute('aria-label','Filter by job function');
    const departments=[...new Set(ps.map(rosterDepartment).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
    const options=[['','All functions'], ...departments.map(n=>['department:'+n,n])];
    if (ps.some(p=>!rosterDepartment(p))) options.push([UNKNOWN_DEPARTMENT,'Function not mapped']);
    for (const [value,label] of options) {
      const o=node('option',label);o.value=value;dept.append(o);
    }
    dept.value=departmentFilter;
    dept.hidden=!departments.length;
    const employer=node('select',null,'bcn-field');
    employer.setAttribute('aria-label','Filter by legal employer');
    const employers=[...new Set(ps.map(rosterEmployer).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
    const employerOptions=[['','All employers'], ...employers.map(n=>['employer:'+n,n])];
    if(ps.some(p=>!rosterEmployer(p)))employerOptions.push(['missing:','Employer not on file']);
    for(const [value,label] of employerOptions){
      const o=node('option',label);o.value=value;employer.append(o);
    }
    employer.value=employerFilter;
    employer.hidden=!employers.length;
    const location=node('select',null,'bcn-field');
    location.setAttribute('aria-label','Filter by location');
    const locations=[...new Set(ps.map(rosterLocation).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
    const locationOptions=[['','All locations'], ...locations.map(n=>['location:'+n,n])];
    if(ps.some(p=>!rosterLocation(p)))locationOptions.push(['missing:','Location not on file']);
    for(const [value,label] of locationOptions){
      const o=node('option',label);o.value=value;location.append(o);
    }
    location.value=locationFilter;
    const cover=node('select',null,'bcn-field');
    cover.setAttribute('aria-label','Filter by medical coverage');
    [['','All benefits'],['enrolled','Medical enrolled'],['declined','No medical'],['missing','Not on file']].forEach(([value,label])=>{
      const o=node('option',label);o.value=value;cover.append(o);
    });
    cover.value=benefitFilter;cover.hidden=!planYear;
    const next=node('button','Review next undecided','bcn-btn bcn-btn--primary'); next.type='button';
    next.onclick=()=>{
      const first=ps.findIndex(p=>inReviewList(p)&&!p.decision);
      if(first>=0){personIndex=first;summary=false;show();}
    };
    const fields=node('div',null,'opr-fields opr-summary-fields');fields.append(filter,dept,employer,location,cover,next);card.append(fields);
    const table=node('table',null,'bcn-table opr-roster'), thead=node('thead'), head=node('tr'), tbody=node('tbody');
    [['Employee','left'],['Job title','left'],['Location','left'],['Current','money'],['Proposed','money'],['Benefits / yr','money'],['Total comp / yr','money'],['Status','left']].forEach(([label,kind])=>{
      const h=node('th',label,kind==='left'?'bcn-th-left':null);h.scope='col';head.append(h);
    });
    thead.append(head);table.append(thead,tbody);
    const fill=()=>{
      tbody.replaceChildren();
      ps.forEach((p,i)=>{
        if(!inReviewList(p))return;
        const row=node('tr'), who=node('td'), b=node('button',null,'bcn-btn bcn-btn--ghost opr-name');
        b.type='button';b.append(titleWithAvatar(p));b.onclick=()=>{if(!busy){personIndex=i;summary=false;show();}};
        who.append(b);
        const position=node('td',null,'opr-roster-title');
        const title=node('span',p.position || '—');
        if (p.position) title.title = p.position;
        position.append(title);
        const place=rosterLocation(p);
        const locationCell=node('td',place || '—');
        if(place)locationCell.title=place;
        const all=totalComp(p,decidedBase(p));
        const status=node('td');
        status.append(node('span',p.decision?labels[p.decision.choice]:'Not decided',
          'bcn-pill'+(p.decision?.choice==='defer'?' bcn-pill--accent':p.decision?' bcn-pill--pos':'')));
        row.append(who,position,locationCell,node('td',rate(p,p.base),'bcn-num opr-roster-money'),
          node('td',rate(p,p.decision?.new_base),'bcn-num opr-roster-money'),
          amountCell(all,all?.benefits),amountCell(all,all?.total),status);
        tbody.append(row);
      });
    };
    const updateList=()=>{
      payBasisFilter=filter.value;departmentFilter=dept.value;employerFilter=employer.value;locationFilter=location.value;benefitFilter=cover.value;
      next.disabled=!ps.some(p=>inReviewList(p)&&!p.decision);
      id('show-person').disabled=!ps.some(inReviewList);
      fill();
      if (!tbody.children.length) {
        const row=node('tr'), empty=node('td','No people match these filters.');
        empty.colSpan=head.children.length;row.append(empty);tbody.append(row);
      }
    };
    filter.onchange=dept.onchange=employer.onchange=location.onchange=cover.onchange=updateList;updateList();
    const wrap=node('div',null,'bcn-matrix-scroll opr-table-wrap');wrap.append(table);card.append(wrap);out.append(card);
  }
  // Imports preserve original supporting text. Parse only known line labels;
  // keep continuation lines and unexpected details as text, not markup.
  function supportDetails(p) {
    const fields = new Map(), market = new Map([[25,'—'],[50,'—'],[75,'—'],[90,'—']]);
    const keys = new Map([
      ['review band',''], ['match basis','Match basis'], ['paycom location','Paycom location'],
      ['workbook notes','Job notes'], ['job notes','Job notes'], ['market geography','Market geography'],
      ['market occupation','Market research job title'], ['market research job title','Market research job title'], ['125% of p50','125% of P50'],
      ['phase 1 increase','Phase 1 increase'], ['optional phase 2 increase','Optional Phase 2 increase'],
      ['cpi rate','CPI rate'], ['source','Source'], ['department','Department'], ['job function','Job function'], ['legal employer','Legal employer']
    ]);
    const extra = [];
    let continued;
    for (const line of String(p.support || '').split(/\r?\n/)) {
      const parts = line.match(/^([^:\n]+):\s*(.*)$/);
      if (parts) {
        const key = parts[1].trim().toLowerCase(), val = parts[2].trim();
        const pct = key.match(/^market p(\d{1,3})$/);
        if (pct && Number(pct[1]) <= 100) {
          if (val) market.set(Number(pct[1]),val.replace(/\s*\/(?:yr|hr)$/i,''));
          continued = undefined;
          continue;
        }
        if (key === 'letter effective date' || key.startsWith('letter ')) { continued=undefined; continue; }
        if (keys.has(key)) {
          continued = keys.get(key);
          if (continued) fields.set(continued,[fields.get(continued),val].filter(Boolean).join('\n'));
          continue;
        }
      }
      if (continued === 'Job notes') {
        fields.set('Job notes',[fields.get('Job notes'),line.trim()].filter(Boolean).join('\n'));
      } else if (line.trim()) extra.push(line.trim());
    }
    const exact = n => dollars(n,p.basis === 'hourly' || !Number.isInteger(n) ? 2 : 0);
    if (num(p.market_low)) market.set(25,exact(p.market_low));
    if (num(p.market_mid)) market.set(50,exact(p.market_mid));
    if (num(p.target)) fields.set('Policy target',exact(p.target));
    return { fields, market: [...market.entries()].sort((a,b)=>a[0]-b[0]), extra };
  }
  function marketPresentation(p, {fields}=supportDetails(p)) {
    const occupation=fields.get('Market research job title')||'';
    const basis=fields.get('Match basis')||'';
    const broadRetail=/\bstore manager\b/i.test(p.position||'') && /\bBLS 41-1011\b/i.test(occupation);
    if(!broadRetail)return {broadRetail:false};
    // Existing evidence distinguishes actual Store Manager postings, a regional
    // hourly posting that was annualized, and assistant-only cross-checks.
    // Only an explicitly labeled primary comparator can populate the tile.
    const direct=basis.match(/^Posted (?:specialty |apparel )?base range:\s*(\$[\d,]+(?:\.\d{2})?)\s*[-–]\s*(\$[\d,]+(?:\.\d{2})?)\/(year|hr)\s*\(([^)]{1,100})\)/i);
    const regional=basis.match(/^Regional apparel posting:[^(]*\(\s*(\$[\d,]+)\s*[-–]\s*(\$[\d,]+)\s+annualized at 2,080\b/i);
    const matchesBasis=direct && ((p.basis==='salary' && direct[3]==='year') || (p.basis==='hourly' && direct[3]==='hr'));
    if(matchesBasis)return {broadRetail:true,peerRange:direct[1]+'–'+direct[2],peerDetail:direct[4]+' · per '+(direct[3]==='year'?'year':'hour')};
    if(regional && p.basis==='salary')return {broadRetail:true,peerRange:regional[1]+'–'+regional[2],peerDetail:'Regional posting · annualized at 2,080 hours'};
    return {broadRetail:true,peerRange:'Not established',
      peerDetail:/assistant store manager/i.test(basis)?'Assistant-level posting only':'See benchmark match for available evidence'};
  }
  function drawSupport(p, support) {
    const details = supportDetails(p), { fields, market, extra } = details;
    const {broadRetail,peerRange,peerDetail}=marketPresentation(p,details);
    support.append(node('h3','Supporting details'));
    const band = node('section',null,'opr-support-section opr-support-market');
    const marketHeading = node('h4',broadRetail?'Broad retail survey percentiles (BLS)':'Market range');
    marketHeading.append(node('span',p.basis === 'hourly' ? ' · per hour' : ' · per year','opr-muted'));
    const table = node('table',null,'bcn-table opr-market-table');
    table.setAttribute('aria-label',broadRetail?'Broad retail survey pay percentiles':'Market pay percentiles');
    const thead = node('thead'), tbody = node('tbody'), headers = node('tr'), values = node('tr');
    for (const [pct, value] of market) {
      const h = node('th','P'+pct);
      h.scope = 'col';
      headers.append(h);
      values.append(node('td',value,'bcn-num'));
    }
    thead.append(headers);tbody.append(values);table.append(thead,tbody);
    const scroll = node('div',null,'opr-market-scroll');
    scroll.append(table);
    band.append(marketHeading,scroll);
    if(broadRetail)band.append(node('p','Local retail supervisors across store types. Not a specialty store-manager median or pay target.','opr-market-reference'));
    if(broadRetail && review?.benefits_import)band.append(node('p','Comparable hiring range: '+peerRange+' · '+peerDetail,'opr-market-reference'));
    if(fields.get('125% of P50'))band.append(node('p',(broadRetail?'25% above broad survey P50: ':'25% above median: ')+fields.get('125% of P50')+' (reference only)','opr-market-reference'));
    support.append(band);
    function facts(title, names, explanations={}, variant='') {
      const filled = names.filter(name => fields.get(name));
      if (!filled.length) return;
      const section = node('section',null,'opr-support-section '+variant), list = node('dl',null,'opr-support-facts');
      section.append(node('h4',title),list);
      for (const name of filled) {
        const value=node('dd',fields.get(name));
        if(explanations[name]?.detail)value.append(node('span',explanations[name].detail,'opr-pay-explanation'));
        const pair=node('div',null,'opr-support-fact');
        pair.append(node('dt',explanations[name]?.label || name),value);
        list.append(pair);
      }
      support.append(section);
    }
    facts('Benchmark match',['Market research job title','Match basis','Paycom location','Market geography'],{},'opr-support-match');
    const notes = fields.get('Job notes');
    const more = [...(notes ? [notes] : []),...extra];
    if (more.length) {
      const section = node('section',null,'opr-support-section opr-support-job');
      section.append(node('h4','Job notes'),node('p',more.join('\n\n'),'opr-note'));
      support.append(section);
    }
    const targetAnchor=broadRetail?'Separate from the broad retail survey.':p.target===p.market_low && num(p.market_low) ? 'P25 for this role.'
      : p.target===p.market_mid && num(p.market_mid) ? 'P50 (market median) for this role.'
      : 'Based on the market benchmark for this role.';
    facts('Pay planning context',['Policy target','CPI rate','Phase 1 increase','Optional Phase 2 increase'],{
      'Policy target':{detail:targetAnchor+' It’s a comparison point, not the approved pay rate.'},
      'CPI rate':{label:'CPI-only scenario',detail:'A cost-of-living option applied to current base pay. It is not added on top of either market step.'},
      'Phase 1 increase':{detail:'Proposed increase from current pay toward the P25 market floor for roles below it, subject to the workbook’s cap.'},
      'Optional Phase 2 increase':{detail:'A separate option for screened employees already at or above P25 but still more than 5% below their policy target. It is not added to Phase 1.'},
    },'opr-support-planning');
    if (fields.get('Source')) support.append(node('p','Source: '+fields.get('Source'),'opr-support-source opr-muted'));
  }
  const reviewIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  function reviewNameKey(name) {
    return String(name ?? '').trim().replace(/\s+/g,' ').toLowerCase();
  }
  async function performanceReviewStatus(client, company, profile, name) {
    const key=reviewNameKey(name);
    if (!reviewIdPattern.test(company) || !reviewIdPattern.test(profile) || !key) return {state:'unavailable'};
    // Require the same full-directory role as Team Reviews so hidden
    // duplicates cannot cause an unsafe match. Reads still use existing RLS.
    const role=await client.from('profiles').select('role').eq('id',profile).maybeSingle();
    if (role.error || !['owner','executive'].includes(String(role.data?.role||'').toLowerCase())) return {state:'unavailable'};
    const escaped=key.split(' ').map(part=>part.replace(/[\\%_]/g,'\\$&')).join('%');
    const employees=await client.from('employees').select('id,name').eq('company_entity_id',company).ilike('name','%'+escaped+'%').limit(100);
    if (employees.error || !Array.isArray(employees.data) || employees.data.length>=100) return {state:'unavailable'};
    // The query finds candidates only. Accept exactly one normalized name,
    // never a nickname, partial match, or a duplicate.
    const matches=employees.data.filter(row=>reviewNameKey(row.name)===key);
    if (!matches.length) return {state:'unmatched'};
    if (matches.length!==1 || !reviewIdPattern.test(matches[0].id)) return {state:'ambiguous'};
    const base=()=>client.from('reviews').select('id,status').eq('company_entity_id',company).eq('employee_id',matches[0].id);
    const [finished,pending]=await Promise.all([
      base().eq('status','finished').order('employee_signed_at',{ascending:false,nullsFirst:false})
        .order('updated_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle(),
      base().in('status',['draft','sent']).order('created_at',{ascending:false})
        .order('updated_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle(),
    ]);
    if(finished.error || pending.error) return {state:'unavailable'};
    const completed=finished.data?.status==='finished' && reviewIdPattern.test(finished.data.id) ? finished.data : null;
    const outstanding=['draft','sent'].includes(pending.data?.status) && reviewIdPattern.test(pending.data.id) ? pending.data : null;
    return {state:completed||outstanding?'found':'missing',completed,outstanding};
  }
  async function appendLastReview(p, support) {
    const ticket=life, company=activeCompanyId;
    let result;
    try {result=await performanceReviewStatus(db,company,viewerProfileId,p.name);}
    catch (_) {result={state:'unavailable'};}
    if (ticket!==life || company!==activeCompanyId || !support.isConnected) return;
    const section=node('section',null,'opr-performance-shortcut');
    function openPdf(review, label) {
      const link=node('button',label,'bcn-btn');
      link.type='button';
      link.onclick=()=>{
        if(ticket===life && company===activeCompanyId && support.isConnected)
          window.SiloPerformancePdf?.open(db,company,review.id,link,review.status);
      };
      section.append(link);
    }
    if(result.outstanding?.status==='draft') openPdf(result.outstanding,'Open draft performance review PDF');
    if(result.outstanding) section.append(node('span',result.outstanding.status==='sent'?'Not completed · Sent to employee':'Not completed · Draft','opr-muted'));
    if(result.completed) openPdf(result.completed,'Open latest completed review PDF');
    if(result.state!=='found') {
      const labels={
        missing:'Not completed · No review on file',
        unmatched:'Review not linked · No matching name',
        ambiguous:'Review not linked · Name match needs confirmation',
        unavailable:'Performance review unavailable for this session',
      };
      const notLinked=result.state==='unmatched' || result.state==='ambiguous';
      section.append(node('span',labels[result.state],notLinked?'bcn-kpi-delta--neg':'opr-muted'));
    }
    support.append(section);
  }
  function field(form,label,input) {const l=node('label',label,'opr-label');l.append(input);form.append(l);}
  function letterSection(p) {
    const letters=window.SiloPayLetter;
    if (!letters?.eligible(review,p)) return null;
    const session=life;
    return letters.mount(p,async original=>{
      const { data, error }=await db.rpc('owner_pay_review_open',{p_cycle:cycle});
      if (session!==life) return null;
      if (error?.code==='42501') {wipe('This review is no longer available for your session.');return null;}
      if (error || !Array.isArray(data?.people))return null;
      if (!sameLetterContext(review,data)) return null;
      const fresh=data.people.find(row=>row.id===original.id);
      return letters.eligible(data,fresh) && letters.sameDecision(original,fresh) ? fresh : null;
    },letterBranding,{letter:review.letter,linesOf:benefitLines});
  }
  // A letter is built from the saved wording and the last import. Another reviewer's
  // save or import since the page opened means it has to be built again.
  function sameLetterContext(a, b) {
    return (a.letter?.version||0)===(b.letter?.version||0) && (a.benefits_import?.id||0)===(b.benefits_import?.id||0);
  }
  // Costs count for the letter only when they are for its own year and none is missing.
  function benefitLines(p) {
    const year=review?.benefits_import?.plan_year;
    if(!year || !window.SiloPayLetter?.letterFacts(p).date.startsWith(year+'-'))return null;
    const all=totalComp(p,p.base);
    return all && all.missing.every(name=>name===MATCH) ? all.lines : null;
  }
  function drawLetterTab(out) {
    const session=life;
    const year=Number(review.people.map(p=>window.SiloPayLetter.letterFacts(p).date.slice(0,4)).find(Boolean)) || review.benefits_import?.plan_year;
    out.append(window.SiloPayLetterTab.mount({letter:review.letter,draft:letterDraft,year,people:review.people,
      person:review.people[personIndex]?.id,linesOf:benefitLines,branding:letterBranding,changed:draft=>{letterDraft=draft;},
      save:async(content,version)=>{
        if(busy || session!==life)return 'Wait for the current save to finish.';
        busy=true;
        try {
          const {data,error}=await db.rpc('owner_pay_review_save_letter',{p_cycle:cycle,p_expected:version,p_letter:content});
          if(session!==life)return;
          if(error?.code==='42501'){wipe('This review is no longer available for your session.');return;}
          if(error?.code==='40001')return 'Someone else saved this letter. Copy your changes and reload.';
          if(error || !(data?.version>0))return 'Letter not saved. Try again.';
          review.letter=data;letterDraft=null;
          show();text('notice','Letter saved.');
        } finally {if(session===life)busy=false;}
      }}));
  }
  function reviewLetterNotice(p, savedIndex) {
    if (!window.SiloPayLetter?.eligible(review,p)) {text('notice','Decision saved.');return;}
    const n=id('notice');
    n.textContent='Decision saved. Compensation letter built. ';
    const go=node('button','Review letter','bcn-btn bcn-btn--ghost');
    go.type='button';
    go.onclick=()=>{
      if(busy || !review)return;
      personIndex=savedIndex;summary=letterTab=false;show();
      n.replaceChildren();
      id('content').querySelector('.opr-letter-panel')?.scrollIntoView({block:'start'});
    };
    n.append(go);
  }
  function personNavigation() {
    const nav=node('nav',null,'opr-person-nav');
    nav.setAttribute('aria-label','Person navigation');
    for(const [label,delta] of [['Previous',-1],['Next',1]]){
      const target=nextPerson(delta,false);
      const button=node('button',label,'bcn-btn');
      button.type='button';button.disabled=target<0;
      button.onclick=()=>{
        if(busy || target<0)return;
        personIndex=target;show();
        const header=id('content').querySelector('.opr-person-head h2');
        header?.focus({preventScroll:true});
        header?.scrollIntoView({block:'nearest'});
      };
      nav.append(button);
    }
    return nav;
  }
  function marketTiles(strip, p) {
    const comparison=marketPresentation(p);
    if(comparison.broadRetail){
      const peer=node('div',null,'bcn-kpi opr-recommended-comp');
      peer.append(node('span','Comparable hiring range','bcn-kpi-label'),
        node('strong',comparison.peerRange,'bcn-kpi-value'),
        node('span',comparison.peerDetail,'opr-muted opr-recommendation-detail'));
      strip.append(peer);
      stat(strip,'Role-specific median','Not established');
    } else {
      stat(strip,'Market floor · P25',money(p,p.market_low));stat(strip,'Market median · P50',money(p,p.market_mid));
    }
  }
  function drawTotalComp(p, support, extra, overall) {
    const section=node('section',null,'opr-support-section opr-support-total');
    support.append(section);
    return chosen=>{
      const now=totalComp(p,p.base), then=totalComp(p,num(chosen)?chosen:p.base);
      const partial=then?.missing.length?' · partial':'';
      extra.textContent=then?dollars(then.benefits/100)+partial:'—';
      overall.textContent=then?dollars(then.total/100)+partial:'—';
      section.replaceChildren(node('h3','Total compensation'));
      if(!now){section.append(node('p','Benefits not on file','opr-muted'));return;}
      const table=node('table',null,'bcn-table opr-total-table'), thead=node('thead'), head=node('tr'), tbody=node('tbody');
      ['Per year','Now','With decision'].forEach((label,i)=>{const h=node('th',label,i?null:'bcn-th-left');h.scope='col';head.append(h);});
      const line=(label,a,b,cls)=>{
        const r=node('tr',null,cls), h=node('th',label);h.scope='row';
        r.append(h,node('td',typeof a==='string'?a:dollars(a/100),'bcn-num'),node('td',typeof b==='string'?b:dollars(b/100),'bcn-num'));tbody.append(r);
      };
      line(p.basis==='hourly'?'Base · 2,080 hours':'Base',now.base,then.base);
      for(const l of now.lines){
        const off=l.status==='declined'?'Declined':null;
        line([l.benefit,[l.plan,l.tier].filter(Boolean).join(', ')].filter(Boolean).join(' · '),off||l.cents,off||l.cents);
      }
      for(const name of now.missing)line(name,'Not on file','Not on file');
      if(now.match!==null)line('401(k) match · up to',now.match,then.match);
      line(now.missing.length?'Total · partial':'Total',now.total,then.total,'opr-total-row');
      thead.append(head);table.append(thead,tbody);
      section.append(table,node('p','Enrollment file · '+new Date(review.benefits_import.at).toLocaleDateString('en-US',{dateStyle:'medium'}),'opr-support-source opr-muted'));
    };
  }
  function drawPerson(out) {
    const p=review.people[personIndex], card=node('section',null,'bcn-card opr-card');
    if(!p)return;
    const band=node('div',null,'bcn-card-header bcn-card-header--dark opr-person-head');
    const heading=node('div',null,'opr-person-heading');

    const personName=titleWithAvatar(p,'h2');personName.tabIndex=-1;
    heading.append(personName,node('div',[p.position,rosterDepartment(p),rosterEmployer(p),p.location,p.basis==='hourly'?'Hourly':'Salary'].filter(Boolean).join(' · '),'bcn-card-meta'));
    const controls=node('div',null,'opr-person-controls');
    controls.append(node('span',(personIndex+1)+' of '+review.people.length,'bcn-card-meta'),personNavigation());
    band.append(heading,controls);
    card.append(band);
    const strip=node('div',null,'bcn-kpi-band opr-strip opr-person-kpis');
    stat(strip,'Current base',money(p,p.base));
    const rec=recommendationFor(p), recTile=node('div',null,'bcn-kpi opr-recommended-comp');
    recTile.append(node('span','Recommended comp','bcn-kpi-label'),
      node('strong',rec.value,'bcn-kpi-value'),node('span',rec.detail,'opr-muted opr-recommendation-detail'));
    strip.append(recTile);
    const extra=node('span','—','bcn-kpi-value'), overall=node('span','—','bcn-kpi-value');
    if(review.benefits_import){
      for(const [label,value] of [['Employer benefits / yr',extra],['Total comp / yr',overall]]){
        const tile=node('div',null,'bcn-kpi');tile.append(node('span',label,'bcn-kpi-label'),value);strip.append(tile);
      }
    } else marketTiles(strip,p);
    card.append(strip);
    const grid=node('div',null,'opr-review-grid');
    const decision=node('div',null,'bcn-card-body opr-decision');
    const support=node('aside',null,'bcn-card-body opr-support');
    decision.append(node('h3','Decision'));
    grid.append(decision,support);
    card.append(grid);
    const showTotal=review.benefits_import?drawTotalComp(p,support,extra,overall):()=>{};
    showTotal(p.decision?.new_base);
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
      const update=()=>{amount.required=choice.value==='custom';amount.parentElement.hidden=!amount.required;note.required=['custom','defer'].includes(choice.value);
        showTotal({hold:p.base,cpi:p.cpi_base,floor:p.floor_base,option:p.option_base,existing:p.existing_base,
          custom:Number(amount.value)>=p.base?Number(amount.value):null}[choice.value]);};
      choice.onchange=amount.oninput=update;update();
      const verified=node('input');verified.type='checkbox';verified.checked=p.decision?.confirmed_active===true;
      if(p.verify_active) field(form,'I confirmed this person is active and eligible.',verified);
      const save=node('button','Save & next','bcn-btn bcn-btn--primary');save.type='submit';form.append(save);
      form.onsubmit=async e=>{
        e.preventDefault();if(busy)return;
        busy=true;save.disabled=true;
        const ticket=life;
        const data={p_cycle:cycle,p_person:p.id,p_choice:choice.value,
          p_custom:choice.value==='custom'?Number(amount.value):null,p_note:note.value,p_verified:verified.checked,p_expected:p.decision?.version??p.decision_revision??0};
        try {
          const result=await db.rpc('owner_pay_review_save',data);
          if(ticket!==life)return;
          if(result.error){
            if(result.error.code==='42501'){wipe('This review is no longer available for your session.');return;}
            text('notice',result.error.code==='40001'?'Someone updated this decision. Reopen the review before saving again.':'Decision not saved. Check the selection, note, and active-status confirmation.');
            return;
          }
          p.decision=result.data;
          p.decision_revision=result.data.version;
          const savedIndex=personIndex;
          const next=nextPerson(1,true);
          if(next>=0)personIndex=next;else summary=true;
          show();reviewLetterNotice(p,savedIndex);
        } catch (_) { if(ticket===life)text('notice','Decision not saved. Try again.'); }
          finally{if(ticket===life){busy=false;save.disabled=false;}}
      };
      decision.append(form);
    } else if(p.decision?.note) decision.append(node('p',p.decision.note,'opr-note'));
    drawSupport(p,support);
    out.append(card);
    appendLastReview(p,decision);
    if(review.can_decide && review.can_export && window.SiloPayLetter?.mountBenefitsEditor){
      const session=life;
      const editor=window.SiloPayLetter.mountBenefitsEditor(p,async args=>{
        if(busy || session!==life)return 'Wait for the current save to finish.';
        busy=true;
        try {
          const result=await db.rpc('owner_pay_review_save_benefit_participation',{p_cycle:cycle,p_person:p.id,...args});
          if(session!==life)return;
          if(result.error?.code==='40001')return 'Someone else updated these benefits. Reload before trying again.';
          if(result.error?.code==='42501')return 'You no longer have access to edit benefits in this review.';
          if(result.error || typeof result.data?.support!=='string')return 'Benefit details were not saved. Check the selected plan and months, or reload the review.';
          p.support=result.data.support;
          show();text('notice','Benefit participation saved.');
        } finally {if(session===life)busy=false;}
      },async()=>{
        const {data,error}=await db.rpc('owner_pay_review_letter_medical_rates',{p_cycle:cycle});
        return session===life && !error && Array.isArray(data) ? data : null;
      },review.letter);
      if(editor)decision.append(editor);
    }
    const letter=letterSection(p);
    if(letter)out.append(letter);
  }
  function csvCell(v) {
    let s=String(v??'');if (typeof v==='string'&&/^\s*[=+@-]/.test(s))s="'"+s;
    return '"'+s.replaceAll('"','""')+'"';
  }
  function benefitCells(p, from=review) {
    const all=totalComp(p,decidedBase(p),from);
    if(!all)return Array(10).fill('');
    const known=['medical','dental','vision'], medical=all.lines.find(l=>/^medical$/i.test(l.benefit));
    // Blank means not on file; 0 means declined or no employer cost.
    const sum=test=>{
      const found=all.lines.filter(l=>test(l.benefit.toLowerCase()));
      return found.length || !all.missing.some(name=>name!==MATCH && test(name.toLowerCase()))?found.reduce((s,l)=>s+l.cents,0)/100:'';
    };
    return [medical?.plan||(medical?'Declined':''),medical?.tier||'',...known.map(k=>sum(b=>b===k)),sum(b=>!known.includes(b)),
      all.match===null?'':all.match/100,all.benefits/100,all.total/100,all.missing.join(', ')];
  }
  function importBenefits() {
    if(busy || !review?.can_export || !review.can_decide)return;
    const session=life, years=review.people.map(p=>window.SiloPayLetter?.letterFacts(p).date.slice(0,4)).filter(Boolean);
    const year=review.benefits_import?.plan_year || Number(years[0]) || new Date().getFullYear();
    window.SiloPayBenefits.openImport({people:review.people,year,save:async(planYear,rows,covered)=>{
      if(busy || session!==life)return 'Wait for the current save to finish.';
      busy=true;
      try {
        const {data,error}=await db.rpc('owner_pay_review_import_benefits',
          {p_cycle:cycle,p_year:planYear,p_expected:review.benefits_import?.id||0,p_covered:covered,p_people:rows});
        if(session!==life)return 'Your session changed.';
        if(error?.code==='42501'){wipe('This review is no longer available for your session.');return;}
        if(error?.code==='40001')return 'Someone else imported benefits. Reload before trying again.';
        if(error)return 'Benefits were not saved. Check the file and try again.';
        const done='Benefits saved for '+data.people+(data.people===1?' person':' people')+'. Letters updated: '+data.letters+
          (data.letters_kept?'. Left as they were: '+data.letters_kept:'')+'.';
        const fresh=await db.rpc('owner_pay_review_open',{p_cycle:cycle});
        if(session!==life)return;
        if(fresh.error || !Array.isArray(fresh.data?.people)){text('notice',done+' Reload to see them.');return;}
        const at=review.people[personIndex]?.id;
        review=fresh.data;personIndex=Math.max(0,review.people.findIndex(p=>p.id===at));
        show();text('notice',done);
      } finally {if(session===life)busy=false;}
    }});
  }
  async function exportCsv() {
    if(busy || !review?.can_export)return;
    busy=true; const ticket=life;
    try {
      const result=await db.rpc('owner_pay_review_export',{p_cycle:cycle});
      if(ticket!==life)return;
      if(result.error?.code==='42501'){wipe('This review is no longer available for your session.');return;}
      if(result.error) throw result.error;
      const benefitYear=result.data.benefits_import?.plan_year;
      const rows=[['Employee','Role','Location','Pay basis','Current','Market P25','Market P50','Policy target','CPI-only base','Market floor option','Additional market option','Existing workbook amount','Active verification required','Support','Decision','New base','Notes',...(benefitYear?['Medical plan','Medical tier','Employer medical','Employer dental','Employer vision','Employer other benefits','Maximum 401(k) match','Employer benefits per year','Total compensation per year','Costs not on file'].map(h=>h+' '+benefitYear):[])],
        ...result.data.people.map(p=>[p.name,p.position,p.location,p.basis,p.base,p.market_low,p.market_mid,p.target,p.cpi_base,p.floor_base,p.option_base,p.existing_base,p.verify_active?'Yes':'',p.support,labels[p.decision?.choice],p.decision?.new_base,p.decision?.note,...(benefitYear?benefitCells(p,result.data):[])])];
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
      const company = await cfg.ensureActiveCompany?.(db);
      if(ticket!==life)return;
      activeCompanyId=String(company?.id || '');
      viewerProfileId=String(session.user?.id || '');
      const result=await db.rpc('owner_pay_review_open',{p_cycle:cycle});
      if(ticket!==life)return;
      if(result.error || !Array.isArray(result.data?.people)){text('gate','This review is unavailable to your account in the active workspace.');return;}
      review=result.data;
      const companyId=activeCompanyId, letters=window.SiloPayLetter;
      if(review.can_export && companyId && !company?._staleReconcile && letters?.logoUrl){
        letterBranding=(async()=>{
          const brand=await db.from('company_settings').select('logo_url').eq('company_entity_id',companyId).maybeSingle();
          if(brand.error || ticket!==life || activeCompanyId!==companyId)return null;
          const url=letters.logoUrl(brand.data?.logo_url,cfg.SUPABASE_URL,companyId);
          return url?{url}:null;
        })().catch(()=>null);
      }
      text('cycle-title',review.title);text('gate','');id('review').hidden=false;show();
    } catch (_) { if(ticket===life)text('gate','This review could not be opened. Reload and try again.'); }
  }
  if(!cfg.SUPABASE_URL||!cfg.SUPABASE_ANON_KEY||!window.supabase){wipe('SILO is unavailable.');return;}
  db=window.supabase.createClient(cfg.SUPABASE_URL,cfg.SUPABASE_ANON_KEY);
  id('show-summary').onclick=()=>{if(!busy){summary=true;letterTab=false;show();}};
  id('show-person').onclick=()=>{
    if(busy || !review)return;
    const target=inReviewList(review.people[personIndex] || {}) ? personIndex : review.people.findIndex(inReviewList);
    if (target>=0) {personIndex=target;summary=letterTab=false;show();}
  };
  id('show-letter').onclick=()=>{if(!busy && review){letterTab=true;show();}};
  id('export').onclick=exportCsv;
  id('import-benefits').onclick=importBenefits;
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
