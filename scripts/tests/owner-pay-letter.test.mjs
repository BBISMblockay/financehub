import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const window={};
Function('window',readFileSync(new URL('../../v2/owner-pay-letter.js',import.meta.url),'utf8'))(window);
const { eligible, model, sameDecision, letterFacts, sameLetterFacts }=window.SiloPayLetter;
const p={id:'person',name:'A Sample',position:'Example',basis:'salary',base:50000,
  decision:{choice:'cpi',new_base:51500,version:3,confirmed_active:false}};
const review={can_export:true};
assert.equal(eligible(review,p),true);
assert.equal(eligible({can_export:false},p),false);
for (const decision of [null,{choice:'defer',new_base:null,version:2},{choice:'cpi',new_base:51500,version:0}])
  assert.equal(eligible(review,{...p,decision}),false);
assert.equal(eligible(review,{...p,verify_active:true}),false);
assert.equal(eligible(review,{...p,verify_active:true,decision:{...p.decision,confirmed_active:true}}),true);
assert.equal(sameDecision(p,{...p,decision:{...p.decision,version:4}}),false);
assert.equal(sameDecision(p,{...p,decision:{...p.decision,new_base:51999}}),false);
assert.equal(sameDecision(p,structuredClone(p)),true);
const f={employer:'Example Company',date:'2027-01-15'};
const plain=model(p,f);
assert.equal(plain.amount,51500);
const draft=model(p,{},{provisional:true});
assert.equal(draft.amount,51500);
assert.equal(draft.date,'To be confirmed');
assert.equal(model(p,{}),null);
assert.equal(plain.medical,null);
assert.equal(plain.match,undefined);
assert.equal(model(p,{...f,date:'2027-02-30'}),null);
assert.equal(model(p,{...f,retirement:true,match:''}).match,undefined);
assert.equal(model(p,{...f,retirement:true,match:'1800.42'}).match,undefined);
const medical={...f,medical:true,plan:'Verified coverage',premium:'1033.81',months:'12'};
assert.deepEqual(model(p,medical).medical,{plan:'Verified coverage',months:12,employerCents:620286,employeeCents:620286});
assert.equal(model(p,{...medical,months:'1'}).medical.employerCents,51691);
assert.equal(model(p,{...medical,months:'1'}).medical.employeeCents,51690);
assert.equal(model(p,{...medical,date:'2028-01-15'}),null);
assert.equal(model(p,{...medical,months:'0'}),null);
assert.equal(model(p,{...medical,plan:''}),null);
console.log('PASS: saved decisions, owner-only access, changed decision handling, opt-in medical rounding and no assumed match');

const recorded={...p,support:[
  'Legal employer: Verified Sample Employer',
  'Letter effective date: 2027-01-01',
  'Letter benefit year: 2027',
  'Letter medical enrollment: Confirmed',
  'Letter medical plan and tier: Sample Employee + Spouse',
  'Letter full monthly medical premium: 500.01',
  'Letter covered months: 1',
  'Letter verified employer 401(k) match: 1000.00',
].join('\n')};
const auto=model(recorded,letterFacts(recorded));
assert.equal(auto.date,'January 1, 2027');
assert.equal(auto.employer,'Verified Sample Employer');
assert.equal(auto.medical.employerCents,25001);
assert.equal(auto.medical.employeeCents,25000);
assert.equal(auto.match,undefined);
const withNoElection={...recorded,support:recorded.support.replace('enrollment: Confirmed','enrollment: Unverified')};
assert.equal(model(withNoElection,letterFacts(withNoElection)).medical,null);
const wrongYear={...recorded,support:recorded.support.replace('benefit year: 2027','benefit year: 2026')};
assert.equal(model(wrongYear,letterFacts(wrongYear)).match,undefined);
assert.equal(model(wrongYear,letterFacts(wrongYear)).medical,null);
assert.equal(model(p,letterFacts(p)),null);
const payOnly={...p,support:'Legal employer: Verified Sample Employer\nLetter effective date: 2027-01-01'};
assert.equal(model(payOnly,letterFacts(payOnly)).medical,null);
assert.equal(model(payOnly,letterFacts(payOnly)).match,undefined);
assert.equal(sameLetterFacts(recorded,structuredClone(recorded)),true);
assert.equal(sameLetterFacts(recorded,{...recorded,support:recorded.support.replace('effective date: 2027-01-01','effective date: 2027-01-02')}),false);
assert.equal(letterFacts({...recorded,support:recorded.support+'\nLegal employer: Duplicate'}).employer,'');
console.log('PASS: automatic letter metadata, verified benefits only, and stale metadata rejection');

