import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src=readFileSync(new URL('../../v2/owner-pay-review.js',import.meta.url),'utf8');
const stop=src.indexOf("  if(!cfg.SUPABASE_URL||!cfg.SUPABASE_ANON_KEY");
assert.ok(stop>0,'bootstrap seam');
const api=Function('window','return '+src.slice(0,stop)+"return {supportDetails,marketPresentation,nativeAvatarUrl,rosterDepartment,rosterEmployer,performanceReviewStatus,recommendationFor,filterFixtures:(people,basis,dept,employer='',location='')=>{payBasisFilter=basis;departmentFilter=dept;employerFilter=employer;locationFilter=location;return people.filter(inReviewList);}};})();")({location:{search:''}});

const a = {
  basis:'salary', base:90000, market_low:50000, market_mid:70000, target:70000,
  position:'Finance Analyst',
  support:['Review band: P25 to <P50','Match basis: Exact title','Paycom location: Headquarters',
    'Workbook notes: Review the position.','Scope includes accounting.','Market P10: $42,000.00/yr',
    'Market P75: $82,000.00/yr','Market P90: $100,000.00/yr','125% of P50: $87,500.00/yr',
    'Phase 1 increase: $0.00/yr','Source: Synthetic salary row','Job function: Finance'].join('\n')
};
const b={basis:'hourly',position:'Warehouse Associate',market_low:16.75,market_mid:20.25,job_function:'Operations',
  support:'Market P75: $24.00/hr\nMarket occupation: Warehouse\nJob notes: Seasonal opening'};
const details=api.supportDetails(a);
assert.deepEqual(details.market,[[10,'$42,000.00'],[25,'$50,000'],[50,'$70,000'],[75,'$82,000.00'],[90,'$100,000.00']]);
assert.equal(details.fields.get('Job notes'),'Review the position.\nScope includes accounting.');
assert.equal(details.fields.has('Review band'),false);
assert.equal(details.fields.get('125% of P50'),'$87,500.00/yr');
assert.equal(details.fields.get('Phase 1 increase'),'$0.00/yr');
assert.equal(api.supportDetails(b).market[0][1],'$16.75');
assert.equal(api.supportDetails(b).market.at(-1)[1],'—');
assert.equal(api.rosterDepartment(a),'Finance');
assert.equal(api.rosterDepartment(b),'Operations');
assert.equal(api.rosterDepartment({position:'Director of Finance',support:'Department: 1000\nPaycom location: HQ'}),'');
assert.deepEqual(api.filterFixtures([a,b,{basis:'hourly'}],'hourly','department:Operations'),[b]);
assert.deepEqual(api.filterFixtures([a,b,{basis:'hourly'}],'','missing:'),[{basis:'hourly'}]);
const origin='https://silo-fixture.invalid';
const own=origin+'/storage/v1/object/public/avatars/12345678-0000-4000-8000-000000000001/avatar.jpg';
assert.equal(api.nativeAvatarUrl(own,origin),own);
for(const suffix of ['?v=12345678','?t=9'])assert.equal(api.nativeAvatarUrl(own+suffix,origin),own+suffix);
for(const url of [own+'?t=123&x=1',own+'?token=signed', own+'#x', own.replace('/avatars/','/private/'), own.replace(origin,'https://remote.invalid')])
  assert.equal(api.nativeAvatarUrl(url,origin),null);
console.log('PASS: benchmark range, notes, filtering and native avatar restrictions');

