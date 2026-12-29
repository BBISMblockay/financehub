// Every name and amount here is made up.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=f=>readFileSync(new URL('../../v2/'+f,import.meta.url),'utf8');
const window={};
Function('window','document',read('owner-pay-benefits.js'))(window,{});
Function('window',read('owner-pay-letter.js'))(window);
const {parseCsv,readRows,analyze,payload}=window.SiloPayBenefits;

assert.deepEqual(parseCsv('\ufeffa,"b, ""x""\ny"\r\n1,2\n\n'),[['a','b, "x"\ny'],['1','2']]);
assert.throws(()=>parseCsv('a,"b'),/cut off/);
assert.throws(()=>readRows('First Name,Last Name\nA,B'),/Missing column: Relationship, Benefit/);

const head=['Employee ID','Employee SSN','DOB','Relationship','First Name','Last Name','Job Title','Termination Date','Enrollment Type','Benefit','Plan',
  'Effective Date','End Date','Declined Reason','Coverage Level','Plan Monthly Cost','EE Monthly Cost','ER Monthly Cost'];
const base={'Employee SSN':'000-00-0000',DOB:'01/01/1990',Relationship:'Employee','Enrollment Type':'Open','Effective Date':'01/01/2027'};
const on=(id,first,last,benefit,ee,er,more={})=>({...base,'Employee ID':id,'First Name':first,'Last Name':last,Benefit:benefit,Plan:benefit+' plan',
  'Coverage Level':'Employee','Plan Monthly Cost':'$'+(ee+er).toFixed(2),'EE Monthly Cost':'$'+ee,'ER Monthly Cost':'$'+er,...more});
const off=(id,first,last,benefit,more={})=>({...base,'Employee ID':id,'First Name':first,'Last Name':last,Benefit:benefit,'Effective Date':'12/21/2026','Declined Reason':'Not Interested',...more});
const csv=rows=>[head,...rows.map(r=>head.map(h=>r[h]??''))].map(r=>r.map(c=>'"'+c+'"').join(',')).join('\r\n');
const people=[
  {id:'p1',name:'DANA WHITLOCK',basis:'salary'},{id:'p2',name:'KATE FERN',basis:'salary'},{id:'p3',name:'CARLA MENDES',basis:'hourly'},
  {id:'p4',name:'MARC FERN',basis:'hourly'},{id:'p5',name:"SEÁN O'DELL",basis:'salary'},{id:'p6',name:'OWEN PRATT',basis:'salary'}];
const rows=[
  on('1','Dana','Whitlock','Medical',250,250.5),
  on('1','Dana','Whitlock','Medical',100,150,{'Enrollment Type':'Current','Effective Date':'01/01/2026'}), // this year: not counted
  {...on('1','Kid','Whitlock','Medical',0,0),Relationship:'Child','EE Monthly Cost':'','ER Monthly Cost':''},
  on('1','Dana','Whitlock','Dental',5,10,{'Effective Date':'07/01/2027'}),
  on('1','Dana','Whitlock','Voluntary Life',9,0),                                                    // employee pays all: left out
  {...on('1','Dana','Whitlock','Health Account',0,0),'Plan Monthly Cost':'','EE Monthly Cost':'','ER Monthly Cost':''},
  on('2','Katherine','Fern','Medical',250,250),
  off('3','Carla','Mendes','Medical'), off('3','Carla','Mendes','Vision',{Plan:'Vision plan','Effective Date':'01/01/2027'}),
  on('5','Sean','ODell','Vision',1,2), on('7','Rosa','Kessler','Medical',250,250,{'Job Title':'Associate'}),
  on('8','Gone','Person','Medical',250,250,{'Termination Date':'10/01/2026','Effective Date':'01/01/2026','Enrollment Type':'Current'}),
];
const parsed=readRows(csv(rows));
assert.ok(!JSON.stringify(parsed).includes('000-00-0000') && !JSON.stringify(parsed).includes('1990'),'identifiers are dropped while reading');
const r=analyze(parsed,people,2027);
assert.deepEqual(r.matched.map(m=>[m.person.id,m.file.name]),[['p1','Dana Whitlock'],['p3','Carla Mendes'],['p5','Sean ODell']]);
assert.deepEqual(r.matched[0].file.benefits,[
  {benefit:'Medical',status:'enrolled',plan:'Medical plan',months:12,employee_monthly:250,employer_monthly:250.5,tier:'Employee'},
  {benefit:'Dental',status:'enrolled',plan:'Dental plan',months:6,employee_monthly:5,employer_monthly:10,tier:'Employee'}]);
