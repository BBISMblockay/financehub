// Scoped native canvas writes. Review is an explicit page interaction; DB RLS
// remains the authority. No tool, schedule, connector, or dispatch runs here.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REPORT_FIELDS = 'id,company_entity_id,created_by,title,visibility,question,answer,source,queries_run,parameters';
const compact = (x) => String(x ?? '').trim();
const fail = (message) => { throw new Error(message); };
const shape = (v) => Array.isArray(v) ? v.map(shape)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, shape(v[k])])) : v;

async function currentActor({ db, companyId, userId, isCurrent }) {
  const stillOnCanvas = () => typeof isCurrent !== 'function' || isCurrent() === true;
  if (!stillOnCanvas()) fail('The active workspace changed. Reopen the review.');
  if (!db || !UUID.test(companyId || '') || !UUID.test(userId || '')) fail('Sign in to a workspace first.');
  const identity = await db.auth.getUser();
  if (identity.error || identity.data?.user?.id !== userId) fail('Sign in again before saving.');
  const profile = await db.from('profiles').select('active_company_id,is_active').eq('id', userId).single();
  if (profile.error || profile.data?.is_active !== true || profile.data.active_company_id !== companyId || !stillOnCanvas()) fail('The active workspace changed. Reopen the review.');
  const after = await db.auth.getUser();
  if (after.error || after.data?.user?.id !== userId || !stillOnCanvas()) fail('The active workspace changed. Reopen the review.');
}

async function writeResult(work) {
  try { return await work(); } catch { return { error: true }; }
}

function completedReportQueries(answer) {
  const list = answer?.res?.queries;
  const good = answer?.res?.good;
  if (!Array.isArray(list) || !Array.isArray(good) || !good.length
      || good.some(i => !Number.isInteger(i) || i < 0 || i >= list.length || typeof list[i] !== 'string')) {
    fail('Ask for a report with a completed data query first.');
  }
  const verified = new Set(good);
  const queries = list.filter((_, i) => verified.has(i)).map(compact);
  if (!queries.length || queries.some(query => !query || query.length > 80000)) fail('The completed query cannot be saved.');
  return queries;
}

export function reviewedReport(answer, title, dateHelper) {
  // Only successful queries on the actual Beacon answer can be saved.
  // Keep them as separate result sets in native report order, not just the
  // picture's last query. The later execution still uses viewer RLS.
  const queries = completedReportQueries(answer);
  const question = compact(answer?.q);
  if (!question || typeof answer?.res?.answer !== 'string') fail('Ask for a report with a completed data query first.');
  const name = compact(title);
  if (!name || name.length > 120) fail('Enter a report name of 1–120 characters.');
  const date = dateHelper?.forAutoSave?.(queries, question);
  const proposed = date?.plan;
  const plan = Array.isArray(proposed?.queries) && proposed.queries.length === queries.length
    && proposed.queries.every(q => typeof q === 'string' && q.trim()) && Array.isArray(proposed.parameters)
    ? proposed : null;
  return { title: name, question, answer: answer.res.answer.slice(0, 20000),
    queries_run: plan ? plan.queries : queries, source: 'ask_silo', visibility: 'private',
    ...(plan ? { parameters: plan.parameters } : {}) };
}

