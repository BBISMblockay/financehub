/* SILO makes affiliate discount codes in Shopify itself (2026-11-17).
 * supabase/functions/affiliate-invite/shopify-codes.mjs + the
 * create_shopify_codes action of affiliate-invite. No network, no database.
 *   node scripts/tests/affiliate-shopify-codes.test.mjs
 * MUT=<name> applies one deliberate break (see muts) and must make it fail.
 */
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = new URL('../../', import.meta.url);
const DIR = new URL('supabase/functions/affiliate-invite/', ROOT);
const MUT = process.env.MUT || '';
const muts = {
  // A code that already exists in Shopify is made again instead of adopted.
  // An imported code live as another app's discount: never connected (SILO
  // tries to make its own there); connected but still counted missing next
  // sweep; made with no percent of its own and no program default.
  scnoconnect: ['handler.mjs', "          else if (found && !silos && c.source === 'shopify_discount_code') {", '          else if (false) {'],
  // Any code's clash in a store is connected as the rep's, a SILO-made code's too.
  scconnectany: ['handler.mjs', "          else if (found && !silos && c.source === 'shopify_discount_code') {", '          else if (found && !silos) {'],
  // A connected store is never looked at again, so a deleted app discount keeps counting.
  scconnectmissing: ['handler.mjs', '      const missing = st.stores.filter((conn) => !shopDiscountId(c, shops, conn));', "      const missing = st.stores.filter((conn) => !shopDiscountId(c, shops, conn) && !shops.get(String(conn.shop_domain || '').toLowerCase())?.brand_discount_id);"],
  // An expired or scheduled app discount is counted as live.
  scconnectinactive: ['handler.mjs', "            if (found.shopify_status !== 'ACTIVE') {", '            if (false) {'],
  // A stale connection survives SILO making its own code there.
  scunlinkkept: ['handler.mjs', '        const unlink = prevBrand ? { brand_discount_id: null } : {};', '        const unlink = {};'],
  scnoprogpct: ['handler.mjs', "const pct = Number(c.discount_percent) > 0 ? c.discount_percent : caches.progs.get(c.program_id)?.default_discount_percent;", 'const pct = c.discount_percent;'],
  scnoadopt: ['shopify-codes.mjs', '  if (existing) return { id: existing, adopted: true };\n', ''],
  // The scope is taken on trust: every store is treated as able to make codes.
  scnoscope: ['shopify-codes.mjs', '  return handles.includes(CODE_SCOPE);', '  return true;'],
  // Activation no longer requires the code to still be pending.
  scnotpending: ['handler.mjs', ".eq('id', c.id).eq('company_entity_id', co).eq('status', 'pending').select('id');", ".eq('id', c.id).eq('company_entity_id', co).select('id');"],
  // Several stores and no pick: SILO guesses the first.
  scguess: ['shopify-codes.mjs', '  return live.length === 1 ? live[0] : null;', '  return live[0] || null;'],
  // The sweep (every company) opens to anyone.
  scsweepopen: ['handler.mjs', '      if (codeId || sweep) {', '      if (true) {'],
  // The staff path ignores the caller's company.
  scanyco: ['handler.mjs', 'const results = await createShopifyCodes({ company, codeIds:', 'const results = await createShopifyCodes({ company: null, codeIds:'],
  // A store's own app is never asked again with a fresh token.
  scnoremint: ['handler.mjs', "if (!ok && conn.auth_method === 'client_credentials') {", 'if (false) {'],
  // The sweep re-reads the first page instead of walking on.
  scfirstpage: ['handler.mjs', '      after = data[data.length - 1];', '      after = null;'],
  // The sweep never says where it stopped.
  scnonext: ['handler.mjs', '    results.next = next;\n', ''],
  // A code is made in a store the program's links do not open.
  scwrongstore: ['handler.mjs', 'if (!several && !storeMatches(program, conn)) {', 'if (false) {'],
  // End dates are inclusive of the whole last day.
  // (Repaired 2026-12-03: the line carries the adopted window now, so the old
  // pattern had stopped matching and the rule was untested.)
  scendday: ['shopify-codes.mjs', 'const endsAt = code.ends_on ? secondBefore(nextDay(code.ends_on))', 'const endsAt = code.ends_on ? secondBefore(code.ends_on)'],
  // Any discount with the same text is adopted, a store promo included.
  scadoptany: ['shopify-codes.mjs', "if (d.__typename === 'DiscountCodeBasic' && String(d.title || '').startsWith(SILO_TITLE)) return node.id;", 'return node.id;'],
  // Seeding: any near match counts as the product; the claim is marked whatever its state; every sweep page makes seeds.
  scseednear: ['shopify-codes.mjs', '.find((n) => n?.handle === handle)', '.find(Boolean)'],
  scseedstate: ['handler.mjs', ".eq('id', c.id).eq('company_entity_id', co).eq('state', 'approved').select('id');", ".eq('id', c.id).eq('company_entity_id', co).select('id');"],
  scseedpages: ['handler.mjs', 'if (sweep && !peek.after) results.push', 'if (sweep) results.push'],
  scearnagain: ['handler.mjs', 'const fresh = list.filter((r) => !after || r.created_at > after);', 'const fresh = list;'],
  scearnanon: ['handler.mjs', 'if (isService && !codeId) {', 'if (!codeId || codeId) {'],
  // Ending a code: any company's code; a failure recorded as off; a code with no Shopify id sent anyway.
  scendanyco: ['handler.mjs', ".eq('company_entity_id', company).eq('status', 'retired').in('id', ids);", ".eq('status', 'retired').in('id', ids);"],
  scendcut: ['handler.mjs', "        if (ids.length > 25) return reply({ error: 'At most 25 codes at a time.' }, 400);", ''],
  scendmissing: ['handler.mjs', "        for (const id of ids) if (!seen.has(id)) results.push(", "        for (const id of []) if (!seen.has(id)) results.push("],
  scendfailok: ['handler.mjs', "const done = status === 'ended' || status === 'gone';", "const done = true;"],
  // Pausing: any company's code; a refusal recorded as paused; the window a
  // resume cleared never restored; a code made for a paused affiliate left on.
  scpauseanyco: ['handler.mjs', ".eq('company_entity_id', company).eq('status', 'active').in('id', ids);", ".eq('status', 'active').in('id', ids);"],
  scpausefailok: ['handler.mjs', "const done = r.status === (on ? 'resumed' : 'paused');", 'const done = true;'],
  // An adopted code resumed with SILO's commission dates instead of the
  // brand's own window: their start is moved and their expiry erased.
  scadoptwindow: ['shopify-codes.mjs', 'const startsAt = code.adopted_starts_at ? instant(code.adopted_starts_at) : dayStartIso(code.starts_on, tz);', 'const startsAt = dayStartIso(code.starts_on, tz);'],
  scadoptend: ['shopify-codes.mjs', "    : (code.adopted_ends_at ? instant(code.adopted_ends_at) : null);", '    : null;'],
  scnowindow: ['shopify-codes.mjs', '  const upd = (await call(WINDOW_M, { id: gid, basicCodeDiscount: window }))?.discountCodeBasicUpdate;', "  const upd = { codeDiscountNode: { id: gid }, userErrors: [] };"],
  scpausednewcode: ['handler.mjs', "        if (a?.status === 'paused') {", '        if (false) {'],
  // A resume that activated but could not restore the window leaves the code
  // on; and a row carrying an error is trusted as if the last try had landed.
  scnocompensate: ['shopify-codes.mjs', '  try { await deactivate(conn, gid, fetchImpl); }\n', '  try { if (false) await deactivate(conn, gid, fetchImpl); }\n'],
  scstaleok: ['handler.mjs', 'if (on !== pausedNow && !c.shopify_pause_error) {', 'if (on !== pausedNow) {'],
  scleftonpaused: ['handler.mjs', '...(r.leftOn ? { shopify_paused_at: null } : {}), ', ''],
  // The retry guard reads a column the SELECT forgot, so it never bites.
  scnoerrcol: ['handler.mjs', 'shopify_paused_at, shopify_pause_error, shopify_ended_at', 'shopify_paused_at, shopify_ended_at'],
  // Scheduled pauses and resumes: a date that fires before its day; the day
  // read in UTC rather than the company's zone; a date that is never cleared,
  // so it fires again; a window wholly in the past switched off and on for
  // nothing; the status guard dropped, so a person's own press is overwritten;
  // the two-hourly run opened to anyone; and one affiliate's pause switching
  // every affiliate's codes.
  scschedearly: ['handler.mjs', 'const pauseDue = Boolean(a.pause_on) && String(a.pause_on) <= today;', 'const pauseDue = Boolean(a.pause_on);'],
  scschedutc: ['handler.mjs', 'const today = localDay(now(), tz);', "const today = localDay(now(), 'UTC');"],
  scschednoclear: ['handler.mjs', 'if (pauseDue) clear.pause_on = null;', 'if (false) clear.pause_on = null;'],
  scschedpastwindow: ['handler.mjs', "const to = a.status === 'active' && pauseDue && !resumeDue ? 'paused'", "const to = a.status === 'active' && pauseDue ? 'paused'"],
  scschedrace: ['handler.mjs', ".eq('id', a.id).eq('company_entity_id', a.company_entity_id).eq('status', a.status)", ".eq('id', a.id).eq('company_entity_id', a.company_entity_id)"],
  scschedopen: ['handler.mjs', "      if (!isService) return reply({ error: 'Unauthorized' }, 401);\n      try { return reply(await applyCodeSchedules", "      if (false) return reply({ error: 'Unauthorized' }, 401);\n      try { return reply(await applyCodeSchedules"],
  // Review cycle 1 of #1481: a timezone that could not be read standing in as
  // UTC; the date consumed before the codes are known to be readable; and the
  // write guarded on the status alone, so a date edited in between is lost.
  scschedtzguess: ['handler.mjs', '      if (error || !data) return null;', "      if (error || !data) return 'UTC';"],
  scschedcodeslate: ['handler.mjs', "        if (cErr) { results.push({ ...out, moved: 'nothing', status: 'codes_unread', reason:", "        if (false) { results.push({ ...out, moved: 'nothing', status: 'codes_unread', reason:"],
  scscheddateguard: ['handler.mjs', "      upd = a.pause_on ? upd.eq('pause_on', a.pause_on) : upd.is('pause_on', null);\n", ''],
  scschedanyaff: ['handler.mjs', ".eq('company_entity_id', a.company_entity_id).eq('affiliate_id', a.id).eq('status', 'active');", ".eq('company_entity_id', a.company_entity_id).eq('status', 'active');"],
  // The dates ARE the switch (Blake 2026-12-03): a pause day ignored, so
  // nothing is armed and the run is back to being the only thing that acts; a
  // day already gone armed as though it were ahead; a blackout extending a
  // code past its own end day; and a resume day pulling a code's start EARLIER
  // than the day the brand gave it.
  scwindownosched: ['shopify-codes.mjs', '  if (pauseOn && pauseOn > today) {', '  if (false) {'],
  scwindowpastday: ['shopify-codes.mjs', '  if (pauseOn && pauseOn > today) {', '  if (pauseOn) {'],
  scwindowextend: ['shopify-codes.mjs', 'endsAt: endsAt && endsAt < stop ? endsAt : stop', 'endsAt: stop'],
  scwindowresumeearly: ['shopify-codes.mjs', 'startsAt: startsAt > back ? startsAt : back', 'startsAt: back'],
  // Arming: a cancelled blackout left armed, so the code comes back anyway; a
  // refusal reported as armed; any company's affiliates; an ended affiliate's
  // dates written back into a store; a program this manager was not given;
  // the cap dropped; and the zone guess that would put the dates hours out.
  scarmrevive: ['handler.mjs', '          if (off && !ahead) per.push({ shop: conn.shop_domain, status: await pauseCode(', '          if (false) per.push({ shop: conn.shop_domain, status: await pauseCode('],
  scarmfailok: ['handler.mjs', "            const ok = r.status === 'armed' || r.status === 'paused';", '            const ok = true;'],
  scarmanyco: ['handler.mjs', "'id, program_id, display_name, status, pause_on, resume_on')\n          .eq('company_entity_id', company).in('id', ids);", "'id, program_id, display_name, status, pause_on, resume_on')\n          .in('id', ids);"],
  scarmended: ['handler.mjs', "          if (a.status === 'terminated') { results.push({ ...out, status: 'ended' }); continue; }", '          if (false) { continue; }'],
  scarmscope: ['handler.mjs', '          if (!await allowProgram(a.program_id)) {', '          if (false) {'],
  scarmcut: ['handler.mjs', "        if (ids.length > 25) return reply({ error: 'At most 25 affiliates at a time.' }, 400);", ''],
  scarmtzguess: ['handler.mjs', "      if (!tz) return { status: 'failed', reason: 'This company\\'s timezone could not be read, so the dates were not set in Shopify. Save the schedule again.' };", "      if (!tz) { /* on */ }"],
  // A zone that could not be read, cached as UTC by the store lookup -- which
  // is what silently defeated every later guard against guessing it.
  sctzcacheutc: ['handler.mjs', '      if (tz) tzs.set(co, tz);', "      tzs.set(co, tz || 'UTC');"],
  // A pause no longer arms the resume day with it, and a resume no longer
  // knows about a pause still to come, so each wipes the other's day out.
  // A day on the row beating a press that is happening NOW: the pause leaves
  // the code live until its own pause day, and the resume leaves it off until
  // its own resume day.
  scpausekeepsownday: ['handler.mjs', "codeWindow(c, tz, { resume_on: sched.resume_on, today: localDay(now(), tz) })", 'codeWindow(c, tz, { ...sched, today: localDay(now(), tz) })'],
  // The pause rides on the window write alone, with no deactivate behind it.
  scpausewindowonly: ['handler.mjs', '        const off = await pauseCode(conn, id, fetchImpl);', "        const off = 'paused';"],
  scresumekeepsownday: ['handler.mjs', "fetchImpl, { pause_on: sched.pause_on, today: localDay(now(), tz) })", 'fetchImpl, { ...sched, today: localDay(now(), tz) })'],
  scpausenoarm: ['handler.mjs', "        const ahead = off === 'paused' && tz && sched.resume_on && String(sched.resume_on) > localDay(now(), tz);", '        const ahead = false;'],
  scresumenosched: ['handler.mjs', "const back = await resumeCode(conn, id, c, tz, fetchImpl, { pause_on: sched.pause_on, today: localDay(now(), tz) });", 'const back = await resumeCode(conn, id, c, tz, fetchImpl, {});'],
  scpressnosched: ['handler.mjs', "          const r = await setCodeActive(company, c, on, caches, scheds.get(c.affiliate_id) || {});", '          const r = await setCodeActive(company, c, on, caches, {});'],
  scschednocarry: ['handler.mjs', "        const r = await setCodeActive(a.company_entity_id, c, on, caches, { pause_on: pauseDue ? null : a.pause_on, resume_on: resumeDue ? null : a.resume_on });", '        const r = await setCodeActive(a.company_entity_id, c, on, caches, {});'],
  // Review cycle 1 of #1483: a new code made without its affiliate's schedule,
  // so it is born live and usable through a blackout already saved; and a
  // schedule read that failed, taken as "nobody has one", which lets a Resume
  // erase a pause day already armed in the store.
  scnewcodenosched: ['handler.mjs', "const per = await makeEverywhere(co, c, st, { tz: tzOf(co), sched: schedOf(co), affiliate: a?.display_name });", "const per = await makeEverywhere(co, c, st, { tz: tzOf(co), sched: {}, affiliate: a?.display_name });"],
  // Review cycle 2 of #1483: a code made or adopted while a blackout is
  // already saved is left with the wrong window in the store -- for a paused
  // affiliate the deactivation eats the resume day it was just given.
  scnoalignnew: ['handler.mjs', '        if (a?.pause_on || a?.resume_on) {\n          const r = await alignCode(', '        if (false) {\n          const r = await alignCode('],
  scschedreaderr: ['handler.mjs', "      .select('id, pause_on, resume_on').eq('company_entity_id', co).in('id', ids);\n    if (error) throw new Error(error.message);", "      .select('id, pause_on, resume_on').eq('company_entity_id', co).in('id', ids);"],
  // A code SILO picked itself is left waiting instead of taking the next free text.
  scnorename: ['handler.mjs', "if (kind === 'taken' && !c.created_by && !per.some((x) => x.id) && renames < 3) {", 'if (false) {'],
  // SEVERAL STORES (2026-12-03). Only the first store gets the code, so the
  // retail store's checkout never takes it; a ticked store with no connection
  // is dropped instead of named; a pause or an end reported as done although
  // one store refused, which leaves a code live at that store's checkout
  // while SILO says it is off; a per-store read that failed treated as "no
  // stores"; the stores a live code is missing from never filled in; a code
  // TAKEN OVER from the brand created in their other store rather than
  // adopted there; and the code's own id used as though it were every
  // store's, so one store's discount is switched for all of them.
  // (scpauseallok / scendallok repaired 2026-12-04: both lines gained
  // 'removed' in #1507, so the old patterns matched nothing and neither was in CI.)
  scstoresone: ['shopify-codes.mjs', '  return { stores, missing, explicit: true };', '  return { stores: stores.slice(0, 1), missing, explicit: true };'],
  scstoremissingdrop: ['handler.mjs', "    const problems = missing.map((d) => ({ shop_domain: d, status: 'no_store',", "    const problems = [].map((d) => ({ shop_domain: d, status: 'no_store',"],
  scpauseallok: ['handler.mjs', "    const bad = acted.filter((p) => p.status !== want && p.status !== 'gone' && p.status !== 'removed');", '    const bad = [];'],
  scendallok: ['handler.mjs', "      const bad = acted.filter((p) => !['ended', 'gone', 'removed'].includes(p.status));", '      const bad = [];'],
  scshopsguess: ['handler.mjs', "eq('code_id', codeId);\n    if (error) throw new Error(error.message);", "eq('code_id', codeId);"],
  scnofill: ['handler.mjs', '      const filled = await fillCodeStores({ company, codeIds, caches, max: pages > 1 ? 50 : 25 });', '      const filled = [];'],
  scadoptcreate: ['handler.mjs', '          if (c.adopted_at) {\n            const found = await lookupCode', '          if (false) {\n            const found = await lookupCode'],
  sclegacyany: ['handler.mjs', '    return row ? row.shopify_discount_id || null : null;', '    return row ? row.shopify_discount_id || null : c.shopify_discount_id || null;'],
  // The store the brand stopped selling through (Blake's review of #1504).
  scdropskip: ['handler.mjs', "      per.push(...await offDropped(co, c, st, shops, caches));\n      for (const p of st.problems) per.push({ shop: p.shop_domain, status: p.status, reason: p.reason });\n      return aggregateActive(per, on);", "      for (const p of st.problems) per.push({ shop: p.shop_domain, status: p.status, reason: p.reason });\n      return aggregateActive(per, on);"],
  scdropnosweep: ['handler.mjs', '      const dropped = droppedStores(st, shops, caches, co);', '      const dropped = [];'],
  scdropquiet: ['handler.mjs', "        per.push({ shop: d.shop, status: 'failed', reason });\n        continue;\n      }\n      const r = await readyStore", "        per.push({ shop: d.shop, status: 'removed' });\n        continue;\n      }\n      const r = await readyStore"],
  scdropdone: ['handler.mjs', "        const reason = String(e?.message || 'failed').slice(0, 240);\n        await saveCodeShop(co, c.id, d.shop, { shopify_end_error: reason });\n        per.push({ shop: d.shop, status: 'failed', reason });", "        await saveCodeShop(co, c.id, d.shop, { shopify_ended_at: now().toISOString() });\n        per.push({ shop: d.shop, status: 'removed' });"],
  scdropagain: ['handler.mjs', '      if (keep.has(shop) || !row.shopify_discount_id || row.shopify_ended_at) continue;', '      if (keep.has(shop) || !row.shopify_discount_id) continue;'],
  scnoback: ['handler.mjs', '        return Boolean(row?.shopify_discount_id && row.shopify_ended_at);', '        return false;'],
  // The sweep back to reading the NEWEST codes only: a company with more
  // live codes than one run reads never has its older ones looked at.
  scsweepnewest: ['handler.mjs', "      .order('stores_checked_at', { ascending: true, nullsFirst: true })\n      .order('created_at', { ascending: false })", "      .order('created_at', { ascending: false })"],
  // The cursor never written, so every run reads the same window.
  scnostamp: ['handler.mjs', "      const { error: stampErr } = await service.from('affiliate_codes')\n        .update({ stores_checked_at: now().toISOString() }).in('id', examined);\n      if (stampErr) console.error('[affiliate-invite] code stores cursor', stampErr.message);", '      void examined;'],
  // A code the run did not finish stamped as though it had been looked at.
  scstampunfinished: ['handler.mjs', '      if (spent < max) examined.push(c.id);', '      examined.push(c.id);'],
  scbackpaused: ['handler.mjs', "        if (['paused', 'terminated'].includes(a?.status) || c.paused_at) {\n          await saveCodeShop(co, c.id, conn.shop_domain, { shopify_ended_at: null, shopify_end_error: null, shopify_paused_at: now().toISOString() });\n          results.push({ ...out, status: 'paused' });\n          continue;\n        }", '        if (false) { /* no exception for a paused rep */ }'],
  // The 2026-12-04 audit. An older code in a two-store program is never
  // matched to the store it was made in, so Pause switches nothing; the
  // match accepts ANY discount with that text, so another store's discount
  // id is sent to the wrong store; a switch-off that failed is never tried
  // again; the retry switches off a rep who is NOT paused; and a retired
  // code a store never switched off is left live for good.
  scnoheal: ['handler.mjs', "    if (shops.size || !c.shopify_discount_id || !c.code) return null;", '    if (true) return null;'],
  // Review of #1509: only today's ticked stores are asked, so a code made in
  // a store since unticked is never found; and a store that could not be
  // asked is treated as "not there", so the code is made a second time.
  schealticked: ['handler.mjs', "    const others = (caches.conns.get(co) || []).filter((x) => x.shop_domain && x.is_active !== false && !ticked.has(lower(x.shop_domain)));", '    const others = [];'],
  // The connection is read without its refresh token, so an expired one-hour
  // token is sent as it is and the store that holds the code refuses it.
  scnorefreshcols: ['handler.mjs', "access_token, api_version, auth_method, token_expires_at, refresh_token, refresh_token_expires_at, oauth_app')", "access_token, api_version, auth_method, token_expires_at')"],
  schealguess: ['handler.mjs', "    if (silent.length) {\n      return { status: 'unknown'", "    if (false) {\n      return { status: 'unknown'"],
  schealany: ['handler.mjs', "        if (!found || found.shopify_discount_id !== c.shopify_discount_id) continue;", '        if (!found) continue;'],
  scnooffretry: ['handler.mjs', "      const owedOff = offNow\n", '      const owedOff = false\n'],
  scoffactive: ['handler.mjs', "      const offNow = Boolean(c.paused_at) || (rep && ['paused', 'terminated'].includes(rep.status));", '      const offNow = Boolean(rep);'],
  // 20261217223500: a code paused on its own is off everywhere, like a paused
  // rep's, and a re-ticked store does not bring it back.
  sccodepausedsweep: ['handler.mjs', "      const offNow = Boolean(c.paused_at) || (rep && ['paused', 'terminated'].includes(rep.status));",
    "      const offNow = (rep && ['paused', 'terminated'].includes(rep.status));"],
  sccodepausedback: ['handler.mjs', "        if (['paused', 'terminated'].includes(a?.status) || c.paused_at) {\n          await saveCodeShop(co, c.id, conn.shop_domain, { shopify_ended_at: null, shopify_end_error: null, shopify_paused_at: now().toISOString() });",
    "        if (['paused', 'terminated'].includes(a?.status)) {\n          await saveCodeShop(co, c.id, conn.shop_domain, { shopify_ended_at: null, shopify_end_error: null, shopify_paused_at: now().toISOString() });"],
  // 20261217223500: a future start would bring an independently paused code
  // back on the rep's resume day.
  sccodepausedarm: ['handler.mjs', "        const ahead = off === 'paused' && !c.paused_at && tz", "        const ahead = off === 'paused' && tz"],
  sccodepausedalign: ['handler.mjs', "            if (c.paused_at) { out.codes.push({ code: c.code, status: 'held_paused' }); continue; }\n", ''],
  scnoretiredsweep: ['handler.mjs', "      try { results.push(...await endRetiredCodes({ caches })); }", '      try { /* off */ }'],
  scretiredstaff: ['handler.mjs', "    if (!company && !codeIds?.length && !from) {", '    if (!codeIds?.length && !from) {'],
};
if (MUT && !muts[MUT]) throw new Error(`unknown mutation ${MUT}`);

