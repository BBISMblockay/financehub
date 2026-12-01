'use strict';
// The Team tab is one list: members and pending invitations in the same rows,
// with the controls in a drawer. What this suite pins is the two places that
// can lie about each other -- the filter row and the drawer.
const assert = require('node:assert/strict');
const { startSuite } = require('../lib/harness');
const CO = 'test-company';
const mk = (id, name, email, dept, role, act = true) =>
  ({ id, name, email, department: dept, role, is_active: act });
const tables = {
  entities: [{ id: CO, title: 'Acme', entity_key: 'acme' }],
  entity_memberships: [
    { entity_id: CO, user_id: 'test-user', role: 'owner_admin' },
    { entity_id: CO, user_id: 'u2', role: 'admin' },
    { entity_id: CO, user_id: 'u3', role: 'member' },
    { entity_id: CO, user_id: 'u4', role: 'viewer' },
  ],
  profiles: [
    mk('test-user', 'Ada Owner', 'ada@acme.test', 'exec', 'owner'),
    mk('u2', 'Ben Admin', 'ben@acme.test', 'finance', 'admin'),
    mk('u3', 'Cleo Member', 'cleo@acme.test', 'ops', 'user'),
    mk('u4', 'Dev Viewer', 'dev@acme.test', 'ops', 'user', false),
  ],
  silo_chat_managers: [], seo_approvers: [],
};
// The rpc stubs are serialised into the page, so an invite list has to be
// written inside the function rather than closed over out here.
const listInvites = () => [
  { id: 'i1', email: 'kyle@acme.test', role: 'user', department: 'ops', expires_at: '2026-12-05T00:00:00Z' },
  { id: 'i2', email: 'dana@acme.test', role: 'admin', department: 'finance', expires_at: '2026-12-06T00:00:00Z' },
];
const shown = (page) => page.locator('#tblMembers tbody tr:not([hidden]), #tblInvites tbody tr:not([hidden])').count();

(async () => {
  const suite = await startSuite({});
  let checks = 0;
  try {
    const page = await suite.open('/v2/settings-team.html', tables, {
      ready: () => /^[0-9]+$/.test(document.querySelector('#kpiPending')?.textContent || ''),
      rpc: {
        is_exec_or_owner: () => true,
        list_org_invites: listInvites,
        create_org_invite: () => ({ email: 'kyle@acme.test', token: 'tok-abc123', invite_id: 'i3' }),
      },
    });

    assert.equal(await page.locator('#tblMembers tbody tr').count(), 4); checks++;
    assert.equal(await page.locator('#tblInvites tbody tr').count(), 2); checks++;
    assert.equal(await page.locator('#kpiMembers').textContent(), '4'); checks++;
    assert.equal(await page.locator('#kpiPending').textContent(), '2'); checks++;
    assert.equal(await page.locator('#kpiAdmins').textContent(), '2'); checks++;

    // An invitation stores role 'admin'/'user'/'owner'; the filter offers the
    // MEMBERSHIP vocabulary. A row that says admin must be found by Admin.
    await page.selectOption('#fltRole', 'admin');
    assert.equal(await shown(page), 2, 'Ben and the admin invitation'); checks++;
    assert.equal(await page.locator('#tblInvites tbody tr:not([hidden])').count(), 1); checks++;
    await page.selectOption('#fltRole', 'member');
    assert.equal(await shown(page), 2, 'Cleo and the member invitation'); checks++;
    await page.selectOption('#fltRole', 'owner_admin');
    assert.equal(await shown(page), 1); checks++;
    await page.selectOption('#fltRole', '');

    await page.selectOption('#fltStatus', 'invited');
    assert.equal(await shown(page), 2); checks++;
    await page.selectOption('#fltStatus', 'deactivated');
    assert.equal(await shown(page), 1, 'only the deactivated member'); checks++;
    await page.selectOption('#fltStatus', '');

    await page.fill('#teamSearch', 'cleo');
    assert.equal(await shown(page), 1); checks++;
    assert.match(await page.locator('#teamShown').textContent(), /1 of 6/); checks++;
    await page.fill('#teamSearch', '');

    // The drawer holds the REAL controls, so a gate decided at render time is
    // still the gate when the drawer opens.
    await page.click('[data-open="u2"]');
    assert.equal(await page.locator('#drawerName').textContent(), 'Ben Admin'); checks++;
    assert.equal(await page.locator('#teamDrawer .ws-pane:not([hidden]) [data-role-for="u2"]').count(), 1); checks++;
    assert.equal(await page.locator('#teamDrawer .ws-pane:not([hidden]) [data-remove="u2"]').count(), 1); checks++;
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#teamDrawer').isVisible(), false); checks++;

    // The last owner is also YOU here: no role control, no Remove.
    await page.click('[data-open="test-user"]');
    assert.equal(await page.locator('#teamDrawer .ws-pane:not([hidden]) [data-role-for]').count(), 0,
      'the last owner cannot be demoted'); checks++;
    assert.equal(await page.locator('#teamDrawer .ws-pane:not([hidden]) [data-remove]').count(), 0); checks++;
    await page.click('#drawerClose');

    await page.click('#btnOpenInvite');
    assert.equal(await page.locator('#inviteCard').isVisible(), true); checks++;
    assert.equal(await page.locator('#linkBox').isVisible(), false,
      'the one-time link box stays shut until an invite is made'); checks++;
    await page.click('#drawerClose');

    // Resend is clicked from a ROW, but the one-time link and Email it live in
    // the invite pane. Shipped shut, the status line said "copy the link" with
    // no link anywhere -- and the token is a hash, so it cannot be made again.
    await page.click('[data-resend]');
    await page.waitForFunction(() => !document.getElementById('linkBox').hidden, null, { timeout: 5000 });
    assert.equal(await page.locator('#teamDrawer').isVisible(), true); checks++;
    assert.equal(await page.locator('#linkBox').isVisible(), true); checks++;
    assert.match(await page.locator('#inviteLink').inputValue(), /invite=tok-/); checks++;
    assert.equal(await page.locator('#btnEmail').isVisible(), true,
      'and the way to send it is on screen with it'); checks++;
    await page.close();

    // A member sees the list, no invitations and no way to open the drawer.
    const viewer = await suite.open('/v2/settings-team.html', {
      ...tables,
      entity_memberships: [{ entity_id: CO, user_id: 'test-user', role: 'member' },
        ...tables.entity_memberships.slice(1)],
      profiles: [mk('test-user', 'Ada Member', 'ada@acme.test', 'ops', 'user'), ...tables.profiles.slice(1)],
    }, {
      ready: () => !!document.querySelector('#tblMembers tbody tr[data-tm-text]'),
      rpc: { is_exec_or_owner: () => false, list_org_invites: listInvites },
    });
    assert.equal(await viewer.locator('#btnOpenInvite').isVisible(), false); checks++;
    assert.equal(await viewer.locator('[data-role-for]').count(), 0); checks++;
    assert.equal(await viewer.locator('[data-remove]').count(), 0); checks++;
    await viewer.close();

    console.log(`${checks} browser assertions passed (actual page/shell, synthetic transport).`);
  } finally { await suite.close(); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
