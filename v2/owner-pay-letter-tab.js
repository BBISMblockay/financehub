(() => {
  'use strict';
  // The Letter tab: one saved letter per cycle, with a live preview.
  const SWITCHES=['show_other','show_total'], PERCENTS=['medical_share','match_percent'];
  function el(tag, text, cls) {
    const n=document.createElement(tag);
    if(text!=null)n.textContent=text;
    if(cls)n.className=cls;
    return n;
  }
  // The editable copy of a letter: its wording, terms and switches, nothing else.
  function editable(letter, year) {
    const L=window.SiloPayLetter, from=letter?.version>0?letter:L.DEFAULT_LETTER, terms=L.terms(letter,year), out={};
    for(const k of L.WORDING)out[k]=String(from[k]||'');
    out.medical_share=terms.share;out.match_percent=terms.match;
    for(const k of SWITCHES)out[k]=from[k]===true;
    return out;
  }
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  function problem(draft) {
    if(!draft.title.trim())return 'Add a title.';
    if(!draft.opening.trim())return 'Add an opening.';
    const unknown=window.SiloPayLetter.unknownFields(draft);
    if(unknown.length)return 'Not a field: ['+unknown.join('], [')+']';
    for(const k of PERCENTS){
      const v=draft[k];
      if(v!==null && (!Number.isFinite(v) || v<0 || v>100 || Math.abs(v*100-Math.round(v*100))>1e-6))return 'Percentages go from 0 to 100.';
    }
    return '';
  }
  // `draft` is the unsaved copy kept while the reviewer looks at other tabs, with
  // the version it was started from. A newer letter never adopts an older draft.
  function mount({letter, draft, year, people, person, linesOf, branding, save, changed}) {
    const start=editable(letter,year), state=draft?{...draft.content}:{...start}, current=letter?.version||0;
    let from=draft?draft.version:current;
    const card=el('section',null,'bcn-card opr-card opr-letter-tab');
    const band=el('div',null,'bcn-card-header bcn-card-header--dark');band.append(el('h2','Compensation letter'));
    const body=el('div',null,'opr-letter-tab-body'), form=el('form',null,'opr-letter-edit'), side=el('div',null,'opr-letter-preview');
    form.noValidate=true;
    const status=el('span',null,'opr-muted');status.setAttribute('role','status');
    const undo=el('button','Discard changes','bcn-btn'), button=el('button','Save letter','bcn-btn bcn-btn--primary');
    undo.type='button';button.type='submit';
    const stamp=()=>letter?.version>0?'Saved'+(letter.by?' by '+letter.by:'')+' · '+new Date(letter.at).toLocaleDateString('en-US',{dateStyle:'medium'}):'Not saved yet';
    const controls=[], areas={};
    let last='opening', logo=null, saving=false;

    const top=el('div',null,'opr-letter-preview-top'), who=el('select',null,'bcn-field'), page=el('article',null,'opr-letter-page');
    who.setAttribute('aria-label','Preview for');
    people.forEach(p=>{const o=el('option',p.name);o.value=p.id;who.append(o);});
    who.value=people.some(p=>p.id===person)?person:people[0]?.id||'';
    const heading=el('h3','Preview');top.append(heading,who);side.append(top,page);
    function draw() {
      const p=people.find(x=>x.id===who.value);
      if(p)window.SiloPayLetter.preview(page,p,{...state,version:1},linesOf(p),logo);
    }
    function refresh(message) {
      const dirty=!same(state,start);
      if(!dirty)from=current;
      const wrong=from!==current?'Someone else saved this letter. Copy your changes, then discard them.':dirty?problem(state):'';
      button.disabled=saving || Boolean(wrong) || (!dirty && letter?.version>0);
      undo.disabled=saving || !dirty;
      status.textContent=message || wrong || (dirty?'Unsaved changes':stamp());
      changed(dirty?{version:from,content:{...state}}:null);
      draw();
    }
    function field(parent, key, label, control, read) {
      const wrap=el('label',label,'opr-label');wrap.append(control);parent.append(wrap);
      control.oninput=()=>{state[key]=read();refresh();};
      controls.push(control);return control;
    }
    form.append(el('h3','Benefit terms'));
    const pair=el('div',null,'opr-benefits-pair'), numbers={};
    for(const [key,label] of [['medical_share','Employer share of medical, %'],['match_percent','Maximum 401(k) match, %']]){
      const input=el('input',null,'bcn-field');input.type='number';input.min='0';input.max='100';input.step='0.01';
      numbers[key]=field(pair,key,label,input,()=>input.validity?.badInput?NaN:input.value===''?null:Number(input.value));
    }
    form.append(pair,el('h3','Show in the letter'));
    const checks={};
    for(const [key,label] of [['show_other','Employer dental and vision cost'],['show_total','Total compensation']]){
      const input=el('input'), wrap=el('label',null,'opr-letter-check');
      input.type='checkbox';wrap.append(input,el('span',label));form.append(wrap);
      input.onchange=()=>{state[key]=input.checked;refresh();};
      checks[key]=input;controls.push(input);
    }
    form.append(el('h3','Wording'));
    const chips=el('div',null,'opr-letter-chips');chips.setAttribute('role','group');chips.setAttribute('aria-label','Insert a field');
    for(const name of window.SiloPayLetter.FIELDS){
      const chip=el('button',name,'bcn-btn');chip.type='button';controls.push(chip);
      chip.onclick=()=>{
        const area=areas[last];
        area.setRangeText('['+name+']',area.selectionStart,area.selectionEnd,'end');
        state[last]=area.value;area.focus();refresh();
      };
      chips.append(chip);
    }
    form.append(chips);
    for(const [key,label,rows] of [['title','Title',1],['opening','Opening',7],['benefits','Benefits',3],['medical','Medical',3],['retirement','401(k)',3],['closing','Closing',7],['signoff','Sign-off',2]]){
      const area=el('textarea',null,'bcn-field');area.rows=rows;area.maxLength=key==='title'?200:4000;
      areas[key]=field(form,key,label,area,()=>area.value);
      area.onfocus=()=>{last=key;};
    }
    function show() {
      for(const k in areas)areas[k].value=state[k];
      for(const k in numbers)numbers[k].value=state[k]===null || Number.isNaN(state[k])?'':String(state[k]);
      for(const k in checks)checks[k].checked=state[k];
    }
    const foot=el('div',null,'opr-letter-foot');foot.append(status,undo,button);form.append(foot);
    undo.onclick=()=>{Object.assign(state,start);show();refresh('Changes discarded');};
    form.onsubmit=async event=>{
      event.preventDefault();
      if(saving || button.disabled)return;
      saving=true;controls.forEach(c=>{c.disabled=true;});refresh('Saving…');
      let message;
      try {message=await save({...state},from);}
      catch (_) {message='Letter not saved. Try again.';}
      // A successful save redraws the tab; anything returned is why it did not.
      if(!card.isConnected || typeof message!=='string')return;
      saving=false;controls.forEach(c=>{c.disabled=false;});refresh(message);
    };
    who.onchange=draw;
    body.append(form,side);card.append(band,body);
    show();refresh();
    Promise.resolve(branding).then(value=>{if(value?.url){logo=value;draw();}}).catch(()=>{});
    return card;
  }
  window.SiloPayLetterTab={editable,problem,mount};
})();
