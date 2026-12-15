// Snapchat Ads reporting fetch: the four Snap facts the call site cannot see.
//
// Each is a way the connector could look like it works and report numbers
// nobody can explain:
//   1. MICRO-CURRENCY. spend and conversion_purchases_value are integers where
//      1,000,000 is one unit. Unconverted, a $25.50 day reads as $25,500,000.
//   2. 31-DAY CAP on a DAY-granularity request. The nightly asks for 30 and
//      never meets it; a first connect asks for 730 and would import NOTHING.
//   3. DAY BOUNDARIES ARE THE AD ACCOUNT'S, not UTC. A request aligned to
//      midnight UTC is refused, or answers the wrong days.
//   4. A REFUSED CONVERSION FIELD SET must not take spend down with it, and
//      the fall must be REPORTED, not passed off as a complete import.
//
// Mutations (each must fail at least one assertion):
//   SNAPCHAT_SYNC_MUTATION=micros      spend is stored as Snap sent it
//   SNAPCHAT_SYNC_MUTATION=valuemicros only purchase VALUE skips the division
//   SNAPCHAT_SYNC_MUTATION=chunk       the 31-day cap is ignored
//   SNAPCHAT_SYNC_MUTATION=gap         chunks skip a day between them
//   SNAPCHAT_SYNC_MUTATION=endexclusive Snap's exclusive end_time is treated as inclusive
//   SNAPCHAT_SYNC_MUTATION=paging      only the first page of a chunk is read
//   SNAPCHAT_SYNC_MUTATION=utcday      day boundaries are taken as UTC
//   SNAPCHAT_SYNC_MUTATION=quietfall   a refused field set is not reported
//   SNAPCHAT_SYNC_MUTATION=swipes      clicks are read from a field Snap does not send
//   SNAPCHAT_SYNC_MUTATION=dstnoon    the day's offset is sampled at noon UTC
//   SNAPCHAT_SYNC_MUTATION=fieldany   ANY stats error drops the conversion fields
//   SNAPCHAT_SYNC_MUTATION=keeprich   rows read under the rich set survive a fall
//   SNAPCHAT_SYNC_MUTATION=losttoken  a failed rotated-token write is swallowed
//   SNAPCHAT_SYNC_MUTATION=noretry    a rotated-token write is never retried
//   SNAPCHAT_SYNC_MUTATION=nullover   a null refresh token overwrites the stored one
//   SNAPCHAT_SYNC_MUTATION=ok200hard a 200-delivered field refusal fails instead of falling
//   SNAPCHAT_SYNC_MUTATION=pagefall  the account series is taken per page, not per chunk
//   SNAPCHAT_SYNC_MUTATION=flatonly   only the account's own timeseries is read, so a
//                                     breakdown request finds no days at all
//   SNAPCHAT_SYNC_MUTATION=okstatus   Snap's own request_status verdict is not read
//   SNAPCHAT_SYNC_MUTATION=shapeonly  the account fallback keys on the breakdown KEY
//                                     being present rather than on days being in it
//
// Run: node --test scripts/tests/snapchat-ads-sync.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MUT = process.env.SNAPCHAT_SYNC_MUTATION || '';
const libUrl = new URL('../lib/ad-platforms-sync-core.mjs', import.meta.url);

// EVERY pattern is asserted on EVERY run, not just the selected mutation's.
// A mutation whose pattern has drifted off the source exits non-zero for that
// reason alone, and the CI loop reads any non-zero exit as "the guard is
// tested" -- so a vacuous mutation looks exactly like a working one. That is
// how `flatonly` went stale within one PR of being written. The run-handler
// suite has checked all of them since #1224; this is the same loop.
const MUTATIONS = [
  'micros', 'valuemicros', 'chunk', 'gap', 'endexclusive', 'paging', 'utcday',
  'quietfall', 'swipes', 'dstnoon', 'fieldany', 'keeprich', 'losttoken',
  'noretry', 'nullover', 'flatonly', 'okstatus', 'shapeonly', 'pagefall', 'ok200hard',
];

