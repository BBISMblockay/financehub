import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const window={};
Function('window',readFileSync(new URL('../../v2/owner-pay-performance-pdf.js',import.meta.url),'utf8'))(window);
const {readFinished,documentLines,packPdf}=window.SiloPerformancePdf;
const company='70000000-0000-4000-8000-000000000001',id='70000000-0000-4000-8000-000000000002';
const review={id,employee_id:'emp',template_id:'tmpl',status:'finished',period_label:'2026 review',employees:{name:'Example Staff',job_title:'Role'},employee_signed_name:'Example Staff',employee_response:'Thanks',private_note:'NEVER PRINT'};
const fixtures={reviews:review,review_template_questions:[{id:'a',kind:'scale_1_4',label:'Goals and results'},{id:'b',kind:'goals',label:'Next steps'}],
  review_answers:[{question_id:'a',value:{score:3,comment:'A comment'}}],employee_goals:[{title:'Example goal',target_date:'2027-01-01',status:'open'}]};
function fake(data){
  const calls=[];
  return {calls,from(table){calls.push([table]);const q={then(ok,no){return Promise.resolve({data:data[table],error:null}).then(ok,no);}};
    for(const name of ['select','eq','maybeSingle','order'])q[name]=(...args)=>{calls.push([table,name,...args]);return q;};return q;}};
}
const client=fake(fixtures), verified=await readFinished(client,company,id);
assert.ok(client.calls.some(x=>x[0]==='reviews'&&x[1]==='eq'&&x[2]==='company_entity_id'&&x[3]===company));
assert.ok(client.calls.some(x=>x[0]==='reviews'&&x[1]==='eq'&&x[2]==='status'&&x[3]==='finished'));
assert.ok(client.calls.some(x=>x[0]==='employee_goals'&&x[1]==='eq'&&x[2]==='review_id'&&x[3]===id));
assert.equal(client.calls.some(x=>x[0]==='review_notes'||x[0]==='review_access_tokens'),false);
assert.equal(await readFinished(fake({...fixtures,reviews:{...review,status:'draft'}}),company,id),null);
assert.equal(await readFinished(fake({...fixtures,reviews:null}),company,id),null);
assert.equal(await readFinished(fake(fixtures),'other',id),null);
const lines=documentLines(verified).map(x=>x.text);
for(const item of ['Rating: 3 / 4','A comment','Thanks','Goals and results'])assert.ok(lines.includes(item));
assert.ok(lines.some(x=>x.includes('Example goal')));
assert.equal(lines.includes('NEVER PRINT'),false);
const b=packPdf([1,2].map(()=>({bytes:new Uint8Array([255,216,255,217]),w:1224,h:1584})));
assert.equal(b.type,'application/pdf');
const text=await b.text();
assert.match(text,/^%PDF-1\.4\n/);
assert.match(text,/\/Count 2/);
const pos=Number(text.match(/startxref\n(\d+)/)[1]);
assert.equal(text.slice(pos,pos+4),'xref');
console.log('PASS: finished-only RLS query shape, private notes omitted, signed content, actual multipage PDF container');
