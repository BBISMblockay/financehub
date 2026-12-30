/* Workflows a person can turn on for themselves (today-control.js, under
 * Suggested and Recurring). Plan and mockup:
 * https://claude.ai/artifact/UiKX8RD1pWYF2fENMD7WZM
 *
 * A workflow is a saved tracker on a schedule and nothing else: turned on, it
 * is an ordinary build of that person's own (silo_builds), run by the same
 * clock, read with their access and their mailbox, and told in their bell.
 * Every step marked "You press" stays a press on the record itself. Nothing
 * is written before Turn on, and Stop keeps what was found.
 *
 * Offered by area, from the desk SILO already keeps for the person: their
 * department's areas and the ones they put first. No company is named here.
 *
 * Only a company's own switch turns it on: entities.meta.workflow_suggestions.
 */
const YOU = true;
const AT = { cadence: 'daily', at: '07:00' };
const OPEN = "coalesce(s.is_open, h.status not in ('Draft','Received','Closed','Cancelled')) and h.effective_arrival_date <= silo_business_today() + 30";

/* needs: the company switches its steps stand on. mail: the tools of the
 * person's own mailbox it reads with, `MAIL` standing for that one mailbox:
 * by its id, so another of the same name is never read in its place. */
export const WORKFLOWS = [
  { key: 'vendor-invoices', area: 'ap', role: 'Finance', name: 'Vendor invoices', about: 'Finds invoices in Gmail and readies each one for you to approve',
    needs: ['ask_silo_actions', 'email_links', 'invoice_workflow', 'bill_approved_notice'], mail: ['search_threads', 'get_thread'],
    steps: [['Reads new vendor emails'], ['Checks SILO for the same bill'], ['Prepares the payment request'], ['Submit', YOU], ['Approve', YOU], ['Tells whoever asked'], ['Shows the bill pay receipt, not sent']],
    stop: 'Stops and asks when two bills fit.',
    schedule: { ...AT, mode: 'append' },
    spec: (MAIL) => ({ kind: 'tracker',
      sources: [{ id: 'C1', kind: 'app', ...MAIL, tool: 'search_threads', rows_path: 'threads', pages: 4,
        arguments: { query: '{subject:invoice subject:bill filename:invoice "invoice attached" "amount due"} newer_than:2d -from:me', pageSize: 50, view: 'THREAD_VIEW_SUMMARY' } }],
      blocks: [{ id: 'emails', type: 'grid', title: 'Vendor emails', source: 'C1', key: 'id', rows_path: 'threads',
        detail: { tool: 'get_thread', argument: 'threadId', text: 'messages.last.plaintextBody', arguments: { messageFormat: 'PLAIN_TEXT' } },
        columns: [{ name: 'Subject', type: 'text', field: 'messages.0.subject' }, { name: 'From', type: 'text', field: 'messages.0.sender' }, { name: 'Received', type: 'text', field: 'messages.0.date' },
          { name: 'Status', type: 'choice', options: ['Open', 'Done'], start: 'Open' }, { name: 'Email', type: 'link', field: 'viewUrl' }] }] }) },
  { key: 'late-orders', area: 'purchasing', role: 'Purchasing', name: 'Late orders and vendor replies', about: 'Finds orders late or due soon and reads what vendors say back',
    needs: ['ask_silo_actions'], mail: ['search_threads'],
    steps: [['Finds orders late or due in 30 days'], ['Drafts the email'], ['Send', YOU], ['Matches the reply to its order'], ['Change the date', YOU]],
    stop: 'Leaves the date blank when a reply names more than one order.',
    schedule: { ...AT, mode: 'refresh' },
    spec: (MAIL) => ({ kind: 'tracker',
      sources: [
        { id: 'R1', kind: 'sql', sql: `select count(*) filter (where h.effective_arrival_date < silo_business_today()) as late, count(*) filter (where h.effective_arrival_date >= silo_business_today()) as due_30
from v_po_header_summary h
left join po_status_options s on s.name = h.status
where ${OPEN}` },
        { id: 'R2', kind: 'sql', sql: `with e as (select po_header_id, max(sent_at) as last_emailed from po_vendor_emails where sent_at is not null group by po_header_id)
select h.po_name, h.factory_name as vendor_name, f.contact_email as vendor_email, h.status, h.effective_arrival_date as due_date,
  (h.effective_arrival_date - silo_business_today()) as days_until_due, h.total_units, e.last_emailed
from v_po_header_summary h
left join factories f on f.id = h.factory_id
left join po_status_options s on s.name = h.status
left join e on e.po_header_id = h.id
where ${OPEN}
order by h.effective_arrival_date` }],
      blocks: [{ id: 'late', type: 'kpi', title: 'Late', source: 'R1', value: 'late', format: 'number' },
        { id: 'due', type: 'kpi', title: 'Due in 30 days', source: 'R1', value: 'due_30', format: 'number' },
        { id: 'orders', type: 'grid', title: 'Open orders', source: 'R2', key: 'po_name', sort: { column: 'Due', dir: 'asc' },
          columns: [{ name: 'PO', type: 'record', field: 'po_name' }, { name: 'Vendor', type: 'text', field: 'vendor_name' }, { name: 'Vendor email', type: 'text', field: 'vendor_email' }, { name: 'Status', type: 'text', field: 'status' },
            { name: 'Due', type: 'date', field: 'due_date' }, { name: 'Days left', type: 'number', field: 'days_until_due' }, { name: 'Units', type: 'number', field: 'total_units' }, { name: 'Last emailed', type: 'date', field: 'last_emailed' },
            { name: 'What they said', type: 'text' }, { name: 'New arrival date', type: 'date' }, { name: 'Reply email', type: 'link' }],
          replies: { ...MAIL, to: 'Vendor email', name: 'PO', since: 'Last emailed', words: 'What they said', date: 'New arrival date', link: 'Reply email' } }] }) },
];
/** The key a "not for me" is kept under, with the person's other ones: the
 *  database takes letters, digits, dots and underscores there, and no hyphen. */
