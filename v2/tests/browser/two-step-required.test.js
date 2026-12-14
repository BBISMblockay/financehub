/* Two-step sign-in, required per workspace: the real /v2/two-step.html and the
 * real Team card, against fixture rows.
 *
 * What it proves:
 *   - the countdown reads the workspace's own words and days, and offers
 *     "Remind me tomorrow" only while there is time left
 *   - past the deadline there is no skip and no Continue
 *   - enrolling turns it on and lands on `next`, which is a same-origin path
 *     only (a forged absolute URL cannot become an open redirect)
 *   - a member who already holds a factor is told there is nothing to do
 *   - the Team card shows the counts, and the toggle and reminder appear for an
 *     owner only
 *   - the stub's twoStepUrl matches the REAL pages/config.js, so a drifted stub
 *     cannot make the app-wide gate look tested
 *
 * Mutations: TWO_STEP_MUTATION=skip-when-due | no-next-guard | member-can-require
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startSuite, REPO_ROOT } = require('../lib/harness');

const MUT = process.env.TWO_STEP_MUTATION || '';
const transform = !MUT ? undefined : (rel, text) => {
  if (MUT === 'skip-when-due' && rel.endsWith('/v2/two-step.html')) {
    return text.replace("show(el('btnLater'), !overdue);", "show(el('btnLater'), true);");
  }
  if (MUT === 'no-next-guard' && rel.endsWith('/v2/two-step.html')) {
    return text.replace("const next = /^\\/[^/\\\\]/.test(raw) ? raw : '/v2/finance.html';", 'const next = raw || \'/v2/finance.html\';');
  }
  if (MUT === 'member-can-require' && rel.endsWith('/v2/settings-team.html')) {
    return text.replace('card.hidden = !_isOwner;', 'card.hidden = false;');
  }
  return text;
};

// Every fixture is serialized into the page, so an rpc stub cannot close over
// anything in this file: each one is built here as a function whose BODY
// carries the literal answer.
const due = (days) => new Date(Date.now() + days * 86400000).toISOString();
const answers = (value) => new Function('return ' + JSON.stringify(value) + ';');

(async () => {
  const suite = await startSuite(transform ? { transform } : {});
  try {
    // 1. Time left: the countdown, the workspace's name, and a way to defer.
    let page = await suite.open('/v2/two-step.html', {}, {
      rpc: { mfa_requirement_status: answers({ has_factor: false, required: true, workspace: 'Strict Co', due_at: due(14), days_left: 14, overdue: false }),
             mfa_switchable_companies: answers([]) },
      ready: () => /requires it from/.test(document.getElementById('line').textContent),
    });
    assert.match(await page.locator('#title').innerText(), /Add two-step sign-in/);
    assert.match(await page.locator('#line').innerText(), /Strict Co requires it from/);
    assert.equal(await page.locator('#countdownValue').innerText(), '14 days');
    assert.equal(await page.locator('#btnLater').isVisible(), true, 'a skip while there is time');
    assert.equal(await page.locator('#btnConfirm').isVisible(), false);
    await page.close();

    // 2. Past the deadline: no skip, no way past it but enrolling.
    page = await suite.open('/v2/two-step.html?next=/v2/tasks.html', {}, {
      rpc: { mfa_requirement_status: answers({ has_factor: false, required: true, workspace: 'Strict Co', due_at: due(-1), days_left: 0, overdue: true }),
             mfa_switchable_companies: answers([{ id: 'lax', title: 'Lax Co', requires_two_step: false }]) },
      ready: () => /Finish this to open/.test(document.getElementById('line').textContent),
    });
    assert.match(await page.locator('#title').innerText(), /required/);
    assert.equal(await page.locator('#countdownValue').innerText(), 'Due now');
    assert.equal(await page.locator('#btnLater').isVisible(), false, 'no skip once it is due');
    assert.equal(await page.locator('#btnContinue').isVisible(), false, 'and no way around it');
    // The other workspace is offered, because it does not require two-step.
    await page.locator('#switchWrap').waitFor({ state: 'visible' });
    assert.match(await page.locator('#switchCo').innerText(), /Lax Co/);

    // 3. Enrolling turns it on and lands on `next`.
    await page.click('#btnStart');
    await page.locator('#setup').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#secret').innerText(), 'FIXTURESECRET');
    await page.fill('#code', '123456');
    await page.click('#btnConfirm');
    await page.waitForURL(/\/v2\/tasks\.html$/);
    await page.close();

    // 4. A forged absolute `next` is ignored.
    page = await suite.open('/v2/two-step.html?next=https://evil.example/x', {}, {
      rpc: { mfa_requirement_status: answers({ has_factor: true, required: true, workspace: 'Strict Co', due_at: due(3), days_left: 3, overdue: false }),
             mfa_switchable_companies: answers([]) },
      ready: () => /Nothing else to do/.test(document.getElementById('line').textContent),
    });
    assert.match(await page.locator('#title').innerText(), /is on/);
    assert.equal(await page.locator('#btnStart').isVisible(), false);
    assert.equal(await page.locator('#btnContinue').getAttribute('href'), '/v2/finance.html',
      'an absolute next is refused, so this cannot become an open redirect');
    await page.close();

    // 5. The stub cannot drift from the real file.
    const real = fs.readFileSync(path.join(REPO_ROOT, 'pages/config.js'), 'utf8');
    assert.match(real, /twoStepUrl\(path\)/, 'the real config.js still carries twoStepUrl');
    assert.match(real, /'\/v2\/two-step\.html\?next=' \+ encodeURIComponent\(target\)/);
    assert.match(real, /mfa_enrollment_required/, 'and the app-wide gate that reads the server code');

    // 6. The Team card: counts, toggle, reminder -- owner only.
    const members = [
      { entity_id: 'test-company', user_id: 'test-user', role: 'owner_admin' },
      { entity_id: 'test-company', user_id: 'u-plain', role: 'member' },
    ];
    const twoStepRows = [
      { user_id: 'test-user', has_factor: true, mfa_due_at: due(-1), required: true },
      { user_id: 'u-plain', has_factor: false, mfa_due_at: due(9), required: true },
    ];
    page = await suite.open('/v2/settings-team.html', {
      entity_memberships: members,
      profiles: [{ id: 'test-user', name: 'Owner', email: 'test@baseballism.com', department: 'exec', role: 'owner', is_active: true },
                 { id: 'u-plain', name: 'Plain', email: 'plain@example.com', department: 'ops', role: 'admin', is_active: true }],
      workspace_two_step_v: twoStepRows,
      org_invites: [],
    }, {
      rpc: { is_exec_or_owner: answers(true) },
      ready: () => !document.getElementById('twoStepCard').hidden,
    });
    assert.equal(await page.locator('#kpiTwoStepOn').innerText(), '1');
    assert.equal(await page.locator('#kpiTwoStepOff').innerText(), '1');
    assert.equal(await page.locator('#tglTwoStepLabel').innerText(), 'Required');
    assert.equal(await page.locator('#btnRemindTwoStep').isVisible(), true);
    const row = page.locator('#tblMembers tbody tr', { hasText: 'plain@example.com' });
    assert.match(await row.innerText(), /9d left/i);
    const ownerRow = page.locator('#tblMembers tbody tr', { hasText: 'test@baseballism.com' });
    assert.match(await ownerRow.innerText(), /\bON\b/i);
    await page.close();

    // 7. A member is not offered the requirement at all.
    page = await suite.open('/v2/settings-team.html', {
      entity_memberships: [
        { entity_id: 'test-company', user_id: 'test-user', role: 'member' },
        { entity_id: 'test-company', user_id: 'u-owner', role: 'owner_admin' },
      ],
      profiles: [{ id: 'test-user', name: 'Plain', email: 'test@baseballism.com', department: 'ops', role: 'member', is_active: true },
                 { id: 'u-owner', name: 'Owner', email: 'owner@example.com', department: 'exec', role: 'owner', is_active: true }],
      workspace_two_step_v: [],
      org_invites: [],
    }, {
      rpc: { is_exec_or_owner: answers(false) },
      ready: () => document.querySelectorAll('#tblMembers tbody tr').length > 0,
    });
    assert.equal(await page.locator('#twoStepCard').isVisible(), false,
      'only an owner is offered the requirement, the toggle and the reminder');
    await page.close();

    console.log('ok - two-step required: countdown, enrol, no skip when due, Team card owner-only');
  } finally {
    await suite.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