function stubNode(tag){
  return {tag, children:[], isConnected:true, textContent:'', classList:{add(){},remove(){}},
    append(...nodes){this.children.push(...nodes);}, replaceChildren(){this.children=[];}, remove(){}, setAttribute(){}, addEventListener(){}, showModal(){this.open=true;}, close(){this.open=false;}, focus(){}};
}
let printed=0;
const ui={print(){printed++;}}, doc={createElement:stubNode,body:stubNode('body')};
Function('window','document',readFileSync(new URL('../../v2/owner-pay-letter.js',import.meta.url),'utf8'))(ui,doc);
const all=(item)=>[item,...item.children.flatMap(all)];
const mounted=ui.SiloPayLetter.mount(recorded,async()=>structuredClone(recorded));
assert.equal(all(mounted).filter(el=>el.tag==='input').length,0);
const printButton=all(mounted).find(el=>el.tag==='button');
assert.equal(printButton.disabled,false);
assert.ok(all(mounted).some(el=>el.textContent==='January 1, 2027'));
assert.ok(all(mounted).some(el=>el.textContent==='Estimated employer medical share (50%)'));
await printButton.onclick();
assert.equal(printed,1);
const stale=ui.SiloPayLetter.mount(recorded,async()=>wrongYear);
await all(stale).find(el=>el.tag==='button').onclick();
assert.equal(printed,1,'changed benefits must not print the old preview');
assert.ok(all(stale).some(el=>el.textContent.includes('Reopen the review')));
console.log('PASS: no letter inputs, immediate print readiness, and stale benefits fail closed');

const companyId='d9420b1f-5f9c-41f8-b31e-58fba989d2bb',origin='https://sample.supabase.co';
const workspaceLogo=origin+'/storage/v1/object/public/company-logos/'+companyId+'/logo-1796078061320.webp';
assert.equal(ui.SiloPayLetter.logoUrl(workspaceLogo,origin,companyId),workspaceLogo);
for(const invalid of [workspaceLogo+'?token=unexpected',workspaceLogo.replace('.webp','.svg'),workspaceLogo.replace('sample','remote'),workspaceLogo.replace('/company-logos/','/avatars/'),workspaceLogo.replace(companyId,'different-workspace')])
  assert.equal(ui.SiloPayLetter.logoUrl(invalid,origin,companyId),'');
const branded=ui.SiloPayLetter.mount(recorded,async()=>recorded,Promise.resolve({url:workspaceLogo}));
await Promise.resolve();
assert.ok(all(branded).some(el=>el.tag==='img' && el.src===workspaceLogo && el.referrerPolicy==='no-referrer'));
assert.ok(all(branded).some(el=>el.textContent==='Verified Sample Employer'));
console.log('PASS: letterhead preserves legal employer and allows only own workspace logo');

const referenceOnly=ui.SiloPayLetter.mount(payOnly,async()=>payOnly);
const content=all(referenceOnly).map(el=>el.textContent);
assert.ok(content.includes('Benefits Participation'));
assert.ok(content.some(text=>text.includes('does not confirm enrollment')));
assert.ok(content.some(text=>text.includes('each pay 50%')));
assert.ok(content.every(text=>!text.includes('Estimated employer medical share')&&!text.includes('match amount on file')));
assert.ok(all(mounted).some(el=>el.textContent==='Benefits Participation'));
console.log('PASS: conditional benefits policy appears without assuming enrollment or inventing amounts');

assert.ok(content.includes('2027 Compensation Letter'));
assert.ok(content.includes('Base Pay'));
assert.ok(content.includes('New base pay'));
assert.ok(content.some(text=>text.includes('Please keep this letter')));
const hold={...payOnly,decision:{...payOnly.decision,choice:'hold',new_base:payOnly.base}};
const holdContent=all(ui.SiloPayLetter.mount(hold,async()=>hold)).map(el=>el.textContent);
assert.ok(holdContent.includes('Base pay (unchanged)'));
assert.ok(!holdContent.includes('New base pay')&&!holdContent.includes('Previous base pay'));
console.log('PASS: employee letter copy distinguishes a pay change from unchanged pay');