export const noKey = (w) => 'suggest.workflow.' + w.key.replace(/-/g, '_');

/** One id for one person's one workflow in one company, so two presses, two
 *  tabs or two devices can only ever make one. */
export async function idFor(companyId, userId, key) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(['silo-workflow', companyId, userId, key].join('|')))).slice(0, 16);
  h[6] = (h[6] & 15) | 128; h[8] = (h[8] & 63) | 128;
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/** The areas of the business that are this person's: their department's and
 *  the ones they put first, never one they asked to see less of or cannot open. */
export const areasOf = (desk) => new Set(((desk && desk.areas) || []).filter((a) => a.open !== false && a.stance !== 'fewer' && (a.department || a.stance === 'first')).map((a) => a.area));

/** Their own mailbox, able to do what this workflow reads with. */
export function mailboxFor(rows, tools) {
  return (rows || []).find((c) => c.catalog_slug === 'gmail' && c.is_mine && c.enabled && c.has_token !== false && !c.needs_reauth && !c.is_actions_only && tools.every((t) => (c.tool_allowlist || []).includes(t))) || null;
}

/** Reads bound to a mailbox that will not do any more go to the one that will;
 *  null where there is nothing to change. */
export function rebound(spec, rows, tools, box) {
  const next = JSON.parse(JSON.stringify(spec || {})), g = (next.blocks || []).find((b) => b.type === 'grid' && b.replies);
  const gone = [...(next.sources || []).filter((s) => s.kind === 'app'), ...(g ? [g.replies] : [])]
    .filter((x) => x.connection_id && !mailboxFor((rows || []).filter((c) => c.id === x.connection_id), tools));
  gone.forEach((x) => Object.assign(x, boxOf(box)));
  return gone.length ? next : null;
}
const boxOf = (box) => ({ connection: box.label, connection_id: box.id });

