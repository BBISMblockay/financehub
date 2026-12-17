import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src=readFileSync(new URL('../../v2/owner-pay-review.js',import.meta.url),'utf8');
const stop=src.indexOf("  if(!cfg.SUPABASE_URL||!cfg.SUPABASE_ANON_KEY");
assert.ok(stop>0,'bootstrap seam');
const api=Function('window','return '+src.slice(0,stop)+"return {supportDetails,nativeAvatarUrl,rosterDepartment,rosterEmployer,lastFinishedReview,filterFixtures:(people,basis,dept,employer='')=>{payBasisFilter=basis;departmentFilter=dept;employerFilter=employer;return people.filter(inReviewList);}};})();")({location:{search:''}});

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
function clientFixture(role='owner',employees=[{id:emp}],result={id:review}) {
  const calls=[];
  return {calls,from(table){calls.push(['from',table]);
    const value={data:table==='profiles'?{role}:table==='employees'?employees:result,error:null};
    const query={then(onResolve,onReject){return Promise.resolve(value).then(onResolve,onReject);}};
    for (const method of ['select','eq','ilike','limit','order','maybeSingle']) query[method]=(...args)=>{
      calls.push([table,method,...args]);return query;
    };
    return query;
  }};
}
const c=clientFixture();
assert.equal(await api.lastFinishedReview(c,company,viewer,'Sample 100% Name'),review);
assert.ok(c.calls.some(x=>x[0]==='employees' && x[1]==='ilike' && x[3]==='Sample 100\\% Name'));
assert.ok(c.calls.some(x=>x[0]==='reviews' && x[1]==='eq' && x[2]==='status' && x[3]==='finished'));
assert.ok(c.calls.some(x=>x[0]==='reviews' && x[1]==='eq' && x[2]==='company_entity_id' && x[3]===company));
for(const c of [clientFixture('manager'),clientFixture('owner',[]),clientFixture('owner',[{id:emp},{id:viewer}])]){
  assert.equal(await api.lastFinishedReview(c,company,viewer,'Sample Name'),null);
  assert.ok(!c.calls.some(x=>x[0]==='from' && x[1]==='reviews'));
}
assert.equal(await api.lastFinishedReview(clientFixture('executive',[{id:emp}],null),company,viewer,'Sample Name'),null);
assert.equal(api.supportDetails({support:'Market occupation: Cashiers'}).fields.get('Market research job title'),'Cashiers');
console.log('PASS: completed review links preserve role, scope and ambiguity checks');

const employerFixtures=[
  {basis:'salary',support:'Job function: Finance\nLegal employer: Baseballism Inc.'},
  {basis:'salary',support:'Job function: Finance\nLegal employer: Washington Park Ventures, LLC'},
  {basis:'hourly',support:'Paycom location: Washington Park Ventures'}
];
assert.equal(api.rosterEmployer(employerFixtures[2]),'');
assert.equal(api.rosterEmployer(employerFixtures[1]),'Washington Park Ventures, LLC');
assert.deepEqual(api.filterFixtures(employerFixtures,'salary','department:Finance','employer:Baseballism Inc.'),[employerFixtures[0]]);
assert.deepEqual(api.filterFixtures(employerFixtures,'','','missing:'),[employerFixtures[2]]);
console.log('PASS: legal employer is distinct from Paycom location and composes with other filters');
