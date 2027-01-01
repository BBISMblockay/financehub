/* /v2/today.html?canvas=beacon — SILO builds (silo-builds.mjs).
 *
 * Blake, 2026-12-22: "our trackers / custom builds need to merge together";
 * "ability to add to, generate off of etc like we do with artifacts"; the
 * acceptance case: "every morning, look in Gmail for emails from Brett from
 * the day before and add them to a tracker". Plan:
 * https://claude.ai/artifact/FABMGxgk6v1zQrbzUjuj7q
 *
 * What this suite holds:
 *   1. a build from an answer is drawn as one thing: its title, where it
 *      reads from, its schedule, and an editable typed table
 *   2. drawing a build reads SILO as the person; it never calls a connected
 *      app on its own -- only Refresh does, through the person's connection
 *   3. the person's own columns (Status, an added Owner) survive a refresh;
 *      "add new rows" adds only rows never seen, at the top
 *   4. Save writes ONE row of only what a person may change; a second save is
 *      an update over the version it opened, and a lost race shows the latest
 *   5. a change asked for is sent as the build itself, with no chat history;
 *      the result stays the same build; "New from this" is a new one
 *   6. a shared build someone else owns cannot be saved over, only copied
 *   7. Versions restores an earlier one; a grid row opens its own review
 *   8. a block naming a source the build does not hold is never drawn
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('silo-builds');

const MUT = process.env.SILO_BUILDS_MUTATION || '';
const MUTATIONS = {
  // Stopped in another tab, a copy opened before starts it again when it saves.
  clockback: ['/silo-builds.mjs', "!sameClock(was.schedule, row.schedule)", "true"],
  // Its clock, turned off here, is not saved.
  clockkept: ['/silo-builds.mjs', "!sameClock(was.schedule, row.schedule)", "false"],
  // The open copy goes on saying it runs.
  clocksaid: ['/silo-builds.mjs', "if (sameClock(st.build.schedule, row.schedule)) st.build.schedule = now;", ""],
  // A change asked of SILO reads the first page only from then on.
  pageslost: ['/silo-builds.mjs', "  samePages(base, out);", ""],
  // Someone else's build stays bound to their mailbox in this person's copy.
  boxtheirs: ['/silo-builds.mjs', "st.build.created_by !== o.userId) anyBox(st.build);", "0) anyBox(st.build);"],
  // Only the first page of a list is read; or the rest is not said.
  onepage: ['/silo-build-core.mjs', "if (!next || page >= most)", "if (true)"],
  quietmore: ['/silo-builds.mjs', "if (x.more) unsearched =", "if (0) unsearched ="],
  // A block may name any source, not only the build's own.
  anysource: ['/silo-builds.mjs', "    if (CHART[b.type]) return ids.has(b.source) && sources.find((s) => s.id === b.source).kind === 'sql';", "    if (CHART[b.type]) return true;"],
  // Opening a build reads the connected app by itself.
  appondraw: ['/silo-builds.mjs', "    const out = await refresh(st.build, o, { withApps: false, draft: st.draft, replies: st.draft || !st.build.id });", "    const out = await refresh(st.build, o, { withApps: true });"],
  // Whoever opens a shared build searches their own mailbox into it.
  otherbox: ['/silo-builds.mjs', "(!build.created_by || build.created_by === o.userId)", "true"],
  // Only a look in the mailbox takes away an answer to an email since sent again.
  replystale: ['/silo-builds.mjs', "build.rows = R.applyReplies(build.rows, grid.replies, looked).rows;", "if (looked) build.rows = R.applyReplies(build.rows, grid.replies, looked).rows;"],
  // A save from another tab loses which rows were just looked for.
  replyturns: ['/silo-reply-match.mjs', "  if (later) row._look = mine._look;", ""],
  // A long reply is one cut line.
  replycut: ['/silo-builds.mjs', "!!(grid.replies && grid.replies.words === c.name)", "false"],
  // The email a reply came in is an address to read, not a link to open.
  replyurl: ['/silo-builds.mjs', "if (by && canEdit && grid.replies && grid.replies.link === c.name) {", "if (0) {"],
  // The email SILO linked can be opened and never changed.
  replyfixed: ['/silo-builds.mjs', "cell.replaceWith(field); field.focus();", ""],
  // Opened again while typed in: the row as it was before comes up.
reopenold: ['/today-canvas.js', "going = going.filter(function (s) { return s.buildCtl.saving; });", "going = [];"],
  // A read older than what was saved meanwhile takes its place.
  reopenolder: ['/today-canvas.js', "> (m.version || 0); })[0]; };", "> 1e9; })[0]; };"],
  // Only a build opened by itself is looked after, not one in an answer.
  reopenanswer: ['/today-canvas.js', "var shown = function () { return [S.siloBuild, S.ask]", "var shown = function () { return [S.siloBuild]"],
  // A renamed column is no longer the one replies go in.
  replyrename: ['/silo-builds.mjs', "keepReplies(g, was.name, col.name)", "keepReplies(g)"],
  // A mailbox that could not be searched reads as checked.
  replysilent: ['/silo-builds.mjs', "if (out.unsearched) return", "if (0) return"],
  // The first read of a change drops the rows it no longer finds, notes and all.
  draftread: ['/silo-builds.mjs', "      if (draft) {", "      if (0) {"],
  // Reopening a chat takes the place of what was typed and not saved.
  heldlost: ['/today-canvas.js', "        var held = ", "        var held = 0 && "],
  // A row taken out in a chat takes what was typed in it since.
  heldrow: ['/today-canvas.js', "!((made.removed_rows || []).length) && ", ""],
  // Two reads that name their key alike are taken for one read.
  keyonly: ['/silo-builds.mjs', "sorted({ ...read, arguments: read.arguments || {}, key: g.key })", "[read.kind, g.key]"],
  // A save goes past edits still held on that build.
  heldtwin: ['/silo-builds.mjs', "...(!held && sameRows(", "...(sameRows("],
  // A build of other rows takes the place of one that shares its name.
  otherrows: ['/silo-builds.mjs', "&& sameRows(there, st.build) ? ", "? "],
  // Two builds' own r1 are taken for one row.
  samekeys: ['/silo-builds.mjs', "if (!g || !g.source) fresh.rows = ", "if (0) fresh.rows = "],
  // Adding new rows also rewrites the ones already there, blanking the person's own columns.
  appendover: ['/silo-build-core.mjs', "      if (was) {", "      if (was) { for (const n of own) was[n] = '';"],
  // Save writes over a build that changed since it was opened.
  noversion: ['/silo-builds.mjs', "        if (Number.isInteger(st.build.version)) q = q.eq('version', st.build.version);", "        void 0;"],
  // A revision forgets which build it was, so Save makes a second one.
  reviselost: ['/silo-builds.mjs', "    for (const k of ['id', 'version', 'shared', 'created_by', 'forked_from']) if (base[k] !== undefined) out[k] = base[k];", "    void 0;"],
  // A change SILO made to a saved build reads as saved, so it cannot be kept.
  revisesaved: ['/today-canvas.js', "      changed: !!(state.buildRevision && (!state.buildMissed || state.buildRevision.changed)),", ""],
  // The chat history rides along with a change to the build.
  withhistory: ['/today-canvas.js', "    var turns = revision || a.buildRevision ? [] : S.askLog.slice(-ASK_TURNS);", "    var turns = revision ? [] : S.askLog.slice(-ASK_TURNS);"],
  // Someone else's shared build offers Save.
  saveothers: ['/silo-builds.mjs', "  const mine = () => !st.build.id || !st.build.created_by || st.build.created_by === o.userId;", "  const mine = () => true;"],
  // A change to the build drops the person's rows when none come back.
  reviserows: ['/silo-builds.mjs', "  if (!fresh.length) return kept;", "  if (!fresh.length) return [];"],
  // What the change happened to read replaces the rows that were there.
  revisereplaces: ['/silo-builds.mjs', "    out.rows = revisedRows(base, result, was, now, result.schedule);", "    out.rows = result.rows.length ? result.rows : revisedRows(base, result, was, now, result.schedule);"],
  // An answer read back from a chat is a new build, so Save makes a second one.
  chatcopies: ['/today-canvas.js', "      if (a.fromChat && made) {", "      if (0) {"],
  // The build a chat's answer was saved as is not looked for.
  savedasnew: ['/silo-builds.mjs', "    if (saved) return { saved };", ""],
  // An old change is laid over a build saved again since.
  oldchange: ['/silo-builds.mjs', "return (v.data || []).length < 50 && (v.data || []).every(same) ? { base } : { moved: base };", "return { base };"],
  // A copy is taken for the build its answer was saved as.
  copyasks: ['/silo-builds.mjs', "        delete copy.spec.asks; delete", "        delete"],
  // A second build of the same name is saved without a word.
  samename: ['/silo-builds.mjs', "        if (there) {", "        if (0) {"],
  // A failed save is said once and gone.
  fleeting: ['/silo-builds.mjs', "m) => { st.problem = m; say(", "m) => { say("],
  // A change made in an answer is gone when the page moves on.
  answerlost: ['/today-canvas.js', "[S.siloBuild, S.ask].forEach(", "[S.siloBuild].forEach("],
  // A change typed to SILO over an open build becomes a new build.
  bartonew: ['/today-canvas.js', "      && openBuild.buildCtl.asked(", "      && 0 && openBuild.buildCtl.asked("],
  // The page can be closed on unsaved work without a word.
  closesaway: ['/today-canvas.js', "if (S.preview && (unsavedBuilds().length || ", "if (S.preview && (0 || "],
  // A change that did nothing is told as made.
  nochange: ['/today-canvas.js', "!a.fromChat && B.sameBuild(", "0 && B.sameBuild("],
  // Delete goes without asking.
  deletenow: ['/silo-builds.mjs', "    keep.focus();\n  };", "    keep.focus(); go.click();\n  };"],
  // A delete the database refused is told as done.
  deletelies: ['/silo-builds.mjs', "      if (!(r.data || []).length) return failed('it is no longer there, or it is not yours.');\n", ""],
  // A column added to a build that adds rows stays empty on the rows it can read.
  newcolblank: ['/silo-build-core.mjs', "        if (blank.length) filled.set(", "        if (0) filled.set("],
  // Editing a cell rebuilds the header, so the next press (Refresh) is lost.
  // A revision that says nothing about the schedule drops it.
  scheduledropped: ['/silo-builds.mjs', "    schedule: raw.schedule === undefined ? undefined : C.cleanSchedule(raw.schedule),", "    schedule: C.cleanSchedule(raw.schedule),"],
  // Restoring a version re-reads the sources over its rows.
  restoreread: ['/silo-builds.mjs', "touch(); void readFigures();", "touch(); void run();"],
  // Refresh marks a change only when rows were added, so an edited row is never offered for Save.
  dirtyonadd: ['/silo-builds.mjs', "    if (st.build.id && JSON.stringify(st.build.rows || []) !== before) { st.dirty = true; st.seq++; }", "    if (out.added && st.build.id) { st.dirty = true; st.seq++; }"],
  // The list reads only the table, so a shared build (now owner-only there) never shows.
  sharedlist: ['/silo-builds.mjs', "    o.db.rpc('silo_builds_shared', {}),", "    Promise.resolve({ data: [] }),"],
  // A source's web address or ISO time is drawn raw.
  rawcells: ['/silo-builds.mjs', "    const when = readableTime(raw);", "    const when = null;"],
  // A sourced amount is drawn as it came ("5"), and left-aligned.
  rawmoney: ['/silo-builds.mjs', "    if (NUMERIC.has(col.type)) return el('span', 'bcn-num', readableNumber(col.type, value));", "    if (NUMERIC.has(col.type)) return el('span', 'bcn-num', value);"],
  // A rate is cut to two places, so 0.004 reads as 0.00.
  roundrate: ['/silo-builds.mjs', "  return n.toLocaleString('en-US', { maximumFractionDigits: 20 });", "  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });"],
  leftmoney: ['/silo-builds.mjs', "      if (NUMERIC.has(c.type)) td.style.textAlign = 'right';", "      void 0;"],
  // A due date already behind today reads like any other.
  nopastdue: ['/silo-builds.mjs', "      if (over || !pastDue(col.name, raw)) return t;", "      return t;"],
  // A saved build stays in a narrower column than the screen has.
  narrowbuild: ['/canvas-design.css', ', :has([data-silo-build]))', ')'],
  // Refresh ends without a word.
  silentrefresh: ['/silo-builds.mjs', "    st.checked = { at: new Date(), ...got };", "    st.checked = null;"],
  // The failed schedule still stands after a good read.
  stillfailed: ['/silo-builds.mjs', "return at && at > new Date(b.last_run_at || 0) && (!missed || at > missed) ? null : { failed, missed };", "return { failed, missed };"],
  // A read that failed clears the failed schedule.
  clearsanyway: ['/silo-builds.mjs', "    if (got.ok && st.build.id && st.build.created_by", "    if (st.build.id && st.build.created_by"],
  // A bill already paid still reads as late.
  paidlate: ['/silo-builds.mjs', "      if (over || !pastDue(", "      if (!pastDue("],
  // A payment date alone settles a bill whose status says it is open.
  dateoverstatus: ['/silo-build-brief.mjs', "  if (said.length) return said.every(", "  if (said.some((c) => SETTLED.test(plain(row[c.name])))) return said.every("],
  // Any status that is over settles the row, whatever the others say.
  anystatus: ['/silo-build-brief.mjs', 'return said.every(', 'return said.some('],
  // Someone else's read of a shared build settles its owner's schedule.
  anyreader: ['/silo-builds.mjs', 'st.build.id && st.build.created_by === o.userId && reads', 'st.build.id && reads'],
  // Two builds that ask the same source for other fields count as one.
  samefields: ['/silo-builds.mjs', "fields: (g.columns || []).filter((c) => c.field).map((c) => [c.field, c.type || null]), ", ""],
  // A read begun on one build is told as the one that took its place.
  tookplace: ['/silo-builds.mjs', "    if (st.build !== read) return run(pressed);\n", ""],
  // A read of the build as it was settles the build as it is.
  oldconfig: ['/silo-builds.mjs', 'kept.reads === whatItReads(b) && ', ''],
  // A status is drawn as the database spells it.
  rawstatus: ['/silo-builds.mjs', "'—' : statusWords(col.name, value));", "'—' : value);"],
  // A board answer drawn as a build drops the approval it proposed.
  tilesnoact: ['/today-canvas.js', "(a.build && (a.res.build || a.buildRevision))", "a.build"],
  // An unsaved build's schedule reads as if it already runs.
  pendinghidden: ['/silo-builds.mjs', "(b.id ? '' : ' · starts when saved')", "''"],
  // A grid with no row actions still draws a blank last column.
  blankcol: ['/silo-builds.mjs', "  const actCol = rows.length > 0 && (actions.length > 0 || (canEdit && rows.some((r) => r._manual)));", "  const actCol = actions.length > 0 || canEdit;"],
  // A scheduled slot that passed without a run reads like any other build.
  missedhidden: ['/silo-builds.mjs', "  return Number.isFinite(at.getTime()) && now - at.getTime() > MISSED_AFTER_MS ? at : null;", "  return null;"],
  // Typing on a saved build waits for a Save nobody is told to press.
  nokeep: ['/silo-builds.mjs', "    if (itself() && st.dirty) st.timer = setTimeout(", "    if (false) st.timer = setTimeout("],
  // A change SILO made is saved before the person pressed Save.
  keepsdraft: ['/silo-builds.mjs', "  const itself = () => !st.wait && !!st.build.id", "  const itself = () => !!st.build.id"],
  // What a scheduled run saved meanwhile is written over.
  overrun: ['/silo-builds.mjs', "        st.build = laidOver(st.saved, st.build, there, st.lost); st.saved", "        st.build = { ...st.build, version: there.version }; st.saved"],
  // What was typed while a run saved is dropped.
  lostcell: ['/silo-builds.mjs', "        st.build = laidOver(st.saved, st.build, there, st.lost); st.saved", "        st.build = there; st.saved"],
  // What SILO wrote late goes over what a person saved in another tab.
  fillwins: ['/silo-builds.mjs', "      if (sameAsk && (row[n] ?? '') === '') {", "      if (sameAsk) {"],
  // A row asked again in another tab stops waiting.
  dropsask: ['/silo-builds.mjs', "    if (sameAsk && !same(m._due, w._due) && same(r._due, w._due)) for", "    if (sameAsk && !same(m._due, w._due)) for"],
  // The answer to a discarded change lands in the saved build.
  latefill: ['/silo-builds.mjs', "letGo(); st.build = back;", "st.build = back;"],
  // A version brought back is filled with an answer about the rows it replaced.
  laterestore: ['/silo-builds.mjs', "        letGo(); Object.assign(st.build, { title: old.title,", "        Object.assign(st.build, { title: old.title,"],
  // A row found here brings along what SILO wrote for another instruction.
  newrowkeeps: ['/silo-builds.mjs', "    if (r._manual || sameAsk) return r;", "    return r;"],
  // A row found by a read the build no longer makes is added to it.
  oldsource: ['/silo-builds.mjs', "&& (r._manual || sameRead)).map(", ").map("],
  // An answer to an instruction since rewritten is kept.
  oldask: ['/silo-builds.mjs', "      if (asked !== fillAsk(st.build)) { letGo(); return fillNew(); }\n", ""],
  // Rows already here are filled without being asked.
  fillsold: ['/silo-builds.mjs', "    if (st.draft || !st.build.id) await fillNew();\n  }", "    st.build.rows = C.askFill(st.build.rows || [], (grid() || { columns: [] }).columns, ((grid() || { columns: [] }).columns).filter((c) => c.fill).map((c) => c.name)).rows; await fillNew();\n  }"],
  // A change that takes typed words out does not say so.
  nochangeline: ['/silo-builds.mjs', "      if (d.lost) say1(d.lost,", "      if (false) say1(d.lost,"],
  // What a person typed still reads as SILO's.
  marksperson: ['/silo-builds.mjs', "if (by) by.hidden = !C.siloWrote({ ...r, [c.name]: v }, c.name); ", ""],
  // The instructions open by themselves.
  linesopen: ['/silo-builds.mjs', "    if (st.panel === 'lines') root.appendChild(linesPanel());", "    root.appendChild(linesPanel());"],
  // SILO's wording takes the place of the person's.
  lineswords: ['/silo-build-core.mjs', "    if (mine[k] && !undone.includes(k)) out[k] = { t: mine[k].t };\n    else if", "    if"],
  // A line keeps saying what the build no longer does.
  linesdrift: ['/silo-build-core.mjs', "|| w.of === partOf(build, key));", "|| true);"],
  // Rows the new read does not find are not named.
  linesrows: ['/silo-builds.mjs', "    if (over.length) out.did.unmatched", "    if (0) out.did.unmatched"],
  // A line that was not done reads as done.
  linesundone: ['/silo-builds.mjs', "undone: undone.map((u) => u.line) });", "undone: [] });"],
  // Words whose change did not come back are gone.
  lineslost: ['/silo-builds.mjs', "lines: { ...(o.lines || {}) },", "lines: {},"],
  // Nine columns are squeezed beside an open row.
  overlap: ['/silo-builds.mjs', "th.style.width = w + 'px';", ""],
  actsqueezed: ['/silo-builds.mjs', "th.style.width = '120px';", ""],
  // The email's preview is said again over its full text.
  saidtwice: ['/silo-builds.mjs', "!preview(row[c.name] ?? '') && ", ""],
  // A row with nothing in it to fill reads as a failure.
  emptyfails: ['/silo-builds.mjs', "if (f.writes && f.empty) say1(", "if (0) say1("],
  // A read that found nothing says nothing of the rows it left.
  emptyread: ['/silo-builds.mjs', " && result.read_rows) {", " && (result.rows || []).length) {"],
  // A line that could not be done is answered with "nothing changed".
  reasonlost: ['/today-canvas.js', "made.did && made.did.undone && made.did.undone.length ?", "false ?"],
  // What is typed while a tracker opens starts a new one.
  opentyped: ['/today-canvas.js', "if (S.opening && S.opening.latest() && window.SiloBuilds.mayChange(q)) {", "if (0) {"],
  // A second change typed while it opens replaces the first.
  typedlost: ['/today-canvas.js', "if (S.opening.q.indexOf(q) < 0) S.opening.q.push(q);", "S.opening.q = [q];"],
  // Who typed in what is settled when the offer is made.
  typedsince: ['/silo-builds.mjs', "if (String(ours()) !== String(own)) { draw(); return; }", ""],
  // Words asked for are taken as a change.
  writeschange: ['/silo-builds.mjs', "return asked[1] === 'write' ? 'maybe' : 'change';", "return 'change';"],
  // Opening another tracker loses what was typed for the first.
  otheropened: ['/today-canvas.js', "if (S.opening && !was) S.opening.back();", ""],
  // An answer nobody could read counts as one that found nothing.
  unreadable: ['/silo-builds.mjs', "raw.rows_read === true && ", ""],
  // What is told to SILO about the open tracker starts a new one.
  toldsilo: ['/silo-builds.mjs', ".trim().replace(TOLD, '$1')", ".trim()"],
  // The saved order is not drawn.
  unsorted: ['/silo-builds.mjs', "  order.slice(0, 500).forEach((ri) => {", "  rows.map((_, i) => i).slice(0, 500).forEach((ri) => {"],
  // The big headline is back over the build.
  bigwords: ['/today-canvas.js', "      if (said) main.appendChild(answer);", "      answer.textContent = a.res.answer; main.appendChild(answer);"],
  editlosespress: ['/silo-builds.mjs', "    if (sv) { sv.textContent = saveWords(); sv.disabled = saveWords() !== 'Save'; } else paintHead();", "    paintHead();"],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, spec] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(spec[0]) && !source.includes(spec[1])) { console.error(`mutation ${name}: pattern missing in ${rel}`); process.exit(3); }
    }
    return source;
  }
  const [file, from, to] = MUTATIONS[MUT];
  if (!rel.endsWith(file)) return source;
  if (!source.includes(from)) { console.error(`mutation ${MUT}: pattern missing in ${rel}`); process.exit(3); }
  return source.split(from).join(to);
};

const USER = 'test-user';
const OTHER = 'other-user';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const BASE = () => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [], silo_board_areas: [{ area_key: 'sales', label: 'Sales', slot: 70, open_href: '/v2/sales.html', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], report_email_schedules: [], supported_business_timezones: [],
  silo_builds: [], silo_build_versions: [],
});
const KPI_SQL = 'select sum(balance) as cash from bank_balances_v where CASHKPI';
const GMAIL = { id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'from:brett newer_than:2d' } };
const BRETT = {
  title: 'Brett emails', revision: undefined,
  spec: { kind: 'tracker', sources: [GMAIL, { id: 'R1', kind: 'sql', sql: KPI_SQL }],
    blocks: [
      { type: 'kpi', title: 'Cash', source: 'R1', value: 'cash', format: 'money' },
      { type: 'kpi', title: 'Forged', source: 'R7', value: 'x' },
      { type: 'grid', title: 'From Brett', source: 'C1', key: 'id', columns: [
        { name: 'Subject', type: 'text', field: 'subject' }, { name: 'From', type: 'text', field: 'from' },
        { name: 'Status', type: 'choice', options: ['Open', 'Done'] }, { name: 'Notes', type: 'text' }],
        actions: [{ skill: 'create_task', label: 'Task', name_column: 'Subject' }] }] },
  rows: [{ _key: 't1', _source: 'C1', Subject: 'Invoice 44', From: 'brett@example.com', Status: '', Notes: '' }],
  schedule: { cadence: 'daily', at: '07:00', mode: 'append' },
};
const ANSWER = { answer: 'Here is your build. It is not saved yet.', queries_run: [KPI_SQL], successful_query_indices: [0], canvas_build: BRETT };
const RPC = {
  chat_run_readonly_query: (args) => String((args && args.query) || '').includes('CASHKPI') ? [{ cash: 125000 }] : [],
  silo_business_timezone: () => 'America/Los_Angeles',
};
const GMAIL_READ = { ok: true, structured: { threads: [{ id: 't2', subject: 'Samples due', from: 'brett@example.com' }, { id: 't1', subject: 'Invoice 44 (edited)', from: 'brett@example.com' }] } };

const READY = () => !!document.querySelector('.tc-cmd input');
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 6000 });
const writes = (page, table, op) => page.evaluate(([t, o]) => (window.__QUERIES__ || []).filter((q) => q.table === t && q._op === o), [table, op]);
const edges = (page, name) => page.evaluate((n) => (window.__EDGE_CALLS__ || []).filter((c) => c.name === n).map((c) => c.body), name);
const askIt = async (page, q) => { await page.focus('.tc-cmd input'); await page.fill('.tc-cmd input', q); await page.keyboard.press('Enter'); };
/** What sits behind More. */
const more = async (page, sel) => { if (!await page.locator('.sb-more-menu:visible').count()) await page.click('[data-build-more]'); await page.click(sel); };
const isSaved = (page) => until(page, () => /✓ Saved/.test((document.querySelector('[data-build-save]') || {}).textContent || ''));
/** The builds table as it behaves: one row a time, only over the version read. */
const keeps = (page) => page.evaluate(() => { window.__FIXTURE_UPDATE_ONE__ = (t, patch, filters) => {
  if (t !== 'silo_builds') return undefined;
  const at = (c) => (filters.find((f) => f.col === c) || {}).val, rows = window.__FIXTURE_TABLES__.silo_builds;
  const i = rows.findIndex((b) => b.id === at('id') && (at('version') === undefined || b.version === at('version')));
  if (i < 0) return null;
  rows[i] = Object.assign({}, rows[i], JSON.parse(JSON.stringify(patch)), { version: rows[i].version + 1 });
  return rows[i]; }; });