export async function saveReviewedReport(context, answer, { title, requestId, reviewed, dateHelper } = {}) {
  if (reviewed !== true || !UUID.test(requestId || '')) fail('Review the report before saving.');
  const { db, companyId, userId } = context;
  const payload = reviewedReport(answer, title, dateHelper);
  await currentActor(context);
  const rows = () => db.from('silo_chat_saved_reports').select(REPORT_FIELDS)
    .eq('id', requestId).eq('company_entity_id', companyId).eq('created_by', userId).eq('visibility', 'private');
  const read = await rows().maybeSingle();
  await currentActor(context);
  if (read.error) fail('Could not check whether this report was already saved.');
  const agree = (value) => value?.id === requestId && value.company_entity_id === companyId
    && value.created_by === userId && Object.keys(payload).every(k =>
      JSON.stringify(shape(value[k] ?? null)) === JSON.stringify(shape(payload[k] ?? null)));
  if (read.data) {
    if (!agree(read.data)) fail('That save receipt belongs to a different report review.');
    return { id: read.data.id, title: read.data.title, repeated: true };
  }
  const result = await writeResult(() => db.from('silo_chat_saved_reports')
    .insert({ ...payload, id: requestId, company_entity_id: companyId, created_by: userId })
    .select(REPORT_FIELDS).single());
  await currentActor(context);
  if (!result.error && agree(result.data)) return { id: result.data.id, title: result.data.title, repeated: false };
  // An ambiguous response and a racing click both reuse the same UUID.
  const after = await writeResult(() => rows().maybeSingle());
  await currentActor(context);
  if (!after.error && agree(after.data)) return { id: after.data.id, title: after.data.title, repeated: true };
  fail('The report save was not confirmed. Retry the same review.');
}

function ownReport(context, query) {
  return query.eq('company_entity_id', context.companyId).eq('created_by', context.userId).eq('visibility', 'private');
}

export async function listOwnPrivateReports(context, exactTitle) {
  const title = compact(exactTitle);
  if (!title || title.length > 120) fail('Enter the report title as it appears in Reports.');
  await currentActor(context);
  const result = await ownReport(context, context.db.from('silo_chat_saved_reports').select('id,company_entity_id,created_by,visibility,title'))
    .eq('title', title).limit(12);
  await currentActor(context);
  if (result.error) fail('Could not read your private reports.');
  return Array.isArray(result.data) ? result.data : [];
}

export async function renameReviewedReport(context, { report, next, reviewed } = {}) {
  const { db, companyId, userId } = context;
  const name = compact(next);
  const old = report?.title;
  if (reviewed !== true || !UUID.test(report?.id || '') || report.company_entity_id !== companyId
      || report.created_by !== userId || report.visibility !== 'private' || typeof old !== 'string'
      || !old || !name || name.length > 120 || old === name) fail('Review a new title for your own private report first.');
  await currentActor(context);
  const result = await writeResult(() => ownReport(context, db.from('silo_chat_saved_reports').update({ title: name })
    .eq('id', report.id)).eq('title', old).select('id,title').maybeSingle());
  await currentActor(context);
  if (!result.error && result.data?.id === report.id && result.data.title === name) return { id: result.data.id, title: result.data.title, repeated: false };
  const current = await writeResult(() => ownReport(context, db.from('silo_chat_saved_reports').select('id,title').eq('id', report.id)).maybeSingle());
  await currentActor(context);
  if (!current.error && current.data?.id === report.id && current.data.title === name) return { id: current.data.id, title: current.data.title, repeated: true };
  if (result.error || current.error || !current.data) fail('The report rename was not confirmed. Retry the same review.');
  fail('That report changed since you reviewed it. Open it again.');
}

function panel(root, heading) {
  root.replaceChildren();
  const d = root.ownerDocument;
  const make = (tag, label, parent = root) => {
    const n = d.createElement(tag);
    if (label) n.textContent = label;
    parent.appendChild(n);
    return n;
  };
  make('h3', heading);
  const outcome = make('p');
  outcome.setAttribute('aria-live', 'polite');
  const run = async (button, work) => {
    button.disabled = true;
    try { await work(); } catch (error) { outcome.textContent = error.message || 'Not confirmed.'; }
    finally { button.disabled = false; }
  };
  const input = (title, val, type = 'text') => {
    const label = make('label', title);
    const field = make('input', null, label);
    field.type = type;
    if (type === 'text') { field.maxLength = 120; field.value = val || ''; }
    return field;
  };
  const button = (title, cb) => {
    const b = make('button', title);
    b.type = 'button';
    b.addEventListener('click', () => run(b, cb));
    return b;
  };
  return { d, make, outcome, input, button };
}

