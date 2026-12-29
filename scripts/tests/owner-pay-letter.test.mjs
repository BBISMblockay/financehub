import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const window={};
Function('window',readFileSync(new URL('../../v2/owner-pay-letter.js',import.meta.url),'utf8'))(window);
const { eligible, model, sameDecision, letterFacts, sameLetterFacts, terms, unknownFields, DEFAULT_LETTER }=window.SiloPayLetter;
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
assert.equal(plain.match,206000);
assert.equal(model(p,{...f,date:'2027-02-30'}),null);
for(const out of ['no','ineligible'])assert.equal(model(p,{...f,retirement:out}).match,null);
const medical={...f,medical:true,plan:'Verified coverage',premium:'1033.81',months:'12'};
assert.deepEqual(model(p,medical).medical,{plan:'Verified coverage',months:12,employerCents:620286,employeeCents:620286});
assert.equal(model(p,{...medical,months:'1'}).medical.employerCents,51691);
assert.equal(model(p,{...medical,months:'1'}).medical.employeeCents,51690);
assert.equal(model(p,{...medical,date:'2028-01-15'}).medical,null,'no terms on file for the year: say nothing');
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
assert.equal(auto.match,206000);
const withNoElection={...recorded,support:recorded.support.replace('enrollment: Confirmed','enrollment: Unverified')};
assert.equal(model(withNoElection,letterFacts(withNoElection)).medical,null);
const wrongYear={...recorded,support:recorded.support.replace('benefit year: 2027','benefit year: 2026')};
assert.equal(model(wrongYear,letterFacts(wrongYear)).medical,null);
assert.equal(model(p,letterFacts(p)),null);
const payOnly={...p,support:'Legal employer: Verified Sample Employer\nLetter effective date: 2027-01-01'};
assert.equal(model(payOnly,letterFacts(payOnly)).medical,null);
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
assert.ok(all(mounted).some(el=>el.textContent==='Employer medical share (50%)'));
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
assert.ok(content.some(text=>text.includes('the company pays 50% of the premium')));
assert.ok(content.every(text=>!text.includes('mployer medical share')));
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
console.log('PASS: independent benefits status, no required source field, and Cancel resets state');

// The maximum match shows for everyone except those known not to take part.
const hourly={...recorded,basis:'hourly',decision:{...recorded.decision,new_base:32.59}};
const letterOf=(person,options)=>all(ui.SiloPayLetter.mount(person,async()=>person,null,options)).find(el=>el.className==='opr-letter-page');
const said=(person,options)=>all(letterOf(person,options)).map(el=>el.textContent);
assert.ok(said(hourly).includes('$2,711.49') && said(hourly).includes('Maximum annual 401(k) match · 2,080 hours'));
assert.ok(said(recorded).includes('$2,060.00') && said(recorded).includes('Maximum annual 401(k) match'));
for(const status of ['Not eligible','Not participating'])
  assert.ok(said({...hourly,support:hourly.support+'\nLetter 401(k) participation: '+status}).every(t=>!t.includes('Maximum annual')));
assert.ok(all(ui.SiloPayLetter.mount(p,async()=>p)).some(el=>el.textContent.startsWith('Not ready to print')));
console.log('PASS: hourly and salaried maximum match, left out for known exclusions');

const participating={...hourly,support:hourly.support+'\nLetter 401(k) participation: Participating'};
const optedOut={...hourly,support:hourly.support+'\nLetter 401(k) participation: Not participating'};
assert.equal(sameLetterFacts(participating,optedOut),false);
assert.equal(sameLetterFacts(participating,hourly),false);
let printedPdf=[];
ui.print=()=>{ printedPdf=all(doc.body.children.at(-1)).map(n=>n.textContent); };
const final=ui.SiloPayLetter.mount(participating,async()=>participating);
const finalLetter=all(final).find(el=>el.className==='opr-letter-page');
assert.ok(all(finalLetter).some(el=>el.textContent==='Maximum annual 401(k) match · 2,080 hours'));
assert.ok(all(finalLetter).some(el=>el.textContent==='$2,711.49'));
await all(final).find(el=>el.tag==='button').onclick();
assert.ok(printedPdf.includes('$2,711.49'));
printedPdf=[];
const changed=ui.SiloPayLetter.mount(participating,async()=>optedOut);
await all(changed).find(el=>el.tag==='button').onclick();
assert.deepEqual(printedPdf,[]);
const salaryParticipant={...recorded,support:recorded.support+'\nLetter 401(k) participation: Participating'};
const salaryLetter=all(ui.SiloPayLetter.mount(salaryParticipant,async()=>salaryParticipant)).find(el=>el.className==='opr-letter-page');
assert.ok(all(salaryLetter).some(el=>el.textContent==='$2,060.00'));
assert.ok(all(salaryLetter).every(el=>!el.textContent.includes('2,080 hours')));
console.log('PASS: participant PDF shows estimates for hourly and salaried pay; an updated election prevents printing stale figures');