async function load(file) {
  const m = muts[MUT];
  if (!m) return import(new URL(file, DIR));
  const tmp = await mkdtemp(join(tmpdir(), 'scodes-'));
  await cp(fileURLToPath(DIR), tmp, { recursive: true });
  const target = join(tmp, m[0]);
  const src = await readFile(target, 'utf8');
  assert.ok(src.includes(m[1]), `mutation ${MUT}: pattern not found`);
  await writeFile(target, src.split(m[1]).join(m[2]));
  return import(pathToFileURL(join(tmp, file)).href);
}
const L = await load('shopify-codes.mjs');
const H = await load('handler.mjs');
const { createInviteHandler, SCHEDULE_PAGE } = H;

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e); process.exit(1); }
};

// ── Shopify fake ───────────────────────────────────────────────────────────
function fakeShopify({ primary = 'www.brand.com', scopes = ['read_orders', 'write_discounts'], existing = {}, refuse = null, status = 200, taken = false, products = { 'blue-hat': 'gid://shopify/Product/5' }, endErr = null, actErr = null, winErr = null, madeId = 'gid://shopify/DiscountCodeNode/55', myshopify = 'brand.myshopify.com' } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const q = body.query;
    calls.push({ url, op: /SiloScopes/.test(q) ? 'scopes' : /SiloFindCode/.test(q) ? 'find' : /SiloAdoptCode/.test(q) ? 'adopt' : /SiloCreateCode/.test(q) ? 'create' : /SiloProduct/.test(q) ? 'product' : /SiloEndCode/.test(q) ? 'end' : /SiloActivateCode/.test(q) ? 'activate' : /SiloCodeWindow/.test(q) ? 'window' : 'other', vars: body.variables, token: init.headers['X-Shopify-Access-Token'] });
    if (status !== 200) return new Response('{"errors":"nope"}', { status });
    const last = calls[calls.length - 1];
    if (last.op === 'scopes') return Response.json({ data: { currentAppInstallation: { accessScopes: scopes.map((h) => ({ handle: h })) }, shop: { myshopifyDomain: myshopify, primaryDomain: { host: primary } } } });
    if (last.op === 'find') {
      // A string is a discount SILO made ("Affiliate: ..."); { id, title } is anyone else's.
      const e = existing[body.variables.code];
      const node = !e ? null : typeof e === 'string'
        ? { id: e, codeDiscount: { __typename: 'DiscountCodeBasic', title: 'Affiliate: Pat' } }
        : { id: e.id, codeDiscount: { __typename: e.type || 'DiscountCodeBasic', title: e.title } };
      return Response.json({ data: { codeDiscountNodeByCode: node } });
    }
    // What the store says about an existing code (adoption: read only).
    if (last.op === 'adopt') {
      const e = existing[body.variables.code];
      if (!e) return Response.json({ data: { codeDiscountNodeByCode: null } });
      const basic = { __typename: 'DiscountCodeBasic', title: 'Affiliate: Pat', status: 'ACTIVE',
        startsAt: '2026-11-01T00:00:00Z', endsAt: null, codes: { nodes: [{ code: body.variables.code }] },
        customerGets: { value: { __typename: 'DiscountPercentage', percentage: 0.1 } } };
      const node = typeof e === 'string' ? { id: e, codeDiscount: basic }
        : { id: e.id, codeDiscount: { ...basic, __typename: e.type || 'DiscountCodeBasic', title: e.title, status: e.status || 'ACTIVE' } };
      return Response.json({ data: { codeDiscountNodeByCode: node } });
    }
    if (last.op === 'product') {
      // Shopify's search is loose: it can return a near match, which must not count.
      const h = /^handle:'(.*)'$/.exec(body.variables.q)?.[1];
      const nodes = Object.entries(products).filter(([k]) => k.startsWith(h || '\u0000')).map(([handle, id]) => ({ id, handle }));
      return Response.json({ data: { products: { nodes } } });
    }
    if (last.op === 'activate') {
      if (actErr) return Response.json({ data: { discountCodeActivate: { codeDiscountNode: null, userErrors: [{ field: ['id'], code: actErr.code, message: actErr.message }] } } });
      return Response.json({ data: { discountCodeActivate: { codeDiscountNode: { id: body.variables.id }, userErrors: [] } } });
    }
    if (last.op === 'window') {
      if (winErr) return Response.json({ data: { discountCodeBasicUpdate: { codeDiscountNode: null, userErrors: [{ field: ['id'], code: winErr.code, message: winErr.message }] } } });
      return Response.json({ data: { discountCodeBasicUpdate: { codeDiscountNode: { id: body.variables.id }, userErrors: [] } } });
    }
    if (last.op === 'end') {
      if (endErr) return Response.json({ data: { discountCodeDeactivate: { codeDiscountNode: null, userErrors: [{ field: ['id'], code: endErr.code, message: endErr.message }] } } });
      return Response.json({ data: { discountCodeDeactivate: { codeDiscountNode: { id: body.variables.id }, userErrors: [] } } });
    }
    if (last.op === 'create') {
      if (refuse) return Response.json({ data: { discountCodeBasicCreate: { codeDiscountNode: null, userErrors: [{ field: ['code'], code: 'INVALID', message: refuse }] } } });
      if (taken) { existing[body.variables.basicCodeDiscount.code] = 'gid://shopify/DiscountCodeNode/77'; return Response.json({ data: { discountCodeBasicCreate: { codeDiscountNode: null, userErrors: [{ field: ['code'], code: 'TAKEN', message: 'Code must be unique.' }] } } }); }
      existing[body.variables.basicCodeDiscount.code] = madeId;
      return Response.json({ data: { discountCodeBasicCreate: { codeDiscountNode: { id: madeId }, userErrors: [] } } });
    }
    return Response.json({ data: {} });
  };
  return { calls, fetchImpl };
}
const CONN = { id: 'conn1', shop_domain: 'brand.myshopify.com', is_active: true, access_token: 'shpat_x', api_version: '2025-01' };
// A brand's retail Shopify: its own store, its own discounts, its own POS.
const RETAIL = { id: 'conn2', shop_domain: 'retail.myshopify.com', is_active: true, access_token: 'shpat_r', api_version: '2025-01' };

/**
 * Several stores at once, each answering for itself: the code is a different
 * discount in each one, and a store can refuse on its own.
 */
function fakeShops(cfgs) {
  const shops = Object.fromEntries(Object.entries(cfgs).map(([d, c]) => [d, fakeShopify({ myshopify: d, primary: 'www.brand.com', ...c })]));
  const calls = [];
  const fetchImpl = async (url, init) => {
    const host = new URL(url).host;
    const s = shops[host];
    assert.ok(s, `no fake store for ${host}`);
    const before = s.calls.length;
    const res = await s.fetchImpl(url, init);
    for (const c of s.calls.slice(before)) calls.push({ ...c, shop: host });
    return res;
  };
  return { shops, calls, fetchImpl };
}

await test('the store: the program\'s pick, then a myshopify store address, then the only store; never a guess', () => {
  const a = { ...CONN, id: 'a', shop_domain: 'a.myshopify.com' };
  const b = { ...CONN, id: 'b', shop_domain: 'b.myshopify.com' };
  assert.equal(L.pickConnection({ shop_domains: ['B.myshopify.com'] }, [a, b])?.id, 'b');
  assert.equal(L.pickConnection({ shop_domains: ['a.myshopify.com', 'b.myshopify.com'] }, [a, b]), null, 'two picked: ask');
  assert.equal(L.pickConnection({ store_url: 'https://a.myshopify.com' }, [a, b])?.id, 'a');
  assert.equal(L.pickConnection({ store_url: 'https://brand.com' }, [a, b]), null, 'several stores and no pick: never a guess');
  assert.equal(L.pickConnection({ store_url: 'https://brand.com' }, [a])?.id, 'a', 'the only store');
  assert.equal(L.pickConnection({}, [{ ...a, is_active: false }, b])?.id, 'b', 'an inactive store does not count');
  assert.equal(L.pickConnection({ shop_domains: ['c.myshopify.com'] }, [a, b]), null, 'a picked store that is not connected');
});

await test('dates: the company\'s own day, the whole last day included', () => {
  assert.equal(L.dayStartIso('2026-11-17', 'America/Los_Angeles'), '2026-11-17T08:00:00.000Z');
  assert.equal(L.dayStartIso('2026-07-01', 'America/Los_Angeles'), '2026-07-01T07:00:00.000Z');
  assert.equal(L.dayStartIso('2026-03-08', 'America/Los_Angeles'), '2026-03-08T08:00:00.000Z', 'the day the clocks change');
  assert.equal(L.dayStartIso('2026-11-17', 'Europe/Berlin'), '2026-11-16T23:00:00.000Z');
  assert.equal(L.dayStartIso('2026-11-17', null), '2026-11-17T00:00:00.000Z');
  const i = L.discountInput({ code: ' PAT10 ', discount_percent: 15, starts_on: '2026-11-17', ends_on: '2026-11-30', affiliate: 'Pat' }, 'America/Los_Angeles');
  assert.equal(i.code, 'PAT10');
  assert.equal(i.customerGets.value.percentage, 0.15);
  assert.deepEqual(i.customerGets.items, { all: true });
  assert.deepEqual(i.customerSelection, { all: true });
  assert.equal(i.startsAt, '2026-11-17T08:00:00.000Z');
  assert.equal(i.endsAt, '2026-12-01T07:59:59.000Z', 'ends at the last second of Nov 30, Pacific, so Shopify shows Nov 30');
  assert.equal(i.usageLimit, undefined, 'no usage limit');
  assert.equal(L.discountInput({ code: 'X', discount_percent: 10, starts_on: '2026-11-17', ends_on: null }, 'UTC').endsAt, null, 'open-ended');
  assert.throws(() => L.discountInput({ code: 'X', discount_percent: 0, starts_on: '2026-11-17' }, 'UTC'), /percent/);
});

await test('Shopify: a code that exists is adopted; a new one is made; a race is adopted; a refusal says why', async () => {
  let s = fakeShopify({ existing: { PAT10: 'gid://shopify/DiscountCodeNode/9' } });
  assert.deepEqual(await L.makeCode(CONN, { code: 'PAT10', discount_percent: 10, starts_on: '2026-11-17' }, 'UTC', s.fetchImpl), { id: 'gid://shopify/DiscountCodeNode/9', adopted: true });
  assert.ok(!s.calls.some((c) => c.op === 'create'), 'never made twice');
  s = fakeShopify();
  assert.deepEqual(await L.makeCode(CONN, { code: 'PAT10', discount_percent: 10, starts_on: '2026-11-17' }, 'UTC', s.fetchImpl), { id: 'gid://shopify/DiscountCodeNode/55', adopted: false });
  assert.match(s.calls[0].url, /^https:\/\/brand\.myshopify\.com\/admin\/api\/2025-01\/graphql\.json$/);
  assert.equal(s.calls[0].token, 'shpat_x');
  s = fakeShopify({ taken: true });
  assert.deepEqual(await L.makeCode(CONN, { code: 'PAT10', discount_percent: 10, starts_on: '2026-11-17' }, 'UTC', s.fetchImpl), { id: 'gid://shopify/DiscountCodeNode/77', adopted: true });
  s = fakeShopify({ refuse: 'Code is too long' });
  await assert.rejects(L.makeCode(CONN, { code: 'PAT10', discount_percent: 10, starts_on: '2026-11-17' }, 'UTC', s.fetchImpl), /too long/);
});

await test('Shopify: another discount with the same text (a promo) is never adopted', async () => {
  const s = fakeShopify({ existing: { PAT10: { id: 'gid://shopify/DiscountCodeNode/1', title: 'Black Friday' } } });
  await assert.rejects(L.makeCode(CONN, { code: 'PAT10', discount_percent: 10, starts_on: '2026-11-17' }, 'UTC', s.fetchImpl), (e) => e.kind === 'taken');
  assert.ok(!s.calls.some((c) => c.op === 'create'), 'nothing made over it');
});

await test('scope: asked of Shopify; missing write_discounts or a 403 means reconnect', async () => {
  assert.equal(await L.canMakeCodes(CONN, fakeShopify().fetchImpl), true);
  assert.equal(await L.canMakeCodes(CONN, fakeShopify({ scopes: ['read_orders', 'read_discounts'] }).fetchImpl), false);
  await assert.rejects(L.canMakeCodes(CONN, fakeShopify({ status: 403 }).fetchImpl), (e) => e.kind === 'needs_scope');
});