export function mountPrivateReportSave(root, context, { answer, title, dateHelper } = {}) {
  if (typeof context.isCurrent === 'function' && !context.isCurrent()) { root.replaceChildren(); return; }
  const { d, make, outcome, input, button } = panel(root, 'Save a private report');
  const titleField = input('Report title ', (title || answer?.q || '').slice(0, 120));
  make('p', 'This keeps the completed data result in your private reports. It does not send or schedule anything.');
  let queries;
  try { queries = completedReportQueries(answer); }
  catch (error) {
    outcome.textContent = error.message;
    titleField.disabled = true;
    return;
  }
  const preview = make('details');
  preview.open = true;
  make('summary', 'Review the answer and query', preview);
  make('p', compact(answer.q).slice(0, 300), preview);
  const shown = compact(answer.res.answer);
  make('p', shown.slice(0, 2000) + (shown.length > 2000 ? '…' : ''), preview);
  make('p', queries.length + (queries.length === 1 ? ' completed data query' : ' completed data queries; saved as separate datasets'), preview);
  for (const sql of queries) make('pre', sql.slice(0, 1000) + (sql.length > 1000 ? '…' : ''), preview);
  const reviewed = input('I’ve reviewed this report and want to keep it. ', '', 'checkbox');
  let key, lastTitle;
  const save = button('Save private report', async () => {
    if (!reviewed.checked) fail('Review the report and check the box first.');
    const name = compact(titleField.value);
    reviewedReport(answer, name, dateHelper);
    if (!key) { key = d.defaultView.crypto.randomUUID(); lastTitle = name; }
    if (name !== lastTitle) fail('Keep the same title while retrying this save, or reopen the review.');
    const receipt = await saveReviewedReport(context, answer, { title: name, requestId: key, reviewed: true, dateHelper });
    if (typeof context.isCurrent === 'function' && !context.isCurrent()) return;
    outcome.textContent = 'Private report saved: ' + receipt.title + '. Reference: ' + receipt.id;
    save.remove(); titleField.disabled = reviewed.disabled = true;
  });
}

export function mountPrivateReportRename(root, context, { reportTitle, nextTitle } = {}) {
  if (typeof context.isCurrent === 'function' && !context.isCurrent()) { root.replaceChildren(); return; }
  const { make, outcome, input, button } = panel(root, 'Rename a private report');
  const find = input('Exact current title ', reportTitle);
  const next = input('New title ', nextTitle);
  const label = make('label', 'Matching report ');
  const select = make('select', null, label);
  select.setAttribute('aria-label', 'Matching private report');
  const reviewed = input('I’ve reviewed this exact report and title change. ', '', 'checkbox');
  let rows = [];
  const clear = () => { rows = []; select.replaceChildren(); reviewed.checked = false; };
  find.addEventListener('input', clear);
  next.addEventListener('input', () => { reviewed.checked = false; });
  select.addEventListener('change', () => { reviewed.checked = false; });
  button('Find my private report', async () => {
    clear();
    const requested = find.value;
    const matches = await listOwnPrivateReports(context, requested);
    if (find.value !== requested || (typeof context.isCurrent === 'function' && !context.isCurrent())) return;
    rows = matches;
    const initial = make('option', 'Choose a report', select);
    initial.value = '';
    for (const row of rows) {
      const pick = make('option', row.title + ' · ' + row.id.slice(0, 8), select);
      pick.value = row.id;
    }
    outcome.textContent = rows.length ? 'Choose the exact report and verify the new title.' : 'No private report matched that title.';
  });
  const save = button('Rename private report', async () => {
    const receipt = await renameReviewedReport(context, { report: rows.find(row => row.id === select.value),
      next: next.value, reviewed: reviewed.checked });
    if (typeof context.isCurrent === 'function' && !context.isCurrent()) return;
    outcome.textContent = (receipt.repeated ? 'Your report already has this title: ' : 'Private report renamed to ') + receipt.title + '. Reference: ' + receipt.id;
    save.remove(); next.disabled = find.disabled = select.disabled = reviewed.disabled = true;
  });
}
