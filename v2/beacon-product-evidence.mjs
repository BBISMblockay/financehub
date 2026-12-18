import { readCatalogSku, readInventorySku } from './beacon-product-reads.mjs';

export function productEvidenceIntent(q) {
  if (typeof q !== 'string' || q.length > 210) return null;
  const m=q.trim().replace(/[?.!]$/,'').match(/^(?:show|check|find|look up) (?:me )?(inventory|availability|stock|catalog details|merchandising details) (?:for|on) sku\s+(?:"([^"]+)"|([\w.-]+))$/i);
  if (!m) return null;
  return { kind: /catalog|merchandising/i.test(m[1])?'catalog':'inventory',sku:m[2]||m[3] };
}

export async function mountProductEvidence(root, input, intent) {
  const doc=root.ownerDocument;
  const node=(p,t,txt)=>{const el=doc.createElement(t);el.textContent=txt||'';p.appendChild(el);return el;};
  const shell=doc.createElement('section');shell.className='tc-sheet tc-native-work';shell.setAttribute('aria-label','Product evidence');
  root.replaceChildren(shell);
  node(shell,'h2',(intent.kind==='catalog'?'Catalog':'Locations')+' · '+intent.sku);
  const status=node(shell,'p','Reading this SKU in SILO…');status.setAttribute('role','status');
  try {
    const { db, companyId, userId }=input;
    if (!companyId || !userId) throw Error('Open a signed-in workspace before checking a SKU.');
    const resolveCompany=async client=>{
      const {data:me,error:authError}=await client.auth.getUser();
      if (authError || me?.user?.id!==userId) return null;
      const {data,error}=await client.from('profiles').select('active_company_id,is_active').eq('id',userId).single();
      if (error || data?.is_active!==true || data.active_company_id!==companyId) return null;
      return {id:companyId};
    };
    const data=await (intent.kind==='catalog'?readCatalogSku:readInventorySku)({db,resolveCompany,sku:intent.sku});
    if (data.state!=='found') {
      status.textContent=data.state==='not_found'?'No exact match is visible in this workspace.':
        data.state==='ambiguous'?'More than one catalog item uses that SKU. Pick the exact variant before doing more work.':
        'Too many location rows to show a reliable complete result. Narrow the SKU scope.';
      return;
    }
    status.textContent=data.note;
    if (data.product) {
      const dl=node(shell,'dl');
      for(const [name,key] of [['Product','title'],['Category','category'],['Vendor','vendor'],['Subcategory','subcategory'],['Department','department'],['Tags','tags']]){
        const v=data.product[key];if(v==null || (Array.isArray(v)&&!v.length))continue;
        node(dl,'dt',name);node(dl,'dd',Array.isArray(v)?v.join(', '):String(v));
      }
    } else {
      const table=node(shell,'table'), head=node(node(table,'thead'),'tr');
      ['Store','Location','Available','Snapshot'].forEach(t=>node(head,'th',t));
      const body=node(table,'tbody');
      for(const item of data.locations){const row=node(body,'tr');[item.store,item.location,item.available,item.asOf].forEach(v=>node(row,'td',v==null?'Not available':String(v)));}
    }
  } catch (error) { status.textContent=error.message||'Could not read this SKU in this workspace.'; }
}

if(typeof window!=='undefined') window.SiloBeaconProductEvidence=Object.freeze({match:productEvidenceIntent,mount:mountProductEvidence});
