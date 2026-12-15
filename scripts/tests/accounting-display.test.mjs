import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const root=new URL('../../v2/',import.meta.url);
const inline=async page=>{
 const html=await readFile(new URL(page+'.html',root),'utf8');
 const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
 return script.slice(0,script.indexOf('  (async function boot()'));
};
const reports=await inline('qbo-reports');
function harness(code,expose,{data={},errors={}}={}){
 const elements=new Map();
 const el=id=>{if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',textContent:'',hidden:false,querySelectorAll:()=>[],addEventListener(){}});return elements.get(id);};
 const db={from(table){const q={};for(const method of ['select','eq','gte','lte','order','limit','range','in','maybeSingle'])q[method]=()=>q;
  q.then=(resolve,reject)=>Promise.resolve({data:data[table]||[],error:errors[table]||null}).then(resolve,reject);return q;}};
 const window={__SILO_CONFIG__:{SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY:'synthetic'},supabase:{createClient:()=>db}};
 vm.runInNewContext(code+'\nwindow.subject={'+expose+'};\n})();',{window,document:{getElementById:el,querySelectorAll:()=>[]},console,setTimeout(){}});
 return {api:window.subject,el,data,errors};
}
const reportHarness=()=>harness(reports,'render, renderDrillTransactions, numericColumns, reportNumber');
const cols=[['Date','Date','date'],['Transaction Type','String','txn_type'],['Num','String','doc_num'],['Name','String','name'],['Amount','Money','amount'],['Balance','Money','balance']].map(([ColTitle,ColType,key])=>({ColTitle,ColType,MetaData:[{Name:'ColKey',Value:key}]}));
const report={Columns:{Column:cols},Rows:{Row:[{ColData:['2026-09-12','Journal Entry','001203','Vendor 123','-48624.99','1000.50'].map(value=>({value}))}]}};
test('GL and drilldown retain text and leading-zero document numbers while formatting monetary columns',()=>{
 const h=reportHarness();h.api.render(report);h.api.renderDrillTransactions(report);
 assert.match(h.el('drillBody').innerHTML,/Journal Entry/);assert.match(h.el('drillBody').innerHTML,/001203/);assert.match(h.el('drillBody').innerHTML,/\(48,624\.99\)/);
 for(const expected of ['Journal Entry','001203','Vendor 123','(48,624.99)','1,000.50'])assert.ok(h.el('tbl').innerHTML.includes(expected),expected);
 assert.ok(!h.el('tbl').innerHTML.includes('1,203.00'));
 // Drill view uses the same semantic column classifier and strict parser.
 const flags=Array.from(h.api.numericColumns([{cells:report.Rows.Row[0].ColData}],cols));
 assert.deepEqual(flags,[false,false,false,false,true,true]);
 for(const value of ['Check','Journal Entry','Vendor 123','2026-09-12','-','',null])assert.equal(h.api.reportNumber(value),null);
});
test('monthly financial statements retain numeric totals and empty cells',()=>{
 const h=reportHarness();h.api.render({Columns:{Column:[{ColTitle:'Account',ColType:'Account'},{ColTitle:'Jan 2026',ColType:'Money'},{ColTitle:'Feb 2026',ColType:'Money'}]},Rows:{Row:[{ColData:[{value:'Cash'},{value:'0'},{value:''}]}]}});
 assert.match(h.el('tbl').innerHTML,/0\.00/);assert.match(h.el('tbl').innerHTML,/<td class="qr-num"><\/td>/);
});
// The Schedules page's behaviour moved out of its HTML into v2/schedules.js on
// 2026-12-14, so there is no inline script left to run here. What the three
// tests removed with it asserted is covered, against the real page, by
// v2/tests/browser/schedules-workflow.test.js and pinned there by named
// mutations: posted state that could not be read is unknown and never zero
// (owedwithoutledger, aggregateperitem), only prepaid drives behind
// (deferredbehind), and a ledger with nothing in it says so rather than
// offering every month (emptyisnotposted).

test('each suite page pins its shared design assets to the shipped content',async()=>{
 const {createHash}=await import('node:crypto');
 for(const page of ['transactions','accounting-books','qbo-reports','cash-forecast','schedules','fixed-assets','accounting-export','customers']){
  const html=await readFile(new URL(page+'.html',root),'utf8');
  assert.match(html,/silo-main accounting-workspace/);
  const assets=['accounting-suite.css',...(page!=='customers'?['accounting-suite.js']:[]),...(page==='cash-forecast'?['cashflow-model.js','cashflow.js','cashflow.css','cashflow-charts.js']:[]),...(page==='transactions'?['plaid-bank-feed.js','je-composer.js','transaction-reclass.js']:[]),...(page==='accounting-books'?['accounting-books.css','accounting-books.js','accounting-ledger.js','qbo-history.js','migration-status.js','accounting-posting-start.js','accounting-mode.js']:[]),...(page==='customers'?['customers.css']:[]),...(page==='schedules'?['schedules.js']:[])];
  for(const asset of assets){
   const hash=createHash('sha256').update(await readFile(new URL(asset,root))).digest('hex').slice(0,12);
   assert.ok(html.includes(`${asset}?v=${hash}`),`${page} must load current ${asset}`);
  }
 }
});

test('reports choose a statement by tile, and the adjustment list lives in Journals',async()=>{
 const html=await readFile(new URL('qbo-reports.html',root),'utf8');
 for(const r of ['ProfitAndLoss','BalanceSheet','TrialBalance','GeneralLedger','CashFlow','ProfitAndLossDetail','TransactionList'])
  assert.match(html,new RegExp(`class="qr-tile" data-report="${r}"`),r);
 assert.ok(!/<select[^>]*id="report"/.test(html),'the report dropdown is gone');
 assert.ok(!/id="adjCard"|id="btnAdjust"|loadAdjustments/.test(html),'the staged/posted list moved to Books');
 assert.match(html,/href="accounting-books.html#register"/);
 assert.match(html,/id="drillPostAdjustment"/,'an adjustment can still start from the account being looked at');
});
