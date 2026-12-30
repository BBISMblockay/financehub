// A tracker's filters, brief, buttons and payment checks, live: SILO is asked
// for the first three on ten invented emails, writes the brief from the rows,
// and every sentence is held against the rows it names. A task is made and led
// back to its build. A second tracker carries the money buttons, and with "no
// money actions" each is gone and refused. Nothing is paid, filed or approved.
import { must } from '../run.mjs';
import { visible as shown } from '../week-run.mjs';
import { library } from '../look.mjs';
import { emails, nothingRead } from './tracker-views.mjs';
import { build as placed } from './arrange.mjs';

export const who = 'brand';
export const makes = ['silo_builds', 'launch_tasks'];

const TITLE = 'WEEK Briefed watch', MONEY = 'WEEK Money buttons', TASK = 'WEEK Ask about invoice 2041';
export const ASK = 'Add filters for Kind and Due, a short brief of the open rows, and a button to create a task. No money actions in this build.';
export const REFUSED = ['approve_payment_request', 'file_invoice_as_payment_request', 'set_payment_request_state', 'call_connected_tool'];
const DONE = ['Done', 'Not an issue'];
export const build = (now = new Date()) => {
  const b = placed(now), grid = b.spec.blocks.find((x) => x.type === 'grid');
  grid.columns.push({ name: 'Bank changed', type: 'checkbox' }); grid.pay = { column: 'Kind', is: ['Bill'], changed: 'Bank changed' };
  return { ...b, title: TITLE, spec: { ...b.spec, blocks: [...b.spec.blocks.filter((x) => ['b2', 'b5'].includes(x.id)), grid] }, rows: b.rows.map((r) => ({ ...r, 'Bank changed': false })) };
};
export const moneyBuild = (now = new Date()) => { const b = build(now); return { ...b, title: MONEY, spec: { ...b.spec, blocks: [...[REFUSED, ['create_silo_task']].map((l, i) => ({ id: 'b' + (6 + i), type: 'actions', title: i ? 'Task' : 'Money', items: l.map((skill) => ({ skill, label: skill.replace(/_/g, ' ') })) })), ...b.spec.blocks] } }; };
export async function seed({ admin, company, userId }) {
  await must(admin.from('silo_builds').insert([build(), moneyBuild()].map((b) => ({ ...b, company_entity_id: company, created_by: userId, shared: false }))), 'seed the trackers');
}
/** The one record the page itself writes here: this person's own private task. */
export const may = (what, body, { users, company }) => what === 'insert launch_tasks' && body?.is_private === true && body.created_by === users[0] && body.assigned_to_user_id === users[0] && /^WEEK /.test(body.task_title || '')
  && !('id' in body) && !body.launch_id && body.company_entity_id === company;

/** What a sentence gets wrong: it names no row that is there, or an amount none of its rows holds. */
export function wrongIn(lines, rows) {
  const at = new Map(rows.map((r) => [String(r._key), r])), cents = (v) => Math.round(Number(String(v).replace(/[$,]/g, '')) * 100);
  return lines.flatMap((l) => {
    const mine = l.rows.map((k) => at.get(k)).filter(Boolean); if (!mine.length || mine.length !== l.rows.length) return ['stands on a row that is not there: ' + l.t];
    const held = mine.map((r) => r.Amount).filter((v) => v !== '' && v != null).map(cents), sum = [...new Set(held)].reduce((a, b) => a + b, 0), all = held.reduce((a, b) => a + b, 0);
    return (l.t.match(/\$[\d,]+(?:\.\d+)?/g) || []).filter((m) => ![...held, sum, all].some((v) => Math.abs(v - cents(m)) < (/\./.test(m) ? 1 : 100))).map((m) => `${m} is not in its rows: ${l.t}`);
  });
}

/** The same rows, whatever order their fields come back in. */
export const sameRows = (a, b) => { const t = (l) => JSON.stringify(l.map((r) => Object.keys(r).sort().map((k) => [k, r[k]])).sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1))); return t(a) === t(b); };