function mutate(src, mut) {
  const sub = (from, to) => {
    assert.ok(src.includes(from), `mutation ${mut}: pattern missing`);
    src = src.split(from).join(to);
  };
  if (mut === 'micros') sub('  return Number.isFinite(n) ? n / 1e6 : 0;', '  return Number.isFinite(n) ? n : 0;');
  if (mut === 'valuemicros') sub('conversionValue: snapchatMicros(m.conversion_purchases_value),', 'conversionValue: m.conversion_purchases_value,');
  if (mut === 'chunk') sub('export const SNAPCHAT_DAY_CHUNK_DAYS = 30;', 'export const SNAPCHAT_DAY_CHUNK_DAYS = 400;');
  if (mut === 'gap') sub('    s = new Date(lastDay.getTime() + 86400000);', '    s = new Date(lastDay.getTime() + 2 * 86400000);');
  // end_time is EXCLUSIVE. Taking it as inclusive drops the last day of every
  // chunk -- a mutation, not a hang, unlike moving the chunk cursor backwards
  // (which never terminates and is why that one is not here).
  if (mut === 'endexclusive') sub('const endTime = snapchatDayBoundary(isoDateOnly(addDays(lastDay, 1)), timeZone);', 'const endTime = snapchatDayBoundary(isoDateOnly(lastDay), timeZone);');
  if (mut === 'paging') sub("      url = data?.paging?.next_link || null;", '      url = null;');
  if (mut === 'utcday') sub("  const sign = offset < 0 ? '-' : '+';", "  return `${day}T00:00:00+00:00`;\n  const sign = offset < 0 ? '-' : '+';");
  // The fault the two-pass solve exists to prevent: one sample, taken at an
  // arbitrary hour of the date, which is the wrong side of a transition.
  if (mut === 'dstnoon') sub(
    '  let offset = zoneOffsetMinutes(new Date(utcMidnight), timeZone);\n'
    + '  offset = zoneOffsetMinutes(new Date(utcMidnight - offset * 60000), timeZone);',
    '  const offset = zoneOffsetMinutes(new Date(utcMidnight + 12 * 3600000), timeZone);',
  );
  if (mut === 'fieldany') sub(
    'if (fieldSetIndex + 1 < SNAPCHAT_FIELD_SETS.length && snapchatFieldRefusal(err)) {',
    'if (fieldSetIndex + 1 < SNAPCHAT_FIELD_SETS.length) {',
  );
  if (mut === 'keeprich') sub(
    '          fromBreakdown.length = 0;\n          fromAccount.length = 0;\n', '');
  if (mut === 'losttoken') sub(
    '    throw new Error(`Could not save the rotated refresh token: ${message}`);',
    '    return { saved: false, attempts: tries, error: message };',
  );
  if (mut === 'noretry') sub('    if (!rotatedRefreshToken) break;', '    break;');
  if (mut === 'okstatus') sub(
    "      const requestStatus = String(data?.request_status ?? '').toUpperCase();",
    '      const requestStatus = \'SUCCESS\';');
  // The account series taken per PAGE instead of per chunk: a paged answer
  // whose tail page has no campaign days then adds the ad account's own
  // totals beside page 1's real per-campaign rows for the same days.
  if (mut === 'pagefall') sub(
    '    for (const r of (fromBreakdown.length ? fromBreakdown : fromAccount)) rows.push(r);',
    '    for (const r of [...fromBreakdown, ...fromAccount]) rows.push(r);');
  // A conversion-field refusal delivered as HTTP 200 fails the account
  // outright instead of falling to the narrower set.
  if (mut === 'ok200hard') sub(
    '        if (fieldSetIndex + 1 < SNAPCHAT_FIELD_SETS.length\n'
    + "          && /conversion_purchases/.test(why)) {",
    '        if (false) {');
  if (mut === 'shapeonly') sub(
    '        if (!series.some((x) => (x.points?.length ?? 0) > 0)) {',
    '        if (!series.length) {');
  // Only the account's own timeseries is read -- the shape the parser wrongly
  // assumed until 2026-12-15, which imported a live account as zero rows.
  if (mut === 'flatonly') sub(
    '        const breakdowns = stat.breakdown_stats;',
    '        const breakdowns = null;');
  if (mut === 'nullover') sub(
    '        ...(rotatedRefreshToken ? { refresh_token: rotatedRefreshToken } : {}),',
    '        refresh_token: rotatedRefreshToken,',
  );
  if (mut === 'quietfall') sub("          warnings.push('conversion metrics not available for this ad account,'", "          if (false) warnings.push('conversion metrics not available for this ad account,'");
  if (mut === 'swipes') sub('            clicks: m.swipes,', '            clicks: m.clicks,');
  return src;
}

