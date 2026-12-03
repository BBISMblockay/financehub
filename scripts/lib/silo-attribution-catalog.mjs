export function buildCatalog(ads=[],campaigns=[],channels=[]) {
  const catalog={ads:new Map(),campaigns:new Map(),campaignNames:new Map(),googleCampaigns:new Map(),channels:new Map()};
  // One row per Shopify source_name: the company's own label, and whether a
  // sale on that channel belongs to the channel itself rather than to any ad.
  // See silo-attribution-model.js -- this replaces a hardcoded list that
  // carried one company's Shopify app ids.
  for(const c of channels){
    if(!c?.source_name)continue;
    catalog.channels.set(String(c.source_name),{
      label:c.display_name||String(c.source_name),
      // null stays null: "not decided" is not "no", and the model falls back
      // to Shopify's universal source names for it.
      commerce:c.commerce_channel==null?null:!!c.commerce_channel,
      creditName:c.credit_name||null,
      adPlatform:c.ad_platform||null,
    });
  }
  for(const a of ads)catalog.ads.set(a.ad_id,a);
  const names=new Map();
  for(const c of campaigns){
    if(c.platform==='google_ads')catalog.googleCampaigns.set(c.campaign_id,c.campaign_name||'');
    if(c.platform!=='meta_ads')continue;
    catalog.campaigns.set(c.campaign_id,{name:c.campaign_name||''});
    if(!names.has(c.campaign_name))names.set(c.campaign_name,new Map());
    names.get(c.campaign_name).set(c.campaign_id,{id:c.campaign_id});
  }
  for(const [name,ids] of names)catalog.campaignNames.set(name,[...ids.values()]);
  return catalog;
}
export async function loadCatalog(db,companyId) {
  async function all(table,columns,sort){
    const rows=[];
    for(let offset=0;offset<100000;offset+=1000){
      const {data,error}=await db.from(table).select(columns).eq('company_entity_id',companyId).order(sort).range(offset,offset+999);
      if(error)throw Error('Attribution catalog unavailable: '+error.message);
      rows.push(...data);if(data.length<1000)return rows;
    }
    throw Error('Attribution catalog row cap exceeded');
  }
  return buildCatalog(
    await all('meta_ad_creatives','ad_id,ad_name,campaign_id','ad_id'),
    await all('silo_attribution_campaigns_v','platform,campaign_id,campaign_name','campaign_id'),
    await all('shopify_channel_map','source_name,display_name,commerce_channel,credit_name,ad_platform','source_name'),
  );
}