let savedBenefitArgs;
const benefitEditor=ui.SiloPayLetter.mountBenefitsEditor(recorded,async args=>{savedBenefitArgs=args;},async()=>[{plan_tier:'Sample Employee + Spouse',full_monthly_premium:500.01}]);
assert.ok(benefitEditor);
assert.ok(all(benefitEditor).some(el=>el.textContent.startsWith('Medical · Participating')));
const editButton=all(benefitEditor).find(el=>el.tag==='button' && el.textContent==='Edit');
const benefitDialog=all(benefitEditor).find(el=>el.tag==='dialog');
assert.ok(!benefitDialog.open);
await editButton.onclick();assert.equal(benefitDialog.open,true);
const editForm=all(benefitEditor).find(el=>el.tag==='form');
assert.equal(all(mounted).filter(el=>el.tag==='input').length,0);
assert.equal(all(benefitEditor).filter(el=>el.tag==='select').length,1);
assert.equal(all(benefitEditor).find(el=>el.tag==='output').textContent,'$500.01');
const radio=(name,value)=>all(benefitEditor).find(el=>el.type==='radio' && el.name==='opr-'+name+'-participation' && el.value===value);
const choose=(name,value)=>{const r=radio(name,value);r.checked=true;r.onchange();};
assert.equal(all(benefitEditor).filter(el=>el.tag==='input' && el.type==='text').length,0);
assert.ok(radio('medical','ineligible') && radio('retirement','ineligible'));
choose('retirement','ineligible');
await editForm.onsubmit({preventDefault(){}});
assert.deepEqual(savedBenefitArgs,{p_expected:0,p_medical:null,p_plan:null,p_premium:null,p_months:null,p_retirement:'ineligible'});
choose('medical','ineligible');
assert.equal(all(benefitEditor).find(el=>el.className==='opr-letter-fields').disabled,true);
await editForm.onsubmit({preventDefault(){}});
assert.equal(savedBenefitArgs.p_medical,'ineligible');
assert.equal(savedBenefitArgs.p_plan,null);
assert.equal(ui.SiloPayLetter.mountBenefitsEditor(p,()=>{}),null);
all(benefitEditor).find(el=>el.textContent==='Cancel').onclick();assert.equal(benefitDialog.open,false);
await editButton.onclick();
assert.ok(radio('medical','yes').checked && radio('retirement','unknown').checked);
const saved={...recorded,support:recorded.support+'\nLetter 401(k) participation: Not eligible'};
assert.equal(ui.SiloPayLetter.benefitsEditorState(saved).retirement,'ineligible');
assert.equal(ui.SiloPayLetter.benefitsEditorState(wrongYear).medical,'unknown');
assert.ok(all(mounted).some(el=>el.textContent.includes('employer match is up to 4%')));
assert.ok(all(mounted).every(el=>el.textContent!=='$1,000.00'));
console.log('PASS: independent benefits status, no required source field, no match amount, and Cancel resets state');

// Unverified participation is reviewer context only.
const hourly={...recorded,basis:'hourly',decision:{...recorded.decision,new_base:32.59}};
const hr=ui.SiloPayLetter.mount(hourly,async()=>hourly);
const hrRef=all(hr).find(el=>el.tag==='details');
const hrLetter=all(hr).find(el=>el.className==='opr-letter-page');
assert.equal(hrRef.open,true);
assert.ok(all(hrRef).some(el=>el.textContent.includes('$2,711.49')));
assert.ok(all(hrRef).some(el=>el.textContent.includes('2,080 hours') && el.textContent.includes('$67,787.20')));
assert.ok(all(hrLetter).every(el=>!el.textContent.includes('$2,711.49')));
const salaryRef=all(mounted).find(el=>el.tag==='details');
assert.ok(all(salaryRef).some(el=>el.textContent.includes('$2,060.00')));
for(const status of ['Not eligible','Not participating']){
  const ineligible={...hourly,support:hourly.support+'\nLetter 401(k) participation: '+status};
  const view=ui.SiloPayLetter.mount(ineligible,async()=>ineligible);
  assert.ok(all(view).every(el=>!el.textContent.includes('Estimated maximum employer 401(k) match')));
}
assert.ok(all(ui.SiloPayLetter.mount(p,async()=>p)).some(el=>el.textContent.startsWith('Not ready to print')));
console.log('PASS: 2,080-hour and salary match estimates stay outside the letter; known exclusions and missing dates show no estimate');

const participating={...hourly,support:hourly.support+'\nLetter 401(k) participation: Participating'};
const optedOut={...hourly,support:hourly.support+'\nLetter 401(k) participation: Not participating'};
assert.equal(sameLetterFacts(participating,optedOut),false);
assert.equal(sameLetterFacts(participating,hourly),false);
let printedPdf=[];
ui.print=()=>{ printedPdf=all(doc.body.children.at(-1)).map(n=>n.textContent); };
const final=ui.SiloPayLetter.mount(participating,async()=>participating);
const finalLetter=all(final).find(el=>el.className==='opr-letter-page');
assert.ok(all(finalLetter).some(el=>el.textContent==='Estimated maximum annual employer 401(k) match'));
assert.ok(all(finalLetter).some(el=>el.textContent==='$2,711.49'));
assert.ok(all(finalLetter).some(el=>el.textContent.includes('2,080 hours') && el.textContent.includes('not a guaranteed contribution')));
await all(final).find(el=>el.tag==='button').onclick();
assert.ok(printedPdf.includes('$2,711.49'));
assert.ok(!printedPdf.includes('Benefit calculation reference'));
printedPdf=[];
const changed=ui.SiloPayLetter.mount(participating,async()=>optedOut);
await all(changed).find(el=>el.tag==='button').onclick();
assert.deepEqual(printedPdf,[]);
const salaryParticipant={...recorded,support:recorded.support+'\nLetter 401(k) participation: Participating'};
const salaryLetter=all(ui.SiloPayLetter.mount(salaryParticipant,async()=>salaryParticipant)).find(el=>el.className==='opr-letter-page');
assert.ok(all(salaryLetter).some(el=>el.textContent==='$2,060.00'));
assert.ok(all(salaryLetter).every(el=>!el.textContent.includes('2,080 hours')));
console.log('PASS: participant PDF shows estimates for hourly and salaried pay; an updated election prevents printing stale figures');