// A saved letter: its own words, terms and switches.
const template={...DEFAULT_LETTER,version:2,medical_share:75.5,match_percent:3,show_other:true,
  title:'[Year] letter for [Full name]',opening:'Hi [First name],\nYou are our [Job title].\n\n<b>Second</b> block',signoff:'[Employer] $& team'};
const lines=[{benefit:'Medical',status:'enrolled',cents:999},{benefit:'Dental',status:'enrolled',cents:12000},{benefit:'Vision',status:'enrolled',cents:3000},{benefit:'Life',status:'declined',cents:0}];
const own=said(recorded,{letter:template,linesOf:()=>lines});
for(const text of ['2027 letter for A Sample','Hi A,','You are our Example.','<b>Second</b> block','Verified Sample Employer $& team',
  'Employer medical share (75.5%)','$377.51','Employee medical share (24.5%)','$122.50','Maximum annual 401(k) match','$1,545.00',
  'Employer dental and vision','$150.00','Employer benefits, up to','$2,072.51','Total, up to','$53,572.51'])
  assert.ok(own.includes(text),text);
assert.ok(own.some(t=>t.includes('up to 3%')) && own.some(t=>t.includes('pays 75.5% of the premium')));
// Totals need a file for this person and a settled medical choice, never a guess.
const totals=(person,options)=>said(person,options).includes('Total Compensation');
assert.equal(totals(recorded,{letter:template}),false);
assert.equal(totals(withNoElection,{letter:template,linesOf:()=>lines}),false);
const noMedical={...recorded,support:recorded.support.replace('enrollment: Confirmed','enrollment: Not participating')};
assert.ok(said(noMedical,{letter:template,linesOf:()=>lines}).includes('$1,695.00'));
assert.equal(totals(recorded,{letter:{...template,show_total:false},linesOf:()=>lines}),false);
assert.ok(!said(recorded,{letter:{...template,show_other:false},linesOf:()=>lines}).includes('Employer dental and vision'));
assert.ok(said(recorded,{linesOf:()=>lines}).includes('Total Compensation'),'the built-in letter shows it too');
// A blank term takes its sentence and rows with it.
const blank=said(recorded,{letter:{...template,medical_share:null,match_percent:null},linesOf:()=>lines});
assert.ok(blank.every(t=>!/medical share|401\(k\)|premium|Total/i.test(t)) && blank.includes('$150.00'));
// A blank maximum alone is unknown, so no total. A stated 0% and a known exclusion are not.
const total=(person,percent)=>{const t=said(person,{letter:{...template,match_percent:percent},linesOf:()=>lines});return t.includes('Total Compensation')?t[t.indexOf('Employer benefits, up to')+1]:null;};
const outOfPlan={...recorded,support:recorded.support+'\nLetter 401(k) participation: Not eligible'};
assert.deepEqual([total(recorded,null),total(recorded,0),total(outOfPlan,null)],[null,'$527.51','$527.51']);
assert.ok(said(recorded,{letter:{...template,match_percent:0},linesOf:()=>lines}).every(t=>!t.includes('Maximum annual')));
assert.deepEqual(terms(null,2028),{share:null,match:null});assert.deepEqual(terms(null,2027),{share:50,match:4});
assert.deepEqual(terms({...template,match_percent:0},2028),{share:75.5,match:0});
assert.deepEqual(unknownFields({...DEFAULT_LETTER,closing:'[Frist name] [Year]'}),['Frist name']);
const untitled={...recorded,position:''};
const held=ui.SiloPayLetter.mount(untitled,async()=>untitled,null,{letter:template});
assert.equal(all(held).find(el=>el.tag==='button').disabled,true);
assert.ok(all(held).some(el=>el.textContent.includes('uses a job title')));
assert.equal(sameLetterFacts({...recorded,benefits:[1]},{...recorded,benefits:[2]}),false,'costs that moved stop a print');
assert.deepEqual(['DANA WHITLOCK','MARY-ANN FERN','JJ FERN','Fern, Theo A','Kate McFern','JJ FERN, III','DANA FERN, JR.','FERN, JJ III'].map(ui.SiloPayLetter.firstName),['Dana','Mary-Ann','JJ','Theo','Kate','JJ','Dana','JJ']);
const names={'DANA WHITLOCK':'Dana Whitlock',"MARY-ANN O'FERN":"Mary-Ann O'Fern",'JJ MCFERN III':'JJ McFern III','THEO DE LA FERN JR':'Theo De La Fern Jr','ANA NG':'Ana Ng','MACY FERN':'Macy Fern','FERN, JJ':'Fern, JJ','FERN,JJ':'Fern, JJ','JJ FERN, III':'JJ Fern, III','DANA FERN, JR.':'Dana Fern, Jr.','FERN, JJ III':'Fern, JJ III','FERN JR., JJ':'Fern Jr., JJ','NG, THEO A':'Ng, Theo A','Anna DeFern':'Anna DeFern','THEO A. FERN':'Theo A. Fern'};
for(const [stored,printed] of Object.entries(names))assert.equal(ui.SiloPayLetter.fullName(stored),printed);
for(const [stored,printed] of [['FERN, JJ','Fern, JJ'],['JJ FERN, III','JJ Fern, III']]){
  const initialed=said({...recorded,name:stored},{letter:template});
  assert.ok(initialed.includes('2027 letter for '+printed) && initialed.includes('Hi JJ,'),stored);
}
assert.ok(said({...recorded,name:'DANA WHITLOCK'},{letter:template}).includes('2027 letter for Dana Whitlock'));
const undecided={...recorded,decision:null}, page=stubNode('article');
ui.SiloPayLetter.preview(page,undecided,template,lines);
assert.ok(all(page).some(el=>el.textContent==='Base pay (unchanged)'));
console.log('PASS: saved wording, terms, switches, honest totals and blocked prints');