async function loadCore() {
  let src = fs.readFileSync(libUrl, 'utf8');
  for (const name of MUTATIONS) mutate(src, name);
  if (MUT) {
    assert.ok(MUTATIONS.includes(MUT), `unknown mutation ${MUT}`);
    src = mutate(src, MUT);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapchat-ads-sync-'));
  src = src.replace("'./shopify-sync-core.mjs'", `'${new URL('./shopify-sync-core.mjs', libUrl).href}'`);
  const file = path.join(dir, 'ad-platforms-sync-core.mjs');
  fs.writeFileSync(file, src);
  return import(file);
}
const {
  fetchSnapchatAdsRows, snapchatDayBoundary, snapchatMicros,
  refreshSnapchatAccessToken, SNAPCHAT_FIELD_SETS, snapchatFieldRefusal,
  saveRefreshedToken,
} = await loadCore();

const conn = (over = {}) => ({
  access_token: 'snap-token',
  snapchat_ad_account_id: 'aa-0001',
  snapchat_timezone: 'America/Los_Angeles',
  display_name: 'Acme Snap',
  ...over,
});

/** Records every request. `statsPages` keys a chunk's start_time date to how
 *  many pages it has; `refuseConversions` makes Snap answer the rich field set
 *  with a 400, the way an account with no pixel does. */
function fakeSnap({
  statsPages = {}, refuseConversions = false, campaigns = 'ok', accountTimezone = null,
  // Snap's own verdict, sent WITH HTTP 200: `requestStatus` for the whole
  // request, `subStatus` for one entry of it.
  requestStatus = null, subStatus = null,
  // A breakdown that answers with entities carrying no days, while the account
  // stat carries its own: the fallback must still find the days.
  emptyBreakdown = false,
  // A paged answer whose LAST page carries campaigns with no days while the
  // account stat carries its own: page 1 has the real per-campaign rows, so
  // the account series must not be taken on the strength of the tail page.
  emptyBreakdownTail = false,
  refuseAs200 = false,
} = {}) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    const auth = opts.headers?.Authorization;
    const text = (body, status = 200) => ({
      ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body,
    });

    if (u.pathname.endsWith('/campaigns')) {
      calls.push({ kind: 'campaigns', auth });
      if (campaigns === 'fail') return text({ error: 'nope' }, 500);
      return text({ campaigns: [{ campaign: { id: 'c-1', name: 'Spring drop' } }], paging: {} });
    }
    if (u.pathname.endsWith('/stats')) {
      const fields = u.searchParams.get('fields');
      const start = u.searchParams.get('start_time');
      const page = Number(u.searchParams.get('__page') || 1);
      calls.push({ kind: 'stats', fields, start, end: u.searchParams.get('end_time'), page, auth });
      if (refuseConversions && fields.includes('conversion_purchases')) {
        // Snap's observed shape is a 4xx; `refuseAs200` is the shape it could
        // also arrive in, since Snap sends request_status WITH HTTP 200
        // elsewhere. Both must fall to the narrower field set.
        return text(
          { request_status: 'ERROR', debug_message: 'field conversion_purchases is not available' },
          refuseAs200 ? 200 : 400,
        );
      }
      const day = start.slice(0, 10);
      const pages = statsPages[day] ?? 1;
      const points = [{
        // Snap echoes the account's own offset back, which is what makes
        // the date portion the account's business day.
        start_time: `${day}T00:00:00-08:00`,
        end_time: `${day}T00:00:00-08:00`,
        stats: {
          impressions: 1000,
          swipes: 10,
          spend: 25500000,
          // Answers only what was asked for, so a swapped field name
          // leaves the value absent rather than silently right.
          ...(fields.includes('conversion_purchases')
            ? { conversion_purchases: 3, conversion_purchases_value: 180750000 }
            : {}),
        },
      }];
      /* SNAP'S REAL SHAPE FOR A BREAKDOWN REQUEST.
       *
       * This fixture used to answer `breakdown=campaign` with ONE
       * `timeseries_stat` carrying `id: 'c-1'` and its own `timeseries` --
       * which is the shape of a request with NO breakdown, and is not what
       * Snap sends. Snap answers with one entry for the ad ACCOUNT whose stat
       * has no `timeseries`, and hangs each campaign's series off
       * `breakdown_stats.campaign[]` (developers.snap.com, Measurement). The
       * suite therefore agreed with the parser and both were wrong about Snap,
       * so a live account imported as zero rows and reported success. The
       * fixture now answers the way the parameter says: a breakdown request
       * gets breakdown_stats, a request without one gets the account's own
       * series. */
      const hasBreakdown = !!u.searchParams.get('breakdown');
      const body = {
        request_status: requestStatus || 'SUCCESS',
        ...(requestStatus ? { debug_message: 'the request was refused' } : {}),
        timeseries_stats: [{
          sub_request_status: subStatus || 'SUCCESS',
          timeseries_stat: hasBreakdown
            ? {
              id: 'aa-0001', type: 'AD_ACCOUNT', granularity: 'DAY',
              ...(emptyBreakdown || (emptyBreakdownTail && page === pages)
                ? { timeseries: points } : {}),
              breakdown_stats: {
                campaign: emptyBreakdown || (emptyBreakdownTail && page === pages)
                  ? [{ id: 'c-1', type: 'CAMPAIGN', granularity: 'DAY', timeseries: [] }]
                  : [{ id: 'c-1', type: 'CAMPAIGN', granularity: 'DAY', timeseries: points }],
              },
            }
            : { id: 'aa-0001', type: 'AD_ACCOUNT', granularity: 'DAY', timeseries: points },
        }],
        paging: page < pages
          ? { next_link: `${u.origin}${u.pathname}?${new URLSearchParams({
            ...Object.fromEntries(u.searchParams), __page: String(page + 1),
          })}` }
          : {},
      };
      return text(body);
    }
    // GET /v1/adaccounts/{id} -- the timezone self-heal.
    calls.push({ kind: 'adaccount', auth });
    return text({ adaccounts: [{ adaccount: { id: 'aa-0001', timezone: accountTimezone, currency: 'USD' } }] });
  };
  return calls;
}