// ── Handler ───────────────────────────────────────────────────────────────
const CO = '3f000000-0000-4000-8000-000000000001';
const OTHER = '3f000000-0000-4000-8000-0000000000ff';
const PROG = '3f000000-0000-4000-8000-000000000002';
const CODE = '3f000000-0000-4000-8000-000000000009';
// A program that sells through BOTH stores: the online store its links open,
// and the retail store with its own Shopify and its own POS.
// PostgREST's ORDER BY: every key the query asked for, in order, with its
// own direction and NULL placement, then the id so a tie is deterministic.
function orderBy(keys) {
  const ks = (keys || []).length ? keys : [{ k: 'created_at', asc: true, nullsFirst: false }];
  return (x, y) => {
    for (const { k, asc, nullsFirst } of ks) {
      const a = x[k] ?? null; const b2 = y[k] ?? null;
      if (a === null && b2 === null) continue;
      if (a === null) return nullsFirst ? -1 : 1;
      if (b2 === null) return nullsFirst ? 1 : -1;
      if (a === b2) continue;
      return (a < b2 ? -1 : 1) * (asc ? 1 : -1);
    }
    return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
  };
}

const TWO_STORES = { id: PROG, store_url: 'https://brand.myshopify.com', shop_domains: ['brand.myshopify.com', 'retail.myshopify.com'] };
function fakeService({ codes, seeds = [], ledger = [], sentEarnings = [], conns = [CONN], program = { id: PROG, store_url: 'https://brand.myshopify.com', shop_domains: ['brand.myshopify.com'] }, stillPending = true, affiliateStatus = 'active', schedule = null, raceOn = null, editOn = null, tzError = false, codesError = false, affiliates = null, affSched = {}, schedError = false, shops = null, shopsError = false, backfilled = true } = {}) {
  const log = [];
  // 20261204050000 gave every older code in a ONE-store program its own
  // per-store record, and the handler now reads nothing else (review of
  // #1509), so a fixture that names no records gets the ones production has.
  // `backfilled: false` is a code that migration left without one.
  if (!shops) {
    shops = [];
    if (backfilled && program?.shop_domains?.length === 1) {
      for (const c of codes || []) {
        if (!c.shopify_discount_id) continue;
        shops.push({ id: `s${shops.length + 1}`, company_entity_id: c.company_entity_id, code_id: c.id, shop_domain: program.shop_domains[0],
          shopify_discount_id: c.shopify_discount_id, shopify_paused_at: c.shopify_paused_at ?? null, shopify_pause_error: null, shopify_ended_at: null, shopify_end_error: null });
      }
    }
  }
  return {
    log,
    shops,
    rpc: async (name, args) => { log.push({ kind: 'rpc', name, args }); if (tzError && name === 'silo_company_timezone') return { data: null, error: { message: 'timezone unavailable' } }; return { data: name === 'affiliate_issue_access_token' ? 'tok-id' : name === 'silo_company_timezone' ? 'America/Los_Angeles' : name === 'affiliate_claim_code_notices' ? [] : name === 'affiliate_program_store_url' ? 'https://brand.com' : name === 'affiliate_outreach_can_contact' ? true : null, error: null }; },
    from: (table) => {
      const f = {}; let op = 'select'; let payload = null;
      const b = {
        // PostgREST returns the COLUMNS ASKED FOR, nothing else. The fake does
        // too, so a guard reading a column its SELECT forgot sees undefined
        // here exactly as it would in production (review cycle 2 of #1480).
        select(cols) { f.__cols = typeof cols === 'string' && cols !== '*' ? cols.split(',').map((x) => x.trim()) : null; return b; },
        // Direction and NULL placement are kept, because the coverage sweep's
        // fairness IS its order (newest-first read only the newest 300 for ever).
        order(k, o) { (f.__order ||= []).push({ k, asc: o?.ascending !== false, nullsFirst: o?.nullsFirst ?? (o?.ascending === false) }); return b; },
        limit(n) { f.__limit = n; return b; }, maybeSingle() { b.one = true; return b; },
        or(x) { f.__or = x; return b; },
        eq(k, v) { f[k] = v; return b; }, in(k, v) { f[k] = { in: v }; return b; },
        is(k, v) { f[`${k}__is`] = v; return b; }, gt(k, v) { f[`${k}__gt`] = v; return b; }, not(k, o, v) { f[`${k}__not`] = [o, v]; return b; },
        update(p) { op = 'update'; payload = p; return b; },
        insert(p) { op = 'insert'; payload = p; return b; },
        // One row per (code, store), as the unique index makes it.
        upsert(p) { op = 'upsert'; payload = p; return b; },
        then(res) {
          log.push({ table, op, f: { ...f }, payload });
          let data = null;
          if (table === 'affiliate_codes' && op === 'select' && codesError && f.affiliate_id) { res({ data: null, error: { message: 'codes unavailable' } }); return; }
          if (table === 'affiliate_codes' && op === 'select') {
            // Like PostgREST: ordered, keyset filter, limited.
            const m = /created_at\.gt\."([^"]+)",and\(created_at\.eq\."([^"]+)",id\.gt\.([^)]+)\)/.exec(f.__or || '');
            data = (codes || []).filter((c) => (!f.company_entity_id || c.company_entity_id === f.company_entity_id) && (!f.id?.in || f.id.in.includes(c.id))
              && (!f.affiliate_id || c.affiliate_id === f.affiliate_id)
              && (!f.status || (f.status.in ? f.status.in.includes(c.status) : c.status === f.status))
              // `.not(col, 'is', null)`: the retired sweep reads only codes SILO knows by id.
              && (!f.shopify_discount_id__not || c.shopify_discount_id != null)
              && (!m || c.created_at > m[1] || (c.created_at === m[2] && c.id > m[3])))
              .sort(orderBy(f.__order))
              .slice(0, f.__limit ?? Infinity);
            if (f.__cols) data = data.map((r) => Object.fromEntries(f.__cols.map((k) => [k, r[k]])));
          }
          if (table === 'affiliate_codes' && op === 'update') data = stillPending && f.status === 'pending' ? [{ id: f.id }] : [];
          // The coverage sweep's cursor: kept, so a second run really does
          // start on the codes the first one did not reach.
          if (table === 'affiliate_codes' && op === 'update' && f.id?.in && payload?.stores_checked_at) {
            for (const c of codes || []) if (f.id.in.includes(c.id)) c.stores_checked_at = payload.stores_checked_at;
          }
          if (table === 'shopify_connections') {
            data = op === 'update' ? null : conns.map((r) => (f.__cols ? Object.fromEntries(f.__cols.map((k) => [k, r[k]])) : r));
            // A token refresh writes the new pair back, compare-and-swap.
            if (op === 'update' && f.id && 'refresh_token' in f) {
              const row = conns.find((c) => c.id === f.id && c.refresh_token === f.refresh_token);
              if (row) Object.assign(row, payload);
              data = row ? [{ id: row.id }] : [];
            }
          }
          if (table === 'shopify_client_credentials') data = { client_id: 'id', client_secret: 'sec' };
          if (table === 'affiliate_programs') data = program;
          // The scheduled run reads a PAGE of affiliates (status in (...), a
          // date set, keyset by id) and writes each one back conditionally on
          // the status it read. Everything else still reads one affiliate.
          if (table === 'affiliates' && schedule && f.status?.in) {
            data = schedule.filter((a) => f.status.in.includes(a.status) && (a.pause_on || a.resume_on) && (!f.id__gt || a.id > f.id__gt))
              .sort((x, y) => (x.id < y.id ? -1 : 1)).slice(0, f.__limit ?? Infinity)
              .map((r) => (f.__cols ? Object.fromEntries(f.__cols.map((k) => [k, r[k]])) : { ...r }));
            // A person pressing Pause between the read and the write: the row
            // moves under the run, which must then leave it alone.
            const r = raceOn ? schedule.find((a) => a.id === raceOn) : null;
            if (r) r.status = r.status === 'active' ? 'paused' : 'active';
            // ...or moving the date itself, which leaves the status alone.
            const e = editOn ? schedule.find((a) => a.id === editOn) : null;
            if (e) e.pause_on = '2027-03-01';
          } else if (table === 'affiliates' && schedule && op === 'update') {
            const row = schedule.find((a) => a.id === f.id);
            // Every filter the write carries, honoured: the status AND both
            // dates, so a guard that forgets one shows up as a test failure.
            const dateOk = (col) => (`${col}__is` in f ? row[col] == null : !(col in f) || row[col] === f[col]);
            data = row && (!f.status || row.status === f.status) && dateOk('pause_on') && dateOk('resume_on') ? [{ id: row.id }] : [];
            if (data.length) Object.assign(row, payload);
          } else if (table === 'affiliates' && op === 'select' && f.id?.in && schedError) {
            res({ data: null, error: { message: 'affiliates unavailable' } }); return;
          } else if (table === 'affiliates' && f.id?.in) {
            // Several affiliates at once (schedFor, and arming a schedule):
            // PostgREST answers with an ARRAY, never the single row below.
            const rows = affiliates || [{ id: 'aff', program_id: PROG, display_name: 'Pat', status: affiliateStatus, pause_on: null, resume_on: null }];
            data = rows.filter((a) => f.id.in.includes(a.id) && (!f.company_entity_id || (a.company_entity_id || CO) === f.company_entity_id))
              .map((r) => (f.__cols ? Object.fromEntries(f.__cols.map((k) => [k, r[k]])) : { ...r }));
          } else if (table === 'affiliates') data = { id: 'aff', program_id: PROG, display_name: 'Pat', contact_email: 'pat@example.test', status: affiliateStatus, pause_on: null, resume_on: null, ...affSched };
          if (table === 'entities') data = { title: 'Brandco' };
          if (table === 'affiliate_commission_ledger') data = ledger.filter((r) => r.kind === f.kind && r.created_at > f.created_at__gt);
          if (table === 'affiliate_notifications' && op === 'select') data = sentEarnings.filter((n) => n.affiliate_id === f.affiliate_id);
          if (table === 'affiliate_seed_claims' && op === 'select') {
            data = seeds.filter((c) => c.state === 'approved' && !c.shopify_discount_id && (!f.company_entity_id || c.company_entity_id === f.company_entity_id) && (!f.id?.in || f.id.in.includes(c.id)));
          }
          if (table === 'affiliate_seed_claims' && op === 'update') data = stillPending && f.state === 'approved' ? [{ id: f.id }] : [];
          // The per-store records (20261204010000). A read that fails must be
          // treated as "could not tell", never as "no stores".
          if (table === 'affiliate_code_shops' && op === 'select') {
            if (shopsError) { res({ data: null, error: { message: 'code stores unavailable' } }); return; }
            data = shops.filter((r) => (!f.company_entity_id || r.company_entity_id === f.company_entity_id)
              && (!f.code_id || r.code_id === f.code_id));
            if (f.__cols) data = data.map((r) => Object.fromEntries(f.__cols.map((k) => [k, r[k]])));
          }
          if (table === 'affiliate_code_shops' && op === 'upsert') {
            const row = shops.find((r) => r.code_id === payload.code_id && r.shop_domain === payload.shop_domain);
            if (row) Object.assign(row, payload); else shops.push({ id: `s${shops.length + 1}`, ...payload });
            data = [{ id: 'row' }];
          }
          res({ data, error: null });
        },
      };
      return b;
    },
    auth: { getUser: async () => ({ data: { user: { id: 'staff-user' } }, error: null }) },
  };
}
const pending = (over = {}) => ({ id: CODE, created_at: '2026-11-17T00:00:00Z', company_entity_id: CO, program_id: PROG, affiliate_id: 'aff', code: 'PAT10', status: 'pending', starts_on: '2026-11-17', ends_on: null, discount_percent: 10, ...over });
// The caller's own client answers two questions now: which company they are
// in, and whether they manage the program a code belongs to (20261121210000).
// A stub that answered the company to everything made the program check read
// as a refusal.
const staff = (gate = { data: CO, error: null }, scope = true) => () => ({
  rpc: async (name) => (name === 'can_manage_affiliate_program' ? { data: scope, error: null } : gate),
});
const post = (body, auth = 'Bearer staff.jwt') => new Request('https://fn.test', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: auth }, body: JSON.stringify(body) });
const mk = (svc, shop, extra = {}) => createInviteHandler({ service: svc, userClientFor: staff(), siteUrl: 'https://app.test', resendKey: '', serviceKey: 'svc-key', fetchImpl: shop.fetchImpl, isServiceToken: async () => false, ...extra });

await test('staff: a code of a program this manager was not given is refused', async () => {
  const svc = fakeService({ codes: [pending()] }); const shop = fakeShopify();
  const res = await createInviteHandler({ service: svc, userClientFor: staff({ data: CO, error: null }, false),
    siteUrl: 'https://app.test', resendKey: '', serviceKey: 'svc-key', fetchImpl: shop.fetchImpl, isServiceToken: async () => false })(
    post({ action: 'create_shopify_codes', code_ids: [CODE] }));
  assert.equal(res.status, 403);
  assert.equal(shop.calls.length, 0, 'and nothing is made in the store');
});

await test('staff: makes the waiting code in Shopify, then marks it live -- only if still waiting, in its own company', async () => {
  const svc = fakeService({ codes: [pending()] }); const shop = fakeShopify();
  const res = await mk(svc, shop)(post({ action: 'create_shopify_codes', code_ids: [CODE] }));
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.deepEqual(out.results.map((r) => [r.status, r.shopify_discount_id]), [['created', 'gid://shopify/DiscountCodeNode/55']]);
  const upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.equal(upd.payload.status, 'active');
  assert.equal(upd.payload.shopify_created_via_app, 'SILO');
  assert.equal(upd.payload.changed_by, 'staff-user');
  assert.equal(upd.f.status, 'pending', 'only a code still waiting');
  assert.equal(upd.f.company_entity_id, CO);
  // EVERY read, not just the first: the authority pre-check reads by company
  // too, so looking at one select let a path that dropped the company pass.
  const sels = svc.log.filter((x) => x.table === 'affiliate_codes' && x.op === 'select');
  assert.ok(sels.length >= 2 && sels.every((x) => x.f.company_entity_id === CO), 'the caller\'s company, from the database, on every read');
  assert.ok(svc.log.some((x) => x.name === 'affiliate_claim_code_notices'), 'the "your code is live" email follows');
  const made = shop.calls.find((c) => c.op === 'create');
  assert.equal(made.vars.basicCodeDiscount.startsAt, '2026-11-17T08:00:00.000Z', 'the company\'s own day');
});

