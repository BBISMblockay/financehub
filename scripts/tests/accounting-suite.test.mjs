import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';
const root=new URL('../../',import.meta.url);
const read=p=>readFile(new URL(p,root),'utf8');
const suite=await read('v2/accounting-suite.js');
const nav=await read('v2/nav-config.js');
const nav_src=nav;
class Element {
  constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.attributes={};
    this.listeners={};this.innerHTML='';this.textContent='';
    // Enough of classList and addEventListener for the compact toggle: the
    // nav is data, not framework, and its behaviour is worth asserting here.
    const classes=new Set();
    this.classList={add:c=>classes.add(c),remove:c=>classes.delete(c),
      contains:c=>classes.has(c),toggle:(c,on)=>{const want=on===undefined?!classes.has(c):!!on;
        if(want)classes.add(c);else classes.delete(c);return want;}};
  }
  append(...values){this.children.push(...values);}
  setAttribute(k,v){this.attributes[k]=v;}
  getAttribute(k){return this.attributes[k];}
  addEventListener(type,fn){(this.listeners[type]=this.listeners[type]||[]).push(fn);}
  fire(type){for(const fn of this.listeners[type]||[])fn();}
}
const mountNav=(active,rail='stripe')=>{
  // The rail this browser remembers for the workspace; null is "never read".
  const document={createElement:tag=>new Element(tag)},window={
    __SILO_CONFIG__:{getActiveCompany:()=>({id:'co'})},
    localStorage:{getItem:key=>key==='silo:billing-rail:co'?rail:null}};
  vm.runInNewContext(nav,{window});
  vm.runInNewContext(suite,{window,document});
  let mounted;
  const main={querySelector:()=>mounted,firstElementChild:{after:node=>{mounted=node;}}};
  window.SiloAccounting.mount(main,active);
  const all=node=>[...(node.tag==='a'?[node]:[]),...node.children.flatMap(all)];
  return {window,main,nav:mounted,links:all(mounted),
    setup:mounted.children[mounted.children.length-1],remount:()=>window.SiloAccounting.mount(main,active)};
};
test('all accounting destinations are one click away and the current page is identified',()=>{
  for(const active of ['finance/card-coding','finance/accounting-export','finance/qbo-reports','finance/schedules','finance/fixed-assets','finance/cash-forecast']){
    const m=mountNav(active);
    // 12, not 11: Margin joined ACCOUNTING_PAGES (2026-12-06). Kept as a
    // literal rather than pages().length -- the point is that every
    // destination is one click away, and comparing the list to itself would
    // assert nothing. Invoicing had joined without this count being updated
    // once before, and the suite was red on main until it was.
    assert.equal(m.links.length,12);assert.equal(m.links.filter(l=>l.attributes['aria-current']==='page').length,1);
    assert.ok(m.links.every(l=>l.href.startsWith('/v2/')));
    const first=m.nav;m.remount();assert.equal(first,m.nav);
    assert.equal(m.window.SiloAccounting.contains('inventory/overview'),false);
  }
});
test('Invoicing is offered only to a workspace known to be billed through Stripe',()=>{
  for(const rail of ['shopify',null,'garbage']){
    const {links}=mountNav('finance/card-coding',rail);
    assert.equal(links.length,11);assert.ok(!links.some(l=>l.href==='/v2/invoicing.html'));
  }
});
test('every destination draws an icon and keeps its label as the accessible name',()=>{
  const {links}=mountNav('finance/card-coding');
  for(const link of links){
    // The icon is markup on the link; the LABEL is a real child text node, so
    // clipping it in compact mode cannot take the accessible name with it.
    assert.match(link.innerHTML,/^<svg /,'a destination drawn without an icon');
    assert.match(link.innerHTML,/stroke="currentColor"/,'the icon must follow the link colour');
    const text=link.children.find(child=>child.tag==='span');
    assert.ok(text&&text.textContent,'a destination with no label element');
    assert.equal(text.textContent,link.dataset.label,'the tooltip label and the visible label must agree');
    assert.equal(link.title,link.dataset.accountingHint||link.dataset.label);
  }
  // Distinct icons, not one mark repeated -- the fallback is allowed once.
  const drawings=new Set(links.map(l=>l.innerHTML.replace(/<span[\s\S]*$/,'')));
  assert.equal(drawings.size,links.length,'two destinations share an icon');
});
test('the close tabs are on the row and the rest sit under More',()=>{
  // The close tabs visible, the periodic and reference pages inside a "More"
  // disclosure, Books & setup at the far right (Blake, 2026-11-16: bring the
  // More dropdown back as a menu tab). Every destination is still a real link
  // to its own page -- nothing is merged and no URL moved. Margin joined the
  // row on 2026-12-06 ("probably just in finance or reports"), which is the
  // whole reason it is PRIMARY: a tab left out of that list lands in More.
  const {nav,setup}=mountNav('finance/card-coding');
  assert.deepEqual(nav.children[0].children.map(l=>l.dataset.label),
    ['Overview','Bank activity','Invoices','Financial reports','Month-end','Margin']);
  const more=nav.children[1];
  assert.equal(more.tag,'details');
  assert.equal(more.children[0].textContent,'More');
  assert.deepEqual(more.children[1].children.map(l=>l.dataset.label),
    ['Shopify journal','QuickBooks sync','Schedules','Fixed assets','Cash forecast']);
  assert.equal(more.dataset.current,undefined,'a close page does not light up More');
  assert.equal(nav.children.length,3,'links, the disclosure, and setup');
  // A page INSIDE the disclosure names itself on the tab, so the strip never
  // reads "More" while you are standing in it.
  const inside=mountNav('finance/schedules');
  const insideMore=inside.nav.children[1];
  assert.equal(insideMore.children[0].textContent,'Schedules');
  assert.equal(insideMore.dataset.current,'true');
  const current=inside.links.filter(l=>l.attributes['aria-current']==='page');
  assert.equal(current.length,1);assert.equal(current[0].dataset.label,'Schedules');
  assert.equal(setup.href,'/v2/accounting-books.html#setup');
  assert.equal(setup.className,'accounting-suite-setup');
});
test('a page added to ACCOUNTING_PAGES later reaches the dropdown, not nowhere',()=>{
  const {nav}=mountNav('finance/card-coding');
  const drawn=new Set([...nav.children[0].children,...nav.children[1].children[1].children,nav.children[2]]
    .map(l=>l.href));
  const window={};vm.runInNewContext(nav_src,{window});
  for(const [,,path] of window.SiloNav.ACCOUNTING_PAGES){
    const href='/v2/'+path+(path==='accounting-books.html'?'#setup':'');
    assert.ok(drawn.has(href),path+' is in ACCOUNTING_PAGES but reaches no tab');
  }
});
test('one sidebar entry retains the existing finance department visibility',()=>{
  const window={};vm.runInNewContext(nav,{window});
  const entries=window.SiloNav.NAV_ITEMS.filter(x=>['finance/accounting','finance/card-coding','finance/accounting-export','finance/qbo-reports','finance/schedules','finance/fixed-assets','finance/cash-forecast'].includes(x.id));
  assert.equal(entries.length,1);assert.equal(entries[0].href,'/v2/accounting.html');
  assert.deepEqual([...entries[0].departments],['exec','finance']);
  for(const profile of ['standard','grandfathered'])for(const dept of ['finance','exec','logistics']){
    const links=window.SiloNav.navSectionsForProfile(profile,dept,'employee').flatMap(s=>s.items);
    assert.equal(links.some(x=>x.id==='finance/accounting'),dept!=='logistics');
  }
});
test('legacy route retains query/hash and records the original OAuth callback only for OAuth',async()=>{
  const html=await read('v2/card-coding.html'),script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for(const search of ['','?batch=example','?oauth_state_id=callback&extra=one']){
    const saved=new Map(),anchor={};let next;
    const location={href:'https://silo.test/v2/card-coding.html'+search+'#review',search,hash:'#review',replace:url=>next=url};
    vm.runInNewContext(script,{document:{getElementById:()=>anchor},location,URLSearchParams,sessionStorage:{setItem:(k,v)=>saved.set(k,v)}});
    assert.equal(next,'./transactions.html'+search+'#review');
    assert.equal(anchor.href,next);
    assert.equal(saved.get('silo-plaid-legacy-return'),search.includes('oauth_state_id')?location.href:undefined);
  }
});

