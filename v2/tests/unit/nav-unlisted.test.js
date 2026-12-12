/* A page that is reachable by URL and offered nowhere a person browses.
 *
 * Blake, 2026-12-12, seeing Today in the command palette: "I saw 'today' in
 * search menu need to ensure hidden until go live with ut". `tabOf` already
 * keeps a row out of the SIDEBAR, but it deliberately keeps it in "Jump to" --
 * right for a page that lives in another row's tab strip, wrong for one that
 * is not finished.
 *
 * So a row may be marked `unlisted`, and this asserts the two things that
 * could silently stop being true: that the flag actually removes the row from
 * every surface a person browses, and that it does NOT touch the row itself --
 * its gates, its href and its id are unchanged, because nav is UX and RLS is
 * the boundary. Removing the flag is what ships the page.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createReporter } = require('../lib/assert');

const r = createReporter('nav-unlisted');
const root = path.resolve(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function navOf() {
  const context = { window: {} };
  vm.runInNewContext(read('v2/nav-config.js'), context);
  return context.window.SiloNav;
}
const Nav = navOf();
const PROFILES = ['grandfathered', 'standard'];
const rowsFor = (profile) => Nav.navSectionsForProfile(profile, 'exec', 'owner', []).flatMap((s) => s.items);

r.test('the nav exposes a search list, and it drops unlisted rows', () => {
  r.truthy(typeof Nav.searchSections === 'function', 'nav-config owns the rule, not silo-chrome.js');
  const made = [
    { section: 'Start', items: [{ id: 'a', label: 'Shown' }, { id: 'b', label: 'Hidden', unlisted: true }] },
    { section: 'Money', items: [{ id: 'c', label: 'Only one here', unlisted: true }] },
  ];
  const out = Nav.searchSections(made);
  r.eq(out.length, 1, 'a section with nothing left in it is not offered as an empty heading');
  r.eq(out[0].items.map((i) => i.id).join(','), 'a', 'and the unlisted row is gone');
  // Presentation only: it must not mutate what it was handed, or every other
  // reader of the nav (the strips, the sidebar, the tests) gets the filter too.
  r.eq(made[0].items.length, 2, 'the sections it was given are untouched');
});

r.test('Today is unlisted, and still a row with its own gate and URL', () => {
  for (const profile of PROFILES) {
    const row = rowsFor(profile).find((i) => i.id === 'start/today');
    r.truthy(row, `${profile}: the row still exists -- it is hidden, not deleted`);
    r.eq(row.href, '/v2/today.html', `${profile}: and still answers at its own URL`);
    r.truthy(row.unlisted === true, `${profile}: and is marked unlisted`);
    const searchable = Nav.searchSections(Nav.navSectionsForProfile(profile, 'exec', 'owner', []))
      .flatMap((s) => s.items).map((i) => i.id);
    r.truthy(!searchable.includes('start/today'), `${profile}: "Jump to" does not offer it`);
    const drawn = Nav.sidebarSections(Nav.navSectionsForProfile(profile, 'exec', 'owner', []))
      .flatMap((s) => s.items).map((i) => i.id);
    r.truthy(!drawn.includes('start/today'), `${profile}: nor does the sidebar`);
  }
});

r.test('no unlisted row reaches the phone tab bar either', () => {
  const unlisted = new Set(PROFILES.flatMap((p) => rowsFor(p)).filter((i) => i.unlisted).map((i) => i.id));
  r.truthy(unlisted.size >= 1, 'at least one row is unlisted, or this guard proves nothing');
  for (const tab of Nav.PHONE_TABS || []) {
    r.truthy(!unlisted.has(tab.id), `${tab.id} is unlisted and must not be a phone tab`);
  }
});

r.test('the palette asks nav-config for the list rather than filtering itself', () => {
  const chrome = read('v2/silo-chrome.js');
  const source = chrome.split('function paletteSource()')[1].split('}')[0];
  r.truthy(/searchSections/.test(source), 'paletteSource runs its sections through searchSections');
  // The fallback matters: a browser holding a cached nav-config from before
  // this flag existed must still get a palette, not a crash.
  r.truthy(/Nav\.searchSections \|\|/.test(chrome), 'and tolerates a nav-config without it');
  // The comment there may name the flag; the FILTER must not live there.
  r.truthy(!/\.unlisted/.test(chrome), 'the rule itself lives in nav-config.js, by project rule');
});

const { fail } = r.summary();
process.exit(fail ? 1 : 0);