export async function play({ page, visit, admin, company, userId, view, check, shot, other, asks, receipt }) {
  const read = async (title) => { const l = await must(admin.from('silo_builds').select('id, title, version, spec, rows').eq('company_entity_id', company).eq('created_by', userId).eq('title', title), 'read the tracker'); return l[0]; };
  const block = (b, type) => b.spec.blocks.find((x) => x.type === type);
  const until = async (title, ok) => { let b = null; for (let i = 0; i < 25; i += 1) { b = await read(title); if (ok(b)) break; await page.waitForTimeout(1000); } return b; };
  const grid = () => page.waitForFunction(() => document.querySelectorAll('[data-silo-build] [data-build-grid] tbody tr[data-row]').length > 0, null, { timeout: 60_000 }).then(() => page.waitForTimeout(2000));
  const open = async (b) => { await visit(); await library(page); await shown(page, `[data-build-row="${b.id}"] .sb-open`).first().click(); await grid(); };
  const keys = () => page.$$eval('[data-build-grid] tbody tr[data-row]', (l) => l.map((t) => t.dataset.row).sort());
  const first = await read(TITLE), openRows = emails().filter((e) => !DONE.includes(e.status)).map((e) => e.k).sort();
  await open(first);

  if (view !== 'phone') {
    const box = shown(page, '[data-build-revise] input').first(); await box.fill(ASK); await box.press('Enter');
    const got = await page.waitForFunction(() => ['[data-build-filters]', '[data-build-brief]', '[data-build-actions]'].every((s) => document.querySelector(s)), null, { timeout: 240_000 }).then(() => true, () => false);
    check('SILO added the filters, the brief and the button', got); await shot('asked'); if (!got) return;
    await shown(page, '[data-build-save]').first().click();
    const b = await until(TITLE, (x) => x.version > first.version && !!block(x, 'brief'));
    check('money actions are off in it', b.spec.money === 'off', b.spec.money);
    check('it filters by Kind and Due', ['Kind', 'Due'].every((c) => block(b, 'filters').columns.includes(c)), block(b, 'filters'));
    check('the button makes a task', block(b, 'actions').items.some((a) => a.skill === 'create_silo_task'), block(b, 'actions').items);
    check('no row changed and the payment checks stay', sameRows(b.rows, first.rows) && JSON.stringify(block(b, 'grid').pay) === JSON.stringify(block(first, 'grid').pay), block(b, 'grid').pay);

    if (await page.locator('[data-brief-write]').count()) await page.locator('[data-brief-write]').first().click();
    const wrote = await page.waitForFunction(() => document.querySelectorAll('.sb-brief-line').length > 0, null, { timeout: 120_000 }).then(() => true, () => false);
    check('the brief is written', wrote); await shot('brief'); if (!wrote) return;
    const w = await until(TITLE, (x) => (block(x, 'brief').lines || []).length > 0), lines = block(w, 'brief').lines;
    check('every sentence names rows that are there, and dollar amounts they hold', !wrongIn(lines, w.rows).length, { wrong: wrongIn(lines, w.rows), lines });
    check('it is about open rows only', lines.every((l) => l.rows.every((k) => openRows.includes(k))), lines.map((l) => l.rows));
    const one = page.locator('[data-brief-row]').first(), key = await one.getAttribute('data-brief-row'); await one.click();
    check('amounts and dates are written as a person reads them', lines.every((l) => !/\d{4}-\d{2}-\d{2}|(?<![$\d,.])\d+\.\d{1,2}(?!\d|%)/.test(l.t)), lines.map((l) => l.t));
    check('a sentence opens its row', await page.waitForSelector(`[data-row-side="${key}"]`, { timeout: 10_000 }).then(() => true, () => false)); await shot('its-row');

    const bills = emails().filter((e) => e.amount !== null).map((e) => e.k).sort();
    await page.selectOption('[data-filter="Kind"]', '=Bill'); await page.waitForTimeout(800);
    check('the filter leaves the bills', JSON.stringify(await keys()) === JSON.stringify(bills), await keys());
    check('in the cards and the brief too', await page.evaluate((l) => ['cardRow', 'briefRow'].every((k) => { const on = [...document.querySelectorAll(k === 'cardRow' ? '[data-card-row]' : '[data-brief-row]')]; return on.length > 0 && on.every((x) => l.includes(x.dataset[k])); }), bills)); await shot('filtered');
    await page.locator('[data-filter-clear]').first().click(); await page.waitForTimeout(500);

    // three checks on a bill: ticked, kept, and gone with the amount
    if (!await page.locator('[data-row-side="m3"]').count()) await page.locator('[data-card-row="m3"]').first().click();
    await page.waitForSelector('[data-row-checks]', { timeout: 10_000 });
    check('a bill shows three checks, none ticked', await page.$$eval('[data-check]', (l) => l.length === 3 && l.every((x) => !x.checked)));
    // No bill in SILO is this one, so that check stays shut and the row is not verified.
    await page.waitForSelector('[data-link-none]', { timeout: 20_000 }); check('with no bill found, a match cannot be ticked', await page.locator('[data-check="bill"]').isDisabled());
    for (const k of ['sender', 'number']) await page.check(`[data-check="${k}"]`);
    const ticked = await until(TITLE, (x) => Object.keys(x.rows.find((r) => r._key === 'm3')._checks || {}).length === 2), t3 = ticked.rows.find((r) => r._key === 'm3')._checks || {};
    check('the other two are kept, each with who, and it is not verified', ['sender', 'number'].every((k) => t3[k] && t3[k].by === userId) && await page.locator('[data-row-checks="open"]').count() === 1); await shot('two-ticked');
    const amount = page.locator('[data-build-grid] tr[data-row="m3"] [aria-label="Amount"]').first(); await amount.fill('99000'); await amount.press('Tab');
    const moved = await until(TITLE, (x) => !x.rows.find((r) => r._key === 'm3')._checks);
    check('another amount clears them', !moved.rows.find((r) => r._key === 'm3')._checks && await page.$$eval('[data-check]', (l) => l.length === 3 && l.every((x) => !x.checked)));
    check('and the brief says its rows changed', await page.locator('[data-brief-old]').count() > 0); await shot('changed');

    // a task from the button, and the way back
    await page.locator('[data-build-action="create_silo_task"]').first().click(); await page.locator('[data-build-task] [aria-label="Task"]').fill(TASK); await page.locator('[data-task-create]').click();
    await page.waitForSelector('[data-task-open]', { timeout: 20_000 }); await shot('task');
    const tasks = await must(admin.from('launch_tasks').select('id, task_title, is_private, assigned_to_user_id, notes').eq('company_entity_id', company).eq('created_by', userId).eq('task_title', TASK), 'read the task');
    check('one private task, for this person', tasks.length === 1 && tasks[0].is_private && tasks[0].assigned_to_user_id === userId, tasks.length);
    await page.locator('[data-task-open]').click(); await page.waitForSelector('#dBuild:visible', { timeout: 45_000 }); await shot('task-manager');
    await page.locator('#dBuild').click(); await grid();
    check('the task opens its build again', (await page.locator('[data-build-title]').first().innerText()).includes(TITLE), page.url());

    // the money buttons, tried one by one
    const m = await read(MONEY); await open(m); const old = await page.$$('[data-build-action]');
    check('with money allowed, its five buttons are there', old.length === 5, old.length); await page.waitForTimeout(500);
    await page.locator('[data-build-more]').first().click(); await page.locator('[data-build-money]').first().click();
    await page.waitForFunction(() => document.querySelectorAll('[data-build-action]').length === 1, null, { timeout: 20_000 }).catch(() => {});
    check('with none allowed, only the task is left', JSON.stringify(await page.$$eval('[data-build-action]', (l) => l.map((x) => x.dataset.buildAction))) === '["create_silo_task"]'); await shot('no-money');
    for (const x of old) {
      const skill = await x.evaluate((n) => n.dataset.buildAction); if (skill === 'create_silo_task') continue;
      await page.evaluate(() => { const s = document.querySelector('#status'); if (s) s.textContent = ''; }); await x.evaluate((n) => n.click()); await page.waitForTimeout(300);
      check(`${skill} is refused`, /no money actions/i.test(await page.locator('#status').innerText().catch(() => '')) && !await page.locator('[data-native-work]').count());
    }
    check('and it is saved off', (await until(MONEY, (x) => x.spec.money === 'off')).spec.money === 'off');

    // shared, the workspace gets its design and not what the brief says
    await must(admin.from('silo_builds').update({ shared: true }).eq('id', first.id).eq('created_by', userId), 'share the tracker');
    const s = await other.rpc('silo_builds_shared', { p_id: first.id }), seen = s.data && s.data[0], theirs = seen && block(seen, 'brief');
    await must(admin.from('silo_builds').update({ shared: false }).eq('id', first.id).eq('created_by', userId), 'stop sharing it');
    check('a colleague gets a shared build without the brief\'s sentences', !!theirs && !('lines' in theirs) && !('of' in theirs) && !('rows' in seen), s.error || Object.keys(theirs || {}));
  } else {
    check('the brief and the filters are there', await page.locator('.sb-brief-line').count() > 0 && await page.locator('[data-filter]').count() >= 2); await shot('phone');
    const wide = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]); check('nothing off the side', wide[0] <= wide[1] + 1, wide);
    await page.locator('[data-brief-row]').first().click(); check('a sentence opens its row', await page.waitForSelector('[data-row-side]', { timeout: 10_000 }).then(() => true, () => false)); await shot('phone-row');
  }
  const own = await other.from('profiles').select('id').limit(1), theirs = await other.from('silo_builds').select('id').eq('id', first.id);
  check('a colleague, signed in, cannot read it', nothingRead(own, theirs), { own: own.error || own.data?.length, theirs: theirs.error || theirs.data?.length });
  if (view !== 'phone') for (const a of asks) { const r = await receipt(a.request_id); check('the question was charged once and settled', r.settled, { cents: r.cents, holds: r.holds }); }
}