// NO test.after() restoring the real fetch here, and that is deliberate: a
// root-level after hook in a file whose tests are awaited at the top level
// fires as soon as the FIRST of them settles -- a test the
// --test-name-pattern filter merely SKIPPED counts -- which puts the real
// fetch back under every later test and sends it to the live Snapchat API
// (seen as "Snapchat stats -> 401: unauthorized"). Every test below installs
// its own fake, and the process ends with the file, so there is nothing to
// restore.

await test('money comes back in micro-currency and is divided exactly once', async () => {
  fakeSnap();
  const { rows } = await fetchSnapchatAdsRows(conn(), { startDate: '2026-12-01', endDate: '2026-12-01' });
  assert.equal(rows.length, 1);
  // 25,500,000 micros IS $25.50. Anything else here means every Snapchat
  // spend, CPC, ROAS and MER figure in SILO is wrong by a factor of a million.
  assert.equal(rows[0].spend, 25.5);
  assert.equal(rows[0].conversionValue, 180.75);
  // Counts are NOT micro-currency and must never be divided.
  assert.equal(rows[0].impressions, 1000);
  assert.equal(rows[0].conversions, 3);
  assert.equal(rows[0].clicks, 10, 'a swipe up is Snap\'s click; there is no `clicks` field on this resource');
  assert.equal(snapchatMicros('1000000'), 1);
  assert.equal(snapchatMicros(null), 0);
});

await test('a 730-day first import is split into contiguous chunks of at most 31 days', async () => {
  const calls = fakeSnap();
  await fetchSnapchatAdsRows(conn(), { startDate: '2025-01-01', endDate: '2026-12-31' }, { pauseMs: 0 });
  const stats = calls.filter((c) => c.kind === 'stats');
  assert.ok(stats.length >= 23, `expected the window to be chunked, got ${stats.length} requests`);
  const dayOf = (iso) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  for (const c of stats) {
    // end_time is EXCLUSIVE, so the span it covers is end - start days.
    const days = (dayOf(c.end) - dayOf(c.start)) / 86400000;
    assert.ok(days <= 31, `chunk ${c.start}..${c.end} spans ${days} days, over Snap's 31-day cap`);
    assert.ok(days >= 1, `chunk ${c.start}..${c.end} covers no day`);
  }
  // No gap and no overlap: every day of the asked-for window is covered once.
  assert.equal(stats[0].start.slice(0, 10), '2025-01-01');
  assert.equal(stats[stats.length - 1].end.slice(0, 10), '2027-01-01');
  for (let i = 1; i < stats.length; i += 1) {
    assert.equal(dayOf(stats[i].start), dayOf(stats[i - 1].end),
      `chunks ${stats[i - 1].start}..${stats[i - 1].end} and ${stats[i].start}.. are not contiguous`);
  }
});

await test('a 30-day nightly window is one request', async () => {
  const calls = fakeSnap();
  await fetchSnapchatAdsRows(conn(), { startDate: '2026-11-15', endDate: '2026-12-14' }, { pauseMs: 0 });
  const stats = calls.filter((c) => c.kind === 'stats');
  assert.equal(stats.length, 1);
  assert.equal(stats[0].start.slice(0, 10), '2026-11-15');
  assert.equal(stats[0].end.slice(0, 10), '2026-12-15');
  assert.equal(stats[0].auth, 'Bearer snap-token');
});