const company = '70000000-0000-4000-8000-000000000001';
const viewer = '70000000-0000-4000-8000-000000000002';
const emp = '70000000-0000-4000-8000-000000000003';
const review = '70000000-0000-4000-8000-000000000004';
const finished={id:review,status:'finished'};
const draft={id:'70000000-0000-4000-8000-000000000005',status:'draft'};
const sent={id:'70000000-0000-4000-8000-000000000006',status:'sent'};
const employee={id:emp,name:'Sample Name'};
function clientFixture(role='owner',employees=[employee],complete=finished,incomplete=null) {
  const calls=[];
  return {calls,from(table){calls.push(['from',table]);
    let pending=false;
    const query={then(onResolve,onReject){
      const data=table==='profiles'?{role}:table==='employees'?employees:pending?incomplete:complete;
      return Promise.resolve({data,error:null}).then(onResolve,onReject);
    }};
    for (const method of ['select','eq','in','ilike','limit','order','maybeSingle']) query[method]=(...args)=>{
      if(method==='in') pending=true;
      calls.push([table,method,...args]);return query;
    };
    return query;
  }};
}
const c=clientFixture('owner',[{id:emp,name:'  sAmple 100%  NAME '},{id:viewer,name:'Other Sample 100% Name'}],finished,draft);
assert.deepEqual(await api.performanceReviewStatus(c,company,viewer,'Sample 100% Name'),{state:'found',completed:finished,outstanding:draft});
assert.ok(c.calls.some(x=>x[0]==='employees' && x[1]==='ilike' && x[3]==='%sample%100\\%%name%'));
assert.ok(c.calls.some(x=>x[0]==='reviews' && x[1]==='eq' && x[2]==='status' && x[3]==='finished'));
assert.equal(c.calls.filter(x=>x[0]==='reviews' && x[1]==='eq' && x[2]==='company_entity_id' && x[3]===company).length,2);
for(const [client,state] of [
  [clientFixture('manager'),'unavailable'],
  [clientFixture('owner',[]),'unmatched'],
  [clientFixture('owner',[employee,{id:viewer,name:'sample  NAME'}]),'ambiguous']
]){
  assert.deepEqual(await api.performanceReviewStatus(client,company,viewer,'Sample Name'),{state});
  assert.ok(!client.calls.some(x=>x[0]==='from' && x[1]==='reviews'));
}
assert.deepEqual(await api.performanceReviewStatus(clientFixture('executive',[employee],null),company,viewer,'Sample Name'),{state:'missing',completed:null,outstanding:null});
assert.deepEqual(await api.performanceReviewStatus(clientFixture('executive',[employee],null,sent),company,viewer,'Sample Name'),{state:'found',completed:null,outstanding:sent});
assert.equal(api.supportDetails({support:'Market occupation: Cashiers'}).fields.get('Market research job title'),'Cashiers');
console.log('PASS: review states preserve role, company scope and normalized name ambiguity checks');

const employerFixtures=[
  {basis:'salary',support:'Job function: Finance\nLegal employer: Baseballism Inc.'},
  {basis:'salary',support:'Job function: Finance\nLegal employer: Washington Park Ventures, LLC'},
  {basis:'hourly',support:'Paycom location: Washington Park Ventures'}
];
assert.equal(api.rosterEmployer(employerFixtures[2]),'');
assert.equal(api.rosterEmployer(employerFixtures[1]),'Washington Park Ventures, LLC');
assert.deepEqual(api.filterFixtures(employerFixtures,'salary','department:Finance','employer:Baseballism Inc.'),[employerFixtures[0]]);
assert.deepEqual(api.filterFixtures(employerFixtures,'','','missing:'),[employerFixtures[2]]);
const locationFixtures=[
  {...employerFixtures[0],location:' Portland '},
  {...employerFixtures[0],location:'Seattle'},
  {...employerFixtures[1],location:'Portland'},
  {...employerFixtures[0],location:' '},
];
assert.deepEqual(api.filterFixtures(locationFixtures,'salary','department:Finance','employer:Baseballism Inc.','location:Portland'),[locationFixtures[0]]);
assert.deepEqual(api.filterFixtures(locationFixtures,'','','','missing:'),[locationFixtures[3]]);
assert.deepEqual(api.filterFixtures(locationFixtures,'','','','location:Portland'),[locationFixtures[0],locationFixtures[2]]);
assert.deepEqual(api.filterFixtures(locationFixtures,'','','',''),locationFixtures);
console.log('PASS: roster location composes with other filters and supports missing locations');
console.log('PASS: legal employer is distinct from Paycom location and composes with other filters');

