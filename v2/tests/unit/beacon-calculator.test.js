/* The real private canvas mount, with a narrow DOM/database fixture.
 * Check arithmetic and persistence, not layout. Browser coverage lives in Today. */
'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

class Element {
  constructor(tag) { this.tag=tag; this.children=[]; this.attrs={}; this.events={}; this.textContent=''; this.validity={valid:true}; }
  append(...children) { children.forEach(c=>this.appendChild(c)); }
  appendChild(c) { c.parent=this; this.children.push(c); return c; }
  prepend(...children) { this.children.unshift(...children); children.forEach(c=>c.parent=this); }
  setAttribute(k,v) { this.attrs[k]=v; }
  addEventListener(k,fn) { this.events[k]=fn; }
  remove() { this.parent.children=this.parent.children.filter(c=>c!==this); }
  focus() {}
  get valueAsNumber() { return this.value===''?NaN:Number(this.value); }
}
const descendants=e=>[e,...e.children.flatMap(descendants)];
const window={crypto:{randomUUID:()=> 'private-fixture'}};
const document={createElement:tag=>new Element(tag)};
const source=readFileSync(path.join(__dirname,'../../beacon-trackers.js'),'utf8');
vm.runInNewContext(source,{window,document,Intl});
const canvas=window.SiloBeaconTrackers;
const entries=[];
let saved;
const clone=r=>JSON.parse(JSON.stringify(r));
const db={from(table){
  const request={table,filters:[]};
  return {
    select(){return this;},
    eq(k,v){request.filters.push([k,v]);return this;},
    insert(data){request.insert=clone(data);return this;},
    update(data){request.update=clone(data);return this;},
    maybeSingle(){entries.push(request);return {data:{...(request.insert||request.update),
      id:'private-fixture',updated_at:'test-revision-2'}};}
  };
}};
const calculator={
  inputs:[{key:'qty',label:'Quantity',value:10,unit:'units',source:'Entered by person'},
    {key:'price',label:'Price',value:2},{key:'shares',label:'Shares',value:null}],
  steps:[{key:'cost',op:'multiply',left:'qty',right:'price'},{key:'split',op:'divide',left:'cost',right:'shares'}],
  outputs:[{key:'cost',label:'Cost',unit:'USD'},{key:'split',label:'Split',unit:'USD'}]
};
const draft={kind:'what_if',title:'Spring quantities',items:[{item:'Check supplier quote'}],calculation:calculator};
const num=(el,index)=>descendants(el).filter(x=>x.tag==='input'&&x.type==='number')[index];
const out=(el,index)=>descendants(el).filter(x=>x.tag==='output')[index];
const label=(el,text)=>descendants(el).find(x=>x.textContent===text);
function enter(el,n,value){num(el,n).value=String(value);num(el,n).events.input();}

(async ()=>{
  const host=new Element('div');
  const editor=canvas.mount(host,db,'co','me',draft,row=>saved=row);
  assert.equal(editor.tag,'section');
  assert.equal(out(editor,0).textContent,'20 USD');
  assert.equal(out(editor,1).textContent,'Unresolved');
  enter(editor,0,25);
  enter(editor,2,5);
  assert.equal(out(editor,0).textContent,'50 USD');
  assert.equal(out(editor,1).textContent,'10 USD');
  enter(editor,2,0);
  assert.equal(out(editor,1).textContent,'Unresolved');
  assert.equal(entries.length,0);
  await label(editor,'Save privately').events.click();
  assert.equal(entries.length,1);
  assert.equal(entries[0].insert.items[0].artifact_kind,'what_if');
  assert.equal(entries[0].insert.items[0].artifact_calculation.inputs[0].value,25);
  assert.equal(entries[0].insert.items[0].artifact_calculation.inputs[0].source,'Edited here');

  let revision;
  const reopened=canvas.mount(host,db,'co','me',saved,()=>{}, {onRevise:(...args)=>revision=args});
  assert.equal(out(reopened,0).textContent,'50 USD');
  enter(reopened,0,100);
  await label(reopened,'Save privately').events.click();
  assert.deepEqual(entries[1].filters,[['company_entity_id','co'],['created_by','me'],
    ['id','private-fixture'],['updated_at','test-revision-2']]);
  descendants(reopened).find(e=>e.attrs['aria-label']==='Revision request').value='Add freight';
  descendants(reopened).find(e=>e.tag==='form').events.submit({preventDefault(){}});
  assert.equal(revision[1].calculation.inputs[0].value,100);
  assert.equal(entries.length,2,'editing math and drafting revisions are read-only until Save');

  const invalid=canvas.mount(host,db,'co','me',{...draft,calculation:{...calculator,
    steps:[{key:'cost',op:'multiply',left:'qty',right:'split'}]}});
  assert.equal(out(invalid,0),undefined);
  await label(invalid,'Save privately').events.click();
  assert.equal(entries.length,2,'invalid or forward-reference graphs cannot be saved');
  console.log('Beacon what-if canvas: calculations, explicit save, reopen, revision and invalid graphs passed.');
})().catch(e=>{console.error(e);process.exitCode=1;});