Function('window','document',readFileSync(new URL('../../v2/owner-pay-letter-tab.js',import.meta.url),'utf8'))(ui,doc);
const tab=ui.SiloPayLetterTab;
const first=tab.editable(null,2027);
assert.deepEqual([first.medical_share,first.match_percent,first.show_total,first.show_other],[50,4,true,false]);
assert.deepEqual(Object.keys(first).sort(),['benefits','closing','match_percent','medical','medical_share','opening','retirement','show_other','show_total','signoff','title']);
assert.equal(tab.problem(first),'');
for(const [change,why] of [[{title:' '},'title'],[{opening:'\n'},'opening'],[{closing:'[Frist name]'},'[Frist name]'],[{medical_share:101},'0 to 100'],[{match_percent:NaN},'0 to 100'],[{match_percent:1.005},'0 to 100']])
  assert.ok(tab.problem({...first,...change}).includes(why),why);
assert.equal(tab.problem({...first,medical_share:null,match_percent:4.35}),'');
let kept,sent=[],versions=[],answer='Someone else saved this letter.';
const open=(draft=null,letter=template)=>tab.mount({letter,draft,year:2027,people:[recorded,undecided],person:'person',linesOf:()=>lines,branding:null,
  changed:d=>{kept=d;},save:async(c,v)=>{sent.push(c);versions.push(v);return answer;}});
let ed=open();const get=(tag,i=0)=>all(ed).filter(el=>el.tag===tag)[i];
const buttonNamed=t=>all(ed).find(el=>el.tag==='button' && el.textContent===t);
assert.equal(buttonNamed('Save letter').disabled,true);assert.equal(kept,null);
const title=get('textarea');title.value='New title';title.oninput();
assert.deepEqual([kept.content.title,kept.version],['New title',2]);assert.ok(all(ed).some(el=>el.tag==='h2' && el.textContent==='New title'));
await get('form').onsubmit({preventDefault(){}});
assert.equal(sent[0].title,'New title');assert.equal('version' in sent[0],false);
assert.ok(all(ed).some(el=>el.textContent==='Someone else saved this letter.'));assert.deepEqual(versions,[2]);assert.equal(kept.content.title,'New title','a refused save keeps the draft');
ed=open(kept);assert.equal(get('textarea').value,'New title');
buttonNamed('Discard changes').onclick();assert.equal(kept,null);assert.equal(get('textarea').value,template.title);
title.value='x';const bad=get('textarea');bad.value='[Nope]';bad.oninput();
assert.equal(buttonNamed('Save letter').disabled,true);await get('form').onsubmit({preventDefault(){}});assert.equal(sent.length,1);
// Someone saves version 3 and the page refreshes: the version 2 draft is held, never sent as version 3.
ed=open({version:2,content:{...tab.editable(template,2027),title:'Mine'}},{...template,version:3,title:'Theirs'});
assert.equal(get('textarea').value,'Mine');assert.equal(buttonNamed('Save letter').disabled,true);
assert.ok(all(ed).some(el=>el.textContent.startsWith('Someone else saved this letter')));assert.equal(kept.version,2);
await get('form').onsubmit({preventDefault(){}});assert.equal(sent.length,1);
const mine=get('textarea');mine.value='Mine again';mine.oninput();assert.equal(kept.version,2,'more typing does not rebase it');
buttonNamed('Discard changes').onclick();assert.equal(get('textarea').value,'Theirs');
mine.value='After';mine.oninput();await get('form').onsubmit({preventDefault(){}});assert.deepEqual(versions,[2,3]);
console.log('PASS: Letter tab drafts, checks, save, refusal and discard');