await test('day boundaries are midnight in the AD ACCOUNT\'s zone, per date', async () => {
  // Pacific standard time in December, daylight time in July -- computed for
  // the boundary date, not once for the whole window.
  assert.equal(snapchatDayBoundary('2026-12-01', 'America/Los_Angeles'), '2026-12-01T00:00:00-08:00');
  assert.equal(snapchatDayBoundary('2026-07-01', 'America/Los_Angeles'), '2026-07-01T00:00:00-07:00');
  assert.equal(snapchatDayBoundary('2026-12-01', 'Europe/London'), '2026-12-01T00:00:00+00:00');
  assert.equal(snapchatDayBoundary('2026-12-01', 'Asia/Kolkata'), '2026-12-01T00:00:00+05:30');

  const calls = fakeSnap();
  await fetchSnapchatAdsRows(conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 });
  const [stat] = calls.filter((c) => c.kind === 'stats');
  assert.equal(stat.start, '2026-12-01T00:00:00-08:00',
    'a UTC-midnight request is refused by Snap, or answers the wrong days');
});

await test('a row with no stored zone asks Snapchat rather than guessing', async () => {
  const calls = fakeSnap({ accountTimezone: 'Europe/London' });
  const { rows } = await fetchSnapchatAdsRows(
    conn({ snapchat_timezone: null }), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 },
  );
  assert.ok(calls.some((c) => c.kind === 'adaccount'), 'the ad account was never read for its zone');
  assert.equal(calls.filter((c) => c.kind === 'stats')[0].start, '2026-12-01T00:00:00+00:00');
  assert.equal(rows.length, 1);

  // And when Snap reports no zone either, it fails loudly instead of
  // defaulting to UTC and importing the wrong days for a year.
  fakeSnap({ accountTimezone: null });
  await assert.rejects(
    () => fetchSnapchatAdsRows(conn({ snapchat_timezone: null }), { startDate: '2026-12-01', endDate: '2026-12-01' }),
    /timezone/i,
  );
});

await test('every page of a chunk is read', async () => {
  const calls = fakeSnap({ statsPages: { '2026-12-01': 3 } });
  const { rows } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 },
  );
  assert.deepEqual(calls.filter((c) => c.kind === 'stats').map((c) => c.page), [1, 2, 3]);
  assert.equal(rows.length, 3);
});

await test('an account that refuses conversion metrics still imports spend, and says so', async () => {
  const calls = fakeSnap({ refuseConversions: true });
  const { rows, warning } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 },
  );
  // Spend survived: that is the whole point of the fallback.
  assert.equal(rows.length, 1);
  assert.equal(rows[0].spend, 25.5);
  assert.equal(rows[0].conversions, undefined);
  // And the partial import is REPORTED. A silent fall would have SILO show a
  // Snapchat ROAS of zero and call the import complete.
  assert.match(String(warning), /conversion metrics not available/i);

  // The narrow set was asked for, and the rich one is not retried per chunk.
  const asked = calls.filter((c) => c.kind === 'stats').map((c) => c.fields);
  assert.equal(asked[asked.length - 1], SNAPCHAT_FIELD_SETS[1]);
});

await test('a complete import carries no warning', async () => {
  fakeSnap();
  const { warning } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 },
  );
  assert.equal(warning, null);
});

await test('a failed campaign-name lookup keeps the numbers and the ids', async () => {
  fakeSnap({ campaigns: 'fail' });
  const { rows } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 },
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].campaignId, 'c-1');
  assert.equal(rows[0].campaignName, null);
  assert.equal(rows[0].spend, 25.5);
});

await test('names are joined onto the rows when Snapchat answers', async () => {
  fakeSnap();
  const { rows } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 },
  );
  assert.equal(rows[0].campaignName, 'Spring drop');
});

await test('a connection with no ad account chosen, or no token, fails loudly', async () => {
  fakeSnap();
  await assert.rejects(
    () => fetchSnapchatAdsRows(conn({ snapchat_ad_account_id: null }), { startDate: '2026-12-01', endDate: '2026-12-01' }),
    /snapchat_ad_account_id/,
  );
  await assert.rejects(
    () => fetchSnapchatAdsRows(conn({ access_token: null }), { startDate: '2026-12-01', endDate: '2026-12-01' }),
    /access token/i,
  );
});

