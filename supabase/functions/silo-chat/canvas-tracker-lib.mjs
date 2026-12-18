const text = (v,n) => typeof v === 'string' ? v.trim().slice(0,n) : '';
export const TRACKER_STATUSES = ['Not started','In progress','Done'];
export const TRACKER_TOOL = {
  name: 'draft_canvas_tracker',
  description: 'Prepare one editable private Beacon tracker draft now. Use the requested name and meaningful rows from the conversation or SILO evidence. For a blank tracker return an empty items array; distinguish facts from suggestions, never invent records, owners, amounts or deadlines. It saves nothing and cannot write to SILO operational records or an external system. Tell the person to open the draft, edit it and press Save privately; do not ask them to repeat the prompt.',
  input_schema: {
    type:'object', additionalProperties:false, required:['title','items'],
    properties:{
      title:{ type:'string', maxLength:100 },
      items:{ type:'array', maxItems:24, items:{ type:'object', additionalProperties:false,
        required:['item'], properties:{item:{type:'string', maxLength:140}, notes:{type:'string',maxLength:300},status:{type:'string',enum:TRACKER_STATUSES}} } }
    }
  }
};
export function wantsTrackerDraft(question) {
  const clean = text(question,4000).split(/\n\n(?:What the person sees on SILO's Today page|About:)/,1)[0];
  return /\b(?:create|make|build|draft|start|set up|generate|need|want)\b.{0,80}\b(?:tracker|checklist)\b/i.test(clean)
    && !/\b(?:in|to|on|into)\s+(?:linear|asana|jira|notion|trello|clickup|monday|github)\b/i.test(clean);
}
export function cleanTrackerDraft(raw) {
  const title=text(raw?.title,100);
  if(!title || !Array.isArray(raw?.items)) return null;
  const items=raw.items.slice(0,24).flatMap(row => {
    const item=text(row?.item,140);
    if(!item) return [];
    return [{ item, notes:text(row?.notes,300), status:TRACKER_STATUSES.includes(row?.status) ? row.status : TRACKER_STATUSES[0] }];
  });
  return { title, items };
}
