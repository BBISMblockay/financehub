import {loadJourneyRecords} from './silo-attribution-overview.js';
import {loadSpend} from './silo-attribution-spend.js';
import {mountReport,loadRows} from './silo-attribution-report.js';
import {periodRange,QUICK_PICKS,MAX_PERIOD_DAYS,coverageNote} from './silo-attribution-period.js';
import {mountAISummary,askSiloSummary,aiCreditNote} from './silo-attribution-ai-summary.js';
import {loadProductMatches,loadProductTypes} from './silo-attribution-product-scope.js';
const cfg=window.__SILO_CONFIG__||{},root=document.querySelector('#attribution'),status=root.querySelector('#status');
function fail(message){
  // A failure ends the loading signal: a spinner left spinning under an error message is the one
  // thing worse than no spinner at all.
  const box=root.querySelector('#loading');if(box)box.hidden=true;
  status.textContent=message;status.className='bcn-status bcn-status--neg';status.hidden=false;
}
async function boot(){
  // Boot reads auth, the workspace, its stores and their coverage before the report can even be
  // asked for, so the page says so from the first frame rather than sitting blank.
  const booting=root.querySelector('#loading');
  if(booting){booting.hidden=false;const what=root.querySelector('#loadingwhat');if(what)what.textContent='Opening your report…';root.querySelector('#loadingbar')?.parentElement?.classList.add('is-indeterminate');}
  if(!cfg.SUPABASE_URL||!cfg.SUPABASE_ANON_KEY)throw Error('Missing Supabase configuration');
  const db=window.supabase.createClient(cfg.SUPABASE_URL,cfg.SUPABASE_ANON_KEY);
  const {data,error}=await db.auth.getSession();if(error)throw error;
  if(!data.session){window.location.href='/pages/login.html';return;}
  const company=await cfg.ensureActiveCompany?.(db);if(!company?.id)throw Error('Select an active company first');
  // These four reads do not depend on each other, and the page cannot draw anything until the
  // last of them is in: run them together. Serially they were four round trips before the first
  // pixel of the report's own chrome, on top of the session and the active company.
  //
  // What must be settled BEFORE any of them goes out is the company itself. An id that is not a
  // uuid is never interpolated into the coverage probe's SQL, and an UNRESOLVED company -- one
  // where ensureActiveCompany() found the server disagreeing with the per-tab cache and fell back
  // to the cache -- issues no read at all. That is checked here rather than in assertCompany
  // below, because by the time the profile has answered the batch has already gone out.
  // assertCompany still runs on the answer, so nothing is DRAWN for a company the server has not
  // confirmed; what this pair of checks keeps is the stronger property that nothing is ASKED.
  if(!/^[0-9a-f-]{36}$/i.test(company.id))throw Error('Invalid active company');
  // An unresolved company gets the same refusal, and the same cleanup, as one that changes
  // mid-session: assertCompany is a hoisted declaration below, and passing no profile makes its
  // own mismatch branch the one that fires.
  if(company._staleReconcile)assertCompany(null);
  const [profile,storeRead,collectedRead,chosenRead]=await Promise.all([
    db.from('profiles').select('role,active_company_id').eq('id',data.session.user.id).single(),
    db.from('shopify_connections').select('id,shop_domain,shop_name').eq('company_entity_id',company.id).eq('is_active',true).order('shop_domain'),
    db.rpc('chat_run_readonly_query',{query:`select connection_id, min(day) as first_day, max(day) as last_day, count(*) as days_collected, count(*) filter (where total_cents <> 0 or net_cents <> 0) as funded_days from public.shopify_attribution_days where company_entity_id='${company.id}'::uuid group by connection_id`}),
    db.from('company_settings').select('attribution_store_ids').eq('company_entity_id',company.id).maybeSingle(),
  ]);
  if(profile.error)throw profile.error;
  window.SiloChrome?.mount({appEl:'#silo-app',active:'reports/silo-attribution',user:{email:data.session.user.email,role:profile.data.role},crumbs:['Marketing','Attribution'],supabaseClient:db});
  // Open to every workspace since 2026-11-13; it was a Baseballism pilot, gated
  // on that company's entity id. What this guard still enforces is the part
  // that was never about the pilot: the company the page loaded with must be
  // the one the SERVER says is active, and it must be RESOLVED. An unresolved
  // company (_staleReconcile) is not the same as a company -- every other page
  // that reads money refuses it too -- and the server's answer wins over the
  // per-tab cache, so switching workspace in another tab stops reads here
  // instead of relabelling one company's journeys with another's name.
  function assertCompany(profileData){
   if(profileData?.active_company_id!==company.id || company._staleReconcile){
     root.querySelectorAll('.attr-controls select,.attr-controls input,.attr-controls button,#window').forEach(el=>{el.disabled=true;});
     root.querySelector('#results').hidden=true;root.querySelector('#journey').close();
     root.querySelectorAll?.('#overview dialog[open]').forEach(d=>d.close());
     throw Error('This workspace changed, or could not be confirmed. Reload the page to continue.');
   }
 }
 assertCompany(profile.data);
 async function withCompany(action){
   const check=async()=>{const current=await db.from('profiles').select('active_company_id').eq('id',data.session.user.id).single();if(current.error)throw current.error;assertCompany(current.data);};
   await check();const result=await action();await check();return result;
 }
  const {data:connected,error:storeError}=storeRead;if(storeError)throw storeError;
  if(!connected.length)throw Error('No active Shopify stores');
  // One row per store the attribution sync has collected: its oldest and newest collected day,
  // how many days it holds, and how many
  // of those days carry money. The funded count is now only a FALLBACK for a workspace that has
  // not chosen its stores yet (below); `last_day` is still what dates the period. Aggregated in the database
  // because the day table grows without bound and the 1000-row page cap would otherwise start
  // dropping stores from this list silently.
  const {data:collected,error:collectedError}=collectedRead;
  if(collectedError)throw collectedError;
  if(!Array.isArray(collected))throw Error('Unexpected reporting result');
  const coverage=new Map(collected.map(row=>[row.connection_id,row]));
  // Which stores to offer. The workspace's own choice wins, from Workspace Settings
  // (company_settings.attribution_store_ids, 20261110024500). Feature-detected: before that
  // migration is applied the read 42703s and the page keeps its previous behaviour rather than
  // failing. An id whose store is gone or deactivated is dropped, so a stale setting cannot empty
  // the picker.
  if(chosenRead.error && chosenRead.error.code!=='42703')throw chosenRead.error;
  const live=new Map(connected.map(store=>[store.id,store]));
  const chosen=(chosenRead.data?.attribution_store_ids||[]).map(id=>live.get(id)).filter(Boolean);
  // Empty means NOT CONFIGURED, never "no stores": fall back to every store that has collected
  // sales, then to every active store (a new workspace whose first sync has not run). A blank
  // report is never the right answer to a setting nobody has touched yet.
  const funded=connected.filter(store=>Number(coverage.get(store.id)?.funded_days||0)>0);
  const stores=chosen.length?chosen:funded.length?funded:connected;
  // Shopify's shop_name, refreshed on every connection Test, is the current name; several domains
  // are stale because a store moved. Show the name, keep the domain where it adds information.
  const label=store=>store.shop_name&&store.shop_name.trim()&&store.shop_name.trim()!==store.shop_domain
    ? store.shop_name.trim()+' ('+store.shop_domain.replace(/\.myshopify\.com$/,'')+')'
    : store.shop_domain;
  for(const store of stores){const option=document.createElement('option');option.value=store.id;option.textContent=label(store);root.querySelector('#store').append(option);}
  // One store to report on is not a choice: show what it is and stop asking.
  // One store to report on is not a choice: the select is replaced by the store's name, in the
  // same slot, so the bar does not ask a question with one answer and does not grow a line either.
  const picker=root.querySelector('#storectl');
  if(stores.length===1&&picker){
    picker.hidden=true;
    const only=document.createElement('div');only.className='attr-ctl';only.id='onlystore';
    only.innerHTML='<span class="attr-ctl-label">Store</span><strong class="attr-ctl-value"></strong>';
    only.querySelector('strong').textContent=label(stores[0]);
    picker.after(only);}
  // "Generate AI summary": the same edge function Ask SILO uses, asked about the
  // figures this page just rendered. Built here because this is where the
  // client, the session and the active company live. Any failure to construct
  // it leaves the page exactly as it was -- the card is simply not mounted.
  let ai=null;
  try{
    const functionsUrl=String(cfg.SUPABASE_URL||'').replace('/rest/v1','')+'/functions/v1';
    ai=mountAISummary(root.querySelector('#aisummary'),{
      ask:question=>withCompany(()=>askSiloSummary(db,{functionsUrl,companyId:company.id})(question)),
      credit:aiCreditNote(db,window.SiloAICredit),
    });
  }catch(e){console.warn('[attribution] AI summary unavailable',e);}
  const app=mountReport(root,{ai,journeys:(orders,args)=>withCompany(()=>loadJourneyRecords(db,company.id,args.connectionId,orders)),spend:args=>withCompany(()=>loadSpend(db,company.id,args.start,args.end)),load:args=>withCompany(()=>loadRows(db,company.id,args.connectionId,args.start,args.end,args.windowDays,args.onProgress)),evidence:row=>withCompany(async()=>{
    const {data,error}=await db.from('shopify_attribution_orders').select('evidence,fetched_at').eq('company_entity_id',company.id).eq('connection_id',row.connection_id).eq('order_id',row.order_id).single();if(error)throw error;return data;
  }),matchProducts:args=>withCompany(()=>loadProductMatches(db,company.id,args.connectionId,{start:args.start,end:args.end},{title:args.title,category:args.category})),listProductTypes:args=>withCompany(()=>loadProductTypes(db,company.id,args?.connectionId||root.querySelector('#store').value))});
  const params=new URLSearchParams(location.search);
  const requested=params.get('store'),selected=stores.some(s=>s.id===requested)?requested:stores[0].id;
  root.querySelector('#store').value=selected;
  if(['7','14','30','60'].includes(params.get('window')))root.querySelector('#window').value=params.get('window');
  if(['off','prior','yoy'].includes(params.get('compare')))root.querySelector('#compare').value=params.get('compare');
  if(params.get('product'))root.querySelector('#product').value=params.get('product');
  if(params.get('category')){
    const cat=params.get('category');
    const sel=root.querySelector('#category');
    if(![...sel.options].some(o=>o.value===cat))sel.append(new Option(cat,cat));
    sel.value=cat;
  }

  // Dates. The shared control (v2/silo-date-range.js) that Marketing Overview, Explorer and
  // Search performance already mount: the calendar start and end are ALWAYS on screen, with the
  // presets beside them as quick picks. The old bar asked the same question twice -- a Period
  // select, then From and To that were hidden unless Period said 'Custom' -- so narrowing a
  // preset meant finding Custom first. Typing a date IS the custom case now; nothing was removed.
  //
  // Two things this page needs that a Marketing page does not, both hooks on the shared control:
  //  - ANCHOR. Every rolling pick ends on the store's newest COLLECTED day, not today. The sync
  //    runs a day or two behind, and a window ending today opens on days with no data, which
  //    reads as a crash in sales.
  //  - BOUNDS. The loader refuses an inclusive period outside 1-31 days and any day it has not
  //    collected, so the calendar is given min/max from the store's real coverage. The error was
  //    the only way to find that out before.
  const startField=root.querySelector('#start'),endField=root.querySelector('#end');
  const coverageLine=root.querySelector('#coverage');
  const anchor=()=>coverage.get(root.querySelector('#store').value)?.last_day||new Date(Date.now()-86400000).toISOString().slice(0,10);
  const pretty=day=>/^\d{4}-\d{2}-\d{2}$/.test(day||'')
    ? new Date(Date.parse(day)).toLocaleDateString('en-US',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'})
    : day;
  let ready=false;
  const dates=window.SiloDateRange.create({
    mount:'#rangeCtl',
    presets:QUICK_PICKS,
    defaultDays:30,
    anchor,
    // 'MTD' and 'Last mo' are this page's own presets; the control asks for their dates.
    resolvePreset:key=>periodRange(key,anchor()),
    onChange:()=>{apply();if(ready)app.refresh();},
  });
  // The control owns the visible fields; #start and #end stay the page's canonical dates, which
  // is what filters(), the address bar and the report itself already read.
  function apply(){
    const r=dates.get();
    if(!r.start||!r.end)return;
    startField.value=r.start;endField.value=r.end;
    const url=new URL(location.href);
    url.searchParams.set('store',root.querySelector('#store').value);
    for(const [k,v] of Object.entries(dates.urlParams())){if(v)url.searchParams.set(k,v);else url.searchParams.delete(k);}
    const compare=root.querySelector('#compare')?.value||'off';
    if(compare&&compare!=='off')url.searchParams.set('compare',compare);else url.searchParams.delete('compare');
    const product=(root.querySelector('#product')?.value||'').trim();
    if(product)url.searchParams.set('product',product);else url.searchParams.delete('product');
    const category=root.querySelector('#category')?.value||'all';
    if(category&&category!=='all')url.searchParams.set('category',category);else url.searchParams.delete('category');
    history.replaceState(null,'',url);
  }
  // How much history this store actually has, from the same aggregate that dates the presets, plus
  // the ceiling on one report. Nothing here is estimated or hardcoded.
  function showCoverage(){
    const c=coverage.get(root.querySelector('#store').value);
    if(coverageLine)coverageLine.textContent=coverageNote(c,{maxDays:MAX_PERIOD_DAYS,format:pretty});
    dates.limit(c?.first_day||null,c?.last_day||null);
  }
  showCoverage();
  await dates.applyFromUrl(location.search,{fallbackDays:30});
  apply();
  // Switching store re-anchors: a store collected through a different day makes the other store's
  // period one loadRows() REFUSES outright ('Some days have not been backfilled'). A lit quick
  // pick follows the new store; a typed range is re-applied against the new bounds and, if it
  // falls outside them, replaced by the default 30 days rather than loading an error.
  root.querySelector('#store').addEventListener('change',async()=>{
    showCoverage();
    const r=dates.get(),c=coverage.get(root.querySelector('#store').value);
    if(r.preset)await dates.apply(window.SiloDateRange.isDays(r.preset)?{days:r.preset}:{preset:r.preset});
    else if(c&&r.start&&r.end&&(r.start<c.first_day||r.end>c.last_day))await dates.apply({days:'30'});
    apply();
    if(ready)app.refresh();
  });
  ready=true;
  await app.refresh();
}
boot().catch(e=>fail(e.message||String(e)));