const pdfSource=readFileSync(new URL('../../v2/owner-pay-performance-pdf.js',import.meta.url),'utf8');
const pdfWindow={};
const drawn=[];
const canvasContext={
  fillRect(){},
  fillText(text){drawn.push(text);},
  measureText(text){return {width:text.length*10};},
};
const pdfDoc={createElement(tag){
  assert.equal(tag,'canvas');
  return {getContext:()=>canvasContext,toBlob:done=>done(new Blob([new Uint8Array([255,216,255,217])],{type:'image/jpeg'}))};
}};
Function('window','document',pdfSource)(pdfWindow,pdfDoc);
const pdf=pdfWindow.SiloPerformancePdf;
let docCalls=[];
const mockPdfDb={from(table){
  const rows={
    reviews:{id:review,employee_id:emp,template_id:review,status:'draft',employees:{name:'Sample Person'},employee_signed_name:'Do not show'},
    review_template_questions:[{id:'prompt',label:'Sample prompt',kind:'text'}],
    review_answers:[{question_id:'prompt',value:{text:'Sample text'}}],
    employee_goals:[],
  };
  const q={then:(ok,no)=>Promise.resolve({error:null,data:rows[table]}).then(ok,no)};
  for(const method of ['select','eq','order','maybeSingle'])q[method]=(...values)=>{docCalls.push([table,method,...values]);return q;};
  return q;
}};
assert.equal(await pdf.readReview(mockPdfDb,company,review,'sent'),null);
assert.equal(docCalls.length,0);
assert.equal(await pdf.readReview(mockPdfDb,company,review,'finished'),null);
const pdfData=await pdf.readReview(mockPdfDb,company,review,'draft');
assert.ok(docCalls.some(c=>c[0]==='reviews' && c[2]==='status' && c[3]==='draft'));
assert.ok(docCalls.every(c=>!c.join(' ').includes('private_notes')));
const draftLines=pdf.documentLines(pdfData);
assert.ok(draftLines.some(x=>x.text==='Draft performance review'));
assert.ok(draftLines.some(x=>x.text==='Sample text'));
assert.ok(draftLines.every(x=>!x.text.includes('Do not show')));
const pages=await pdf.renderPages(Array.from({length:90},()=>({text:'Synthetic answer',kind:'body'})),true);
assert.ok(pages.length>1);
assert.equal(drawn.filter(t=>t==='DRAFT / NOT COMPLETED').length,pages.length);
const draftBlob=pdf.packPdf(pages);
assert.equal(draftBlob.type,'application/pdf');
assert.equal(await draftBlob.slice(0,8).text(),'%PDF-1.4');
console.log('PASS: draft-only PDF access, no signature display and draft label on every page');

const salary={basis:'salary',base:60000,market_low:63000,market_mid:90000,cpi_base:62220,floor_base:62500,option_base:71000,target:90000};
assert.deepEqual(api.recommendationFor(salary),{value:'$62,500',detail:'Phase 1 · staged move toward market floor'});
assert.deepEqual(api.recommendationFor({...salary,decision:{new_base:72000,choice:'custom'}}),api.recommendationFor(salary),'saved decision is not used as a suggestion');
assert.deepEqual(api.recommendationFor({...salary,existing_base:67500}),{value:'$67,500',detail:'Workbook proposal · not approved'});
assert.equal(api.recommendationFor({basis:'hourly',base:20,existing_base:21.25}).value,'$21.25/hr');
assert.equal(api.recommendationFor({...salary,existing_base:55000}).value,'$62,500','cannot propose a below-base option');
assert.equal(api.recommendationFor({...salary,existing_base:67500,verify_active:true}).detail,'If active · Workbook proposal · not approved');
assert.equal(api.recommendationFor({...salary,existing_base:67500,verify_active:true,decision:{confirmed_active:true}}).value,'$67,500');
assert.deepEqual(api.recommendationFor({...salary,market_low:55000}),{value:'$71,000',detail:'Phase 2 · workbook market adjustment'});
assert.deepEqual(api.recommendationFor({...salary,target:59800}),{value:'$62,220',detail:'CPI only · no market catch-up needed'});
assert.deepEqual(api.recommendationFor({...salary,target:60000}),{value:'$62,220',detail:'CPI only · no market catch-up needed'});
assert.deepEqual(api.recommendationFor({...salary,target:59800,cpi_base:null}),{value:'$60,000',detail:'Keep base · no supported adjustment on file'});
assert.equal(api.recommendationFor({...salary,floor_base:61200,existing_base:61900}).value,'$62,220');
assert.equal(api.recommendationFor({...salary,market_low:55000,option_base:62220}).detail,'CPI only · no larger supported market adjustment');
assert.deepEqual(api.recommendationFor({...salary,floor_base:64000,option_base:95000}),{value:'$62,220',detail:'CPI only · no larger supported market adjustment'});
assert.deepEqual(api.recommendationFor({basis:'hourly',base:20,cpi_base:20.74,verify_active:true}),{value:'$20.74/hr',detail:'If active · CPI only · no market target on file'});
assert.deepEqual(api.recommendationFor({...salary,position:'Store Manager',support:'Market research job title: First-Line Supervisors of Retail Sales Workers (BLS 41-1011)'}),{value:'$62,220',detail:'CPI only · no role-specific market target'});
assert.equal(api.recommendationFor({basis:'hourly',base:null,cpi_base:22}).value,'Not set');
console.log('PASS: suggested pay reuses workbook phases, keeps CPI separate, checks activity, and excludes broad-market anchors');

