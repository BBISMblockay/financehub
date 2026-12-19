// Same archive field/trigger as Launch Calendar, with an exact reviewed
// compare-and-set and a confirmed receipt. Never deletes or sends anything.
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PROJECTION = 'id,company_entity_id,title,launch_date,status,archived_at';

async function activeLaunchWorkspace({ db, companyId, userId }) {
  if (!ID.test(companyId || '') || !userId) throw Error('Sign in to a workspace first.');
  const session = await db.auth.getUser();
  if (session.error || session.data?.user?.id !== userId) throw Error('Your sign-in changed. Reload the workspace.');
  const profile = await db.from('profiles').select('active_company_id,is_active').eq('id', userId).single();
  if (profile.error || profile.data?.active_company_id !== companyId || profile.data?.is_active !== true) {
    throw Error('Your active workspace changed. Reload before editing.');
  }
}

function unresolvedReceipt(message) {
  return Object.assign(Error(message), { reopenRequired: true });
}

export async function saveReviewedLaunchArchive({ ctx, launch, archive, reviewed, now = () => new Date() }) {
  if (reviewed !== true || typeof archive !== 'boolean' || !ID.test(launch?.id || '') ||
      launch.company_entity_id !== ctx?.companyId || archive === Boolean(launch.archived_at)) {
    throw Error('Review an exact launch and choose a different archive state.');
  }
  await activeLaunchWorkspace(ctx);
  // The workspace may have switched this action off for this person since review.
  const switchedOn = await ctx.db.rpc('silo_operation_on_for_me', { p_capability: 'archive_launch' });
  if (switchedOn?.error || switchedOn?.data !== true) throw Error('Archiving a launch is turned off for you in this workspace.');
  const archiveTimestamp = archive ? now().toISOString() : null;
  let update = ctx.db.from('launch_calendar').update({ archived_at: archiveTimestamp })
    .eq('id', launch.id).eq('company_entity_id', ctx.companyId);
  // All reviewed database fields are on this row, so they can be checked
  // atomically in the very UPDATE that runs under the caller’s table RLS.
  for (const column of ['title', 'launch_date', 'status', 'archived_at']) {
    update = launch[column] == null ? update.is(column, null) : update.eq(column, launch[column]);
  }
  // Always recheck scope after waiting, even if the request threw. A stale tab
  // must not display a receipt from the workspace it just left.
  let response;
  try {
    response = await update.select(PROJECTION + ',archived_by').maybeSingle();
  } catch { /* a dropped response does not tell us whether the write landed */ }
  try {
    await activeLaunchWorkspace(ctx);
  } catch {
    throw unresolvedReceipt('Your sign-in or workspace could not be verified after the request. Return to the original workspace to check the saved status.');
  }
  if (!response || response.error || !Object.hasOwn(response, 'data')) {
    throw unresolvedReceipt('The change could not be confirmed. Use Check saved status before trying again.');
  }
  const { data } = response;
  if (data === null) {
    throw unresolvedReceipt('No row was updated. The launch may have changed since review, or your account cannot edit it. Check the saved status before starting a new review.');
  }
  if (data?.id !== launch.id || data.company_entity_id !== ctx.companyId ||
      (archive ? (!data.archived_at || data.archived_by !== ctx.userId || Date.parse(data.archived_at) !== Date.parse(archiveTimestamp))
        : (data.archived_at !== null || data.archived_by !== null))) {
    throw unresolvedReceipt('The response could not verify the reviewed change. Use Check saved status before trying again.');
  }
  return { launchId: data.id, title: data.title, archived: archive, archivedAt: data.archived_at };
}

export async function listLaunchArchiveReview(ctx, archive, exactTitle = '') {
  if (typeof archive !== 'boolean') throw Error('Choose archive or restore first.');
  const search = String(exactTitle || '').trim();
  if (search.length > 160) throw Error('Enter the exact launch title, up to 160 characters.');
  await activeLaunchWorkspace(ctx);
  let query = ctx.db.from('launch_calendar').select(PROJECTION).eq('company_entity_id', ctx.companyId);
  query = archive ? query.is('archived_at', null) : query.not('archived_at', 'is', null);
  if (search) query = query.eq('title', search);
  const { data, error } = await query.order('launch_date', { ascending: false }).limit(100);
  await activeLaunchWorkspace(ctx);
  if (error || !Array.isArray(data)) throw Error('Launches could not be loaded.');
  return { rows: data.filter(row => ID.test(row.id) && row.company_entity_id === ctx.companyId), capped: data.length === 100 };
}

export async function checkSavedLaunchArchive({ ctx, launch }) {
  if (!ID.test(launch?.id || '') || launch.company_entity_id !== ctx.companyId) throw Error('Choose a launch from this workspace.');
  await activeLaunchWorkspace(ctx);
  const { data, error } = await ctx.db.from('launch_calendar').select(PROJECTION)
    .eq('id', launch.id).eq('company_entity_id', ctx.companyId).maybeSingle();
  await activeLaunchWorkspace(ctx);
  if (error || data?.id !== launch.id || data.company_entity_id !== ctx.companyId || !Object.hasOwn(data, 'archived_at')) {
    throw Error('Saved status is not available for this launch in the current workspace.');
  }
  // Observation only: it cannot prove who changed the record or whether a
  // disconnected command is still processing. Never retry on this read.
  return { title: data.title, archived: Boolean(data.archived_at) };
}

