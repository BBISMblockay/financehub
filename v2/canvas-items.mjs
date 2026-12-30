/* What found you and what is with whom, on SILO's canvas
 * (/v2/today.html?canvas=beacon). Plan and mockup:
 * https://claude.ai/artifact/UiKX8RD1pWYF2fENMD7WZM
 *
 *   tracker_notices   a scheduled tracker's finding, the same row the bell
 *                     shows, opened on the rows it is about and read once
 *   handoffs          a task that carries its record: who, what, due. Sent,
 *                     done, given on and taken back are one task
 *
 * Both are off unless entities.meta says 'on'. Nothing here decides who may
 * open or do anything: the database does (20261229190000), and its words are
 * what is shown.
 */
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
const btn = (label, cls, fn) => { const b = el('button', 'bcn-btn' + (cls ? ' ' + cls : ''), label); b.type = 'button'; b.addEventListener('click', fn); return b; };
const day = (d) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
const first = (name) => String(name || '').trim().split(/\s+/)[0] || 'them';
const SHOWN = 3;

/** The rule a tracker's notice runs under: silo_build_notice_rule, in the page. */
export function noticeRule(spec, notify) {
  if (notify && (notify.when === 'any' || notify.when === 'never')) return { when: notify.when };
  const g = ((spec && spec.blocks) || []).find((b) => b && b.type === 'grid' && b.source), cols = (g && g.columns) || [];
  const c = cols.find((x) => notify && x.name === notify.column) || cols.find((x) => x.fill || (g.replies && x.name === g.replies.words));
  return c ? { when: 'value', column: c.name } : { when: 'any' };
}

/** How a schedule stands: { word, bad, line, why } from what its last run kept. */
export function runWords(b, trouble, now = new Date()) {
  const when = (v) => { const d = new Date(v), t = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const days = Math.round((new Date(d).setHours(12, 0, 0, 0) - new Date(now).setHours(12, 0, 0, 0)) / 864e5);
    return (days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })) + ', ' + t; };
  const rows = (n) => (Number(n) > 0 ? n + (Number(n) === 1 ? ' row added' : ' rows added') : 'nothing new');
  const next = b.next_run_at && new Date(b.next_run_at) > now ? 'next ' + when(b.next_run_at) : '';
  const bits = (...x) => x.filter(Boolean).join(' · ');
  if (trouble) return { word: 'Stuck', bad: true, line: bits(trouble.missed ? 'Did not run ' + when(trouble.missed) : 'Did not finish ' + when(b.last_run_at), next),
    why: [trouble.missed ? 'It did not start.' : b.last_run_note || 'No reason was kept.', b.last_ok_at ? 'Last good run: ' + when(b.last_ok_at) + ', ' + rows(b.last_ok_added) + '.' : ''].filter(Boolean).join(' ') };
  if (!b.last_run_at) return { word: '', bad: false, line: bits('Has not run yet', next), why: '' };
  if (b.last_run_outcome === 'partial') return { word: '', bad: false, line: bits('Read in part ' + when(b.last_run_at), rows(b.last_run_added), next), why: b.last_run_note || '' };
  if (b.last_run_outcome === 'skipped') return { word: '', bad: false, line: bits('Skipped ' + when(b.last_run_at), next), why: b.last_run_note || '' };
  // A run that failed before the person read it by hand is not how it stands.
  if (b.last_run_outcome === 'failed') return { word: '', bad: false, line: bits('Read by you since it stopped', next), why: '' };
  return { word: 'Completed', bad: false, line: bits('Ran ' + when(b.last_run_at), rows(b.last_run_added), next), why: '' };
}

/** This workspace's switches, as they are now. */
export function switches(meta) { return { notices: !!meta && meta.tracker_notices === 'on', handoffs: !!meta && meta.handoffs === 'on' }; }

