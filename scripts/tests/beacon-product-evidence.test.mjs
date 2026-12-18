import test from 'node:test';
import assert from 'node:assert/strict';
import { productEvidenceIntent, mountProductEvidence } from '../../v2/beacon-product-evidence.mjs';
class N{
 constructor(d,t){this.ownerDocument=d;this.tag=t;this.children=[];this.textContent='';}
 appendChild(n){this.children.push(n);}
 replaceChildren(...items){this.children=items;}
 setAttribute(){}
}
test('product surface chooses distinct catalog/inventory views without treating a mutation as a lookup',()=>{
 assert.deepEqual(productEvidenceIntent('Show stock for SKU ABC-1'),{kind:'inventory',sku:'ABC-1'});
 assert.deepEqual(productEvidenceIntent('Show catalog details for SKU "GEAR 1"'),{kind:'catalog',sku:'GEAR 1'});
 assert.equal(productEvidenceIntent('Show stock for SKU ABC-1 and update it'),null);
});
test('inventory view prints known zero and unknown separately with no write or link',async()=>{
 const doc={createElement:t=>new N(doc,t)}, root=new N(doc,'root');
 const db={auth:{getUser:async()=>({data:{user:{id:'actor'}}}),getSession:async()=>({data:{session:{user:{id:'actor'}}}})},from(table){
 const q={select:()=>q,eq:()=>q,single:async()=>({data:{is_active:true,active_company_id:'co'}}),limit:async()=>({data:[
  {company_entity_id:'co',variant_sku:'ABC-1',location_name:'Shop 1',total_available_quantity:0,snapshot_at:'2026-12-18'},
  {company_entity_id:'co',variant_sku:'ABC-1',location_name:'Shop 2',total_available_quantity:null,snapshot_at:'2026-12-18'}]})};
 assert(['profiles','inventory_workboard_v'].includes(table));return q;
 }};
 await mountProductEvidence(root,{db,userId:'actor',companyId:'co'},{kind:'inventory',sku:'ABC-1'});
 const nodes=(n)=>[n,...n.children.flatMap(nodes)];const out=nodes(root);
 assert(out.some(x=>x.tag==='td'&&x.textContent==='0'));
 assert(out.some(x=>x.tag==='td'&&x.textContent==='Not available'));
 assert.equal(out.filter(x=>x.tag==='a'||x.tag==='button').length,0);
});
