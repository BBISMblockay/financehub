import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src=readFileSync(new URL('../../v2/owner-pay-review.js',import.meta.url),'utf8');
const stop=src.indexOf("  if(!cfg.SUPABASE_URL||!cfg.SUPABASE_ANON_KEY");
assert.ok(stop>0,'bootstrap seam');
const api=Function('window','return '+src.slice(0,stop)+"return {supportDetails,nativeAvatarUrl,rosterDepartment,filterFixtures:(people,basis,dept)=>{payBasisFilter=basis;departmentFilter=dept;return people.filter(inReviewList);}};})();")({location:{search:''}});

const a = {
  basis:'salary', base:90000, market_low:50000, market_mid:70000, target:70000,
  position:'Finance Analyst',
  support:['Review band: P25 to <P50','Match basis: Exact title','Paycom location: Headquarters',
    'Workbook notes: Review the position.','Scope includes accounting.','Market P10: $42,000.00/yr',
    'Market P75: $82,000.00/yr','Market P90: $100,000.00/yr','125% of P50: $87,500.00/yr',
    'Phase 1 increase: $0.00/yr','Source: Synthetic salary row','Department: Finance'].join('\n')
};
const b={basis:'hourly',position:'Warehouse Associate',market_low:16.75,market_mid:20.25,department:'Operations',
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
assert.equal(api.rosterDepartment({position:'Director of Finance',support:'Paycom location: HQ'}),'');
assert.deepEqual(api.filterFixtures([a,b,{basis:'hourly'}],'hourly','department:Operations'),[b]);
assert.deepEqual(api.filterFixtures([a,b,{basis:'hourly'}],'','missing:'),[{basis:'hourly'}]);
const origin='https://silo-fixture.invalid';
const own=origin+'/storage/v1/object/public/avatars/12345678-0000-4000-8000-000000000001/avatar.jpg';
assert.equal(api.nativeAvatarUrl(own,origin),own);
for(const suffix of ['?v=12345678','?t=9'])assert.equal(api.nativeAvatarUrl(own+suffix,origin),own+suffix);
for(const url of [own+'?t=123&x=1',own+'?token=signed', own+'#x', own.replace('/avatars/','/private/'), own.replace(origin,'https://remote.invalid')])
  assert.equal(api.nativeAvatarUrl(url,origin),null);
console.log('PASS: benchmark range, notes, filtering and native avatar restrictions');