/** o = { db, companyId, userId, meta, builds (silo-builds.mjs), desk() } */
export function create(o) {
  const able = WORKFLOWS.filter((w) => w.needs.every((k) => o.meta && o.meta[k] === 'on'));
  const ids = new Map();
  let have = new Map(), boxes = [], ready = false;
  const idOf = async (w) => { if (!ids.has(w.key)) ids.set(w.key, await idFor(o.companyId, o.userId, w.key)); return ids.get(w.key); };

  /** What of these this person has, and which mailbox they have. */
  async function load() {
    ready = false;
    if (!able.length) { ready = true; return; }
    const all = await Promise.all(able.map(idOf));
    const [b, c] = await Promise.all([
      o.db.from('silo_builds').select('id, title, schedule').in('id', all).eq('company_entity_id', o.companyId).eq('created_by', o.userId),
      o.db.from('silo_mcp_connections_v').select('id, label, catalog_slug, is_mine, enabled, needs_reauth, has_token, is_actions_only, tool_allowlist').eq('company_entity_id', o.companyId)]);
    if (b.error || c.error) throw new Error('Workflows could not be read.');
    have = new Map((b.data || []).map((x) => [x.id, x])); boxes = c.data || []; ready = true;
  }
  const running = (w) => { const b = have.get(ids.get(w.key)); return !!(b && b.schedule); };
  /** The ones for this person that are not on and not turned down. */
  function offers(declined) {
    if (!ready) return [];
    const mine = areasOf(o.desk());
    return able.filter((w) => mine.has(w.area) && !running(w) && !declined(noKey(w)))
      .map((w) => ({ key: noKey(w), kind: 'workflow', flow: w, title: w.name, why: w.role + ' · ' + w.about, when: o.builds.core.scheduleLabel(w.schedule).split(' · ')[0], mail: !!mailboxFor(boxes, w.mail) }));
  }
  /** Which workflow a build on the schedule is, or null. */
  const of = (id) => able.find((w) => ids.get(w.key) === id) || null;

  /** Turned on: their own tracker, made once, or the one they stopped. */
  async function turnOn(key) {
    const w = able.find((x) => x.key === key);
    if (!w) throw new Error('This workflow is not here any more.');
    await load();
    const id = await idOf(w), box = mailboxFor(boxes, w.mail);
    if (running(w)) return { id, schedule: have.get(id).schedule };
    if (!box) throw new Error('Connect your Gmail first.');
    if (have.has(id)) {
      const was = await o.db.from('silo_builds').select('spec, version').eq('id', id).eq('created_by', o.userId).maybeSingle();
      if (was.error || !was.data) throw new Error('That was not turned on.' + (was.error ? ' ' + was.error.message : ''));
      const spec = rebound(was.data.spec, boxes, w.mail, box);
      let q = o.db.from('silo_builds').update({ schedule: w.schedule, ...(spec ? { spec } : {}) }).eq('id', id).eq('created_by', o.userId);
      if (spec) q = q.eq('version', was.data.version);
      const r = await q.select('id, schedule, next_run_at');
      if (r.error || !(r.data || []).length) throw new Error('That was not turned on.' + (r.error ? ' ' + r.error.message : ''));
      return r.data[0];
    }
    const model = o.builds.normalise({ title: w.name, spec: w.spec(boxOf(box)), rows: [], schedule: w.schedule });
    const r = await o.db.from('silo_builds').insert({ id, company_entity_id: o.companyId, ...o.builds.rowOf(model) }).select('id, schedule, next_run_at').single();
    if (r.error) {
      // Made a moment ago in another tab: that one is it.
      if (r.error.code === '23505') { await load(); if (running(w)) return { id, schedule: have.get(id).schedule }; }
      throw new Error('That was not turned on. ' + r.error.message);
    }
    return r.data;
  }
  /** Off the clock; the tracker and its rows stay. */
  async function stop(id) {
    const r = await o.db.from('silo_builds').update({ schedule: null }).eq('id', id).eq('created_by', o.userId).select('id');
    if (r.error || !(r.data || []).length) throw new Error('That was not stopped.' + (r.error ? ' ' + r.error.message : ''));
  }
  return { load, known: () => Promise.all(able.map(idOf)), offers, of, turnOn, stop, named: (k) => { const w = WORKFLOWS.find((x) => noKey(x) === k); return w ? w.name : ''; } };
}
if (typeof window !== 'undefined') window.SiloWorkflows = Object.freeze({ create, WORKFLOWS });