/** o = { db, companyId, userId, on, say(words, tone), changed(), openBuild(id), openItems(), record(host, rec) -> bool, team() } */
export function create(o) {
  let tell = [], list = [], unread = false, turn = 0, picked = null, giving = false, busy = false;
  const fresh = new Map(), rules = new Map(), lines = new Map();
  const home = el('section', 'bcn-card tc-onyou ci-home'); home.setAttribute('data-canvas-items', '');
  const page = el('div', 'ci-page'); page.setAttribute('data-my-items', '');
  const side = el('aside', 'bcn-card ci-side'); let sideOf = '';
  const ask = async (q) => { const r = await q; if (r.error) throw Error(r.error.message || 'That was not saved.'); return r.data; };
  const fail = (e) => o.say(String((e && e.message) || e), 'neg', 6000);

  async function load() {
    const mine = ++turn;
    const [n, l] = await Promise.all([
      o.on.notices ? o.db.from('silo_notifications_v').select('id,kind,title,detail,url,source_id,created_at,is_read').eq('is_mine', true).eq('is_read', false)
        .in('kind', ['tracker.found', 'tracker.stuck']).order('created_at', { ascending: false }).limit(20) : { data: [] },
      o.on.handoffs ? o.db.rpc('silo_my_items', {}) : { data: [] }]);
    if (mine !== turn) return;
    // Unread is not "nothing": what was there stays, and it says so.
    unread = !!(n.error || l.error);
    if (!n.error) tell = n.data || [];
    if (!l.error) list = Array.isArray(l.data) ? l.data : [];
    if (picked && !list.some((x) => x.id === picked)) { if (!l.error) { picked = null; giving = false; } }
    draw(); o.changed();
  }
  async function read(ids) {
    if (!ids.length) return;
    tell = tell.filter((t) => !ids.includes(t.id)); draw();
    const r = await o.db.rpc('silo_notifications_mark_read', { p_ids: ids });
    if (r.error) o.say('That notice could not be marked read.', 'warn', 4000);
    window.dispatchEvent(new Event('silo-notices-changed'));
  }
  /** A notice opened: its rows are marked on the tracker, and it is read. */
  async function opened(notice, build) {
    if (!o.on.notices) return;
    const r = await o.db.from('silo_build_told').select('row_key').eq('build_id', build).eq('notification_id', notice).limit(500);
    if (!r.error) { fresh.set(build, new Set((r.data || []).map((x) => String(x.row_key)))); o.changed(build); }
    await read([notice]);
  }

  const mineOf = () => list.filter((x) => x.side === 'mine'), sentOf = () => list.filter((x) => x.side === 'sent');
  const stateOf = (x) => (x.state === 'done' ? (x.side === 'mine' ? 'Done' : 'Done by ' + first(x.who)) : x.state === 'back' ? 'Taken back' : x.side === 'mine' ? 'Needs you' : 'With ' + first(x.who));
  const under = (x) => [x.label, (x.side === 'mine' ? 'from ' : 'to ') + x.who, x.due && 'due ' + day(x.due)].filter(Boolean).join(' · ');
  function line(title, note, pill, tone, ...acts) {
    const li = el('li'), words = el('div', 'tc-onyou-words'), box = el('div', 'tc-onyou-acts');
    words.append(el('b', '', title)); if (note) words.append(el('span', '', note));
    if (pill) box.append(el('span', 'bcn-pill' + (tone ? ' bcn-pill--' + tone : ''), pill));
    box.append(...acts); li.append(words, box); return li;
  }
  const itemLine = (x, open) => { const li = line(x.what, under(x), stateOf(x), x.side === 'mine' && x.state === 'open' ? 'accent' : '', btn('Open', 'bcn-btn--ghost', open));
    li.dataset.item = x.id; if (x.id === picked) li.classList.add('is-open'); return li; };

  function draw() { drawHome(); if (page.isConnected || page.childElementCount) drawPage(); }
  function drawHome() {
    const waits = mineOf().filter((x) => x.state === 'open'), out = sentOf();
    const held = home.contains(document.activeElement) && document.activeElement.closest('li')?.dataset.item;
    home.replaceChildren();
    home.hidden = !tell.length && !waits.length && !out.length && !unread;
    if (home.hidden) return;
    const h = el('h2', 'tc-onyou-title', 'My items'), n = tell.length + waits.length;
    if (n) h.append(el('span', 'bcn-num', String(n)));
    const ul = el('ul', 'tc-onyou-list');
    for (const t of tell.slice(0, SHOWN)) {
      const li = line(t.title, t.detail, '', '', btn('Open', 'bcn-btn--primary', () => { o.openBuild(t.source_id); void opened(t.id, t.source_id); }));
      li.dataset.item = t.id; li.dataset.notice = t.kind; ul.append(li);
    }
    for (const x of waits.slice(0, SHOWN)) ul.append(itemLine(x, () => show(x.id)));
    home.append(h, ul);
    if (unread) home.append(el('p', 'tc-onyou-unread', 'Some of your items could not be read.'));
    if (o.on.handoffs && (waits.length || out.length)) { const b = btn('For me ' + waits.length + ' · Sent by me ' + out.length, 'bcn-btn--ghost tc-onyou-more', () => show(null)); b.setAttribute('data-items-open', ''); home.append(b); }
    if (held) home.querySelector('[data-item="' + CSS.escape(held) + '"] button')?.focus({ preventScroll: true });
  }
  function drawPage() {
    const held = page.contains(document.activeElement) && !side.contains(document.activeElement) && document.activeElement.closest('li')?.dataset.item;
    const lists = el('div', 'ci-lists');
    const group = (title, name, rows, none) => {
      const s = el('section', 'bcn-card tc-onyou'), ul = el('ul', 'tc-onyou-list'); s.dataset.group = name;
      s.append(el('h2', 'tc-onyou-title', title));
      if (rows.length) { ul.append(...rows.map((x) => itemLine(x, () => show(x.id)))); s.append(ul); } else s.append(el('p', 'tc-muted', none));
      return s;
    };
    lists.append(group('For me', 'mine', mineOf(), 'Nothing is with you.'), group('Sent by me', 'sent', sentOf(), 'Nothing is out with anyone.'));
    if (unread) lists.prepend(el('p', 'tc-onyou-unread', 'Some of your items could not be read.'));
    const x = list.find((y) => y.id === picked);
    page.classList.toggle('is-open', !!x);
    // What is open beside the lists keeps its place while they are read again.
    if (page.firstElementChild && page.firstElementChild.classList.contains('ci-lists')) page.firstElementChild.replaceWith(lists); else page.prepend(lists);
    if (x) { if (side.parentNode !== page) page.append(side); drawSide(x); } else { side.remove(); sideOf = ''; }
    if (held) page.querySelector('[data-item="' + CSS.escape(held) + '"] button')?.focus({ preventScroll: true });
  }
  function drawSide(x) {
    const is = JSON.stringify([x, giving]); if (is === sideOf) return;
    sideOf = is; side.replaceChildren(); side.setAttribute('aria-label', x.what);
    const head = el('header', 'ci-side-head'), shut = btn('×', 'bcn-btn--ghost', () => { picked = null; giving = false; drawPage(); }); shut.setAttribute('aria-label', 'Close');
    head.append(el('h3', '', x.what), shut);
    const acts = el('div', 'tc-onyou-acts'), rec = el('div', 'ci-rec');
    side.append(head, el('p', 'tc-row-with', [(x.side === 'mine' ? 'From ' : 'To ') + x.who, x.due && 'due ' + day(x.due), stateOf(x)].filter(Boolean).join(' · ')), rec, acts);
    if (x.record_type && x.record_key) {
      rec.append(el('p', 'tc-muted', 'Opening ' + (x.label || 'the record') + '…'));
      void Promise.resolve(o.record(rec, { type: x.record_type, key: x.record_key, label: x.label })).catch(() => false).then((ok) => {
        if (!ok && sideOf === is) rec.replaceChildren(el('p', 'tc-row-moved', (x.label || 'The record') + ' cannot be opened by you just now.'));
      });
    }
    if (x.kind !== 'task') return;
    if (!x.record_type) { const a = el('a', 'bcn-btn', 'Open in Task Manager'); a.href = '/v2/tasks.html?task=' + encodeURIComponent(x.id); acts.append(a); }
    if (x.state === 'done') return;
    const had = x.side === 'mine' || x.state === 'back' ? o.userId : x.who_id;
    const press = (action, to, said) => async (ev) => {
      if (busy) return; busy = true; ev.currentTarget.disabled = true;
      try { await ask(o.db.rpc('silo_handoff_change', { p_id: x.id, p_action: action, p_rev: x.rev, p_to: to ? to() : null })); giving = false; o.say(said(), 'pos'); window.dispatchEvent(new Event('silo-notices-changed')); }
      catch (e) { fail(e); }
      finally { busy = false; sideOf = ''; await load(); }
    };
    if (giving) { void giveForm(x, had, acts, press); return; }
    if (x.side === 'mine') acts.append(btn('Mark done', 'bcn-btn--primary', press('done', null, () => 'Done. ' + first(x.who) + ' is told.')));
    else if (x.state === 'open') acts.append(btn('Take it back', '', press('back', null, () => 'Taken back from ' + first(x.who))));
    const give = btn(x.state === 'back' ? 'Give to a teammate' : 'Give to someone else', x.side === 'mine' ? '' : 'bcn-btn--ghost', () => { giving = true; drawSide(x); }); give.setAttribute('data-items-give', ''); acts.append(give);
  }
  async function giveForm(x, had, acts, press) {
    let people;
    try { people = (await o.team()).filter((p) => p.id !== had && p.id !== o.userId); } catch (e) { acts.append(el('p', 'tc-row-moved', String(e.message || e))); return; }
    const s = el('select', 'bcn-field'); s.setAttribute('aria-label', 'Who'); s.append(new Option('Choose a teammate', '')); people.forEach((p) => s.append(new Option(p.name, p.id)));
    const go = btn('Give it to them', 'bcn-btn--primary', press('give', () => s.value, () => 'With ' + s.selectedOptions[0].text)), no = el('p', 'tc-row-moved'); no.hidden = true; no.setAttribute('role', 'alert');
    go.disabled = true;
    watchWho(s, x.record_type && { type: x.record_type, key: x.record_key, name: x.label }, no, (ok) => { go.disabled = !ok; });
    acts.replaceChildren(s, go, btn('Cancel', 'bcn-btn--ghost', () => { giving = false; drawSide(x); }), no); s.focus();
  }
  /** Says at once when the person chosen cannot open the record. */
  function watchWho(select, rec, no, allow) {
    let asked = 0;
    const look = async () => {
      const mine = ++asked, to = select.value; no.hidden = true;
      if (!to) return allow(false);
      if (!rec || to === o.userId) return allow(true);
      allow(false);
      const r = await o.db.rpc('silo_handoff_can_open', { p_to: to, p_type: rec.type, p_key: rec.key });
      if (mine !== asked) return;
      const ok = !r.error && r.data === true;
      if (!ok) { no.textContent = r.error ? 'Who can open this could not be checked. Try again.' : select.selectedOptions[0].text + ' cannot open ' + (rec.name || 'this record') + '. Sending it does not give access.'; no.hidden = false; }
      allow(ok);
    };
    select.addEventListener('change', () => void look());
    return look();
  }

  /** Opens My items, on one of them when it is named. */
  function show(id) {
    picked = id || null; giving = false; sideOf = ''; o.openItems(); drawPage();
    if (id) page.querySelector('.ci-side')?.scrollIntoView({ block: 'nearest' });
  }
  /** From a notice: the item, and every notice about it is read. */
  async function arrive(id) {
    show(id); await load();
    if (!list.some((x) => x.id === id)) o.say('That item is not with you any more.', 'info', 5000); else { picked = id; drawPage(); }
    const r = await o.db.from('silo_notifications_v').select('id').eq('is_mine', true).eq('is_read', false).eq('source_id', id).limit(20);
    if (!r.error) await read((r.data || []).map((x) => x.id));
  }

  /* When this tracker tells its owner. One line, on a saved schedule. */
  function noticeLine(build) {
    if (!o.on.notices || !build.id || !build.schedule || !(build.spec.blocks || []).some((b) => b.type === 'grid' && b.source)) return null;
    const box = el('div', 'ci-when'); box.setAttribute('data-build-tell', '');
    const label = el('label', '', 'Tell me when'), s = el('select', 'bcn-field'); label.append(s); box.append(label, el('span', 'tc-muted', 'In the bell, once per run'));
    const cols = ((build.spec.blocks.find((b) => b.type === 'grid' && b.source) || {}).columns || []);
    cols.forEach((c) => s.append(new Option(c.name + ' has a value', 'value:' + c.name)));
    s.append(new Option('any row is new', 'any'), new Option('never', 'never'));
    const put = () => { const r = noticeRule(build.spec, rules.get(build.id)); s.value = r.when === 'value' ? 'value:' + r.column : r.when; };
    put(); s.disabled = !rules.has(build.id);
    if (!rules.has(build.id)) void o.db.from('silo_builds').select('notify').eq('id', build.id).maybeSingle().then((r) => {
      if (r.error || !r.data) { box.lastChild.textContent = 'This could not be read just now.'; return; }
      rules.set(build.id, r.data.notify || null); put(); s.disabled = false;
    });
    s.addEventListener('change', async () => {
      const to = s.value.startsWith('value:') ? { when: 'value', column: s.value.slice(6) } : { when: s.value };
      s.disabled = true;
      const r = await o.db.from('silo_builds').update({ notify: to }).eq('id', build.id).eq('created_by', o.userId).select('id');
      if (r.error || !(r.data || []).length) { put(); o.say('That was not saved. ' + ((r.error && r.error.message) || ''), 'neg', 6000); }
      else { rules.set(build.id, to); o.say(to.when === 'never' ? 'This tracker will not tell you' : 'Saved. The next run tells you', 'pos'); }
      s.disabled = false; s.focus({ preventScroll: true });
    });
    return box;
  }

  return { load, home, page, show, arrive, opened, read, noticeLine, watchWho,
    telling: (id) => tell.some((t) => t.source_id === id),
    freshRows: (id) => fresh.get(id) || null,
    leave() { picked = null; giving = false; sideOf = ''; } };
}

if (typeof window !== 'undefined') window.SiloItems = Object.freeze({ create, switches, noticeRule, runWords });