await test('the offset is the one in force at LOCAL MIDNIGHT, on a transition date too', async () => {
  // Four real transitions. The old noon-UTC sample got every one of them
  // wrong, and a wrong bound either is refused by Snap or silently shifts the
  // window by a day -- about four nightlies a year, per US account.
  // US: clocks go forward 2026-03-08 and back 2026-11-01, both at 2am local,
  // so MIDNIGHT on each of those dates is still on the OLD offset.
  assert.equal(snapchatDayBoundary('2026-03-08', 'America/Los_Angeles'), '2026-03-08T00:00:00-08:00');
  assert.equal(snapchatDayBoundary('2026-11-01', 'America/Los_Angeles'), '2026-11-01T00:00:00-07:00');
  // London goes forward at 1am on 2026-03-29; Sydney goes forward at 2am on
  // 2026-10-04. Midnight is before both.
  assert.equal(snapchatDayBoundary('2026-03-29', 'Europe/London'), '2026-03-29T00:00:00+00:00');
  assert.equal(snapchatDayBoundary('2026-10-04', 'Australia/Sydney'), '2026-10-04T00:00:00+10:00');
  // And the day AFTER each transition carries the new offset, so this is not
  // a check that simply never moves.
  assert.equal(snapchatDayBoundary('2026-03-09', 'America/Los_Angeles'), '2026-03-09T00:00:00-07:00');
  assert.equal(snapchatDayBoundary('2026-11-02', 'America/Los_Angeles'), '2026-11-02T00:00:00-08:00');
});

await test('only a refusal OF THE CONVERSION FIELDS drops them', () => {
  const e = (m) => new Error(m);
  assert.equal(snapchatFieldRefusal(e('Snapchat stats \u2192 400: field conversion_purchases is not available')), true);
  // Everything else is a real failure. Treating one as a field refusal writes
  // this account's conversions as zero for the rest of the run.
  assert.equal(snapchatFieldRefusal(e('Snapchat stats \u2192 503: upstream')), false);
  assert.equal(snapchatFieldRefusal(e('Snapchat stats \u2192 500: oops')), false);
  assert.equal(snapchatFieldRefusal(e('Snapchat stats \u2192 429: slow down')), false);
  assert.equal(snapchatFieldRefusal(e('Snapchat stats \u2192 401: conversion_purchases unauthorized')), false);
  assert.equal(snapchatFieldRefusal(e('Snapchat stats \u2192 403: conversion_purchases forbidden')), false);
  assert.equal(snapchatFieldRefusal(e('Snapchat stats: non-JSON response: <html>')), false);
  assert.equal(snapchatFieldRefusal(e('Snapchat stats \u2192 400: bad start_time')), false);
});

await test('a transient stats error is thrown, not answered by importing zero conversions', async () => {
  // The expensive version of this fault: a 503 on page two of a chunk used to
  // record "conversion metrics not available", drop to the narrow set for
  // EVERY remaining chunk, and upsert zeros over purchase figures already
  // stored -- reporting success the whole way.
  let served = 0;
  const inner = fakeSnap({ statsPages: { '2026-12-01': 3 } });
  const good = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('/stats')) {
      served += 1;
      if (served === 2) {
        return { ok: false, status: 503, text: async () => 'upstream unavailable', json: async () => ({}) };
      }
    }
    return good(url, opts);
  };
  await assert.rejects(
    () => fetchSnapchatAdsRows(conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 }),
    /503/,
  );
  assert.ok(inner.length >= 1);
});

await test('a fall mid-chunk discards the pages already read with the rich set', async () => {
  // Snap refuses the rich set only from page two here, which is the shape
  // that matters: page one is already in `rows` carrying real purchases, and
  // the narrow re-read reports the same days with none. The upsert keeps the
  // LAST row for a conflict key (dedupeOnConflictKey), so leaving the rich
  // rows in place hands the database the zeros anyway -- and a reader cannot
  // tell. One field set per chunk, or none.
  let statsSeen = 0;
  const base = fakeSnap({ statsPages: { '2026-12-01': 2 } });
  const good = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/stats') && u.searchParams.get('fields').includes('conversion_purchases')) {
      statsSeen += 1;
      if (statsSeen > 1) {
        return {
          ok: false,
          status: 400,
          text: async () => 'field conversion_purchases is not available',
          json: async () => ({}),
        };
      }
    }
    return good(url, opts);
  };
  const { rows, warning } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 },
  );
  assert.match(String(warning), /conversion metrics not available/i);
  // Two pages, read once each under the narrow set. NOT three, and not one
  // rich row left over beside them.
  assert.equal(rows.length, 2, 'the chunk should hold exactly its pages, read under one field set');
  for (const r of rows) {
    assert.equal(r.spend, 25.5);
    assert.equal(r.conversions, undefined, 'a rich row survived the fall and will be overwritten by a zero');
  }
  assert.ok(base.length >= 1);
});

/** A Supabase stub whose update() fails `failures` times, then succeeds. */
function fakeDb(failures = 0) {
  const writes = [];
  let seen = 0;
  return {
    writes,
    from: () => ({
      update(patch) {
        writes.push(patch);
        return {
          eq: async () => {
            seen += 1;
            return seen <= failures ? { error: { message: 'could not reach the database' } } : { error: null };
          },
        };
      },
    }),
  };
}