export async function mountBeaconLaunchArchive(root, ctx, { archive } = {}) {
  const d = root.ownerDocument;
  const node = (tag, text = '', cls = '') => {
    const n = d.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n;
  };
  const control = (title, cls = '') => {
    const button = node('button', title, cls); button.type = 'button'; return button;
  };
  const panel = node('section', '', 'tc-sheet tc-native-work');
  const title = node('h2', archive ? 'Archive launch' : 'Restore launch', 'tc-headline');
  const note = node('p', archive ? 'Archive hides the launch from the calendars. It does not delete the record or erase sales history.'
    : 'Restore shows the launch on the calendars again. It does not launch or publish anything.');
  const search = node('input'); search.type = 'text'; search.maxLength = 160;
  const searchLabel = node('label', 'Exact launch title '); searchLabel.append(search);
  const find = control('Find launches', 'bcn-btn bcn-btn--ghost');
  const picker = node('select'); picker.setAttribute('aria-label', 'Choose exact launch');
  const details = node('p');
  const review = node('input'); review.type = 'checkbox'; review.disabled = true;
  const label = node('label', 'I reviewed this exact launch. '); label.append(review);
  const button = control(archive ? 'Confirm archive' : 'Confirm restore', 'bcn-btn bcn-btn--primary'); button.disabled = true;
  const check = control('Check saved status', 'bcn-btn bcn-btn--ghost'); check.hidden = true;
  const status = node('p', 'Loading launches…', 'tc-muted'); status.setAttribute('role', 'status');
  panel.append(title, note, searchLabel, find, picker, details, label, button, check, status); root.replaceChildren(panel);
  let rows = [], busy = false, unresolved = null;
  function resetSelection() {
    review.checked = false; review.disabled = !picker.value || !!unresolved; button.disabled = true;
    const row = rows.find(r => r.id === picker.value);
    details.textContent = row ? [row.title || 'Untitled launch', row.launch_date || 'No date',
      'Status: ' + (row.status || 'Not set'), row.archived_at && 'Archived at: ' + row.archived_at].filter(Boolean).join(' · ') : '';
  }
  async function load() {
    if (busy || unresolved) return;
    busy = true; find.disabled = search.disabled = picker.disabled = button.disabled = review.disabled = true;
    picker.replaceChildren(); rows = []; resetSelection();
    status.textContent = 'Loading launches…';
    try {
      const result = await listLaunchArchiveReview(ctx, archive, search.value);
      rows = result.rows;
      const prompt = node('option', 'Choose exact launch'); prompt.value = ''; picker.append(prompt);
      rows.forEach(row => {
        const opt = node('option', (row.title || 'Untitled launch') + ' · ' + (row.launch_date || 'No date') + ' · ' +
          (row.status || 'No status') + ' · ' + row.id.slice(0, 8));
        opt.value = row.id; picker.append(opt);
      });
      status.textContent = result.capped ? 'Showing 100 matches. Enter the exact launch title to search the full workspace.'
        : rows.length ? 'No changes yet.' : 'No matching launches. Check the title and whether the launch is already archived.';
    } catch (error) { status.textContent = error.message || 'Could not load launches.'; }
    finally { busy = false; find.disabled = search.disabled = picker.disabled = false; }
  }
  find.addEventListener('click', load);
  picker.addEventListener('change', resetSelection);
  review.addEventListener('change', () => { button.disabled = !review.checked || !!unresolved; });
  button.addEventListener('click', async () => {
    if (busy || unresolved || !review.checked) return;
    const launch = rows.find(r => r.id === picker.value);
    busy = true; find.disabled = search.disabled = button.disabled = picker.disabled = review.disabled = true;
    try {
      const receipt = await saveReviewedLaunchArchive({ ctx, launch, archive, reviewed: review.checked });
      status.textContent = (receipt.archived ? 'Launch archived: ' : 'Launch restored: ') + receipt.title + ' · ' + receipt.launchId;
      picker.selectedOptions[0]?.remove(); picker.value = ''; resetSelection();
    } catch (error) {
      if (error.reopenRequired === true) {
        unresolved = launch; check.hidden = !unresolved;
      }
      status.textContent = error.message || 'No launch change was confirmed.';
    } finally {
      busy = false; find.disabled = search.disabled = picker.disabled = !!unresolved;
      review.checked = false; review.disabled = !!unresolved || !picker.value;
    }
  });
  check.addEventListener('click', async () => {
    if (busy || !unresolved) return;
    busy = true; check.disabled = true;
    try {
      const saved = await checkSavedLaunchArchive({ ctx, launch: unresolved });
      status.textContent = 'Saved status: ' + (saved.archived ? 'Archived' : 'On calendar') + ' · ' + saved.title +
        '. This check made no changes. The prior request was not confirmed.';
    } catch (error) { status.textContent = error.message || 'Could not verify saved status.'; }
    finally { busy = false; check.disabled = false; }
  });
  await load();
}