await test('a code SILO picked that a store promo already uses gets the next free text; a code a person chose waits', async () => {
  let svc = fakeService({ codes: [pending({ created_by: null })] });
  let shop = fakeShopify({ existing: { PAT10: { id: 'gid://shopify/DiscountCodeNode/1', title: 'Store promo' } } });
  let out = await (await mk(svc, shop)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.deepEqual(out.results.map((r) => [r.status, r.code]), [['created', 'PAT10B']]);
  assert.equal(shop.calls.find((c) => c.op === 'create').vars.basicCodeDiscount.code, 'PAT10B');
  assert.ok(svc.log.some((x) => x.table === 'affiliate_codes' && x.op === 'update' && x.payload.code === 'PAT10B' && x.f.status === 'pending'), 'renamed only while still waiting');
  svc = fakeService({ codes: [pending({ created_by: 'staff-user' })] });
  shop = fakeShopify({ existing: { PAT10: { id: 'gid://shopify/DiscountCodeNode/1', title: 'Store promo' } } });
  out = await (await mk(svc, shop)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'taken');
  assert.match(out.results[0].reason, /different code/);
  assert.ok(!svc.log.some((x) => x.op === 'update'), 'a chosen code is not renamed or marked live');
});

// Audit 2026-11-18: ending an affiliate in SILO left their code working.
await test('ending: a retired code SILO made is turned off in Shopify, and the outcome is stored on the code', async () => {
  const retired = (over = {}) => ({ ...pending(), status: 'retired', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55', shopify_ended_at: null, ...over });
  let svc = fakeService({ codes: [retired()] }); let shop = fakeShopify();
  let out = await (await mk(svc, shop)(post({ action: 'end_shopify_codes', code_ids: [CODE] }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['ended']);
  assert.deepEqual(shop.calls.find((c) => c.op === 'end')?.vars, { id: 'gid://shopify/DiscountCodeNode/55' }, 'deactivated by its own id, never deleted');
  const sel = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'select');
  assert.equal(sel.f.company_entity_id, CO, 'only the caller\'s company');
  assert.equal(sel.f.status, 'retired', 'only a code already ended in SILO');
  let upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.ok(upd.payload.shopify_ended_at && upd.payload.shopify_end_error === null);
  assert.equal(upd.f.company_entity_id, CO);
  // Shopify says no: stored as an error, not as off.
  svc = fakeService({ codes: [retired()] }); shop = fakeShopify({ endErr: { code: 'INVALID', message: 'Something went wrong' } });
  out = await (await mk(svc, shop)(post({ action: 'end_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'failed');
  upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.ok(!('shopify_ended_at' in upd.payload) && /Something went wrong/.test(upd.payload.shopify_end_error));
  // Gone from Shopify already counts as off.
  svc = fakeService({ codes: [retired()] }); shop = fakeShopify({ endErr: { code: 'NOT_FOUND', message: 'Discount does not exist' } });
  out = await (await mk(svc, shop)(post({ action: 'end_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'ended');
  // A code made by hand is not touched, and says so.
  svc = fakeService({ codes: [retired({ shopify_discount_id: null })] }); shop = fakeShopify();
  out = await (await mk(svc, shop)(post({ action: 'end_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'manual');
  assert.ok(!shop.calls.some((c) => c.op === 'end'));
  // No write scope: not off, and it says how to fix it.
  svc = fakeService({ codes: [retired()] }); shop = fakeShopify({ scopes: ['read_orders'] });
  out = await (await mk(svc, shop)(post({ action: 'end_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'needs_scope');
  assert.ok(!shop.calls.some((c) => c.op === 'end'));
});

await test('ending: more than 25 codes is refused, never cut short, and every id gets an outcome', async () => {
  const many = Array.from({ length: 26 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  let svc = fakeService({ codes: [] });
  let res = await mk(svc, fakeShopify())(post({ action: 'end_shopify_codes', code_ids: many }));
  assert.equal(res.status, 400, '26 ids are refused');
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_codes'), 'and nothing is read or written');
  const other = '00000000-0000-4000-8000-0000000000ff';
  svc = fakeService({ codes: [{ ...pending(), status: 'retired', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55', shopify_ended_at: null }] });
  const out = await (await mk(svc, fakeShopify())(post({ action: 'end_shopify_codes', code_ids: [CODE, other] }))).json();
  assert.deepEqual(out.results.map((r) => [r.code_id, r.status]), [[CODE, 'ended'], [other, 'not_retired']], 'an id it did not act on is named, not dropped');
});

await test('staff: a code cancelled meanwhile is left alone', async () => {
  const svc = fakeService({ codes: [pending()], stillPending: false });
  const out = await (await mk(svc, fakeShopify())(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'skipped');
  assert.ok(!svc.log.some((x) => x.name === 'affiliate_claim_code_notices'), 'no live email for a code that is not live');
});

await test('fail soft: no write_discounts, no store, or a refusal leaves the code waiting and says which', async () => {
  let svc = fakeService({ codes: [pending()] });
  let out = await (await mk(svc, fakeShopify({ scopes: ['read_orders'] }))(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'needs_scope');
  assert.ok(!svc.log.some((x) => x.op === 'update'), 'nothing marked live');
  svc = fakeService({ codes: [pending()], conns: [CONN, { ...CONN, id: 'c2', shop_domain: 'other.myshopify.com' }], program: { id: PROG, store_url: 'https://brand.com', shop_domains: null } });
  const shop = fakeShopify();
  out = await (await mk(svc, shop)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'no_store');
  assert.equal(shop.calls.length, 0, 'Shopify never asked');
  svc = fakeService({ codes: [pending()] });
  out = await (await mk(svc, fakeShopify({ refuse: 'Code is too long' }))(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'failed');
  assert.match(out.results[0].reason, /too long/);
  assert.ok(!svc.log.some((x) => x.op === 'update'));
});

const SEED = '3f000000-0000-4000-8000-00000000005e';
const seed = (over = {}) => ({ id: SEED, company_entity_id: CO, program_id: PROG, affiliate_id: 'aff', product_title: 'Blue Hat', product_path: '/products/blue-hat', code: 'PATSEEDAB12C', discount_percent: 50, multiple: 3, goal_days: 60, state: 'approved', ...over });

await test('seeding: SILO makes an approved product code in Shopify -- that product, one use -- and emails it to that affiliate only', async () => {
  const svc = fakeService({ codes: [], seeds: [seed()] }); const shop = fakeShopify();
  let sent = null;
  const fetchImpl = async (url, init) => {
    if (String(url).startsWith('https://api.resend.com')) { sent = JSON.parse(init.body); return Response.json({ id: 'em_1' }); }
    return shop.fetchImpl(url, init);
  };
  const out = await (await mk(svc, { fetchImpl }, { resendKey: 're_x' })(post({ action: 'create_shopify_codes', seed_ids: [SEED] }))).json();
  assert.deepEqual(out.results.map((r) => [r.status, r.code]), [['created', 'PATSEEDAB12C']]);
  const made = shop.calls.find((c) => c.op === 'create').vars.basicCodeDiscount;
  assert.deepEqual(made.customerGets.items, { products: { productsToAdd: ['gid://shopify/Product/5'] } }, 'that product only');
  assert.equal(made.customerGets.value.percentage, 0.5);
  assert.equal(made.usageLimit, 1, 'one use');
  const upd = svc.log.find((x) => x.table === 'affiliate_seed_claims' && x.op === 'update');
  assert.equal(upd.payload.state, 'code_ready');
  assert.equal(upd.payload.code_created_via_app, 'SILO');
  assert.equal(upd.f.state, 'approved', 'only a claim still approved');
  assert.equal(upd.f.company_entity_id, CO);
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_codes' && x.op === 'select'), 'asked by id: the affiliate codes are not swept too');
  assert.ok(sent, 'emailed');
  assert.deepEqual(sent.to, ['pat@example.test']);
  assert.match(sent.subject, /^Brandco: your code for Blue Hat$/);
  assert.match(sent.html, /PATSEEDAB12C/);
  assert.match(sent.html, /discount%2FPATSEEDAB12C|discount\/PATSEEDAB12C/, 'a button that applies the code');
  assert.match(sent.html, /blue-hat/, 'straight to the product');
  const n = svc.log.find((x) => x.table === 'affiliate_notifications');
  assert.equal(n.payload.kind, 'seed_code');
});

await test('seeding: a product the store does not have (or a near match) waits, nothing made or mailed; a claim answered meanwhile is left alone', async () => {
  let svc = fakeService({ codes: [], seeds: [seed({ product_path: '/products/blue' })] }); let shop = fakeShopify();
  let out = await (await mk(svc, shop)(post({ action: 'create_shopify_codes', seed_ids: [SEED] }))).json();
  assert.equal(out.results[0].status, 'no_product');
  assert.match(out.results[0].reason, /Blue Hat is not a product in brand\.myshopify\.com/);
  assert.ok(!shop.calls.some((c) => c.op === 'create'));
  assert.ok(!svc.log.some((x) => x.op === 'update' || x.op === 'insert'));
  svc = fakeService({ codes: [], seeds: [seed({ product_path: null })] }); shop = fakeShopify();
  out = await (await mk(svc, shop)(post({ action: 'create_shopify_codes', seed_ids: [SEED] }))).json();
  assert.equal(out.results[0].status, 'no_product', 'a private request with no product page');
  svc = fakeService({ codes: [], seeds: [seed()], stillPending: false });
  out = await (await mk(svc, fakeShopify())(post({ action: 'create_shopify_codes', seed_ids: [SEED] }))).json();
  assert.equal(out.results[0].status, 'skipped');
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_notifications'), 'no email for a code nobody owns now');
});

await test('seeding: the staff "make everything" and the nightly sweep include product codes; the sweep only on its first request', async () => {
  let svc = fakeService({ codes: [pending()], seeds: [seed()] });
  let out = await (await mk(svc, fakeShopify())(post({ action: 'create_shopify_codes' }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['created', 'created']);
  const sel = svc.log.find((x) => x.table === 'affiliate_seed_claims' && x.op === 'select');
  assert.equal(sel.f.company_entity_id, CO, 'the caller\'s company only');
  svc = fakeService({ codes: [pending()], seeds: [seed()] });
  out = await (await mk(svc, fakeShopify())(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  assert.equal(out.results.filter((r) => r.seed_id).length, 1, 'sweep makes product codes');
  svc = fakeService({ codes: [pending()], seeds: [seed()] });
  out = await (await mk(svc, fakeShopify())(post({ action: 'create_shopify_codes', after: { id: CODE, created_at: '2026-11-16T00:00:00Z' } }, 'Bearer svc-key'))).json();
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_seed_claims'), 'later pages do not repeat them');
  svc = fakeService({ codes: [], seeds: [seed()] });
  out = await (await mk(svc, fakeShopify())(post({ action: 'create_shopify_codes', code_id: CODE }, 'Bearer anon'))).json();
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_seed_claims'), 'the portal\'s one-code kick never makes product codes');
});

await test('earnings: the nightly run mails each affiliate what they earned since their last notice, once; never a backlog', async () => {
  const at = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const L = (h, cents, order) => ({ company_entity_id: CO, program_id: PROG, affiliate_id: 'aff', amount_cents: cents, currency: 'USD', created_at: at(h), order_id: order, kind: 'accrual' });
  let sent = [];
  const fetchImpl = async (url, init) => { if (String(url).startsWith('https://api.resend.com')) { sent.push(JSON.parse(init.body)); return Response.json({ id: 'em' }); } return fakeShopify().fetchImpl(url, init); };
  let svc = fakeService({ codes: [], ledger: [L(5, 220, 'o1'), L(4, 330, 'o2'), L(200, 9999, 'old')] });
  let out = await (await mk(svc, { fetchImpl }, { resendKey: 're_x' })(post({ action: 'deliver_code_notices' }, 'Bearer svc-key'))).json();
  assert.deepEqual(out.earnings.map((r) => [r.email, r.cents]), [['sent', 550]], 'two orders in the window; the old one is never mailed');
  assert.equal(sent[0].subject, 'Brandco: you earned $5.50');
  assert.match(sent[0].html, /on 2 orders with Brandco/);
  assert.match(sent[0].html, /See my earnings/);
  assert.equal(svc.log.find((x) => x.table === 'affiliate_notifications' && x.op === 'insert').payload.kind, 'earnings');
  sent = [];
  svc = fakeService({ codes: [], ledger: [L(5, 220, 'o1'), L(1, 100, 'o3')], sentEarnings: [{ affiliate_id: 'aff', created_at: at(3) }] });
  out = await (await mk(svc, { fetchImpl }, { resendKey: 're_x' })(post({ action: 'deliver_code_notices' }, 'Bearer svc-key'))).json();
  assert.deepEqual(out.earnings.map((r) => r.cents), [100], 'only what came after the last notice');
  sent = [];
  svc = fakeService({ codes: [], ledger: [L(5, 220, 'o1')] });
  out = await (await mk(svc, { fetchImpl }, { resendKey: 're_x' })(post({ action: 'deliver_code_notices', code_id: CODE }, 'Bearer anon'))).json();
  assert.equal(out.earnings, null, 'a single-code call (no service key) sends no earnings mail');
  assert.equal(sent.length, 0);
});

await test('access: no gate, no codes; one code by id needs no session; the all-company sweep needs the service key', async () => {
  let svc = fakeService({ codes: [pending()] });
  let res = await mk(svc, fakeShopify(), { userClientFor: staff({ data: null, error: { message: 'refused' } }) })(post({ action: 'create_shopify_codes', code_ids: [CODE] }));
  assert.equal(res.status, 401);
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_codes'), 'nothing read');
  // The portal's kick: one code, anon key.
  svc = fakeService({ codes: [pending(), pending({ id: 'x2', company_entity_id: OTHER })] });
  res = await mk(svc, fakeShopify(), { userClientFor: staff({ data: null, error: { message: 'anon' } }) })(post({ action: 'create_shopify_codes', code_id: CODE }, 'Bearer anon.key'));
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.deepEqual(out.results.map((r) => r.code_id), [CODE], 'only that one code');
  // A sweep from a stranger falls to the staff gate and is refused.
  svc = fakeService({ codes: [pending()] });
  res = await mk(svc, fakeShopify(), { userClientFor: staff({ data: null, error: { message: 'anon' } }) })(post({ action: 'create_shopify_codes' }, 'Bearer anon.key'));
  assert.equal(res.status, 401);
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_codes'));
  // The nightly sweep.
  svc = fakeService({ codes: [pending(), pending({ id: 'x2', company_entity_id: OTHER })] });
  res = await mk(svc, fakeShopify())(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'));
  assert.equal((await res.json()).results.length, 2, 'every company');
});

// 20261120030000: a claim the database approved by itself (a product the
// company shared) is made by ID with no staff session, exactly like one code
// after signup. The claim still decides everything; the id only brings it
// forward from the nightly sweep.
await test('seeding: a shared-product claim is made by id with no session, and only that claim', async () => {
  const other = '3f000000-0000-4000-8000-00000000005f';
  const svc = fakeService({ codes: [], seeds: [seed(), seed({ id: other, code: 'PATSEEDZZ99Z' })] });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop)(post({ action: 'create_shopify_codes', seed_id: SEED }, 'Bearer anon'))).json();
  assert.deepEqual(out.results.map((r) => [r.seed_id, r.status]), [[SEED, 'created']], 'one claim, by its id');
  assert.equal(shop.calls.filter((c) => c.op === 'create').length, 1, 'and no other claim is touched');
  // A claim that is NOT approved is not made, whoever asks by id: the state
  // in the database is what decides, never the request.
  const svc2 = fakeService({ codes: [], seeds: [seed({ state: 'requested' })] }); const shop2 = fakeShopify();
  const out2 = await (await mk(svc2, shop2)(post({ action: 'create_shopify_codes', seed_id: SEED }, 'Bearer anon'))).json();
  assert.deepEqual(out2.results, [], 'a request still waiting on a person makes nothing');
  assert.equal(shop2.calls.filter((c) => c.op === 'create').length, 0);
});

await test('portal: joining kicks SILO to make the new code', async () => {
  const { createPortalHandler } = await import(new URL('supabase/functions/affiliate-portal/handler.mjs', ROOT));
  const src = await readFile(new URL('supabase/functions/affiliate-portal/handler.mjs', ROOT), 'utf8');
  assert.ok(src.includes("for (const w of waiting || []) await makeShopifyCode(w.id);"));
  assert.equal(typeof createPortalHandler, 'function');
  const idx = await readFile(new URL('supabase/functions/affiliate-portal/index.ts', ROOT), 'utf8');
  assert.match(idx, /action: 'create_shopify_codes', code_id: codeId/);
  assert.ok(src.includes('await makeSeedCode(String(data.id));'), 'and an approved product claim asks for its code too');
  assert.match(idx, /action: 'create_shopify_codes', seed_id: seedId/);
});

await test('the nightly sweep walks past codes that stay waiting, to a newer company\'s code', async () => {
  const OTHER_PROG = '3f000000-0000-4000-8000-0000000000aa';
  const stuck = Array.from({ length: 25 }, (_, i) => pending({ id: `3f000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, program_id: OTHER_PROG, created_at: '2026-11-01T00:00:00Z' }));
  const fresh = pending({ id: '3f000000-0000-4000-8000-000000000200', company_entity_id: OTHER, created_at: '2026-11-17T00:00:00Z' });
  const svc = fakeService({ codes: [fresh, ...stuck] });
  const prog = svc.from;
  // The stuck company's program names no store it has: no_store, no Shopify call.
  svc.from = (t) => (t === 'affiliate_programs' ? { select() { return this; }, eq(k, v) { this.v = this.v || {}; this.v[k] = v; return this; }, maybeSingle() { return this; },
    then(res) { res({ data: this.v.id === OTHER_PROG ? { id: OTHER_PROG, shop_domains: ['gone.myshopify.com'] } : { id: PROG, shop_domains: ['brand.myshopify.com'] }, error: null }); } } : prog(t));
  const out = await (await mk(svc, fakeShopify())(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  assert.equal(out.results.length, 26, 'every waiting code was looked at');
  assert.equal(out.results.find((r) => r.code_id === fresh.id)?.status, 'created', 'the newer company\'s code was made');
  assert.equal(out.results.filter((r) => r.status === 'no_store').length, 25);
});

await test('past the per-request budget, the sweep says where it stopped and the next request carries on', async () => {
  const { SWEEP_PAGES } = await load('handler.mjs');
  const OTHER_PROG = '3f000000-0000-4000-8000-0000000000aa';
  const n = 25 * SWEEP_PAGES;
  const stuck = Array.from({ length: n }, (_, i) => pending({ id: `3f000000-0000-4000-8000-${String(100000000 + i).padStart(12, '0')}`, program_id: OTHER_PROG, created_at: '2026-11-01T00:00:00Z' }));
  const fresh = pending({ id: '3f000000-0000-4000-8000-900000000000', company_entity_id: OTHER, created_at: '2026-11-17T00:00:00Z' });
  const svc = fakeService({ codes: [fresh, ...stuck] });
  const prog = svc.from;
  svc.from = (t) => (t === 'affiliate_programs' ? { select() { return this; }, eq(k, v) { this.v = this.v || {}; this.v[k] = v; return this; }, maybeSingle() { return this; },
    then(res) { res({ data: this.v.id === OTHER_PROG ? { id: OTHER_PROG, shop_domains: ['gone.myshopify.com'] } : { id: PROG, shop_domains: ['brand.myshopify.com'] }, error: null }); } } : prog(t));
  const h = mk(svc, fakeShopify());
  const first = await (await h(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  assert.equal(first.results.length, n, 'one request stays within its budget');
  assert.ok(first.next?.id, 'and says where it stopped');
  const second = await (await h(post({ action: 'create_shopify_codes', after: first.next }, 'Bearer svc-key'))).json();
  assert.equal(second.results.find((r) => r.code_id === fresh.id)?.status, 'created', 'the next request reaches the newer code');
  assert.equal(second.next, null, 'and reports the end');
  const caller = await readFile(new URL('scripts/affiliate-commissions.mjs', ROOT), 'utf8');
  assert.match(caller, /if \(!body\.next\) break;\s*after = body\.next;/, 'the nightly run follows it');
  assert.match(caller, /\.\.\.\(after \? \{ after \} : \{\}\)/);
});

await test('a code is made only in the store the program\'s links open', async () => {
  assert.equal(L.storeMatches({ store_url: 'https://brand.com' }, { shop_hosts: ['brand.myshopify.com', 'brand.com'] }), true, 'www and bare are one store');
  assert.equal(L.storeMatches({ store_url: 'https://brand.myshopify.com' }, { shop_hosts: ['brand.myshopify.com', 'brand.com'] }), true);
  assert.equal(L.storeMatches({ store_url: 'https://other.com' }, { shop_hosts: ['brand.myshopify.com', 'brand.com'] }), false);
  assert.equal(L.storeMatches({ store_url: null }, { shop_hosts: ['brand.myshopify.com'] }), true, 'no address yet: no objection');
  const svc = fakeService({ codes: [pending()], program: { id: PROG, store_url: 'https://other-brand.com', shop_domains: ['brand.myshopify.com'] } });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'no_store');
  assert.match(out.results[0].reason, /store address is not brand\.myshopify\.com/);
  assert.ok(!shop.calls.some((c) => c.op === 'create'), 'nothing made in the wrong store');
  const ok = await (await mk(fakeService({ codes: [pending()], program: { id: PROG, store_url: 'https://brand.com', shop_domains: ['brand.myshopify.com'] } }), fakeShopify())(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(ok.results[0].status, 'created', 'the store\'s own domain is fine');
});

await test('a store\'s own app: re-minted once before saying it lacks the permission, and told where to allow it', async () => {
  const svc = fakeService({ codes: [pending()], conns: [{ ...CONN, auth_method: 'client_credentials', token_expires_at: '2099-01-01T00:00:00Z' }] });
  const shop = fakeShopify({ scopes: ['read_orders'] });
  const mintFetch = async (url, init) => (/oauth\/access_token/.test(url)
    ? Response.json({ access_token: 'fresh', expires_in: 86399, scope: 'read_orders' }) : shop.fetchImpl(url, init));
  const out = await (await mk(svc, { fetchImpl: mintFetch })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'needs_scope');
  assert.match(out.results[0].reason, /Dev Dashboard/);
  assert.equal(shop.calls.filter((c) => c.op === 'scopes').length, 2, 'asked again with a fresh token');
  assert.equal(shop.calls[1].token, 'fresh');
});

await test('reconnecting a store keeps its nightly sync on', async () => {
  const src = await readFile(new URL('supabase/functions/shopify-oauth-callback/index.ts', ROOT), 'utf8');
  assert.match(src, /\.\.\.\(existing \? \{\} : \{ sync_enabled: false, created_by: stateRow\.user_id \}\)/);
  assert.ok(!/^\s*sync_enabled: false,\s*$/m.test(src), 'no unconditional sync_enabled: false');
  const start = await readFile(new URL('supabase/functions/shopify-oauth-start/index.ts', ROOT), 'utf8');
  assert.match(start, /'write_discounts',\n\]\.join/, 'the legacy app asks for write_discounts');
});

await test('pausing an affiliate turns their live code off in Shopify; resuming puts it back with the window SILO holds', async () => {
  const live = (over = {}) => ({ ...pending(), status: 'active', ends_on: '2026-12-31', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55', shopify_paused_at: null, ...over });
  // Pause: deactivated by its own id, and the row says it is paused.
  let svc = fakeService({ codes: [live()] }); let shop = fakeShopify();
  let out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['paused']);
  assert.deepEqual(shop.calls.find((c) => c.op === 'end')?.vars, { id: 'gid://shopify/DiscountCodeNode/55' });
  let sel = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'select');
  assert.equal(sel.f.company_entity_id, CO, 'only the caller\'s company');
  assert.equal(sel.f.status, 'active', 'only a code still live in SILO');
  let upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.ok(upd.payload.shopify_paused_at && upd.payload.shopify_pause_error === null);
  // Resume: turned back on AND given its own start and end again, because
  // Shopify's deactivate moved endsAt to now and activate clears it.
  svc = fakeService({ codes: [live({ shopify_paused_at: '2026-12-01T00:00:00Z' })] }); shop = fakeShopify();
  out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: true }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['resumed']);
  assert.deepEqual(shop.calls.find((c) => c.op === 'activate')?.vars, { id: 'gid://shopify/DiscountCodeNode/55' });
  const win = shop.calls.find((c) => c.op === 'window');
  assert.ok(win, 'the window is restored, never left as Shopify made it');
  // The company is America/Los_Angeles: the start of the start day, and the
  // last second of the end day, there.
  assert.equal(win.vars.basicCodeDiscount.startsAt, '2026-11-17T08:00:00.000Z');
  assert.equal(win.vars.basicCodeDiscount.endsAt, '2027-01-01T07:59:59.000Z');
  upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.equal(upd.payload.shopify_paused_at, null);
});

await test('resuming an ADOPTED code restores the brand\'s own window, not SILO\'s import dates', async () => {
  // The rep import gives an adopted code starts_on = the IMPORT day and no
  // ends_on, because that is when commission starts. The brand's discount
  // began earlier and may stop on purpose. Writing SILO's dates back would
  // re-date their discount and run an expiring one for ever.
  const adopted = {
    ...pending(), status: 'active', starts_on: '2026-12-03', ends_on: null,
    shopify_discount_id: 'gid://shopify/DiscountCodeNode/77', shopify_paused_at: '2026-12-03T18:00:00Z',
    adopted_starts_at: '2026-06-01T07:00:00Z', adopted_ends_at: '2026-12-25T07:59:59Z',
  };
  let svc = fakeService({ codes: [adopted] }); let shop = fakeShopify();
  let out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: true }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['resumed']);
  let win = shop.calls.find((c) => c.op === 'window');
  // Normalized to milliseconds, which is the form every other window here
  // carries; the instant itself is the brand's, to the second.
  assert.equal(win.vars.basicCodeDiscount.startsAt, '2026-06-01T07:00:00.000Z', 'the brand\'s own start, not the import day');
  assert.equal(win.vars.basicCodeDiscount.endsAt, '2026-12-25T07:59:59.000Z', 'the expiry the brand set stands');
  // An ends_on SILO has since been given wins: that is SILO scheduling the
  // code's end, which is the brand asking for it.
  svc = fakeService({ codes: [{ ...adopted, ends_on: '2026-12-10' }] }); shop = fakeShopify();
  await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: true }))).json();
  win = shop.calls.find((c) => c.op === 'window');
  assert.equal(win.vars.basicCodeDiscount.startsAt, '2026-06-01T07:00:00.000Z');
  assert.equal(win.vars.basicCodeDiscount.endsAt, '2026-12-11T07:59:59.000Z', 'the last second of SILO\'s end day');
});

await test('pausing: a refusal is recorded, never reported as off; a hand-made code is left to the person; a no-op costs no call', async () => {
  const live = (over = {}) => ({ ...pending(), status: 'active', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55', shopify_paused_at: null, ...over });
  // Shopify says no: the error is stored and the code is NOT recorded paused.
  let svc = fakeService({ codes: [live()] }); let shop = fakeShopify({ endErr: { code: 'INVALID', message: 'Something went wrong' } });
  let out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'failed');
  let upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.ok(!('shopify_paused_at' in upd.payload) && /Something went wrong/.test(upd.payload.shopify_pause_error));
  // A discount already off (a code paused and then ended, or two presses) is
  // the outcome asked for, not a failure.
  svc = fakeService({ codes: [live()] }); shop = fakeShopify({ endErr: { code: 'INVALID', message: 'Discount is already deactivated' } });
  out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'paused');
  // A code SILO did not make: nothing is touched and the person is told.
  svc = fakeService({ codes: [live({ shopify_discount_id: null })] }); shop = fakeShopify();
  out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'manual');
  assert.ok(!shop.calls.some((c) => c.op === 'end'));
  // Already where it was asked to be: Shopify is not called at all.
  svc = fakeService({ codes: [live({ shopify_paused_at: '2026-12-01T00:00:00Z' })] }); shop = fakeShopify();
  out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'paused');
  assert.ok(!shop.calls.some((c) => ['end', 'activate', 'window'].includes(c.op)));
  // No write scope, and more than 25 at a time, behave as ending does.
  svc = fakeService({ codes: [live()] }); shop = fakeShopify({ scopes: ['read_orders'] });
  out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'needs_scope');
  const many = Array.from({ length: 26 }, (_, i) => `3f000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`);
  const res = await mk(fakeService({ codes: [] }), fakeShopify())(post({ action: 'set_shopify_codes_active', code_ids: many, active: false }));
  assert.equal(res.status, 400);
  // Every id asked for comes back with an outcome.
  out = await (await mk(fakeService({ codes: [] }), fakeShopify())(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['not_live']);
});

await test('a code still waiting when its affiliate was paused is made and turned straight off', async () => {
  const svc = fakeService({ codes: [pending()], affiliateStatus: 'paused' }); const shop = fakeShopify();
  const out = await (await mk(svc, shop)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['created']);
  assert.deepEqual(shop.calls.find((c) => c.op === 'end')?.vars, { id: 'gid://shopify/DiscountCodeNode/55' }, 'made, then off');
  const paused = svc.log.filter((x) => x.table === 'affiliate_codes' && x.op === 'update').find((x) => x.payload.shopify_paused_at);
  assert.ok(paused, 'and the row says it is paused');
});

await test('resuming: a code turned back on whose dates Shopify will not restore goes off again, and never reads as paused when it stays on', async () => {
  const paused = (over = {}) => ({ ...pending(), status: 'active', ends_on: '2026-12-31', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55', shopify_paused_at: '2026-12-01T00:00:00Z', ...over });
  // Activating cleared endsAt and the restore was refused: half a resume is
  // worse than none, so the code goes back off and SILO still says paused.
  let svc = fakeService({ codes: [paused()] }); let shop = fakeShopify({ winErr: { code: 'INVALID', message: 'Dates are invalid' } });
  let out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: true }))).json();
  assert.equal(out.results[0].status, 'failed');
  assert.match(out.results[0].reason, /turned off again/);
  assert.ok(shop.calls.some((c) => c.op === 'end'), 'the code is turned off again, not left on with no end date');
  let upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.ok(!('shopify_paused_at' in upd.payload), 'still paused, which is what the store now shows');
  assert.match(upd.payload.shopify_pause_error, /Dates are invalid/);
  // And when even that is refused, the discount really is on: the row must
  // NOT read as paused, or the next Pause would tell Shopify nothing.
  svc = fakeService({ codes: [paused()] });
  shop = fakeShopify({ winErr: { code: 'INVALID', message: 'Dates are invalid' }, endErr: { code: 'INVALID', message: 'Nope' } });
  out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: true }))).json();
  assert.equal(out.results[0].status, 'failed');
  assert.match(out.results[0].reason, /ON in Shopify with no end date/);
  upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.equal(upd.payload.shopify_paused_at, null, 'so a Pause press reaches Shopify');
  // A row carrying an error is never short-circuited: the last try did not
  // finish, so Retry pause really asks the store again.
  svc = fakeService({ codes: [paused({ shopify_pause_error: 'Shopify did not answer' })] }); shop = fakeShopify();
  out = await (await mk(svc, shop)(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'paused');
  assert.ok(shop.calls.some((c) => c.op === 'end'), 'asked again rather than trusted');
});

// ── Scheduled pauses and resumes (20261203000000) ─────────────────────────
// Blake 2026-12-02: "will need scheduled, can't be 'day of' type shit". The
// brand picks the days; this run applies the ones whose day has come in the
// COMPANY's timezone, clears each as it goes, and switches their codes with
// them. The fake company is America/Los_Angeles throughout.
const A1 = '3f000000-0000-4000-8000-0000000000a1';
const A2 = '3f000000-0000-4000-8000-0000000000a2';
const A3 = '3f000000-0000-4000-8000-0000000000a3';
const A4 = '3f000000-0000-4000-8000-0000000000a4';
const aff = (id, over) => ({ id, company_entity_id: CO, program_id: PROG, display_name: `Aff ${id.slice(-2)}`, status: 'active', pause_on: null, resume_on: null, ...over });
// Shopify ids are numeric, so each fixture affiliate gets its own number.
const DISCOUNT = { [A1]: '91', [A2]: '92', [A3]: '93', [A4]: '94' };
const codeOf = (id, over = {}) => ({ ...pending(), id: `c-${id}`, affiliate_id: id, code: `C${id.slice(-2)}`, status: 'active', ends_on: '2026-12-31', shopify_discount_id: `gid://shopify/DiscountCodeNode/${DISCOUNT[id]}`, shopify_paused_at: null, shopify_pause_error: null, ...over });
// 02:00 in Los Angeles on Dec 5, so the company's day IS the 5th.
const DUE = () => new Date('2026-12-05T10:00:00Z');
// 21:00 in Los Angeles on Dec 4 -- already Dec 5 in UTC, and the 5th must NOT
// fire yet. This is the whole timezone rule in one clock reading.
const NOT_YET = () => new Date('2026-12-05T05:00:00Z');
const sched = (body, auth = 'Bearer svc-key') => post(body, auth);

await test('scheduled: a pause day that has come moves the affiliate and turns their code off; a resume day puts it back; each date is cleared', async () => {
  const schedule = [
    aff(A1, { pause_on: '2026-12-05' }),
    aff(A2, { status: 'paused', resume_on: '2026-12-05' }),
    // A whole window already in the past: nothing is switched off and on for
    // nothing, both dates just go.
    aff(A3, { pause_on: '2026-12-01', resume_on: '2026-12-03' }),
    // Not yet: left exactly as it is, and never sent to Shopify.
    aff(A4, { pause_on: '2026-12-20' }),
  ];
  const codes = [codeOf(A1), codeOf(A2, { shopify_paused_at: '2026-12-01T00:00:00Z' }), codeOf(A3), codeOf(A4)];
  const svc = fakeService({ codes, schedule });
  const shop = fakeShopify();
  const res = await mk(svc, shop, { now: DUE })(sched({ action: 'apply_code_schedules' }));
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.deepEqual(out.results.map((r) => [r.affiliate_id, r.status, r.moved]), [
    [A1, 'moved', 'paused'],
    [A2, 'moved', 'active'],
    [A3, 'cleared', 'nothing'],
  ], 'A4 is not due, so it is not in the answer at all');
  assert.equal(out.next, null, 'one short page: nowhere to carry on from');
  // The affiliate rows: the status moved and ONLY the date that fired cleared.
  const upd = (id) => svc.log.find((x) => x.table === 'affiliates' && x.op === 'update' && x.f.id === id);
  assert.deepEqual(upd(A1).payload, { pause_on: null, status: 'paused' });
  assert.deepEqual(upd(A2).payload, { resume_on: null, status: 'active' });
  assert.deepEqual(upd(A3).payload, { pause_on: null, resume_on: null }, 'a past window clears both and moves nobody');
  assert.equal(upd(A1).f.status, 'active', 'written back only while still where it was read');
  assert.equal(upd(A1).f.company_entity_id, CO);
  assert.equal(upd(A4), undefined, 'a date in the future is not touched');
  // Shopify: A1 off, A2 back on with its own window, nobody else.
  assert.deepEqual(shop.calls.filter((c) => c.op === 'end').map((c) => c.vars.id), ['gid://shopify/DiscountCodeNode/91'], 'only the affiliate whose day came');
  assert.deepEqual(shop.calls.filter((c) => c.op === 'activate').map((c) => c.vars.id), ['gid://shopify/DiscountCodeNode/92']);
  const win = shop.calls.find((c) => c.op === 'window');
  assert.equal(win.vars.basicCodeDiscount.startsAt, '2026-11-17T08:00:00.000Z');
  assert.equal(win.vars.basicCodeDiscount.endsAt, '2027-01-01T07:59:59.000Z', 'the window SILO holds, not what activate left');
  // The codes: each row says which side of Shopify it is on now.
  const cupd = (id) => svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update' && x.f.id === `c-${id}`);
  assert.ok(cupd(A1).payload.shopify_paused_at && cupd(A1).payload.shopify_pause_error === null);
  assert.deepEqual(cupd(A2).payload, { shopify_paused_at: null, shopify_pause_error: null });
  assert.equal(cupd(A3), undefined, 'nobody moved, so no code was switched');
  const csel = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'select' && x.f.affiliate_id === A1);
  assert.equal(csel.f.status, 'active', 'only codes still live in SILO');
  assert.equal(csel.f.company_entity_id, CO);
});

await test('scheduled: the day is the COMPANY’s day -- a date does not fire while it is still yesterday there', async () => {
  const schedule = [aff(A1, { pause_on: '2026-12-05' }), aff(A2, { status: 'paused', resume_on: '2026-12-05' })];
  const svc = fakeService({ codes: [codeOf(A1), codeOf(A2)], schedule });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop, { now: NOT_YET })(sched({ action: 'apply_code_schedules' }))).json();
  assert.deepEqual(out.results, [], 'it is Dec 4 in Los Angeles, whatever UTC says');
  assert.equal(shop.calls.length, 0, 'and the store is never called');
  assert.ok(!svc.log.some((x) => x.table === 'affiliates' && x.op === 'update'), 'and no row is written');
});

await test('scheduled: a status someone changed in between wins; the run leaves that row alone', async () => {
  const schedule = [aff(A1, { pause_on: '2026-12-05' })];
  const svc = fakeService({ codes: [codeOf(A1)], schedule, raceOn: A1 });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop, { now: DUE })(sched({ action: 'apply_code_schedules' }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['changed_meanwhile']);
  assert.equal(shop.calls.length, 0, 'nothing is told to the store on a row that moved under it');
});

await test('scheduled: service key only, and it walks pages', async () => {
  const schedule = [aff(A1, { pause_on: '2026-12-05' })];
  let svc = fakeService({ codes: [codeOf(A1)], schedule });
  let shop = fakeShopify();
  // A staff session is not enough: this acts for every company at once.
  let res = await mk(svc, shop, { now: DUE })(sched({ action: 'apply_code_schedules' }, 'Bearer staff.jwt'));
  assert.equal(res.status, 401);
  assert.equal(shop.calls.length, 0);
  assert.ok(!svc.log.some((x) => x.table === 'affiliates'), 'nothing is even read');
  // A full page says where to carry on from; the next request starts after it.
  const many = Array.from({ length: SCHEDULE_PAGE }, (_, i) => aff(`3f000000-0000-4000-8000-0000000${String(1000 + i).padStart(5, '0')}`, { pause_on: '2026-12-20' }));
  svc = fakeService({ codes: [], schedule: many });
  shop = fakeShopify();
  const out = await (await mk(svc, shop, { now: DUE })(sched({ action: 'apply_code_schedules' }))).json();
  assert.equal(out.next, many[many.length - 1].id, 'a full page may not be the last');
  assert.deepEqual(out.results, [], 'none of them is due');
  const out2 = await (await mk(fakeService({ codes: [], schedule: many }), fakeShopify(), { now: DUE })(sched({ action: 'apply_code_schedules', after: out.next }))).json();
  assert.equal(out2.next, null, 'and the page after the last one is empty');
});

await test('scheduled: a company whose timezone cannot be read is left for the next run, never acted on as UTC', async () => {
  // UTC standing in for America/Los_Angeles would make this Dec 5 pause fire
  // at 16:00 on Dec 4 there -- and the date is cleared as it fires, so no run
  // would come back to put it right.
  const schedule = [aff(A1, { pause_on: '2026-12-05' })];
  const svc = fakeService({ codes: [codeOf(A1)], schedule, tzError: true });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop, { now: () => new Date('2026-12-05T05:00:00Z') })(sched({ action: 'apply_code_schedules' }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['no_timezone']);
  assert.equal(shop.calls.length, 0);
  assert.ok(!svc.log.some((x) => x.table === 'affiliates' && x.op === 'update'), 'and the date is still there for the next run');
});

await test('scheduled: the codes are read BEFORE the date is spent, so a read that fails changes nothing', async () => {
  const schedule = [aff(A1, { pause_on: '2026-12-05' })];
  const svc = fakeService({ codes: [codeOf(A1)], schedule, codesError: true });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop, { now: DUE })(sched({ action: 'apply_code_schedules' }))).json();
  assert.deepEqual(out.results.map((r) => [r.status, r.moved]), [['codes_unread', 'nothing']]);
  assert.ok(!svc.log.some((x) => x.table === 'affiliates' && x.op === 'update'),
    'the affiliate is NOT paused with its date spent and its discount left live');
  assert.equal(shop.calls.length, 0);
});

await test('scheduled: a date moved between the read and the write wins, and the old one does not fire', async () => {
  const schedule = [aff(A1, { pause_on: '2026-12-05' })];
  const svc = fakeService({ codes: [codeOf(A1)], schedule, editOn: A1 });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop, { now: DUE })(sched({ action: 'apply_code_schedules' }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['changed_meanwhile']);
  assert.equal(schedule[0].pause_on, '2027-03-01', 'the day the manager just picked is still there');
  assert.equal(schedule[0].status, 'active', 'and they were not paused on the old one');
  assert.equal(shop.calls.length, 0);
});

// ── The dates ARE the switch ───────────────────────────────────────────────
// Blake 2026-12-03: "what if the code wasn't working when scheduled for that
// day". A discount is live or not by its window, so the day is written into
// the store ahead of time and Shopify switches the code at midnight itself.
const TZ = 'America/Los_Angeles';

await test('the window: a pause day still to come ends the code the second before it; once the blackout has begun the resume day becomes its start', () => {
  const code = { starts_on: '2026-11-17', ends_on: '2026-12-31' };
  const plain = L.codeWindow(code, TZ);
  assert.equal(plain.startsAt, '2026-11-17T08:00:00.000Z');
  assert.equal(plain.endsAt, '2027-01-01T07:59:59.000Z');
  assert.deepEqual(L.codeWindow(code, TZ, { pause_on: '2026-12-10', resume_on: '2026-12-12' }), plain,
    'no day to compare against: nothing is shifted, which is what a brand-new code gets');
  // Live, with a pause to come: Shopify ends it at midnight on that day.
  const armed = L.codeWindow(code, TZ, { today: '2026-12-05', pause_on: '2026-12-10', resume_on: '2026-12-12' });
  assert.equal(armed.startsAt, plain.startsAt);
  assert.equal(armed.endsAt, '2026-12-10T07:59:59.000Z', 'the last second of Dec 9 in Los Angeles');
  assert.equal(L.codeWindow({ ...code, ends_on: '2026-12-07' }, TZ, { today: '2026-12-05', pause_on: '2026-12-10' }).endsAt,
    '2026-12-08T07:59:59.000Z', 'its own end day comes first: a blackout never extends a code');
  // In the blackout, with a resume to come: Shopify starts it at midnight.
  const back = L.codeWindow(code, TZ, { today: '2026-12-10', pause_on: '2026-12-10', resume_on: '2026-12-12' });
  assert.equal(back.startsAt, '2026-12-12T08:00:00.000Z');
  assert.equal(back.endsAt, plain.endsAt);
  assert.equal(L.codeWindow({ ...code, starts_on: '2026-12-20' }, TZ, { today: '2026-12-10', resume_on: '2026-12-12' }).startsAt,
    '2026-12-20T08:00:00.000Z', 'a code that has not begun yet keeps its own later start');
  assert.deepEqual(L.codeWindow(code, TZ, { today: '2026-12-20', pause_on: '2026-12-10', resume_on: '2026-12-12' }), plain,
    'both days gone: its own window, untouched');
});

const arm = (ids) => post({ action: 'arm_shopify_code_schedules', affiliate_ids: ids });

await test('scheduled: saving the days writes them into Shopify at once, so the pause day falls at midnight and no run has to be on time', async () => {
  const svc = fakeService({ codes: [codeOf(A1)], affiliates: [aff(A1, { pause_on: '2026-12-10', resume_on: '2026-12-12' })] });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop, { now: DUE })(arm([A1]))).json();
  assert.deepEqual(out.results.map((r) => [r.affiliate_id, r.status]), [[A1, 'armed']]);
  assert.deepEqual(out.results[0].codes.map((c) => c.status), ['armed']);
  const win = shop.calls.find((c) => c.op === 'window');
  assert.equal(win.vars.id, 'gid://shopify/DiscountCodeNode/91');
  assert.equal(win.vars.basicCodeDiscount.endsAt, '2026-12-10T07:59:59.000Z', 'the store itself stops the code at midnight on the 10th');
  assert.equal(win.vars.basicCodeDiscount.startsAt, '2026-11-17T08:00:00.000Z', 'and it is live until then');
  assert.ok(!shop.calls.some((c) => ['end', 'activate'].includes(c.op)), 'nothing is switched by hand');
  const asel = svc.log.find((x) => x.table === 'affiliates' && x.op === 'select');
  assert.equal(asel.f.company_entity_id, CO, 'only this company\'s affiliates');
  const cupd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.deepEqual(cupd.payload, { shopify_pause_error: null }, 'the dates are set: no error outstanding, and the pause itself is not claimed yet');
});

// 20261217223500: a rep's resume day says nothing about a code they paused on
// its own. A FUTURE START in Shopify is how an off code comes back by itself,
// so neither the pause nor the arming may give one to such a code -- SILO
// skips it on the resume day, and the store would switch it on behind SILO.
await test('a code paused on its own is given no resume day, by a pause or by arming', async () => {
  const held = { paused_at: '2026-12-09T00:00:00Z' };
  // A pause while the rep has a resume day ahead: deactivate, and NO window.
  let svc = fakeService({ codes: [codeOf(A1, { ...held, id: CODE })], affiliates: [aff(A1, { status: 'paused', resume_on: '2026-12-12' })] });
  let shop = fakeShopify();
  await mk(svc, shop, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }));
  assert.ok(shop.calls.some((c) => c.op === 'end'), 'the code is switched off');
  assert.ok(!shop.calls.some((c) => c.op === 'window'),
    'and no window is written, so the rep\'s resume day cannot switch it back on');
  // Arming the days skips it outright.
  svc = fakeService({ codes: [codeOf(A1, held)], affiliates: [aff(A1, { pause_on: '2026-12-10', resume_on: '2026-12-12' })] });
  shop = fakeShopify();
  const out = await (await mk(svc, shop, { now: DUE })(arm([A1]))).json();
  assert.deepEqual(out.results[0].codes.map((c) => c.status), ['held_paused'], 'and arming reports it held, not armed');
  assert.ok(!shop.calls.some((c) => c.op === 'window'), 'with no dates written for it');
});

await test('scheduled: in the blackout the resume day is armed as the code\'s start; cancelling it turns the code off rather than letting it come back', async () => {
  const off = { shopify_paused_at: '2026-12-10T00:00:00Z' };
  let svc = fakeService({ codes: [codeOf(A1, off)], affiliates: [aff(A1, { status: 'paused', resume_on: '2026-12-12' })] });
  let shop = fakeShopify();
  let out = await (await mk(svc, shop, { now: DUE })(arm([A1]))).json();
  assert.deepEqual(out.results[0].codes.map((c) => c.status), ['armed']);
  assert.equal(shop.calls.find((c) => c.op === 'window').vars.basicCodeDiscount.startsAt, '2026-12-12T08:00:00.000Z');
  assert.ok(!shop.calls.some((c) => c.op === 'end'), 'it is already off; the dates bring it back');
  // Cancelled: nothing is ahead any more, so the day already written into the
  // store must not stand -- the code is made sure to be off.
  svc = fakeService({ codes: [codeOf(A1, off)], affiliates: [aff(A1, { status: 'paused' })] });
  shop = fakeShopify();
  out = await (await mk(svc, shop, { now: DUE })(arm([A1]))).json();
  assert.deepEqual(out.results[0].codes.map((c) => c.status), ['paused']);
  assert.ok(!shop.calls.some((c) => c.op === 'window'), 'a window here would bring a cancelled blackout back');
  assert.deepEqual(shop.calls.filter((c) => c.op === 'end').map((c) => c.vars.id), ['gid://shopify/DiscountCodeNode/91']);
});

await test('scheduled: the day a blackout starts, the day it ENDS is armed in the same write, so coming back is exact too', async () => {
  const schedule = [aff(A1, { pause_on: '2026-12-05', resume_on: '2026-12-12' })];
  const svc = fakeService({ codes: [codeOf(A1)], schedule });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop, { now: DUE })(sched({ action: 'apply_code_schedules' }))).json();
  assert.deepEqual(out.results.map((r) => [r.status, r.moved]), [['moved', 'paused']]);
  assert.deepEqual(shop.calls.filter((c) => c.op === 'end').map((c) => c.vars.id), ['gid://shopify/DiscountCodeNode/91'],
    'off by the call that is PROVEN to switch a code off, never by a window write alone');
  const win = shop.calls.find((c) => c.op === 'window');
  assert.equal(win.vars.basicCodeDiscount.startsAt, '2026-12-12T08:00:00.000Z', 'and back by itself on the 12th');
  const cupd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.ok(cupd.payload.shopify_paused_at, 'off in Shopify is off, however it was done');
  assert.equal(cupd.payload.shopify_pause_error, null);
  // A store that will not take the dates falls back to the plain deactivate:
  // the pause still happens, and the run on the resume day puts it back.
  const shop2 = fakeShopify({ winErr: { code: 'INVALID', message: 'no dates for you' } });
  const svc2 = fakeService({ codes: [codeOf(A1)], schedule: [aff(A1, { pause_on: '2026-12-05', resume_on: '2026-12-12' })] });
  const out2 = await (await mk(svc2, shop2, { now: DUE })(sched({ action: 'apply_code_schedules' }))).json();
  assert.deepEqual(out2.results[0].codes.map((c) => c.status), ['paused'], 'the pause stands on its own; only its sharpness is lost');
  assert.deepEqual(shop2.calls.filter((c) => c.op === 'end').map((c) => c.vars.id), ['gid://shopify/DiscountCodeNode/91']);
  assert.equal(svc2.log.filter((x) => x.table === 'affiliate_codes' && x.op === 'update').pop().payload.shopify_pause_error, null,
    'and nothing is owed on the code: the day it comes back is the run\'s again, not an error');
});

await test('by hand, with the schedule: Pause arms the resume day, and Resume keeps a pause day still to come', async () => {
  // Resume pressed while a pause is scheduled for the 10th: the window it
  // writes back ENDS at that day, so the schedule is not wiped out.
  let svc = fakeService({ codes: [codeOf(A1, { id: CODE, shopify_paused_at: '2026-12-01T00:00:00Z' })], affiliates: [aff(A1, { pause_on: '2026-12-10' })] });
  let shop = fakeShopify();
  let out = await (await mk(svc, shop, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: true }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['resumed']);
  assert.equal(shop.calls.find((c) => c.op === 'window').vars.basicCodeDiscount.endsAt, '2026-12-10T07:59:59.000Z');
  // Pause pressed with a resume scheduled: one window write does both.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE })], affiliates: [aff(A1, { status: 'paused', resume_on: '2026-12-12' })] });
  shop = fakeShopify();
  out = await (await mk(svc, shop, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['paused']);
  assert.ok(shop.calls.some((c) => c.op === 'end'), 'off by deactivate');
  assert.equal(shop.calls.find((c) => c.op === 'window').vars.basicCodeDiscount.startsAt, '2026-12-12T08:00:00.000Z');
  // A press NOW beats the day on the row, both ways round. Pausing while a
  // pause day is also still ahead must not leave the code live until then...
  svc = fakeService({ codes: [codeOf(A1, { id: CODE })], affiliates: [aff(A1, { pause_on: '2026-12-10', resume_on: '2026-12-20' })] });
  shop = fakeShopify();
  out = await (await mk(svc, shop, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['paused']);
  assert.equal(shop.calls.find((c) => c.op === 'window').vars.basicCodeDiscount.startsAt, '2026-12-20T08:00:00.000Z',
    'off now, and back on the 20th -- not live until the 10th');
  // ...and resuming while a resume day is still ahead must bring it back now.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE, shopify_paused_at: '2026-12-01T00:00:00Z' })], affiliates: [aff(A1, { status: 'paused', resume_on: '2026-12-20' })] });
  shop = fakeShopify();
  out = await (await mk(svc, shop, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: true }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['resumed']);
  const w = shop.calls.find((c) => c.op === 'window').vars.basicCodeDiscount;
  assert.equal(w.startsAt, '2026-11-17T08:00:00.000Z', 'live now, not scheduled for the 20th');
  assert.equal(w.endsAt, '2027-01-01T07:59:59.000Z');
});

await test('arming: only this manager\'s programs, never an ended affiliate, and a store that refuses leaves the reason on the code', async () => {
  // A program this manager was not given: nothing reaches the store.
  let shop = fakeShopify();
  let res = await createInviteHandler({ service: fakeService({ codes: [codeOf(A1)], affiliates: [aff(A1, { pause_on: '2026-12-10' })] }),
    userClientFor: staff({ data: CO, error: null }, false), siteUrl: 'https://app.test', resendKey: '',
    serviceKey: 'svc-key', fetchImpl: shop.fetchImpl, isServiceToken: async () => false, now: DUE })(arm([A1]));
  assert.deepEqual((await res.json()).results.map((r) => r.status), ['not_yours']);
  assert.equal(shop.calls.length, 0);
  // Ended: their codes are off for good, and no dates go back into a store.
  shop = fakeShopify();
  let out = await (await mk(fakeService({ codes: [codeOf(A1)], affiliates: [aff(A1, { status: 'terminated', pause_on: '2026-12-10' })] }), shop, { now: DUE })(arm([A1]))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['ended']);
  assert.equal(shop.calls.length, 0);
  // A code the brand made itself is theirs to date.
  out = await (await mk(fakeService({ codes: [codeOf(A1, { shopify_discount_id: null })], affiliates: [aff(A1, { pause_on: '2026-12-10' })] }), fakeShopify(), { now: DUE })(arm([A1]))).json();
  assert.deepEqual(out.results[0].codes.map((c) => c.status), ['manual']);
  // A refusal is recorded on the code, never reported as armed.
  const svc = fakeService({ codes: [codeOf(A1)], affiliates: [aff(A1, { pause_on: '2026-12-10' })] });
  out = await (await mk(svc, fakeShopify({ winErr: { code: 'INVALID', message: 'no dates for you' } }), { now: DUE })(arm([A1]))).json();
  assert.equal(out.results[0].codes[0].status, 'failed');
  assert.match(svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update').payload.shopify_pause_error, /no dates for you/);
  // No timezone, no dates: a guess would be wrong by hours.
  const tzsvc = fakeService({ codes: [codeOf(A1)], affiliates: [aff(A1, { pause_on: '2026-12-10' })], tzError: true });
  shop = fakeShopify();
  out = await (await mk(tzsvc, shop, { now: DUE })(arm([A1]))).json();
  assert.equal(out.results[0].codes[0].status, 'failed');
  assert.match(out.results[0].codes[0].reason, /timezone/);
  assert.ok(!shop.calls.some((c) => c.op === 'window'), 'nothing written on a guessed zone');
  // Ids: required, capped, and one that is not this company's is said.
  assert.equal((await mk(fakeService({ codes: [] }), fakeShopify())(arm([]))).status, 400);
  assert.equal((await mk(fakeService({ codes: [] }), fakeShopify())(arm(Array.from({ length: 26 }, (_, i) => `3f000000-0000-4000-8000-0000000${String(i).padStart(5, '0')}`)))).status, 400);
  out = await (await mk(fakeService({ codes: [], affiliates: [] }), fakeShopify(), { now: DUE })(arm([A2]))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['not_found']);
});

await test('a code minted after a blackout was saved is made WITH that blackout in its window, not born live', async () => {
  const svc = fakeService({ codes: [pending({ ends_on: '2026-12-31' })], affSched: { pause_on: '2026-12-10', resume_on: '2026-12-20' } });
  const shop = fakeShopify();
  const out = await (await mk(svc, shop, { now: DUE })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['created']);
  const made = shop.calls.find((c) => c.op === 'create').vars.basicCodeDiscount;
  assert.equal(made.endsAt, '2026-12-10T07:59:59.000Z', 'it stops when the blackout starts, without waiting for a run');
  assert.equal(made.startsAt, '2026-11-17T08:00:00.000Z');
});

await test('a code made during a blackout, or adopted from an earlier try, is put on the schedule the affiliate already has', async () => {
  // Paused affiliate, resume ahead: the code is made, turned off, and then
  // given the resume day as its start, so it comes back by itself.
  let svc = fakeService({ codes: [pending({ ends_on: '2026-12-31' })], affiliateStatus: 'paused', affSched: { resume_on: '2026-12-20' } });
  let shop = fakeShopify();
  let out = await (await mk(svc, shop, { now: DUE })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['created']);
  assert.ok(shop.calls.some((c) => c.op === 'end'), 'off for a paused affiliate, by the call that proves it');
  const back = shop.calls.filter((c) => c.op === 'window').pop();
  assert.equal(back.vars.basicCodeDiscount.startsAt, '2026-12-20T08:00:00.000Z', 'and the deactivation does not eat the resume day');
  // Adopted: a discount SILO made on an earlier try keeps the window it was
  // made with, so it is aligned to the schedule saved since.
  svc = fakeService({ codes: [pending({ ends_on: '2026-12-31' })], affSched: { pause_on: '2026-12-10' } });
  shop = fakeShopify({ existing: { PAT10: 'gid://shopify/DiscountCodeNode/9' } });
  out = await (await mk(svc, shop, { now: DUE })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.deepEqual(out.results.map((r) => r.status), ['adopted']);
  assert.ok(!shop.calls.some((c) => c.op === 'create'), 'never made twice');
  const win = shop.calls.find((c) => c.op === 'window');
  assert.equal(win.vars.id, 'gid://shopify/DiscountCodeNode/9');
  assert.equal(win.vars.basicCodeDiscount.endsAt, '2026-12-10T07:59:59.000Z', 'the adopted discount is put on the blackout too');
  // No schedule, nothing to align: the store is not written to for nothing.
  svc = fakeService({ codes: [pending({ ends_on: '2026-12-31' })] });
  shop = fakeShopify();
  await (await mk(svc, shop, { now: DUE })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.ok(!shop.calls.some((c) => c.op === 'window'), 'no dates to set');
});

await test('a schedule that could not be READ stops the press, rather than acting as though nobody had one', async () => {
  const svc = fakeService({ codes: [codeOf(A1, { id: CODE, shopify_paused_at: '2026-12-01T00:00:00Z' })], schedError: true });
  const shop = fakeShopify();
  const res = await mk(svc, shop, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: true }));
  assert.equal(res.status, 500);
  assert.ok(!shop.calls.some((c) => ['window', 'activate', 'end'].includes(c.op)),
    'nothing reaches the store: a resume on an empty schedule would have erased a pause day already armed there');
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_codes' && x.op === 'update'), 'and nothing is recorded as done');
});


// ── Several stores (Blake 2026-12-03: "if program has multiple stores, it
// will work accordingly") ─────────────────────────────────────────────────
// A discount belongs to ONE Shopify store, so an affiliate's code is a
// discount in each store the program sells through, recorded per store.

await test('stores: every store the program sells through, the link store first; never a guess with nothing ticked', () => {
  const a = { ...CONN, id: 'a', shop_domain: 'a.myshopify.com' };
  const b = { ...CONN, id: 'b', shop_domain: 'b.myshopify.com' };
  assert.deepEqual(L.pickStores({ shop_domains: ['A.myshopify.com', 'b.myshopify.com'], store_url: 'https://b.myshopify.com' }, [a, b]).stores.map((c) => c.id),
    ['b', 'a'], 'the store the links open comes first');
  assert.deepEqual(L.pickStores({ shop_domains: ['a.myshopify.com', 'b.myshopify.com'] }, [a, b]).stores.map((c) => c.id), ['a', 'b'], 'both, in the brand\'s order');
  const gone = L.pickStores({ shop_domains: ['a.myshopify.com', 'c.myshopify.com'] }, [a, b]);
  assert.deepEqual([gone.stores.map((c) => c.id), gone.missing], [['a'], ['c.myshopify.com']], 'a ticked store with no connection is NAMED, not dropped');
  assert.deepEqual(L.pickStores({ shop_domains: ['a.myshopify.com'] }, [{ ...a, is_active: false }, b]).stores, [], 'an inactive store does not count');
  assert.deepEqual(L.pickStores({ store_url: 'https://brand.com' }, [a, b]).stores, [], 'nothing ticked and several stores: never a guess');
  assert.deepEqual(L.pickStores({ store_url: 'https://brand.com' }, [a]).stores.map((c) => c.id), ['a'], 'the only store');
});

await test('stores: a code is made in EVERY ticked store, each discount recorded on its own', async () => {
  const svc = fakeService({ codes: [pending()], conns: [CONN, RETAIL], program: TWO_STORES });
  const shops = fakeShops({
    'brand.myshopify.com': { madeId: 'gid://shopify/DiscountCodeNode/55' },
    'retail.myshopify.com': { madeId: 'gid://shopify/DiscountCodeNode/66' },
  });
  const out = await (await mk(svc, shops)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  const r = out.results[0];
  assert.equal(r.status, 'created');
  assert.deepEqual([r.in_stores, r.of_stores], [2, 2]);
  assert.deepEqual(shops.calls.filter((c) => c.op === 'create').map((c) => c.shop), ['brand.myshopify.com', 'retail.myshopify.com'], 'one discount per store');
  assert.deepEqual(svc.shops.map((x) => [x.shop_domain, x.shopify_discount_id]), [
    ['brand.myshopify.com', 'gid://shopify/DiscountCodeNode/55'],
    ['retail.myshopify.com', 'gid://shopify/DiscountCodeNode/66'],
  ]);
  assert.ok(svc.shops.every((x) => x.company_entity_id === CO && x.code_id === CODE));
  const upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.equal(upd.payload.shopify_discount_id, 'gid://shopify/DiscountCodeNode/55', 'the code keeps the LINK store\'s id');
});

await test('stores: one store refusing never stops the others -- the code is live, and that store keeps its reason', async () => {
  const svc = fakeService({ codes: [pending()], conns: [CONN, RETAIL], program: TWO_STORES });
  const shops = fakeShops({
    'brand.myshopify.com': {},
    // The retail store has not granted write_discounts.
    'retail.myshopify.com': { scopes: ['read_orders'] },
  });
  const out = await (await mk(svc, shops)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  const r = out.results[0];
  assert.equal(r.status, 'partial', 'live, and honest about where it is not');
  assert.match(r.reason, /live in brand\.myshopify\.com; not in retail\.myshopify\.com/);
  assert.equal((await (async () => svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update'))()).payload.status, 'active', 'the rep can start earning');
  const retail = svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com');
  assert.equal(retail.shopify_discount_id, undefined, 'no discount there');
  assert.match(retail.shopify_create_error, /write_discounts|reconnect/, 'the reason is on that store\'s row, to retry');
});

await test('stores: the sweep makes a live code in the store it is missing from, and ADOPTS an imported code rather than creating one', async () => {
  // A code already live in the online store, with the retail store ticked
  // since: the sweep fills it in.
  const live = pending({ status: 'active', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55', created_at: '2026-11-17T00:00:00Z' });
  let svc = fakeService({ codes: [live], conns: [CONN, RETAIL], program: TWO_STORES,
    shops: [{ id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55' }] });
  let shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': { madeId: 'gid://shopify/DiscountCodeNode/66' } });
  let out = await (await mk(svc, shops)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  const fill = out.results.find((x) => x.filled);
  assert.deepEqual([fill.status, fill.shop, fill.shopify_discount_id], ['created', 'retail.myshopify.com', 'gid://shopify/DiscountCodeNode/66']);
  assert.ok(!shops.calls.some((c) => c.op === 'create' && c.shop === 'brand.myshopify.com'), 'the store that already has it is left alone');
  assert.equal(svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com').shopify_discount_id, 'gid://shopify/DiscountCodeNode/66');
  // A code TAKEN OVER from the brand (rep import): looked for in the other
  // store and adopted, never created -- their code is their own.
  const adopted = pending({ status: 'active', adopted_at: '2026-12-02T00:00:00Z', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55' });
  svc = fakeService({ codes: [adopted], conns: [CONN, RETAIL], program: TWO_STORES,
    shops: [{ id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55' }] });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  out = await (await mk(svc, shops)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  let f = out.results.find((x) => x.filled);
  // Not in the retail store: SILO makes it there, at the code's own percent
  // (Blake 2026-12-16: "fine to create in all stores").
  assert.equal(f.status, 'created', 'not in the retail store: made there');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'create').map((c) => [c.shop, c.vars.basicCodeDiscount.customerGets.value.percentage]),
    [['retail.myshopify.com', 0.1]], 'made only where it was missing, at the code\'s own percent');
  // The same code really is in the retail store: adopted by its id there.
  svc = fakeService({ codes: [adopted], conns: [CONN, RETAIL], program: TWO_STORES,
    shops: [{ id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55' }] });
  shops = fakeShops({ 'brand.myshopify.com': {},
    'retail.myshopify.com': { existing: { PAT10: 'gid://shopify/DiscountCodeNode/77' } } });
  out = await (await mk(svc, shops)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  f = out.results.find((x) => x.filled);
  assert.deepEqual([f.status, f.shopify_discount_id], ['adopted', 'gid://shopify/DiscountCodeNode/77']);
});

await test('stores: an imported code already live as another app\'s discount is CONNECTED there, and made by SILO in the other stores', async () => {
  // Imported from another affiliate app: SILO knows the text, not a discount
  // id, and has no percent of its own.
  const imported = pending({ status: 'active', source: 'shopify_discount_code', discount_percent: null, shopify_discount_id: null });
  const svc = fakeService({ codes: [imported], conns: [CONN, RETAIL], program: { ...TWO_STORES, default_discount_percent: 15 }, shops: [] });
  const shops = fakeShops({ 'brand.myshopify.com': { existing: { PAT10: { id: 'gid://shopify/DiscountCodeNode/88', title: 'UpPromote PAT10', type: 'DiscountCodeApp' } } },
    'retail.myshopify.com': { madeId: 'gid://shopify/DiscountCodeNode/99' } });
  const out = await (await mk(svc, shops)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  const by = Object.fromEntries(out.results.filter((x) => x.filled).map((x) => [x.shop, x]));
  assert.deepEqual([by['brand.myshopify.com']?.status, by['brand.myshopify.com']?.brand_discount_id], ['connected', 'gid://shopify/DiscountCodeNode/88'],
    'the store where it is already live: connected, by that discount\'s id');
  assert.equal(by['retail.myshopify.com']?.status, 'created', 'the store without it: SILO makes it');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'create').map((c) => [c.shop, c.vars.basicCodeDiscount.customerGets.value.percentage]),
    [['retail.myshopify.com', 0.15]], 'nothing made over the app\'s discount; the new one gives the program\'s percent');
  const brandRow = svc.shops.find((x) => x.shop_domain === 'brand.myshopify.com');
  assert.deepEqual([brandRow.brand_discount_id, brandRow.shopify_discount_id ?? null], ['gid://shopify/DiscountCodeNode/88', null],
    'recorded as the brand\'s, never as SILO\'s: no pause or end will ever touch it');
  // A code SILO MADE whose text a store promo holds in the other store is a
  // clash, not the rep's code: never connected.
  const mine = pending({ status: 'active', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55' });
  const svc2 = fakeService({ codes: [mine], conns: [CONN, RETAIL], program: TWO_STORES,
    shops: [{ id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55' }] });
  const shops2 = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': { existing: { PAT10: { id: 'gid://shopify/DiscountCodeNode/70', title: 'Holiday promo' } } } });
  const out2 = await (await mk(svc2, shops2)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  const clash = out2.results.find((x) => x.filled);
  assert.equal(clash?.status, 'taken', 'a SILO code\'s clash stays a clash');
  assert.ok(!svc2.shops.some((x) => x.brand_discount_id), 'and is never recorded as the rep\'s');
  // The next sweep has nothing left to do in either store.
  const again = await (await mk(svc, shops)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.ok(!again.results.some((x) => x.filled), 'a connected store that is still live changes nothing');
  assert.equal(shops.calls.filter((c) => c.op === 'create').length, 1, 'and nothing is made twice');
  // The app's discount EXPIRES: still in the store, not usable. Said so, and
  // the store stops counting; nothing is made over it.
  const brandShop = fakeShops({ 'brand.myshopify.com': { existing: { PAT10: { id: 'gid://shopify/DiscountCodeNode/88', title: 'UpPromote PAT10', type: 'DiscountCodeApp', status: 'EXPIRED' } } },
    'retail.myshopify.com': {} });
  const exp = await (await mk(svc, brandShop)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  const expRow = exp.results.find((x) => x.filled && x.shop === 'brand.myshopify.com');
  assert.equal(expRow?.status, 'not_live', 'an expired app discount is reported, not counted');
  assert.equal(svc.shops.find((x) => x.shop_domain === 'brand.myshopify.com').brand_discount_id, null, 'and the old connection is dropped');
  assert.ok(!brandShop.calls.some((c) => c.op === 'create'), 'nothing made over it');
  // The app's discount is DELETED (app uninstalled): SILO makes its own there.
  const gone = fakeShops({ 'brand.myshopify.com': { madeId: 'gid://shopify/DiscountCodeNode/101' }, 'retail.myshopify.com': {} });
  const g = await (await mk(svc, gone)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(g.results.find((x) => x.filled && x.shop === 'brand.myshopify.com')?.status, 'created', 'a deleted app discount is replaced by SILO\'s code');
});

await test('stores: a connected app discount that was DELETED is unlinked and replaced on the next sweep', async () => {
  const imported = pending({ status: 'active', source: 'shopify_discount_code', discount_percent: null, shopify_discount_id: null });
  const svc = fakeService({ codes: [imported], conns: [CONN], program: { default_discount_percent: 15 },
    shops: [{ id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', brand_discount_id: 'gid://shopify/DiscountCodeNode/88' }] });
  const shops = fakeShops({ 'brand.myshopify.com': { madeId: 'gid://shopify/DiscountCodeNode/101' } });
  const out = await (await mk(svc, shops)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results.find((x) => x.filled)?.status, 'created');
  const row = svc.shops.find((x) => x.shop_domain === 'brand.myshopify.com');
  assert.deepEqual([row.brand_discount_id, row.shopify_discount_id], [null, 'gid://shopify/DiscountCodeNode/101'], 'the stale link is cleared and SILO\'s code recorded');
});

await test('stores: Pause turns the code off in every store, and is recorded as paused only when they all did', async () => {
  const twoRows = (over = {}) => ([
    { id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/9', ...over },
    { id: 's2', company_entity_id: CO, code_id: CODE, shop_domain: 'retail.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/19', ...over },
  ]);
  let svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: TWO_STORES, shops: twoRows() });
  let shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  let out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'paused');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'end').map((c) => [c.shop, c.vars.id]), [
    ['brand.myshopify.com', 'gid://shopify/DiscountCodeNode/9'],
    ['retail.myshopify.com', 'gid://shopify/DiscountCodeNode/19'],
  ], 'each store\'s OWN discount, by its own id');
  assert.ok(svc.shops.every((x) => x.shopify_paused_at), 'both stores recorded off');
  assert.ok(svc.log.some((x) => x.table === 'affiliate_codes' && x.op === 'update' && x.payload.shopify_paused_at));
  // The retail store refuses: the code is NOT recorded as paused, because it
  // is still live at that store's checkout.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: TWO_STORES, shops: twoRows() });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': { endErr: { code: 'INVALID', message: 'Something went wrong' } } });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'partial');
  assert.match(out.results[0].reason, /off in brand\.myshopify\.com; not in retail\.myshopify\.com/);
  const upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.equal(upd.payload.shopify_paused_at, undefined, 'never recorded as paused');
  assert.match(upd.payload.shopify_pause_error, /retail\.myshopify\.com/, 'and the store is named for the retry');
  assert.equal(svc.shops.find((x) => x.shop_domain === 'brand.myshopify.com').shopify_paused_at != null, true, 'the store that did is still recorded off');
});

await test('stores: Resume puts the window back in each store; ending a retired code turns both off', async () => {
  const rows = () => ([
    { id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/9', shopify_paused_at: '2026-12-01T00:00:00Z' },
    { id: 's2', company_entity_id: CO, code_id: CODE, shop_domain: 'retail.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/19', shopify_paused_at: '2026-12-01T00:00:00Z' },
  ]);
  let svc = fakeService({ codes: [codeOf(A1, { id: CODE, shopify_paused_at: '2026-12-01T00:00:00Z' })], conns: [CONN, RETAIL], program: TWO_STORES, shops: rows() });
  let shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  let out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: true }))).json();
  assert.equal(out.results[0].status, 'resumed');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'window').map((c) => [c.shop, c.vars.basicCodeDiscount.endsAt]), [
    ['brand.myshopify.com', '2027-01-01T07:59:59.000Z'],
    ['retail.myshopify.com', '2027-01-01T07:59:59.000Z'],
  ], 'the window SILO holds, written back in both stores');
  assert.ok(svc.shops.every((x) => x.shopify_paused_at === null));
  // Ending a retired code: off in both stores, and recorded ended only then.
  const retired = codeOf(A1, { id: CODE, status: 'retired', shopify_ended_at: null });
  svc = fakeService({ codes: [retired], conns: [CONN, RETAIL], program: TWO_STORES, shops: rows() });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'end_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'ended');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'end').map((c) => c.shop), ['brand.myshopify.com', 'retail.myshopify.com']);
  assert.ok(svc.shops.every((x) => x.shopify_ended_at), 'both stores recorded off');
  svc = fakeService({ codes: [retired], conns: [CONN, RETAIL], program: TWO_STORES, shops: rows() });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': { endErr: { code: 'INVALID', message: 'nope' } } });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'end_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'partial');
  const upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update');
  assert.equal(upd.payload.shopify_ended_at, undefined, 'a code still live in one store is not recorded off');
});

await test('stores: a per-store read that FAILS stops the switch, rather than acting as though there were no stores', async () => {
  const svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: TWO_STORES, shopsError: true });
  const shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  const out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'failed');
  assert.match(out.results[0].reason, /code stores unavailable/);
  assert.ok(!shops.calls.some((c) => c.op === 'end'), 'nothing is switched on a guess');
});

await test('stores: a ticked store that is not connected is named, and a one-store program is untouched', async () => {
  const svc = fakeService({ codes: [pending()], conns: [CONN], program: TWO_STORES });
  const shops = fakeShops({ 'brand.myshopify.com': {} });
  const out = await (await mk(svc, shops)(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'partial');
  assert.match(out.results[0].reason, /retail\.myshopify\.com \(retail\.myshopify\.com is ticked for this program but is not connected/);
  // One store, no per-store rows: exactly the single-store behaviour, and the
  // code's own id is that store's.
  const one = fakeService({ codes: [codeOf(A1, { id: CODE })] });
  const shop = fakeShopify();
  const r = await (await mk(one, shop, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(r.results[0].status, 'paused');
  assert.equal(shop.calls.find((c) => c.op === 'end').vars.id, codeOf(A1).shopify_discount_id, 'the id on the code itself');
});

// ── A store the brand STOPS selling through ────────────────────────────────
// Unticking a store in Setup used to leave its discount switched on, because
// every path walks the TICKED stores and an unticked one is in none of them.
const ONE_STORE = { id: PROG, store_url: 'https://brand.myshopify.com', shop_domains: ['brand.myshopify.com'] };
const bothRows = (over = {}) => ([
  { id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/9' },
  { id: 's2', company_entity_id: CO, code_id: CODE, shop_domain: 'retail.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/19', ...over },
]);

await test('untick: a store the program no longer sells through has its discount switched OFF by the next press', async () => {
  const svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: ONE_STORE, shops: bothRows() });
  const shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  const out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'paused', 'off everywhere it was on');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'end').map((c) => c.shop),
    ['brand.myshopify.com', 'retail.myshopify.com'], 'the dropped store too, by its own id');
  const retail = svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com');
  assert.ok(retail.shopify_ended_at, 'and recorded as done with, not just paused');
});

await test('untick: the sweep settles a dropped store with nobody pressing anything, and leaves it settled', async () => {
  let svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: ONE_STORE, shops: bothRows() });
  let shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  let out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  const r = out.results.find((x) => x.shop === 'retail.myshopify.com');
  assert.equal(r.status, 'removed');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'end').map((c) => c.shop), ['retail.myshopify.com'], 'only the dropped store is touched');
  assert.ok(svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com').shopify_ended_at);
  // Already settled: the next sweep has nothing to do there.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: ONE_STORE,
    shops: bothRows({ shopify_ended_at: '2026-12-03T00:00:00Z' }) });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.ok(!shops.calls.some((c) => c.op === 'end'), 'nothing is switched twice');
  assert.ok(!out.results.some((x) => x.shop === 'retail.myshopify.com'), 'and nothing is reported again');
});

await test('untick: a dropped store SILO can no longer reach is REPORTED, never quietly left live', async () => {
  // The brand unticked the retail store AND disconnected it: SILO cannot
  // switch that discount off any more, and says so instead of claiming done.
  let svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN], program: ONE_STORE, shops: bothRows() });
  let shops = fakeShops({ 'brand.myshopify.com': {} });
  let out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'partial');
  assert.match(out.results[0].reason, /retail\.myshopify\.com/);
  assert.match(svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com').shopify_end_error, /still live|not connected/);
  assert.equal(svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update').payload.shopify_paused_at, undefined,
    'a code still live in a dropped store is not recorded as paused');
  // Connected, but Shopify refuses: same answer, and the reason is kept.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: ONE_STORE, shops: bothRows() });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': { endErr: { code: 'INVALID', message: 'nope' } } });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'partial');
  assert.ok(!svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com').shopify_ended_at, 'not recorded off when it is not off');
});

await test('untick: ticking the store back on brings the code back there, unless the rep is paused', async () => {
  const back = () => bothRows({ shopify_ended_at: '2026-12-03T00:00:00Z', shopify_paused_at: '2026-12-03T00:00:00Z' });
  let svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: TWO_STORES, shops: back() });
  let shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  let out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  const r = out.results.find((x) => x.shop === 'retail.myshopify.com');
  assert.equal(r.status, 'back');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'activate').map((c) => c.shop), ['retail.myshopify.com'], 'switched back on there, and only there');
  const row = svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com');
  assert.deepEqual([row.shopify_ended_at, row.shopify_paused_at], [null, null], 'and the record says it is live again');
  // A paused rep: the record is corrected, the discount stays OFF.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: TWO_STORES, shops: back(),
    affiliates: [aff(A1, { status: 'paused' })], affiliateStatus: 'paused' });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results.find((x) => x.shop === 'retail.myshopify.com').status, 'paused');
  assert.ok(!shops.calls.some((c) => c.op === 'activate'), 'a paused rep\'s code is never switched back on');
  const row2 = svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com');
  assert.deepEqual([row2.shopify_ended_at, Boolean(row2.shopify_paused_at)], [null, true]);
});

await test('untick: the sweep reaches a dropped store on a code past the window of codes it reads in one run', async () => {
  // More live codes than one run reads (COVERAGE_CODES): newest-first, the
  // oldest code's dropped store would have been left live for ever, because
  // the same newest page came back every night. `stores_checked_at` is what
  // makes the window walk (20261204060000).
  const filler = Array.from({ length: 300 }, (_, i) => codeOf(A1, {
    id: `7f000000-0000-4000-8000-${String(100000000 + i).padStart(12, '0')}`,
    created_at: '2026-11-18T00:00:00Z',
  }));
  const old = codeOf(A1, { id: CODE, created_at: '2026-11-01T00:00:00Z' });
  // Each filler code has its one record, as every code in production does.
  const fillerRows = filler.map((c, i) => ({ id: `f${i}`, company_entity_id: CO, code_id: c.id, shop_domain: 'brand.myshopify.com', shopify_discount_id: c.shopify_discount_id, shopify_paused_at: null, shopify_ended_at: null }));
  const svc = fakeService({ codes: [...filler, old], conns: [CONN, RETAIL], program: ONE_STORE, shops: [...bothRows(), ...fillerRows] });
  let shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  let out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  assert.ok(!shops.calls.some((c) => c.op === 'end'), 'the oldest code is outside the first run\'s window');
  assert.ok(!out.results.some((x) => x.code_id === CODE), 'and is not reported as looked at');
  const stamped = svc.log.filter((x) => x.table === 'affiliate_codes' && x.op === 'update' && x.payload?.stores_checked_at);
  assert.equal(stamped.length, 1, 'one write records the whole run');
  assert.ok(!stamped[0].f.id.in.includes(CODE), 'the code never looked at is not stamped as looked at');
  // The next run starts where that one stopped, and settles it.
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  assert.deepEqual(shops.calls.filter((c) => c.op === 'end').map((c) => c.shop), ['retail.myshopify.com'],
    'the store the program no longer sells through, switched off at last');
  assert.equal(out.results.find((x) => x.code_id === CODE && x.shop === 'retail.myshopify.com').status, 'removed');
  assert.ok(svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com').shopify_ended_at);
});

await test('untick: a code the run could not finish is NOT stamped as looked at, and the next run finishes it', async () => {
  // A run spends a bounded number of Shopify calls. A code whose stores were
  // not all reached must stay first in line, or the budget would silently
  // retire the work it could not get to.
  const doms = Array.from({ length: 27 }, (_, i) => `s${String(i).padStart(2, '0')}.myshopify.com`);
  const conns = doms.map((d, i) => ({ ...CONN, id: `cn${i}`, shop_domain: d }));
  const prog = { id: PROG, store_url: `https://${doms[0]}`, shop_domains: doms };
  const code = codeOf(A1, { id: CODE });
  const svc = fakeService({ codes: [code], conns, program: prog, shops: [] });
  const cfg = Object.fromEntries(doms.map((d) => [d, {}]));
  let shops = fakeShops(cfg);
  await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(shops.calls.filter((c) => c.op === 'create').length, 25, 'the run spends its budget and stops');
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_codes' && x.op === 'update' && x.payload?.stores_checked_at),
    'a code with stores still to reach is not recorded as looked at');
  // The next run picks up the two stores left.
  shops = fakeShops(cfg);
  await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes', code_ids: [CODE] }))).json();
  assert.deepEqual(shops.calls.filter((c) => c.op === 'create').map((c) => c.shop), doms.slice(25), 'exactly the stores left');
  assert.equal(svc.shops.length, 27, 'every ticked store has its record');
});

await test('untick: a code made before per-store records is never handed to a store it was not made in', async () => {
  // The brand unticked the store the links open and ticked the retail store
  // instead. The code's own discount id belongs to the OLD store, so it must
  // not be used to switch anything in the new one.
  const svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL],
    program: { id: PROG, store_url: 'https://brand.myshopify.com', shop_domains: ['retail.myshopify.com'] } });
  const shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  const out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'no_store', 'the program\'s one store is not the one its links open: nothing is switched on a guess');
  assert.ok(!shops.calls.some((c) => c.op === 'end'), 'the old store\'s discount id is never sent to the new store');
  // And the records that make this moot: every code made before per-store
  // records is given one by 20261204050000, so the code's own id is read as
  // its own store's and no other.
  const mig = await readFile(new URL('../../supabase/migrations/20261204050000_affiliate_code_shops_same_company.sql', import.meta.url), 'utf8');
  assert.match(mig, /insert into public\.affiliate_code_shops/, 'the backfill is part of the migration');
});

// ── The 2026-12-04 audit ───────────────────────────────────────────────────
await test('audit: an older code in a two-store program is matched to the store it was made in, so Pause and End reach it', async () => {
  // Made before per-store records: the id is on the code, and no record says
  // which of the program's two stores it belongs to.
  const ID = `gid://shopify/DiscountCodeNode/${DISCOUNT[A1]}`;
  const text = codeOf(A1).code;
  let svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: TWO_STORES });
  let shops = fakeShops({ 'brand.myshopify.com': { existing: { [text]: ID } }, 'retail.myshopify.com': {} });
  let out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'paused', 'the store it is in switched it off');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'end').map((c) => [c.shop, c.vars.id]), [['brand.myshopify.com', ID]]);
  const row = svc.shops.find((x) => x.shop_domain === 'brand.myshopify.com');
  assert.ok(row?.shopify_discount_id === ID && row.shopify_paused_at, 'and the record exists from now on');
  // Second press: the record answers, so the store is not asked again.
  shops = fakeShops({ 'brand.myshopify.com': { existing: { [text]: ID } }, 'retail.myshopify.com': {} });
  await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }));
  assert.ok(!shops.calls.some((c) => c.op === 'adopt'), 'matched once');

  // Another store holds a DIFFERENT discount with the same text (its own
  // promo). The id is never sent there, in either store order.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: TWO_STORES });
  shops = fakeShops({ 'brand.myshopify.com': { existing: { [text]: 'gid://shopify/DiscountCodeNode/777' } }, 'retail.myshopify.com': { existing: { [text]: ID } } });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'paused');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'end').map((c) => [c.shop, c.vars.id]), [['retail.myshopify.com', ID]], 'only the store that holds THIS discount');

  // In neither store: nothing is switched, and it says so.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: TWO_STORES });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'manual');
  assert.ok(!shops.calls.some((c) => c.op === 'end'));
  assert.equal(svc.shops.length, 0, 'no record is invented');

  // Ending a retired one goes the same way.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE, status: 'retired' })], conns: [CONN, RETAIL], program: TWO_STORES });
  shops = fakeShops({ 'brand.myshopify.com': { existing: { [text]: ID } }, 'retail.myshopify.com': {} });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'end_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'ended');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'end').map((c) => c.shop), ['brand.myshopify.com']);
});

await test('audit: an older code made in a store the program has since dropped is found THERE; today\'s only store is never handed its id', async () => {
  // Two stores when the code was made (in the retail one); retail was then
  // unticked, so the program shows one store and the code has no record.
  // The old shortcut gave that one store the code's id (review of #1509).
  const ID = `gid://shopify/DiscountCodeNode/${DISCOUNT[A1]}`;
  const text = codeOf(A1).code;
  const world = (cfg, over = {}, conns = [CONN, RETAIL]) => ({
    svc: fakeService({ codes: [codeOf(A1, { id: CODE, ...over })], conns, program: ONE_STORE, backfilled: false }),
    shops: fakeShops(cfg) });
  const held = { 'brand.myshopify.com': {}, 'retail.myshopify.com': { existing: { [text]: ID } } };
  const ends = (shops) => shops.calls.filter((c) => c.op === 'end').map((c) => [c.shop, c.vars.id]);

  // Pause: off in the store that holds it, and nothing sent to the other.
  let w = world(held);
  let out = await (await mk(w.svc, w.shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'paused');
  assert.deepEqual(ends(w.shops), [['retail.myshopify.com', ID]], 'the dropped store, by its own id');
  assert.ok(!w.shops.shops['brand.myshopify.com'].calls.some((c) => ['end', 'pause', 'activate', 'window'].includes(c.op)), 'today\'s store is not written to');
  assert.ok(w.svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com')?.shopify_ended_at, 'and the record says where it was');
  assert.ok(!w.svc.shops.some((x) => x.shop_domain === 'brand.myshopify.com' && x.shopify_discount_id), 'no record is invented for the other');

  // End a retired one: the same.
  w = world(held, { status: 'retired' });
  out = await (await mk(w.svc, w.shops, { now: DUE })(post({ action: 'end_shopify_codes', code_ids: [CODE] }))).json();
  assert.equal(out.results[0].status, 'ended');
  assert.deepEqual(ends(w.shops), [['retail.myshopify.com', ID]]);

  // The dropped store does not answer: it may be the one, so nothing is
  // switched anywhere and the reason says which store to wait for.
  for (const action of [{ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }, { action: 'end_shopify_codes', code_ids: [CODE] }]) {
    w = world({ 'brand.myshopify.com': {}, 'retail.myshopify.com': { status: 500 } }, action.action === 'end_shopify_codes' ? { status: 'retired' } : {});
    out = await (await mk(w.svc, w.shops, { now: DUE })(post(action))).json();
    assert.equal(out.results[0].status, 'failed', action.action);
    assert.match(out.results[0].reason, /could not check which store.*retail\.myshopify\.com/);
    assert.deepEqual(ends(w.shops), []);
    assert.equal(w.svc.shops.length, 0);
  }
  // ...and the nightly fill does not make the code a second time meanwhile.
  w = world({ 'brand.myshopify.com': {}, 'retail.myshopify.com': { status: 500 } });
  out = await (await mk(w.svc, w.shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  assert.ok(!w.shops.calls.some((c) => c.op === 'create'), 'nothing is made while the owner is unknown');
  assert.equal(out.results.find((x) => x.code_id === CODE)?.status, 'failed');

  // The dropped store is no longer connected at all, and today's store has
  // no such discount: nothing to act on, said as such, id sent nowhere.
  w = world({ 'brand.myshopify.com': {} }, {}, [CONN]);
  out = await (await mk(w.svc, w.shops, { now: DUE })(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.equal(out.results[0].status, 'manual');
  assert.deepEqual(ends(w.shops), []);
});

await test('audit: the dropped store\'s one-hour token has run out: it is renewed first, and the older code is found and switched off', async () => {
  const ID = `gid://shopify/DiscountCodeNode/${DISCOUNT[A1]}`;
  const text = codeOf(A1).code;
  // Fresh objects: the renewal writes onto the connection it was given.
  const retail = { ...RETAIL, auth_method: 'oauth', oauth_app: 'legacy', access_token: 'shpat_stale', refresh_token: 'shprt_1',
    token_expires_at: '2026-12-01T00:00:00Z', refresh_token_expires_at: '2027-03-01T00:00:00Z' };
  const svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [{ ...CONN }, retail], program: ONE_STORE, backfilled: false });
  const shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': { existing: { [text]: ID } } });
  const minted = []; const tokens = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/oauth/access_token')) {
      minted.push(u.host);
      return Response.json({ access_token: 'shpat_new', expires_in: 3600, refresh_token: 'shprt_2', refresh_token_expires_in: 7776000, scope: 'write_discounts' });
    }
    if (u.host === 'retail.myshopify.com') {
      const t = init.headers?.['X-Shopify-Access-Token'] ?? new Headers(init.headers).get('X-Shopify-Access-Token');
      tokens.push(t);
      if (t !== 'shpat_new') return new Response('{"errors":"[API] Invalid API key or access token"}', { status: 401 });
    }
    return shops.fetchImpl(url, init);
  };
  const h = mk(svc, { fetchImpl }, { now: DUE, env: { SHOPIFY_CLIENT_ID: 'cid', SHOPIFY_CLIENT_SECRET: 'csec' } });
  const out = await (await h(post({ action: 'set_shopify_codes_active', code_ids: [CODE], active: false }))).json();
  assert.deepEqual(minted, ['retail.myshopify.com'], 'the token is renewed once, with the store that issued it');
  assert.ok(tokens.length && tokens.every((t) => t === 'shpat_new'), 'the stale token is never sent');
  assert.equal(out.results[0].status, 'paused');
  assert.deepEqual(shops.calls.filter((c) => c.op === 'end').map((c) => [c.shop, c.vars.id]), [['retail.myshopify.com', ID]]);
  assert.equal(retail.refresh_token, 'shprt_2', 'and the rotated pair is kept');
});

await test('audit: a code still live in a store while its rep is paused is switched off by the sweep; an active rep\'s code is left alone', async () => {
  const rows = (retail) => ([
    { id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/9', shopify_paused_at: '2026-12-04T00:00:00Z' },
    { id: 's2', company_entity_id: CO, code_id: CODE, shop_domain: 'retail.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/19', ...retail },
  ]);
  // The retail store refused the pause: its error is on its row, the code is live there.
  let svc = fakeService({ codes: [codeOf(A1, { id: CODE, shopify_pause_error: 'retail refused' })], conns: [CONN, RETAIL], program: TWO_STORES,
    affiliates: [aff(A1, { status: 'paused' })], affiliateStatus: 'paused', shops: rows({ shopify_pause_error: 'Something went wrong' }) });
  let shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  let out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  const off = out.results.find((x) => x.switched_off);
  assert.equal(off?.status, 'paused', 'the sweep finished the pause');
  assert.ok(shops.calls.some((c) => c.op === 'end' && c.shop === 'retail.myshopify.com' && c.vars.id === 'gid://shopify/DiscountCodeNode/19'));
  const r2 = svc.shops.find((x) => x.shop_domain === 'retail.myshopify.com');
  assert.ok(r2.shopify_paused_at && r2.shopify_pause_error == null, 'the store is recorded off and its error cleared');
  assert.ok(svc.log.some((x) => x.table === 'affiliate_codes' && x.op === 'update' && x.payload.shopify_paused_at && x.payload.shopify_pause_error === null), 'and so is the code');
  // A code the brand's AI made while the rep was paused: on, with no error anywhere.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: TWO_STORES,
    affiliates: [aff(A1, { status: 'paused' })], affiliateStatus: 'paused', shops: rows({}).map((x) => ({ ...x, shopify_paused_at: null })) });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  assert.equal(shops.calls.filter((c) => c.op === 'end').length, 2, 'off in both stores');
  // Already off everywhere: nothing is sent.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE, shopify_paused_at: '2026-12-04T00:00:00Z' })], conns: [CONN, RETAIL], program: TWO_STORES,
    affiliates: [aff(A1, { status: 'paused' })], affiliateStatus: 'paused', shops: rows({ shopify_paused_at: '2026-12-04T00:00:00Z' }) });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'));
  assert.ok(!shops.calls.some((c) => c.op === 'end'), 'a code that is off is not switched again');
  // The rep is ACTIVE: a row that is on is where it belongs.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE })], conns: [CONN, RETAIL], program: TWO_STORES,
    affiliates: [aff(A1)], shops: rows({}).map((x) => ({ ...x, shopify_paused_at: null })) });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  assert.ok(!shops.calls.some((c) => c.op === 'end'), 'an active rep\'s code is never switched off by the sweep');
  assert.ok(!out.results.some((x) => x.switched_off));
});

// 20261217223500: a code can be paused on its own, with its rep still active.
// The sweep has to treat that the same as a paused rep -- it is the sweep that
// makes a code in a store the brand ticks next, and a code SILO says is paused
// must not be live at any checkout.
await test('a code paused on its own is swept off like a paused rep\'s, and a re-ticked store does not bring it back', async () => {
  const rows = (over) => ([
    { id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/9', shopify_paused_at: '2026-12-04T00:00:00Z' },
    { id: 's2', company_entity_id: CO, code_id: CODE, shop_domain: 'retail.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/19', ...over },
  ]);
  // The rep is ACTIVE; the code itself is paused and still live in one store.
  let svc = fakeService({ codes: [codeOf(A1, { id: CODE, paused_at: '2026-12-05T00:00:00Z' })], conns: [CONN, RETAIL], program: TWO_STORES,
    affiliates: [aff(A1)], shops: rows({ shopify_paused_at: null }) });
  let shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  const out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  assert.ok(out.results.some((x) => x.switched_off), 'the sweep switches the paused code off');
  assert.ok(shops.calls.some((c) => c.op === 'end' && c.shop === 'retail.myshopify.com'),
    'in the store that still had it live');
  // The same code, with that store ticked again: it is recorded off, not resumed.
  svc = fakeService({ codes: [codeOf(A1, { id: CODE, paused_at: '2026-12-05T00:00:00Z' })], conns: [CONN, RETAIL], program: TWO_STORES,
    affiliates: [aff(A1)], shops: rows({ shopify_ended_at: '2026-12-05T00:00:00Z' }) });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'));
  assert.ok(!shops.calls.some((c) => c.op === 'activate' || c.op === 'resume'),
    'a re-ticked store never turns a paused code back on');
});

await test('audit: a retired code a store never switched off is ended by the nightly sweep, and only by it', async () => {
  const rows = () => ([
    { id: 's1', company_entity_id: CO, code_id: CODE, shop_domain: 'brand.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/9' },
    { id: 's2', company_entity_id: CO, code_id: CODE, shop_domain: 'retail.myshopify.com', shopify_discount_id: 'gid://shopify/DiscountCodeNode/19', shopify_end_error: 'Something went wrong' },
  ]);
  const retired = () => codeOf(A1, { id: CODE, status: 'retired', shopify_ended_at: null, shopify_end_error: 'still on in retail.myshopify.com' });
  let svc = fakeService({ codes: [retired()], conns: [CONN, RETAIL], program: TWO_STORES, shops: rows() });
  let shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  let out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  const r = out.results.find((x) => x.retired);
  assert.deepEqual([r?.code_id, r?.status], [CODE, 'ended']);
  assert.deepEqual(shops.calls.filter((c) => c.op === 'end').map((c) => c.shop).sort(), ['brand.myshopify.com', 'retail.myshopify.com']);
  assert.ok(svc.shops.every((x) => x.shopify_ended_at), 'each store recorded off');
  const upd = svc.log.find((x) => x.table === 'affiliate_codes' && x.op === 'update' && x.payload.shopify_ended_at);
  assert.ok(upd && upd.f.status === 'retired' && upd.payload.shopify_end_error === null, 'and the code, only while it is still retired');
  assert.ok(svc.log.some((x) => x.table === 'affiliate_codes' && x.op === 'update' && x.payload.stores_checked_at && x.f.id?.in?.includes(CODE)), 'looked at, so a code that keeps refusing goes to the back');
  // A store that still refuses: recorded, never reported as off.
  svc = fakeService({ codes: [retired()], conns: [CONN, RETAIL], program: TWO_STORES, shops: rows() });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': { endErr: { code: 'INVALID', message: 'Something went wrong' } } });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }, 'Bearer svc-key'))).json();
  assert.equal(out.results.find((x) => x.retired)?.status, 'partial');
  assert.ok(!svc.log.some((x) => x.table === 'affiliate_codes' && x.op === 'update' && x.payload.shopify_ended_at), 'not recorded as ended');
  // A person's own "make everything" is their company's waiting codes; it does not end anything.
  svc = fakeService({ codes: [retired()], conns: [CONN, RETAIL], program: TWO_STORES, shops: rows() });
  shops = fakeShops({ 'brand.myshopify.com': {}, 'retail.myshopify.com': {} });
  out = await (await mk(svc, shops, { now: DUE })(post({ action: 'create_shopify_codes' }))).json();
  assert.ok(!shops.calls.some((c) => c.op === 'end') && !out.results.some((x) => x.retired));
});

console.log(`\naffiliate-shopify-codes: ${passed} passed`);
