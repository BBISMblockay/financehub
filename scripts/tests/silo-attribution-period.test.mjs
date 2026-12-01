import test from 'node:test';
import assert from 'node:assert/strict';
const {periodRange,matchPeriod,PERIODS,shiftDay,QUICK_PICKS,MAX_PERIOD_DAYS,coverageNote}=await import(new URL('../../v2/silo-attribution-period.js',import.meta.url));

test('presets are inclusive day counts anchored on the newest collected day',()=>{
 // Inclusive: "Last 7 days" ending 2026-10-17 starts on the 11th, which is 7 days of data, not 8.
 assert.deepEqual(periodRange('7','2026-10-17'),{start:'2026-10-11',end:'2026-10-17'});
 assert.deepEqual(periodRange('30','2026-10-17'),{start:'2026-09-18',end:'2026-10-17'});
 // No 90-day preset: loadRows() refuses anything over 31 days (review cycle 1, finding 1).
 assert.equal(periodRange('90','2026-10-17'),null);
});
test('month presets land on real month boundaries, including across a year',()=>{
 assert.deepEqual(periodRange('mtd','2026-10-17'),{start:'2026-10-01',end:'2026-10-17'});
 assert.deepEqual(periodRange('lastmonth','2026-10-17'),{start:'2026-09-01',end:'2026-09-30'});
 // 31-day month, a 28-day February, a leap February, and the year boundary.
 assert.deepEqual(periodRange('lastmonth','2026-09-05'),{start:'2026-08-01',end:'2026-08-31'});
 assert.deepEqual(periodRange('lastmonth','2026-03-02'),{start:'2026-02-01',end:'2026-02-28'});
 assert.deepEqual(periodRange('lastmonth','2028-03-02'),{start:'2028-02-01',end:'2028-02-29'});
 assert.deepEqual(periodRange('lastmonth','2027-01-09'),{start:'2026-12-01',end:'2026-12-31'});
 assert.deepEqual(periodRange('mtd','2027-01-01'),{start:'2027-01-01',end:'2027-01-01'});
});
test('a preset that cannot be computed leaves the dates alone',()=>{
 // null means "change nothing", which is what stops Custom, and a page whose anchor is not yet
 // known, from overwriting dates that arrived in the URL.
 assert.equal(periodRange('custom','2026-10-17'),null);
 for(const bad of [undefined,null,'','2026-10','17/10/2026','today',{}])assert.equal(periodRange('30',bad),null);
 assert.equal(periodRange('nonsense','2026-10-17'),null);
});
test('the control reflects the dates it is actually showing',()=>{
 assert.equal(matchPeriod('2026-10-11','2026-10-17','2026-10-17'),'7');
 assert.equal(matchPeriod('2026-09-18','2026-10-17','2026-10-17'),'30');
 assert.equal(matchPeriod('2026-09-01','2026-09-30','2026-10-17'),'lastmonth');
 // A range nobody offers reads as Custom rather than silently claiming a preset.
 assert.equal(matchPeriod('2026-09-03','2026-10-17','2026-10-17'),'custom');
 assert.equal(matchPeriod('','','2026-10-17'),'custom');
 assert.equal(matchPeriod('2026-10-11','2026-10-17','not-a-day'),'custom');
 // Every preset round-trips, so the control and the dates can never disagree.
 for(const preset of PERIODS){
   const range=periodRange(preset,'2026-10-17');
   if(range)assert.equal(matchPeriod(range.start,range.end,'2026-10-17'),preset);
 }
});
test('day arithmetic is UTC and does not drift across a DST change',()=>{
 // Pacific springs forward on 2026-03-08. Through a local Date this lands a day early.
 assert.equal(shiftDay('2026-03-09',-1),'2026-03-08');
 assert.equal(shiftDay('2026-03-09',-7),'2026-03-02');
 assert.deepEqual(periodRange('7','2026-03-09'),{start:'2026-03-03',end:'2026-03-09'});
 assert.equal(shiftDay('2026-11-02',-1),'2026-11-01');
});

// Review cycle 1 of PR #1173, finding 1: a "Last 90 days" option was offered that loadRows()
// deterministically refused. These two tests make the page's options, this module's list and the
// loader's own limit one fact instead of three that can drift.
import {readFileSync} from 'node:fs';
import {loadRows} from '../../v2/silo-attribution-report.js';
const pageHtml=readFileSync(new URL('../../v2/silo-attribution.html',import.meta.url),'utf8');