assert.deepEqual(r.matched[1].file.benefits,[{benefit:'Medical',status:'declined'},{benefit:'Vision',status:'declined'}],'a plan name on a declined row is not coverage');
assert.deepEqual(r.confirm.map(c=>[c.file.name,c.suggested,c.options.map(p=>p.id)]),[['Katherine Fern','p2',['p2']]]);
assert.deepEqual(r.outside.map(f=>[f.name,f.job]),[['Rosa Kessler','Associate']]);
assert.deepEqual(r.uncosted,['Health Account']);assert.equal(r.ended,1);
assert.deepEqual(payload(r,['p2']).map(x=>x.person),['p1','p3','p5','p2']);
assert.deepEqual(payload(r,['']).map(x=>x.person),['p1','p3','p5']);
const sent=new Set(payload(r,['p2']).flatMap(x=>[...Object.keys(x),...x.benefits.flatMap(b=>Object.keys(b))]));
assert.deepEqual([...sent].sort(),['benefit','benefits','employee_monthly','employer_monthly','months','person','plan','status','tier']);
assert.ok(!/Dana|Fern|Associate/.test(JSON.stringify(payload(r,['p2']))),'names and job titles are not sent');
console.log('PASS: one election per person, dependents and last year left out, only allowed fields leave the browser');

const two=analyze(readRows(csv([on('1','Ann','Fern','Medical',1,2),on('2','Al','Fern','Medical',1,2)])),[{id:'x',name:'A Fern'}],2027);
assert.deepEqual(two.confirm.map(c=>c.suggested),['x','x']);assert.equal(payload(two,['x','x']),null,'one review person cannot take two files');
const twins=analyze(readRows(csv([on('1','Ann','Fern','Medical',1,2),on('2','Ann','Fern','Medical',1,2)])),[{id:'x',name:'Ann Fern'}],2027);
assert.equal(twins.matched.length,0);assert.deepEqual(twins.confirm.map(c=>c.suggested),['',''],'same-name employees are never matched for you');
const bad=analyze(readRows(csv([on('1','Dana','Whitlock','Medical',250,250),on('1','Dana','Whitlock','Medical',300,300),
  on('3','Carla','Mendes','Medical',250,250,{'Plan Monthly Cost':'$900'}),on('6','Owen','Pratt','Medical',1,1,{'Effective Date':'01/01/2026','Enrollment Type':'Current'}),
])),people,2027);
assert.deepEqual(bad.matched.map(m=>m.file.problem),['Two Medical rows for 2027','Medical cost is incomplete','No 2027 election']);
assert.deepEqual(payload(bad,[]),[]);
assert.throws(()=>analyze(parsed,people,2029),/No 2029 costs/);
const thisYear=analyze(parsed,people,2026);
assert.equal(thisYear.matched.find(m=>m.person.id==='p1').file.benefits[0].employer_monthly,150);
assert.equal(thisYear.matched.find(m=>m.person.id==='p3').file.problem,'No 2026 election','an open-enrollment decline is not this year');
// Known vision, medical plan with no employer cost: unknown, never a decline.
const gap=analyze(readRows(csv([on('1','Dana','Whitlock','Medical',250,250),on('1','Dana','Whitlock','Vision',1,2),on('6','Owen','Pratt','Vision',1,2),
  on('6','Owen','Pratt','Medical',250,0,{'ER Monthly Cost':'','Plan Monthly Cost':''}),on('5','Sean','ODell','Vision',1,2)])),people,2027);
assert.deepEqual(gap.matched.map(m=>[m.person.id,m.file.missing]),[['p1',[]],['p6',['Medical']],['p5',['Medical']]]);
assert.deepEqual(payload(gap,[]).find(x=>x.person==='p6').benefits.map(b=>b.benefit),['Vision']);
// Vision has a cost only for someone outside the review: it still counts as covered.
const outsider=analyze(readRows(csv([on('1','Dana','Whitlock','Medical',250,250),on('1','Dana','Whitlock','Vision',1,2,{'ER Monthly Cost':''}),
  on('7','Rosa','Kessler','Vision',1,2)])),people,2027);
assert.deepEqual([outsider.covered,outsider.matched[0].file.missing],[['Medical','Vision'],['Vision']]);
console.log('PASS: ambiguous names, double coverage, wrong costs and the wrong year are never saved silently');

const src=read('owner-pay-review.js'),stop=src.indexOf('  if(!cfg.SUPABASE_URL||!cfg.SUPABASE_ANON_KEY');
const page=Function('window','return '+src.slice(0,stop)+'return {totalComp,medicalKey,benefitCells,benefitLines,sameLetterContext,use:r=>{review=r;}};})();')({...window,location:{search:''}});
const cover=[{benefit:'Medical',status:'enrolled',plan:'M',tier:'Employee',months:12,employee_monthly:250,employer_monthly:250.5},
  {benefit:'Dental',status:'enrolled',plan:'D',months:6,employee_monthly:5,employer_monthly:10}];