/** The next opening read is answered with the build as it was when asked, once __LET__ is called. */
const holdOpening = (page) => page.evaluate(() => { const load = window.SiloBuilds.load; let held = false;
  window.SiloBuilds = { ...window.SiloBuilds, load: async (...x) => { const was = await load(...x); if (!held) { held = true; await new Promise((ok) => { window.__LET__ = ok; }); } return was; } }; });
const offline = (page) => page.evaluate(() => { window.__FIXTURE_UPDATE_ONE__ = () => { throw new Error('network'); }; });
const cellsOf = (page) => page.$$eval('[data-build-grid] tbody tr', (trs) => trs.map((tr) => [tr.getAttribute('data-row'),
  ...[...tr.querySelectorAll('td')].slice(0, 4).map((td) => { const i = td.querySelector('input,select'); return i ? (i.type === 'checkbox' ? String(i.checked) : i.value) : td.textContent.trim(); })]));

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  try {
    // ── 1-4 ─────────────────────────────────────────────────────────────
    const page = await suite.open('/v2/today.html?canvas=beacon', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': [{ body: ANSWER }, { body: { answer: 'Added a Due column.', queries_run: [], canvas_build: {
        ...BRETT, spec: { ...BRETT.spec, blocks: [BRETT.spec.blocks[0], { ...BRETT.spec.blocks[2], columns: [...BRETT.spec.blocks[2].columns, { name: 'Due', type: 'date' }] }] },
        rows: undefined, schedule: undefined, revision: 'revise' } } },
      // The change reads again and finds one new email and one already here,
      // never the older one: what Blake's tracker lost on 2026-12-28.
      { body: { answer: 'Here is the build with your change.', queries_run: [], canvas_build: {
        ...BRETT, spec: { ...BRETT.spec, blocks: [{ ...BRETT.spec.blocks[2], columns: [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Email content', type: 'text', field: 'snippet' },
          ...BRETT.spec.blocks[2].columns.slice(1), { name: 'Due', type: 'date' }] }] },
        rows: [{ _key: 't3', _source: 'C1', Subject: 'New one', 'Email content': 'Please ship', From: 'brett@example.com' },
          { _key: 't2', _source: 'C1', Subject: 'Samples due', 'Email content': 'They are due Friday', From: 'brett@example.com' }],
        schedule: undefined, revision: 'revise' } } }], 'silo-action-run': { body: GMAIL_READ } } });
    await askIt(page, 'every morning, look in Gmail for emails from Brett from the day before and add them to a tracker');
    await until(page, () => !!document.querySelector('[data-ask="done"] [data-silo-build] [data-build-grid]'));

    R.test('a build is one thing: title, where it reads from, schedule, an editable typed table', async () => {});
    R.eq(await text(page, '[data-build-title]'), 'Brett emails');
    R.eq(JSON.stringify(await page.$$eval('[data-build-source]', (es) => es.map((e) => e.textContent))), JSON.stringify(['Gmail', 'SILO']));
    R.eq(await text(page, '[data-build-schedule-label]'), 'Every day 7:00 AM · adds new rows · starts when saved', 'an unsaved build says its schedule waits for Save');
    R.eq(JSON.stringify(await page.$$eval('[data-build-grid] thead th[data-col]', (es) => es.map((e) => getComputedStyle(e).textAlign))), JSON.stringify(['left', 'left', 'left', 'left']), 'text headers sit left');
    R.eq(JSON.stringify(await page.$$eval('[data-build-grid] thead th[data-col]', (es) => es.map((e) => e.getAttribute('data-col')))),
      JSON.stringify(['Subject', 'From', 'Status', 'Notes']));
    R.eq(await page.locator('[data-build-grid] tbody tr[data-row="t1"] input[aria-label="Subject"]').count(), 0, 'a column from the source is not typed over');
    R.eq(await page.locator('[data-build-grid] tbody tr[data-row="t1"] select[aria-label="Status"]').count(), 1, 'the person\'s own column is editable, by its type');
    R.eq(await page.locator('[data-ask] [data-keep], [data-ask] [data-monday], [data-ask] [data-pin], [data-ask] [data-save-dashboard]').count(), 0, 'no old answer buttons');
    await until(page, () => /\$125,000/.test((document.querySelector('[data-silo-build] [data-reader-kind="kpi"]') || {}).textContent || ''));
    R.eq(await page.locator('[data-silo-build] [data-reader-kind="kpi"]').count(), 1, 'a block naming a source the build does not hold is never drawn');

    R.test('drawing reads SILO as the person and never calls the connected app', async () => {});
    R.eq((await edges(page, 'silo-action-run')).length, 0, 'no app call on draw');
    R.eq((await writes(page, 'silo_builds', 'insert')).length, 0, 'nothing saved before Save');

    R.test('own columns survive a refresh; new rows from the app land on top', async () => {});
    await page.selectOption('[data-build-grid] tr[data-row="t1"] select[aria-label="Status"]', 'Done');
    await page.click('[data-col-add]');
    await page.fill('[data-col-menu="Column 5"] input[aria-label="Column name"]', 'Owner');
    await page.selectOption('[data-col-menu="Column 5"] select[aria-label="Column type"]', 'person');
    await page.click('[data-col-menu="Column 5"] [data-col-apply]');
    await page.fill('[data-build-grid] tr[data-row="t1"] input[aria-label="Owner"]', 'Jenny');
    await page.dispatchEvent('[data-build-grid] tr[data-row="t1"] input[aria-label="Owner"]', 'change');
    await page.click('[data-build-run]');
    await until(page, () => document.querySelectorAll('[data-build-grid] tbody tr').length === 2);
    const call = (await edges(page, 'silo-action-run'))[0];
    R.eq(call, { mode: 'call', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'from:brett newer_than:2d' } }, 'one read, through the person\'s own connection');
    const rows = await cellsOf(page);
    R.eq(rows[0][0], 't2', 'the new email is first');
    R.eq(rows[1].slice(0, 4), ['t1', 'Invoice 44', 'brett@example.com', 'Done'], 'the old row keeps its Status; append leaves it as it was');
    R.eq(await page.$eval('[data-build-grid] tr[data-row="t1"] input[aria-label="Owner"]', (e) => e.value), 'Jenny', 'and its Owner');

    R.test('Save writes one row of only what a person may change; again is an update over its version', async () => {});
    await page.click('[data-build-save]');
    await until(page, () => /Saved/.test(document.querySelector('[data-build-save]').textContent));
    const ins = (await writes(page, 'silo_builds', 'insert'))[0].rows;
    R.eq(Object.keys(ins).sort().join(','), 'company_entity_id,rows,schedule,spec,title', 'no id, owner, version or run fields from the page');
    R.eq(await text(page, '[data-build-schedule-label]'), 'Every day 7:00 AM · adds new rows', 'saved, the schedule is live');
    R.eq(ins.company_entity_id, CO.id);
    R.eq(ins.schedule, { cadence: 'daily', at: '07:00', mode: 'append' });
    R.eq(ins.spec.blocks.find((b) => b.type === 'grid').columns.map((c) => c.name), ['Subject', 'From', 'Status', 'Notes', 'Owner']);
    R.eq(ins.rows.find((r) => r._key === 't1').Owner, 'Jenny');
    R.ok('the forged block is not stored', !JSON.stringify(ins.spec).includes('R7'));
    await page.evaluate(() => { window.__FIXTURE_UPDATE_ONE__ = (t, patch) => t === 'silo_builds' ? Object.assign({ id: 'fixture-inserted-id', version: 2, shared: !!patch.shared, created_by: 'test-user' }, patch) : undefined; });
    R.test('on a build already saved, what is typed saves itself', async () => {});
    await page.selectOption('[data-build-grid] tr[data-row="t2"] select[aria-label="Status"]', 'Open');
    await until(page, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'update'));
    const up = (await writes(page, 'silo_builds', 'update'))[0];
    R.ok('an update of that build', up.filters.some((f) => f.col === 'id' && f.val === 'fixture-inserted-id'));
    R.eq(Object.keys(up.patch).sort().join(','), 'rows,spec,title', 'and says nothing of a clock it did not change');
    await isSaved(page);
    R.eq(await page.locator('[data-build-unsaved]:visible').count(), 0, 'and it never reads as not saved');

    R.test('a lost race shows the latest build, never writes over it', async () => {});
    await page.evaluate(() => {
      window.__FIXTURE_UPDATE_ONE__ = () => null;
      window.__FIXTURE_RPC__ = window.__FIXTURE_RPC__ || {};
      // What is there now: the save from the other tab.
      const last = window.__QUERIES__.filter((q) => q.table === 'silo_builds' && q._op === 'update').at(-1).patch;
      window.__FIXTURE_TABLES__.silo_builds = [{ schedule: { cadence: 'daily', at: '07:00', mode: 'append' }, ...JSON.parse(JSON.stringify(last)), id: 'fixture-inserted-id', version: 2, created_by: 'test-user' }];
    });
    await page.click('[data-build-schedule]'); await page.click('[data-schedule-set]');
    await page.click('[data-build-save]');
    await until(page, () => /changed since you opened it/.test((document.getElementById('status') || {}).textContent || ''));
    R.ok('it says so', true);
    const raced = (await writes(page, 'silo_builds', 'update')).at(-1);
    R.ok('the save was only over the version it had read', raced.filters.some((f) => f.col === 'version' && f.val === 2));
    await page.evaluate(() => { window.__FIXTURE_UPDATE_ONE__ = undefined; });

    R.test('a change is sent as the build itself, with no chat history, and stays the same build', async () => {});
    await page.fill('[data-build-revise] input', 'add a Due column');
    await page.press('[data-build-revise] input', 'Enter');
    await until(page, () => !!document.querySelector('[data-ask="done"] [data-build-grid] th[data-col="Due"]'));
    const sent = (await edges(page, 'silo-chat'))[1];
    R.eq(sent.history.length, 1, 'only the change itself');
    R.eq(sent.canvas_build_context.mode, 'revise');
    R.ok('the build travels as data', sent.canvas_build_context.spec.sources.some((s) => s.id === 'C1') && sent.canvas_build_context.rows.length >= 1);
    R.eq(await page.locator('[data-ask="done"] [data-silo-build="fixture-inserted-id"]').count(), 1, 'still the saved build');
    R.eq(await page.$eval('[data-build-grid] tr[data-row="t1"] select[aria-label="Status"]', (e) => e.value), 'Done', 'its rows came with it');
    R.eq(await text(page, '[data-build-schedule-label]'), 'Every day 7:00 AM · adds new rows', 'and its schedule, which the change did not mention');
    R.eq(await text(page, '[data-build-save]'), 'Save', 'the change waits for Save');
    await page.click('[data-build-save]');
    await until(page, () => /Saved/.test(document.querySelector('[data-build-save]').textContent));
    const kept = (await writes(page, 'silo_builds', 'update')).at(-1);
    R.ok('Save keeps the change on the same build', JSON.stringify(kept).includes('"Due"'), JSON.stringify(kept).slice(0, 300));

    R.test('a change that reads again keeps every row and what was typed, and fills the new column where the read has it', async () => {});
    await page.fill('[data-build-revise] input', 'add the email content');
    await page.press('[data-build-revise] input', 'Enter');
    await until(page, () => !!document.querySelector('[data-ask="done"] [data-build-grid] th[data-col="Email content"]'));
    const after = await page.$$eval('[data-ask="done"] [data-build-grid] tbody tr', (trs) => trs.map((tr) => [tr.getAttribute('data-row'),
      tr.querySelectorAll('td')[1].textContent.trim(), tr.querySelector('[aria-label="Status"]').value]));
    R.eq(after, [['t3', 'Please ship', ''], ['t2', 'They are due Friday', 'Open'], ['t1', '\u2014', 'Done']]);
    await page.close();

    // ── 5b: New from this ───────────────────────────────────────────────
    R.test('"New from this" makes a new build that remembers where it came from', async () => {});
    const saved = { id: 'b-1', title: 'Cash board', company_entity_id: CO.id, created_by: USER, version: 4, shared: false, updated_at: '2026-12-21T10:00:00Z',
      spec: { sources: [{ id: 'R1', kind: 'sql', sql: KPI_SQL }], blocks: [{ type: 'kpi', title: 'Cash', source: 'R1', value: 'cash', format: 'money' }] }, rows: [], schedule: null };
    const fork = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [saved],
      silo_build_versions: [{ build_id: 'b-1', version: 3, title: 'Cash (old)', created_at: '2026-12-20T10:00:00Z',
        spec: { sources: saved.spec.sources, blocks: [...saved.spec.blocks, { type: 'grid', title: 'Cash lines', source: 'R1', key: 'cash', columns: [{ name: 'Cash', type: 'number', field: 'cash' }, { name: 'Note', type: 'text' }] }] },
        rows: [{ _key: '90000', _source: 'R1', Cash: 90000, Note: 'as it was' }] }] },
    { cachedCompany: CO, ready: READY, rpc: RPC, edge: { 'silo-chat': { body: { answer: 'Here is the new build.', queries_run: [], canvas_build: {
      title: 'Cash by bank', spec: saved.spec, revision: 'fork' } } } } });
    await fork.getByRole('button', { name: 'Workflows', exact: true }).click();
    await fork.getByRole('button', { name: 'Boards', exact: true }).click();
    await fork.getByRole('button', { name: 'Cash board', exact: true }).click();
    await until(fork, () => !!document.querySelector('[data-silo-build="b-1"]'));
    await more(fork, '[data-build-versions]');
    await until(fork, () => !!document.querySelector('[data-version-restore="3"]'));
    await fork.click('[data-version-restore="3"]');
    R.eq(await text(fork, '[data-build-title]'), 'Cash (old)', 'Versions restores an earlier one');
    R.eq(await text(fork, '[data-build-save]'), 'Save', 'and it waits for Save');
    await until(fork, () => /\$125,000/.test((document.querySelector('[data-silo-build] [data-reader-kind="kpi"]') || {}).textContent || ''));
    R.eq(JSON.stringify(await fork.$$eval('[data-build-grid] tbody tr', (trs) => trs.map((tr) => tr.getAttribute('data-row')))), JSON.stringify(['90000']), 'with that version\'s rows, not a fresh read over them');
    await more(fork, '[data-build-share]');
    await until(fork, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'update' && q.patch.shared === true));
    R.ok('Share is its own update of the one flag', true);
    await fork.fill('[data-build-revise] input', 'split cash by bank');
    await fork.click('[data-build-fork]');
    await until(fork, () => !!document.querySelector('[data-ask="done"] [data-silo-build="new"]'));
    const fsent = (await edges(fork, 'silo-chat'))[0];
    R.eq(fsent.canvas_build_context.mode, 'fork');
    await fork.click('[data-ask="done"] [data-build-save]');
    await until(fork, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'insert'));
    const fins = (await writes(fork, 'silo_builds', 'insert'))[0].rows;
    R.eq(fins.forked_from, 'b-1', 'a new build, made from b-1');
    R.eq(fins.title, 'Cash by bank');
    await fork.close();

    // ── 5c: an answer read back from a chat ─────────────────────────────
    // Blake's second "Brett Emails" (2026-12-28): the page was reloaded after
    // Save, the answer came back as a new build, and Save made a copy.
    const CHAT = (answers) => ({ beacon_chats: [{ id: 'c-1', company_entity_id: CO.id, created_by: USER, title: 'Mail', archived_at: null, updated_at: '2026-12-21T17:00:00Z',
      turns: [{ q: 'add a Due column', request_id: 'r-1', at: '2026-12-21T17:00:00Z' }] }],
      silo_chat_responses: [{ request_id: 'r-1', http_status: 200, response: { answer: 'Here is the build with your change.', queries_run: [], canvas_build: answers } }] });
    const HELD = { title: 'Mail', company_entity_id: CO.id, created_by: USER, shared: false, updated_at: '2026-12-21T10:00:00Z', schedule: BRETT.schedule,
      spec: { kind: 'tracker', sources: [GMAIL], blocks: [BRETT.spec.blocks[2]] }, rows: [{ ...BRETT.rows[0], Notes: 'typed' }] };
    const DUE = { title: 'Mail', spec: { ...HELD.spec, blocks: [{ ...BRETT.spec.blocks[2], columns: [...BRETT.spec.blocks[2].columns, { name: 'Due', type: 'date' }] }] }, revision: 'revise', build_id: 'b-9', build_version: 4 };
    const fromChat = async (builds, answer, versions = []) => {
      const p = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), ...CHAT(answer), silo_builds: builds, silo_build_versions: versions }, { cachedCompany: CO, ready: READY, rpc: RPC });
      await p.click('[data-chats-toggle]');
      await p.click('[data-chat="c-1"]');
      await until(p, () => !!document.querySelector('[data-ask="done"] [data-build-grid]'));
      return p;
    };
    const shown = (p) => p.evaluate(() => ({ id: document.querySelector('[data-silo-build]').getAttribute('data-silo-build'), save: document.querySelector('[data-build-save]').textContent,
      due: !!document.querySelector('th[data-col="Due"]'), note: (document.querySelector('[aria-label="Notes"]') || {}).value }));
    R.test('an answer from an earlier chat is the build it was saved as', async () => {});
    const SAVED = { ...HELD, id: 'b-9', version: 7, spec: { ...HELD.spec, asks: ['r-0', 'r-1'] } };
    let back = await fromChat([SAVED], { ...DUE, revision: undefined, build_id: undefined, build_version: undefined });
    R.eq(await shown(back), { id: 'b-9', save: '✓ Saved', due: false, note: 'typed' }, 'as it is now, with nothing to save');
    await more(back, '[data-build-copy]');
    await until(back, () => !!document.querySelector('[data-silo-build="new"] [data-build-save]'));
    await back.click('[data-silo-build="new"] [data-build-save]');
    await until(back, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'insert'));
    R.eq((await writes(back, 'silo_builds', 'insert'))[0].rows.spec.asks, undefined, 'a copy is not that answer\'s build');
    await back.close();

    R.test('a change never saved comes back as a change to that build', async () => {});
    back = await fromChat([{ ...HELD, id: 'b-9', version: 4 }], DUE);
    R.eq(await shown(back), { id: 'b-9', save: 'Save', due: true, note: 'typed' });
    await back.click('[data-build-save]');
    await until(back, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'update'));
    R.eq((await writes(back, 'silo_builds', 'insert')).length, 0, 'Save makes no second build');
    const upd = (await writes(back, 'silo_builds', 'update'))[0].patch;
    R.eq([upd.spec.asks, 'schedule' in upd, upd.rows.length], [['r-1'], false, 1], 'keeps its rows, and leaves its schedule as it is');
    R.ok('which still stands', /Every day/.test(await text(back, '[data-build-schedule-label]')));
    await back.close();

    R.test('what was typed and not saved is kept when a chat is reopened', async () => {});
    back = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), ...CHAT(DUE), silo_builds: [{ ...HELD, id: 'b-9', version: 4 }] }, { cachedCompany: CO, ready: READY, rpc: RPC });
    const boards = async () => { await back.getByRole('button', { name: 'Workflows', exact: true }).click(); await back.getByRole('button', { name: 'Boards', exact: true }).click();
      await until(back, () => !!document.querySelector('[data-build-row="b-9"]')); };
    await boards(); await back.click('[data-build-row="b-9"] .sb-open');
    await until(back, () => !!document.querySelector('.tc-private-build [data-silo-build="b-9"]'));
    await offline(back);
    await back.fill('[aria-label="Notes"]', 'older edit'); await back.dispatchEvent('[aria-label="Notes"]', 'change');
    await back.click('[data-chats-toggle]'); await back.click('[data-chat="c-1"]');
    await until(back, () => !!document.querySelector('[data-ask="done"] th[data-col="Due"]'));
    await back.evaluate(() => { window.__FIXTURE_UPDATE_ONE__ = (t, patch) => { if (t !== 'silo_builds') return undefined; const row = Object.assign({}, window.__FIXTURE_TABLES__.silo_builds[0], JSON.parse(JSON.stringify(patch)), { version: 5 }); window.__FIXTURE_TABLES__.silo_builds = [row]; return row; }; });
    await back.click('[data-ask="done"] [data-build-save]');
    await until(back, () => /✓ Saved/.test((document.querySelector('[data-ask="done"] [data-build-save]') || {}).textContent || ''));
    R.eq((await writes(back, 'silo_builds', 'update'))[0].patch.rows.map((r) => r.Notes), ['older edit'], 'the change went on top of it');
    await boards();
    R.eq(/Not saved/.test(await back.locator('[data-build-row="b-9"]').innerText()), false);
    // The saved build in the answer is typed in while it is opened from the list.
    await keeps(back); await holdOpening(back);
    await back.click('[data-build-row="b-9"] .sb-open'); await until(back, () => !!window.__LET__);
    await back.locator('[data-ask="done"] [aria-label="Notes"]').fill('from the answer'); await back.dispatchEvent('[data-ask="done"] [aria-label="Notes"]', 'change');
    await back.evaluate(() => window.__LET__());
    await until(back, () => !!document.querySelector('.tc-private-build [data-silo-build="b-9"]'));
    R.eq([await back.locator('.tc-private-build [aria-label="Notes"]').inputValue(), (await back.evaluate(() => window.__FIXTURE_TABLES__.silo_builds[0])).rows[0].Notes], ['from the answer', 'from the answer']);
    await back.close();

    R.test('a change that takes a row out does not take what was typed in it since', async () => {});
    back = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), ...CHAT({ ...DUE, removed_rows: ['t1'] }), silo_builds: [{ ...HELD, id: 'b-9', version: 4 }] }, { cachedCompany: CO, ready: READY, rpc: RPC });
    await boards(); await back.click('[data-build-row="b-9"] .sb-open');
    await until(back, () => !!document.querySelector('.tc-private-build [data-silo-build="b-9"]'));
    await offline(back);
    await back.fill('[aria-label="Notes"]', 'typed since'); await back.dispatchEvent('[aria-label="Notes"]', 'change');
    await back.click('[data-chats-toggle]'); await back.click('[data-chat="c-1"]');
    await until(back, () => /changes not saved yet/.test(document.body.innerText) || !!document.querySelector('[data-ask="done"] [data-silo-build]'));
    R.eq(await shown(back), { id: 'b-9', save: 'Save', due: false, note: 'typed since' });
    await back.close();

    R.test('where a change cannot go on top of what was typed, what was typed opens', async () => {});
    const STEPS = { ...HELD, id: 'b-9', version: 4, schedule: null, spec: { kind: 'tracker', sources: [], blocks: [{ type: 'grid', title: 'Steps', columns: [{ name: 'Step', type: 'text' }, { name: 'Notes', type: 'text' }] }] },
      rows: [{ _key: 'r1', _manual: true, Step: 'Call supplier', Notes: 'typed' }] };
    back = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), ...CHAT({ title: 'Mail', spec: { ...STEPS.spec, blocks: [{ ...STEPS.spec.blocks[0], columns: [...STEPS.spec.blocks[0].columns, { name: 'Due', type: 'date' }] }] }, rows: STEPS.rows, revision: 'revise', build_id: 'b-9', build_version: 4 }), silo_builds: [STEPS] }, { cachedCompany: CO, ready: READY, rpc: RPC });
    await boards(); await back.click('[data-build-row="b-9"] .sb-open');
    await until(back, () => !!document.querySelector('.tc-private-build [data-silo-build="b-9"]'));
    await offline(back);
    await back.fill('[aria-label="Notes"]', 'confirmed Friday'); await back.dispatchEvent('[aria-label="Notes"]', 'change');
    await back.click('[data-chats-toggle]'); await back.click('[data-chat="c-1"]');
    await until(back, () => /has changes not saved yet/.test(document.getElementById('status').textContent));
    await until(back, () => !!document.querySelector('.tc-private-build [data-silo-build="b-9"]'));
    R.eq(await shown(back), { id: 'b-9', save: 'Save', due: false, note: 'confirmed Friday' });
    await back.close();

    R.test('a change to a build SILO reads itself keeps a typed row its read no longer finds', async () => {});
    const PO = { id: 'R1', kind: 'sql', sql: 'select po_id, vendor, due from POGRID' };
    const POS = (cols) => ({ kind: 'tracker', sources: [PO], blocks: [{ type: 'grid', title: 'POs', source: 'R1', key: 'po_id', columns: [{ name: 'Vendor', type: 'text', field: 'vendor' }, { name: 'Notes', type: 'text' }, ...cols] }] });
    back = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), ...CHAT({ title: 'Mail', spec: POS([{ name: 'Due', type: 'date', field: 'due' }]), removed_rows: ['C'], revision: 'revise', build_id: 'b-9', build_version: 4 }),
      silo_builds: [{ ...HELD, id: 'b-9', version: 4, schedule: null, spec: POS([]), rows: [{ _key: 'A', _source: 'R1', Vendor: 'Acme', Notes: 'typed' }, { _key: 'C', _source: 'R1', Vendor: 'Gone', Notes: 'x' }] }] },
      { cachedCompany: CO, ready: READY, rpc: { ...RPC, chat_run_readonly_query: (args) => String((args && args.query) || '').includes('POGRID') ? [{ po_id: 'B', vendor: 'Beta', due: '2026-12-30' }, { po_id: 'C', vendor: 'Gone', due: '2026-12-30' }] : [] } });
    await back.click('[data-chats-toggle]'); await back.click('[data-chat="c-1"]');
    await until(back, () => !!document.querySelector('[data-ask="done"] tr[data-row="B"]'));
    await back.click('[data-build-save]');
    await until(back, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'update'));
    R.eq((await writes(back, 'silo_builds', 'update'))[0].patch.rows.map((r) => [r._key, r.Notes, r.Due]), [['B', '', '2026-12-30'], ['A', 'typed', '']]);
    await back.close();

    R.test('an old change still goes on top of a build only typed in since, never one changed since', async () => {});
    const V4 = { build_id: 'b-9', version: 4, title: 'Mail', spec: HELD.spec, rows: HELD.rows };
    back = await fromChat([{ ...HELD, id: 'b-9', version: 6 }], DUE, [V4]);
    R.eq(await shown(back), { id: 'b-9', save: 'Save', due: true, note: 'typed' });
    await back.close();
    back = await fromChat([{ ...HELD, id: 'b-9', version: 5 }], DUE, [{ ...V4, spec: { ...HELD.spec, blocks: [] } }]);
    R.eq(await shown(back), { id: 'b-9', save: '✓ Saved', due: false, note: 'typed' });

    // ── 5e: Blake's evening (2026-12-28) ────────────────────────────────
    // Change by talking, save, change again, leave, reopen.
    R.test('a change typed to SILO over an open build is a change to it; saved, it is the one the list opens', async () => {});
    const DROP = [...BRETT.spec.blocks[2].columns.slice(0, 3), { name: 'Notes', type: 'choice', options: ['New', 'Waiting'] }];
    const NEXT = (columns) => ({ body: { answer: 'Here is the build with your change.', queries_run: [], canvas_build: { title: 'Mail', spec: { ...HELD.spec, blocks: [{ ...BRETT.spec.blocks[2], columns }] }, revision: 'revise', build_id: 'b-9', build_version: 4 } } });
    const eve = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [{ ...HELD, id: 'b-9', version: 4 }] }, { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': [NEXT(DUE.spec.blocks[0].columns), NEXT(DUE.spec.blocks[0].columns), NEXT(DROP), { body: { answer: 'Task ready.', queries_run: [] } }], 'silo-action-run': { body: GMAIL_READ } } });
    const openIt = async () => { await eve.getByRole('button', { name: 'Workflows', exact: true }).click(); await eve.getByRole('button', { name: 'Boards', exact: true }).click();
      await until(eve, () => !!document.querySelector('[data-build-row="b-9"]')); };
    const unsaved = () => eve.locator('[data-build-unsaved]:visible').count();
    await openIt(); await eve.click('[data-build-row="b-9"] .sb-open');
    await until(eve, () => !!document.querySelector('.tc-private-build [data-silo-build="b-9"]'));
    R.eq(await unsaved(), 0, 'as saved, nothing says otherwise');
    await keeps(eve);
    // A read found a new email: that is kept by itself.
    await eve.click('[data-build-run]');
    await until(eve, () => document.querySelectorAll('[data-build-grid] tbody tr').length === 2);
    await until(eve, () => window.__FIXTURE_TABLES__.silo_builds[0].rows.length === 2);
    await isSaved(eve);
    R.eq(await unsaved(), 0);
    await askIt(eve, 'add a Due column');
    await until(eve, () => !!document.querySelector('[data-ask="done"] th[data-col="Due"]'));
    R.eq((await edges(eve, 'silo-chat'))[0].canvas_build_context.id, 'b-9', 'the open build went with it');
    R.eq(await eve.locator('[data-silo-build="b-9"]').count(), 1);
    R.eq(await unsaved(), 1, 'and it says it is not saved');
    await eve.click('[data-build-save]');
    await until(eve, () => /✓ Saved/.test(document.querySelector('[data-build-save]').textContent));
    R.eq(await unsaved(), 0);
    await openIt();
    R.eq(await eve.locator('[data-build-row="b-9"]').innerText().then((x) => /Not saved/.test(x)), false, 'the list has no older copy');
    await eve.click('[data-build-row="b-9"] .sb-open');
    await until(eve, () => !!document.querySelector('.tc-private-build [data-silo-build="b-9"]'));
    R.eq(await eve.locator('th[data-col="Due"]').count(), 1, 'it opens with the saved change');

    R.test('a change that did nothing says so, and leaves nothing to save', async () => {});
    await askIt(eve, 'make the Due column a date');
    await until(eve, () => /make the Due/.test((document.querySelector('[data-ask="done"]') || {}).innerText || ''));
    R.ok('said plainly', /Nothing changed in this build/.test(await eve.locator('[data-ask="done"]').innerText()));
    R.eq(await unsaved(), 0);

    R.test('an unsaved change is kept when the person leaves, says so, and can be discarded', async () => {});
    await askIt(eve, 'make the Notes column a dropdown');
    await until(eve, () => !!document.querySelector('[data-ask="done"] th[data-col="Notes"]') && !document.querySelector('[data-ask="done"] th[data-col="Due"]'));
    await eve.locator('.tc-back:visible').first().click();
    R.ok('leaving says it is not saved', /“Mail” is not saved/.test(await text(eve, '#status')));
    await openIt();
    R.ok('the list says so too', /Not saved/.test(await eve.locator('[data-build-row="b-9"]').innerText()));
    await eve.click('[data-build-row="b-9"] .sb-open');
    await until(eve, () => !!document.querySelector('.tc-private-build select[aria-label="Notes"]'));
    R.eq(await unsaved(), 1);
    await offline(eve);
    await eve.click('[data-build-save]');
    await until(eve, () => !!document.querySelector('[data-build-problem]'));
    R.ok('a failed save stays said on the build', /Not saved: network/.test(await text(eve, '[data-build-problem]')));
    R.eq(await unsaved(), 1);
    await eve.click('[data-build-discard-change]');
    await until(eve, () => !!document.querySelector('.tc-private-build th[data-col="Due"]'));
    R.eq([await unsaved(), await eve.locator('[data-build-problem]').count()], [0, 0], 'Discard goes back to the saved one');

    R.test('typing that could not be kept says so at once; an ask that could mean either is asked', async () => {});
    await eve.fill('[data-build-grid] tr[data-row="t1"] input[aria-label="Notes"]', 'call him');
    await eve.dispatchEvent('[data-build-grid] tr[data-row="t1"] input[aria-label="Notes"]', 'change');
    await until(eve, () => !!document.querySelector('[data-build-problem]'));
    R.eq(await unsaved(), 1);
    const leaves = () => eve.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    R.eq(await leaves(), true, 'closing the page is asked about');
    await keeps(eve);
    await eve.fill('[data-build-grid] tr[data-row="t1"] input[aria-label="Notes"]', 'call him today');
    await eve.dispatchEvent('[data-build-grid] tr[data-row="t1"] input[aria-label="Notes"]', 'change');
    await isSaved(eve);
    R.eq([await unsaved(), await eve.locator('[data-build-problem]').count(), await leaves()], [0, 0, false], 'the next one goes through and clears it');
    const before = (await edges(eve, 'silo-chat')).length;
    await askIt(eve, 'add notes about the call');
    await until(eve, () => !!document.querySelector('[data-build-question]'));
    R.eq((await edges(eve, 'silo-chat')).length, before, 'nothing is sent before the pick');
    await eve.click('[data-build-answer="ask"]');
    await until(eve, (n) => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').length === n + 1, before);
    R.eq((await edges(eve, 'silo-chat')).at(-1).canvas_build_context, undefined, 'asked as a question');
    await eve.close();

    R.test('a second build of the same name is only the person\'s choice', async () => {});
    const twin = async (pick, saved = HELD) => {
      const p = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [{ ...saved, id: 'b-9', version: 4 }] }, { cachedCompany: CO, ready: READY, rpc: RPC,
        edge: { 'silo-chat': { body: { answer: 'Here is your build.', queries_run: [], canvas_build: { ...DUE, revision: undefined, rows: [{ _key: 't8', _source: 'C1', Subject: 'Later', From: 'x' }] } } } } });
      await askIt(p, 'track mail from Brett');
      await until(p, () => !!document.querySelector('[data-ask="done"] [data-build-save]'));
      await p.click('[data-build-save]');
      await until(p, () => !!document.querySelector('[data-build-question]'));
      R.eq((await writes(p, 'silo_builds', 'insert')).length, 0);
      if (!pick) { const offered = await p.locator('[data-build-answer]').evaluateAll((e) => e.map((x) => x.dataset.buildAnswer)); await p.close(); return offered; }
      await p.click('[data-build-answer="' + pick + '"]');
      await until(p, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && (q._op === 'update' || q._op === 'insert')));
      const out = [await writes(p, 'silo_builds', 'insert'), await writes(p, 'silo_builds', 'update')];
      await p.close();
      return out;
    };
    const [made0, put0] = await twin('update');
    R.eq([made0.length, put0[0].filters.find((f) => f.col === 'id').val, put0[0].patch.rows.map((r) => r._key + (r.Notes || ''))], [0, 'b-9', ['t8', 't1typed']], 'Update it keeps its rows');
    R.eq((await twin('new'))[0].length, 1);
    for (const [what, change] of [['search', { arguments: { query: 'from:carrier' } }], ['account', { connection: 'Other mail' }], ['part of the result', { rows_path: 'archived' }]]) {
      R.eq(await twin(null, { ...HELD, spec: { ...HELD.spec, sources: [{ ...GMAIL, ...change }] } }), ['new'], 'the same field of another ' + what + ' is not the same record');
    }
    const LIST = { ...STEPS, rows: [{ _key: 'r1', _manual: true, Step: 'Call supplier', Notes: 'confirmed Friday' }] };
    const other = async (answer, first) => {
      const p = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [LIST] }, { cachedCompany: CO, ready: READY, rpc: RPC, edge: { 'silo-chat': { body: { answer: 'Here is your build.', queries_run: [], canvas_build: answer } } } });
      if (first) await first(p);
      await askIt(p, 'list the steps');
      await until(p, () => !!document.querySelector('[data-ask="done"] [data-build-save]'));
      await p.click('[data-build-save]');
      await until(p, () => !!document.querySelector('[data-build-question]'));
      return p;
    };
    let list = await other({ title: 'Mail', spec: STEPS.spec, rows: [{ _key: 'r1', _manual: true, Step: 'Book freight', Notes: '' }] });
    await list.click('[data-build-answer="update"]');
    await until(list, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'update'));
    R.eq((await writes(list, 'silo_builds', 'update'))[0].patch.rows.map((r) => [r.Step, r.Notes]).sort(), [['Book freight', ''], ['Call supplier', 'confirmed Friday']], 'two builds\' first rows are two rows');
    await list.close();
    list = await other({ ...DUE, revision: undefined, rows: [] });
    R.eq(await list.locator('[data-build-answer]').evaluateAll((e) => e.map((x) => x.dataset.buildAnswer)), ['new'], 'a build whose rows cannot be matched is only ever a new one');
    await list.close();
    list = await other({ title: 'Mail', spec: STEPS.spec, rows: [] }, async (p) => {
      await p.getByRole('button', { name: 'Workflows', exact: true }).click(); await p.getByRole('button', { name: 'Boards', exact: true }).click();
      await p.click('[data-build-row="b-9"] .sb-open');
      await until(p, () => !!document.querySelector('.tc-private-build [data-silo-build="b-9"]'));
      await offline(p);
      await p.fill('[aria-label="Notes"]', 'not saved'); await p.dispatchEvent('[aria-label="Notes"]', 'change');
    });
    R.ok('one with edits not saved is not written past them', /with changes not saved/.test(await text(list, '[data-build-question]')) && await list.locator('[data-build-answer="update"]').count() === 0);
    await list.close();

    // ── 5d: delete ──────────────────────────────────────────────────────
    R.test('Delete asks once, says what happened, and leaves the page', async () => {});
    await more(back, '[data-build-delete]');
    R.eq((await writes(back, 'silo_builds', 'delete')).length, 0, 'nothing goes on the first press');
    R.ok('it names what goes', /its rows and its schedule/.test(await text(back, '.sb-once:has([data-build-delete-yes])')));
    await back.click('[data-build-delete-no]');
    R.eq(await back.locator('[data-build-delete]').count(), 1, 'Keep puts the button back');
    await more(back, '[data-build-delete]');
    await back.click('[data-build-delete-yes]');
    await until(back, () => /Deleted “Mail”\. It no longer runs\./.test(document.getElementById('status').textContent));
    R.eq((await writes(back, 'silo_builds', 'delete'))[0].filters, [{ op: 'eq', col: 'id', val: 'b-9' }]);
    await until(back, () => !document.querySelector('[data-silo-build]'));
    await back.close();

    R.test('the list deletes the person\'s own builds only, and says when it could not', async () => {});
    const lists = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [{ ...HELD, id: 'b-9', version: 5 }, { ...HELD, id: 'b-8', title: 'Other', version: 1 }],
      silo_builds_shared: [{ ...saved, id: 'b-7', title: 'Theirs', created_by: OTHER, shared: true }] }, { cachedCompany: CO, ready: READY, rpc: RPC });
    await lists.getByRole('button', { name: 'Workflows', exact: true }).click();
    await lists.getByRole('button', { name: 'Boards', exact: true }).click();
    await until(lists, () => !!document.querySelector('[data-build-row="b-7"]'));
    R.eq(await lists.locator('[data-build-row="b-7"] [data-build-delete]').count(), 0);
    await lists.evaluate(() => { window.__FIXTURE_DELETE_NONE__ = true; });
    await lists.click('[data-build-row="b-9"] [data-build-delete]'); await lists.click('[data-build-delete-yes]');
    await until(lists, () => /Not deleted/.test(document.getElementById('status').textContent));
    R.eq(await lists.locator('[data-build-row="b-9"]').count(), 1, 'its row stays');
    await lists.evaluate(() => { window.__FIXTURE_DELETE_NONE__ = false; });
    await lists.click('[data-build-row="b-9"] [data-build-delete]'); await lists.click('[data-build-delete-yes]');
    await until(lists, () => !document.querySelector('[data-build-row="b-9"]'));
    R.eq(await lists.locator('[data-build-row="b-8"]').count(), 1);
    await lists.close();

    // ── 6: someone else's shared build ─────────────────────────────────
    R.test('a shared build someone else owns can be copied, never saved over', async () => {});
    const theirs = { ...saved, id: 'b-2', title: 'Ops board', created_by: OTHER, shared: true };
    const { rows: _theirRows, company_entity_id: _co, ...design } = JSON.parse(JSON.stringify(theirs));
    // Bound to its owner's own mailbox.
    design.spec.sources.push({ ...GMAIL, id: 'C8', connection_id: 'c1c1c1c1-0000-4000-8000-000000000009' });
    const shared = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds_shared: [design] }, { cachedCompany: CO, ready: READY, rpc: RPC });
    await shared.getByRole('button', { name: 'Workflows', exact: true }).click();
    await shared.getByRole('button', { name: 'Boards', exact: true }).click();
    R.eq(await shared.locator('[data-build-row="b-2"] .bcn-pill').innerText(), 'Shared with you');
    await shared.getByRole('button', { name: 'Ops board', exact: true }).click();
    await until(shared, () => !!document.querySelector('[data-silo-build="b-2"]'));
    R.eq(await shared.locator('[data-build-save], [data-build-share], [data-build-versions]').count(), 0, 'no Save, Share or Versions');
    R.ok('read through the shared list, by id', (await shared.evaluate(() => (window.__QUERIES__ || []).filter((q) => q.table === 'rpc:silo_builds_shared').map((q) => q.args && q.args.p_id))).includes('b-2'));
    R.eq(await shared.locator('[data-build-copy]').count(), 1, 'Copy is offered');
    await shared.click('[data-build-copy]');
    await until(shared, () => !!document.querySelector('[data-silo-build="new"] [data-build-save]'));
    await shared.click('[data-build-save]');
    await until(shared, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'insert'));
    R.eq((await writes(shared, 'silo_builds', 'insert'))[0].rows.forked_from, 'b-2', 'the copy is the person\'s own');
    R.eq((await writes(shared, 'silo_builds', 'insert'))[0].rows.spec.sources.filter((x) => x.id === 'C8').map((x) => [x.connection, x.connection_id]), [['Gmail', undefined]], 'and reads their Gmail, not the owner\'s');
    R.eq((await writes(shared, 'silo_builds', 'update')).length, 0, 'theirs is untouched');
    await shared.close();

    // ── A board answer keeps the approval it proposed ──────────────────
    R.test('a board answer drawn as a build still offers the approval it proposed', async () => {});
    const board = await suite.open('/v2/today.html?canvas=beacon', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { body: { answer: 'Cash is $125k.', queries_run: [KPI_SQL], successful_query_indices: [0],
        canvas_tiles: { title: 'Cash', tiles: [{ query_index: 0, sql: KPI_SQL, kind: 'table', title: 'Cash' }] },
        proposed_actions: [{ id: '44444444-4444-4444-8444-444444444444', kind: 'set_po_status', title: 'Mark BANK-PO-104 sent' }] } } } });
    await askIt(board, 'cash, and mark BANK-PO-104 sent');
    await until(board, () => !!document.querySelector('[data-ask="done"] [data-silo-build]'));
    R.ok('the approval is there', (await board.textContent('[data-ask="done"]')).includes('Mark BANK-PO-104 sent'));
    await board.close();

    // ── A scheduled run that did not happen shows on the build ─────────
    R.test('a slot the runner never took reads as missed, in the list and on the build', async () => {});
    const sched = { cadence: 'daily', at: '07:00', mode: 'append' };
    const late = { ...saved, id: 'b-4', title: 'Late board', schedule: sched, next_run_at: new Date(Date.now() - 2 * 3600e3).toISOString() };
    const due = { ...saved, id: 'b-5', title: 'Due board', schedule: sched, next_run_at: new Date(Date.now() + 3600e3).toISOString() };
    const miss = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [late, due] }, { cachedCompany: CO, ready: READY, rpc: RPC });
    await miss.getByRole('button', { name: 'Workflows', exact: true }).click();
    await miss.getByRole('button', { name: 'Boards', exact: true }).click();
    await until(miss, () => !!document.querySelector('[data-build-row="b-5"]'));
    R.ok('the late one says Missed', /^Missed /.test(await miss.locator('[data-build-row="b-4"] td').nth(3).innerText()));
    R.ok('the one not yet due does not', !/Missed/.test(await miss.locator('[data-build-row="b-5"] td').nth(3).innerText()));
    await miss.getByRole('button', { name: 'Late board', exact: true }).click();
    await until(miss, () => !!document.querySelector('[data-silo-build="b-4"]'));
    R.eq(await miss.locator('[data-silo-build="b-4"] [data-build-missed]').count(), 1, 'and the build itself shows the missed slot');
    await miss.close();

    // ── Refresh that only changes a row still offers Save ──────────────
    R.test('a refresh that changes a saved row keeps it', async () => {});
    const mail = { id: 'b-3', title: 'Brett emails', company_entity_id: CO.id, created_by: USER, version: 1, shared: false, updated_at: '2026-12-21T10:00:00Z',
      spec: { sources: [GMAIL], blocks: [{ type: 'grid', title: 'From Brett', source: 'C1', key: 'id', columns: [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Status', type: 'choice', options: ['Open', 'Done'] }] }] },
      rows: [{ _key: 't1', _source: 'C1', Subject: 'Invoice 44', Status: 'Open' }], schedule: null };
    const re = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [mail] }, { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-action-run': { body: { ok: true, structured: { threads: [{ id: 't1', subject: 'Invoice 44 (edited)' }] } } } } });
    await re.getByRole('button', { name: 'Workflows', exact: true }).click();
    await re.getByRole('button', { name: 'Boards', exact: true }).click();
    await re.getByRole('button', { name: 'Brett emails', exact: true }).click();
    await until(re, () => /Saved/.test((document.querySelector('[data-silo-build="b-3"] [data-build-save]') || {}).textContent || ''));
    R.eq(await re.locator('[data-build-grid] thead th').count(), 2, 'no blank column when no row has an action');
    await re.click('[data-build-run]');
    await until(re, () => /edited/.test((document.querySelector('[data-build-grid] tr[data-row="t1"]') || {}).textContent || ''));
    await until(re, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'update'));
    R.eq((await writes(re, 'silo_builds', 'update'))[0].patch.rows[0].Subject, 'Invoice 44 (edited)');
    await re.close();

    // ── A source's link and time read as a person reads them ──────────
    const tidy = { ...mail, id: 'b-6', title: 'Inbox board',
      spec: { sources: [GMAIL], blocks: [{ type: 'grid', title: 'Inbox', source: 'C1', key: 'id', columns: [
        { name: 'Received', type: 'text', field: 'date' }, { name: 'Open', type: 'text', field: 'viewUrl' }] }] },
      rows: [{ _key: 't9', _source: 'C1', Received: '2026-12-22T18:28:55Z', Open: 'https://mail.google.com/mail/?authuser=x#all/thread-f:1' }] };
    const td = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [tidy] }, { cachedCompany: CO, ready: READY, rpc: RPC });
    await td.getByRole('button', { name: 'Workflows', exact: true }).click();
    await td.getByRole('button', { name: 'Boards', exact: true }).click();
    await td.getByRole('button', { name: 'Inbox board', exact: true }).click();
    await until(td, () => !!document.querySelector('[data-build-grid] tr[data-row="t9"]'));
    const cells = await td.locator('[data-build-grid] tr[data-row="t9"] td').allInnerTexts();
    R.ok('an ISO time is not drawn raw', !cells.some((c) => /2026-12-22T/.test(c)), JSON.stringify(cells));
    R.ok('it is drawn as a date and time', cells.some((c) => /Dec 22/.test(c)), JSON.stringify(cells));
    R.eq(await td.locator('[data-build-grid] tr[data-row="t9"] a.sb-link').innerText(), 'mail.google.com', 'a web address is a link named by its site');
    await td.close();

    // ── A press on Refresh is answered, and settles the schedule that failed ──
    R.test('Refresh says what it found', async () => {});
    const sick = { ...mail, id: 'b-9', title: 'Tracker', schedule: { cadence: 'weekdays', at: '07:00', mode: 'append' }, next_run_at: new Date(Date.now() + 36e5).toISOString(),
      last_run_at: new Date(Date.now() - 72e5).toISOString(), last_run_outcome: 'failed', last_run_note: 'Gmail needs a new sign-in' };
    const say = async (threads, ok) => {
      const pg = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [sick] }, { cachedCompany: CO, ready: READY, rpc: RPC,
        edge: { 'silo-action-run': { body: ok === false ? { ok: false, error: 'Gmail needs a new sign-in' } : { ok: true, structured: { threads } } } } });
      const list = async () => { await pg.getByRole('button', { name: 'Workflows', exact: true }).click(); await pg.getByRole('button', { name: 'Boards', exact: true }).click(); await until(pg, () => !!document.querySelector('[data-build-row="b-9"]')); return pg.locator('[data-build-row="b-9"] td').nth(3).innerText(); };
      await pg.evaluate(() => localStorage.removeItem('silo-build-checked:b-9'));
      const first = await list();
      await pg.getByRole('button', { name: 'Tracker', exact: true }).click();
      await until(pg, () => !!document.querySelector('[data-silo-build="b-9"] [data-build-run]:not(:disabled)'));
      const pills = () => text(pg, '[data-silo-build="b-9"] .sb-pills'), before = await pills();
      await pg.click('[data-build-run]');
      await until(pg, () => !!document.querySelector('[data-build-checked]'));
      const out = { first, before, after: await pills(), said: await text(pg, '#status'), trouble: await pg.evaluate((b) => !!window.SiloBuilds.runTrouble(b), sick),
        later: await pg.evaluate((b) => !!window.SiloBuilds.runTrouble({ ...b, last_run_at: new Date(Date.now() + 6e4).toISOString() }), sick) };
      await pg.close();
      return out;
    };
    const none = await say([{ id: 't1', subject: 'Invoice 44' }]);
    R.ok('it opens on the run that failed', /failed/.test(none.first) && /failed/.test(none.before), JSON.stringify(none));
    R.ok('the same rows: it says when, and that nothing is new', /Checked \d+:\d\d [AP]M, nothing new/.test(none.after) && /nothing new/.test(none.said), JSON.stringify(none));
    R.ok('and the failed run no longer stands, until a later one fails', !/failed/.test(none.after) && !none.trouble && none.later, JSON.stringify(none));
    const two = await say([{ id: 't1', subject: 'Invoice 44' }, { id: 't2', subject: 'Tags' }, { id: 't3', subject: 'Boxes' }]);
    R.ok('new rows are counted', /, 2 new rows/.test(two.after) && /2 new rows/.test(two.said), JSON.stringify(two));
    const bad = await say([], false);
    R.ok('a read that failed says so, and settles nothing', /Could not be read at/.test(bad.said) && /failed/.test(bad.after) && bad.trouble, JSON.stringify(bad));

    // ── A full tracker drops nothing to make room, and says so ──
    R.test('a tracker of 2,000 rows keeps every one of them and says what it could not take', async () => {});
    const full = { ...sick, last_run_outcome: 'partial', last_run_note: 'Nothing new. Full: 12 not added. Remove rows you are done with to go on.',
      rows: Array.from({ length: 2000 }, (_, i) => ({ _key: 'o' + i, _source: 'S1', Subject: 'Kept ' + i, Status: 'Open' })) };
    const fp = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [full] }, { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-action-run': { body: { ok: true, structured: { threads: [{ id: 'n1', subject: 'New' }, { id: 'n2', subject: 'New too' }] } } } } });
    await fp.evaluate(() => localStorage.removeItem('silo-build-checked:b-9'));
    await fp.getByRole('button', { name: 'Workflows', exact: true }).click(); await fp.getByRole('button', { name: 'Boards', exact: true }).click();
    await fp.getByRole('button', { name: 'Tracker', exact: true }).click();
    await until(fp, () => !!document.querySelector('[data-silo-build="b-9"] [data-build-run]:not(:disabled)'));
    R.ok('the run that held rows back is on it', /Full: 12 not added/.test(await text(fp, '[data-silo-build="b-9"] .sb-pills')));
    await fp.click('[data-build-run]');
    await until(fp, () => /Full: 2 not added/.test((document.querySelector('[data-build-checked]') || {}).textContent || ''));
    R.ok('Refresh says the same', /Full: 2 not added\. Remove rows you are done with to go on/.test(await text(fp, '#status')));
    const now2k = await fp.evaluate(() => window.__FIXTURE_TABLES__.silo_builds[0].rows);
    R.eq([now2k.length, now2k[1999]._key, now2k.some((r) => r._key === 'n1')], [2000, 'o1999', false], 'the oldest row is still there');
    await fp.close();

    // ── Only the owner's read of the saved build settles its schedule ──
    const SQL = { id: 'R1', kind: 'sql', sql: 'select HARVEST' };
    const tried = { ...sick, spec: { sources: [SQL], blocks: [{ ...sick.spec.blocks[0], source: 'R1' }] } };
    const trial = async (user, seed, restore, old) => {
      const pg = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [seed], silo_build_versions: [{ id: 'v-1', build_id: 'b-9', company_entity_id: CO.id, version: 1, title: 'Tracker', spec: old || tried.spec, rows: [], created_at: '2026-12-20T10:00:00Z' }] },
        { cachedCompany: CO, ready: READY, rpc: { ...RPC, chat_run_readonly_query: () => [{ id: 't1', subject: 'Invoice 44' }], silo_builds_shared: () => window.__FIXTURE_TABLES__.silo_builds.filter((b) => b.created_by !== 'test-user') },
          edge: { 'silo-action-run': { body: { ok: true, structured: { threads: [{ id: 't1', subject: 'Invoice 44' }] } } } } });
      await pg.evaluate(() => localStorage.removeItem('silo-build-checked:b-9'));
      await pg.evaluate(async ([b, u]) => { const host = document.createElement('div'); host.id = 'trial'; document.body.append(host);
        window.__ctl = window.SiloBuilds.mount(host, window.SiloBuilds.normalise(b), { db: window.__SB__ || window.supabase.createClient('https://x.test', 'k'), companyId: b.company_entity_id, userId: u, functionsUrl: 'https://x.test/functions/v1', readOnly: async () => [{ id: 't1', subject: 'Invoice 44' }], setStatus() {} }); }, [seed, user]);
      const at = pg.locator('#trial');
      if (restore) { await at.locator('[data-build-more]').click(); await at.locator('[data-build-versions]').click(); await at.locator('[data-version-restore]').first().click(); }
      await until(pg, () => !!document.querySelector('#trial [data-build-run]:not(:disabled)'));
      await at.locator('[data-build-run]').click();
      await until(pg, () => /Checked/.test((document.querySelector('#trial [data-build-checked]') || {}).textContent || ''));
      const out = await pg.evaluate(([b, changed]) => ({ trouble: !!window.SiloBuilds.runTrouble(b), changed: !!window.SiloBuilds.runTrouble(changed) }), [seed, tried]);
      await pg.close();
      return out;
    };
    R.eq(await trial(USER, sick), { trouble: false, changed: true }, 'the owner read what is saved: it settles that, and not another configuration');
    R.eq((await trial(USER, sick, true)).trouble, true, 'an older version tried and not saved settles nothing');
    const wants = { ...sick, spec: { ...sick.spec, blocks: [{ ...sick.spec.blocks[0], columns: [...sick.spec.blocks[0].columns, { name: 'Owner', type: 'text', field: 'owner' }] }] } };
    R.eq((await trial(USER, wants, true, sick.spec)).trouble, true, 'nor does one that asks the same source for fewer fields');
    // Another tab saves a different build while this one is being read.
    const swap = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [{ ...wants, version: 2 }] }, { cachedCompany: CO, ready: READY, rpc: RPC });
    const swapped = await swap.evaluate(async ([mine, theirs]) => {
      localStorage.removeItem('silo-build-checked:b-9');
      const host = document.createElement('div'); document.body.append(host); const waits = []; let bad = false;
      const real = window.fetch; window.fetch = (u, i) => /silo-action-run/.test(String(u)) ? new Promise((ok) => { const no = bad; waits.push(() => ok(new Response(JSON.stringify(no ? { ok: false, error: 'No owner' } : { ok: true, structured: { threads: [{ id: 't1', subject: 'Invoice 44' }] } }), { status: 200 }))); }) : real(u, i);
      const c = window.SiloBuilds.mount(host, window.SiloBuilds.normalise(mine), { db: window.supabase.createClient('https://x.test', 'k'), companyId: mine.company_entity_id, userId: 'test-user', functionsUrl: 'https://x.test/functions/v1', readOnly: async () => [], setStatus() {} });
      const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 30)); };
      await until(() => host.querySelector('[data-build-run]:not(:disabled)'));
      host.querySelector('[data-build-run]').click(); await until(() => waits.length === 1);
      window.__FIXTURE_UPDATE_ONE__ = () => null; await c.save(); bad = true; waits[0]();
      await until(() => waits.length === 2); const reads = waits.length; if (waits[1]) waits[1]();
      await until(() => host.querySelector('[data-build-checked]'));
      return { version: c.build.version, reads, says: host.querySelector('[data-build-checked]').textContent, trouble: !!window.SiloBuilds.runTrouble(theirs), kept: localStorage.getItem('silo-build-checked:b-9') };
    }, [{ ...sick, version: 1 }, { ...wants, version: 2 }]);
    await swap.close();
    R.ok('a build that took its place is read itself, and the old read settles nothing', swapped.version === 2 && swapped.reads === 2 && /^Could not be read/.test(swapped.says) && swapped.trouble && !swapped.kept, JSON.stringify(swapped));
    R.eq((await trial(USER, { ...sick, created_by: 'someone-else', shared: true })).trouble, true, 'another person reading a shared build settles nothing');

    // ── A row that is over does not run late; a status is words ──
    const over = { ...mail, id: 'b-8', title: 'All bills',
      spec: { sources: [GMAIL], blocks: [{ type: 'grid', title: 'Every bill', source: 'C1', key: 'id', columns: [
        { name: 'Due', type: 'date', field: 'due' }, { name: 'Status', type: 'text', field: 'status' }, { name: 'Paid on', type: 'date', field: 'paid' }, { name: 'Terms', type: 'text', field: 'terms' }, { name: 'PO status', type: 'text', field: 'po' }] }] },
      rows: [['a', 'paid', '2020-06-20'], ['b', 'in_review', ''], ['c', 'approved', '2020-06-20'], ['d', '', '2020-06-20'], ['e', 'Partially paid', '2020-06-20'], ['f', 'Cancelled', '']]
        .map(([k, Status, paid]) => ({ _key: k, _source: 'C1', Due: '2020-06-16', Status, 'Paid on': paid, Terms: 'net_30', 'PO status': k === 'b' ? 'closed' : '' })) };
    const ov = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [over] }, { cachedCompany: CO, ready: READY, rpc: RPC });
    await ov.getByRole('button', { name: 'Workflows', exact: true }).click();
    await ov.getByRole('button', { name: 'Boards', exact: true }).click();
    await ov.getByRole('button', { name: 'All bills', exact: true }).click();
    await until(ov, () => !!document.querySelector('[data-build-grid] tr[data-row="f"]'));
    R.eq((await ov.$$eval('[data-build-grid] tr:has([data-past-due])', (es) => es.map((e) => e.dataset.row))).join(), 'b,c,e', 'only what is still open runs late');
    R.eq((await ov.$$eval('[data-build-grid] tbody tr', (es) => es.map((e) => e.children[1].innerText))).join('|'), 'Paid|In review|Approved|—|Partially paid|Cancelled', 'a status reads as words');
    R.eq(await ov.$eval('[data-build-grid] tr[data-row="b"]', (e) => e.children[1].dataset.value + ' ' + e.children[3].innerText), 'in_review net_30', 'its value, and other columns, are as they came');
    await ov.setViewportSize({ width: 2350, height: 1000 });
    const room = await ov.evaluate(() => [document.querySelector('[data-silo-build]'), document.querySelector('.tc-focus')].map((e) => Math.round(e.getBoundingClientRect().width)));
    R.ok('a saved build takes the width there is', room[0] > 1900 && room[1] - room[0] < 4, room.join(' of '));
    await ov.close();

    // ── Bills: amounts read as money under their header; a due date behind today is flagged ──
    const bills = { ...mail, id: 'b-7', title: 'Bills board',
      spec: { sources: [GMAIL], blocks: [{ type: 'grid', title: 'Open bills', source: 'C1', key: 'id', columns: [
        { name: 'Amount due', type: 'money', field: 'amount' }, { name: 'Due date', type: 'date', field: 'due' }, { name: 'Rate', type: 'number', field: 'rate' }] }] },
      rows: [{ _key: 'p1', _source: 'C1', 'Amount due': 1250, 'Due date': '2020-06-16', Rate: 0.004 },
        { _key: 'p2', _source: 'C1', 'Amount due': 5.5, 'Due date': '2999-01-01', Rate: 12500 }] };
    const bd = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [bills] }, { cachedCompany: CO, ready: READY, rpc: RPC });
    await bd.getByRole('button', { name: 'Workflows', exact: true }).click();
    await bd.getByRole('button', { name: 'Boards', exact: true }).click();
    await bd.getByRole('button', { name: 'Bills board', exact: true }).click();
    await until(bd, () => !!document.querySelector('[data-build-grid] tr[data-row="p2"]'));
    const p1 = await bd.locator('[data-build-grid] tr[data-row="p1"] td').allInnerTexts();
    R.eq(p1[0], '$1,250', 'an amount reads as money');
    R.ok('the past due date is flagged', /Jun 16, 2020/.test(p1[1]) && /Past due/.test(p1[1]), JSON.stringify(p1));
    R.eq(await bd.locator('[data-build-grid] tr[data-row="p2"] [data-past-due]').count(), 0, 'a future due date is not flagged');
    R.eq(p1[2], '0.004', 'a small rate keeps its digits, never reads as zero');
    const p2 = await bd.locator('[data-build-grid] tr[data-row="p2"] td').allInnerTexts();
    R.eq(p2[0], '$5.50', 'cents show as two places');
    R.eq(p2[2], '12,500', 'a count takes separators');
    R.eq(await bd.locator('[data-build-grid] tr[data-row="p1"] td').first().evaluate((e) => getComputedStyle(e).textAlign), 'right', 'money lines up under its right-aligned header');
    await bd.close();

    // ── Trackers that fill themselves ──────────────────────────────────
    const FILLCOLS = [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Due', type: 'date' }, { name: 'Action Item', type: 'text', fill: 'What the sender needs from us' },
      { name: 'Status', type: 'choice', options: ['New', 'Done'], start: 'New' }];
    const DETAIL = { tool: 'get_message', argument: 'id', text: 'body' };
    const TRACK = (over = {}) => ({ id: 'b-5', title: 'Email tracker', company_entity_id: CO.id, created_by: USER, version: 3, shared: false, updated_at: '2026-12-21T10:00:00Z', schedule: null,
      spec: { kind: 'tracker', sources: [GMAIL], blocks: [{ type: 'grid', title: 'Emails', source: 'C1', key: 'id', columns: FILLCOLS, detail: DETAIL, sort: { column: 'Due', dir: 'asc' } }] },
      rows: [{ _key: 'a', _source: 'C1', Subject: 'Tags', Due: '2027-03-01', 'Action Item': 'Send tags', _ai: { 'Action Item': 'Send tags' }, Status: 'New' },
        { _key: 'b', _source: 'C1', Subject: 'Boxes', Due: '2020-01-01', 'Action Item': '', Status: 'New' },
        { _key: 'c', _source: 'C1', Subject: 'Old one', Due: '2019-01-01', 'Action Item': 'mine', Status: 'Done' }], ...over });
    const openTrack = async (build, edge, chat) => {
      const p = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [build] }, { cachedCompany: CO, ready: READY, rpc: RPC, edge: { 'silo-action-run': edge, ...(chat ? { 'silo-chat': chat } : {}) } });
      await keeps(p);
      await p.getByRole('button', { name: 'Workflows', exact: true }).click(); await p.getByRole('button', { name: 'Boards', exact: true }).click();
      await p.getByRole('button', { name: build.title, exact: true }).click();
      await until(p, () => !!document.querySelector('[data-build-grid] tbody tr') && !!document.querySelector('[data-build-run]:not(:disabled)'));
      return p;
    };
    const order = (p) => p.$$eval('[data-build-grid] tbody tr', (trs) => trs.map((tr) => tr.getAttribute('data-row')).join());
    const stored = (p) => p.evaluate(() => window.__FIXTURE_TABLES__.silo_builds[0]);
    const HOSTILE = 'Please send the hang tags by Friday.<img src=x onerror="window.__pwned=1">\n\n--\nBrett\n\nOn Mon, Dec 28, 2026 at 9:00 AM Jenny wrote:\n> earlier words';

    R.test('the saved order: soonest first, what is finished last; a heading changes it and that is kept', async () => {});
    let tk = await openTrack(TRACK(), { body: { ok: true, structured: { body: HOSTILE } } });
    R.eq(await order(tk), 'b,a,c');
    R.eq(await tk.locator('[data-build-grid] th[aria-sort="ascending"]').getAttribute('data-col'), 'Due');
    await tk.selectOption('tr[data-row="b"] [aria-label="Status"]', 'Done');
    R.eq(await order(tk), 'a,c,b', 'a row marked done goes under the open ones');
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version === 4);
    R.eq((await stored(tk)).rows.find((r) => r._key === 'b').Status, 'Done', 'the pick went to its own row');
    await tk.click('[data-col-sort="Subject"]');
    R.eq(await order(tk), 'a,b,c');
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version === 5);
    R.eq((await stored(tk)).spec.blocks[0].sort, { column: 'Subject', dir: 'asc' });
    R.eq((await stored(tk)).rows.map((r) => r._key), ['a', 'b', 'c'], 'the rows themselves stay where they are');

    R.test('what SILO wrote is marked until a person changes it', async () => {});
    R.eq(await tk.locator('[data-by-silo]').count(), 1);
    await tk.fill('tr[data-row="a"] [aria-label="Action Item"]', 'Send 400 tags'); await tk.dispatchEvent('tr[data-row="a"] [aria-label="Action Item"]', 'change');
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version === 6);
    R.eq([(await stored(tk)).rows[0]['Action Item'], await tk.locator('tr[data-row="a"] [data-by-silo]:visible').count()], ['Send 400 tags', 0]);

    R.test('a row opens beside the table with the whole message, as text only', async () => {});
    await tk.click('tr[data-row="a"] [data-row-open]');
    await until(tk, () => /hang tags by Friday/.test((document.querySelector('.sb-side') || {}).textContent || ''));
    R.eq((await edges(tk, 'silo-action-run')).at(-1), { mode: 'call', connection: 'Gmail', tool: 'get_message', arguments: { id: 'a' } }, 'one read, of that row');
    R.eq([await tk.evaluate(() => window.__pwned), await tk.locator('.sb-side img').count()], [undefined, 0]);
    R.ok('earlier replies are folded away', await tk.locator('.sb-side details:not([open])').count() >= 1 && !/earlier words/.test(await tk.locator('.sb-side').innerText()));
    await tk.keyboard.press('Escape');
    await tk.close();

    R.test('Refresh: a new row starts with its values and SILO fills it; a row already here is left alone', async () => {});
    const FILLED = (n) => ({ ok: true, patches: { n: { full: 'Ship by Friday', cells: { 'Action Item': 'Ship by Friday' } } }, unread: 0, stopped: null, ...n });
    tk = await openTrack(TRACK(), [{ body: { ok: true, structured: { threads: [{ id: 'n', subject: 'New mail' }, { id: 'b', subject: 'Boxes' }] } } }, { body: FILLED() }]);
    R.eq((await edges(tk, 'silo-action-run')).length, 0, 'opening it reads nothing');
    await tk.click('[data-build-run]');
    await until(tk, () => !!document.querySelector('[data-build-filled]'));
    const fillCall = (await edges(tk, 'silo-action-run'))[1];
    R.eq([fillCall.mode, fillCall.rows.length, fillCall.build_id, fillCall.connection], ['fill', 1, 'b-5', 'Gmail'], 'only the new row');
    await until(tk, () => (window.__FIXTURE_TABLES__.silo_builds[0].rows.find((r) => r._key === 'n') || {})['Action Item'] === 'Ship by Friday');
    const nrow = (await stored(tk)).rows.find((r) => r._key === 'n');
    R.eq([nrow.Status, nrow._ai], ['New', { 'Action Item': 'Ship by Friday' }]);
    R.eq((await stored(tk)).rows.find((r) => r._key === 'b')['Action Item'], '');
    R.eq(await text(tk, '[data-build-filled]'), 'Filled on 1 of 1 row');
    await tk.click('[data-row-add]');
    R.eq(await tk.locator('[data-build-grid] tbody tr:has([data-row-remove]) [aria-label="Status"]').inputValue(), 'New', 'a row added by hand starts the same way');
    await tk.close();

    R.test('a change says in one line what it did, and waits for Save; rows already here fill when asked', async () => {});
    const CHANGED = { body: { answer: 'Here is the build with your change. Your saved version has not changed.', queries_run: [], canvas_build: { title: 'Email tracker', revision: 'revise', build_id: 'b-5', build_version: 3,
      spec: { kind: 'tracker', sources: [{ ...GMAIL, id: 'S1' }], blocks: [{ type: 'grid', title: 'Emails', source: 'S1', key: 'id', detail: DETAIL, columns: [...FILLCOLS, { name: 'Reply by', type: 'date', fill: 'The date they need an answer by' }] }] } } } };
    tk = await openTrack(TRACK(), { body: { ok: true, patches: { a: { cells: { 'Reply by': '2027-01-04' } }, b: { cells: { 'Reply by': '2027-01-05' } }, c: { cells: {} } }, unread: 0, stopped: null } }, CHANGED);
    await askIt(tk, 'add a reply by column from the email');
    await until(tk, () => !!document.querySelector('[data-ask="done"] th[data-col="Reply by"]'));
    R.eq([await text(tk, '[data-change-did]'), await text(tk, '[data-change-rows]'), await text(tk, '[data-change-typed]')], ['Reply by added', 'All 3 rows kept', 'Nothing you typed changed']);
    R.ok('without a headline over it', !/Here is the build/.test(await tk.locator('[data-ask="done"]').innerText()));
    R.eq((await edges(tk, 'silo-action-run')).length, 0, 'nothing is filled before it is asked');
    await tk.click('[data-build-fill]');
    await until(tk, () => /Filled on 2 of 3 rows/.test((document.querySelector('[data-build-filled]') || {}).textContent || ''));
    R.eq((await writes(tk, 'silo_builds', 'update')).length, 0, 'and nothing is saved before Save');
    R.eq(await tk.locator('[data-build-save]').count(), 1);
    await tk.click('[data-build-save]'); await isSaved(tk);
    R.eq((await stored(tk)).rows.map((r) => r['Reply by']), ['2027-01-04', '2027-01-05', '']);
    R.eq((await stored(tk)).rows[2]['Action Item'], 'mine');
    R.eq(await tk.locator('[data-build-change]').count(), 0);
    await tk.close();

    R.test('a row read with nothing in it to fill says that, not that filling failed', async () => {});
    for (const [answer, want] of [
      [{ patches: { n: { full: 'test', cells: {} } }, unread: 0 }, ['1 row read, nothing to fill in']],
      [{ patches: { n: { n: 1, why: 'Could not be read' } }, unread: 1 }, ['1 could not be read']],
      [{ patches: { n: { n: 0 } }, unread: 0, stopped: 'credit' }, ['Nothing filled in yet', 'AI credit is used up']],
    ]) {
      tk = await openTrack(TRACK(), [{ body: { ok: true, structured: { threads: [{ id: 'n', subject: 'test' }] } } }, { body: { ok: true, stopped: null, ...answer } }]);
      await tk.click('[data-build-run]');
      await until(tk, () => /read|yet/.test((document.querySelector('[data-build-change]') || {}).textContent || '') && !document.querySelector('[data-build-filling]'));
      R.eq(await tk.$$eval('[data-build-change] > *', (es) => es.filter((e) => e.tagName !== 'BUTTON').map((e) => e.textContent.trim())), want);
      await tk.close();
    }

    R.test('nine columns and a row open beside them: nothing runs into its neighbour, and the email shows once', async () => {});
    const field = (name, f, type = 'text') => ({ name, type, field: f });
    const WIDE = TRACK({ rows: [{ _key: 'w', _source: 'C1', Subject: 'test', 'Email content': 'It&#39;s a test -- Jo Longlastname', From: 'Jo Longlastname <jo.averyveryverylongaddress@longcompanyname.example.com>', Received: '2026-12-28T23:53:59Z', 'Open in Gmail': 'https://mail.google.com/mail/#all/x', 'Action Item': '', Due: '', Status: 'New', Notes: '',
      _full: "It's a test\nJo Longlastname\njo.averyveryverylongaddress@longcompanyname.example.com" }] });
    WIDE.rows.push({ _key: 'm', _manual: true, Subject: 'typed' });
    WIDE.spec.blocks[0].columns = [field('Subject', 'subject'), field('Email content', 'snippet'), field('From', 'from'), field('Received', 'date'), field('Open in Gmail', 'url'), ...FILLCOLS.slice(1), { name: 'Notes', type: 'text' }].slice(0, 9);
    tk = await openTrack(WIDE, { body: {} });
    await tk.click('[data-row-open]');
    await until(tk, () => !!document.querySelector('[data-row-full]'));
    for (const width of [1440, 2540, 390]) {
      await tk.setViewportSize({ width, height: 900 }); await tk.waitForTimeout(150);
      if (process.env.SILO_BUILDS_SHOTS) await tk.screenshot({ path: process.env.SILO_BUILDS_SHOTS + '/wide' + width + '.png' });
      R.eq(await tk.$$eval('[data-build-grid] th, [data-build-grid] tbody td', (all) => all.filter((c) => { const box = c.getBoundingClientRect(), r = document.createRange(); r.selectNodeContents(c);
        return [...r.getClientRects()].some((q) => q.width && q.right > box.right + 7); }).map((c) => c.textContent.slice(0, 20))), [], 'at ' + width);
      R.ok('and each column has room for its words at ' + width, await tk.$$eval('[data-build-grid] th', (all) => all.every((c) => c.getBoundingClientRect().width >= 120)));
    }
    R.eq([await tk.$$eval('.sb-side dt', (es) => es.map((e) => e.textContent)), await text(tk, '[data-row-full]'), await text(tk, '.sb-grid-head .bcn-pill, [data-build-grid] .bcn-card-header .bcn-pill')], [['From', 'Received', 'Open in Gmail'], "It's a test", '2 rows']);
    await tk.setViewportSize({ width: 1440, height: 900 }); await tk.click('tr[data-row="m"] .sb-x');
    R.eq(await text(tk, '[data-build-grid] .bcn-card-header .bcn-pill, .sb-grid-head .bcn-pill'), '1 row', 'one row is one row');
    await tk.close();

    R.test('a change that takes out a column says what typed words go; Discard brings all of it back', async () => {});
    tk = await openTrack(TRACK(), { body: {} }, { body: { answer: 'Here is the build with your change.', queries_run: [], canvas_build: { title: 'Email tracker', revision: 'revise', build_id: 'b-5', build_version: 3,
      spec: { kind: 'tracker', sources: [GMAIL], blocks: [{ type: 'grid', title: 'Emails', source: 'C1', key: 'id', columns: [FILLCOLS[0], FILLCOLS[1], FILLCOLS[3]] }] } } } });
    await askIt(tk, 'remove the Action Item column');
    await until(tk, () => !!document.querySelector('[data-change-lost]'));
    R.eq([await text(tk, '[data-change-did]'), await text(tk, '[data-change-lost]')], ['Action Item removed', 'What you typed in Action Item goes, on 1 row']);
    await tk.click('[data-build-discard-change]');
    await until(tk, () => !!document.querySelector('th[data-col="Action Item"]'));
    R.eq([await tk.locator('[data-build-unsaved]:visible').count(), await text(tk, '[data-build-save]'), await tk.inputValue('tr[data-row="c"] [aria-label="Action Item"]')], [0, '✓ Saved', 'mine']);
    await tk.close();

    R.test('typing while the schedule saved new rows keeps both', async () => {});
    tk = await openTrack(TRACK(), { body: {} });
    await tk.evaluate(() => { const b = window.__FIXTURE_TABLES__.silo_builds[0]; window.__FIXTURE_TABLES__.silo_builds[0] = { ...b, version: 4, rows: [{ _key: 'z', _source: 'C1', Subject: 'From the 7 AM run', Due: '', 'Action Item': '', Status: 'New' }, ...b.rows.map((r) => r._key === 'a' ? { ...r, Subject: 'Tags (2)' } : r)] }; });
    await tk.fill('tr[data-row="b"] [aria-label="Action Item"]', 'call them'); await tk.dispatchEvent('tr[data-row="b"] [aria-label="Action Item"]', 'change');
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version === 5);
    R.eq((await stored(tk)).rows.map((r) => [r._key, r.Subject, r['Action Item']]), [['z', 'From the 7 AM run', ''], ['a', 'Tags (2)', 'Send tags'], ['b', 'Boxes', 'call them'], ['c', 'Old one', 'mine']]);
    await until(tk, () => !!document.querySelector('tr[data-row="z"]'));
    await isSaved(tk);
    await tk.close();

    /** A fill that answers when it is let go. */
    const holdFill = (p) => p.evaluate(() => { const real = window.fetch; window.__held = []; window.fetch = async (u, init) => {
      const r = await real(u, init);
      if (/silo-action-run/.test(String(u)) && /"mode":"fill"/.test(String(init && init.body || ''))) await new Promise((go) => window.__held.push(go));
      return r; }; });
    const letFill = (p) => p.evaluate(() => { window.__held.splice(0).forEach((go) => go()); });
    const GOT = (cells) => ({ body: { ok: true, patches: cells, unread: 0, stopped: null } });

    R.test('SILO answers late: a cell somebody saved in another tab stays theirs, and a row asked again there keeps waiting', async () => {});
    const waiting = TRACK(); ['a', 'b'].forEach((k) => { const r = waiting.rows.find((x) => x._key === k); r['Action Item'] = ''; delete r._ai; r._due = { n: 0 }; });
    tk = await openTrack(waiting, [{ body: { ok: true, structured: { threads: [] } } }, GOT({ a: { cells: { 'Action Item': 'SILO A' } }, b: { cells: { 'Action Item': 'SILO B' } } })]);
    await holdFill(tk);
    await tk.click('[data-build-run]');
    await until(tk, () => window.__held.length === 1);
    await tk.evaluate(() => { const b = window.__FIXTURE_TABLES__.silo_builds[0]; window.__FIXTURE_TABLES__.silo_builds[0] = { ...b, version: 4,
      rows: b.rows.map((r) => r._key === 'a' ? { ...r, 'Action Item': 'typed there' } : r._key === 'b' ? { ...r, _due: { n: 0, cols: ['Action Item'] } } : r) }; });
    await letFill(tk);
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version === 5);
    R.eq((await stored(tk)).rows.slice(0, 2).map((r) => [r['Action Item'], r._ai || null, r._due || null]),
      [['typed there', null, null], ['SILO B', { 'Action Item': 'SILO B' }, { n: 0, cols: ['Action Item'] }]]);
    await tk.close();

    R.test('Discard while SILO is still reading: its answer goes nowhere', async () => {});
    const asks = TRACK(); { const r = asks.rows.find((x) => x._key === 'b'); r._due = { n: 0 }; }
    const NEWASK = { body: { answer: 'Here is the build with your change.', queries_run: [], canvas_build: { title: 'Email tracker', revision: 'revise', build_id: 'b-5', build_version: 3,
      spec: { kind: 'tracker', sources: [GMAIL], blocks: [{ type: 'grid', title: 'Emails', source: 'C1', key: 'id', detail: DETAIL, columns: FILLCOLS.map((c) => c.fill ? { ...c, fill: 'Say it in Spanish' } : c) }] } } } };
    tk = await openTrack(asks, GOT({ b: { cells: { 'Action Item': 'Enviar cajas' } } }), NEWASK);
    await holdFill(tk);
    await askIt(tk, 'change the action item column to Spanish');
    await until(tk, () => window.__held.length === 1 && !!document.querySelector('[data-build-discard-change]'));
    await tk.click('[data-build-discard-change]');
    await letFill(tk); await tk.waitForTimeout(1300);
    R.eq([(await writes(tk, 'silo_builds', 'update')).length, await tk.inputValue('tr[data-row="b"] [aria-label="Action Item"]'), await tk.locator('[data-build-filling]').count()], [0, '', 0]);
    await tk.close();

    R.test('an instruction rewritten while SILO is reading: the old answer is let go and the new one asked', async () => {});
    tk = await openTrack(asks, [GOT({ b: { cells: { 'Action Item': 'old answer' } } }), GOT({ b: { cells: { 'Action Item': 'new answer' } } })], NEWASK);
    await holdFill(tk);
    await askIt(tk, 'change the action item column to Spanish');
    await until(tk, () => window.__held.length === 1 && !!document.querySelector('[data-build-discard-change]'));
    await tk.click('[data-ask="done"] th[data-col="Action Item"] [data-col-edit]');
    await tk.fill('[data-col-menu] [aria-label="What SILO fills in"]', 'One word'); await tk.click('[data-col-apply]');
    await letFill(tk);
    await until(tk, () => window.__held.length === 1);
    R.eq((await edges(tk, 'silo-action-run')).map((b) => b.columns.find((c) => c.fill).fill), ['Say it in Spanish', 'One word']);
    await letFill(tk);
    await until(tk, () => (document.querySelector('tr[data-row="b"] [aria-label="Action Item"]') || {}).value === 'new answer');
    await tk.close();

    R.test('a new row found while another tab changed the instruction arrives without the old answer, and waits for the new one', async () => {});
    for (const [what, change, want] of [
      ['instruction', (b) => { b.spec.blocks[0].columns.find((c) => c.fill).fill = 'Say it in Spanish'; }, ['', null, { n: 0 }]],
      ['source', (b) => { b.spec.sources[0].arguments = { query: 'from:somebody-else' }; }, null],
    ]) {
      tk = await openTrack(TRACK(), [{ body: { ok: true, structured: { threads: [{ id: 'n', subject: 'New mail' }] } } }, GOT({ n: { full: 'x', cells: { 'Action Item': 'in English' } } })]);
      await holdFill(tk);
      await tk.click('[data-build-run]');
      await until(tk, () => window.__held.length === 1);
      const other = TRACK({ version: 4 }); other.spec = JSON.parse(JSON.stringify(other.spec)); change(other);
      await tk.evaluate((b) => { window.__FIXTURE_TABLES__.silo_builds[0] = b; }, other);
      await letFill(tk);
      await tk.waitForFunction(() => /Filled on/.test((document.querySelector('[data-build-filled]') || {}).textContent || ''), null, { timeout: 6000 });
      await tk.waitForTimeout(1500);
      const n = (await stored(tk)).rows.find((x) => x._key === 'n');
      R.eq(n ? [n['Action Item'], n._ai || null, n._due || null] : null, want, what);
      await tk.close();
    }

    R.test('Restore while SILO is still reading: the version comes back untouched', async () => {});
    const asItWas = TRACK(); asItWas.rows = [{ _key: 'b', _source: 'C1', Subject: 'Boxes as they were', Due: '', 'Action Item': '', Status: 'New', _due: { n: 0 } }];
    tk = await openTrack(asks, [{ body: { ok: true, structured: { threads: [] } } }, GOT({ b: { cells: { 'Action Item': 'about the newer row' } } })]);
    await tk.evaluate((v) => { window.__FIXTURE_TABLES__.silo_build_versions = [v]; }, { id: 'v-2', build_id: 'b-5', company_entity_id: CO.id, version: 2, title: asItWas.title, spec: asItWas.spec, rows: asItWas.rows, created_at: '2026-12-20T10:00:00Z' });
    await holdFill(tk);
    await tk.click('[data-build-run]');
    await until(tk, () => window.__held.length === 1);
    await more(tk, '[data-build-versions]'); await tk.click('[data-version-restore="2"]');
    await until(tk, () => document.querySelectorAll('[data-build-grid] tbody tr').length === 1);
    await letFill(tk); await tk.waitForTimeout(600);
    R.eq([await tk.inputValue('tr[data-row="b"] [aria-label="Action Item"]'), await tk.locator('[data-build-filling]').count()], ['', 0]);
    await tk.close();

    R.test('a build not saved yet: Save pressed straight from the cell being typed in is taken', async () => {});
    const typing = await suite.open('/v2/today.html?canvas=beacon', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC, edge: { 'silo-chat': [{ body: ANSWER }] } });
    await askIt(typing, 'track Brett emails');
    await until(typing, () => !!document.querySelector('tr[data-row="t1"] [aria-label="Notes"]') && !!document.querySelector('[data-build-run]:not(:disabled)'));
    await typing.click('tr[data-row="t1"] [aria-label="Notes"]'); await typing.keyboard.type('call him');
    const press = await typing.locator('[data-build-save]').boundingBox();
    await typing.mouse.click(press.x + press.width / 2, press.y + press.height / 2);
    await until(typing, () => (window.__QUERIES__ || []).some((q) => q.table === 'silo_builds' && q._op === 'insert'));
    await typing.close();

    // ── The build in its owner's own words ──────────────────────────────
    const line = (p, k) => p.inputValue('[data-build-line="' + k + '"]');
    const LINED = (over) => ({ body: { answer: 'Here is the build with your change.', queries_run: [], canvas_build: { title: 'Email tracker', revision: 'revise', build_id: 'b-5', build_version: 3, rows_read: true,
      spec: { kind: 'tracker', sources: [GMAIL], blocks: TRACK().spec.blocks }, ...over } } });

    R.test('Instructions are closed until pressed, say what the build does, and cost nothing to read', async () => {});
    tk = await openTrack(TRACK(), { body: {} }, LINED({}));
    R.eq([await tk.locator('[data-build-lines]').count(), await tk.getAttribute('[data-build-instructions]', 'aria-expanded')], [0, 'false']);
    await tk.click('[data-build-instructions]');
    R.eq(await tk.$$eval('[data-build-line]', (all) => all.map((t) => [t.getAttribute('data-build-line'), t.value])), [['purpose', ''], ['reads', 'Gmail: from brett, the last 2 days.'],
      ['shows', 'Subject, Due, Action Item and Status.'], ['writes', 'Action Item: What the sender needs from us.'], ['order', 'Due, earliest on top. Finished rows last.'], ['runs', 'When you press Refresh. New rows start with Status New.']]);
    R.ok('nothing to preview yet', await tk.isDisabled('[data-lines-preview]'));
    await tk.fill('[data-build-line="order"]', ''); await tk.dispatchEvent('[data-build-line="order"]', 'change');
    R.eq(await line(tk, 'order'), 'Due, earliest on top. Finished rows last.', 'a line is never blank');
    await tk.fill('[data-build-line="reads"]', 'x'); await tk.click('[data-lines-undo]');
    R.eq(await line(tk, 'reads'), 'Gmail: from brett, the last 2 days.');
    await tk.click('th[data-col="Subject"] button');
    await until(tk, () => /^Subject/.test((document.querySelector('[data-build-line="order"]') || {}).value || ''));
    R.eq((await edges(tk, 'silo-chat')).length, 0, 'no question asked');
    await tk.close();

    R.test('a line of the owner\'s says what the part is now once a heading changed it', async () => {});
    const worded = TRACK(); worded.spec.words = { order: { t: 'Most urgent first.' } };
    tk = await openTrack(worded, { body: {} });
    await tk.click('[data-build-instructions]');
    R.eq(await line(tk, 'order'), 'Most urgent first.');
    await tk.click('th[data-col="Subject"] button');
    await until(tk, () => (document.querySelector('[data-build-line="order"]') || {}).value !== 'Most urgent first.', null, 3000);
    R.eq(await line(tk, 'order'), 'Subject, A to Z. Finished rows last.');
    await tk.close();

    R.test('Preview sends the rewritten lines, shows what changed beside the old words, and Save keeps them word for word', async () => {});
    const DANA = { ...GMAIL, arguments: { query: 'from:dana newer_than:2d' } };
    const listed = TRACK({ schedule: { cadence: 'daily', at: '07:00', mode: 'append' } }); listed.rows[0].Status = ''; listed.rows[0].Due = '';
    tk = await openTrack(listed, { body: { ok: true, patches: {}, unread: 0, stopped: null } }, LINED({
      spec: { kind: 'tracker', words: { purpose: { t: 'reworded' }, reads: { t: 'Mail from Dana' }, shows: { t: 'reworded too' } }, sources: [DANA], blocks: TRACK().spec.blocks },
      edited: { purpose: 'Nothing Dana asks for is missed.', reads: 'everything Dana sends' },
      rows: [{ _key: 'd', _source: 'C1', Subject: 'From Dana', Due: '', 'Action Item': '', Status: 'New' }] }));
    await tk.click('[data-build-instructions]');
    await tk.fill('[data-build-line="purpose"]', 'Nothing Dana asks for is missed.'); await tk.fill('[data-build-line="reads"]', 'everything Dana sends');
    await tk.click('[data-lines-preview]');
    await until(tk, () => !!document.querySelector('[data-build-discard-change]'));
    const linesSent = (await edges(tk, 'silo-chat'))[0];
    R.eq(JSON.stringify(linesSent).includes('"edited":{"purpose":"Nothing Dana asks for is missed.","reads":"everything Dana sends"}'), true, 'the lines go as the change');
    R.eq([await line(tk, 'purpose'), await line(tk, 'reads'), await line(tk, 'shows'), await text(tk, '[data-line-was="reads"]')],
      ['Nothing Dana asks for is missed.', 'everything Dana sends', 'Subject, Due, Action Item and Status.', 'Gmail: from brett, the last 2 days.']);
    R.eq(await tk.$$eval('.sb-line.is-changed [data-build-line]', (all) => all.map((t) => t.getAttribute('data-build-line'))), ['purpose', 'reads']);
    R.ok('the line says what it reads changed', /Purpose changed\s*Reads changed/.test(await text(tk, '[data-build-change]')), await text(tk, '[data-build-change]'));
    R.eq((await text(tk, '[data-change-unmatched]')), '3 rows not in what it reads now, 2 with your typing');
    await tk.click('[data-change-drop="1"]');
    R.eq((await tk.$$eval('[data-build-grid] tbody tr', (trs) => trs.map((t) => t.getAttribute('data-row')).sort())), ['b', 'c', 'd']);
    await tk.click('[data-build-save]');
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version === 4);
    const keptWords = (await stored(tk)).spec.words;
    R.eq([keptWords.purpose.t, keptWords.reads.t, keptWords.shows, (await stored(tk)).rows.length], ['Nothing Dana asks for is missed.', 'everything Dana sends', undefined, 3]);
    await until(tk, () => !document.querySelector('[data-build-lines]'));
    await tk.click('[data-build-instructions]');
    R.eq([await line(tk, 'reads'), await tk.locator('.sb-line.is-changed').count()], ['everything Dana sends', 0]);
    await tk.close();

    R.test('a purpose alone is a change; a line that could not be done says so and is not kept', async () => {});
    tk = await openTrack(TRACK(), { body: {} }, LINED({ edited: { purpose: 'Chase late samples.', runs: 'every minute' }, undone: [{ line: 'runs', why: 'once a day is the most often' }] }));
    await tk.click('[data-build-instructions]');
    await tk.fill('[data-build-line="purpose"]', 'Chase late samples.'); await tk.fill('[data-build-line="runs"]', 'every minute');
    await tk.click('[data-lines-preview]');
    await until(tk, () => !!document.querySelector('[data-build-discard-change]'));
    R.eq([await text(tk, '[data-change-undone]'), await line(tk, 'runs'), await line(tk, 'purpose')], ['Runs is not done as you wrote it: once a day is the most often', 'When you press Refresh. New rows start with Status New.', 'Chase late samples.']);
    await tk.click('[data-build-discard-change]');
    await until(tk, () => !document.querySelector('[data-build-lines]') && !document.querySelector('[data-build-discard-change]'));
    await tk.click('[data-build-instructions]');
    R.eq(await line(tk, 'purpose'), '');
    await tk.close();

    /** A tracker on the list whose own read takes a while, pressed. */
    const openSlow = async (rows, ms = 3000) => {
      const p = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [TRACK()] }, { cachedCompany: CO, ready: READY, rpc: RPC, edge: { 'silo-action-run': { body: {} }, 'silo-chat': LINED({ title: 'Email tracker 2' }) } });
      await p.getByRole('button', { name: 'Workflows', exact: true }).click(); await p.getByRole('button', { name: 'Boards', exact: true }).click();
      await p.getByRole('button', { name: 'Email tracker', exact: true }).waitFor();
      await p.evaluate(([r, d]) => { window.__FIXTURE_TABLES__.silo_builds = []; window.__FIXTURE_RPC__.silo_builds_shared = () => ({ __delay: d, rows: r }); }, [rows, ms]);
      await p.getByRole('button', { name: 'Email tracker', exact: true }).click();
      // The list gives its button the focus back as it closes, twice: by the
      // dialog and then by its close event.
      await until(p, () => !document.querySelector('dialog[open]') && /Workflows/.test(document.activeElement.textContent + document.activeElement.getAttribute('aria-label')));
      await p.waitForTimeout(200);
      return p;
    };
    const HAVE = 'Have SILO fill Action Item from each email, and start Status as New.';
    R.test('typed while a saved tracker is still opening: it waits, goes to that tracker, and is sent once', async () => {});
    tk = await openSlow([TRACK()]);
    await askIt(tk, HAVE); await askIt(tk, HAVE);
    R.eq((await edges(tk, 'silo-chat')).length, 0, 'nothing is sent before the tracker is there');
    await until(tk, () => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'silo-chat'));
    R.eq((await edges(tk, 'silo-chat')).map((b) => JSON.stringify(b).includes('"id":"b-5"')), [true]);
    await tk.close();

    R.test('a row typed in after the offer was made is not one you have not typed in', async () => {});
    const offered = TRACK({ schedule: { cadence: 'daily', at: '07:00', mode: 'append' } }); offered.rows[0].Status = ''; offered.rows[0].Due = '';
    tk = await openTrack(offered, { body: {} }, LINED({ spec: { kind: 'tracker', sources: [DANA], blocks: TRACK().spec.blocks }, rows: [] }));
    await askIt(tk, 'change this tracker to read from dana');
    await tk.waitForSelector('[data-change-drop="1"]');
    const bare = offered.rows[0]._key;
    await tk.fill(`tr[data-row="${bare}"] [aria-label="Action Item"]`, 'call them back');
    await tk.click('[data-change-drop="1"]');
    R.eq([await tk.locator('[data-build-grid] tbody tr').count(), await tk.inputValue(`tr[data-row="${bare}"] [aria-label="Action Item"]`), await text(tk, '[data-change-unmatched]'), await tk.locator('[data-change-drop="1"]').count()],
      [3, 'call them back', '3 rows not in what it reads now, 3 with your typing', 0]);
    await tk.click('[data-change-drop="3"]');
    R.eq(await tk.locator('[data-build-grid] tbody tr[data-row]').count(), 0, 'all of them, once it says so');
    await tk.close();

    R.test('"write…" with a tracker open asks which is meant', async () => {});
    tk = await openTrack(TRACK(), { body: {} }, LINED({}));
    await askIt(tk, "Write a status update for Monday's meeting");
    await tk.waitForTimeout(400);
    R.eq((await edges(tk, 'silo-chat')).filter((b) => b.canvas_build_context).length, 0, 'it is not sent as a change');
    await tk.close();

    R.test('a change typed for one tracker comes back when another is opened first', async () => {});
    tk = await openSlow([TRACK()]);
    await askIt(tk, HAVE);
    await tk.evaluate((b) => { window.__FIXTURE_TABLES__.silo_builds = [b]; window.__FIXTURE_RPC__.silo_builds_shared = () => []; }, { ...TRACK(), id: 'b-6', title: 'Other tracker' });
    await tk.getByRole('button', { name: 'Workflows', exact: true }).click(); await tk.getByRole('button', { name: 'Boards', exact: true }).click();
    await tk.getByRole('button', { name: 'Other tracker', exact: true }).click();
    await until(tk, () => !!document.querySelector('[data-silo-build="b-6"]'));
    await tk.waitForTimeout(3200);
    R.eq([(await edges(tk, 'silo-chat')).length, await tk.inputValue('.tc-cmd input')], [0, HAVE]);
    await tk.close();

    R.test('two changes typed while it opens both go, as one; where it does not open both come back', async () => {});
    const BOTH = HAVE + ' add a due date column';
    tk = await openSlow([TRACK()]);
    await askIt(tk, HAVE); await askIt(tk, 'add a due date column');
    await until(tk, () => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'silo-chat'));
    R.eq((await edges(tk, 'silo-chat')).map((b) => [JSON.stringify(b).includes('"id":"b-5"'), JSON.stringify(b).includes(BOTH)]), [[true, true]]);
    await tk.close();
    tk = await openSlow([]);
    await askIt(tk, HAVE); await askIt(tk, 'add a due date column');
    await until(tk, () => /not sent/.test(document.getElementById('status').textContent));
    R.eq([(await edges(tk, 'silo-chat')).length, await tk.inputValue('.tc-cmd input')], [0, BOTH]);
    await tk.close();

    R.test('a tracker that does not open gives the words back unsent', async () => {});
    tk = await openSlow([]);
    await askIt(tk, HAVE);
    await until(tk, () => /not sent/.test(document.getElementById('status').textContent));
    R.eq([(await edges(tk, 'silo-chat')).length, await tk.inputValue('.tc-cmd input')], [0, HAVE]);
    await tk.close();

    R.test('"Have SILO fill…" under an open tracker is a change to it, not a new one', async () => {});
    tk = await openTrack(TRACK(), { body: {} }, LINED({}));
    await askIt(tk, HAVE);
    await until(tk, () => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'silo-chat'));
    R.eq((await edges(tk, 'silo-chat')).map((b) => JSON.stringify(b).includes('"id":"b-5"')), [true]);
    await tk.close();

    R.test('only a line that could not be done: its reason is said, the words stay, nothing is there to save', async () => {});
    tk = await openTrack(TRACK(), { body: {} }, LINED({ edited: { runs: 'every minute' }, undone: [{ line: 'runs', why: 'once a day is the most often' }] }));
    await tk.click('[data-build-instructions]'); await tk.fill('[data-build-line="runs"]', 'every minute'); await tk.click('[data-lines-preview]');
    await until(tk, () => /Runs is not done as you wrote it: once a day is the most often\./.test((document.querySelector('[data-ask="done"]') || {}).innerText || ''));
    R.eq([await line(tk, 'runs'), await tk.locator('[data-build-discard-change]').count(), /Nothing changed/.test(await tk.locator('[data-ask="done"]').innerText())], ['every minute', 0, false]);
    await tk.close();

    R.test('a new read that finds nothing still says which rows it left behind; no read, or one that could not be read, says nothing of them', async () => {});
    for (const [rows, want, rows_read = true] of [[[], '3 rows not in what it reads now, 2 with your typing'], [undefined, null], [[], null, false]]) {
      const was = TRACK({ schedule: { cadence: 'daily', at: '07:00', mode: 'append' } }); was.rows[0].Status = ''; was.rows[0].Due = '';
      tk = await openTrack(was, { body: {} }, LINED({ spec: { kind: 'tracker', sources: [DANA], blocks: TRACK().spec.blocks }, rows, rows_read }));
      await askIt(tk, 'change this tracker to read from dana');
      await until(tk, () => !!document.querySelector('[data-build-discard-change]'));
      R.eq(await tk.locator('[data-change-unmatched]').count() ? await text(tk, '[data-change-unmatched]') : null, want);
      R.eq(await tk.locator('[data-build-grid] tbody tr').count(), 3);
      await tk.close();
    }

    R.test('a change that does not come back leaves the words as written', async () => {});
    tk = await openTrack(TRACK(), { body: {} }, { body: { answer: 'I could not do that.', queries_run: [] } });
    await tk.click('[data-build-instructions]');
    await tk.fill('[data-build-line="order"]', 'whoever shouts loudest');
    await tk.click('[data-lines-preview]');
    await until(tk, () => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'silo-chat') && (document.querySelector('[data-build-line="order"]') || {}).value === 'whoever shouts loudest' && !document.querySelector('[data-lines-preview]:disabled'));
    R.eq((await writes(tk, 'silo_builds', 'update')).length, 0);
    await tk.close();

    R.test('somebody else\'s shared build: its instructions are read, not written', async () => {});
    tk = await openTrack(TRACK({ created_by: OTHER, shared: true }), { body: {} });
    await tk.click('[data-build-instructions]');
    R.eq([await tk.$$eval('[data-build-line]', (all) => all.every((t) => t.readOnly)), await tk.locator('[data-lines-preview]').count()], [true, 0]);
    await tk.close();

    // ── Replies about each row ──────────────────────────────────────────
    const LATESQL = 'select po_name, sent_to, sent_at from late_pos';
    const LATE = (over = {}) => ({ id: 'bbbbbbbb-0000-4000-8000-000000000077', company_entity_id: CO.id, created_by: USER, title: 'Late orders', version: 1, shared: false, schedule: { cadence: 'weekdays', at: '07:00', mode: 'refresh' },
      spec: { kind: 'tracker', sources: [{ id: 'R1', kind: 'sql', sql: LATESQL }], blocks: [{ type: 'grid', title: 'Late orders', source: 'R1', key: 'po_name',
        columns: [{ name: 'PO', type: 'text', field: 'po_name' }, { name: 'Sent to', type: 'text', field: 'sent_to' }, { name: 'Sent', type: 'date', field: 'sent_at' }, { name: 'Vendor said', type: 'text' }, { name: 'New date', type: 'date' }],
        replies: { connection: 'Gmail', to: 'Sent to', name: 'PO', since: 'Sent', words: 'Vendor said', date: 'New date' } }] },
      rows: [{ _key: 'PO-7', PO: 'PO-7', 'Sent to': 'mia@harbor.example', Sent: '2026-12-20T10:00:00Z', 'Vendor said': '', 'New date': '' }], ...over });
    const ANSWERED = { body: { ok: true, structured: { threads: [{ messages: [{ subject: 'Re: PO-7', snippet: 'PO-7 arrives Jan 19', sender: 'mia@harbor.example', date: '2026-12-22T10:00:00Z' }] }] } } };
    const openLate = async (build, edge, pos = [{ po_name: 'PO-7', sent_to: 'mia@harbor.example', sent_at: '2026-12-20T10:00:00Z' }]) => {
      const p = await suite.open('/v2/today.html?canvas=beacon', { ...BASE(), silo_builds: [build], late_pos: pos }, { cachedCompany: CO, ready: READY, edge: { 'silo-action-run': edge },
        rpc: { ...RPC, chat_run_readonly_query: (a) => String((a && a.query) || '').includes('late_pos') ? window.__FIXTURE_TABLES__.late_pos : [],
          silo_builds_shared: () => window.__FIXTURE_TABLES__.silo_builds.filter((b) => b.shared) } });
      await keeps(p);
      await p.getByRole('button', { name: 'Workflows', exact: true }).click(); await p.getByRole('button', { name: 'Boards', exact: true }).click();
      await p.getByRole('button', { name: build.title, exact: true }).first().click();
      await until(p, () => !!document.querySelector('[data-build-grid] tbody tr') && !!document.querySelector('[data-build-run]:not(:disabled)'));
      return p;
    };

    R.test('Refresh looks for each order\'s answer in the mailbox, puts it on its row, and says what came', async () => {});
    tk = await openLate(LATE(), ANSWERED);
    R.eq((await edges(tk, 'silo-action-run')).length, 0, 'opening it searches nothing');
    R.ok('the mailbox is one of the places it reads', /Gmail/.test(await text(tk, '.sb-pills')));
    await tk.click('[data-build-run]');
    await until(tk, () => (document.querySelector('[data-row="PO-7"] [aria-label="Vendor said"]') || {}).value === 'PO-7 arrives Jan 19');
    const [search] = await edges(tk, 'silo-action-run');
    R.eq([search.connection, search.tool, /^from:\(mia@harbor\.example\) "PO-7" after:\d+$/.test(search.arguments.query)], ['Gmail', 'search_threads', true]);
    R.ok('it says one changed', /1 changed/.test(await text(tk, '[data-build-checked]')));
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version > 1);
    R.eq([(await stored(tk)).rows[0]['New date'], (await stored(tk)).spec.blocks[0].replies.words], ['2027-01-19', 'Vendor said']);
    await tk.close();

    R.test('a long reply is read in full where it stands, and its email opens from the row', async () => {});
    const SAID = 'Got it. PO-7 was held at the port and is cleared now, so PO-7 will arrive January 19, 2027', MAILED = 'https://mail.google.com/mail/#all/m7';
    const linked = LATE(); linked.spec.blocks[0].columns.push({ name: 'Reply email', type: 'link' }); linked.spec.blocks[0].replies.link = 'Reply email'; linked.rows[0]['Reply email'] = '';
    tk = await openLate(linked, { body: { ok: true, structured: { threads: [{ messages: [{ subject: 'Re: PO-7', snippet: SAID + ' Mia Stone mia@harbor.example 555 010 9499 (cell)', sender: 'mia@harbor.example', addressDisplayNames: [{ displayName: 'Mia Stone', emailAddress: 'mia@harbor.example' }], date: '2026-12-22T10:00:00Z', viewUrl: MAILED }] }] } } });
    R.eq(await tk.locator('[data-row="PO-7"] input[aria-label="Reply email"]').count(), 1, 'a blank one is still the person\'s to fill');
    await tk.click('[data-build-run]');
    await until(tk, () => /Got it/.test((document.querySelector('[data-row="PO-7"] [aria-label="Vendor said"]') || {}).value || ''));
    R.eq(await tk.locator('[data-row="PO-7"] [aria-label="Vendor said"]').evaluate((n) => [n.value, n.scrollHeight <= n.clientHeight + 1 && n.scrollWidth <= n.clientWidth + 1]), [SAID, true]);
    R.eq(await tk.locator('[data-row="PO-7"] a.sb-link').evaluateAll((all) => all.map((a) => [a.href, a.target, a.textContent])), [[MAILED, '_blank', 'mail.google.com']]);
    // The wrong message: its link is taken out, or another put in, and stays so.
    for (const mine of ['https://mail.google.com/mail/#all/other', '']) {
      const at = (await stored(tk)).version;
      if (await tk.locator('[data-link-change]').count()) await tk.click('[data-link-change]');
      const field = tk.locator('[data-row="PO-7"] input[aria-label="Reply email"]');
      await field.fill(mine); await field.blur();
      await until(tk, (v) => window.__FIXTURE_TABLES__.silo_builds[0].version > v, at);
      await tk.click('[data-build-run]');
      await until(tk, () => /nothing new/.test((document.querySelector('[data-build-checked]') || {}).textContent || ''));
      await tk.waitForTimeout(1200);
      const kept = (await stored(tk)).rows[0];
      R.eq([kept['Reply email'], await field.inputValue(), kept['Vendor said']], [mine, mine, SAID]);
      await tk.getByRole('button', { name: 'Workflows', exact: true }).click(); await tk.getByRole('button', { name: 'Boards', exact: true }).click();
      // The copy already open stays on screen while it is read again: that one is not the reopened one.
      await tk.evaluate(() => document.querySelector('[data-silo-build]').setAttribute('data-was-open', ''));
      await tk.getByRole('button', { name: 'Late orders', exact: true }).first().click();
      await until(tk, () => !document.querySelector('[data-was-open]') && !!document.querySelector('[data-build-grid] tbody tr') && !!document.querySelector('[data-build-run]:not(:disabled)'));
      if (process.env.SHOT) await tk.screenshot({ path: process.env.SHOT });
      R.eq(await field.inputValue(), mine);
    }
    await tk.close();

    R.test('typing in the build on screen while it is opened again: what was typed is what comes up', async () => {});
    for (const when of ['typing', 'saved', 'refused']) {
      const fails = when === 'refused';
      tk = await openLate(LATE({ spec: { ...LATE().spec, blocks: [{ ...LATE().spec.blocks[0], columns: [...LATE().spec.blocks[0].columns, { name: 'Note', type: 'text' }] }] } }), ANSWERED);
      await tk.getByRole('button', { name: 'Workflows', exact: true }).click(); await tk.getByRole('button', { name: 'Boards', exact: true }).click();
      await tk.getByRole('button', { name: 'Late orders', exact: true }).first().waitFor();
      await tk.evaluate(() => document.querySelector('[data-silo-build]').setAttribute('data-was-open', ''));
      await holdOpening(tk);
      if (fails) await offline(tk);
      await tk.getByRole('button', { name: 'Late orders', exact: true }).first().click();
      const note = tk.locator('[data-row="PO-7"] [aria-label="Note"]');
      await until(tk, () => !!window.__LET__);
      await note.fill('call Mia');
      // Saved by itself before the older read lands.
      if (when === 'saved') { await note.blur(); await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version === 2); await tk.waitForTimeout(200); }
      await tk.evaluate(() => window.__LET__());
      if (!fails) await until(tk, () => !document.querySelector('[data-was-open]') && !!document.querySelector('[data-build-run]:not(:disabled)'));
      else await tk.waitForTimeout(1500);
      R.eq([await note.inputValue(), (await stored(tk)).rows[0].Note || ''], ['call Mia', fails ? '' : 'call Mia'], when);
      await tk.close();
    }

    R.test('an order sent again loses the answer to the earlier email as soon as it is read, for whoever opens it', async () => {});
    const HAD = { 'Vendor said': 'PO-7 arrives Jan 2', 'New date': '2027-01-02' };
    for (const by of [USER, OTHER]) {
      tk = await openLate(LATE({ created_by: by, shared: by === OTHER, rows: [{ _key: 'PO-7', PO: 'PO-7', 'Sent to': 'mia@harbor.example', Sent: '2026-12-10T10:00:00Z', ...HAD, _ai: HAD,
        _look: { of: JSON.stringify(['Gmail', ['mia@harbor.example'], 'PO-7', Date.parse('2026-12-10T10:00:00Z')]), at: 1 } }] }), ANSWERED);
      await until(tk, () => /Dec 20|2026-12-20/.test((document.querySelector('[data-row="PO-7"]') || {}).innerText || ''));
      const shown = await tk.evaluate(() => { const r = document.querySelector('[data-row="PO-7"]'); return r.innerText + [...r.querySelectorAll('input,textarea')].map((x) => x.value).join(' '); });
      R.eq([/Jan 2|2027-01-02/.test(shown), (await edges(tk, 'silo-action-run')).length], [false, 0]);
      await tk.close();
    }

    R.test('a second look that finds the same is nothing new, and saves nothing', async () => {});
    tk = await openLate(LATE(), ANSWERED);
    await tk.click('[data-build-run]');
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version > 1);
    const once = (await stored(tk)).version;
    await tk.click('[data-build-run]');
    await until(tk, () => /nothing new/.test((document.querySelector('[data-build-checked]') || {}).textContent || ''));
    await tk.waitForTimeout(1500);
    R.eq([(await stored(tk)).version, (await edges(tk, 'silo-action-run')).length], [once, 2]);
    await tk.close();

    R.test('another tab saves while a long list is searched: the turns taken are kept, and a cleared answer stays cleared', async () => {});
    const MANY = Array.from({ length: 45 }, (_, i) => ({ po_name: 'PO-' + (100 + i), sent_to: 'mia@harbor.example', sent_at: new Date(Date.UTC(2026, 10, 1 + i)).toISOString() }));
    const LONG = LATE({ rows: MANY.map((r) => ({ _key: r.po_name, PO: r.po_name, 'Sent to': r.sent_to, Sent: r.sent_at, 'Vendor said': '', 'New date': '' })) });
    { const r = LONG.rows[0]; r['Vendor said'] = 'on its way'; r._ai = { 'Vendor said': 'on its way' }; r._look = { of: JSON.stringify(['Gmail', ['mia@harbor.example'], r.PO, Date.parse(r.Sent)]), at: 1 }; }
    tk = await openLate(LONG, { body: { ok: true, structured: {} } }, MANY);
    await tk.fill('[data-row="PO-100"] [aria-label="Vendor said"]', '');
    await tk.evaluate(() => { const b = window.__FIXTURE_TABLES__.silo_builds[0]; window.__FIXTURE_TABLES__.silo_builds[0] = { ...b, version: 4, rows: b.rows.map((r) => r._key === 'PO-120' ? { ...r, 'Vendor said': 'typed there' } : r) }; });
    await tk.click('[data-build-run]');
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version > 4 && window.__FIXTURE_TABLES__.silo_builds[0].rows.filter((r) => r._look).length >= 40);
    { const rows = (await stored(tk)).rows, at = (k) => rows.find((r) => r._key === k);
      R.eq([at('PO-100')['Vendor said'], at('PO-120')['Vendor said']], ['', 'typed there']); }
    const searched = (await edges(tk, 'silo-action-run')).length;
    await tk.click('[data-build-run]');
    await until(tk, () => !document.querySelector('[data-build-run]:disabled') && window.__FIXTURE_TABLES__.silo_builds[0].rows.every((r) => r._look));
    { const po = (b) => /"(PO-\d+)"/.exec(b.arguments.query)[1], all = (await edges(tk, 'silo-action-run')).map(po), had = new Set(all.slice(0, searched));
      R.eq([searched, all.slice(searched, searched + 5).filter((k) => !had.has(k)).length], [40, 5]); }
    await tk.close();

    R.test('a reply column goes on being filled under its new name', async () => {});
    tk = await openLate(LATE(), ANSWERED);
    await tk.click('th[data-col="Vendor said"] [data-col-edit]');
    await tk.fill('[data-col-menu] [aria-label="Column name"]', 'They said'); await tk.click('[data-col-apply]');
    await tk.click('[data-build-run]');
    await until(tk, () => (document.querySelector('[data-row="PO-7"] [aria-label="They said"]') || {}).value === 'PO-7 arrives Jan 19');
    await tk.close();

    R.test('a mailbox that cannot be searched is said, and the rows stay', async () => {});
    tk = await openLate(LATE(), { body: { ok: false, error: 'Gmail needs a new sign-in' } });
    await tk.click('[data-build-run]');
    await until(tk, () => /could not be searched/.test((document.querySelector('[data-build-checked]') || {}).textContent || ''));
    R.eq(await tk.locator('[data-row="PO-7"]').count(), 1);
    await tk.close();

    R.test('someone else\'s shared build never has the reader\'s own mailbox searched into it', async () => {});
    tk = await openLate(LATE({ created_by: OTHER, shared: true }), ANSWERED);
    await tk.click('[data-build-run]');
    await until(tk, () => !!document.querySelector('[data-build-checked]'));
    R.eq((await edges(tk, 'silo-action-run')).length, 0);
    await tk.close();

    const RUNS = { cadence: 'daily', at: '07:00', mode: 'refresh' };
    const stoppedElsewhere = (p) => p.evaluate(() => { Object.assign(window.__FIXTURE_TABLES__.silo_builds[0], { schedule: null, next_run_at: null }); });
    for (const [name, change] of [['typed in', async (p) => { await p.fill('tr[data-row="b"] [aria-label="Action Item"]', 'typed after'); await p.dispatchEvent('tr[data-row="b"] [aria-label="Action Item"]', 'change'); }],
      ['changed and saved', async (p) => { await p.click('th[data-col="Status"] [data-col-edit]'); await p.fill('[data-col-menu] [aria-label="Column name"]', 'Where it is'); await p.click('[data-col-apply]'); await p.click('[data-build-save]'); }]]) {
      R.test('stopped in another tab, a copy opened before and ' + name + ' does not start it again', async () => {});
      tk = await openTrack(TRACK({ schedule: RUNS, next_run_at: '2027-01-01T15:00:00Z' }), { body: {} });
      R.ok('it runs', /Every day/.test(await text(tk, '[data-build-schedule-label]')));
      await stoppedElsewhere(tk); await change(tk);
      await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version === 4);
      R.eq((({ schedule, next_run_at }) => ({ schedule, next_run_at }))(await stored(tk)), { schedule: null, next_run_at: null }, 'still stopped');
      await until(tk, () => !document.querySelector('[data-build-schedule-label]'));
      R.ok('and the copy says so', true);
      await tk.close();
    }
    R.test('its clock turned off here is saved', async () => {});
    tk = await openTrack(TRACK({ schedule: RUNS }), { body: {} });
    await more(tk, '[data-build-schedule]').catch(() => tk.click('[data-build-schedule]')); await tk.click('[data-schedule-off]'); await tk.click('[data-build-save]');
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version === 4);
    R.eq((await stored(tk)).schedule, null);
    await tk.close();

    R.test('bound to one mailbox: every page is read from that one, up to what it allows, and the rest is said', async () => {});
    const BOX = 'c1c1c1c1-0000-4000-8000-000000000001', bound = TRACK(); bound.spec = { ...bound.spec, sources: [{ ...GMAIL, connection_id: BOX, pages: 2 }] };
    const page1 = (id, next) => ({ body: { ok: true, structured: { threads: [{ id, subject: id }], nextPageToken: next } } });
    tk = await openTrack(bound, [page1('x1', 'p2'), page1('x2', 'p3'), { body: { ok: true, patches: {} } }]);
    await tk.click('[data-build-run]');
    await until(tk, () => /More than 2 matched, not all were read/.test((document.querySelector('[data-build-checked]') || {}).textContent || ''));
    const asked = (await edges(tk, 'silo-action-run')).filter((c) => c.tool === GMAIL.tool);
    R.eq(asked.map((c) => [c.connection_id, c.arguments.pageToken || '']), [[BOX, ''], [BOX, 'p2']]);
    R.ok('both pages came in', (await order(tk)).includes('x1') && (await order(tk)).includes('x2'));
    const carried = await tk.evaluate((b) => { const clone = (x) => JSON.parse(JSON.stringify(x)), B = window.SiloBuilds, was = B.normalise(b), said = B.contextOf(was, 'revise');
      // As silo-chat hands it back: which mailbox, and nothing of pages.
      const kept = clone(said.spec); delete kept.sources[0].pages;
      const back = B.applyRevision(was, B.normalise({ title: was.title, spec: kept, revision: 'revise' }), 'revise');
      const other = clone(said.spec); delete other.sources[0].connection_id;
      const byName = B.applyRevision(was, B.normalise({ title: was.title, spec: other, revision: 'revise' }), 'revise');
      return [said.spec.sources[0].connection_id, back.spec.sources[0].pages, byName.spec.sources[0].connection_id]; }, bound);
    R.eq(carried, [BOX, 2, undefined], 'a change is told which, reads as far, and rows read by a name are never called that mailbox\'s');
    await tk.close();

    R.test('leaving right after typing still saves it, and the list opens it as typed', async () => {});
    tk = await openTrack(TRACK(), { body: {} });
    await tk.fill('tr[data-row="b"] [aria-label="Action Item"]', 'last word'); await tk.dispatchEvent('tr[data-row="b"] [aria-label="Action Item"]', 'change');
    await tk.locator('.tc-back:visible').first().click();
    await until(tk, () => window.__FIXTURE_TABLES__.silo_builds[0].version === 4);
    R.eq((await stored(tk)).rows[1]['Action Item'], 'last word');
    R.ok('with no warning', !/is not saved/.test(await text(tk, '#status')));
    await tk.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