test('storage access and write failures cannot strand an OAuth callback',async()=>{
  const html=await read('v2/card-coding.html'),script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for(const failure of ['get','set']) {
    const anchor={};let next;
    const location={href:'https://silo.test/v2/card-coding.html?oauth_state_id=callback#return',search:'?oauth_state_id=callback',hash:'#return',replace:url=>next=url};
    const context={document:{getElementById:()=>anchor},location,URLSearchParams};
    Object.defineProperty(context,'sessionStorage',{get(){if(failure==='get')throw new Error('Storage denied');return{setItem(){throw new Error('Quota exceeded');}};}});
    vm.runInNewContext(script,context);
    assert.equal(next,'./transactions.html?oauth_state_id=callback#return');
    assert.equal(anchor.href,next);
  }
});
test('fallback link retains the callback when automatic navigation fails',async()=>{
  const html=await read('v2/card-coding.html'),script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const anchor={};
  const context={document:{getElementById:()=>anchor},URLSearchParams,sessionStorage:{setItem(){}},location:{href:'https://silo.test/v2/card-coding.html?oauth_state_id=callback#return',search:'?oauth_state_id=callback',hash:'#return',replace(){throw new Error('Navigation unavailable');}}};
  assert.throws(()=>vm.runInNewContext(script,context),/Navigation unavailable/);
  assert.equal(anchor.href,'./transactions.html?oauth_state_id=callback#return');
});

test('cached navigation metadata cannot throw and newly available metadata is used',()=>{
 const window={SiloNav:{}};vm.runInNewContext(suite,{window});
 assert.equal(window.SiloAccounting.contains('finance/books'),false);
 window.SiloAccounting.mount({querySelector:()=>null},'finance/books');
 vm.runInNewContext(nav,{window});
 assert.equal(window.SiloAccounting.contains('finance/books'),true);
});