const p={basis:'salary',base:100000,benefits:cover,support:'',decision:{new_base:110000}};
page.use({benefits_import:{plan_year:2027,covered:['Medical','Dental']},people:[p]});
assert.deepEqual((({base,match,benefits,total})=>({base,match,benefits,total}))(page.totalComp(p,100000)),
  {base:10000000,match:400000,benefits:300600+6000+400000,total:10000000+706600},'the maximum match counts in benefits and total, not base');
assert.equal(page.totalComp(p,110000).match,440000,'the match follows the decision');
assert.equal(page.totalComp({...p,basis:'hourly',base:20},20).base,4160000);
assert.equal(page.totalComp({...p,benefits:null},100000),null);
const note=v=>'Letter effective date: 2027-01-01\nLetter benefit year: 2027\nLetter 401(k) participation: '+v;
for(const v of ['Not participating','Not eligible'])assert.equal(page.totalComp({...p,support:note(v)},100000).match,null);
assert.equal(page.totalComp({...p,support:note('Participating')},100000).match,400000);
assert.deepEqual([p,{...p,benefits:null},{...p,benefits:[{benefit:'Medical',status:'declined'}]}].map(page.medicalKey),['enrolled','missing','declined']);
assert.deepEqual(page.benefitCells(p),['M','Employee',3006,60,0,0,4400,7466,117466,'']);
assert.deepEqual(page.benefitCells({...p,benefits:null}),Array(10).fill(''));
const visionOnly={...p,benefits:[{benefit:'Vision',status:'enrolled',plan:'V',months:12,employee_monthly:1,employer_monthly:2}]};
assert.equal(page.medicalKey(visionOnly),'missing','no medical row is not a decline');
assert.deepEqual(page.totalComp(visionOnly,100000).missing,['Medical','Dental']);
assert.deepEqual(page.benefitCells(visionOnly),['','','','',24,0,4400,4424,114424,'Medical, Dental']);
page.use({benefits_import:{plan_year:2027,covered:['Vision']},people:[visionOnly]});
assert.deepEqual(page.totalComp(visionOnly,100000).missing,['Medical'],'medical is expected even when nobody has it');
assert.deepEqual(page.totalComp({...p,benefits:[{benefit:'Medical',status:'declined'},...visionOnly.benefits]},100000).missing,[]);
const dated={...p,support:'Letter effective date: 2027-01-01'};
page.use({benefits_import:{plan_year:2027,covered:['Medical','Dental']},people:[p]});
assert.equal(page.benefitLines(dated).length,2);
assert.equal(page.benefitLines({...dated,benefits:visionOnly.benefits}),null,'a letter never totals partial costs');
page.use({benefits_import:{plan_year:2028},people:[p]});assert.equal(page.benefitLines(dated),null,'another year is not this letter');
page.use({benefits_import:{plan_year:2027,covered:['Medical','Dental']},people:[p],letter:{version:1,match_percent:3}});
assert.equal(page.totalComp(p,100000).match,300000,'the saved match sets the total');
const matchOf=(percent,person=p)=>{page.use({benefits_import:{plan_year:2027,covered:['Medical','Dental']},people:[p],letter:{version:1,match_percent:percent}});return page.totalComp(person,100000);};
assert.deepEqual(matchOf(null).missing,['401(k) match'],'a blank maximum is unknown');assert.equal(page.benefitLines(dated).length,2);
assert.deepEqual(page.benefitCells(p).slice(5),[0,'',3066,113066,'401(k) match'],'an unstated match leaves the other-benefits cost alone');
assert.deepEqual([matchOf(0).missing,matchOf(0).match],[[],0]);assert.deepEqual(matchOf(null,{...p,support:note('Not eligible')}).missing,[]);
const seen={letter:{version:2},benefits_import:{id:5}};
assert.equal(page.sameLetterContext(seen,structuredClone(seen)),true);assert.equal(page.sameLetterContext({},{letter:null,benefits_import:null}),true);
for(const other of [{...seen,letter:{version:3}},{...seen,benefits_import:{id:6}},{letter:{version:2}}])assert.equal(page.sameLetterContext(seen,other),false);
const medicalOnly={...p,benefits:[cover[0]]}, fresh={benefits_import:{plan_year:2027,covered:['Medical','Vision']}};
page.use({benefits_import:{plan_year:2027,covered:['Medical']},people:[medicalOnly]});
assert.equal(page.benefitCells(medicalOnly)[4],0);
assert.deepEqual([page.benefitCells(medicalOnly,fresh)[4],page.benefitCells(medicalOnly,fresh)[9]],['','Vision'],'an export reads its own import, not the open page');
assert.equal(page.benefitCells(medicalOnly,{...fresh,letter:{version:1,match_percent:1}})[6],1100,'and its own letter terms');
page.use({benefits_import:null});assert.equal(page.totalComp(p,100000),null);
console.log('PASS: total compensation adds employer cost and the maximum 401(k) match to base, and unknown is never zero');