await test('a rotated refresh token that cannot be stored fails the run, after retries', async () => {
  // The quiet version of this fault is the expensive one: the run holds a
  // fresh access token, so it finishes and reports success, while the row
  // keeps a refresh token Snap may no longer honour. Nothing is wrong until
  // the NEXT run cannot refresh at all and the customer is told to reconnect.
  const db = fakeDb(99);
  await assert.rejects(
    () => saveRefreshedToken(db, 'conn-1', {
      accessToken: 'fresh', expiresAt: 'later', rotatedRefreshToken: 'rotated', pauseMs: 0,
    }),
    /rotated refresh token/i,
  );
  assert.equal(db.writes.length, 3, 'a rotation is worth retrying');
  assert.equal(db.writes[0].refresh_token, 'rotated');

  // And it settles as soon as one write lands.
  const flaky = fakeDb(1);
  const out = await saveRefreshedToken(flaky, 'conn-1', {
    accessToken: 'fresh', expiresAt: 'later', rotatedRefreshToken: 'rotated', pauseMs: 0,
  });
  assert.deepEqual(out, { saved: true, attempts: 2 });
});

await test('a failed ACCESS-token write is logged, not fatal, and never nulls the refresh token', async () => {
  // Every run mints its own access token, so losing this write costs one
  // extra refresh call -- failing a whole import over it would be worse than
  // the fault. The stored refresh token must be left exactly as it was: Snap
  // did not rotate it, and writing a null would destroy the connection.
  const db = fakeDb(99);
  const errs = [];
  const realError = console.error;
  console.error = (m) => errs.push(String(m));
  try {
    const out = await saveRefreshedToken(db, 'conn-1', {
      accessToken: 'fresh', expiresAt: 'later', pauseMs: 0,
    });
    assert.equal(out.saved, false);
  } finally { console.error = realError; }
  assert.equal(db.writes.length, 1, 'an access-token write is not worth three round trips');
  assert.ok(!('refresh_token' in db.writes[0]), 'a null must never be written over the stored refresh token');
  assert.match(errs.join(' '), /refreshed access token/i);
});

await test('the token refresh hands back a rotated refresh token, and never a null one', async () => {
  const bodies = [];
  globalThis.fetch = async (_url, opts) => {
    bodies.push(String(opts.body));
    const body = { access_token: 'fresh', expires_in: 3600, refresh_token: 'rotated' };
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
  };
  const out = await refreshSnapchatAccessToken(
    { SNAPCHAT_CLIENT_ID: 'cid', SNAPCHAT_CLIENT_SECRET: 'sec' }, 'stored-refresh',
  );
  assert.equal(out.accessToken, 'fresh');
  assert.equal(out.refreshToken, 'rotated');
  assert.match(bodies[0], /grant_type=refresh_token/);
  assert.match(bodies[0], /refresh_token=stored-refresh/);

  globalThis.fetch = async () => {
    const body = { access_token: 'fresh2', expires_in: 3600 };
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
  };
  const out2 = await refreshSnapchatAccessToken(
    { SNAPCHAT_CLIENT_ID: 'cid', SNAPCHAT_CLIENT_SECRET: 'sec' }, 'stored-refresh',
  );
  // Null, not '' and not the stored one echoed back: the caller writes the
  // refresh token only when there IS a new one, and must be able to tell.
  assert.equal(out2.refreshToken, null);

  await assert.rejects(() => refreshSnapchatAccessToken({}, 'r'), /SNAPCHAT_CLIENT_ID/);
});

/* A LIVE ACCOUNT MUST NOT IMPORT AS ZERO ROWS AND REPORT SUCCESS.
 *
 * `breakdown=campaign` makes Snap answer with one entry for the ad ACCOUNT
 * whose `timeseries_stat` has no `timeseries`, and hang each campaign's series
 * off `breakdown_stats.campaign[]`. Reading only `stat.timeseries` found
 * nothing on every page while `request_status` said SUCCESS -- exactly the
 * shape of a bug that cannot be seen: no error, no retry, a cheerful toast,
 * and a real Snapchat account stored as nothing (Blake, 2026-12-15).
 *
 * Both shapes are read, because the breakdown is a parameter, and the entity
 * id comes from whichever carried the series -- the campaign under a
 * breakdown, the account without one. */
await test('a breakdown answer yields the campaign’s days, not nothing', async () => {
  fakeSnap();
  const { rows } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-03-01', endDate: '2026-03-01' }, { pauseMs: 0 },
  );
  assert.equal(rows.length, 1, 'the campaign\u2019s day is read, not dropped');
  assert.equal(rows[0].campaignId, 'c-1',
    'the id comes from the breakdown entity, not from the ad account wrapper');
  assert.equal(rows[0].campaignName, 'Spring drop');
  assert.equal(rows[0].day, '2026-03-01');
  assert.equal(rows[0].spend, 25.5);
});