// The Period <select> became quick-pick buttons on the shared date control (2026-12-01), so the
// options are no longer in the HTML; QUICK_PICKS is what the page builds them from. Same fact,
// same guard: every pick this module offers must be a period the loader will serve, and 'custom'
// is no longer a pick because the calendar fields are always on screen.
test('the quick picks are exactly the presets this module defines, minus custom',()=>{
 const offered=QUICK_PICKS.map(p=>p.days?String(p.days):String(p.preset));
 assert.deepEqual(offered,PERIODS.filter(p=>p!=='custom'));
 // Every pick carries a label for the button, and they are unique.
 for(const p of QUICK_PICKS)assert.ok(p.label&&p.label.length<=8,`${p.label} is not a button label`);
 assert.equal(new Set(QUICK_PICKS.map(p=>p.label)).size,QUICK_PICKS.length);
 // The page has no Period select left to drift from this list, and the dates are not hidden.
 assert.equal(/<select[^>]*id="period"/.test(pageHtml),false);
 assert.match(pageHtml,/id="rangeCtl"/);
});
test('the longest period this module names is the one the loader enforces',async()=>{
 // Through loadRows itself, not a copy of its rule: the number the bar tells the user is the
 // number the report actually serves. No control rows makes an ACCEPTED period stop at the next
 // guard, so reaching that message is what proves it was accepted.
 assert.equal(MAX_PERIOD_DAYS,31);
 const uuid='00000000-0000-0000-0000-000000000001';
 const db={from:()=>{const q={select:()=>q,eq:()=>q,gte:()=>q,lte:()=>q,order:()=>Promise.resolve({data:[],error:null})};return q;}};
 const end='2026-10-31',at=n=>new Date(Date.parse(end)-(n-1)*86400000).toISOString().slice(0,10);
 await assert.rejects(()=>loadRows(db,uuid,uuid,at(MAX_PERIOD_DAYS),end,30),/have not been backfilled/);
 await assert.rejects(()=>loadRows(db,uuid,uuid,at(MAX_PERIOD_DAYS+1),end,30),/inclusive period/);
});
test('every offered preset is a period the real loader will accept',async()=>{
 const uuid='00000000-0000-0000-0000-000000000001';
 for(const preset of PERIODS){
   for(const anchor of ['2026-10-17','2026-01-31','2026-03-01','2026-12-31']){
     const range=periodRange(preset,anchor);
     if(!range)continue; // 'custom' computes nothing; the typed dates are the user's own.
     const days=Math.round((Date.parse(range.end)-Date.parse(range.start))/86400000)+1;
     assert.ok(days>=1&&days<=31,`${preset} at ${anchor} spans ${days} days`);
     // Through loadRows itself, not a copy of its rule. Returning no control rows makes it stop at
     // the NEXT guard, so reaching that message proves the period length was accepted.
     const db={from:()=>{const q={select:()=>q,eq:()=>q,gte:()=>q,lte:()=>q,order:()=>Promise.resolve({data:[],error:null})};return q;}};
     await assert.rejects(()=>loadRows(db,uuid,uuid,range.start,range.end,30),
       (e)=>{assert.doesNotMatch(e.message,/inclusive period/,`${preset} at ${anchor} was refused as a period`);
             assert.match(e.message,/have not been backfilled/);return true;});
   }
 }
});

// The bar states how much history a store holds. It is computed from the same aggregate that
// anchors the presets, so it cannot claim days the report cannot serve.
test('the coverage note states real days, real gaps, and the per-report ceiling',()=>{
 assert.equal(coverageNote({first_day:'2025-09-16',last_day:'2026-11-29',days_collected:440}),
  '440 days available: 2025-09-16 – 2026-11-29. Up to 31 days per report.');
 // A store whose collected days do not fill its span has gaps, and says so rather than implying
 // every day in between can be reported on.
 assert.equal(coverageNote({first_day:'2026-01-01',last_day:'2026-01-10',days_collected:8}),
  '8 days available: 2026-01-01 – 2026-01-10 (2 days missing). Up to 31 days per report.');
 assert.equal(coverageNote({first_day:'2026-01-01',last_day:'2026-01-02',days_collected:1}),
  '1 day available: 2026-01-01 – 2026-01-02 (1 day missing). Up to 31 days per report.');
 // Nothing collected is never an empty range, and a malformed row is treated the same way.
 for(const bad of [undefined,null,{},{first_day:'2026-01-01',last_day:'2026-01-10',days_collected:0},
   {first_day:'nope',last_day:'2026-01-10',days_collected:5},{first_day:'2026-01-01',last_day:null,days_collected:5}])
  assert.equal(coverageNote(bad),'No days collected for this store yet.');
 // The ceiling and the date format are the caller's, so the page can show both the way it reads.
 assert.match(coverageNote({first_day:'2026-01-01',last_day:'2026-01-31',days_collected:31},
   {maxDays:14,format:d=>d.slice(5)}),/^31 days available: 01-01 – 01-31\. Up to 14 days per report\.$/);
});
