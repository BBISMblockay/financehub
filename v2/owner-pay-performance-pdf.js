(() => {
  'use strict';
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  let active=null;
  function el(tag,text,cls) {
    const n=document.createElement(tag);
    if(text!=null)n.textContent=text;
    if(cls)n.className=cls;
    return n;
  }
  function close() {
    const item=active;active=null;
    if(!item)return;
    if(item.url)URL.revokeObjectURL(item.url);
    if(item.shell.open)item.shell.close();
    item.shell.replaceChildren();item.shell.remove();
  }
  async function readReview(client, companyId, reviewId, status='finished') {
    if(!uuid.test(companyId)||!uuid.test(reviewId)||!['draft','finished'].includes(status))return null;
    const q=await client.from('reviews')
      .select('id,employee_id,template_id,period_label,status,employee_response,employee_signed_name,employee_signed_at,employees(name,job_title),review_templates(title,description)')
      .eq('company_entity_id',companyId).eq('id',reviewId).eq('status',status).maybeSingle();
    const r=q.data;
    if(q.error||!r||r.status!==status||!r.employees?.name)return null;
    // Read only review document fields under the viewer's existing RLS.
    // Never retrieve manager private notes or employee email tokens.
    const [questions,answers,goals]=await Promise.all([
      client.from('review_template_questions').select('id,label,kind,position').eq('template_id',r.template_id).order('position'),
      client.from('review_answers').select('question_id,value').eq('review_id',r.id),
      client.from('employee_goals').select('title,target_date,status').eq('company_entity_id',companyId)
        .eq('employee_id',r.employee_id).eq('review_id',r.id).order('created_at'),
    ]);
    if([questions,answers,goals].some(x=>x.error||!Array.isArray(x.data)||x.data.length>=1000))return null;
    return { review:r,questions:questions.data,answers:answers.data,goals:goals.data };
  }
  function answerLines(kind,value) {
    const v=value && typeof value==='object'?value:{};
    const asText=x=>typeof x==='string'?x.trim():'';
    const max={scale_1_4:4,scale_1_10:10}[kind];
    if(max||Number.isFinite(v.score)){
      const score=Number.isFinite(v.score)?(max?'Rating: '+v.score+' / '+max:'Rating: '+v.score):'';
      return [score,asText(v.comment)].filter(Boolean);
    }
    if(kind==='single_choice')return [asText(v.choice)].filter(Boolean);
    if(kind==='multi_choice')return Array.isArray(v.choices)?v.choices.map(asText).filter(Boolean):[];
    return [asText(v.text)].filter(Boolean);
  }
  function formatDate(v) {
    if(!v)return '';
    const d=new Date(/^\d{4}-\d\d-\d\d$/.test(v)?v+'T12:00:00Z':v);
    return Number.isNaN(+d)?'':d.toLocaleDateString('en-US',{dateStyle:'medium',timeZone:'UTC'});
  }
  function documentLines(data) {
    const r=data.review, out=[];
    function add(text,kind='body'){if(text)out.push({text,kind});}
    add('SILO / CONFIDENTIAL','small');
    add(r.status==='draft'?'Draft performance review':'Finished performance review','title');
    if(r.status==='draft')add('Not completed. This draft may change.','small');
    add(r.employees.name,'heading');
    add([r.employees.job_title,r.period_label,r.review_templates?.title].filter(Boolean).join(' | '));
    add(r.review_templates?.description);
    const vals=new Map(data.answers.map(a=>[a.question_id,a.value]));
    const goals=()=>{if(data.goals.length)data.goals.forEach(g=>add([g.title,formatDate(g.target_date),g.status].filter(Boolean).join(' | ')));
      else add('No goals recorded for this review.');};
    let renderedGoals=false;
    for(const q of data.questions){
      add(q.label || 'Question','heading');
      if(q.kind==='goals'){goals();renderedGoals=true;continue;}
      const lines=answerLines(q.kind,vals.get(q.id));
      if(lines.length)lines.forEach(x=>add(x));
      else add('No answer recorded.');
    }
    if(!renderedGoals && data.goals.length){add('Review goals','heading');goals();}
    if(r.status==='finished'){
      add('Employee acknowledgment','heading');
      add(r.employee_response || 'No comments recorded.');
      add([r.employee_signed_name?'Signed by '+r.employee_signed_name:'',formatDate(r.employee_signed_at)].filter(Boolean).join(' | '));
    }
    return out;
  }
  function wrap(ctx,text,max) {
    const lines=[];
    for(const para of String(text).split(/\r?\n/)){
      let line='';
      for(const word of para.split(/\s+/).filter(Boolean)){
        const next=line?line+' '+word:word;
        if(ctx.measureText(next).width<=max){line=next;continue;}
        if(line){lines.push(line);line='';}
        for(const ch of word){
          if(line&&ctx.measureText(line+ch).width>max){lines.push(line);line='';}
          line+=ch;
        }
      }
      lines.push(line);
    }
    return lines;
  }
  async function renderPages(lines, draft=false) {
    const pages=[];let canvas, ctx, y;
    const W=1224,H=1584,left=126,right=W-126,bottom=H-112, top=100, white='#ffffff';
    function next() {
      if(pages.length>=80)throw new Error('Review exceeds PDF preview size');
      canvas=document.createElement('canvas');canvas.width=W;canvas.height=H;ctx=canvas.getContext('2d');
      if(!ctx)throw new Error('PDF preview is not available');
      ctx.fillStyle=white;ctx.fillRect(0,0,W,H);ctx.textBaseline='top';y=top;
      pages.push(canvas);
      ctx.font='19px system-ui';ctx.fillStyle='#526079';ctx.fillText(String(pages.length),right-24,H-68);
      if(draft){ctx.font='bold 19px system-ui';ctx.fillStyle='#78350f';ctx.fillText('DRAFT / NOT COMPLETED',left,H-68);}
    }
    next();
    for(const block of lines) {
      const font={title:'bold 48px system-ui',heading:'bold 28px system-ui',small:'bold 20px system-ui',body:'24px system-ui'}[block.kind];
      const step={title:60,heading:36,small:29,body:34}[block.kind];
      if(y+step+((block.kind==='heading')?34:0)>bottom)next();
      ctx.font=font;
      for(const line of wrap(ctx,block.text,right-left)){
        if(y+step>bottom){next();ctx.font=font;}
        ctx.fillStyle=block.kind==='small'?'#526079':'#17243a';
        ctx.fillText(line,left,y);y+=step;
      }
      y+=block.kind==='body'?8:11;
    }
    const out=[];
    for(const p of pages){
      const b=await new Promise(resolve=>p.toBlob(resolve,'image/jpeg',0.91));
      if(!b)throw new Error('PDF page could not be generated');
      out.push({bytes:new Uint8Array(await b.arrayBuffer()),w:W,h:H});
      p.width=p.height=1;
    }
    return out;
  }
  // Minimal PDF container: each print-resolution page is drawn locally onto a
  // canvas, then embedded as an image. No staff data is uploaded or stored.
  function packPdf(pages) {
    if(!pages.length)throw new Error('No review pages');
    const enc=new TextEncoder(), parts=[], offsets=[0];let length=0;
    const put=value=>{const bytes=typeof value==='string'?enc.encode(value):value;parts.push(bytes);length+=bytes.byteLength;};
    function obj(id,parts){offsets[id]=length;put(id+' 0 obj\n');parts.forEach(put);put('\nendobj\n');}
    put('%PDF-1.4\n');
    obj(1,['<< /Type /Catalog /Pages 2 0 R >>']);
    obj(2,['<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(3+i*3)+' 0 R').join(' ')+'] >>']);
    pages.forEach((p,i)=>{
      const page=3+i*3,image=page+1,contents=page+2;
      const draw='q\n612 0 0 792 0 0 cm\n/I Do\nQ\n';
      obj(page,['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /I '+image+' 0 R >> >> /Contents '+contents+' 0 R >>']);
      obj(image,['<< /Type /XObject /Subtype /Image /Width '+p.w+' /Height '+p.h+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+p.bytes.byteLength+' >>\nstream\n',p.bytes,'\nendstream']);
      obj(contents,['<< /Length '+draw.length+' >>\nstream\n',draw,'endstream']);
    });
    const start=length;
    put('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
    for(const pos of offsets.slice(1))put(String(pos).padStart(10,'0')+' 00000 n \n');
    put('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n');
    return new Blob(parts,{type:'application/pdf'});
  }
  async function open(client,company,id,trigger,reviewStatus='finished') {
    close();
    const shell=el('dialog',null,'opr-performance-pdf');
    if(typeof shell.showModal!=='function')return;
    const item={shell,url:null};active=item;
    const bar=el('div',null,'opr-performance-pdf-bar');
    const title=reviewStatus==='draft'?'Draft performance review PDF':'Finished performance review PDF';
    const label=el('h2',title);label.id='opr-performance-pdf-title';
    shell.setAttribute('aria-labelledby',label.id);
    const save=el('a','Download PDF','bcn-btn');save.hidden=true;save.download=reviewStatus==='draft'?'Draft performance review.pdf':'Performance review.pdf';
    const exit=el('button','Close','bcn-btn');exit.type='button';exit.onclick=close;
    const status=el('p','Preparing PDF…','opr-performance-pdf-status');status.setAttribute('role','status');
    bar.append(label,save,exit);shell.append(bar,status);
    document.body.append(shell);
    shell.addEventListener('close',()=>{if(active===item)close();trigger?.focus();});
    shell.showModal();
    try {
      const data=await readReview(client,company,id,reviewStatus);
      if(active!==item)return;
      if(!data){status.textContent='This review is no longer available. Reopen the person to check its status.';return;}
      const pages=await renderPages(documentLines(data),data.review.status==='draft');
      if(active!==item)return;
      item.url=URL.createObjectURL(packPdf(pages));
      const frame=el('iframe',null,'opr-performance-pdf-frame');
      frame.title=title;
      frame.src=item.url;
      save.href=item.url;save.hidden=false;
      shell.append(frame);status.hidden=true;
    } catch (_) {if(active===item)status.textContent='The PDF could not be prepared. No review was changed.';}
  }
  window.SiloPerformancePdf={open,close,readReview,documentLines,packPdf,renderPages};
})();