await test('an answer with no breakdown keeps working, and is the account’s own series', async () => {
  // The same fetcher, asked the way a caller without a breakdown would be
  // answered: one stat for the account, carrying its own timeseries.
  const calls = fakeSnap();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/stats')) u.searchParams.delete('breakdown');
    return realFetch(u.toString(), opts);
  };
  const { rows } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-03-01', endDate: '2026-03-01' }, { pauseMs: 0 },
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].campaignId, 'aa-0001', 'without a breakdown the series is the account’s own');
  assert.ok(calls.some((c) => c.kind === 'stats'));
});

/* Snap's own verdict arrives WITH HTTP 200, so nothing throws on it.
 * Unread, a refused request parsed as an answer with no days in it and the
 * connection was stamped ok -- the same silent zero, by a second route. */
await test('a refusal Snap sends with HTTP 200 fails the sync rather than importing nothing', async () => {
  fakeSnap({ requestStatus: 'ERROR' });
  await assert.rejects(
    () => fetchSnapchatAdsRows(conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 }),
    /request_status ERROR/,
  );
});

await test('one refused entry of an otherwise fine answer is not read as no days', async () => {
  fakeSnap({ subStatus: 'ERROR' });
  await assert.rejects(
    () => fetchSnapchatAdsRows(conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 }),
    /sub_request_status ERROR/,
  );
});

await test('a breakdown that carries no days falls back to the account’s own series', async () => {
  fakeSnap({ emptyBreakdown: true });
  const { rows } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 },
  );
  assert.equal(rows.length, 1, 'the days are found, not skipped because a breakdown key existed');
  assert.equal(rows[0].campaignId, 'aa-0001');
  assert.equal(rows[0].spend, 25.5);
});

await test('a tail page with no campaign days does not add the account\'s own rows beside page 1\'s', async () => {
  // Snap pages the stats answer at limit=200. An account with more than 200
  // campaigns can answer page 1 with real per-campaign days and the next page
  // with campaigns that had no delivery in the chunk -- and the ad account
  // stat carries its own daily totals. Taken per page, those totals land
  // beside page 1's per-campaign rows for the SAME days under a different
  // row_hash, and anything summing marketing_kpis_daily by account and day
  // counts the spend twice. The fallback is settled once per chunk instead.
  fakeSnap({ statsPages: { '2026-12-01': 2 }, emptyBreakdownTail: true });
  const { rows } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 },
  );
  assert.deepEqual([...new Set(rows.map((r) => r.campaignId))], ['c-1'],
    'the ad account id must not appear as a campaign beside the real campaigns');
  assert.equal(rows.filter((r) => r.day === '2026-12-01').length, 1,
    'one row for that day, not the campaign row plus the account total');
});

await test("every mutation in this file is in the CI gate's list, and nothing else is", async () => {
  // The two lists were duplicated with nothing asserting they match, which is
  // the same shape of hole this suite's all-patterns loop closes: a mutation
  // added here and missing from the workflow looks tested and is not. The
  // workflow is the gate, so the workflow is read.
  const wf = fs.readFileSync(
    new URL('../../.github/workflows/sync-tests.yml', import.meta.url), 'utf8',
  );
  const line = wf.split('\n')
    .find((l) => l.trim().startsWith('for m in') && l.includes('micros'));
  assert.ok(line, "the workflow's Snapchat mutation loop was not found");
  const inCi = line.slice(line.indexOf('for m in') + 'for m in'.length)
    .split(';')[0].trim().split(/\s+/);
  assert.deepEqual([...inCi].sort(), [...MUTATIONS].sort(),
    'the workflow loop and this file\'s MUTATIONS must name the same mutations');
});

await test('a conversion-field refusal sent with HTTP 200 falls to the narrower set, not to failure', async () => {
  // request_status is checked after the catch, so snapchatFieldRefusal -- which
  // answers a 4xx only -- can never see a refusal Snap delivers as 200. Without
  // the explicit fall, the first account answered that way would go from
  // importing spend and delivery without purchases to importing nothing.
  fakeSnap({ refuseConversions: true, refuseAs200: true });
  const { rows, warning } = await fetchSnapchatAdsRows(
    conn(), { startDate: '2026-12-01', endDate: '2026-12-01' }, { pauseMs: 0 },
  );
  assert.ok(rows.length > 0, 'spend and delivery must still be imported');
  assert.equal(rows[0].conversions, undefined,
    'the narrow field set reports no purchases at all, which the warning explains');
  assert.match(String(warning), /conversion metrics not available/);
});