const navFixture=Function('window','document','return '+src.slice(0,stop)+
  'return (rows,selected)=>{review={people:rows};personIndex=selected;return personNavigation();};})();')(
    {location:{search:''}},{createElement(tag){return {tag,children:[],append(...nodes){this.children.push(...nodes);},setAttribute(k,v){this[k]=v;}};}}
  );
const people=[{basis:'salary'},{basis:'hourly'}];
assert.equal(navFixture(people,0)['aria-label'],'Person navigation');
assert.deepEqual(navFixture(people,0).children.map(b=>[b.textContent,b.disabled]),[['Previous',true],['Next',false]]);
assert.deepEqual(navFixture(people,1).children.map(b=>[b.textContent,b.disabled]),[['Previous',false],['Next',true]]);
// Benefits support the decision: below the market range, and the import button leaves once a file is saved.
const support=src.slice(src.indexOf('function drawSupport('));
assert.match(support,/support\.append\(band\);\s*if\(total\)support\.append\(total\);/);
assert.doesNotMatch(src,/Employer benefits \/ yr|support\.append\(section\);\s*return chosen/);
assert.match(src,/id\('import-benefits'\)\.hidden = !canImportBenefits\(\) \|\| Boolean\(review\.benefits_import\)/);
assert.match(src,/if\(canImportBenefits\(\)\)\{\s*const replace=/);
assert.ok(src.indexOf("controls.append(node('span',(personIndex+1)")<src.indexOf('drawSupport(p,support,total);'));
console.log('PASS: person navigation stays in the header and handles first/last rows');

// Synthetic evidence covers different source shapes without any employee identifiers.
function retailEvidence(basis, match, title='Store Manager', occupation='First-Line Supervisors of Retail Sales Workers (BLS 41-1011)'){
  const fixture={basis,position:title,market_low:40000,market_mid:50000,
    support:'Market research job title: '+occupation+'\nMatch basis: '+match+'\nMarket P75: $60,000\nMarket P90: $78,000'};
  return {fixture,header:api.marketPresentation(fixture)};
}
for(const prefix of ['Posted base range','Posted specialty base range','Posted apparel base range']){
  const {fixture,header}=retailEvidence('salary',prefix+': $64,000-$74,000/year (Sample apparel store). Cross-check: $81,000-$94,000/year.');
  assert.deepEqual(header,{broadRetail:true,peerRange:'$64,000–$74,000',peerDetail:'Sample apparel store · per year'});
  assert.equal(api.supportDetails(fixture).market.find(([p])=>p===50)[1],'$50,000');
}
const {header:regional}=retailEvidence('salary','Regional apparel posting: $28.00-$36.00/hr ($58,240-$74,880 annualized at 2,080 regular hours; no overtime).');
assert.equal(regional.peerRange,'$58,240–$74,880');
assert.match(regional.peerDetail,/Regional posting/);
const {header:assistantOnly}=retailEvidence('hourly','Reference only: $27-$29/hr (Sample company, Assistant Store Manager).');
assert.equal(assistantOnly.peerRange,'Not established');
assert.equal(assistantOnly.peerDetail,'Assistant-level posting only');
assert.equal(retailEvidence('salary','Exact role percentile survey','Store Manager','Store Managers, matched specialty survey').header.broadRetail,false);
assert.equal(api.marketPresentation(a).broadRetail,false);
assert.match(src,/Broad retail survey percentiles \(BLS\)/);
assert.match(src,/stat\(strip,'Role-specific median','Not established'\)/);
console.log('PASS: store-manager postings are distinct from broad survey percentiles, across all evidence shapes');
